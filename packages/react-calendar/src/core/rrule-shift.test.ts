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
import { shiftRRule } from './rrule-shift';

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

    it('対象オカレンスの時刻と一致しない単一値は変更しない', () => {
      const rrule = 'FREQ=DAILY;BYHOUR=8';
      expect(shiftRRule(rrule, wall('2026-07-03T09:00:00'), wall('2026-07-03T10:00:00'))).toBe(
        rrule,
      );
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
