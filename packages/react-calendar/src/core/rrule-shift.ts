/**
 * @packageDocumentation
 * シリーズ全体の移動（対象オカレンスの移動に合わせて、シリーズ内のすべての日時値と
 * 繰り返しルールを動かす）を計画する内部モジュール。
 *
 * 「これ以降」「すべて」のスコープでオカレンスを動かすと、シリーズの起点（`start`）・
 * EXDATE・RDATE・オーバーライドの `originalStart` と、ルールが曜日・日・時刻を固定する部分
 * （`BYDAY` / `BYMONTHDAY` / `BYHOUR` など）・終了条件（`UNTIL`）を、どのオカレンスも
 * 同じ対応で動くように書き換える必要がある。{@link planSeriesMove} がその対応を決める。
 *
 * - 通常は、対象オカレンスの現地日時の差をそのまま全体へ及ぼす
 * - 「毎月 n 日」「毎月第 n ○曜日」「毎年 m 月 d 日」のように月内の位置を 1 つだけ持つ
 *   MONTHLY / YEARLY のルールは、月によって日数・曜日の並びが異なるため、暦の月数と
 *   月内の位置で動かす
 *
 * このモジュールは RRULE 文字列をパラメータ単位で読み書きする純粋関数だけを持ち、
 * 展開（rrule ライブラリ）には依存しない。書き換えないパラメータは元の表記を保つ。
 *
 * `index.ts` / `core.ts` からは re-export しない（公開 API ではない）。
 */

/** 1 秒のミリ秒数。 */
const SECOND_MS = 1000;

/** 1 分のミリ秒数。 */
const MINUTE_MS = 60 * SECOND_MS;

/** 1 時間のミリ秒数。 */
const HOUR_MS = 60 * MINUTE_MS;

/** 1 日のミリ秒数。 */
const DAY_MS = 24 * HOUR_MS;

/** 曜日コード（月曜始まり。添字が曜日番号になる）。 */
const WEEKDAY_CODES: readonly string[] = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];

/** 解釈できる FREQ の値。 */
const FREQUENCIES: ReadonlySet<string> = new Set([
  'YEARLY',
  'MONTHLY',
  'WEEKLY',
  'DAILY',
  'HOURLY',
  'MINUTELY',
  'SECONDLY',
]);

/** 1 日より短い周期の FREQ（オカレンスの時刻が周期ごとに変わる）。 */
const SUB_DAILY_FREQUENCIES: ReadonlySet<string> = new Set(['HOURLY', 'MINUTELY', 'SECONDLY']);

/** オカレンスの日（曜日・日・月・週・年内の位置）を固定するパラメータ。 */
const DAY_PINNING_PARTS: readonly string[] = [
  'BYDAY',
  'BYMONTHDAY',
  'BYMONTH',
  'BYYEARDAY',
  'BYWEEKNO',
  'BYSETPOS',
  'BYEASTER',
];

/** `UNTIL` の値（日付のみ、または日付 + 時刻）。 */
const UNTIL_PATTERN = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})Z?)?$/i;

/** `BYDAY` の 1 要素（序数付きの曜日。序数は省略できる）。 */
const BYDAY_ITEM_PATTERN = /^([+-]?\d{1,2})?(MO|TU|WE|TH|FR|SA|SU)$/;

/** 符号なし整数。 */
const UNSIGNED_INTEGER_PATTERN = /^\d+$/;

/** 符号付き整数。 */
const SIGNED_INTEGER_PATTERN = /^[+-]?\d+$/;

/** RRULE の 1 パラメータ（`NAME=value`）。 */
interface RuleToken {
  /** 大文字へ正規化したパラメータ名。 */
  readonly name: string;
  /** 前後の空白を除いた値。 */
  readonly value: string;
  /** 元の表記（書き換えないパラメータはこれをそのまま出力する）。 */
  readonly raw: string;
}

/** パラメータ単位に分解した RRULE 文字列。 */
interface ParsedRule {
  /** 先頭の `RRULE:`（なければ空文字列）。元の表記を保つ。 */
  readonly prefix: string;
  /** 出現順のパラメータ。 */
  readonly tokens: readonly RuleToken[];
  /** パラメータ名 → 値。 */
  readonly values: ReadonlyMap<string, string>;
}

/** 現地日時（UTC 成分に現地時刻の成分を載せた `Date`）の成分。 */
interface LocalParts {
  /** 年。 */
  readonly year: number;
  /** 月（1〜12）。 */
  readonly month: number;
  /** 日（1〜31）。 */
  readonly day: number;
  /** 時（0〜23）。 */
  readonly hours: number;
  /** 分（0〜59）。 */
  readonly minutes: number;
  /** 秒（0〜59）。 */
  readonly seconds: number;
  /** ミリ秒（0〜999）。 */
  readonly milliseconds: number;
  /** 曜日番号（0 = 月曜 〜 6 = 日曜）。 */
  readonly weekday: number;
  /** エポックからの通算日。 */
  readonly dayNumber: number;
  /** その月の日数。 */
  readonly daysInMonth: number;
}

/** 負の値でも 0 以上になる剰余。 */
function mod(value: number, divisor: number): number {
  return ((value % divisor) + divisor) % divisor;
}

/** 現地日時を成分へ分解する。 */
function localParts(date: Date): LocalParts {
  const year = date.getUTCFullYear();
  const monthIndex = date.getUTCMonth();
  // 翌月の 0 日 = 当月の末日（2 桁年の誤変換を避けるため setter 経由で組み立てる）
  const monthEnd = new Date(0);
  monthEnd.setUTCFullYear(year, monthIndex + 1, 0);
  return {
    year,
    month: monthIndex + 1,
    day: date.getUTCDate(),
    hours: date.getUTCHours(),
    minutes: date.getUTCMinutes(),
    seconds: date.getUTCSeconds(),
    milliseconds: date.getUTCMilliseconds(),
    // getUTCDay は 0 = 日曜。月曜始まりの曜日番号へ直す
    weekday: mod(date.getUTCDay() - 1, 7),
    dayNumber: Math.floor(date.getTime() / DAY_MS),
    daysInMonth: monthEnd.getUTCDate(),
  };
}

/** RRULE 文字列をパラメータ単位に分解する。分解できなければ `null`。 */
function parseRule(rrule: string): ParsedRule | null {
  const prefix = /^\s*RRULE:/i.exec(rrule)?.[0] ?? '';
  const tokens: RuleToken[] = [];
  const values = new Map<string, string>();
  for (const raw of rrule.slice(prefix.length).split(';')) {
    const separator = raw.indexOf('=');
    if (separator <= 0) {
      return null;
    }
    const name = raw.slice(0, separator).trim().toUpperCase();
    if (name === '' || values.has(name)) {
      // 同じパラメータの重複はどちらが有効か決められないため、解釈しない
      return null;
    }
    const value = raw.slice(separator + 1).trim();
    tokens.push({ name, value, raw });
    values.set(name, value);
  }
  return { prefix, tokens, values };
}

/**
 * カンマ区切りの整数リストを読む。
 *
 * @returns パラメータがなければ `undefined`、範囲外・整数でない値を含めば `null`
 */
function parseIntegerList(
  value: string | undefined,
  pattern: RegExp,
  min: number,
  max: number,
): number[] | null | undefined {
  if (value === undefined) {
    return undefined;
  }
  const numbers: number[] = [];
  for (const item of value.split(',')) {
    const text = item.trim();
    if (!pattern.test(text)) {
      return null;
    }
    const parsed = Number(text);
    if (parsed < min || parsed > max) {
      return null;
    }
    numbers.push(parsed);
  }
  return numbers;
}

/** 曜日コードを曜日番号（0 = 月曜）にする。コードでなければ `-1`。 */
function weekdayIndex(code: string): number {
  return WEEKDAY_CODES.indexOf(code);
}

/** 曜日番号を曜日コードにする。 */
function weekdayCode(index: number): string {
  // mod で 0〜6 に収めるため添字は必ず範囲内（?? は noUncheckedIndexedAccess のための保険）
  return WEEKDAY_CODES[mod(index, 7)] ?? 'MO';
}

/** `BYDAY` の 1 要素を読んだ結果。 */
interface WeekdayItem {
  /** 序数（`2TU` の 2、`-1FR` の -1）。序数なしは `null`。 */
  readonly ordinal: number | null;
  /** 曜日番号（0 = 月曜）。 */
  readonly weekday: number;
}

/** `BYDAY` の値を読む。解釈できない要素を含めば `null`。 */
function parseWeekdayItems(value: string | undefined): WeekdayItem[] | null {
  if (value === undefined) {
    return null;
  }
  const items: WeekdayItem[] = [];
  for (const item of value.split(',')) {
    const match = BYDAY_ITEM_PATTERN.exec(item.trim());
    const code = match?.[2];
    if (match === null || code === undefined) {
      return null;
    }
    const ordinalText = match[1];
    const ordinal = ordinalText === undefined ? null : Number(ordinalText);
    if (ordinal === 0) {
      return null;
    }
    items.push({ ordinal, weekday: weekdayIndex(code) });
  }
  return items;
}

/** 月初から数えて第何の曜日か（1 始まり）。 */
function ordinalFromMonthStart(parts: LocalParts): number {
  return Math.floor((parts.day - 1) / 7) + 1;
}

/** 月末から数えて第何の曜日か（-1 が最終）。 */
function ordinalFromMonthEnd(parts: LocalParts): number {
  return -(Math.floor((parts.daysInMonth - parts.day) / 7) + 1);
}

/**
 * {@link planParts} / {@link planTimeParts} に渡す移動の内容。
 *
 * `from` / `to` は、書き換えの基準にするルールのオカレンス 1 回の移動前後の現地日時
 * （{@link planRule} が選ぶ）。
 */
interface ShiftInput {
  /** FREQ の値（大文字）。 */
  readonly frequency: string;
  /** パラメータ名 → 値。 */
  readonly values: ReadonlyMap<string, string>;
  /** 基準にするオカレンスの移動前の現地日時。 */
  readonly from: LocalParts;
  /** 基準にするオカレンスの移動後の現地日時。 */
  readonly to: LocalParts;
  /** 基準にするオカレンスの移動量（ミリ秒）。 */
  readonly deltaMs: number;
  /** シリーズの起点の移動前の現地日時。 */
  readonly seriesStart: LocalParts;
}

/**
 * 時刻を固定する部分（`BYHOUR` / `BYMINUTE` / `BYSECOND`）の書き換えを `plan` に積む。
 *
 * オカレンスの時刻は「ルールが固定する成分」と「起点から決まる成分」の組み合わせで決まる。
 * 単一値の部分は全オカレンスがその値を共有するので、基準にするオカレンスの移動後の成分へ
 * 置き換えればよい。複数値の部分は、移動でその成分が変わらないならそのままでよく、
 * 変わる場合は 1 日より短い周期で時間単位の移動に限り、全値を同じだけ回せる。
 *
 * 下位の成分からの繰り上がり（秒 → 分、分 → 時、時 → 日）がオカレンスごとに異なると
 * 1 つの値の対応が定まらないため、その場合は書き換えられない。
 *
 * @returns 書き換えられない場合は `null`。書き換えられる場合は、日への繰り上がりが
 *   全オカレンスで同じかどうか
 */
function planTimeParts(input: ShiftInput, plan: Map<string, string>): boolean | null {
  const { frequency, values, from, to, deltaMs } = input;
  const seconds = parseIntegerList(values.get('BYSECOND'), UNSIGNED_INTEGER_PATTERN, 0, 59);
  const minutes = parseIntegerList(values.get('BYMINUTE'), UNSIGNED_INTEGER_PATTERN, 0, 59);
  const hours = parseIntegerList(values.get('BYHOUR'), UNSIGNED_INTEGER_PATTERN, 0, 23);
  if (seconds === null || minutes === null || hours === null) {
    return null;
  }
  const subDaily = SUB_DAILY_FREQUENCIES.has(frequency);
  const isSingle = (list: number[] | undefined): boolean => list?.length === 1;
  const isMultiple = (list: number[] | undefined): boolean => (list?.length ?? 0) > 1;

  // 各成分がオカレンスごとに異なり得るか（複数値の指定、または周期そのものが動かす成分）
  const secondVaries = isMultiple(seconds) || (frequency === 'SECONDLY' && !isSingle(seconds));
  const minuteVaries =
    isMultiple(minutes) ||
    ((frequency === 'MINUTELY' || frequency === 'SECONDLY') && !isSingle(minutes));
  const hourVaries = isMultiple(hours) || (subDaily && !isSingle(hours));

  // 基準にするオカレンスの各成分の変化量
  const secondDelta = mod(to.seconds - from.seconds, 60);
  const minuteDelta = mod(to.minutes - from.minutes, 60);
  const hourDelta = mod(to.hours - from.hours, 24);

  // 上位の成分への繰り上がりが全オカレンスで同じか。成分が共有されている場合と、
  // その成分が移動で変わらない（変化量が 0 か 1 周）場合は同じになる
  const minuteCarryUniform = deltaMs % MINUTE_MS === 0 || !secondVaries || secondDelta === 0;
  const hourCarryUniform =
    deltaMs % HOUR_MS === 0 || (minuteCarryUniform && (!minuteVaries || minuteDelta === 0));
  const dayCarryUniform =
    deltaMs % DAY_MS === 0 || (hourCarryUniform && (!hourVaries || hourDelta === 0));

  if (seconds !== undefined && secondDelta !== 0) {
    if (seconds.length !== 1 || seconds[0] !== from.seconds) {
      return null;
    }
    plan.set('BYSECOND', String(to.seconds));
  }
  if (minutes !== undefined) {
    if (!minuteCarryUniform) {
      return null;
    }
    if (minuteDelta !== 0) {
      if (minutes.length !== 1 || minutes[0] !== from.minutes) {
        return null;
      }
      plan.set('BYMINUTE', String(to.minutes));
    }
  }
  if (hours !== undefined) {
    if (!hourCarryUniform) {
      return null;
    }
    if (hourDelta !== 0) {
      if (subDaily && deltaMs % HOUR_MS === 0) {
        // 周期が 1 日より短いルールでは BYHOUR は「どの時に発生させるか」の絞り込みなので、
        // 時間単位の移動なら全値を同じだけ回せば各オカレンスが同じだけ動く
        plan.set('BYHOUR', hours.map((hour) => String(mod(hour + hourDelta, 24))).join(','));
      } else if (hours.length === 1 && hours[0] === from.hours) {
        plan.set('BYHOUR', String(to.hours));
      } else {
        return null;
      }
    }
  }
  return dayCarryUniform;
}

/**
 * WEEKLY の `BYDAY`（序数なしの曜日の集合）を、動かした日数だけ回す書き換えを `plan` に積む。
 *
 * INTERVAL が 2 以上のときは、週の境界（WKST）をまたぐ曜日とまたがない曜日が混ざると
 * 「何週おきか」の位相がオカレンスごとにずれるため、書き換えられない。
 *
 * @returns 書き換えられない場合は `false`
 */
function planWeeklyDays(input: ShiftInput, dayDelta: number, plan: Map<string, string>): boolean {
  const { values, from, seriesStart } = input;
  const items = parseWeekdayItems(values.get('BYDAY'));
  if (items === null || items.some((item) => item.ordinal !== null)) {
    return false;
  }
  const rotation = mod(dayDelta, 7);
  if (rotation === 0) {
    // 週単位の移動では曜日は変わらない
    return true;
  }
  const interval = parseIntegerList(
    values.get('INTERVAL') ?? '1',
    UNSIGNED_INTEGER_PATTERN,
    1,
    Number.MAX_SAFE_INTEGER,
  );
  if (interval === null || interval === undefined || interval.length !== 1) {
    return false;
  }
  if (interval[0] !== 1) {
    const weekStart = weekdayIndex(values.get('WKST') ?? 'MO');
    if (weekStart === -1) {
      return false;
    }
    /** その曜日のオカレンスが、移動で何週先（前）の週へ移るか。 */
    const weekCarry = (weekday: number): number =>
      Math.floor((mod(weekday - weekStart, 7) + dayDelta) / 7);
    const expected = weekCarry(from.weekday);
    // 起点の曜日も含める（ルールに一致しない起点でも、週の数え始めは起点の週になるため）
    const weekdays = [...items.map((item) => item.weekday), seriesStart.weekday];
    if (weekdays.some((weekday) => weekCarry(weekday) !== expected)) {
      return false;
    }
  }
  plan.set('BYDAY', items.map((item) => weekdayCode(item.weekday + rotation)).join(','));
  return true;
}

/**
 * 日数の移動で表せる範囲で、日時を固定する部分（`BY*`）の書き換えを求める。
 *
 * 一部だけを書き換えるとオカレンスごとに移動量が食い違うため、1 つでも書き換えられない
 * 部分があれば全体を書き換えない（`null`）。日を固定する部分のうち日数の移動で表せるのは
 * WEEKLY の `BYDAY`（序数なしの曜日）だけで、月・年単位の位置は {@link detectMonthlyMove} が扱う。
 *
 * @returns パラメータ名 → 新しい値。書き換えられない場合は `null`
 */
function planParts(input: ShiftInput): Map<string, string> | null {
  const plan = new Map<string, string>();
  const dayCarryUniform = planTimeParts(input, plan);
  if (dayCarryUniform === null) {
    return null;
  }
  const pinned = DAY_PINNING_PARTS.filter((name) => input.values.has(name));
  if (pinned.length === 0) {
    // 日を固定する部分がなければ、オカレンスの日は起点から決まる
    return plan;
  }
  if (!dayCarryUniform) {
    return null;
  }
  const dayDelta = input.to.dayNumber - input.from.dayNumber;
  if (dayDelta === 0) {
    return plan;
  }
  const adjusted =
    input.frequency === 'WEEKLY' &&
    pinned.length === 1 &&
    pinned[0] === 'BYDAY' &&
    planWeeklyDays(input, dayDelta, plan);
  return adjusted ? plan : null;
}

/** 現地日時のミリ秒を、その日の 0:00 へ切り捨てる。 */
function floorDay(ms: number): number {
  return Math.floor(ms / DAY_MS) * DAY_MS;
}

/** 通算月（年 × 12 + 月 − 1）。月をまたぐ移動量の計算に使う。 */
function monthIndexOf(parts: LocalParts): number {
  return parts.year * 12 + parts.month - 1;
}

/** 通算月の `day` 日の 0:00（ミリ秒。2 桁年の誤変換を避けるため setter 経由で組み立てる）。 */
function dayMsAt(monthIndex: number, day: number): number {
  const date = new Date(0);
  date.setUTCFullYear(Math.floor(monthIndex / 12), mod(monthIndex, 12), day);
  return date.getTime();
}

/** 通算月の日数。 */
function daysInMonthAt(monthIndex: number): number {
  // 翌月の 0 日 = 当月の末日
  return new Date(dayMsAt(monthIndex + 1, 0)).getUTCDate();
}

/**
 * 月内の位置。「n 日」または「第 n ○曜日」（負の序数は月末から数える）。
 */
type MonthPosition =
  | { readonly kind: 'day'; readonly day: number }
  | { readonly kind: 'weekday'; readonly ordinal: number; readonly weekday: number };

/** 日付が月内の位置に一致するか。 */
function isOnPosition(position: MonthPosition, parts: LocalParts): boolean {
  if (position.kind === 'day') {
    return parts.day === position.day;
  }
  const ordinal = position.ordinal < 0 ? ordinalFromMonthEnd(parts) : ordinalFromMonthStart(parts);
  return parts.weekday === position.weekday && ordinal === position.ordinal;
}

/** 通算月における月内の位置の日。その月に位置の日がなければ `null`（31 日・第 5 ○曜日など）。 */
function positionDay(position: MonthPosition, monthIndex: number): number | null {
  const length = daysInMonthAt(monthIndex);
  if (position.kind === 'day') {
    return position.day <= length ? position.day : null;
  }
  if (position.ordinal > 0) {
    const firstWeekday = localParts(new Date(dayMsAt(monthIndex, 1))).weekday;
    const day = 1 + mod(position.weekday - firstWeekday, 7) + (position.ordinal - 1) * 7;
    return day <= length ? day : null;
  }
  const lastWeekday = localParts(new Date(dayMsAt(monthIndex, length))).weekday;
  const day = length - mod(lastWeekday - position.weekday, 7) + (position.ordinal + 1) * 7;
  return day >= 1 ? day : null;
}

/** 通算月における月内の位置の日の 0:00（ミリ秒）。位置の日がない月は末日で代える。 */
function positionDayMs(position: MonthPosition, monthIndex: number): number {
  return dayMsAt(monthIndex, positionDay(position, monthIndex) ?? daysInMonthAt(monthIndex));
}

/** 起点を「新しい位置の日がある月」へ進める回数の上限（グレゴリオ暦の 1 周期 = 400 年分）。 */
const MAX_START_ADVANCES = 400;

/**
 * 月内の位置を 1 つだけ持つ MONTHLY / YEARLY のルールの移動。
 *
 * 対象オカレンスの移動を、暦の月数（{@link MonthlyMove.monthDelta}）と月内の位置の変化
 * （{@link MonthlyMove.oldPosition} → {@link MonthlyMove.newPosition}）へ分けて持つ。
 */
interface MonthlyMove {
  /** 移動前の月内の位置。 */
  readonly oldPosition: MonthPosition;
  /** 移動後の月内の位置（対象オカレンスの移動先の日付の位置）。 */
  readonly newPosition: MonthPosition;
  /** YEARLY の場合の、移動前のオカレンスの月（1〜12）。MONTHLY は `null`。 */
  readonly oldMonth: number | null;
  /** 1 周期の月数（MONTHLY は 1、YEARLY は 12）。 */
  readonly periodMonths: number;
  /** オカレンスの間隔の月数（周期 × INTERVAL）。 */
  readonly stepMonths: number;
  /** 対象オカレンスが動いた暦の月数。 */
  readonly monthDelta: number;
  /** 対象オカレンスの日の差（位置に一致しない日付に使う）。 */
  readonly dayDelta: number;
}

/** 日付が移動前のルールの位置（YEARLY は月も）に一致するか。 */
function isOnOldPosition(move: MonthlyMove, parts: LocalParts): boolean {
  return (
    (move.oldMonth === null || parts.month === move.oldMonth) &&
    isOnPosition(move.oldPosition, parts)
  );
}

/**
 * 日（0:00 のミリ秒）を、月数と月内の位置で動かす。
 *
 * - 移動前の位置に一致する日 — 動かした月の、新しい位置の日（その月にない場合は末日）
 * - それ以外の日 — 動かした月の、対象オカレンスの日の差だけ動かした日（月の中へ収める）
 */
function mapDayByMonth(move: MonthlyMove, dayMs: number): number {
  const parts = localParts(new Date(dayMs));
  const monthIndex = monthIndexOf(parts) + move.monthDelta;
  if (isOnOldPosition(move, parts)) {
    return positionDayMs(move.newPosition, monthIndex);
  }
  const day = Math.min(Math.max(parts.day + move.dayDelta, 1), daysInMonthAt(monthIndex));
  return dayMsAt(monthIndex, day);
}

/**
 * シリーズの起点の日を動かす。{@link mapDayByMonth} と同じだが、移動前の位置に一致する起点で
 * 動かした月に新しい位置の日がない場合は、オカレンスの間隔ずつ先の、その日がある月へ進める。
 */
function mapStartDayByMonth(move: MonthlyMove, dayMs: number): number {
  const parts = localParts(new Date(dayMs));
  if (!isOnOldPosition(move, parts)) {
    return mapDayByMonth(move, dayMs);
  }
  let monthIndex = monthIndexOf(parts) + move.monthDelta;
  for (let advance = 0; advance < MAX_START_ADVANCES; advance += 1) {
    const day = positionDay(move.newPosition, monthIndex);
    if (day !== null) {
      return dayMsAt(monthIndex, day);
    }
    monthIndex += move.stepMonths;
  }
  return mapDayByMonth(move, dayMs);
}

/**
 * `UNTIL`（現地日時のミリ秒）を、月数と月内の位置で動かす。
 *
 * `UNTIL` 以前の最後の周期のオカレンスを基準に、そのオカレンスからの経過時間を保って動かす。
 * 月によってオカレンスの間隔が異なるので、次の周期の新しいオカレンスの日には届かないよう抑える
 * （動かした後も、同じ回までを含む）。
 *
 * @param timeShiftMs - ルールのオカレンスの時刻の移動量
 * @param dateOnly - 日付のみの形式か（抑えた値を 0:00 へ切り捨てて、日付のみで表せるようにする）
 */
function mapUntilByMonth(
  move: MonthlyMove,
  untilMs: number,
  timeShiftMs: number,
  dateOnly: boolean,
): number {
  const parts = localParts(new Date(untilMs));
  let period = move.oldMonth === null ? monthIndexOf(parts) : parts.year * 12 + move.oldMonth - 1;
  if (positionDayMs(move.oldPosition, period) > floorDay(untilMs)) {
    period -= move.periodMonths;
  }
  const moved =
    positionDayMs(move.newPosition, period + move.monthDelta) +
    (untilMs - positionDayMs(move.oldPosition, period)) +
    timeShiftMs;
  const limit =
    positionDayMs(move.newPosition, period + move.periodMonths + move.monthDelta) - SECOND_MS;
  if (moved <= limit) {
    return moved;
  }
  return dateOnly ? floorDay(limit) : limit;
}

/**
 * ルールが月内の位置を 1 つだけ持つ MONTHLY / YEARLY で、対象オカレンスがその位置にある場合に、
 * 月数と月内の位置による移動を求める。
 *
 * 対応する形:
 * - `BYMONTHDAY` / `BYDAY` / `BYMONTH` などの日を固定する部分を持たない MONTHLY / YEARLY
 *   （位置は起点の日。YEARLY は起点の月日）
 * - MONTHLY の単一の正の `BYMONTHDAY`
 * - MONTHLY の単一の序数付き `BYDAY`（`2TU` / `-1FR`。月末から数える指定は月末から数えたまま）
 * - YEARLY の単一の `BYMONTH` + 単一の正の `BYMONTHDAY`
 *
 * @param pinned - ルールが持つ、日を固定するパラメータの名前
 * @param target - 対象オカレンスの移動前の現地日時
 * @param moved - 対象オカレンスの移動後の現地日時
 * @param start - シリーズの起点の移動前の現地日時
 * @returns 対応しない形、または対象オカレンスが位置にない場合は `null`
 */
function detectMonthlyMove(
  frequency: string,
  values: ReadonlyMap<string, string>,
  pinned: readonly string[],
  target: LocalParts,
  moved: LocalParts,
  start: LocalParts,
): MonthlyMove | null {
  const yearly = frequency === 'YEARLY';
  if (!yearly && frequency !== 'MONTHLY') {
    return null;
  }
  const interval = parseIntegerList(
    values.get('INTERVAL') ?? '1',
    UNSIGNED_INTEGER_PATTERN,
    1,
    Number.MAX_SAFE_INTEGER,
  );
  const step = interval?.length === 1 ? interval[0] : undefined;
  if (step === undefined) {
    return null;
  }
  /** 単一値のパラメータが `expected` と一致するか。 */
  const isSingle = (name: string, pattern: RegExp, max: number, expected: number): boolean => {
    const list = parseIntegerList(values.get(name), pattern, 1, max);
    return list?.length === 1 && list[0] === expected;
  };

  let oldPosition: MonthPosition;
  if (pinned.length === 0) {
    if (target.day !== start.day || (yearly && target.month !== start.month)) {
      return null;
    }
    oldPosition = { kind: 'day', day: target.day };
  } else if (yearly) {
    if (
      pinned.length !== 2 ||
      !isSingle('BYMONTH', UNSIGNED_INTEGER_PATTERN, 12, target.month) ||
      !isSingle('BYMONTHDAY', SIGNED_INTEGER_PATTERN, 31, target.day)
    ) {
      return null;
    }
    oldPosition = { kind: 'day', day: target.day };
  } else if (pinned.length === 1 && pinned[0] === 'BYMONTHDAY') {
    if (!isSingle('BYMONTHDAY', SIGNED_INTEGER_PATTERN, 31, target.day)) {
      return null;
    }
    oldPosition = { kind: 'day', day: target.day };
  } else if (pinned.length === 1 && pinned[0] === 'BYDAY') {
    const items = parseWeekdayItems(values.get('BYDAY'));
    const item = items?.length === 1 ? items[0] : undefined;
    if (item === undefined || item.ordinal === null) {
      return null;
    }
    oldPosition = { kind: 'weekday', ordinal: item.ordinal, weekday: item.weekday };
    if (!isOnPosition(oldPosition, target)) {
      return null;
    }
  } else {
    return null;
  }

  const newPosition: MonthPosition =
    oldPosition.kind === 'day'
      ? { kind: 'day', day: moved.day }
      : {
          kind: 'weekday',
          // 月末から数える指定（負の序数）は、移動後も月末から数える
          ordinal:
            oldPosition.ordinal < 0 ? ordinalFromMonthEnd(moved) : ordinalFromMonthStart(moved),
          weekday: moved.weekday,
        };
  const periodMonths = yearly ? 12 : 1;
  return {
    oldPosition,
    newPosition,
    oldMonth: yearly ? target.month : null,
    periodMonths,
    stepMonths: periodMonths * step,
    monthDelta: monthIndexOf(moved) - monthIndexOf(target),
    dayDelta: moved.day - target.day,
  };
}

/** 月内の位置を表す部分（`BYMONTHDAY` / `BYDAY` / `BYMONTH`）の、新しい位置への書き換えを `plan` に積む。 */
function planMonthPosition(
  move: MonthlyMove,
  values: ReadonlyMap<string, string>,
  moved: LocalParts,
  plan: Map<string, string>,
): void {
  const { oldPosition, newPosition } = move;
  if (newPosition.kind === 'day') {
    if (
      values.has('BYMONTHDAY') &&
      oldPosition.kind === 'day' &&
      newPosition.day !== oldPosition.day
    ) {
      plan.set('BYMONTHDAY', String(newPosition.day));
    }
  } else if (
    oldPosition.kind !== 'weekday' ||
    newPosition.ordinal !== oldPosition.ordinal ||
    newPosition.weekday !== oldPosition.weekday
  ) {
    plan.set('BYDAY', `${newPosition.ordinal}${weekdayCode(newPosition.weekday)}`);
  }
  if (values.has('BYMONTH') && move.oldMonth !== null && moved.month !== move.oldMonth) {
    plan.set('BYMONTH', String(moved.month));
  }
}

/**
 * ルールのオカレンスの時刻。
 *
 * 対象オカレンスの時刻がルールのオカレンスの時刻と異なる場合（別の時刻の RDATE を動かす、
 * 起点の時刻が `BYHOUR` と一致しない、など）に、日への繰り上がりと `BYHOUR` / `BYMINUTE` /
 * `BYSECOND` の書き換えを、対象ではなくルールのオカレンスの時刻から求めるために使う。
 */
interface RuleTime {
  /** 対象オカレンスの時刻が、ルールのオカレンスの時刻として成り立つか。 */
  readonly matchesTarget: boolean;
  /** ルールのオカレンスの時刻（0:00 からのミリ秒）。固定する値が複数ある成分は最初の値。 */
  readonly timeMs: number;
}

/** ルールのオカレンスの時刻を求める（固定されない成分は起点の成分）。 */
function ruleTimeOf(
  frequency: string,
  values: ReadonlyMap<string, string>,
  target: LocalParts,
  start: LocalParts,
): RuleTime {
  // 解釈できない値は「指定なし」として読む（書き換えの可否は planTimeParts が判定する）
  const hours =
    parseIntegerList(values.get('BYHOUR'), UNSIGNED_INTEGER_PATTERN, 0, 23) ?? undefined;
  const minutes =
    parseIntegerList(values.get('BYMINUTE'), UNSIGNED_INTEGER_PATTERN, 0, 59) ?? undefined;
  const seconds =
    parseIntegerList(values.get('BYSECOND'), UNSIGNED_INTEGER_PATTERN, 0, 59) ?? undefined;
  // 固定されず、周期そのものも動かさない成分は、全オカレンスが起点と同じ値になる
  const hourMatches =
    hours === undefined
      ? SUB_DAILY_FREQUENCIES.has(frequency) || target.hours === start.hours
      : hours.includes(target.hours);
  const minuteMatches =
    minutes === undefined
      ? frequency === 'MINUTELY' || frequency === 'SECONDLY' || target.minutes === start.minutes
      : minutes.includes(target.minutes);
  const secondMatches =
    seconds === undefined
      ? frequency === 'SECONDLY' || target.seconds === start.seconds
      : seconds.includes(target.seconds);
  return {
    matchesTarget:
      hourMatches && minuteMatches && secondMatches && target.milliseconds === start.milliseconds,
    timeMs:
      (hours?.[0] ?? start.hours) * HOUR_MS +
      (minutes?.[0] ?? start.minutes) * MINUTE_MS +
      (seconds?.[0] ?? start.seconds) * SECOND_MS +
      start.milliseconds,
  };
}

/** 数値を指定桁数のゼロ埋め文字列にする。 */
function pad(value: number, length: number): string {
  return String(value).padStart(length, '0');
}

/**
 * `UNTIL` の値を `map` で動かした値を返す。
 *
 * - `UNTIL` は秒精度のため、1 秒未満の端数は直後の整数秒へ切り上げる（切り捨てると、
 *   端数を持つ最後のオカレンスが `UNTIL` を超えて失われる）
 * - 日付のみの形式は、動かした値が 0:00 ちょうどなら日付のみのまま保つ
 *
 * @param map - 現地日時のミリ秒を動かす関数（第 2 引数は日付のみの形式かどうか）
 * @returns 新しい値。解釈できない値・表現できない年になる場合は `null`
 */
function shiftUntilValue(
  value: string,
  map: (untilMs: number, dateOnly: boolean) => number,
): string | null {
  const match = UNTIL_PATTERN.exec(value);
  if (match === null) {
    return null;
  }
  const dateOnly = match[4] === undefined;
  const until = new Date(0);
  until.setUTCFullYear(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  until.setUTCHours(Number(match[4] ?? 0), Number(match[5] ?? 0), Number(match[6] ?? 0), 0);
  const shifted = new Date(Math.ceil(map(until.getTime(), dateOnly) / SECOND_MS) * SECOND_MS);
  const year = shifted.getUTCFullYear();
  if (Number.isNaN(year) || year < 0 || year > 9999) {
    return null;
  }
  const date = `${pad(year, 4)}${pad(shifted.getUTCMonth() + 1, 2)}${pad(shifted.getUTCDate(), 2)}`;
  if (dateOnly && shifted.getTime() % DAY_MS === 0) {
    return date;
  }
  const time = `${pad(shifted.getUTCHours(), 2)}${pad(shifted.getUTCMinutes(), 2)}${pad(shifted.getUTCSeconds(), 2)}`;
  return `${date}T${time}Z`;
}

/** 対象オカレンスの移動の内容（現地日時はすべて UTC の成分に載せたミリ秒）。 */
interface MoveBasis {
  /** 対象オカレンスの移動前の現地日時。 */
  readonly fromMs: number;
  /** 対象オカレンスの移動後の現地日時。 */
  readonly toMs: number;
  /** シリーズの起点の移動前の現地日時。 */
  readonly startMs: number;
  /** 時刻を落として日付だけにする移動か。 */
  readonly dropTime: boolean;
  /** 対象オカレンスの時刻（0:00 からのミリ秒）の差。時刻を落とす移動では 0。 */
  readonly timeDeltaMs: number;
}

/** 1 つのルールについて決めた、日時値とルールの動かし方。 */
interface RulePlan {
  /** 分解したルール。解釈できない（またはルールがない）場合は `null`。 */
  readonly parsed: ParsedRule | null;
  /** 日時を固定する部分の書き換え（パラメータ名 → 新しい値）。 */
  readonly replacements: ReadonlyMap<string, string>;
  /** 日（0:00 のミリ秒）の対応。 */
  readonly mapDay: (dayMs: number) => number;
  /** シリーズの起点の日の対応。 */
  readonly mapStartDay: (dayMs: number) => number;
  /** `UNTIL`（現地日時のミリ秒）の対応。 */
  readonly mapUntil: (untilMs: number, dateOnly: boolean) => number;
}

/** ルールに対する移動の計画を立てる。 */
function planRule(rrule: string | undefined, basis: MoveBasis): RulePlan {
  const fromDayMs = floorDay(basis.fromMs);
  const toDayMs = floorDay(basis.toMs);
  const dayDeltaMs = toDayMs - fromDayMs;
  const mapDay = (dayMs: number): number => dayMs + dayDeltaMs;
  const parsed = rrule === undefined ? null : parseRule(rrule);
  const frequency = parsed?.values.get('FREQ')?.toUpperCase();
  if (parsed === null || frequency === undefined || !FREQUENCIES.has(frequency)) {
    return {
      parsed: null,
      replacements: new Map(),
      mapDay,
      mapStartDay: mapDay,
      mapUntil: (untilMs) => untilMs,
    };
  }
  const { values } = parsed;
  const target = localParts(new Date(basis.fromMs));
  const start = localParts(new Date(basis.startMs));
  const ruleTime = ruleTimeOf(frequency, values, target, start);
  // 基準にするルールのオカレンスの時刻。対象がルールの時刻にあれば対象自身の時刻を使う
  const referenceTimeMs = ruleTime.matchesTarget ? basis.fromMs - fromDayMs : ruleTime.timeMs;
  const pinned = DAY_PINNING_PARTS.filter((name) => values.has(name));

  // 月内の位置を 1 つだけ持つ MONTHLY / YEARLY: 月数と月内の位置で動かす。ルールのオカレンスの
  // 時刻が日をまたがずに動く場合に限る（movedTimeMs = ルールのオカレンスの移動後の時刻）
  const monthly = detectMonthlyMove(
    frequency,
    values,
    pinned,
    target,
    localParts(new Date(basis.toMs)),
    start,
  );
  const movedTimeMs = basis.dropTime ? 0 : referenceTimeMs + basis.timeDeltaMs;
  if (monthly !== null && movedTimeMs >= 0 && movedTimeMs < DAY_MS) {
    const ruleFromMs = fromDayMs + referenceTimeMs;
    const ruleToMs = toDayMs + movedTimeMs;
    const moved = localParts(new Date(ruleToMs));
    const plan = new Map<string, string>();
    const dayCarryUniform = planTimeParts(
      {
        frequency,
        values,
        from: localParts(new Date(ruleFromMs)),
        to: moved,
        deltaMs: ruleToMs - ruleFromMs,
        seriesStart: start,
      },
      plan,
    );
    if (dayCarryUniform === true) {
      planMonthPosition(monthly, values, moved, plan);
      const timeShiftMs = movedTimeMs - referenceTimeMs;
      return {
        parsed,
        replacements: plan,
        mapDay: (dayMs) => mapDayByMonth(monthly, dayMs),
        mapStartDay: (dayMs) => mapStartDayByMonth(monthly, dayMs),
        mapUntil: (untilMs, dateOnly) => mapUntilByMonth(monthly, untilMs, timeShiftMs, dateOnly),
      };
    }
  }

  // それ以外: 対象オカレンスの現地日時の差をそのまま及ぼす。ルールの書き換えは、ルールの
  // オカレンス（対象がルールの時刻にあれば対象自身、なければ起点の日のオカレンス）を基準に求める
  const ruleFromMs = ruleTime.matchesTarget
    ? basis.fromMs
    : floorDay(basis.startMs) + ruleTime.timeMs;
  const ruleToMs = basis.dropTime
    ? floorDay(ruleFromMs) + dayDeltaMs
    : ruleFromMs + (basis.toMs - basis.fromMs);
  const replacements =
    planParts({
      frequency,
      values,
      from: localParts(new Date(ruleFromMs)),
      to: localParts(new Date(ruleToMs)),
      deltaMs: ruleToMs - ruleFromMs,
      seriesStart: start,
    }) ?? new Map<string, string>();
  return {
    parsed,
    replacements,
    mapDay,
    mapStartDay: mapDay,
    mapUntil: (untilMs) => untilMs + (ruleToMs - ruleFromMs),
  };
}

/** 計画に従って RRULE 文字列を書き換える。何も書き換えない場合は引数の文字列をそのまま返す。 */
function rewriteRule(rrule: string, plan: RulePlan): string {
  const { parsed } = plan;
  if (parsed === null) {
    return rrule;
  }
  const replacements = new Map(plan.replacements);
  const until = parsed.values.get('UNTIL');
  if (until !== undefined) {
    const shifted = shiftUntilValue(until, plan.mapUntil);
    if (shifted !== null) {
      replacements.set('UNTIL', shifted);
    }
  }
  if (replacements.size === 0) {
    return rrule;
  }
  const body = parsed.tokens.map((token) => {
    const replacement = replacements.get(token.name);
    return replacement === undefined ? token.raw : `${token.name}=${replacement}`;
  });
  return `${parsed.prefix}${body.join(';')}`;
}

/**
 * シリーズ全体の移動。対象オカレンスの移動に合わせて、シリーズ内の日時値とルールを動かす。
 *
 * 日時はすべて「UTC 成分が現地時刻の成分と一致する `Date`」（イベントのタイムゾーンに
 * おける現地日時を UTC の成分に載せた値。終日は日付キーの UTC 0:00）で受け渡す。
 */
export interface SeriesMove {
  /**
   * シリーズ内の日時値（EXDATE・RDATE・オーバーライドの `originalStart` など）を動かす。
   *
   * @param local - 移動前の現地日時
   * @returns 移動後の現地日時
   */
  mapLocal: (local: Date) => Date;
  /**
   * シリーズの起点を動かす。{@link SeriesMove.mapLocal} と同じだが、月内の位置で動かす場合に、
   * 動かした月に新しい位置の日がなければ、オカレンスの間隔ずつ先の、その日がある月へ進める。
   *
   * @param local - 移動前の起点の現地日時
   * @returns 移動後の起点の現地日時
   */
  mapStart: (local: Date) => Date;
  /**
   * RRULE 文字列を移動に合わせて書き換える。計画を立てたルールと同じ形のルール
   * （`COUNT` / `UNTIL` だけが異なるものなど）を渡す。
   *
   * @param rrule - RRULE 文字列（`'RRULE:'` プレフィックスの有無を問わない）
   * @returns 書き換え後の RRULE 文字列
   */
  shiftRule: (rrule: string) => string;
}

/**
 * 対象オカレンスの移動（`from` → `to`）から、シリーズ全体の移動を計画する。
 *
 * 日時値の動かし方:
 * - 通常は、対象オカレンスの現地日時の差（`to - from`）だけ動かす
 * - `dropTime` の移動では、各値を「その値の日付 + 対象オカレンスが動いた日数」の 0:00 にする
 * - ルールが月内の位置を 1 つだけ持つ MONTHLY / YEARLY で、対象オカレンスがその位置にある
 *   場合は、対象オカレンスの移動を「暦の月数」「月内の位置の変化」「時刻の差」に分けて動かす。
 *   移動前の位置にある日付は、動かした月の新しい位置の日（その月にない場合は末日）へ、
 *   それ以外の日付は、動かした月の「対象オカレンスの日の差だけ動かした日」（月の中へ収める）へ
 *   移し、時刻の差を足す。対応する形は次のとおり
 *   - 日を固定する部分（`BYMONTHDAY` / `BYDAY` / `BYMONTH` など）を持たない MONTHLY / YEARLY
 *     （位置は起点の日。YEARLY は起点の月日）
 *   - MONTHLY の単一の正の `BYMONTHDAY`、MONTHLY の単一の序数付き `BYDAY`（`2TU` / `-1FR`）
 *   - YEARLY の単一の `BYMONTH` + 単一の正の `BYMONTHDAY`
 *
 * ルールの書き換え（{@link SeriesMove.shiftRule}）:
 * - `UNTIL` は、動かした後も同じオカレンスまでを含むように動かす
 * - 日時を固定する部分は、次の形に限り書き換える。1 つでも書き換えられない部分があれば、
 *   どの部分も書き換えない（`UNTIL` だけが動く）
 *   - WEEKLY の `BYDAY`（序数なしの曜日）— ルールのオカレンスが動いた日数だけ全曜日を回す
 *   - 月内の位置で動かす場合の `BYMONTHDAY` / 序数付き `BYDAY` / `BYMONTH` — 対象オカレンスの
 *     移動先の日付の位置にする（月末から数える `BYDAY` は月末から数えたまま）
 *   - 単一値の `BYHOUR` / `BYMINUTE` / `BYSECOND` — ルールのオカレンスの移動後の時刻の成分にする
 *   - HOURLY / MINUTELY / SECONDLY の `BYHOUR` — 時間単位の移動なら全値を同じだけ回す
 * - 日への繰り上がりと時刻の書き換えは、ルールのオカレンスの時刻（`BYHOUR` などが固定する
 *   時刻。固定されない成分は起点の時刻）を基準に求める。対象オカレンスがルールと異なる時刻に
 *   あっても（別の時刻の RDATE など）、ルールのオカレンスが動く分だけを書き換える
 * - 書き換えないパラメータ・`RRULE:` プレフィックスは元の表記を保つ。何も書き換えない
 *   場合は引数の文字列をそのまま返す。解釈できない文字列でも例外は投げず、そのまま返す
 *
 * @param params.rrule - シリーズの RRULE 文字列（ルールを持たないシリーズでは省略）
 * @param params.from - 対象オカレンスの移動前の現地日時
 * @param params.to - 対象オカレンスの移動後の現地日時
 * @param params.seriesStart - シリーズの起点の移動前の現地日時（省略時は `from`）
 * @param params.dropTime - 時刻を落として日付だけにする移動か（時間指定 → 終日の変換）
 * @returns シリーズ全体の移動
 * @example
 * ```ts
 * // 毎月 3 日 10:00 のシリーズで、3/3 のオカレンスを 2/25 へ動かす
 * const move = planSeriesMove({
 *   rrule: 'FREQ=MONTHLY;BYMONTHDAY=3',
 *   from: new Date('2026-03-03T10:00:00Z'),
 *   to: new Date('2026-02-25T10:00:00Z'),
 *   seriesStart: new Date('2026-02-03T10:00:00Z'),
 * });
 * move.mapLocal(new Date('2026-04-03T10:00:00Z')); // => 2026-03-25T10:00:00Z（1 か月前の 25 日）
 * move.shiftRule('FREQ=MONTHLY;BYMONTHDAY=3'); // => 'FREQ=MONTHLY;BYMONTHDAY=25'
 * ```
 */
export function planSeriesMove(params: {
  rrule?: string | undefined;
  from: Date;
  to: Date;
  seriesStart?: Date | undefined;
  dropTime?: boolean | undefined;
}): SeriesMove {
  const fromMs = params.from.getTime();
  const toMs = params.to.getTime();
  const dropTime = params.dropTime === true;
  if (Number.isNaN(fromMs) || Number.isNaN(toMs) || (!dropTime && fromMs === toMs)) {
    const keep = (local: Date): Date => new Date(local.getTime());
    return { mapLocal: keep, mapStart: keep, shiftRule: (rrule) => rrule };
  }
  const startTime = params.seriesStart?.getTime() ?? fromMs;
  const basis: MoveBasis = {
    fromMs,
    toMs,
    startMs: Number.isNaN(startTime) ? fromMs : startTime,
    dropTime,
    timeDeltaMs: dropTime ? 0 : toMs - floorDay(toMs) - (fromMs - floorDay(fromMs)),
  };
  const plan = planRule(params.rrule, basis);
  const mapWith =
    (mapDay: (dayMs: number) => number) =>
    (local: Date): Date => {
      const ms = local.getTime();
      const dayMs = floorDay(ms);
      return new Date(mapDay(dayMs) + (dropTime ? 0 : ms - dayMs + basis.timeDeltaMs));
    };
  return {
    mapLocal: mapWith(plan.mapDay),
    mapStart: mapWith(plan.mapStartDay),
    shiftRule: (rrule) =>
      rewriteRule(rrule, rrule === params.rrule ? plan : planRule(rrule, basis)),
  };
}

/**
 * 対象オカレンスの移動（`from` → `to`）に合わせて RRULE 文字列を書き換える。
 *
 * {@link planSeriesMove} の {@link SeriesMove.shiftRule} を 1 回だけ使う場合の短縮形
 * （書き換えの規則はそちらを参照）。
 *
 * @param rrule - RRULE 文字列（`'RRULE:'` プレフィックスの有無を問わない）
 * @param from - 対象オカレンスの移動前の現地日時
 * @param to - 対象オカレンスの移動後の現地日時
 * @param seriesStart - シリーズの起点の移動前の現地日時（省略時は `from`）
 * @returns 書き換え後の RRULE 文字列
 * @example
 * ```ts
 * // 月曜 9:00 のオカレンスを火曜 10:00 へ動かす
 * shiftRRule(
 *   'FREQ=WEEKLY;BYDAY=MO,WE;UNTIL=20260727T090000Z',
 *   new Date('2026-07-13T09:00:00Z'),
 *   new Date('2026-07-14T10:00:00Z'),
 * );
 * // => 'FREQ=WEEKLY;BYDAY=TU,TH;UNTIL=20260728T100000Z'
 * ```
 */
export function shiftRRule(rrule: string, from: Date, to: Date, seriesStart: Date = from): string {
  return planSeriesMove({ rrule, from, to, seriesStart }).shiftRule(rrule);
}
