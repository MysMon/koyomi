/**
 * @packageDocumentation
 * 繰り返しルール（RRULE 文字列）を、オカレンスの移動に合わせて書き換える内部モジュール。
 *
 * 「これ以降」「すべて」のスコープでオカレンスを動かすと、シリーズの起点（`start`）が
 * 同じだけ動く。ルールが曜日・日・時刻を固定する部分（`BYDAY` / `BYMONTHDAY` /
 * `BYHOUR` など）や終了条件（`UNTIL`）を持つ場合、起点だけを動かしてもオカレンスは
 * 固定された位置に残るため、ルール側も同じだけ動かす必要がある。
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
    month: monthIndex + 1,
    day: date.getUTCDate(),
    hours: date.getUTCHours(),
    minutes: date.getUTCMinutes(),
    seconds: date.getUTCSeconds(),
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

/** {@link planParts} に渡す移動の内容。 */
interface ShiftInput {
  /** FREQ の値（大文字）。 */
  readonly frequency: string;
  /** パラメータ名 → 値。 */
  readonly values: ReadonlyMap<string, string>;
  /** 対象オカレンスの移動前の現地日時。 */
  readonly from: LocalParts;
  /** 対象オカレンスの移動後の現地日時。 */
  readonly to: LocalParts;
  /** 移動量（ミリ秒）。 */
  readonly deltaMs: number;
  /** シリーズの起点の移動前の現地日時。 */
  readonly seriesStart: LocalParts;
}

/**
 * 時刻を固定する部分（`BYHOUR` / `BYMINUTE` / `BYSECOND`）の書き換えを `plan` に積む。
 *
 * オカレンスの時刻は「ルールが固定する成分」と「起点から決まる成分」の組み合わせで決まる。
 * 単一値の部分は全オカレンスがその値を共有するので、対象オカレンスの移動後の成分へ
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

  // 対象オカレンスの各成分の変化量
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
 * MONTHLY の「毎月 n 日」（単一の正の `BYMONTHDAY`）または「毎月第 n 曜日」（単一の序数付き
 * `BYDAY`）を、移動先の日付に合わせる書き換えを `plan` に積む。
 *
 * @returns 書き換えられない場合は `false`
 */
function planMonthlyDays(
  input: ShiftInput,
  pinned: readonly string[],
  plan: Map<string, string>,
): boolean {
  const { values, from, to } = input;
  if (pinned.length !== 1) {
    return false;
  }
  if (pinned[0] === 'BYMONTHDAY') {
    const days = parseIntegerList(values.get('BYMONTHDAY'), SIGNED_INTEGER_PATTERN, 1, 31);
    if (days === null || days === undefined || days.length !== 1 || days[0] !== from.day) {
      return false;
    }
    if (to.day !== from.day) {
      plan.set('BYMONTHDAY', String(to.day));
    }
    return true;
  }
  if (pinned[0] === 'BYDAY') {
    const items = parseWeekdayItems(values.get('BYDAY'));
    const item = items?.length === 1 ? items[0] : undefined;
    if (item === undefined || item.ordinal === null || item.weekday !== from.weekday) {
      return false;
    }
    // 月末から数える指定（負の序数）は、移動後も月末から数える
    const fromEnd = item.ordinal < 0;
    const current = fromEnd ? ordinalFromMonthEnd(from) : ordinalFromMonthStart(from);
    if (item.ordinal !== current) {
      return false;
    }
    const next = fromEnd ? ordinalFromMonthEnd(to) : ordinalFromMonthStart(to);
    if (next !== item.ordinal || to.weekday !== item.weekday) {
      plan.set('BYDAY', `${next}${weekdayCode(to.weekday)}`);
    }
    return true;
  }
  return false;
}

/**
 * YEARLY の「毎年 m 月 d 日」（単一の `BYMONTH` + 単一の正の `BYMONTHDAY`）を、移動先の
 * 月日に合わせる書き換えを `plan` に積む。
 *
 * @returns 書き換えられない場合は `false`
 */
function planYearlyDays(
  input: ShiftInput,
  pinned: readonly string[],
  plan: Map<string, string>,
): boolean {
  const { values, from, to } = input;
  if (pinned.length !== 2 || !values.has('BYMONTH') || !values.has('BYMONTHDAY')) {
    return false;
  }
  const months = parseIntegerList(values.get('BYMONTH'), UNSIGNED_INTEGER_PATTERN, 1, 12);
  const days = parseIntegerList(values.get('BYMONTHDAY'), SIGNED_INTEGER_PATTERN, 1, 31);
  if (
    months === null ||
    months === undefined ||
    months.length !== 1 ||
    months[0] !== from.month ||
    days === null ||
    days === undefined ||
    days.length !== 1 ||
    days[0] !== from.day
  ) {
    return false;
  }
  if (to.month !== from.month) {
    plan.set('BYMONTH', String(to.month));
  }
  if (to.day !== from.day) {
    plan.set('BYMONTHDAY', String(to.day));
  }
  return true;
}

/**
 * 日時を固定する部分（`BY*`）の書き換えを求める。
 *
 * 一部だけを書き換えるとオカレンスごとに移動量が食い違うため、1 つでも書き換えられない
 * 部分があれば全体を書き換えない（`null`）。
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
  let adjusted = false;
  if (input.frequency === 'WEEKLY') {
    adjusted =
      pinned.length === 1 && pinned[0] === 'BYDAY' && planWeeklyDays(input, dayDelta, plan);
  } else if (input.frequency === 'MONTHLY') {
    adjusted = planMonthlyDays(input, pinned, plan);
  } else if (input.frequency === 'YEARLY') {
    adjusted = planYearlyDays(input, pinned, plan);
  }
  return adjusted ? plan : null;
}

/** 数値を指定桁数のゼロ埋め文字列にする。 */
function pad(value: number, length: number): string {
  return String(value).padStart(length, '0');
}

/**
 * `UNTIL` の値を `deltaMs` だけ動かした値を返す。
 *
 * - `UNTIL` は秒精度のため、1 秒未満の端数は直後の整数秒へ切り上げる（切り捨てると、
 *   端数を持つ最後のオカレンスが `UNTIL` を超えて失われる）
 * - 日付のみの形式は、日単位の移動なら日付のみのまま保つ
 *
 * @returns 新しい値。解釈できない値・表現できない年になる場合は `null`
 */
function shiftUntilValue(value: string, deltaMs: number): string | null {
  const match = UNTIL_PATTERN.exec(value);
  if (match === null) {
    return null;
  }
  const dateOnly = match[4] === undefined;
  const until = new Date(0);
  until.setUTCFullYear(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  until.setUTCHours(Number(match[4] ?? 0), Number(match[5] ?? 0), Number(match[6] ?? 0), 0);
  const shifted = new Date(Math.ceil((until.getTime() + deltaMs) / SECOND_MS) * SECOND_MS);
  const year = shifted.getUTCFullYear();
  if (Number.isNaN(year) || year < 0 || year > 9999) {
    return null;
  }
  const date = `${pad(year, 4)}${pad(shifted.getUTCMonth() + 1, 2)}${pad(shifted.getUTCDate(), 2)}`;
  if (dateOnly && deltaMs % DAY_MS === 0) {
    return date;
  }
  const time = `${pad(shifted.getUTCHours(), 2)}${pad(shifted.getUTCMinutes(), 2)}${pad(shifted.getUTCSeconds(), 2)}`;
  return `${date}T${time}Z`;
}

/**
 * 対象オカレンスの移動（`from` → `to`）に合わせて、シリーズの全オカレンスが同じだけ
 * 動くように RRULE 文字列を書き換える。
 *
 * 日時はすべて「UTC 成分が現地時刻の成分と一致する `Date`」（イベントのタイムゾーンに
 * おける現地日時を UTC の成分に載せた値。終日は日付キーの UTC 0:00）で渡す。
 *
 * - `UNTIL` は移動量だけ動かす
 * - 日時を固定する部分は、次の形に限り書き換える。1 つでも書き換えられない部分があれば、
 *   どの部分も書き換えない（`UNTIL` だけが動く）
 *   - WEEKLY の `BYDAY`（序数なしの曜日）— 動かした日数だけ全曜日を回す
 *   - MONTHLY の単一の正の `BYMONTHDAY` — 対象オカレンスの日と一致すれば移動先の日にする
 *   - MONTHLY の単一の序数付き `BYDAY`（`2TU` / `-1FR`）— 対象オカレンスと一致すれば
 *     移動先の日付から求め直す（月末から数える指定は月末から数えたまま）
 *   - YEARLY の単一の `BYMONTH` + 単一の正の `BYMONTHDAY` — 対象オカレンスの月日と
 *     一致すれば移動先の月日にする
 *   - 単一値の `BYHOUR` / `BYMINUTE` / `BYSECOND` — 対象オカレンスの時刻の成分と
 *     一致すれば移動先の成分にする
 *   - HOURLY / MINUTELY / SECONDLY の `BYHOUR` — 時間単位の移動なら全値を同じだけ回す
 * - 書き換えないパラメータ・`RRULE:` プレフィックスは元の表記を保つ。何も書き換えない
 *   場合は引数の文字列をそのまま返す
 * - 解釈できない文字列でも例外は投げず、そのまま返す
 *
 * @param rrule - RRULE 文字列（`'RRULE:'` プレフィックスの有無を問わない）
 * @param from - 対象オカレンスの移動前の現地日時
 * @param to - 対象オカレンスの移動後の現地日時
 * @param seriesStart - シリーズの起点の移動前の現地日時（省略時は `from`。INTERVAL が
 *   2 以上の WEEKLY で、週の数え始めがずれないかの判定に使う）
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
  const deltaMs = to.getTime() - from.getTime();
  if (deltaMs === 0 || Number.isNaN(deltaMs)) {
    return rrule;
  }
  const parsed = parseRule(rrule);
  const frequency = parsed?.values.get('FREQ')?.toUpperCase();
  if (parsed === null || frequency === undefined || !FREQUENCIES.has(frequency)) {
    return rrule;
  }

  const replacements =
    planParts({
      frequency,
      values: parsed.values,
      from: localParts(from),
      to: localParts(to),
      deltaMs,
      seriesStart: localParts(seriesStart),
    }) ?? new Map<string, string>();
  const until = parsed.values.get('UNTIL');
  if (until !== undefined) {
    const shifted = shiftUntilValue(until, deltaMs);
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
