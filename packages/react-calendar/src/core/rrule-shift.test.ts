/**
 * rrule-shift.ts のテスト。
 *
 * `from` / `to` は「UTC 成分が現地時刻の成分と一致する Date」で渡す（イベントの
 * タイムゾーンにおける現地日時をそのまま UTC の成分に載せた値）。テストでは
 * `wall('2026-07-13T09:00:00')` のように現地日時の文字列から作る。
 *
 * 2026 年 7 月の暦: 7/1 は水曜。月曜は 6・13・20・27、火曜は 7・14・21・28、
 * 金曜は 3・10・17・24・31、木曜は 2・9・16・23・30。
 */
import { describe, expect, it } from 'vitest';
import { expandRecurrence } from './recurrence';
import { planSeriesMove, type SeriesMove, shiftRRule } from './rrule-shift';

/** 現地日時の文字列を「UTC 成分が現地時刻の成分と一致する Date」にする。 */
function wall(text: string): Date {
  return new Date(`${text}Z`);
}

/** UTC を現地時刻とみなして展開したオカレンスの開始 ISO 文字列一覧を返す。 */
function expandInUtc(rrule: string, dtstart: Date, days = 40): string[] {
  return expandRecurrence({
    rrule,
    dtstart,
    timeZone: 'UTC',
    range: { start: dtstart, end: new Date(dtstart.getTime() + days * 24 * 60 * 60 * 1000) },
  }).map((date) => date.toISOString());
}

describe('shiftRRule', () => {
  describe('移動がない場合', () => {
    it('from と to が同じなら元の文字列をそのまま返す', () => {
      const rrule = 'RRULE:freq=weekly;byday=MO;until=20260727T090000Z';
      expect(shiftRRule(rrule, wall('2026-07-13T09:00:00'), wall('2026-07-13T09:00:00'))).toBe(
        rrule,
      );
    });

    it('日時を固定する部分を持たないルールは、移動しても元の文字列をそのまま返す', () => {
      expect(
        shiftRRule('FREQ=DAILY;COUNT=5', wall('2026-07-03T09:00:00'), wall('2026-07-04T10:30:00')),
      ).toBe('FREQ=DAILY;COUNT=5');
    });
  });

  describe('UNTIL', () => {
    it('時刻付きの UNTIL は現地時刻の差だけ動く', () => {
      expect(
        shiftRRule(
          'FREQ=DAILY;UNTIL=20260705T090000Z',
          wall('2026-07-01T09:00:00'),
          wall('2026-07-01T10:00:00'),
        ),
      ).toBe('FREQ=DAILY;UNTIL=20260705T100000Z');
    });

    it('前の日へ動かすと UNTIL の日付も同じ日数だけ戻る', () => {
      expect(
        shiftRRule(
          'FREQ=DAILY;UNTIL=20260705T090000Z',
          wall('2026-07-03T09:00:00'),
          wall('2026-07-02T09:00:00'),
        ),
      ).toBe('FREQ=DAILY;UNTIL=20260704T090000Z');
    });

    it('月末・年末をまたぐ繰り上がりを暦どおりに処理する', () => {
      expect(
        shiftRRule(
          'FREQ=DAILY;UNTIL=20261231T233000Z',
          wall('2026-12-01T23:30:00'),
          wall('2026-12-02T00:30:00'),
        ),
      ).toBe('FREQ=DAILY;UNTIL=20270101T003000Z');
    });

    it('日付のみの UNTIL は、日単位の移動なら日付のみの形式のまま動く', () => {
      expect(
        shiftRRule(
          'FREQ=DAILY;UNTIL=20260705',
          wall('2026-07-03T00:00:00'),
          wall('2026-07-05T00:00:00'),
        ),
      ).toBe('FREQ=DAILY;UNTIL=20260707');
    });

    it('日付のみの UNTIL は、時刻の変化を伴う移動では時刻付きの形式になる', () => {
      expect(
        shiftRRule(
          'FREQ=DAILY;UNTIL=20260705',
          wall('2026-07-03T00:00:00'),
          wall('2026-07-03T10:00:00'),
        ),
      ).toBe('FREQ=DAILY;UNTIL=20260705T100000Z');
    });

    it('1 秒未満の端数が出る移動では、直後の整数秒へ切り上げる', () => {
      // UNTIL は秒精度のため、切り捨てると最後のオカレンス（9:00:00.500）が UNTIL を超えてしまう
      expect(
        shiftRRule(
          'FREQ=DAILY;UNTIL=20260705T090000Z',
          wall('2026-07-01T09:00:00'),
          wall('2026-07-01T09:00:00.500'),
        ),
      ).toBe('FREQ=DAILY;UNTIL=20260705T090001Z');
    });

    it("'RRULE:' プレフィックスと他のパラメータの表記を保つ", () => {
      expect(
        shiftRRule(
          'RRULE:freq=daily;interval=2;until=20260705T090000Z',
          wall('2026-07-01T09:00:00'),
          wall('2026-07-01T10:00:00'),
        ),
      ).toBe('RRULE:freq=daily;interval=2;UNTIL=20260705T100000Z');
    });
  });

  describe('WEEKLY の BYDAY（曜日の集合）', () => {
    it('動かした日数だけ曜日を回す', () => {
      expect(
        shiftRRule(
          'FREQ=WEEKLY;BYDAY=MO;COUNT=4',
          wall('2026-07-13T09:00:00'), // 月曜
          wall('2026-07-14T09:00:00'), // 火曜
        ),
      ).toBe('FREQ=WEEKLY;BYDAY=TU;COUNT=4');
    });

    it('複数の曜日はすべて同じ日数だけ回る（前日への移動は週をまたいで日曜になる）', () => {
      expect(
        shiftRRule(
          'FREQ=WEEKLY;BYDAY=MO,WE,FR',
          wall('2026-07-13T09:00:00'), // 月曜
          wall('2026-07-12T09:00:00'), // 日曜
        ),
      ).toBe('FREQ=WEEKLY;BYDAY=SU,TU,TH');
    });

    it('ちょうど 1 週間の移動では曜日は変わらない', () => {
      expect(
        shiftRRule(
          'FREQ=WEEKLY;BYDAY=MO,WE',
          wall('2026-07-13T09:00:00'),
          wall('2026-07-20T09:00:00'),
        ),
      ).toBe('FREQ=WEEKLY;BYDAY=MO,WE');
    });

    it('同じ日の中で時刻だけを変えた場合は曜日を変えない', () => {
      expect(
        shiftRRule(
          'FREQ=WEEKLY;BYDAY=MO,WE',
          wall('2026-07-13T09:00:00'),
          wall('2026-07-13T15:00:00'),
        ),
      ).toBe('FREQ=WEEKLY;BYDAY=MO,WE');
    });

    it('隔週でも、すべての曜日が同じ週数だけ動くなら曜日を回す', () => {
      // WKST 省略時の週は月曜始まり。火曜 → 月曜・日曜 → 土曜のどちらも同じ週の中で動く
      const shifted = shiftRRule(
        'FREQ=WEEKLY;INTERVAL=2;BYDAY=SU,TU',
        wall('2026-07-14T09:00:00'), // 火曜
        wall('2026-07-13T09:00:00'), // 月曜
      );
      expect(shifted).toBe('FREQ=WEEKLY;INTERVAL=2;BYDAY=SA,MO');
      // 元のシリーズ（7/14 火・7/19 日・7/28 火・8/2 日）を 1 日ずつ前へ動かした並びになる
      expect(expandInUtc(shifted, wall('2026-07-13T09:00:00'), 21)).toEqual([
        '2026-07-13T09:00:00.000Z',
        '2026-07-18T09:00:00.000Z',
        '2026-07-27T09:00:00.000Z',
        '2026-08-01T09:00:00.000Z',
      ]);
    });

    it('隔週で一部の曜日だけが週の境界をまたぐ移動は、ルールを変えない', () => {
      // 金曜 → 翌週の月曜（+3 日）。月・水は同じ週に残り、金だけが翌週へ移るため、
      // 曜日を回すだけでは隔週の位相を保てない
      const rrule = 'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE,FR';
      expect(shiftRRule(rrule, wall('2026-07-17T09:00:00'), wall('2026-07-20T09:00:00'))).toBe(
        rrule,
      );
    });

    it('週の境界は WKST に従って判定する', () => {
      // WKST=SU（日曜始まり）では、日曜 → 土曜の移動だけが前の週へまたぐ
      const sundayStart = 'FREQ=WEEKLY;INTERVAL=2;BYDAY=SU,TU;WKST=SU';
      expect(
        shiftRRule(sundayStart, wall('2026-07-14T09:00:00'), wall('2026-07-13T09:00:00')),
      ).toBe(sundayStart);
    });

    it('隔週で、シリーズの起点の曜日だけが週の境界をまたぐ移動は、ルールを変えない', () => {
      // 起点が日曜（ルールに一致しない起点）のシリーズで、火曜のオカレンスを水曜へ動かす。
      // 起点は翌週の月曜へ移り週の数え始めが 1 週ずれるため、曜日を回すだけでは位相を保てない
      const rrule = 'FREQ=WEEKLY;INTERVAL=2;BYDAY=TU,WE';
      const from = wall('2026-07-14T09:00:00'); // 火曜
      const to = wall('2026-07-15T09:00:00'); // 水曜
      expect(shiftRRule(rrule, from, to, wall('2026-07-12T09:00:00'))).toBe(rrule);
      // 起点が対象オカレンス自身（省略時）なら、同じ週の中の移動として曜日を回す
      expect(shiftRRule(rrule, from, to)).toBe('FREQ=WEEKLY;INTERVAL=2;BYDAY=WE,TH');
    });

    it('BYDAY を持たない WEEKLY は変更しない（曜日は開始日時から決まる）', () => {
      expect(
        shiftRRule(
          'FREQ=WEEKLY;INTERVAL=2',
          wall('2026-07-13T09:00:00'),
          wall('2026-07-14T09:00:00'),
        ),
      ).toBe('FREQ=WEEKLY;INTERVAL=2');
    });
  });

  describe('MONTHLY の BYMONTHDAY（単一の正の日）', () => {
    it('対象オカレンスの日と一致する場合は、移動先の日に置き換える', () => {
      expect(
        shiftRRule(
          'FREQ=MONTHLY;BYMONTHDAY=15;COUNT=2',
          wall('2026-07-15T09:00:00'),
          wall('2026-07-16T09:00:00'),
        ),
      ).toBe('FREQ=MONTHLY;BYMONTHDAY=16;COUNT=2');
    });

    it('翌月の同じ日への移動では値は変わらない', () => {
      expect(
        shiftRRule(
          'FREQ=MONTHLY;BYMONTHDAY=15',
          wall('2026-07-15T09:00:00'),
          wall('2026-08-15T09:00:00'),
        ),
      ).toBe('FREQ=MONTHLY;BYMONTHDAY=15');
    });

    it('対象オカレンスの日と一致しない場合は変更しない', () => {
      const rrule = 'FREQ=MONTHLY;BYMONTHDAY=15';
      expect(shiftRRule(rrule, wall('2026-07-20T09:00:00'), wall('2026-07-21T09:00:00'))).toBe(
        rrule,
      );
    });

    it.each(['FREQ=MONTHLY;BYMONTHDAY=-1', 'FREQ=MONTHLY;BYMONTHDAY=15,31'])(
      '月末からの指定・複数指定（%s）は変更しない',
      (rrule) => {
        expect(shiftRRule(rrule, wall('2026-07-31T09:00:00'), wall('2026-07-30T09:00:00'))).toBe(
          rrule,
        );
      },
    );
  });

  describe('MONTHLY の BYDAY（単一の第 n 曜日）', () => {
    it('対象オカレンスと一致する場合は、移動先の日付から第 n 曜日を求め直す', () => {
      expect(
        shiftRRule(
          'FREQ=MONTHLY;BYDAY=2TU',
          wall('2026-07-14T09:00:00'), // 第 2 火曜
          wall('2026-07-17T09:00:00'), // 第 3 金曜
        ),
      ).toBe('FREQ=MONTHLY;BYDAY=3FR');
    });

    it('月末から数える指定は、移動後も月末から数える', () => {
      expect(
        shiftRRule(
          'FREQ=MONTHLY;BYDAY=-1FR',
          wall('2026-07-31T09:00:00'), // 最終金曜
          wall('2026-07-30T09:00:00'), // 最終木曜
        ),
      ).toBe('FREQ=MONTHLY;BYDAY=-1TH');
      expect(
        shiftRRule(
          'FREQ=MONTHLY;BYDAY=-1FR',
          wall('2026-07-31T09:00:00'),
          wall('2026-07-23T09:00:00'), // 最後から 2 番目の木曜
        ),
      ).toBe('FREQ=MONTHLY;BYDAY=-2TH');
    });

    it('符号付きの表記（+2TU）も一致として扱う', () => {
      expect(
        shiftRRule(
          'FREQ=MONTHLY;BYDAY=+2TU',
          wall('2026-07-14T09:00:00'),
          wall('2026-07-07T09:00:00'), // 第 1 火曜
        ),
      ).toBe('FREQ=MONTHLY;BYDAY=1TU');
    });

    it('対象オカレンスが指定の第 n 曜日でない場合は変更しない', () => {
      const rrule = 'FREQ=MONTHLY;BYDAY=2TU';
      expect(shiftRRule(rrule, wall('2026-07-21T09:00:00'), wall('2026-07-22T09:00:00'))).toBe(
        rrule,
      );
    });

    it.each([
      'FREQ=MONTHLY;BYDAY=TU',
      'FREQ=MONTHLY;BYDAY=1MO,3MO',
      'FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1',
    ])('序数なし・複数・BYSETPOS 併用（%s）は変更しない', (rrule) => {
      expect(shiftRRule(rrule, wall('2026-07-14T09:00:00'), wall('2026-07-15T09:00:00'))).toBe(
        rrule,
      );
    });
  });

  describe('YEARLY の BYMONTH + BYMONTHDAY（どちらも単一）', () => {
    it('対象オカレンスの月日と一致する場合は、移動先の月日に置き換える', () => {
      expect(
        shiftRRule(
          'FREQ=YEARLY;BYMONTH=7;BYMONTHDAY=15',
          wall('2026-07-15T09:00:00'),
          wall('2026-08-02T09:00:00'),
        ),
      ).toBe('FREQ=YEARLY;BYMONTH=8;BYMONTHDAY=2');
    });

    it('対象オカレンスの月日と一致しない場合は変更しない', () => {
      const rrule = 'FREQ=YEARLY;BYMONTH=7;BYMONTHDAY=15';
      expect(shiftRRule(rrule, wall('2026-07-20T09:00:00'), wall('2026-07-21T09:00:00'))).toBe(
        rrule,
      );
    });

    it.each([
      'FREQ=YEARLY;BYMONTH=7',
      'FREQ=YEARLY;BYMONTH=7,8;BYMONTHDAY=15',
      'FREQ=YEARLY;BYYEARDAY=196',
      'FREQ=YEARLY;BYWEEKNO=29;BYDAY=WE',
    ])('それ以外の形（%s）は変更しない', (rrule) => {
      expect(shiftRRule(rrule, wall('2026-07-15T09:00:00'), wall('2026-08-02T09:00:00'))).toBe(
        rrule,
      );
    });
  });

  describe('BYHOUR / BYMINUTE / BYSECOND', () => {
    it('対象オカレンスの時刻と一致する単一値は、移動先の時刻に置き換える', () => {
      expect(
        shiftRRule(
          'FREQ=DAILY;BYHOUR=9;BYMINUTE=0;BYSECOND=0',
          wall('2026-07-03T09:00:00'),
          wall('2026-07-03T10:30:15'),
        ),
      ).toBe('FREQ=DAILY;BYHOUR=10;BYMINUTE=30;BYSECOND=15');
    });

    it('変わらない成分は書き換えない（分だけの移動では BYHOUR を保つ）', () => {
      expect(
        shiftRRule(
          'FREQ=DAILY;BYHOUR=9,15',
          wall('2026-07-03T09:00:00'),
          wall('2026-07-03T09:30:00'),
        ),
      ).toBe('FREQ=DAILY;BYHOUR=9,15');
    });

    it('対象の時刻が単一値と一致しない（ルール外の臨時回を動かす） → ルールのオカレンスの時刻から同じだけ動かす', () => {
      // ルールのオカレンスは 8:00。対象（9:00 の臨時回）を 1 時間後ろへ動かすと、ルールは 9:00 になる
      expect(
        shiftRRule('FREQ=DAILY;BYHOUR=8', wall('2026-07-03T09:00:00'), wall('2026-07-03T10:00:00')),
      ).toBe('FREQ=DAILY;BYHOUR=9');
    });

    it('DAILY 以上の頻度で複数値の BYHOUR の時が変わる移動は、ルールを変えない', () => {
      const rrule = 'FREQ=DAILY;BYHOUR=9,15';
      expect(shiftRRule(rrule, wall('2026-07-03T09:00:00'), wall('2026-07-03T10:00:00'))).toBe(
        rrule,
      );
    });

    it('HOURLY の複数値の BYHOUR は、時間単位の移動なら各値を同じだけ回す', () => {
      const shifted = shiftRRule(
        'FREQ=HOURLY;INTERVAL=2;BYHOUR=8,10,12',
        wall('2026-07-01T08:00:00'),
        wall('2026-07-01T09:00:00'),
      );
      expect(shifted).toBe('FREQ=HOURLY;INTERVAL=2;BYHOUR=9,11,13');
      expect(expandInUtc(shifted, wall('2026-07-01T09:00:00'), 1)).toEqual([
        '2026-07-01T09:00:00.000Z',
        '2026-07-01T11:00:00.000Z',
        '2026-07-01T13:00:00.000Z',
      ]);
    });

    it('回した結果が 24 時を超える値は翌日の時刻（24 で割った余り）になる', () => {
      expect(
        shiftRRule(
          'FREQ=HOURLY;BYHOUR=20,22',
          wall('2026-07-01T20:00:00'),
          wall('2026-07-01T23:00:00'),
        ),
      ).toBe('FREQ=HOURLY;BYHOUR=23,1');
    });

    it('HOURLY の複数値の BYHOUR でも、時間単位でない移動で時が変わる場合は変更しない', () => {
      const rrule = 'FREQ=HOURLY;BYHOUR=8,10';
      expect(shiftRRule(rrule, wall('2026-07-01T08:00:00'), wall('2026-07-01T09:30:00'))).toBe(
        rrule,
      );
    });

    it('MINUTELY の BYHOUR は、時間単位の移動でだけ置き換える', () => {
      const rrule = 'FREQ=MINUTELY;INTERVAL=15;BYHOUR=9';
      expect(shiftRRule(rrule, wall('2026-07-01T09:00:00'), wall('2026-07-01T10:00:00'))).toBe(
        'FREQ=MINUTELY;INTERVAL=15;BYHOUR=10',
      );
      // 30 分の端数があると 9:45 のオカレンスだけが次の時へ繰り上がり、BYHOUR では表せない
      expect(shiftRRule(rrule, wall('2026-07-01T09:00:00'), wall('2026-07-01T10:30:00'))).toBe(
        rrule,
      );
    });

    it('日を固定する部分を持つルールで一部の時刻だけが日をまたぐ場合は変更しない', () => {
      const rrule = 'FREQ=HOURLY;BYHOUR=9,23;BYDAY=MO';
      expect(shiftRRule(rrule, wall('2026-07-13T09:00:00'), wall('2026-07-13T10:00:00'))).toBe(
        rrule,
      );
    });
  });

  describe('日と時刻の両方が変わる移動', () => {
    it('曜日と時刻をまとめて動かす', () => {
      expect(
        shiftRRule(
          'FREQ=WEEKLY;BYDAY=MO;BYHOUR=9',
          wall('2026-07-13T09:00:00'),
          wall('2026-07-14T14:00:00'),
        ),
      ).toBe('FREQ=WEEKLY;BYDAY=TU;BYHOUR=14');
    });

    it('深夜 0 時をまたぐ移動では、曜日も翌日へ回る', () => {
      expect(
        shiftRRule(
          'FREQ=WEEKLY;BYDAY=MO;BYHOUR=23',
          wall('2026-07-13T23:00:00'),
          wall('2026-07-14T00:00:00'),
        ),
      ).toBe('FREQ=WEEKLY;BYDAY=TU;BYHOUR=0');
    });

    it('一方でも動かせない部分があれば、どの部分も変更しない（UNTIL だけは動く）', () => {
      expect(
        shiftRRule(
          'FREQ=WEEKLY;BYDAY=MO;BYHOUR=9,15;UNTIL=20260727T150000Z',
          wall('2026-07-13T09:00:00'),
          wall('2026-07-14T10:00:00'),
        ),
      ).toBe('FREQ=WEEKLY;BYDAY=MO;BYHOUR=9,15;UNTIL=20260728T160000Z');
    });
  });

  describe('対象とルールのオカレンスで時刻が異なる場合', () => {
    it('ルールのオカレンスだけが日をまたぐ移動 → 対象が同じ日の中で動いても曜日を回す', () => {
      // ルールのオカレンスは 23:00（起点の時刻）。対象は 10:00 の臨時回で、2 時間後ろへ動かす
      expect(
        shiftRRule(
          'FREQ=WEEKLY;BYDAY=MO,WE',
          wall('2026-07-09T10:00:00'),
          wall('2026-07-09T12:00:00'),
          wall('2026-07-06T23:00:00'),
        ),
      ).toBe('FREQ=WEEKLY;BYDAY=TU,TH');
    });

    it('対象だけが日をまたぐ移動 → ルールのオカレンスが同じ日の中で動くなら曜日を回さない', () => {
      // ルールのオカレンスは 9:00。対象は 23:00 の臨時回で、翌日の 1:00 へ動かす
      const rrule = 'FREQ=WEEKLY;BYDAY=MO,WE';
      expect(
        shiftRRule(
          rrule,
          wall('2026-07-09T23:00:00'),
          wall('2026-07-10T01:00:00'),
          wall('2026-07-06T09:00:00'),
        ),
      ).toBe(rrule);
    });

    it('起点の時刻が BYHOUR と一致しない → BYHOUR の時刻から同じだけ動かす', () => {
      expect(
        shiftRRule(
          'FREQ=WEEKLY;BYHOUR=22;COUNT=3',
          wall('2026-07-13T22:00:00'),
          wall('2026-07-14T00:00:00'),
          wall('2026-07-06T21:00:00'),
        ),
      ).toBe('FREQ=WEEKLY;BYHOUR=0;COUNT=3');
    });

    it('MONTHLY の BYMONTHDAY で、ルールのオカレンスが同じ日の中で動く → 日は変えず UNTIL だけ動かす', () => {
      // ルールのオカレンスは毎月 3 日 9:00。対象は 7/9 23:00 の臨時回で、翌日の 1:00 へ動かす
      expect(
        shiftRRule(
          'FREQ=MONTHLY;BYMONTHDAY=3;UNTIL=20261003T090000Z',
          wall('2026-07-09T23:00:00'),
          wall('2026-07-10T01:00:00'),
          wall('2026-07-03T09:00:00'),
        ),
      ).toBe('FREQ=MONTHLY;BYMONTHDAY=3;UNTIL=20261003T110000Z');
    });
  });

  describe('解釈できない入力', () => {
    it.each(['BYDAY=MO', 'FREQ=FORTNIGHTLY;BYDAY=MO', 'FREQ=WEEKLY;BYDAY=XX'])(
      '%s は例外を投げず、そのまま返す',
      (rrule) => {
        expect(shiftRRule(rrule, wall('2026-07-13T09:00:00'), wall('2026-07-14T10:00:00'))).toBe(
          rrule,
        );
      },
    );
  });
});

describe('planSeriesMove', () => {
  /** `mapLocal` の結果を現地日時の ISO 文字列（秒まで）で返す。 */
  function mapped(move: SeriesMove, text: string): string {
    return move.mapLocal(wall(text)).toISOString().slice(0, 19);
  }

  /** `mapStart` の結果を現地日時の ISO 文字列（秒まで）で返す。 */
  function mappedStart(move: SeriesMove, text: string): string {
    return move.mapStart(wall(text)).toISOString().slice(0, 19);
  }

  describe('月・年単位の位置を持たないルール', () => {
    it('どの日時値も、対象オカレンスと同じ現地時刻差だけ動く', () => {
      const move = planSeriesMove({
        rrule: 'FREQ=WEEKLY;BYDAY=MO',
        from: wall('2026-07-13T09:00:00'),
        to: wall('2026-07-14T10:30:00'),
        seriesStart: wall('2026-07-06T09:00:00'),
      });
      expect(mapped(move, '2026-07-31T23:00:00')).toBe('2026-08-02T00:30:00');
      expect(mappedStart(move, '2026-07-06T09:00:00')).toBe('2026-07-07T10:30:00');
    });

    it('ルールのないシリーズ（rrule 省略）も同じ現地時刻差だけ動く', () => {
      const move = planSeriesMove({
        from: wall('2026-07-13T09:00:00'),
        to: wall('2026-07-12T08:00:00'),
      });
      expect(mapped(move, '2026-07-01T00:30:00')).toBe('2026-06-29T23:30:00');
    });

    it('時刻を落とす移動（dropTime） → 各値は「その値の日付 + 動かした日数」の 0:00 になる', () => {
      const move = planSeriesMove({
        rrule: 'FREQ=DAILY',
        from: wall('2026-07-03T09:00:00'),
        to: wall('2026-07-05T00:00:00'),
        seriesStart: wall('2026-07-01T09:00:00'),
        dropTime: true,
      });
      // 対象より早い時刻の値も、前日へずれずにその日の日付のまま動く
      expect(mapped(move, '2026-07-08T06:00:00')).toBe('2026-07-10T00:00:00');
      expect(mapped(move, '2026-07-08T23:00:00')).toBe('2026-07-10T00:00:00');
    });

    it('時刻を落とす移動の UNTIL → ルールのオカレンスの時刻を基準に動き、最後の日が残る', () => {
      // ルールのオカレンスは 9:00。対象は 15:00 の臨時回
      const move = planSeriesMove({
        rrule: 'FREQ=DAILY;UNTIL=20260705T090000Z',
        from: wall('2026-07-03T15:00:00'),
        to: wall('2026-07-03T00:00:00'),
        seriesStart: wall('2026-07-01T09:00:00'),
        dropTime: true,
      });
      expect(move.shiftRule('FREQ=DAILY;UNTIL=20260705T090000Z')).toBe(
        'FREQ=DAILY;UNTIL=20260705T000000Z',
      );
    });

    it('月・年単位でも対応しない形（BYSETPOS）は、同じ現地時刻差だけ動かす', () => {
      const move = planSeriesMove({
        rrule: 'FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1',
        from: wall('2026-07-31T09:00:00'),
        to: wall('2026-08-03T09:00:00'),
        seriesStart: wall('2026-06-30T09:00:00'),
      });
      expect(mapped(move, '2026-06-30T09:00:00')).toBe('2026-07-03T09:00:00');
    });

    it('対象が月内の位置に一致しない（ルール外の臨時回） → 同じ現地時刻差だけ動かす', () => {
      const move = planSeriesMove({
        rrule: 'FREQ=MONTHLY;BYMONTHDAY=3',
        from: wall('2026-07-09T09:00:00'),
        to: wall('2026-08-20T09:00:00'),
        seriesStart: wall('2026-02-03T09:00:00'),
      });
      expect(mapped(move, '2026-04-03T09:00:00')).toBe('2026-05-15T09:00:00');
    });
  });

  describe('MONTHLY の「毎月 n 日」', () => {
    // 3/3 のオカレンスを 2/25 へ動かす（1 か月前の 25 日）
    const rrule = 'FREQ=MONTHLY;BYMONTHDAY=3;COUNT=5';
    const move = planSeriesMove({
      rrule,
      from: wall('2026-03-03T10:00:00'),
      to: wall('2026-02-25T10:30:00'),
      seriesStart: wall('2026-02-03T10:00:00'),
    });

    it('位置に一致する日付 → 動かした月数だけ先（前）の月の、新しい日になる', () => {
      expect(mapped(move, '2026-04-03T10:00:00')).toBe('2026-03-25T10:30:00');
      expect(mappedStart(move, '2026-02-03T10:00:00')).toBe('2026-01-25T10:30:00');
    });

    it('位置に一致しない日付 → 動かした月数だけ先（前）の月の、日の差だけ動かした日になる', () => {
      expect(mapped(move, '2026-04-05T10:00:00')).toBe('2026-03-27T10:30:00');
    });

    it('日の差だけ動かした日がその月にない → 月の中へ収める', () => {
      // 3/20 → 2 月の「20 + 22 日」は存在しないので 2/28
      expect(mapped(move, '2026-03-20T10:00:00')).toBe('2026-02-28T10:30:00');
    });

    it('時刻の差は日付を写した後に足す（日をまたぐ繰り上がりを含む）', () => {
      expect(mapped(move, '2026-04-05T23:45:00')).toBe('2026-03-28T00:15:00');
    });

    it('BYMONTHDAY を新しい日に書き換える', () => {
      expect(move.shiftRule(rrule)).toBe('FREQ=MONTHLY;BYMONTHDAY=25;COUNT=5');
    });

    it('同じ月の中の移動で、どの月にも新しい日がある → 同じ現地時刻差だけ動かした結果と一致する', () => {
      const inMonth = planSeriesMove({
        rrule,
        from: wall('2026-03-03T10:00:00'),
        to: wall('2026-03-25T11:00:00'),
        seriesStart: wall('2026-02-03T10:00:00'),
      });
      const delta = wall('2026-03-25T11:00:00').getTime() - wall('2026-03-03T10:00:00').getTime();
      for (const text of ['2026-02-03T10:00:00', '2026-04-03T10:00:00', '2026-05-06T08:00:00']) {
        expect(inMonth.mapLocal(wall(text)).getTime()).toBe(wall(text).getTime() + delta);
      }
    });
  });

  describe('対象が月内の位置の日にあり、時刻だけがルールのオカレンスと異なる場合', () => {
    // ルールのオカレンスは毎月 3 日 10:00。対象は 3/3 15:00 の臨時回
    const rrule = 'FREQ=MONTHLY;BYMONTHDAY=3';
    const seriesStart = wall('2026-02-03T10:00:00');

    it('ルールのオカレンスが日をまたがずに動く → 月数と月内の位置で動かす', () => {
      // 1 か月後の 5 日へ、時刻は 1 時間後ろへ（ルールのオカレンスは 10:00 → 11:00）
      const move = planSeriesMove({
        rrule,
        from: wall('2026-03-03T15:00:00'),
        to: wall('2026-04-05T16:00:00'),
        seriesStart,
      });
      expect(mapped(move, '2026-04-03T10:00:00')).toBe('2026-05-05T11:00:00');
      expect(move.shiftRule(rrule)).toBe('FREQ=MONTHLY;BYMONTHDAY=5');
    });

    it('ルールのオカレンスが日をまたいで動く → 同じ現地時刻差だけ動かし、日は書き換えない', () => {
      // 対象を 14 時間前（同じ日の 1:00）へ動かすと、ルールのオカレンス（10:00）は前日の 20:00 になる
      const move = planSeriesMove({
        rrule,
        from: wall('2026-03-03T15:00:00'),
        to: wall('2026-03-03T01:00:00'),
        seriesStart,
      });
      expect(mapped(move, '2026-04-03T10:00:00')).toBe('2026-04-02T20:00:00');
      expect(move.shiftRule(rrule)).toBe(rrule);
    });
  });

  describe('BY* を持たない MONTHLY / YEARLY（位置は起点の日・月日）', () => {
    it('MONTHLY → 起点の日を位置として、月数と新しい日で動かす', () => {
      const move = planSeriesMove({
        rrule: 'FREQ=MONTHLY',
        from: wall('2026-03-03T10:00:00'),
        to: wall('2026-04-20T10:00:00'),
        seriesStart: wall('2026-02-03T10:00:00'),
      });
      expect(mappedStart(move, '2026-02-03T10:00:00')).toBe('2026-03-20T10:00:00');
      expect(mapped(move, '2026-05-03T10:00:00')).toBe('2026-06-20T10:00:00');
      expect(move.shiftRule('FREQ=MONTHLY')).toBe('FREQ=MONTHLY');
    });

    it('YEARLY → 起点の月日を位置として、年をまたぐ月数でも動かす', () => {
      const move = planSeriesMove({
        rrule: 'FREQ=YEARLY',
        from: wall('2027-12-20T10:00:00'),
        to: wall('2028-01-05T10:00:00'),
        seriesStart: wall('2026-12-20T10:00:00'),
      });
      expect(mappedStart(move, '2026-12-20T10:00:00')).toBe('2027-01-05T10:00:00');
      expect(mapped(move, '2029-12-20T10:00:00')).toBe('2030-01-05T10:00:00');
    });

    it('YEARLY の BYMONTH + BYMONTHDAY → 月日を書き換え、位置に一致する値を新しい月日へ動かす', () => {
      const rrule = 'FREQ=YEARLY;BYMONTH=7;BYMONTHDAY=15';
      const move = planSeriesMove({
        rrule,
        from: wall('2027-07-15T09:00:00'),
        to: wall('2027-08-02T09:00:00'),
        seriesStart: wall('2026-07-15T09:00:00'),
      });
      expect(move.shiftRule(rrule)).toBe('FREQ=YEARLY;BYMONTH=8;BYMONTHDAY=2');
      expect(mappedStart(move, '2026-07-15T09:00:00')).toBe('2026-08-02T09:00:00');
      expect(mapped(move, '2028-07-15T09:00:00')).toBe('2028-08-02T09:00:00');
    });
  });

  describe('MONTHLY の「毎月第 n ○曜日」', () => {
    // 第 2 火曜（7/14）を第 3 木曜（7/16）へ動かす
    const rrule = 'FREQ=MONTHLY;BYDAY=2TU;COUNT=4';
    const move = planSeriesMove({
      rrule,
      from: wall('2026-07-14T10:00:00'),
      to: wall('2026-07-16T10:00:00'),
      seriesStart: wall('2026-06-09T10:00:00'),
    });

    it('位置に一致する日付 → その月の新しい第 n ○曜日になる（日の差は月によって異なる）', () => {
      expect(mappedStart(move, '2026-06-09T10:00:00')).toBe('2026-06-18T10:00:00');
      expect(mapped(move, '2026-08-11T10:00:00')).toBe('2026-08-20T10:00:00');
      expect(mapped(move, '2026-09-08T10:00:00')).toBe('2026-09-17T10:00:00');
    });

    it('位置に一致しない日付 → 対象オカレンスの日の差だけ動かす', () => {
      expect(mapped(move, '2026-08-12T10:00:00')).toBe('2026-08-14T10:00:00');
    });

    it('UNTIL → 動かした後も同じオカレンスまでを含む', () => {
      // 8/11（第 2 火曜）の翌日までを含む UNTIL。8 月の新しいオカレンスは 8/20
      const until = 'FREQ=MONTHLY;BYDAY=2TU;UNTIL=20260812T100000Z';
      const shifted = move.shiftRule(until);
      expect(expandInUtc(shifted, wall('2026-06-18T10:00:00'), 200)).toEqual([
        '2026-06-18T10:00:00.000Z',
        '2026-07-16T10:00:00.000Z',
        '2026-08-20T10:00:00.000Z',
      ]);
    });

    it('次のオカレンスの前日を指す UNTIL → 動かした後も次のオカレンスを含まない', () => {
      // 9/8（第 2 火曜）の前日まで。動かした後の 9 月のオカレンス（9/17）は含まない
      const until = 'FREQ=MONTHLY;BYDAY=2TU;UNTIL=20260907T100000Z';
      const shifted = move.shiftRule(until);
      expect(expandInUtc(shifted, wall('2026-06-18T10:00:00'), 200)).toEqual([
        '2026-06-18T10:00:00.000Z',
        '2026-07-16T10:00:00.000Z',
        '2026-08-20T10:00:00.000Z',
      ]);
    });
  });

  describe('新しい位置の日がない月', () => {
    it('31 日のない月の値 → その月の末日になる', () => {
      const move = planSeriesMove({
        rrule: 'FREQ=MONTHLY;BYMONTHDAY=3',
        from: wall('2026-03-03T10:00:00'),
        to: wall('2026-03-31T10:00:00'),
        seriesStart: wall('2026-01-03T10:00:00'),
      });
      expect(mapped(move, '2026-04-03T10:00:00')).toBe('2026-04-30T10:00:00');
      expect(mapped(move, '2026-02-03T10:00:00')).toBe('2026-02-28T10:00:00');
    });

    it('起点の月に新しい日がない → INTERVAL か月ずつ先の、その日がある月へ進める', () => {
      const move = planSeriesMove({
        rrule: 'FREQ=MONTHLY',
        from: wall('2026-03-03T10:00:00'),
        to: wall('2026-03-31T10:00:00'),
        seriesStart: wall('2026-02-03T10:00:00'),
      });
      expect(mappedStart(move, '2026-02-03T10:00:00')).toBe('2026-03-31T10:00:00');

      const everyTwoMonths = planSeriesMove({
        rrule: 'FREQ=MONTHLY;INTERVAL=2',
        from: wall('2026-06-03T10:00:00'),
        to: wall('2026-06-30T10:00:00'),
        seriesStart: wall('2026-02-03T10:00:00'),
      });
      // 2 月には 30 日がないため、2 か月先の 4/30 へ進める
      expect(mappedStart(everyTwoMonths, '2026-02-03T10:00:00')).toBe('2026-04-30T10:00:00');
    });

    it('第 5 ○曜日のない月 → 値は末日になり、起点はその曜日がある月へ進める', () => {
      // 10/1（第 1 木曜）を 10/29（第 5 木曜）へ動かす。8 月・9 月には第 5 木曜がない
      const rrule = 'FREQ=MONTHLY;BYDAY=1TH;COUNT=4';
      const move = planSeriesMove({
        rrule,
        from: wall('2026-10-01T10:00:00'),
        to: wall('2026-10-29T10:00:00'),
        seriesStart: wall('2026-08-06T10:00:00'),
      });
      expect(move.shiftRule(rrule)).toBe('FREQ=MONTHLY;BYDAY=5TH;COUNT=4');
      expect(mapped(move, '2026-09-03T10:00:00')).toBe('2026-09-30T10:00:00');
      expect(mappedStart(move, '2026-08-06T10:00:00')).toBe('2026-10-29T10:00:00');
    });

    it('2 月 29 日への移動（YEARLY） → 起点は INTERVAL 年ずつ先の、うるう年へ進める', () => {
      const move = planSeriesMove({
        rrule: 'FREQ=YEARLY',
        from: wall('2028-03-01T10:00:00'),
        to: wall('2028-02-29T10:00:00'),
        seriesStart: wall('2025-03-01T10:00:00'),
      });
      expect(mappedStart(move, '2025-03-01T10:00:00')).toBe('2028-02-29T10:00:00');
      // 起点以外の値は、うるう年でなければ 2 月の末日になる
      expect(mapped(move, '2026-03-01T10:00:00')).toBe('2026-02-28T10:00:00');
    });
  });
});
