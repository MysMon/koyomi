/**
 * @packageDocumentation
 * 繰り返しルール（RFC 5545 RRULE）の展開。
 *
 * `rrule` パッケージをラップし、タイムゾーンを考慮した繰り返し展開を提供する。
 *
 * ## タイムゾーンの扱い（重要）
 *
 * 繰り返しは「イベントのタイムゾーンにおける現地時刻」を維持して展開される。
 * 例えば `America/New_York` の毎日 9:00 の予定は、DST の切り替えを跨いでも
 * 常に現地 9:00 に発生する（絶対時刻としての UTC オフセットは変わる）。
 *
 * 実装には rrule の「fake-UTC」手法を用いる: dtstart をイベント TZ の現地時刻の成分で
 * `Date.UTC` に載せ替えて RRule に渡し、得られた日時の UTC 成分を現地時刻として
 * イベント TZ の絶対時刻に戻す。
 */

import type { Options } from 'rrule';
import { Frequency, RRule } from 'rrule';
import { fromWallClock, getWallClock } from './timezone';
import type { DateRange, TimeZoneId } from './types';

/** RRULE 文字列のプレフィックス。 */
const RRULE_PREFIX = 'RRULE:';

/**
 * fake-UTC 空間と絶対時刻のずれを安全に覆う余白（ミリ秒）。
 *
 * fake-UTC 変換は現地時刻ベースのため、DST 切替の前後では絶対時刻の順序と
 * fake-UTC の順序が最大でオフセット差の分だけずれ得る。境界での取りこぼしを
 * 防ぐため、rrule への問い合わせ範囲をこの余白だけ広げ、最終的に絶対時刻で
 * 厳密に再フィルタする。
 */
const FAKE_UTC_MARGIN_MS = 25 * 60 * 60 * 1000;

/** 1 日のミリ秒数。 */
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * {@link previousOccurrenceStart} が `before` の手前を探す範囲の幅（ミリ秒）。狭い順に試す。
 * 毎日・毎週のルールは最初の範囲で、毎月・毎年のルールは 2〜3 番目の範囲で見つかる。
 */
const PREVIOUS_SEARCH_SPANS_MS: readonly number[] = [
  2 * DAY_MS,
  40 * DAY_MS,
  400 * DAY_MS,
  3700 * DAY_MS,
];

/** `'RRULE:'` プレフィックスがあれば剥がす。 */
function stripRRulePrefix(text: string): string {
  return text.startsWith(RRULE_PREFIX) ? text.slice(RRULE_PREFIX.length) : text;
}

/** 例外からメッセージ文字列を取り出す。 */
function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

/**
 * 絶対時刻を fake-UTC 日時に変換する。
 *
 * イベント TZ における現地時刻の成分を、そのまま UTC の成分として持つ `Date` を作る。
 * rrule は UTC 成分だけを見て規則を評価するため、この日時を渡すことで
 * 「現地時刻基準の繰り返し」を計算できる。
 * ミリ秒も往復させる（{@link fromFakeUTC} と対で使う）。ミリ秒を落とすと
 * dtstart 自身が最初のオカレンスとして一致しなくなったり、ミリ秒付き exdate の
 * 一致判定が常に失敗したりするため。
 *
 * このモジュール外（`core/recurrence-editor.ts` 等）から低レベル API として
 * 再利用するために `export` しているが、`index.ts` / `core.ts` からは
 * re-export しない（公開 API ではない）。
 *
 * @param date - 絶対時刻
 * @param timeZone - イベントのタイムゾーン
 * @returns fake-UTC 日時（UTC 成分がイベント TZ の現地時刻の成分と一致する `Date`）
 */
export function toFakeUTC(date: Date, timeZone: TimeZoneId): Date {
  const wall = getWallClock(date, timeZone);
  // 0〜99 年が 1900 年代に解釈されるのを避けるため、Date.UTC ではなく setter を使う
  const fake = new Date(0);
  fake.setUTCFullYear(wall.year, wall.month - 1, wall.day);
  fake.setUTCHours(wall.hours, wall.minutes, wall.seconds, wall.milliseconds);
  return fake;
}

/**
 * fake-UTC 日時を絶対時刻に戻す。
 *
 * fake-UTC の UTC 成分をイベント TZ の現地時刻と見なして絶対時刻を再構築する。
 *
 * このモジュール外（`core/recurrence-editor.ts` 等）から低レベル API として
 * 再利用するために `export` しているが、`index.ts` / `core.ts` からは
 * re-export しない（公開 API ではない）。
 *
 * @param fake - fake-UTC 日時（{@link toFakeUTC} の戻り値と同じ形）
 * @param timeZone - イベントのタイムゾーン
 * @param disambiguation - 秋の DST 切替で 2 回現れる現地時刻をどちらに解決するか（既定は早い方）
 * @returns 対応する絶対時刻
 */
export function fromFakeUTC(
  fake: Date,
  timeZone: TimeZoneId,
  disambiguation: 'earlier' | 'later' = 'earlier',
): Date {
  return fromWallClock(
    {
      year: fake.getUTCFullYear(),
      month: fake.getUTCMonth() + 1,
      day: fake.getUTCDate(),
      hours: fake.getUTCHours(),
      minutes: fake.getUTCMinutes(),
      seconds: fake.getUTCSeconds(),
      milliseconds: fake.getUTCMilliseconds(),
    },
    timeZone,
    disambiguation,
  );
}

/**
 * RRULE 文字列をパース・検証して rrule のオプションに変換する。
 *
 * `RRule.parseString` は FREQ の欠落や値の不正（`FREQ=BOGUS` など）を例外に
 * しないため、ここで明示的に検証する。BYDAY の不正値などは `new RRule` の
 * 構築時に検出されるので、試験的に構築して検証する。
 *
 * このモジュール外（`core/recurrence-editor.ts` 等）から低レベル API として
 * 再利用するために `export` しているが、`index.ts` / `core.ts` からは
 * re-export しない（公開 API ではない）。
 *
 * @param rrule - RRULE 文字列（`'RRULE:'` プレフィックスの有無を問わない）
 * @returns 検証済みの rrule オプション（`dtstart` / `tzid` は含まない）
 * @throws 不正な RRULE の場合は `Error`（メッセージに原因を含む）
 */
export function parseRRuleOptions(rrule: string): Partial<Options> {
  const body = stripRRulePrefix(rrule.trim());
  if (validatedRuleStrings.has(rrule)) {
    // 検証済みの文字列はパースだけを行う（戻り値は呼び出し側が書き換えるため毎回新しく作る）
    const parsed = RRule.parseString(body);
    delete parsed.dtstart;
    delete parsed.tzid;
    return parsed;
  }
  let parsed: Partial<Options>;
  try {
    parsed = RRule.parseString(body);
  } catch (cause) {
    throw new Error(`不正な RRULE です: '${rrule}'（${errorMessage(cause)}）`);
  }
  if (typeof parsed.freq !== 'number' || !(parsed.freq in RRule.FREQUENCIES)) {
    throw new Error(`不正な RRULE です: '${rrule}'（FREQ が指定されていないか値が不正です）`);
  }
  // RFC 5545 は INTERVAL を正の整数と定める。rrule は 0 以下を例外にせず
  // 展開結果が黙って 0 件になるため、ここで明示的に検証する
  if (
    parsed.interval !== undefined &&
    parsed.interval !== null &&
    (!Number.isInteger(parsed.interval) || parsed.interval < 1)
  ) {
    throw new Error(
      `不正な RRULE です: '${rrule}'（INTERVAL は 1 以上の整数である必要があります）`,
    );
  }
  // COUNT も整数でなければならない。rrule は負数・小数・数値でない値を例外にせず
  // 「回数の上限なし」として展開してしまうため、ここで明示的に検証する。
  // 0 は「オカレンスを 1 件も持たない」ルールとして受け付ける
  if (
    parsed.count !== undefined &&
    parsed.count !== null &&
    (!Number.isInteger(parsed.count) || parsed.count < 0)
  ) {
    throw new Error(`不正な RRULE です: '${rrule}'（COUNT は 0 以上の整数である必要があります）`);
  }
  // DTSTART 行や TZID が混入していても、このモジュールでは dtstart を
  // 引数から与えるため無視する（RRULE 本体のみを扱う）
  delete parsed.dtstart;
  delete parsed.tzid;
  try {
    // BYDAY の不正値（例: 'BYDAY=mo'）などは RRule の構築時に例外になる
    void new RRule({ ...parsed }, true);
  } catch (cause) {
    throw new Error(`不正な RRULE です: '${rrule}'（${errorMessage(cause)}）`);
  }
  if (validatedRuleStrings.size >= MAX_VALIDATED_RULE_STRINGS) {
    validatedRuleStrings.clear();
  }
  validatedRuleStrings.add(rrule);
  return parsed;
}

/**
 * {@link parseRRuleOptions} の検証を通過した RRULE 文字列の集合。
 *
 * 展開はビューモデルの構築のたびに全繰り返しイベントについて行われるため、同じ文字列の
 * 検証（試験的な `new RRule` を含む）を毎回繰り返さないよう、通過済みの文字列を覚えておく。
 */
const validatedRuleStrings = new Set<string>();

/** {@link validatedRuleStrings} が保持する文字列数の上限（超えたら破棄して作り直す）。 */
const MAX_VALIDATED_RULE_STRINGS = 1000;

/** fake-UTC 空間で評価する繰り返しシリーズ。 */
interface FakeUTCSeries {
  /** 起点を整数秒へ切り下げた rrule のルール。 */
  readonly rule: RRule;
  /**
   * 起点から切り落とした 1 秒未満の端数（ミリ秒、0〜999）。
   * ルールが返す時刻に足すと本来の fake-UTC 時刻になる。
   */
  readonly subSecondMs: number;
  /** 繰り返しの起点（絶対時刻）。 */
  readonly dtstart: Date;
  /** イベントのタイムゾーン。 */
  readonly timeZone: TimeZoneId;
}

/**
 * 検証済みの RRULE と fake-UTC 化した dtstart から、評価用のシリーズを構築する。
 *
 * rrule は起点の 1 秒未満の端数を `エポックミリ秒 % 1000` で取り出すため、1970 年より前
 * （エポックミリ秒が負）の起点では端数が負になり、オカレンスが 1 秒ずれて最初の 1 件が
 * 欠ける。これを避けるため、端数は rrule に渡さず整数秒の起点で評価し、結果へ足し戻す
 * （{@link occurrenceInstant}）。`UNTIL` との比較は端数込みの時刻で行う必要があるので、
 * `UNTIL` を同じだけ手前へずらして等価にする。
 *
 * @returns 評価用のシリーズ。どの周期も BYHOUR / BYMINUTE / BYSECOND に一致し得ず
 *   オカレンスが 1 件も生じないルールでは `null`（{@link cannotReachTimeFilters}）
 */
function buildFakeUTCRule(
  rrule: string,
  dtstart: Date,
  timeZone: TimeZoneId,
): FakeUTCSeries | null {
  const parsed = parseRRuleOptions(rrule);
  const fakeMs = toFakeUTC(dtstart, timeZone).getTime();
  const subSecondMs = ((fakeMs % 1000) + 1000) % 1000;
  if (subSecondMs !== 0 && parsed.until instanceof Date) {
    parsed.until = new Date(parsed.until.getTime() - subSecondMs);
  }
  // 問い合わせごとに作り捨てるため、rrule 側の結果キャッシュは使わない
  const rule = new RRule({ ...parsed, dtstart: new Date(fakeMs - subSecondMs) }, true);
  if (cannotReachTimeFilters(rule)) {
    return null;
  }
  return { rule, subSecondMs, dtstart, timeZone };
}

/** 本来の fake-UTC 時刻（ミリ秒）を、{@link FakeUTCSeries.rule} へ問い合わせるための時刻に直す。 */
function toRuleTime(series: FakeUTCSeries, fakeMs: number): Date {
  return new Date(fakeMs - series.subSecondMs);
}

/**
 * {@link FakeUTCSeries.rule} が返した時刻を、オカレンスの開始時刻（絶対時刻）へ戻す。
 *
 * 秋の DST 切替で 2 回現れる現地時刻は早い方に解決するが、起点が 2 回目の側にある場合は、
 * 同じ時間帯のオカレンスが起点より前の絶対時刻になってしまう（起点自身も 1 回目へずれる）。
 * オカレンスは起点より前には生じないため、その場合は遅い方（起点と同じ側）に解決する。
 */
function occurrenceInstant(series: FakeUTCSeries, ruleTime: Date): Date {
  const fake = new Date(ruleTime.getTime() + series.subSecondMs);
  const instant = fromFakeUTC(fake, series.timeZone);
  return instant.getTime() < series.dtstart.getTime()
    ? fromFakeUTC(fake, series.timeZone, 'later')
    : instant;
}

/** {@link cannotReachTimeFilters} が 1 回の送りを追跡する反復回数の上限。 */
const MAX_TIME_STEP_ITERATIONS = 200_000;

/** BY* の値の一覧が空（指定なし）か、`value` を含むかを返す。 */
function matchesTimeFilter(values: readonly number[], value: number): boolean {
  return values.length === 0 || values.includes(value);
}

/**
 * rrule が起点から次の周期へ時刻を送る処理（`DateTime.addHours` / `addMinutes` /
 * `addSeconds`）を日付抜きで再現し、BY* の条件に一致する時刻へ到達して止まるかを返す。
 *
 * @param jumpToDayEnd - 起点の日が曜日・月などの条件で除外される場合に rrule が行う
 *   「その日の最後の周期へ飛ぶ」処理を再現するか
 */
function firstTimeStepTerminates(params: {
  freq: Frequency;
  interval: number;
  hours: readonly number[];
  minutes: readonly number[];
  seconds: readonly number[];
  start: { hour: number; minute: number; second: number };
  jumpToDayEnd: boolean;
}): boolean {
  const { freq, interval, hours, minutes, seconds, jumpToDayEnd } = params;
  let { hour, minute, second } = params.start;
  let budget = MAX_TIME_STEP_ITERATIONS;

  const addHours = (step: number, jump: boolean): boolean => {
    if (jump) {
      hour += Math.floor((23 - hour) / step) * step;
    }
    for (;;) {
      budget -= 1;
      if (budget < 0) {
        return false;
      }
      hour = (hour + step) % 24;
      if (matchesTimeFilter(hours, hour)) {
        return true;
      }
    }
  };
  const addMinutes = (step: number, jump: boolean): boolean => {
    if (jump) {
      minute += Math.floor((1439 - (hour * 60 + minute)) / step) * step;
    }
    for (;;) {
      budget -= 1;
      if (budget < 0) {
        return false;
      }
      minute += step;
      const carriedHours = Math.floor(minute / 60);
      if (carriedHours > 0) {
        minute %= 60;
        if (!addHours(carriedHours, false)) {
          return false;
        }
      }
      if (matchesTimeFilter(hours, hour) && matchesTimeFilter(minutes, minute)) {
        return true;
      }
    }
  };
  const addSeconds = (step: number, jump: boolean): boolean => {
    if (jump) {
      second += Math.floor((86399 - (hour * 3600 + minute * 60 + second)) / step) * step;
    }
    for (;;) {
      budget -= 1;
      if (budget < 0) {
        return false;
      }
      second += step;
      const carriedMinutes = Math.floor(second / 60);
      if (carriedMinutes > 0) {
        second %= 60;
        if (!addMinutes(carriedMinutes, false)) {
          return false;
        }
      }
      if (
        matchesTimeFilter(hours, hour) &&
        matchesTimeFilter(minutes, minute) &&
        matchesTimeFilter(seconds, second)
      ) {
        return true;
      }
    }
  };

  if (freq === Frequency.HOURLY) {
    return addHours(interval, jumpToDayEnd);
  }
  if (freq === Frequency.MINUTELY) {
    return addMinutes(interval, jumpToDayEnd);
  }
  return addSeconds(interval, jumpToDayEnd);
}

/** 起点の日が、曜日・月・日などの日付条件（BYDAY / BYMONTH / BYMONTHDAY 等）で除外されるかを返す。 */
function isStartDayFilteredOut(rule: RRule): boolean {
  // 同じ日付条件だけを持ち、時刻条件・回数・終了を外したルールが起点自身を返すかで判定する
  const probe = new RRule(
    {
      ...rule.origOptions,
      dtstart: rule.options.dtstart,
      interval: 1,
      byhour: null,
      byminute: null,
      bysecond: null,
      bysetpos: null,
      count: null,
      until: null,
    },
    true,
  );
  return probe.between(rule.options.dtstart, rule.options.dtstart, true).length === 0;
}

/**
 * 時・分・秒単位のルールが、起点の時刻から BYHOUR / BYMINUTE / BYSECOND の条件に
 * 永久に到達できない（オカレンスが 1 件も生じない）かを返す。
 *
 * 例: `FREQ=HOURLY;INTERVAL=2;BYHOUR=9` を 10:00 から始めると、巡る時刻は偶数時だけで
 * 9 時に一致することがない。rrule はこのようなルールで条件に合う時刻を探し続けて
 * 戻らないため、問い合わせる前に検出する。
 *
 * 判定の根拠: rrule は周期を送るたびに条件へ一致する時刻で止まる。条件に一致した時刻
 * からの送りは、時・分・秒が同じ値へ必ず巡って戻るため常に止まる。したがって、起点から
 * の最初の送りが止まるかどうかだけを追跡すれば足りる（起点が条件に一致していれば不要）。
 */
function cannotReachTimeFilters(rule: RRule): boolean {
  const { options } = rule;
  const { freq } = options;
  if (freq !== Frequency.HOURLY && freq !== Frequency.MINUTELY && freq !== Frequency.SECONDLY) {
    return false;
  }
  // 送りの判定に使われる条件は頻度ごとに異なる（時単位は BYHOUR のみ、分単位は BYHOUR と
  // BYMINUTE、秒単位は 3 つすべて）
  const hours = options.byhour ?? [];
  const minutes = freq === Frequency.HOURLY ? [] : (options.byminute ?? []);
  const seconds = freq === Frequency.SECONDLY ? (options.bysecond ?? []) : [];
  const start = {
    hour: options.dtstart.getUTCHours(),
    minute: options.dtstart.getUTCMinutes(),
    second: options.dtstart.getUTCSeconds(),
  };
  if (
    matchesTimeFilter(hours, start.hour) &&
    matchesTimeFilter(minutes, start.minute) &&
    matchesTimeFilter(seconds, start.second)
  ) {
    return false;
  }
  const step = { freq, interval: options.interval, hours, minutes, seconds, start };
  const terminates = firstTimeStepTerminates({ ...step, jumpToDayEnd: false });
  const hasDayFilter =
    isNonEmpty(options.bymonth) ||
    isNonEmpty(options.byweekno) ||
    isNonEmpty(options.byyearday) ||
    isNonEmpty(options.bymonthday) ||
    isNonEmpty(options.bynmonthday) ||
    isNonEmpty(options.byweekday) ||
    isNonEmpty(options.bynweekday) ||
    options.byeaster !== null;
  if (!hasDayFilter) {
    return !terminates;
  }
  // 日付条件がある場合、起点の日が除外されるかどうかで rrule の送り方が変わる。
  // どちらの送り方でも結果が同じなら、起点の日を調べるまでもない
  const terminatesAfterJump = firstTimeStepTerminates({ ...step, jumpToDayEnd: true });
  if (terminates === terminatesAfterJump) {
    return !terminates;
  }
  return isStartDayFilteredOut(rule) ? !terminatesAfterJump : !terminates;
}

/** BY* の値の一覧が 1 件以上の値を持つかを返す。 */
function isNonEmpty(values: readonly unknown[] | null | undefined): boolean {
  return values !== null && values !== undefined && values.length > 0;
}

/** 固定長の頻度（週・日・時・分・秒）の 1 単位のミリ秒数。月・年は長さが一定でないため含めない。 */
function fixedFrequencyUnitMs(freq: Frequency): number | null {
  switch (freq) {
    case Frequency.WEEKLY:
      return 7 * 24 * 60 * 60 * 1000;
    case Frequency.DAILY:
      return 24 * 60 * 60 * 1000;
    case Frequency.HOURLY:
      return 60 * 60 * 1000;
    case Frequency.MINUTELY:
      return 60 * 1000;
    case Frequency.SECONDLY:
      return 1000;
    default:
      return null;
  }
}

/**
 * `fakeStart` 以降のオカレンスの集合を変えずに、評価起点を `fakeStart` の手前まで進めた
 * 等価なルールを返す。進める余地がない・進めると結果が変わり得る場合は `rule` をそのまま返す。
 *
 * rrule は常に dtstart から順にオカレンスを数え上げるため、開始から年月の経った
 * シリーズほど 1 回の問い合わせが遅くなる（10 年前に始まった毎日の予定で約 3,650 件を
 * 読み飛ばす）。起点を表示範囲の手前へ進めることで、問い合わせのコストをシリーズの
 * 経過年数に依存させない。
 *
 * 等価性の根拠:
 * - rrule が dtstart から補う既定値（BYMONTH / BYMONTHDAY / BYDAY / BYHOUR / BYMINUTE /
 *   BYSECOND）を、元の dtstart から求めた値で明示的に固定する。以後、新しい起点は
 *   「INTERVAL の位相」と「結果の下限」にしか影響しない
 * - 起点は INTERVAL × 頻度の整数倍だけ進める（位相を保つ）。月次・年次は周期の先頭
 *   （その月の 1 日・その年の 1 月 1 日）へ進める
 * - 起点を含む最初の周期は途中から始まり、その周期の起点より前のオカレンスが落ちるため、
 *   `fakeStart` より 1 周期以上手前に起点を置く（落ちる分はすべて問い合わせ範囲の外になる）
 *
 * 進めないルール:
 * - `COUNT` を持つルール（先頭から数える必要がある）
 * - 分単位で BYHOUR を、秒単位で BYHOUR / BYMINUTE を併用するルール（rrule は時・分が
 *   繰り上がるたびに条件へ一致する時・分まで送るため、オカレンスの並びが起点からの経路に
 *   依存する。起点を進めると、問い合わせる範囲によって結果が変わってしまう）
 * - 起点が 100 年より前のルール（`Date.UTC` が 0〜99 年を 1900 年代として扱うため）
 */
function fastForwardRule(rule: RRule, fakeStart: Date): RRule {
  const { options, origOptions } = rule;
  const dtstartMs = options.dtstart.getTime();
  if (
    (options.count !== null && options.count !== undefined) ||
    options.dtstart.getUTCFullYear() < 100 ||
    !Number.isInteger(options.interval) ||
    options.interval < 1 ||
    (options.freq === Frequency.MINUTELY && isNonEmpty(options.byhour)) ||
    (options.freq === Frequency.SECONDLY &&
      (isNonEmpty(options.byhour) || isNonEmpty(options.byminute)))
  ) {
    return rule;
  }
  let shiftedMs: number;
  const unitMs = fixedFrequencyUnitMs(options.freq);
  if (unitMs !== null) {
    const periodMs = unitMs * options.interval;
    const periods = Math.floor((fakeStart.getTime() - dtstartMs) / periodMs) - 1;
    if (periods < 1) {
      return rule;
    }
    shiftedMs = dtstartMs + periods * periodMs;
  } else {
    // 月次は interval ヶ月、年次は interval × 12 ヶ月を 1 周期として、周期の先頭へ進める
    const periodMonths =
      options.freq === Frequency.YEARLY ? options.interval * 12 : options.interval;
    const dtstart = options.dtstart;
    const monthsApart =
      (fakeStart.getUTCFullYear() - dtstart.getUTCFullYear()) * 12 +
      (fakeStart.getUTCMonth() - dtstart.getUTCMonth());
    const periods = Math.floor(monthsApart / periodMonths) - 1;
    if (periods < 1) {
      return rule;
    }
    shiftedMs = Date.UTC(
      dtstart.getUTCFullYear(),
      (options.freq === Frequency.YEARLY ? 0 : dtstart.getUTCMonth()) + periods * periodMonths,
      1,
      dtstart.getUTCHours(),
      dtstart.getUTCMinutes(),
      dtstart.getUTCSeconds(),
      dtstart.getUTCMilliseconds(),
    );
  }
  // rrule が dtstart から補った既定値を明示値として固定する（空配列・null は「指定なし」の
  // 意味を持つため、補われた＝非空のものだけを渡す）
  const pinned: Partial<Options> = { ...origOptions, dtstart: new Date(shiftedMs) };
  if (isAbsent(origOptions.bymonth) && options.bymonth !== null && options.bymonth.length > 0) {
    pinned.bymonth = options.bymonth;
  }
  if (isAbsent(origOptions.bymonthday) && options.bymonthday.length > 0) {
    pinned.bymonthday = options.bymonthday;
  }
  if (
    isAbsent(origOptions.byweekday) &&
    options.byweekday !== null &&
    options.byweekday.length > 0
  ) {
    pinned.byweekday = options.byweekday;
  }
  if (isAbsent(origOptions.byhour) && options.byhour !== null) {
    pinned.byhour = options.byhour;
  }
  if (isAbsent(origOptions.byminute) && options.byminute !== null) {
    pinned.byminute = options.byminute;
  }
  if (isAbsent(origOptions.bysecond) && options.bysecond !== null) {
    pinned.bysecond = options.bysecond;
  }
  return new RRule(pinned, true);
}

/** RRULE のオプション値が未指定（`undefined` / `null`）かどうか。 */
function isAbsent(value: unknown): boolean {
  return value === undefined || value === null;
}

/**
 * RRULE 文字列を検証し、正規化された本体（`FREQ=...` 形式）を返す。
 *
 * `'RRULE:'` プレフィックスの有無を吸収する。パースできない場合は例外を投げる。
 *
 * @param rrule - RRULE 文字列（`'FREQ=WEEKLY;BYDAY=MO'` または `'RRULE:FREQ=WEEKLY;BYDAY=MO'`）
 * @returns 正規化された RRULE 本体
 * @throws 不正な RRULE の場合は `Error`（メッセージに原因を含む）
 * @example
 * ```ts
 * normalizeRRuleString('RRULE:FREQ=WEEKLY;BYDAY=MO,WE'); // => 'FREQ=WEEKLY;BYDAY=MO,WE'
 * normalizeRRuleString('freq=daily;count=3'); // => 'FREQ=DAILY;COUNT=3'
 * normalizeRRuleString('FOO=BAR'); // => Error を投げる
 * ```
 */
export function normalizeRRuleString(rrule: string): string {
  const parsed = parseRRuleOptions(rrule);
  return stripRRulePrefix(RRule.optionsToString(parsed));
}

/**
 * 繰り返しを展開し、指定範囲内に開始するオカレンスの開始時刻（絶対時刻）を返す。
 *
 * - `dtstart` は RRULE の評価起点になる。BYDAY / BYMONTHDAY 等の条件と一致する場合は
 *   最初のオカレンスとして含まれ、一致しない場合はオカレンスへ別途合成しない
 * - `COUNT` / `UNTIL` を尊重する（`UNTIL` はイベント TZ の現地時刻として解釈される）
 * - `exdates` に含まれる開始時刻のオカレンスは除外する（ミリ秒単位の一致で判定）
 * - オカレンスは昇順で返す
 * - 春の DST 切替で存在しない現地時刻（例: `BYHOUR=2,3` の 2:30 と 3:30 が
 *   ともに 3:30 に繰り上がる）により複数の候補が同一絶対時刻に一致した
 *   場合は、重複を除いて 1 件にまとめる（オカレンスの一意キーの衝突を防ぐため）
 *
 * @param params.rrule - RRULE 文字列
 * @param params.dtstart - 繰り返しの起点（絶対時刻）
 * @param params.timeZone - イベントのタイムゾーン（現地時刻の維持の基準）
 * @param params.exdates - 除外するオカレンスの開始時刻
 * @param params.range - 展開範囲（`end` 排他）。範囲内に **開始** するオカレンスのみ返す
 * @returns オカレンスの開始時刻の昇順配列
 * @throws 不正な RRULE の場合は `Error`
 * @example
 * ```ts
 * // America/New_York の毎日 9:00 は DST を跨いでも現地 9:00 に発生する
 * expandRecurrence({
 *   rrule: 'FREQ=DAILY',
 *   dtstart: new Date('2026-03-07T14:00:00Z'), // 3/7 9:00 EST
 *   timeZone: 'America/New_York',
 *   range: { start: new Date('2026-03-07T14:00:00Z'), end: new Date('2026-03-09T04:00:00Z') },
 * });
 * // => [2026-03-07T14:00:00.000Z, 2026-03-08T13:00:00.000Z]（切替後は 13:00Z = 9:00 EDT）
 * ```
 */
export function expandRecurrence(params: {
  rrule: string;
  dtstart: Date;
  timeZone: TimeZoneId;
  exdates?: readonly Date[];
  range: DateRange;
}): Date[] {
  const { rrule, dtstart, timeZone, exdates = [], range } = params;
  const series = buildFakeUTCRule(rrule, dtstart, timeZone);
  if (series === null || range.end.getTime() <= range.start.getTime()) {
    return [];
  }
  // 範囲境界も現地時刻→fake-UTC に変換する。DST による順序ずれの取りこぼしを
  // 防ぐため余白を付けて広めに問い合わせ、絶対時刻で厳密に再フィルタする
  const ruleStart = toRuleTime(
    series,
    toFakeUTC(range.start, timeZone).getTime() - FAKE_UTC_MARGIN_MS,
  );
  const ruleEnd = toRuleTime(series, toFakeUTC(range.end, timeZone).getTime() + FAKE_UTC_MARGIN_MS);
  const excludedTimes = new Set(exdates.map((exdate) => exdate.getTime()));

  const occurrences: Date[] = [];
  const rule = fastForwardRule(series.rule, ruleStart);
  for (const ruleTime of rule.between(ruleStart, ruleEnd, true)) {
    const instant = occurrenceInstant(series, ruleTime);
    const time = instant.getTime();
    // [range.start, range.end) — end は排他
    if (time < range.start.getTime() || time >= range.end.getTime()) {
      continue;
    }
    if (excludedTimes.has(time)) {
      continue;
    }
    occurrences.push(instant);
  }
  // DST の秋切替（現地時刻が巻き戻る）では fake-UTC の昇順と絶対時刻の昇順が
  // 局所的に入れ替わり得るため、絶対時刻で並べ直して昇順を保証する
  occurrences.sort((a, b) => a.getTime() - b.getTime());
  // 春の DST 切替で存在しない現地時刻が繰り上がると、別の BY* 候補と
  // 絶対時刻が一致することがある（例: BYHOUR=2,3;BYMINUTE=30 で 2:30 が
  // 3:30 に繰り上がる）。ソート済みなので隣接比較だけで重複を除去できる
  const deduped: Date[] = [];
  for (const occurrence of occurrences) {
    const last = deduped.at(-1);
    if (last === undefined || last.getTime() !== occurrence.getTime()) {
      deduped.push(occurrence);
    }
  }
  return deduped;
}

/**
 * 指定時刻より前の最後のオカレンスの開始時刻を返す。
 *
 * 「これ以降のすべての予定」を編集・削除する際、元の繰り返しを直前のオカレンスで
 * 打ち切る（UNTIL を設定する）ために使用する。
 *
 * @param params.rrule - RRULE 文字列
 * @param params.dtstart - 繰り返しの起点（絶対時刻）
 * @param params.timeZone - イベントのタイムゾーン
 * @param params.before - この時刻より前（排他）のオカレンスを探す
 * @returns 直前のオカレンスの開始時刻。存在しなければ `null`
 * @throws 不正な RRULE の場合は `Error`
 * @example
 * ```ts
 * // 毎日 9:00（東京）の繰り返しで、7/4 9:00 のオカレンス「より前」の最後のオカレンス
 * previousOccurrenceStart({
 *   rrule: 'FREQ=DAILY',
 *   dtstart: new Date('2026-07-01T00:00:00Z'), // 東京 7/1 9:00
 *   timeZone: 'Asia/Tokyo',
 *   before: new Date('2026-07-04T00:00:00Z'), // 東京 7/4 9:00（排他）
 * });
 * // => 2026-07-03T00:00:00.000Z（東京 7/3 9:00）
 * ```
 */
export function previousOccurrenceStart(params: {
  rrule: string;
  dtstart: Date;
  timeZone: TimeZoneId;
  before: Date;
}): Date | null {
  const { rrule, dtstart, timeZone, before } = params;
  // 不正な RRULE は、探す範囲がなくても（before が起点以前でも）ここで Error にする
  if (buildFakeUTCRule(rrule, dtstart, timeZone) === null) {
    return null;
  }
  const startMs = dtstart.getTime();
  /** `[from, to)` に始まるオカレンスのうち最後のもの（絶対時刻順。なければ `null`）。 */
  const lastIn = (from: number, to: number): Date | null =>
    expandRecurrence({
      rrule,
      dtstart,
      timeZone,
      range: { start: new Date(from), end: new Date(to) },
    }).at(-1) ?? null;
  // before の手前から、範囲を広げながら探す。起点から before までをすべて列挙すると、
  // 長く続くシリーズほど遅くなる（展開は範囲の位置によらない時間で済む）
  let windowEnd = before.getTime();
  for (const spanMs of PREVIOUS_SEARCH_SPANS_MS) {
    const windowStart = Math.max(before.getTime() - spanMs, startMs);
    if (windowStart >= windowEnd) {
      return null; // 起点まで探し終えた（before が起点以前の場合を含む）
    }
    const last = lastIn(windowStart, windowEnd);
    if (last !== null) {
      return last;
    }
    windowEnd = windowStart;
  }
  // 10 年以上オカレンスのない疎なルール・終了済みのルール: 残りを起点まで 1 回で探す
  return windowEnd > startMs ? lastIn(startMs, windowEnd) : null;
}

/**
 * fake-UTC 時刻を、直後の整数秒（ミリ秒 0）へ切り上げる。
 *
 * RRULE の `UNTIL` は秒精度までしか表現できない（`RRule.optionsToString` は
 * ミリ秒を切り捨てて文字列化する）。ミリ秒を持つオカレンスをちょうど含めるために
 * そのオカレンスの fake-UTC 時刻をそのまま `UNTIL` にすると、文字列化の際にミリ秒が
 * 切り捨てられて「UNTIL がそのオカレンス自身の時刻未満になり、そのオカレンスが除外される」結果になる。
 * 直後の整数秒に切り上げることで、このオカレンスを含みつつ次のオカレンス（fake-UTC 空間で
 * 常に 1 秒以上先）は含まない境界にできる。
 */
function ceilFakeUTCToWholeSecond(fake: Date): Date {
  // 1970 年より前（エポックミリ秒が負）でも端数が 0〜999 になるよう、非負の剰余を取る
  const remainderMs = ((fake.getTime() % 1000) + 1000) % 1000;
  return remainderMs === 0 ? fake : new Date(fake.getTime() + (1000 - remainderMs));
}

/**
 * 繰り返しルールを「`until` より前（排他）で終了する」ように打ち切った
 * 新しい RRULE 文字列を返す。
 *
 * - 元ルールに `COUNT` がある場合は削除し、`UNTIL` に置き換える
 * - `UNTIL` は {@link previousOccurrenceStart} で求めた `until` 直前のオカレンス
 *   （絶対時刻基準）の fake-UTC 時刻にする。until-1ms を直接使わないのは、
 *   (1) そのオカレンスがミリ秒を持つ場合に秒精度への切り捨てで消えてしまう、
 *   (2) DST の曖昧時間帯では fake-UTC の順序と絶対時刻の順序がずれ、
 *   直前のオカレンスを取り違える、という 2 つの問題があるため
 * - `until` より前にルール由来のオカレンスが 1 つもない場合は、`until` の
 *   fake-UTC 時刻の 1 ミリ秒前を `UNTIL` にする（直前のオカレンスがなく、
 *   基準にできる絶対時刻がないため）。元ルールの `UNTIL` がそれより前なら
 *   元の `UNTIL` を保つ。どちらの場合も打ち切り後のルールは 1 回も生成しない
 * - 打ち切り後の `UNTIL` が元ルールの `UNTIL` より後になることはない
 *
 * @param params.rrule - 元の RRULE 文字列
 * @param params.dtstart - 繰り返しの起点（絶対時刻）
 * @param params.timeZone - イベントのタイムゾーン
 * @param params.until - この時刻以降（含む）のオカレンスを打ち切る
 * @returns 打ち切り後の RRULE 本体文字列
 * @throws 不正な RRULE の場合は `Error`
 * @example
 * ```ts
 * truncateRRule({
 *   rrule: 'FREQ=DAILY;COUNT=10',
 *   dtstart: new Date('2026-07-01T00:00:00Z'), // 東京 7/1 9:00
 *   timeZone: 'Asia/Tokyo',
 *   until: new Date('2026-07-05T00:00:00Z'), // 東京 7/5 9:00（5 回目のオカレンス）
 * });
 * // => 'FREQ=DAILY;UNTIL=20260704T090000Z'（直前のオカレンス＝4 回目。展開すると 7/1〜7/4 の 4 回になる）
 * ```
 */
export function truncateRRule(params: {
  rrule: string;
  dtstart: Date;
  timeZone: TimeZoneId;
  until: Date;
}): string {
  const { rrule, dtstart, timeZone, until } = params;
  const parsed = parseRRuleOptions(rrule);
  // COUNT と UNTIL は排他（RFC 5545）。打ち切りは UNTIL で表現する
  delete parsed.count;
  const previous = previousOccurrenceStart({ rrule, dtstart, timeZone, before: until });
  if (previous !== null) {
    // previous は元ルールのオカレンスなので、元の UNTIL を超えることはない
    parsed.until = ceilFakeUTCToWholeSecond(toFakeUTC(previous, timeZone));
  } else {
    // until より前にオカレンスがない。until の 1ms 前で打ち切れば必ず空になる。
    // ただし元の UNTIL がそれより前（＝元ルールが 1 回も生成しないまま終わっている）なら、
    // 置き換えると期間が延びて新しいオカレンスが現れるため、元の UNTIL を保つ
    const cutoff = new Date(toFakeUTC(until, timeZone).getTime() - 1);
    const existing = parsed.until ?? null;
    parsed.until = existing !== null && existing.getTime() < cutoff.getTime() ? existing : cutoff;
  }
  return stripRRulePrefix(RRule.optionsToString(parsed));
}

/**
 * `dtstart` から `before`（排他）までのオカレンス数を数える。
 *
 * 「これ以降」分割時に、新しいシリーズへ引き継ぐ `COUNT` の残数を
 * 計算するために使用する。
 *
 * @param params.rrule - RRULE 文字列
 * @param params.dtstart - 繰り返しの起点（絶対時刻）
 * @param params.timeZone - イベントのタイムゾーン
 * @param params.before - この時刻より前（排他）のオカレンスを数える
 * @throws 不正な RRULE の場合は `Error`
 * @example
 * ```ts
 * countOccurrencesBefore({
 *   rrule: 'FREQ=DAILY',
 *   dtstart: new Date('2026-07-01T00:00:00Z'), // 東京 7/1 9:00
 *   timeZone: 'Asia/Tokyo',
 *   before: new Date('2026-07-04T00:00:00Z'), // 東京 7/4 9:00（排他）
 * });
 * // => 3（7/1・7/2・7/3 のオカレンス）
 * ```
 */
export function countOccurrencesBefore(params: {
  rrule: string;
  dtstart: Date;
  timeZone: TimeZoneId;
  before: Date;
}): number {
  const { rrule, dtstart, timeZone, before } = params;
  const series = buildFakeUTCRule(rrule, dtstart, timeZone);
  if (series === null) {
    return 0;
  }
  const ruleStart = series.rule.options.dtstart;
  // fake-UTC 空間の順序ずれに備えて余白付きで列挙し、絶対時刻で before 未満のみ数える
  const ruleLimit = toRuleTime(series, toFakeUTC(before, timeZone).getTime() + FAKE_UTC_MARGIN_MS);
  if (ruleLimit.getTime() < ruleStart.getTime()) {
    return 0;
  }
  let count = 0;
  for (const ruleTime of series.rule.between(ruleStart, ruleLimit, true)) {
    if (occurrenceInstant(series, ruleTime).getTime() < before.getTime()) {
      count += 1;
    }
  }
  return count;
}
