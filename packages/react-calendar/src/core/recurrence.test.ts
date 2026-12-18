/**
 * recurrence.ts のテスト。
 *
 * テストプロセスは vitest.config.ts により TZ=Asia/Tokyo で実行される。
 * マルチタイムゾーンの検証は 'America/New_York' や 'UTC' を引数で明示して行う。
 *
 * America/New_York の 2026 年の DST:
 * - 開始: 2026-03-08 02:00（EST(UTC-5) → EDT(UTC-4)、02:00〜02:59 は存在しない）
 * - 終了: 2026-11-01 02:00（EDT(UTC-4) → EST(UTC-5)、01:00〜01:59 は 2 回現れる）
 */
import { describe, expect, it } from 'vitest';
import {
  countOccurrencesBefore,
  expandRecurrence,
  normalizeRRuleString,
  previousOccurrenceStart,
  toFakeUTC,
  truncateRRule,
} from './recurrence';
import { getWallClock } from './timezone';

const TOKYO = 'Asia/Tokyo';
const NY = 'America/New_York';
const UTC = 'UTC';

/** Date の配列を ISO 文字列の配列に変換する（アサーションの可読性のため）。 */
function toISO(dates: readonly Date[]): string[] {
  return dates.map((d) => d.toISOString());
}

describe('normalizeRRuleString', () => {
  it("'RRULE:' プレフィックスなしの本体をそのまま正規化して返す", () => {
    expect(normalizeRRuleString('FREQ=WEEKLY;BYDAY=MO,WE')).toBe('FREQ=WEEKLY;BYDAY=MO,WE');
  });

  it("'RRULE:' プレフィックス付きの文字列からプレフィックスを剥がした本体を返す", () => {
    expect(normalizeRRuleString('RRULE:FREQ=WEEKLY;BYDAY=MO,WE')).toBe('FREQ=WEEKLY;BYDAY=MO,WE');
  });

  it('小文字のキー・値を大文字に正規化する', () => {
    expect(normalizeRRuleString('freq=daily;count=3')).toBe('FREQ=DAILY;COUNT=3');
  });

  it('INTERVAL や UNTIL を含むルールを保持する', () => {
    expect(normalizeRRuleString('FREQ=WEEKLY;INTERVAL=2')).toBe('FREQ=WEEKLY;INTERVAL=2');
    expect(normalizeRRuleString('FREQ=DAILY;UNTIL=20260705T100000Z')).toBe(
      'FREQ=DAILY;UNTIL=20260705T100000Z',
    );
  });

  it('不明なプロパティを含む文字列には Error を投げる', () => {
    expect(() => normalizeRRuleString('FOO=BAR')).toThrow(Error);
    expect(() => normalizeRRuleString('こんにちは')).toThrow(Error);
  });

  it('FREQ を欠く文字列には Error を投げる', () => {
    expect(() => normalizeRRuleString('')).toThrow(Error);
    expect(() => normalizeRRuleString('COUNT=3')).toThrow(Error);
  });

  it('FREQ の値が不正な場合は Error を投げる', () => {
    expect(() => normalizeRRuleString('FREQ=BOGUS')).toThrow(Error);
  });

  it.each(['FREQ=DAILY;COUNT=-1', 'FREQ=DAILY;COUNT=1.5', 'FREQ=DAILY;COUNT=abc'])(
    'COUNT が 0 以上の整数でない %s には Error を投げる',
    (rrule) => {
      expect(() => normalizeRRuleString(rrule)).toThrow(/COUNT/);
    },
  );

  it('COUNT=0 は受け付ける（オカレンスを 1 件も持たないルールになる）', () => {
    expect(normalizeRRuleString('FREQ=DAILY;COUNT=0')).toBe('FREQ=DAILY;COUNT=0');
    const dtstart = new Date('2026-07-01T00:00:00Z');
    expect(
      expandRecurrence({
        rrule: 'FREQ=DAILY;COUNT=0',
        dtstart,
        timeZone: TOKYO,
        range: { start: dtstart, end: new Date('2026-08-01T00:00:00Z') },
      }),
    ).toEqual([]);
  });

  it('BYDAY の値が不正な場合は Error を投げる', () => {
    expect(() => normalizeRRuleString('FREQ=WEEKLY;BYDAY=mo')).toThrow(Error);
  });
});

describe('expandRecurrence', () => {
  describe('FREQ=DAILY を America/New_York の 9:00 で DST を跨いで展開する', () => {
    it('春の DST 切替（2026-03-08）を跨いでも常に現地 9:00 に発生する（14:00Z → 13:00Z）', () => {
      // 2026-03-06T09:00 EST = 14:00Z（切替前）、切替後の 9:00 EDT = 13:00Z
      const dtstart = new Date('2026-03-06T14:00:00Z');
      const result = expandRecurrence({
        rrule: 'FREQ=DAILY',
        dtstart,
        timeZone: NY,
        range: { start: dtstart, end: new Date('2026-03-10T04:00:00Z') },
      });
      expect(toISO(result)).toEqual([
        '2026-03-06T14:00:00.000Z',
        '2026-03-07T14:00:00.000Z',
        '2026-03-08T13:00:00.000Z',
        '2026-03-09T13:00:00.000Z',
      ]);
      for (const occurrence of result) {
        const wall = getWallClock(occurrence, NY);
        expect([wall.hours, wall.minutes]).toEqual([9, 0]);
      }
    });

    it('秋の DST 切替（2026-11-01）を跨いでも常に現地 9:00 に発生する（13:00Z → 14:00Z）', () => {
      // 2026-10-30T09:00 EDT = 13:00Z（切替前）、切替後の 9:00 EST = 14:00Z
      const dtstart = new Date('2026-10-30T13:00:00Z');
      const result = expandRecurrence({
        rrule: 'FREQ=DAILY',
        dtstart,
        timeZone: NY,
        range: { start: dtstart, end: new Date('2026-11-03T05:00:00Z') },
      });
      expect(toISO(result)).toEqual([
        '2026-10-30T13:00:00.000Z',
        '2026-10-31T13:00:00.000Z',
        '2026-11-01T14:00:00.000Z',
        '2026-11-02T14:00:00.000Z',
      ]);
      for (const occurrence of result) {
        const wall = getWallClock(occurrence, NY);
        expect([wall.hours, wall.minutes]).toEqual([9, 0]);
      }
    });

    it('春の DST 切替で存在しない現地時刻が繰り上げられ同じ絶対時刻に重複しても、1 件に統合する', () => {
      // BYHOUR=2,3;BYMINUTE=30 は毎日 2:30 と 3:30 の 2 回発生するはずだが、
      // 2026-03-08 は 2:00〜2:59 が存在しないため 2:30 が 3:30 EDT に繰り上げられて
      // （07:30Z）に一致し、3:30 のオカレンスと絶対時刻が重複する
      const dtstart = new Date('2026-03-01T07:30:00Z'); // NY 3/1 2:30 EST
      const result = expandRecurrence({
        rrule: 'FREQ=DAILY;BYHOUR=2,3;BYMINUTE=30',
        dtstart,
        timeZone: NY,
        range: { start: new Date('2026-03-07T00:00:00Z'), end: new Date('2026-03-10T00:00:00Z') },
      });
      // 3/8 は絶対時刻が重複するため 1 件のみ（3/7 は通常どおり 2 件）
      expect(toISO(result)).toEqual([
        '2026-03-07T07:30:00.000Z',
        '2026-03-07T08:30:00.000Z',
        '2026-03-08T07:30:00.000Z',
        '2026-03-09T06:30:00.000Z',
        '2026-03-09T07:30:00.000Z',
      ]);
      // 重複除去後も絶対時刻に重複がないことを確認する
      const times = result.map((d) => d.getTime());
      expect(new Set(times).size).toBe(times.length);
    });
  });

  it('FREQ=WEEKLY;BYDAY=MO,WE は月曜・水曜のオカレンスを返す', () => {
    // 2026-07-06 は月曜日。dtstart = 東京 10:00 = 01:00Z
    const dtstart = new Date('2026-07-06T01:00:00Z');
    const result = expandRecurrence({
      rrule: 'FREQ=WEEKLY;BYDAY=MO,WE',
      dtstart,
      timeZone: TOKYO,
      // 東京の 7/6 10:00 〜 7/20 0:00（排他）
      range: { start: dtstart, end: new Date('2026-07-19T15:00:00Z') },
    });
    expect(toISO(result)).toEqual([
      '2026-07-06T01:00:00.000Z', // 月
      '2026-07-08T01:00:00.000Z', // 水
      '2026-07-13T01:00:00.000Z', // 月
      '2026-07-15T01:00:00.000Z', // 水
    ]);
  });

  it('FREQ=WEEKLY;INTERVAL=2 は隔週のオカレンスを返す', () => {
    const dtstart = new Date('2026-07-06T01:00:00Z'); // 東京 7/6（月）10:00
    const result = expandRecurrence({
      rrule: 'FREQ=WEEKLY;INTERVAL=2',
      dtstart,
      timeZone: TOKYO,
      // 東京の 7/1 0:00 〜 9/1 0:00（排他）
      range: { start: new Date('2026-06-30T15:00:00Z'), end: new Date('2026-08-31T15:00:00Z') },
    });
    expect(toISO(result)).toEqual([
      '2026-07-06T01:00:00.000Z',
      '2026-07-20T01:00:00.000Z',
      '2026-08-03T01:00:00.000Z',
      '2026-08-17T01:00:00.000Z',
      '2026-08-31T01:00:00.000Z',
    ]);
  });

  describe('WKST による週境界の違い（INTERVAL=2 の隔週 + 複数 BYDAY）', () => {
    // dtstart = 2026-07-07（火）東京 9:00。BYDAY=TU,SU の隔週は「dtstart を含む週」と
    // 1 週おきの週にだけオカレンスを置くが、どの曜日で週が始まるか（WKST、既定は月曜）
    // によって週割りが変わり、同じルールでも実日付列が変わる。
    const dtstart = new Date('2026-07-07T00:00:00Z');
    // 東京の 7/7 9:00 〜 8/10 0:00（排他）
    const range = { start: dtstart, end: new Date('2026-08-09T15:00:00Z') };

    it('WKST なし（既定の月曜始まり）では月曜起点の週割りで展開される', () => {
      const result = expandRecurrence({
        rrule: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=TU,SU',
        dtstart,
        timeZone: TOKYO,
        range,
      });
      // 月曜始まりの週割りでは dtstart を含む週は [7/6(月)〜7/12(日)]。
      // 対象週は [7/6〜7/12]・[7/20〜7/26]・[8/3〜8/9] → 各週の火曜と日曜
      expect(toISO(result)).toEqual([
        '2026-07-07T00:00:00.000Z', // 火
        '2026-07-12T00:00:00.000Z', // 日（月曜始まりでは dtstart と同じ週）
        '2026-07-21T00:00:00.000Z', // 火
        '2026-07-26T00:00:00.000Z', // 日
        '2026-08-04T00:00:00.000Z', // 火
        '2026-08-09T00:00:00.000Z', // 日
      ]);
    });

    it('WKST=SU（日曜始まり）では週割りが 1 日前へずれ、日曜のオカレンスが別の週に移る', () => {
      const result = expandRecurrence({
        rrule: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=TU,SU;WKST=SU',
        dtstart,
        timeZone: TOKYO,
        range,
      });
      // 日曜始まりの週割りでは dtstart を含む週は [7/5(日)〜7/11(土)] で、7/12(日) は
      // 翌週（対象外の週）の先頭になる。対象週は [7/5〜7/11]・[7/19〜7/25]・[8/2〜8/8]
      // → 7/7(火)、7/19(日)、7/21(火)、8/2(日)、8/4(火)（7/5 は dtstart より前のため含まない）
      expect(toISO(result)).toEqual([
        '2026-07-07T00:00:00.000Z', // 火
        '2026-07-19T00:00:00.000Z', // 日
        '2026-07-21T00:00:00.000Z', // 火
        '2026-08-02T00:00:00.000Z', // 日
        '2026-08-04T00:00:00.000Z', // 火
      ]);
    });
  });

  describe('BYDAY の第 n 曜日パターン（FREQ=MONTHLY;BYDAY=<ordinal><weekday>）', () => {
    it('第 2 火曜（BYDAY=2TU）を複数月にわたって展開する', () => {
      // 2026 年の各月の第 2 火曜日: 1/13, 2/10, 3/10, 4/14, 5/12, 6/9
      const dtstart = new Date('2026-01-13T00:00:00Z'); // 東京 1/13 9:00（1 月の第 2 火曜）
      const result = expandRecurrence({
        rrule: 'FREQ=MONTHLY;BYDAY=2TU',
        dtstart,
        timeZone: TOKYO,
        range: { start: dtstart, end: new Date('2026-07-01T00:00:00Z') }, // 東京 7/1 9:00 まで（排他）
      });
      expect(toISO(result)).toEqual([
        '2026-01-13T00:00:00.000Z',
        '2026-02-10T00:00:00.000Z',
        '2026-03-10T00:00:00.000Z',
        '2026-04-14T00:00:00.000Z',
        '2026-05-12T00:00:00.000Z',
        '2026-06-09T00:00:00.000Z',
      ]);
    });

    it('最終金曜（BYDAY=-1FR）を年をまたいで展開する', () => {
      // 各月の最終金曜日: 2026-11/27, 2026-12/25, 2027-01/29
      const dtstart = new Date('2026-11-27T00:00:00Z'); // 東京 11/27 9:00（11 月の最終金曜）
      const result = expandRecurrence({
        rrule: 'FREQ=MONTHLY;BYDAY=-1FR',
        dtstart,
        timeZone: TOKYO,
        range: { start: dtstart, end: new Date('2027-02-01T00:00:00Z') }, // 東京 2027-02-01 9:00 まで（排他）
      });
      expect(toISO(result)).toEqual([
        '2026-11-27T00:00:00.000Z',
        '2026-12-25T00:00:00.000Z',
        '2027-01-29T00:00:00.000Z',
      ]);
    });

    it('第 5 週（BYDAY=5FR）は 5 週目の金曜が存在しない月をスキップする', () => {
      // 2026 年の金曜日の数（第 5 金曜の有無）: 1月=5件(5週目=30日)、2〜4月=4件（該当なしでスキップ）、
      // 5月=5件(29日)、6月=4件（スキップ）、7月=5件(31日)
      const dtstart = new Date('2026-01-30T00:00:00Z'); // 東京 1/30 9:00（1 月の第 5 金曜）
      const result = expandRecurrence({
        rrule: 'FREQ=MONTHLY;BYDAY=5FR',
        dtstart,
        timeZone: TOKYO,
        range: { start: dtstart, end: new Date('2026-08-01T00:00:00Z') }, // 東京 8/1 9:00 まで（排他）
      });
      expect(toISO(result)).toEqual([
        '2026-01-30T00:00:00.000Z',
        '2026-05-29T00:00:00.000Z',
        '2026-07-31T00:00:00.000Z',
      ]);
    });

    it('DST 切替月をまたぐ第 2 日曜（BYDAY=2SU、America/New_York）でも現地 9:00 を維持する', () => {
      // 2026 年の DST 開始日（3/8）はちょうど 3 月の第 2 日曜と一致する。
      // 1・2 月は切替前（EST=UTC-5）で現地 9:00=14:00Z、3 月（切替日当日、切替は 2:00 なので
      // 9:00 は切替後）・4 月は EDT（UTC-4）で現地 9:00=13:00Z
      const dtstart = new Date('2026-01-11T14:00:00Z'); // NY 1/11 9:00 EST（1 月の第 2 日曜）
      const result = expandRecurrence({
        rrule: 'FREQ=MONTHLY;BYDAY=2SU',
        dtstart,
        timeZone: NY,
        range: { start: dtstart, end: new Date('2026-05-01T00:00:00Z') },
      });
      expect(toISO(result)).toEqual([
        '2026-01-11T14:00:00.000Z',
        '2026-02-08T14:00:00.000Z',
        '2026-03-08T13:00:00.000Z', // DST 切替日当日（切替後の EDT 9:00）
        '2026-04-12T13:00:00.000Z',
      ]);
      for (const occurrence of result) {
        const wall = getWallClock(occurrence, NY);
        expect([wall.hours, wall.minutes]).toEqual([9, 0]);
      }
    });
  });

  describe('低レベル RRULE 機能（BYSETPOS・BYMONTH・BYYEARDAY・BYWEEKNO・HOURLY/MINUTELY）の展開', () => {
    // expandRecurrence は rrule ライブラリへ委譲しているため、docs/recurrence.md の
    // 代表例に載らないこれらの機能も構造上は展開できるはずである。ここでは各機能を
    // RFC 5545 の定義から独立に計算した期待値と突き合わせて検証する。
    describe('BYSETPOS（BYDAY 等が生成した月内候補集合からの順序選択）', () => {
      it('BYSETPOS=-1 は各月の最終平日（月〜金のうち最後の日）を返す', () => {
        // 2026 年の各月の最終日と曜日（0=日〜6=土）: 1/31=土, 2/28=土, 3/31=火,
        // 4/30=木, 5/31=日, 6/30=火。土日なら平日まで遡る:
        // 1月: 31(土)→30(金) / 2月: 28(土)→27(金) / 3月: 31(火、そのまま)
        // 4月: 30(木、そのまま) / 5月: 31(日)→29(金) / 6月: 30(火、そのまま)
        const dtstart = new Date('2026-01-30T00:00:00Z'); // 東京 1/30 9:00（1 月の最終平日）
        const result = expandRecurrence({
          rrule: 'FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1',
          dtstart,
          timeZone: TOKYO,
          range: { start: dtstart, end: new Date('2026-07-01T00:00:00Z') }, // 東京 7/1 9:00 まで（排他）
        });
        expect(toISO(result)).toEqual([
          '2026-01-30T00:00:00.000Z',
          '2026-02-27T00:00:00.000Z',
          '2026-03-31T00:00:00.000Z',
          '2026-04-30T00:00:00.000Z',
          '2026-05-29T00:00:00.000Z',
          '2026-06-30T00:00:00.000Z',
        ]);
        for (const occurrence of result) {
          const wall = getWallClock(occurrence, TOKYO);
          expect([wall.hours, wall.minutes]).toEqual([9, 0]);
        }
      });

      it('BYSETPOS=1,-1（複数値）は各月の最初と最後の平日をまとめて返す', () => {
        // 2026 年の各月の 1 日の曜日: 1/1=木, 2/1=日, 3/1=日, 4/1=水。
        // 最初の平日: 1月=1(木、そのまま) / 2月=2(月、1 は日曜のためスキップ)
        // 3月=2(月、1 は日曜のためスキップ) / 最終平日は前のテストと同じ計算
        const dtstart = new Date('2026-01-01T00:00:00Z'); // 東京 1/1 9:00（1 月の最初の平日）
        const result = expandRecurrence({
          rrule: 'FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=1,-1',
          dtstart,
          timeZone: TOKYO,
          range: { start: dtstart, end: new Date('2026-04-01T00:00:00Z') }, // 東京 4/1 9:00 まで（排他、4 月分は含めない）
        });
        expect(toISO(result)).toEqual([
          '2026-01-01T00:00:00.000Z', // 1月 最初
          '2026-01-30T00:00:00.000Z', // 1月 最後
          '2026-02-02T00:00:00.000Z', // 2月 最初
          '2026-02-27T00:00:00.000Z', // 2月 最後
          '2026-03-02T00:00:00.000Z', // 3月 最初
          '2026-03-31T00:00:00.000Z', // 3月 最後
        ]);
      });
    });

    it('BYMONTH は FREQ=YEARLY のオカレンスを指定した月にのみ絞り込む', () => {
      const dtstart = new Date('2026-03-15T00:00:00Z'); // 東京 3/15 9:00
      const result = expandRecurrence({
        rrule: 'FREQ=YEARLY;BYMONTH=3,9;BYMONTHDAY=15',
        dtstart,
        timeZone: TOKYO,
        range: { start: dtstart, end: new Date('2028-01-01T00:00:00Z') }, // 東京 2028-01-01 9:00 まで（排他）
      });
      expect(toISO(result)).toEqual([
        '2026-03-15T00:00:00.000Z',
        '2026-09-15T00:00:00.000Z',
        '2027-03-15T00:00:00.000Z',
        '2027-09-15T00:00:00.000Z',
      ]);
    });

    it('BYYEARDAY は年内の通日（正負両方）でオカレンスを指定する', () => {
      // 2026 年（うるう年でない）の通日: 1 日目=1/1、100 日目=1/31+2/28+3/31=90 を
      // 消化した後の 10 日目=4/10、-1 日目（年内最後）=12/31
      const dtstart = new Date('2026-01-01T00:00:00Z'); // 東京 1/1 9:00
      const result = expandRecurrence({
        rrule: 'FREQ=YEARLY;BYYEARDAY=1,100,-1',
        dtstart,
        timeZone: TOKYO,
        range: { start: dtstart, end: new Date('2027-01-01T00:00:00Z') }, // 東京 2027-01-01 9:00 まで（排他、翌年の 1 日目は含めない）
      });
      expect(toISO(result)).toEqual([
        '2026-01-01T00:00:00.000Z',
        '2026-04-10T00:00:00.000Z',
        '2026-12-31T00:00:00.000Z',
      ]);
    });

    describe('BYWEEKNO（ISO 8601 週番号、WKST=MO 前提）', () => {
      it('ISO 週 1 の月曜が前年 12 月に属する年跨ぎの境界でも正しく展開する', () => {
        // ISO 8601 の週 1 は「1/4 を含む週」。各年の週 1 の月曜日:
        // 2026 年→2025-12-29（前年 12 月、年跨ぎ）、2027 年→2027-01-04（同年内）、
        // 2028 年→2028-01-03（同年内）。dtstart 自身が 2026 年分の週 1 の月曜
        const dtstart = new Date('2025-12-29T00:00:00Z'); // 東京 2025-12-29 9:00（月曜、2026 年の ISO 週 1）
        const result = expandRecurrence({
          rrule: 'FREQ=YEARLY;BYWEEKNO=1;BYDAY=MO',
          dtstart,
          timeZone: TOKYO,
          range: { start: dtstart, end: new Date('2028-02-01T00:00:00Z') },
        });
        expect(toISO(result)).toEqual([
          '2025-12-29T00:00:00.000Z', // 2026 年の週 1（前年 12 月に属する）
          '2027-01-04T00:00:00.000Z', // 2027 年の週 1
          '2028-01-03T00:00:00.000Z', // 2028 年の週 1
        ]);
      });
    });

    describe('FREQ=HOURLY / FREQ=MINUTELY の基本ケース', () => {
      it('FREQ=HOURLY;INTERVAL=6 は 6 時間おきに展開する', () => {
        const dtstart = new Date('2026-07-01T00:00:00Z'); // 東京 7/1 9:00
        const result = expandRecurrence({
          rrule: 'FREQ=HOURLY;INTERVAL=6;COUNT=4',
          dtstart,
          timeZone: TOKYO,
          range: { start: dtstart, end: new Date('2026-07-03T00:00:00Z') },
        });
        // 東京 9:00 起点で 6 時間おき: 9:00, 15:00, 21:00, 翌 3:00
        expect(toISO(result)).toEqual([
          '2026-07-01T00:00:00.000Z',
          '2026-07-01T06:00:00.000Z',
          '2026-07-01T12:00:00.000Z',
          '2026-07-01T18:00:00.000Z',
        ]);
      });

      it('FREQ=MINUTELY;INTERVAL=30 は 30 分おきに展開する', () => {
        const dtstart = new Date('2026-07-01T00:00:00Z'); // 東京 7/1 9:00
        const result = expandRecurrence({
          rrule: 'FREQ=MINUTELY;INTERVAL=30;COUNT=4',
          dtstart,
          timeZone: TOKYO,
          range: { start: dtstart, end: new Date('2026-07-03T00:00:00Z') },
        });
        // 東京 9:00 起点で 30 分おき: 9:00, 9:30, 10:00, 10:30
        expect(toISO(result)).toEqual([
          '2026-07-01T00:00:00.000Z',
          '2026-07-01T00:30:00.000Z',
          '2026-07-01T01:00:00.000Z',
          '2026-07-01T01:30:00.000Z',
        ]);
      });
    });
  });

  it('COUNT=5 は範囲が広くても 5 回で打ち切られる', () => {
    const dtstart = new Date('2026-07-01T00:00:00Z'); // 東京 7/1 9:00
    const result = expandRecurrence({
      rrule: 'FREQ=DAILY;COUNT=5',
      dtstart,
      timeZone: TOKYO,
      range: { start: new Date('2026-06-01T00:00:00Z'), end: new Date('2026-08-01T00:00:00Z') },
    });
    expect(toISO(result)).toEqual([
      '2026-07-01T00:00:00.000Z',
      '2026-07-02T00:00:00.000Z',
      '2026-07-03T00:00:00.000Z',
      '2026-07-04T00:00:00.000Z',
      '2026-07-05T00:00:00.000Z',
    ]);
  });

  it('UNTIL はイベント TZ の現地時刻として解釈され、UNTIL ちょうどのオカレンスは含まれる', () => {
    // UNTIL=20260705T100000Z は fake-UTC 空間の値、つまり「東京の現地時刻 2026-07-05 10:00 まで」
    const dtstart = new Date('2026-07-01T01:00:00Z'); // 東京 7/1 10:00
    const result = expandRecurrence({
      rrule: 'FREQ=DAILY;UNTIL=20260705T100000Z',
      dtstart,
      timeZone: TOKYO,
      range: { start: new Date('2026-06-01T00:00:00Z'), end: new Date('2026-08-01T00:00:00Z') },
    });
    expect(toISO(result)).toEqual([
      '2026-07-01T01:00:00.000Z',
      '2026-07-02T01:00:00.000Z',
      '2026-07-03T01:00:00.000Z',
      '2026-07-04T01:00:00.000Z',
      '2026-07-05T01:00:00.000Z', // UNTIL ちょうど（含む）
    ]);
  });

  it('FREQ=MONTHLY;BYMONTHDAY=31 は 31 日がない月をスキップする', () => {
    const dtstart = new Date('2026-01-31T00:00:00Z'); // 東京 1/31 9:00
    const result = expandRecurrence({
      rrule: 'FREQ=MONTHLY;BYMONTHDAY=31',
      dtstart,
      timeZone: TOKYO,
      // 東京の 2026-01-01 0:00 〜 2027-01-01 0:00（排他）
      range: { start: new Date('2025-12-31T15:00:00Z'), end: new Date('2026-12-31T15:00:00Z') },
    });
    expect(toISO(result)).toEqual([
      '2026-01-31T00:00:00.000Z',
      '2026-03-31T00:00:00.000Z', // 2 月はスキップ
      '2026-05-31T00:00:00.000Z', // 4 月はスキップ
      '2026-07-31T00:00:00.000Z', // 6 月はスキップ
      '2026-08-31T00:00:00.000Z',
      '2026-10-31T00:00:00.000Z', // 9 月はスキップ
      '2026-12-31T00:00:00.000Z', // 11 月はスキップ
    ]);
  });

  it('FREQ=MONTHLY（BYMONTHDAY 省略）は同じ日を毎月返す', () => {
    const dtstart = new Date('2026-07-01T00:00:00Z'); // 東京 7/1 9:00
    const result = expandRecurrence({
      rrule: 'FREQ=MONTHLY',
      dtstart,
      timeZone: TOKYO,
      range: { start: dtstart, end: new Date('2027-01-01T00:00:00Z') },
    });
    expect(toISO(result)).toEqual([
      '2026-07-01T00:00:00.000Z',
      '2026-08-01T00:00:00.000Z',
      '2026-09-01T00:00:00.000Z',
      '2026-10-01T00:00:00.000Z',
      '2026-11-01T00:00:00.000Z',
      '2026-12-01T00:00:00.000Z',
    ]);
  });

  it('FREQ=YEARLY は同じ日を毎年返す', () => {
    const dtstart = new Date('2026-07-01T00:00:00Z');
    const result = expandRecurrence({
      rrule: 'FREQ=YEARLY',
      dtstart,
      timeZone: TOKYO,
      range: { start: dtstart, end: new Date('2029-01-01T00:00:00Z') },
    });
    expect(toISO(result)).toEqual([
      '2026-07-01T00:00:00.000Z',
      '2027-07-01T00:00:00.000Z',
      '2028-07-01T00:00:00.000Z',
    ]);
  });

  it('dtstart 自身が最初のオカレンスとして含まれる（範囲 start ちょうども含む）', () => {
    const dtstart = new Date('2026-07-01T00:00:00Z');
    const result = expandRecurrence({
      rrule: 'FREQ=DAILY',
      dtstart,
      timeZone: TOKYO,
      range: { start: dtstart, end: new Date('2026-07-03T00:00:00Z') },
    });
    expect(toISO(result)[0]).toBe('2026-07-01T00:00:00.000Z');
  });

  it('dtstart が BYDAY と一致しない場合は評価起点にのみ使い、オカレンスには合成しない', () => {
    const result = expandRecurrence({
      rrule: 'FREQ=WEEKLY;COUNT=2;BYDAY=MO',
      dtstart: new Date('2026-07-07T09:00:00Z'), // 火曜日
      timeZone: UTC,
      range: {
        start: new Date('2026-07-01T00:00:00Z'),
        end: new Date('2026-07-21T00:00:00Z'),
      },
    });
    expect(toISO(result)).toEqual(['2026-07-13T09:00:00.000Z', '2026-07-20T09:00:00.000Z']);
  });

  it('範囲 end は排他であり、end ちょうどに開始するオカレンスは含まれない', () => {
    const dtstart = new Date('2026-07-01T00:00:00Z');
    const result = expandRecurrence({
      rrule: 'FREQ=DAILY',
      dtstart,
      timeZone: TOKYO,
      // end = 7/3 のオカレンスの開始時刻ちょうど
      range: { start: dtstart, end: new Date('2026-07-03T00:00:00Z') },
    });
    expect(toISO(result)).toEqual(['2026-07-01T00:00:00.000Z', '2026-07-02T00:00:00.000Z']);
  });

  it('UTC をイベント TZ とした場合はそのままの UTC 時刻で展開される', () => {
    const dtstart = new Date('2026-07-01T10:00:00Z');
    const result = expandRecurrence({
      rrule: 'FREQ=DAILY;COUNT=3',
      dtstart,
      timeZone: UTC,
      range: { start: dtstart, end: new Date('2026-08-01T00:00:00Z') },
    });
    expect(toISO(result)).toEqual([
      '2026-07-01T10:00:00.000Z',
      '2026-07-02T10:00:00.000Z',
      '2026-07-03T10:00:00.000Z',
    ]);
  });

  describe('ミリ秒を持つ dtstart の扱い（fake-UTC 変換のミリ秒往復）', () => {
    it('dtstart にミリ秒がある場合でも COUNT=3 は 3 件返り、最初のオカレンスが dtstart とミリ秒まで一致する', () => {
      const dtstart = new Date('2026-07-01T00:00:00.500Z');
      const result = expandRecurrence({
        rrule: 'FREQ=DAILY;COUNT=3',
        dtstart,
        timeZone: TOKYO,
        // range.start を dtstart ちょうどにすることで、ミリ秒切り捨てによる
        // 「最初のオカレンスが range.start 未満になり消える」不具合を検出する
        range: { start: dtstart, end: new Date('2026-08-01T00:00:00Z') },
      });
      expect(result).toHaveLength(3);
      expect(result[0]?.getTime()).toBe(dtstart.getTime());
      expect(toISO(result)).toEqual([
        '2026-07-01T00:00:00.500Z',
        '2026-07-02T00:00:00.500Z',
        '2026-07-03T00:00:00.500Z',
      ]);
    });

    it('1970 年より前の dtstart にミリ秒があっても、dtstart 自身が最初のオカレンスになり以降もミリ秒まで一致する', () => {
      const dtstart = new Date('1965-03-01T08:00:00.250+09:00');
      const result = expandRecurrence({
        rrule: 'FREQ=DAILY;COUNT=3',
        dtstart,
        timeZone: TOKYO,
        range: { start: dtstart, end: new Date('1965-04-01T00:00:00Z') },
      });
      expect(toISO(result)).toEqual([
        '1965-02-28T23:00:00.250Z',
        '1965-03-01T23:00:00.250Z',
        '1965-03-02T23:00:00.250Z',
      ]);
    });

    it('ミリ秒を持つ dtstart と秒単位で同時刻の UNTIL は、そのオカレンスを含まない（UNTIL より後に始まるため）', () => {
      const dtstart = new Date('2026-07-01T00:00:00.500Z'); // 東京 9:00:00.500
      const result = expandRecurrence({
        // UNTIL は東京の現地時刻 7/3 9:00:00（3 件目の 9:00:00.500 より前）
        rrule: 'FREQ=DAILY;UNTIL=20260703T090000Z',
        dtstart,
        timeZone: TOKYO,
        range: { start: dtstart, end: new Date('2026-08-01T00:00:00Z') },
      });
      expect(toISO(result)).toEqual(['2026-07-01T00:00:00.500Z', '2026-07-02T00:00:00.500Z']);
    });

    it.each([
      ['FREQ=HOURLY;COUNT=3', ['00:00:00.250', '01:00:00.250', '02:00:00.250']],
      ['FREQ=MINUTELY;INTERVAL=30;COUNT=3', ['00:00:00.250', '00:30:00.250', '01:00:00.250']],
      ['FREQ=SECONDLY;INTERVAL=20;COUNT=3', ['00:00:00.250', '00:00:20.250', '00:00:40.250']],
    ])('%s でも、2 件目以降のオカレンスが dtstart と同じミリ秒を保つ', (rrule, times) => {
      const dtstart = new Date('2026-07-01T00:00:00.250Z');
      const result = expandRecurrence({
        rrule,
        dtstart,
        timeZone: TOKYO,
        range: { start: dtstart, end: new Date('2026-07-02T00:00:00Z') },
      });
      expect(toISO(result)).toEqual(times.map((time) => `2026-07-01T${time}Z`));
    });

    it('dtstart にミリ秒がある場合、exdates もミリ秒まで一致するオカレンスのみ正しく除外する', () => {
      const dtstart = new Date('2026-07-01T00:00:00.500Z');
      const result = expandRecurrence({
        rrule: 'FREQ=DAILY;COUNT=3',
        dtstart,
        timeZone: TOKYO,
        exdates: [new Date('2026-07-02T00:00:00.500Z')],
        range: { start: new Date('2026-06-01T00:00:00Z'), end: new Date('2026-08-01T00:00:00Z') },
      });
      expect(toISO(result)).toEqual(['2026-07-01T00:00:00.500Z', '2026-07-03T00:00:00.500Z']);
    });
  });

  describe('開始から長い期間が経過したシリーズの展開（範囲が DTSTART から遠い場合）', () => {
    const DAY_MS = 86_400_000;
    /** 東京（UTC+9・DST なし）の現地日時を表す Date を作る。 */
    const tokyo = (isoLocal: string): Date => new Date(`${isoLocal}+09:00`);
    /** 東京の現地日時の範囲（[start, end)）を作る。 */
    const tokyoRange = (start: string, end: string) => ({ start: tokyo(start), end: tokyo(end) });
    /** 起点から `stepMs` 間隔で進めた時刻のうち、範囲内のものを返す（期待値の独立した計算）。 */
    const everyStepInRange = (
      origin: Date,
      stepMs: number,
      range: { start: Date; end: Date },
    ): string[] => {
      const expected: string[] = [];
      for (let ms = origin.getTime(); ms < range.end.getTime(); ms += stepMs) {
        if (ms >= range.start.getTime()) {
          expected.push(new Date(ms).toISOString());
        }
      }
      return expected;
    };

    it('FREQ=DAILY: 26 年前に始まったシリーズでも、範囲内の各日に 1 件ずつ現れる', () => {
      const result = expandRecurrence({
        rrule: 'FREQ=DAILY',
        dtstart: tokyo('2000-01-01T09:00:00'),
        timeZone: TOKYO,
        range: tokyoRange('2026-07-13T00:00:00', '2026-07-16T00:00:00'),
      });
      expect(toISO(result)).toEqual([
        '2026-07-13T00:00:00.000Z',
        '2026-07-14T00:00:00.000Z',
        '2026-07-15T00:00:00.000Z',
      ]);
    });

    it('FREQ=DAILY;INTERVAL=3: 起点から 3 日おきの位相を保つ', () => {
      const dtstart = tokyo('2000-01-01T09:00:00');
      const range = tokyoRange('2026-07-01T00:00:00', '2026-07-15T00:00:00');
      const result = expandRecurrence({
        rrule: 'FREQ=DAILY;INTERVAL=3',
        dtstart,
        timeZone: TOKYO,
        range,
      });
      const expected = everyStepInRange(dtstart, 3 * DAY_MS, range);
      expect(expected).toHaveLength(5);
      expect(toISO(result)).toEqual(expected);
    });

    it('FREQ=WEEKLY（BYDAY なし）: 起点の曜日（木曜）に毎週現れる', () => {
      // 2015-01-01 は木曜
      const result = expandRecurrence({
        rrule: 'FREQ=WEEKLY',
        dtstart: tokyo('2015-01-01T10:00:00'),
        timeZone: TOKYO,
        range: tokyoRange('2026-07-13T00:00:00', '2026-07-27T00:00:00'),
      });
      expect(toISO(result)).toEqual(['2026-07-16T01:00:00.000Z', '2026-07-23T01:00:00.000Z']);
    });

    it('FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE,FR: 起点の週から数えた隔週の位相を保ち、週内の全曜日が現れる', () => {
      // 2020-01-08 は水曜。その週（月曜 2020-01-06 始まり）を 0 週目として偶数週だけに現れる
      const range = tokyoRange('2026-07-01T00:00:00', '2026-08-01T00:00:00');
      const result = expandRecurrence({
        rrule: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE,FR',
        dtstart: tokyo('2020-01-08T09:00:00'),
        timeZone: TOKYO,
        range,
      });
      const firstMonday = tokyo('2020-01-06T09:00:00');
      const expected = [0, 2, 4]
        .flatMap((offsetDays) =>
          everyStepInRange(
            new Date(firstMonday.getTime() + offsetDays * DAY_MS),
            14 * DAY_MS,
            range,
          ),
        )
        .sort();
      expect(expected.length).toBeGreaterThanOrEqual(6);
      expect(toISO(result)).toEqual(expected);
    });

    it('FREQ=MONTHLY（BYMONTHDAY なし）: 起点が 31 日なら 31 日のある月だけに現れる', () => {
      const result = expandRecurrence({
        rrule: 'FREQ=MONTHLY',
        dtstart: tokyo('2010-01-31T09:00:00'),
        timeZone: TOKYO,
        range: tokyoRange('2026-01-01T00:00:00', '2027-01-01T00:00:00'),
      });
      expect(toISO(result)).toEqual([
        '2026-01-31T00:00:00.000Z',
        '2026-03-31T00:00:00.000Z',
        '2026-05-31T00:00:00.000Z',
        '2026-07-31T00:00:00.000Z',
        '2026-08-31T00:00:00.000Z',
        '2026-10-31T00:00:00.000Z',
        '2026-12-31T00:00:00.000Z',
      ]);
    });

    it('FREQ=MONTHLY;INTERVAL=5: 起点の月から 5 か月おきの位相を保つ', () => {
      // 2011-03 を起点に 5 か月おき: …, 2025-10, 2026-03, 2026-08, 2027-01, …
      const result = expandRecurrence({
        rrule: 'FREQ=MONTHLY;INTERVAL=5',
        dtstart: tokyo('2011-03-10T09:00:00'),
        timeZone: TOKYO,
        range: tokyoRange('2026-01-01T00:00:00', '2027-01-01T00:00:00'),
      });
      expect(toISO(result)).toEqual(['2026-03-10T00:00:00.000Z', '2026-08-10T00:00:00.000Z']);
    });

    it('FREQ=MONTHLY;BYDAY=-1FR: 各月の最終金曜に現れる', () => {
      const result = expandRecurrence({
        rrule: 'FREQ=MONTHLY;BYDAY=-1FR',
        dtstart: tokyo('2012-01-27T18:00:00'),
        timeZone: TOKYO,
        range: tokyoRange('2026-07-01T00:00:00', '2026-09-01T00:00:00'),
      });
      expect(toISO(result)).toEqual(['2026-07-31T09:00:00.000Z', '2026-08-28T09:00:00.000Z']);
    });

    it('FREQ=YEARLY: 起点が 2 月 29 日ならうるう年だけに現れる', () => {
      const result = expandRecurrence({
        rrule: 'FREQ=YEARLY',
        dtstart: tokyo('2000-02-29T09:00:00'),
        timeZone: TOKYO,
        range: tokyoRange('2025-01-01T00:00:00', '2030-01-01T00:00:00'),
      });
      expect(toISO(result)).toEqual(['2028-02-29T00:00:00.000Z']);
    });

    it('FREQ=YEARLY;INTERVAL=3: 起点の年から 3 年おきの位相を保つ', () => {
      const result = expandRecurrence({
        rrule: 'FREQ=YEARLY;INTERVAL=3',
        dtstart: tokyo('2001-05-20T09:00:00'),
        timeZone: TOKYO,
        range: tokyoRange('2024-01-01T00:00:00', '2030-01-01T00:00:00'),
      });
      expect(toISO(result)).toEqual(['2025-05-20T00:00:00.000Z', '2028-05-20T00:00:00.000Z']);
    });

    it('COUNT 付き: 起点から数えた回数で打ち切る（最後の 1 件まで現れ、その先には現れない）', () => {
      const dtstart = tokyo('2000-01-01T09:00:00');
      const lastMs = dtstart.getTime() + 9699 * DAY_MS;
      const result = expandRecurrence({
        rrule: 'FREQ=DAILY;COUNT=9700',
        dtstart,
        timeZone: TOKYO,
        range: { start: new Date(lastMs - DAY_MS), end: new Date(lastMs + 30 * DAY_MS) },
      });
      expect(toISO(result)).toEqual([
        new Date(lastMs - DAY_MS).toISOString(),
        new Date(lastMs).toISOString(),
      ]);
    });

    it('UNTIL 付き: UNTIL と同時刻のオカレンスまで現れる', () => {
      // 2015-01-07 は水曜。UNTIL は東京の現地時刻 2026-07-15 09:00
      const result = expandRecurrence({
        rrule: 'FREQ=WEEKLY;UNTIL=20260715T090000Z',
        dtstart: tokyo('2015-01-07T09:00:00'),
        timeZone: TOKYO,
        range: tokyoRange('2026-07-01T00:00:00', '2026-08-01T00:00:00'),
      });
      expect(toISO(result)).toEqual([
        '2026-07-01T00:00:00.000Z',
        '2026-07-08T00:00:00.000Z',
        '2026-07-15T00:00:00.000Z',
      ]);
    });

    it('FREQ=HOURLY;INTERVAL=5: 起点から 5 時間おきの位相を保つ（日をまたいでも崩れない）', () => {
      const dtstart = new Date('2020-01-01T00:00:00Z');
      const range = {
        start: new Date('2026-07-15T00:00:00Z'),
        end: new Date('2026-07-16T00:00:00Z'),
      };
      const result = expandRecurrence({
        rrule: 'FREQ=HOURLY;INTERVAL=5',
        dtstart,
        timeZone: UTC,
        range,
      });
      const expected = everyStepInRange(dtstart, 5 * 3_600_000, range);
      expect(expected.length).toBeGreaterThanOrEqual(4);
      expect(toISO(result)).toEqual(expected);
    });

    it('FREQ=MINUTELY;INTERVAL=90: 起点から 90 分おきの位相を保つ', () => {
      const dtstart = new Date('2024-01-01T00:20:00Z');
      const range = {
        start: new Date('2026-07-15T00:00:00Z'),
        end: new Date('2026-07-15T12:00:00Z'),
      };
      const result = expandRecurrence({
        rrule: 'FREQ=MINUTELY;INTERVAL=90',
        dtstart,
        timeZone: UTC,
        range,
      });
      const expected = everyStepInRange(dtstart, 90 * 60_000, range);
      expect(expected).toHaveLength(8);
      expect(toISO(result)).toEqual(expected);
    });

    it('1970 年より前に始まり、ミリ秒を持つシリーズでも起点の時刻をミリ秒まで保つ', () => {
      const result = expandRecurrence({
        rrule: 'FREQ=DAILY',
        dtstart: new Date('1965-03-01T08:00:00.250+09:00'),
        timeZone: TOKYO,
        range: tokyoRange('2026-07-15T00:00:00', '2026-07-16T00:00:00'),
      });
      expect(toISO(result)).toEqual(['2026-07-14T23:00:00.250Z']);
    });

    it('America/New_York: 25 年前に始まった毎日 9:00 のシリーズが、DST 開始日をまたいでも現地 9:00 を保つ', () => {
      const result = expandRecurrence({
        rrule: 'FREQ=DAILY',
        dtstart: new Date('2001-06-01T13:00:00Z'), // 2001-06-01 09:00 EDT
        timeZone: NY,
        range: { start: new Date('2026-03-07T05:00:00Z'), end: new Date('2026-03-10T04:00:00Z') },
      });
      expect(toISO(result)).toEqual([
        '2026-03-07T14:00:00.000Z', // 09:00 EST
        '2026-03-08T13:00:00.000Z', // 09:00 EDT
        '2026-03-09T13:00:00.000Z',
      ]);
    });

    it('Australia/Sydney: 16 年前に始まった毎週月曜 10:00 のシリーズが、DST 終了後も現地 10:00 を保つ', () => {
      // 2010-01-04 は月曜（AEDT = UTC+11）。2026-04-05 に DST が終わり AEST = UTC+10 になる
      const result = expandRecurrence({
        rrule: 'FREQ=WEEKLY',
        dtstart: new Date('2010-01-03T23:00:00Z'),
        timeZone: 'Australia/Sydney',
        range: { start: new Date('2026-03-29T00:00:00Z'), end: new Date('2026-04-14T00:00:00Z') },
      });
      expect(toISO(result)).toEqual([
        '2026-03-29T23:00:00.000Z', // 3/30（月）10:00 AEDT
        '2026-04-06T00:00:00.000Z', // 4/6（月）10:00 AEST
        '2026-04-13T00:00:00.000Z',
      ]);
    });

    it('範囲が DTSTART より前から始まる場合は、DTSTART 以降のオカレンスだけを返す', () => {
      const result = expandRecurrence({
        rrule: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,FR',
        dtstart: tokyo('2026-07-15T09:00:00'), // 水曜
        timeZone: TOKYO,
        range: tokyoRange('2026-07-01T00:00:00', '2026-08-01T00:00:00'),
      });
      // 起点の週は金曜（7/17）だけ。翌々週は月曜（7/27）と金曜（7/31）
      expect(toISO(result)).toEqual([
        '2026-07-17T00:00:00.000Z',
        '2026-07-27T00:00:00.000Z',
        '2026-07-31T00:00:00.000Z',
      ]);
    });
  });

  describe('INTERVAL と BYHOUR / BYMINUTE / BYSECOND の組み合わせが起点の時刻から到達できる場合・できない場合', () => {
    // 東京の 7/1 0:00 〜 7/3 0:00
    const range = {
      start: new Date('2026-06-30T15:00:00Z'),
      end: new Date('2026-07-02T15:00:00Z'),
    };

    it.each([
      ['FREQ=HOURLY;INTERVAL=2;BYHOUR=9', '2026-07-01T10:00:00+09:00'],
      ['FREQ=HOURLY;INTERVAL=3;BYHOUR=9,10', '2026-07-01T08:00:00+09:00'],
      ['FREQ=HOURLY;INTERVAL=24;BYHOUR=9', '2026-07-01T10:00:00+09:00'],
      ['FREQ=MINUTELY;INTERVAL=30;BYMINUTE=0', '2026-07-01T09:15:00+09:00'],
      ['FREQ=MINUTELY;INTERVAL=45;BYMINUTE=0,15,30,45', '2026-07-01T09:10:00+09:00'],
      ['FREQ=MINUTELY;INTERVAL=120;BYHOUR=9', '2026-07-01T10:00:00+09:00'],
      ['FREQ=SECONDLY;INTERVAL=30;BYSECOND=0', '2026-07-01T09:00:10+09:00'],
    ])('%s を %s から始めると、どの周期も条件に一致しないため空配列を返す', (rrule, start) => {
      const dtstart = new Date(start);
      expect(expandRecurrence({ rrule, dtstart, timeZone: TOKYO, range })).toEqual([]);
      expect(
        previousOccurrenceStart({ rrule, dtstart, timeZone: TOKYO, before: range.end }),
      ).toBeNull();
      expect(countOccurrencesBefore({ rrule, dtstart, timeZone: TOKYO, before: range.end })).toBe(
        0,
      );
    });

    it('起点の時刻が BYHOUR に一致する場合は、起点から INTERVAL ごとに一致する時刻を返す', () => {
      const result = expandRecurrence({
        rrule: 'FREQ=HOURLY;INTERVAL=2;BYHOUR=9',
        dtstart: new Date('2026-07-01T09:00:00+09:00'),
        timeZone: TOKYO,
        range,
      });
      expect(toISO(result)).toEqual(['2026-07-01T00:00:00.000Z', '2026-07-02T00:00:00.000Z']);
    });

    it('起点の時刻が BYHOUR に一致しなくても、INTERVAL を重ねて一致する時刻があればそこから始まる', () => {
      // 8:00 から 3 時間おき → 11:00 が BYHOUR に一致する（8:00 自身はオカレンスにならない）
      const result = expandRecurrence({
        rrule: 'FREQ=HOURLY;INTERVAL=3;BYHOUR=11',
        dtstart: new Date('2026-07-01T08:00:00+09:00'),
        timeZone: TOKYO,
        range,
      });
      expect(toISO(result)).toEqual(['2026-07-01T02:00:00.000Z', '2026-07-02T02:00:00.000Z']);
    });

    describe('曜日条件を併用する FREQ=MINUTELY;INTERVAL=15;BYHOUR=10;BYDAY=MO', () => {
      const rrule = 'FREQ=MINUTELY;INTERVAL=15;BYHOUR=10;BYDAY=MO';
      // 東京の 7/6（月）0:00 〜 7/7（火）0:00
      const monday = {
        start: new Date('2026-07-05T15:00:00Z'),
        end: new Date('2026-07-06T15:00:00Z'),
      };

      it('条件に一致する曜日（月曜 9:10）から始めると、その日の 10 時台のオカレンスを返す', () => {
        const result = expandRecurrence({
          rrule,
          dtstart: new Date('2026-07-06T09:10:00+09:00'),
          timeZone: TOKYO,
          range: monday,
        });
        expect(toISO(result)).toEqual([
          '2026-07-06T01:10:00.000Z',
          '2026-07-06T01:25:00.000Z',
          '2026-07-06T01:40:00.000Z',
          '2026-07-06T01:55:00.000Z',
        ]);
      });

      it('条件に一致しない曜日（火曜 9:10）から始めて 10 時へ到達できない場合は空配列を返す', () => {
        const result = expandRecurrence({
          rrule,
          dtstart: new Date('2026-06-30T09:10:00+09:00'),
          timeZone: TOKYO,
          range: monday,
        });
        expect(result).toEqual([]);
      });
    });
  });

  describe('問い合わせる範囲の広さによらず同じオカレンスを返す（時刻条件を併用する分・秒単位のルール）', () => {
    it.each([
      'FREQ=MINUTELY;INTERVAL=45;BYHOUR=9,10,11',
      'FREQ=MINUTELY;INTERVAL=25;BYHOUR=9',
      'FREQ=SECONDLY;INTERVAL=4000;BYHOUR=9,10',
      'FREQ=SECONDLY;INTERVAL=70;BYMINUTE=0,30',
    ])('%s の 3/10 のオカレンスは、1 日分の範囲でも起点からの範囲でも一致する', (rrule) => {
      const dtstart = new Date('2026-01-01T09:10:00Z');
      const day = {
        start: new Date('2026-03-10T00:00:00Z'),
        end: new Date('2026-03-11T00:00:00Z'),
      };
      const fromDtstart = expandRecurrence({
        rrule,
        dtstart,
        timeZone: UTC,
        range: { start: dtstart, end: day.end },
      });
      const expected = toISO(fromDtstart).filter((iso) => iso >= day.start.toISOString());
      expect(expected.length).toBeGreaterThan(0);
      expect(toISO(expandRecurrence({ rrule, dtstart, timeZone: UTC, range: day }))).toEqual(
        expected,
      );
    });
  });

  describe('秋の DST 切替で 2 回現れる現地時刻の 2 回目に始まるシリーズ', () => {
    // NY の 2026-11-01 は 1:00〜1:59 が 2 回現れる。1 回目は EDT（05:xxZ）、2 回目は EST（06:xxZ）
    const dtstart = new Date('2026-11-01T06:30:00Z'); // NY 1:30 EST（2 回目）
    const range = {
      start: new Date('2026-11-01T00:00:00Z'),
      end: new Date('2026-11-03T00:00:00Z'),
    };

    it('dtstart 自身が最初のオカレンスになる（1 回目の 1:30 へ繰り上げない）', () => {
      const result = expandRecurrence({
        rrule: 'FREQ=DAILY;COUNT=2',
        dtstart,
        timeZone: NY,
        range,
      });
      // 翌日の 1:30 は曖昧でないため通常どおり EST の 1:30
      expect(toISO(result)).toEqual(['2026-11-01T06:30:00.000Z', '2026-11-02T06:30:00.000Z']);
    });

    it('同じ時間帯に続くオカレンスも 2 回目として解決し、dtstart より前のオカレンスを生じない', () => {
      const result = expandRecurrence({
        rrule: 'FREQ=MINUTELY;INTERVAL=15;COUNT=4',
        dtstart,
        timeZone: NY,
        range,
      });
      expect(toISO(result)).toEqual([
        '2026-11-01T06:30:00.000Z', // 1:30 EST
        '2026-11-01T06:45:00.000Z', // 1:45 EST
        '2026-11-01T07:00:00.000Z', // 2:00 EST
        '2026-11-01T07:15:00.000Z', // 2:15 EST
      ]);
    });

    it('previousOccurrenceStart / countOccurrencesBefore も同じ解決に従う', () => {
      const rrule = 'FREQ=MINUTELY;INTERVAL=15';
      const second = new Date('2026-11-01T06:45:00Z');
      expect(
        previousOccurrenceStart({ rrule, dtstart, timeZone: NY, before: second })?.toISOString(),
      ).toBe('2026-11-01T06:30:00.000Z');
      expect(previousOccurrenceStart({ rrule, dtstart, timeZone: NY, before: dtstart })).toBeNull();
      expect(countOccurrencesBefore({ rrule, dtstart, timeZone: NY, before: second })).toBe(1);
      expect(countOccurrencesBefore({ rrule, dtstart, timeZone: NY, before: dtstart })).toBe(0);
    });
  });

  describe('exdates による除外', () => {
    it('exdates とミリ秒単位で一致するオカレンスは除外される', () => {
      const dtstart = new Date('2026-07-01T00:00:00Z');
      const result = expandRecurrence({
        rrule: 'FREQ=DAILY',
        dtstart,
        timeZone: TOKYO,
        exdates: [new Date('2026-07-02T00:00:00Z')],
        range: { start: dtstart, end: new Date('2026-07-04T00:00:00Z') },
      });
      expect(toISO(result)).toEqual(['2026-07-01T00:00:00.000Z', '2026-07-03T00:00:00.000Z']);
    });

    it('1 ミリ秒でもずれた exdates はオカレンスを除外しない', () => {
      const dtstart = new Date('2026-07-01T00:00:00Z');
      const result = expandRecurrence({
        rrule: 'FREQ=DAILY',
        dtstart,
        timeZone: TOKYO,
        exdates: [new Date('2026-07-02T00:00:00.001Z')],
        range: { start: dtstart, end: new Date('2026-07-04T00:00:00Z') },
      });
      expect(toISO(result)).toEqual([
        '2026-07-01T00:00:00.000Z',
        '2026-07-02T00:00:00.000Z',
        '2026-07-03T00:00:00.000Z',
      ]);
    });

    it('すべてのオカレンスが exdates で除外されると空配列を返す', () => {
      const dtstart = new Date('2026-07-01T00:00:00Z');
      const result = expandRecurrence({
        rrule: 'FREQ=DAILY;COUNT=2',
        dtstart,
        timeZone: TOKYO,
        exdates: [new Date('2026-07-01T00:00:00Z'), new Date('2026-07-02T00:00:00Z')],
        range: { start: dtstart, end: new Date('2026-08-01T00:00:00Z') },
      });
      expect(result).toEqual([]);
    });
  });

  describe('空集合になる境界', () => {
    it('範囲が dtstart より前で終わる場合は空配列を返す', () => {
      const result = expandRecurrence({
        rrule: 'FREQ=DAILY',
        dtstart: new Date('2026-07-01T00:00:00Z'),
        timeZone: TOKYO,
        range: { start: new Date('2026-06-01T00:00:00Z'), end: new Date('2026-06-10T00:00:00Z') },
      });
      expect(result).toEqual([]);
    });

    it('範囲が COUNT による最後のオカレンスより後にある場合は空配列を返す', () => {
      const result = expandRecurrence({
        rrule: 'FREQ=DAILY;COUNT=3',
        dtstart: new Date('2026-07-01T00:00:00Z'),
        timeZone: TOKYO,
        range: { start: new Date('2026-08-01T00:00:00Z'), end: new Date('2026-09-01T00:00:00Z') },
      });
      expect(result).toEqual([]);
    });

    it('start >= end の空範囲では空配列を返す', () => {
      const dtstart = new Date('2026-07-01T00:00:00Z');
      const result = expandRecurrence({
        rrule: 'FREQ=DAILY',
        dtstart,
        timeZone: TOKYO,
        range: { start: dtstart, end: dtstart },
      });
      expect(result).toEqual([]);
    });
  });

  it('オカレンスは昇順で返される', () => {
    const dtstart = new Date('2026-07-01T00:00:00Z');
    const result = expandRecurrence({
      rrule: 'FREQ=DAILY;COUNT=10',
      dtstart,
      timeZone: TOKYO,
      range: { start: new Date('2026-06-01T00:00:00Z'), end: new Date('2026-08-01T00:00:00Z') },
    });
    const sorted = [...result].sort((a, b) => a.getTime() - b.getTime());
    expect(toISO(result)).toEqual(toISO(sorted));
  });

  it('不正な RRULE には Error を投げる', () => {
    const dtstart = new Date('2026-07-01T00:00:00Z');
    expect(() =>
      expandRecurrence({
        rrule: 'FOO=BAR',
        dtstart,
        timeZone: TOKYO,
        range: { start: dtstart, end: new Date('2026-08-01T00:00:00Z') },
      }),
    ).toThrow(Error);
  });

  it('toFakeUTC は年 0〜99 を 1900 年代へ誤変換しない', () => {
    // 0050-01-01T00:00Z の UTC 現地成分をそのまま fake-UTC に写しても年が 50 のまま
    const year50 = new Date(0);
    year50.setUTCFullYear(50, 0, 1);
    year50.setUTCHours(0, 0, 0, 0);
    expect(toFakeUTC(year50, 'UTC').getUTCFullYear()).toBe(50);
  });

  it('INTERVAL が 1 未満の RRULE は不正として Error を投げる（黙って 0 件にしない）', () => {
    // RFC 5545 は INTERVAL を正の整数と定める
    const dtstart = new Date('2026-07-01T00:00:00Z');
    const range = { start: dtstart, end: new Date('2026-08-01T00:00:00Z') };
    expect(() =>
      expandRecurrence({ rrule: 'FREQ=DAILY;INTERVAL=0', dtstart, timeZone: TOKYO, range }),
    ).toThrow(/INTERVAL/);
    expect(() =>
      expandRecurrence({ rrule: 'FREQ=DAILY;INTERVAL=-1', dtstart, timeZone: TOKYO, range }),
    ).toThrow(/INTERVAL/);
  });
});

describe('previousOccurrenceStart', () => {
  const dtstart = new Date('2026-07-01T00:00:00Z'); // 東京 7/1 9:00

  it('before がオカレンスの開始ちょうどの場合、そのオカレンスは含まず 1 つ前を返す（排他）', () => {
    const result = previousOccurrenceStart({
      rrule: 'FREQ=DAILY',
      dtstart,
      timeZone: TOKYO,
      before: new Date('2026-07-04T00:00:00Z'), // 7/4 9:00 JST のオカレンスちょうど
    });
    expect(result?.toISOString()).toBe('2026-07-03T00:00:00.000Z');
  });

  it('before がオカレンスの間にある場合、直前のオカレンスを返す', () => {
    const result = previousOccurrenceStart({
      rrule: 'FREQ=DAILY',
      dtstart,
      timeZone: TOKYO,
      before: new Date('2026-07-04T03:00:00Z'), // 7/4 12:00 JST
    });
    expect(result?.toISOString()).toBe('2026-07-04T00:00:00.000Z');
  });

  describe('起点から遠い before・オカレンスの間隔が長いルール', () => {
    /** 東京（UTC+9・DST なし）の現地日時を表す Date を作る。 */
    const tokyo = (isoLocal: string): Date => new Date(`${isoLocal}+09:00`);

    it('26 年前に始まった毎日のシリーズでも、before の直前のオカレンスを返す', () => {
      const result = previousOccurrenceStart({
        rrule: 'FREQ=DAILY',
        dtstart: tokyo('2000-01-01T09:00:00'),
        timeZone: TOKYO,
        before: tokyo('2026-07-15T09:00:00'),
      });
      expect(result).toEqual(tokyo('2026-07-14T09:00:00'));
    });

    it('毎年のシリーズでは、1 年近く前のオカレンスを返す', () => {
      const result = previousOccurrenceStart({
        rrule: 'FREQ=YEARLY',
        dtstart: tokyo('2000-08-01T09:00:00'),
        timeZone: TOKYO,
        before: tokyo('2026-07-15T09:00:00'),
      });
      expect(result).toEqual(tokyo('2025-08-01T09:00:00'));
    });

    it('うるう日だけのシリーズでは、数年前のオカレンスを返す', () => {
      const result = previousOccurrenceStart({
        rrule: 'FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=29',
        dtstart: tokyo('2000-02-29T09:00:00'),
        timeZone: TOKYO,
        before: tokyo('2027-01-01T00:00:00'),
      });
      expect(result).toEqual(tokyo('2024-02-29T09:00:00'));
    });

    it('20 年おきのシリーズでは、10 年以上前のオカレンスを返す', () => {
      const result = previousOccurrenceStart({
        rrule: 'FREQ=YEARLY;INTERVAL=20',
        dtstart: tokyo('1980-03-01T09:00:00'),
        timeZone: TOKYO,
        before: tokyo('2036-07-15T09:00:00'),
      });
      expect(result).toEqual(tokyo('2020-03-01T09:00:00'));
    });

    it('UNTIL で遠い過去に終わったシリーズでは、最後のオカレンスを返す', () => {
      const result = previousOccurrenceStart({
        rrule: 'FREQ=DAILY;UNTIL=20000110T090000Z',
        dtstart: tokyo('2000-01-01T09:00:00'),
        timeZone: TOKYO,
        before: tokyo('2026-07-15T09:00:00'),
      });
      expect(result).toEqual(tokyo('2000-01-10T09:00:00'));
    });

    it('COUNT で遠い過去に終わったシリーズでは、最後のオカレンスを返す', () => {
      const result = previousOccurrenceStart({
        rrule: 'FREQ=DAILY;COUNT=3',
        dtstart: tokyo('2000-01-01T09:00:00'),
        timeZone: TOKYO,
        before: tokyo('2026-07-15T09:00:00'),
      });
      expect(result).toEqual(tokyo('2000-01-03T09:00:00'));
    });

    it('起点がルールに一致せず、before までにオカレンスが 1 つもなければ null を返す', () => {
      // 2000-01-01 は土曜。最初の金曜（1/7）より前を指す
      const result = previousOccurrenceStart({
        rrule: 'FREQ=WEEKLY;BYDAY=FR',
        dtstart: tokyo('2000-01-01T09:00:00'),
        timeZone: TOKYO,
        before: tokyo('2000-01-05T09:00:00'),
      });
      expect(result).toBeNull();
    });

    it('before が起点より前の場合は null を返す', () => {
      const result = previousOccurrenceStart({
        rrule: 'FREQ=DAILY',
        dtstart: tokyo('2000-01-01T09:00:00'),
        timeZone: TOKYO,
        before: tokyo('1999-06-01T09:00:00'),
      });
      expect(result).toBeNull();
    });

    it('before が起点より前でも、不正な RRULE には Error を投げる', () => {
      expect(() =>
        previousOccurrenceStart({
          rrule: 'FOO=BAR',
          dtstart: tokyo('2000-01-01T09:00:00'),
          timeZone: TOKYO,
          before: tokyo('1999-06-01T09:00:00'),
        }),
      ).toThrow(Error);
    });
  });

  it('before が dtstart ちょうどの場合は null を返す', () => {
    const result = previousOccurrenceStart({
      rrule: 'FREQ=DAILY',
      dtstart,
      timeZone: TOKYO,
      before: dtstart,
    });
    expect(result).toBeNull();
  });

  it('before が dtstart より前の場合は null を返す', () => {
    const result = previousOccurrenceStart({
      rrule: 'FREQ=DAILY',
      dtstart,
      timeZone: TOKYO,
      before: new Date('2026-06-01T00:00:00Z'),
    });
    expect(result).toBeNull();
  });

  it('COUNT で打ち切られたルールでは最後のオカレンスを返す', () => {
    const result = previousOccurrenceStart({
      rrule: 'FREQ=DAILY;COUNT=3',
      dtstart,
      timeZone: TOKYO,
      before: new Date('2027-01-01T00:00:00Z'),
    });
    expect(result?.toISOString()).toBe('2026-07-03T00:00:00.000Z');
  });

  it('DST 切替を跨いでも正しい直前のオカレンス（現地 9:00）を返す', () => {
    const result = previousOccurrenceStart({
      rrule: 'FREQ=DAILY',
      dtstart: new Date('2026-03-06T14:00:00Z'), // NY 3/6 9:00 EST
      timeZone: NY,
      before: new Date('2026-03-09T13:00:00Z'), // NY 3/9 9:00 EDT のオカレンスちょうど
    });
    expect(result?.toISOString()).toBe('2026-03-08T13:00:00.000Z'); // 3/8 9:00 EDT
  });

  it('不正な RRULE には Error を投げる', () => {
    expect(() =>
      previousOccurrenceStart({
        rrule: 'FREQ=BOGUS',
        dtstart,
        timeZone: TOKYO,
        before: new Date('2026-08-01T00:00:00Z'),
      }),
    ).toThrow(Error);
  });
});

describe('1970 年より前に始まりミリ秒を持つシリーズの前後関係', () => {
  // 東京 1965-03-01 8:00:00.250 から毎日。オカレンスは 2/28・3/1・3/2 の 23:00:00.250Z …
  const dtstart = new Date('1965-03-01T08:00:00.250+09:00');
  const third = new Date('1965-03-02T23:00:00.250Z');

  it('previousOccurrenceStart は直前のオカレンスをミリ秒まで一致させて返す', () => {
    const result = previousOccurrenceStart({
      rrule: 'FREQ=DAILY',
      dtstart,
      timeZone: TOKYO,
      before: third,
    });
    expect(result?.toISOString()).toBe('1965-03-01T23:00:00.250Z');
  });

  it('countOccurrencesBefore は dtstart 自身を含めて数える', () => {
    expect(
      countOccurrencesBefore({ rrule: 'FREQ=DAILY', dtstart, timeZone: TOKYO, before: third }),
    ).toBe(2);
  });

  it('truncateRRule で打ち切ったルールは、直前のオカレンスまでをちょうど含む', () => {
    const truncated = truncateRRule({
      rrule: 'FREQ=DAILY',
      dtstart,
      timeZone: TOKYO,
      until: third,
    });
    const result = expandRecurrence({
      rrule: truncated,
      dtstart,
      timeZone: TOKYO,
      range: { start: new Date('1965-01-01T00:00:00Z'), end: new Date('1966-01-01T00:00:00Z') },
    });
    expect(toISO(result)).toEqual(['1965-02-28T23:00:00.250Z', '1965-03-01T23:00:00.250Z']);
  });
});

describe('countOccurrencesBefore', () => {
  const dtstart = new Date('2026-07-01T00:00:00Z'); // 東京 7/1 9:00

  it('before ちょうどに開始するオカレンスは数えない（排他）', () => {
    const count = countOccurrencesBefore({
      rrule: 'FREQ=DAILY',
      dtstart,
      timeZone: TOKYO,
      before: new Date('2026-07-04T00:00:00Z'), // 7/4 9:00 JST のオカレンスちょうど
    });
    expect(count).toBe(3); // 7/1, 7/2, 7/3
  });

  it('before がオカレンスの間にある場合、その直前までのオカレンスを数える', () => {
    const count = countOccurrencesBefore({
      rrule: 'FREQ=DAILY',
      dtstart,
      timeZone: TOKYO,
      before: new Date('2026-07-04T03:00:00Z'), // 7/4 12:00 JST
    });
    expect(count).toBe(4); // 7/1〜7/4
  });

  it('before が dtstart 以前の場合は 0 を返す', () => {
    expect(
      countOccurrencesBefore({ rrule: 'FREQ=DAILY', dtstart, timeZone: TOKYO, before: dtstart }),
    ).toBe(0);
    expect(
      countOccurrencesBefore({
        rrule: 'FREQ=DAILY',
        dtstart,
        timeZone: TOKYO,
        before: new Date('2026-06-01T00:00:00Z'),
      }),
    ).toBe(0);
  });

  it('COUNT を超えて数えない', () => {
    const count = countOccurrencesBefore({
      rrule: 'FREQ=DAILY;COUNT=3',
      dtstart,
      timeZone: TOKYO,
      before: new Date('2027-01-01T00:00:00Z'),
    });
    expect(count).toBe(3);
  });

  it('DST 切替を跨いだオカレンスも正しく数える', () => {
    const count = countOccurrencesBefore({
      rrule: 'FREQ=DAILY',
      dtstart: new Date('2026-03-06T14:00:00Z'), // NY 3/6 9:00 EST
      timeZone: NY,
      before: new Date('2026-03-10T04:00:00Z'), // NY 3/10 0:00 EDT
    });
    expect(count).toBe(4); // 3/6, 3/7, 3/8, 3/9
  });

  it('不正な RRULE には Error を投げる', () => {
    expect(() =>
      countOccurrencesBefore({
        rrule: '',
        dtstart,
        timeZone: TOKYO,
        before: new Date('2026-08-01T00:00:00Z'),
      }),
    ).toThrow(Error);
  });
});

describe('truncateRRule', () => {
  const dtstart = new Date('2026-07-01T00:00:00Z'); // 東京 7/1 9:00

  it('COUNT を削除して UNTIL（until 直前のオカレンスの fake-UTC 時刻）に置き換える', () => {
    const result = truncateRRule({
      rrule: 'FREQ=DAILY;COUNT=10',
      dtstart,
      timeZone: TOKYO,
      // 5 回目のオカレンス（東京 7/5 9:00）で打ち切る
      until: new Date('2026-07-05T00:00:00Z'),
    });
    expect(result).not.toContain('COUNT');
    // until 直前のオカレンスは 4 回目（東京 7/4 9:00）。その fake-UTC 時刻を UNTIL にする
    expect(result).toBe('FREQ=DAILY;UNTIL=20260704T090000Z');
  });

  it('COUNT=10 のルールを 5 回目で打ち切ると展開結果が 4 回になる', () => {
    const truncated = truncateRRule({
      rrule: 'FREQ=DAILY;COUNT=10',
      dtstart,
      timeZone: TOKYO,
      until: new Date('2026-07-05T00:00:00Z'), // 5 回目のオカレンスの開始
    });
    const result = expandRecurrence({
      rrule: truncated,
      dtstart,
      timeZone: TOKYO,
      range: { start: new Date('2026-06-01T00:00:00Z'), end: new Date('2026-08-01T00:00:00Z') },
    });
    expect(toISO(result)).toEqual([
      '2026-07-01T00:00:00.000Z',
      '2026-07-02T00:00:00.000Z',
      '2026-07-03T00:00:00.000Z',
      '2026-07-04T00:00:00.000Z',
    ]);
  });

  it('既存の UNTIL は新しい打ち切り位置で置き換えられる', () => {
    const result = truncateRRule({
      rrule: 'FREQ=DAILY;UNTIL=20260731T090000Z',
      dtstart,
      timeZone: TOKYO,
      until: new Date('2026-07-05T00:00:00Z'),
    });
    expect(result).toBe('FREQ=DAILY;UNTIL=20260704T090000Z');
  });

  it('until 以降（含む）のオカレンスを含まず、直前のオカレンスは含む', () => {
    // until をオカレンスとオカレンスの間（東京 7/5 12:00）に置くと、7/5 9:00 のオカレンスは残る
    const truncated = truncateRRule({
      rrule: 'FREQ=DAILY',
      dtstart,
      timeZone: TOKYO,
      until: new Date('2026-07-05T03:00:00Z'), // 東京 7/5 12:00
    });
    const result = expandRecurrence({
      rrule: truncated,
      dtstart,
      timeZone: TOKYO,
      range: { start: new Date('2026-06-01T00:00:00Z'), end: new Date('2026-08-01T00:00:00Z') },
    });
    expect(toISO(result).at(-1)).toBe('2026-07-05T00:00:00.000Z');
    for (const occurrence of result) {
      expect(occurrence.getTime()).toBeLessThan(new Date('2026-07-05T03:00:00Z').getTime());
    }
  });

  it('DST 切替を跨ぐ打ち切りでも現地時刻基準で正しく打ち切られる', () => {
    // NY の毎日 9:00 を、切替後最初のオカレンス（3/8 9:00 EDT = 13:00Z）で打ち切る
    const nyDtstart = new Date('2026-03-06T14:00:00Z');
    const truncated = truncateRRule({
      rrule: 'FREQ=DAILY',
      dtstart: nyDtstart,
      timeZone: NY,
      until: new Date('2026-03-08T13:00:00Z'),
    });
    // until 直前のオカレンスは 3/7 9:00 EST。その fake-UTC 時刻を UNTIL にする
    expect(truncated).toBe('FREQ=DAILY;UNTIL=20260307T090000Z');
    const result = expandRecurrence({
      rrule: truncated,
      dtstart: nyDtstart,
      timeZone: NY,
      range: { start: new Date('2026-03-01T00:00:00Z'), end: new Date('2026-04-01T00:00:00Z') },
    });
    expect(toISO(result)).toEqual(['2026-03-06T14:00:00.000Z', '2026-03-07T14:00:00.000Z']);
  });

  describe('until の境界が壊れるケース（ミリ秒・DST 曖昧時刻）', () => {
    it('until にミリ秒がある場合でも、直前のオカレンス（ミリ秒付き）が消えずに残る', () => {
      // dtstart は毎日 9:00（東京）でミリ秒 .499 を持つ。5 回目のオカレンスは
      // 2026-07-05T00:00:00.499Z。until はその 1ms 後（.500Z）なので
      // 5 回目のオカレンスは「until より前」として残るべき
      const msDtstart = new Date('2026-07-01T00:00:00.499Z');
      const truncated = truncateRRule({
        rrule: 'FREQ=DAILY',
        dtstart: msDtstart,
        timeZone: TOKYO,
        until: new Date('2026-07-05T00:00:00.500Z'),
      });
      const result = expandRecurrence({
        rrule: truncated,
        dtstart: msDtstart,
        timeZone: TOKYO,
        range: { start: new Date('2026-06-01T00:00:00Z'), end: new Date('2026-08-01T00:00:00Z') },
      });
      expect(toISO(result)).toEqual([
        '2026-07-01T00:00:00.499Z',
        '2026-07-02T00:00:00.499Z',
        '2026-07-03T00:00:00.499Z',
        '2026-07-04T00:00:00.499Z',
        '2026-07-05T00:00:00.499Z',
      ]);
    });

    it('DST 秋切替の曖昧時間帯を跨ぐ打ち切りでも、絶対時刻順序で正しく直前のオカレンスを残す', () => {
      // NY の毎日 1:30。2026-11-01 は DST 終了（EDT→EST）で 1:00〜1:59 が
      // 2 回現れる曖昧時間帯。この日の 1:30 は早い方のオフセット（EDT）で
      // 解決され、絶対時刻は 05:30Z になる
      const nyDtstart = new Date('2026-10-25T05:30:00Z'); // NY 10/25 1:30 EDT
      const truncated = truncateRRule({
        rrule: 'FREQ=DAILY',
        dtstart: nyDtstart,
        timeZone: NY,
        // 11/1 のオカレンス（05:30Z）と 11/2 のオカレンス（06:30Z）の間の絶対時刻
        until: new Date('2026-11-01T06:00:00Z'),
      });
      const result = expandRecurrence({
        rrule: truncated,
        dtstart: nyDtstart,
        timeZone: NY,
        range: { start: new Date('2026-10-01T00:00:00Z'), end: new Date('2026-12-01T00:00:00Z') },
      });
      // 11/1 のオカレンス（05:30Z）は残り、11/2 以降は含まれない
      expect(toISO(result).at(-1)).toBe('2026-11-01T05:30:00.000Z');
      for (const occurrence of result) {
        expect(occurrence.getTime()).toBeLessThan(new Date('2026-11-01T06:00:00Z').getTime());
      }
    });
  });

  describe('until より前にルール由来のオカレンスが 1 つもない場合', () => {
    const expandAll = (rrule: string): string[] =>
      toISO(
        expandRecurrence({
          rrule,
          dtstart,
          timeZone: TOKYO,
          range: { start: new Date('2026-06-01T00:00:00Z'), end: new Date('2026-09-01T00:00:00Z') },
        }),
      );

    it('until が最初のオカレンスなら、打ち切り後のルールは 1 回も生成しない', () => {
      const truncated = truncateRRule({
        rrule: 'FREQ=DAILY;UNTIL=20260731T090000Z',
        dtstart,
        timeZone: TOKYO,
        until: dtstart,
      });
      // until（東京 7/1 9:00）の 1 ミリ秒前で打ち切る。UNTIL は秒精度なので 8:59:59 になる
      expect(truncated).toBe('FREQ=DAILY;UNTIL=20260701T085959Z');
      expect(expandAll(truncated)).toEqual([]);
    });

    it('既存の UNTIL が until より前なら、既存の UNTIL を保つ（打ち切りで期間を延ばさない）', () => {
      // 起点は水曜。「毎週金曜・7/2（木）まで」はルール由来のオカレンスを 1 つも持たない
      const rrule = 'FREQ=WEEKLY;BYDAY=FR;UNTIL=20260702T090000Z';
      expect(expandAll(rrule)).toEqual([]);
      const truncated = truncateRRule({
        rrule,
        dtstart,
        timeZone: TOKYO,
        until: new Date('2026-07-20T00:00:00Z'), // 東京 7/20 9:00
      });
      expect(truncated).toBe(rrule);
      // 7/3・7/10・7/17 の金曜が新たに現れない
      expect(expandAll(truncated)).toEqual([]);
    });

    it('COUNT 付きルールでも、打ち切り後のルールは 1 回も生成しない', () => {
      const truncated = truncateRRule({
        rrule: 'FREQ=DAILY;COUNT=3',
        dtstart,
        timeZone: TOKYO,
        until: new Date('2026-06-20T00:00:00Z'), // 起点より前
      });
      expect(truncated).not.toContain('COUNT');
      expect(expandAll(truncated)).toEqual([]);
    });
  });

  it('不正な RRULE には Error を投げる', () => {
    expect(() =>
      truncateRRule({
        rrule: 'FOO=BAR',
        dtstart,
        timeZone: TOKYO,
        until: new Date('2026-07-05T00:00:00Z'),
      }),
    ).toThrow(Error);
  });
});
