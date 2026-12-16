/**
 * mutations.ts のテスト。
 *
 * テストプロセスは vitest.config.ts により TZ=Asia/Tokyo で実行される。
 * マルチタイムゾーンの検証は 'America/New_York' を引数で明示して行う。
 *
 * 基本フィクスチャ（東京）:
 * - master-1: 毎朝 9:00〜10:00 JST（= 00:00〜01:00Z）、FREQ=DAILY;COUNT=10、7/1 起点。
 *   オカレンスは 7/1〜7/10 の各日 00:00Z。
 *
 * America/New_York の 2026 年の DST:
 * - 開始: 2026-03-08 02:00（EST(UTC-5) → EDT(UTC-4)、9:00 は 14:00Z → 13:00Z になる）
 * - 終了: 2026-11-01 02:00（EDT(UTC-4) → EST(UTC-5)、9:00 は 13:00Z → 14:00Z になる）
 *
 * Australia/Sydney の 2026 年 7 月は AEST（UTC+10。東京より 1 時間進んでいる）。
 */
import { describe, expect, it } from 'vitest';
import { expandEvents } from './expansion';
import {
  applyEventChangeEntries,
  applyEventChangeEntriesWithApplied,
  applyPatch,
  buildOccurrenceCopy,
  createEventIn,
  deleteEventIn,
  deleteEventInWithChanges,
  duplicateEventIn,
  duplicateEventInWithChanges,
  type EventChangeEntry,
  type MutationContext,
  moveOccurrenceIn,
  moveOccurrenceInWithChanges,
  pasteEventIn,
  pasteEventInWithChanges,
  placeEventInputAt,
  updateEventIn,
  updateEventInWithChanges,
} from './mutations';
import { expandRecurrence } from './recurrence';
import { getWallClock } from './timezone';
import type { CalendarEvent, CalendarEventInput, CalendarEventPatch } from './types';

const TOKYO = 'Asia/Tokyo';
const NY = 'America/New_York';
const SYDNEY = 'Australia/Sydney';

/** 決定的な ID 採番（gen-1, gen-2, …）を行うテスト用コンテキストを作る。 */
function makeContext(partial: Partial<MutationContext> = {}): MutationContext {
  let sequence = 0;
  return {
    displayTimeZone: TOKYO,
    defaultEventMinutes: 60,
    generateId: () => {
      sequence += 1;
      return `gen-${sequence}`;
    },
    ...partial,
  };
}

/**
 * exactOptionalPropertyTypes のもとではリテラルで undefined 値のキーを書けないため、
 * Object.assign で「キーが存在し、値が undefined」のパッチを合成する。
 */
function undefinedPatch(...keys: (keyof CalendarEventPatch)[]): CalendarEventPatch {
  const patch: CalendarEventPatch = {};
  for (const key of keys) {
    Object.assign(patch, { [key]: undefined });
  }
  return patch;
}

/** ID でイベントを探す（テスト用。見つからなければ失敗させる）。 */
function findById(events: readonly CalendarEvent[], id: string): CalendarEvent {
  const found = events.find((event) => event.id === id);
  if (found === undefined) {
    throw new Error(`テスト対象のイベントが見つかりません: ${id}`);
  }
  return found;
}

/** Date の配列を ISO 文字列の配列に変換する（アサーションの可読性のため）。 */
function toISO(dates: readonly Date[]): string[] {
  return dates.map((date) => date.toISOString());
}

/** 毎朝 9:00〜10:00 JST・FREQ=DAILY;COUNT=10 のマスターイベント。 */
function makeMaster(overrides: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    id: 'master-1',
    title: '朝会',
    start: new Date('2026-07-01T00:00:00Z'), // 東京 7/1 9:00
    end: new Date('2026-07-01T01:00:00Z'), // 東京 7/1 10:00
    timeZone: TOKYO,
    rrule: 'FREQ=DAILY;COUNT=10',
    color: '#3b82f6',
    location: '会議室A',
    description: '毎朝の定例',
    editable: true,
    extendedProps: { team: 'dev' },
    ...overrides,
  };
}

/** master-1 の 7/3 のオカレンスを 11:00〜12:00 JST に移動済みのオーバーライド。 */
function makeOverride(overrides: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    id: 'ov-3',
    title: '朝会（変更済み）',
    start: new Date('2026-07-03T02:00:00Z'), // 東京 7/3 11:00
    end: new Date('2026-07-03T03:00:00Z'),
    timeZone: TOKYO,
    recurringEventId: 'master-1',
    originalStart: new Date('2026-07-03T00:00:00Z'), // 本来は東京 7/3 9:00
    ...overrides,
  };
}

/** 7 月全体をカバーする展開範囲。 */
const JULY_RANGE = {
  start: new Date('2026-06-30T00:00:00Z'),
  end: new Date('2026-08-01T00:00:00Z'),
};

/** イベント集合を展開したオカレンス一覧を返す（既定は東京表示・7 月全体）。 */
function expandAll(
  events: readonly CalendarEvent[],
  displayTimeZone: string = TOKYO,
  range: { start: Date; end: Date } = JULY_RANGE,
) {
  return expandEvents({ events, range, displayTimeZone, defaultEventMinutes: 60 });
}

/** イベント集合を展開し、オカレンスの開始 ISO 文字列の一覧を返す。 */
function expandStarts(
  events: readonly CalendarEvent[],
  displayTimeZone: string = TOKYO,
  range: { start: Date; end: Date } = JULY_RANGE,
): string[] {
  return expandAll(events, displayTimeZone, range).map((occurrence) =>
    occurrence.start.toISOString(),
  );
}

/** イベント集合を展開し、`イベント ID@開始 ISO 文字列` の一覧を返す。 */
function expandKeys(
  events: readonly CalendarEvent[],
  displayTimeZone: string = TOKYO,
  range: { start: Date; end: Date } = JULY_RANGE,
): string[] {
  return expandAll(events, displayTimeZone, range).map((occurrence) => occurrence.key);
}

describe('applyPatch', () => {
  it('patch に存在するキーの値で上書きし、存在しないキーは変更しない', () => {
    const event = makeMaster();
    const result = applyPatch(event, { title: '新タイトル' });
    expect(result).toEqual(makeMaster({ title: '新タイトル' }));
  });

  it('キーが存在し値が undefined のフィールドは削除する（rrule 解除）', () => {
    const event = makeMaster();
    const result = applyPatch(event, undefinedPatch('rrule', 'location'));
    expect(Object.hasOwn(result, 'rrule')).toBe(false);
    expect(Object.hasOwn(result, 'location')).toBe(false);
    // 他のフィールドは維持される
    expect(result.title).toBe('朝会');
    expect(result.color).toBe('#3b82f6');
  });

  it('exactOptionalPropertyTypes 下でも undefined 値のリテラルを直接書ける（型の保証）', () => {
    // CalendarEventPatch は各フィールドに明示的な `| undefined` を許容するため、
    // Object.assign を経由せずリテラルで削除パッチを書ける
    const event = makeMaster();
    const result = applyPatch(event, { rrule: undefined, location: undefined });
    expect(Object.hasOwn(result, 'rrule')).toBe(false);
    expect(Object.hasOwn(result, 'location')).toBe(false);
  });

  it('必須フィールド（title / start）は undefined を渡しても元の値を維持する', () => {
    const event = makeMaster();
    const result = applyPatch(event, undefinedPatch('title', 'start'));
    expect(result.title).toBe('朝会');
    expect(result.start).toEqual(new Date('2026-07-01T00:00:00Z'));
  });

  it('入力の event と patch を変更しない', () => {
    const event = makeMaster();
    const patch: CalendarEventPatch = { title: '別名' };
    const eventBefore = structuredClone(event);
    const patchBefore = structuredClone(patch);
    applyPatch(event, patch);
    expect(event).toEqual(eventBefore);
    expect(patch).toEqual(patchBefore);
  });

  it('resourceId は他のフィールドと同様にキーが存在し値が undefined なら削除される', () => {
    const event = makeMaster({ resourceId: 'room-1' });
    const result = applyPatch(event, undefinedPatch('resourceId'));
    expect(Object.hasOwn(result, 'resourceId')).toBe(false);
  });

  it('resourceId は patch の値で変更される', () => {
    const event = makeMaster({ resourceId: 'room-1' });
    const result = applyPatch(event, { resourceId: 'room-2' });
    expect(result.resourceId).toBe('room-2');
  });

  it('extendedProps に undefined を指定するパッチは extendedProps フィールドごと削除する', () => {
    const event = makeMaster({ extendedProps: { team: 'dev', ownerId: 'u1' } });
    const result = applyPatch(event, undefinedPatch('extendedProps'));
    expect('extendedProps' in result).toBe(false);
  });

  it('extendedProps を新しいオブジェクトで置き換えるパッチは、既存のキーをマージせず丸ごと置き換える', () => {
    const event = makeMaster({ extendedProps: { team: 'dev', ownerId: 'u1' } });
    const result = applyPatch(event, { extendedProps: { ownerId: 'u2' } });
    expect(result.extendedProps).toEqual({ ownerId: 'u2' });
    // 置き換え前の 'team' キーは残らない（マージではなく置換）
    expect(result.extendedProps).not.toHaveProperty('team');
  });
});

describe('createEventIn', () => {
  it('id 省略時は generateId で採番し、末尾に追加した新しい配列を返す', () => {
    const existing = makeMaster();
    const result = createEventIn(
      [existing],
      { title: '打ち合わせ', start: new Date('2026-07-02T05:00:00Z') },
      makeContext(),
    );
    expect(result.created).toEqual({
      id: 'gen-1',
      title: '打ち合わせ',
      start: new Date('2026-07-02T05:00:00Z'),
    });
    expect(result.events).toEqual([existing, result.created]);
  });

  it('id 指定時はその id をそのまま使う', () => {
    const result = createEventIn(
      [],
      { id: 'my-id', title: '単発', start: new Date('2026-07-01T10:00:00Z') },
      makeContext(),
    );
    expect(result.created.id).toBe('my-id');
    expect(result.events).toHaveLength(1);
  });

  it('既存イベントと重複する id が指定された場合は Error を投げる', () => {
    expect(() =>
      createEventIn(
        [makeMaster()],
        { id: 'master-1', title: '重複', start: new Date('2026-07-01T10:00:00Z') },
        makeContext(),
      ),
    ).toThrow(/重複/);
  });

  it('不正な rrule が指定された場合は Error を投げる', () => {
    expect(() =>
      createEventIn(
        [],
        { title: '不正', start: new Date('2026-07-01T10:00:00Z'), rrule: 'FOO=BAR' },
        makeContext(),
      ),
    ).toThrow(Error);
    expect(() =>
      createEventIn(
        [],
        { title: '不正', start: new Date('2026-07-01T10:00:00Z'), rrule: 'FREQ=BOGUS' },
        makeContext(),
      ),
    ).toThrow(Error);
  });

  it('不正な timeZone が指定された場合は Error を投げる（メッセージに id と不正値を含む）', () => {
    expect(() =>
      createEventIn(
        [],
        {
          id: 'bad-tz',
          title: '不正',
          start: new Date('2026-07-01T10:00:00Z'),
          timeZone: 'Invalid/Zone',
        },
        makeContext(),
      ),
    ).toThrow(/bad-tz.*Invalid\/Zone/);
  });

  it('有効な timeZone・timeZone 省略はそのまま受理される', () => {
    const withZone = createEventIn(
      [],
      { title: '有効', start: new Date('2026-07-01T10:00:00Z'), timeZone: 'America/New_York' },
      makeContext(),
    );
    expect(withZone.created.timeZone).toBe('America/New_York');

    const withoutZone = createEventIn(
      [],
      { title: '省略', start: new Date('2026-07-01T10:00:00Z') },
      makeContext(),
    );
    expect(withoutZone.created.timeZone).toBeUndefined();
  });

  it("'RRULE:' プレフィックス付きの正しい rrule は受理される", () => {
    const result = createEventIn(
      [],
      { title: '繰り返し', start: new Date('2026-07-01T10:00:00Z'), rrule: 'RRULE:FREQ=DAILY' },
      makeContext(),
    );
    expect(result.created.rrule).toBe('RRULE:FREQ=DAILY');
  });

  it('入力配列を変更しない', () => {
    const events = [makeMaster()];
    const before = structuredClone(events);
    createEventIn(
      events,
      { title: '追加', start: new Date('2026-07-01T10:00:00Z') },
      makeContext(),
    );
    expect(events).toEqual(before);
  });
});

describe('updateEventIn: 単発イベント', () => {
  const single: CalendarEvent = {
    id: 'single-1',
    title: '歯医者',
    start: new Date('2026-07-01T05:00:00Z'),
    end: new Date('2026-07-01T06:00:00Z'),
  };

  it('patch を適用した新しい配列を返す', () => {
    const result = updateEventIn(
      [single],
      'single-1',
      { title: '皮膚科' },
      undefined,
      makeContext(),
    );
    expect(result).toEqual([{ ...single, title: '皮膚科' }]);
  });

  it('target が指定されても単発イベントには patch を直接適用する', () => {
    const result = updateEventIn(
      [single],
      'single-1',
      { title: '皮膚科' },
      { occurrenceStart: new Date('2026-07-01T05:00:00Z'), scope: 'this' },
      makeContext(),
    );
    expect(result).toEqual([{ ...single, title: '皮膚科' }]);
    expect(result).toHaveLength(1);
  });

  it('patch の不正な rrule は Error を投げ、state に混入しない（createEventIn と同じ検証）', () => {
    expect(() =>
      updateEventIn([single], 'single-1', { rrule: 'FOO=BAR' }, undefined, makeContext()),
    ).toThrow(Error);
    expect(() =>
      updateEventIn([single], 'single-1', { rrule: 'FREQ=BOGUS' }, undefined, makeContext()),
    ).toThrow(Error);
    // 正しい rrule は受理される
    const ok = updateEventIn(
      [single],
      'single-1',
      { rrule: 'FREQ=DAILY' },
      undefined,
      makeContext(),
    );
    expect(ok[0]?.rrule).toBe('FREQ=DAILY');
    // rrule: undefined（繰り返し解除）は検証をすり抜けず正常に削除される
    const cleared = updateEventIn(
      [{ ...single, rrule: 'FREQ=DAILY' }],
      'single-1',
      { rrule: undefined },
      undefined,
      makeContext(),
    );
    expect(cleared[0]?.rrule).toBeUndefined();
  });

  it('patch の不正な timeZone は Error を投げ、state に混入しない（メッセージに id と不正値を含む）', () => {
    expect(() =>
      updateEventIn([single], 'single-1', { timeZone: 'Invalid/Zone' }, undefined, makeContext()),
    ).toThrow(/single-1.*Invalid\/Zone/);
    // 正しい timeZone は受理される
    const ok = updateEventIn(
      [single],
      'single-1',
      { timeZone: 'America/New_York' },
      undefined,
      makeContext(),
    );
    expect(ok[0]?.timeZone).toBe('America/New_York');
    // timeZone: undefined（カレンダーの表示タイムゾーンへのフォールバック）は検証をすり抜けず正常に削除される
    const cleared = updateEventIn(
      [{ ...single, timeZone: 'America/New_York' }],
      'single-1',
      { timeZone: undefined },
      undefined,
      makeContext(),
    );
    expect(cleared[0]?.timeZone).toBeUndefined();
  });

  it('存在しない id には Error を投げる（空配列を含む）', () => {
    expect(() => updateEventIn([], 'nothing', {}, undefined, makeContext())).toThrow(
      /イベントが見つかりません/,
    );
    expect(() => updateEventIn([single], 'nothing', {}, undefined, makeContext())).toThrow(
      /イベントが見つかりません/,
    );
  });

  it('{ rrule: undefined } のパッチで繰り返しを解除できる（undefined キー削除規則）', () => {
    const result = updateEventIn(
      [makeMaster()],
      'master-1',
      undefinedPatch('rrule'),
      undefined,
      makeContext(),
    );
    const updated = findById(result, 'master-1');
    expect(Object.hasOwn(updated, 'rrule')).toBe(false);
    expect(updated.title).toBe('朝会');
  });

  it('patch にキーが存在しないフィールドは変更されない（空パッチで同値）', () => {
    const result = updateEventIn([makeMaster()], 'master-1', {}, undefined, makeContext());
    expect(result).toEqual([makeMaster()]);
  });
});

describe("updateEventIn: scope 'this'（オーバーライド作成）", () => {
  const occurrenceStart = new Date('2026-07-03T00:00:00Z'); // 3 回目のオカレンス（東京 7/3 9:00）

  it('マスターの表示系フィールドを継承したオーバーライドを作成する', () => {
    const result = updateEventIn(
      [makeMaster()],
      'master-1',
      { title: '臨時' },
      { occurrenceStart, scope: 'this' },
      makeContext(),
    );
    expect(result).toHaveLength(2);
    // マスターは変更されない（EXDATE も付かない。展開時に originalStart で置き換えられる）
    expect(findById(result, 'master-1')).toEqual(makeMaster());
    const override = findById(result, 'gen-1');
    expect(override).toEqual({
      id: 'gen-1',
      title: '臨時',
      start: new Date('2026-07-03T00:00:00Z'),
      end: new Date('2026-07-03T01:00:00Z'), // マスターの長さ（1 時間）を維持
      timeZone: TOKYO,
      color: '#3b82f6',
      location: '会議室A',
      description: '毎朝の定例',
      editable: true,
      extendedProps: { team: 'dev' },
      recurringEventId: 'master-1',
      originalStart: new Date('2026-07-03T00:00:00Z'),
    });
    // オーバーライドは rrule / exdates を持たない
    expect(Object.hasOwn(override, 'rrule')).toBe(false);
    expect(Object.hasOwn(override, 'exdates')).toBe(false);
  });

  it('マスターに resourceId があればオーバーライドに継承する', () => {
    const result = updateEventIn(
      [makeMaster({ resourceId: 'room-1' })],
      'master-1',
      { title: '臨時' },
      { occurrenceStart, scope: 'this' },
      makeContext(),
    );
    const override = findById(result, 'gen-1');
    expect(override.resourceId).toBe('room-1');
  });

  it('マスターに resourceId が無ければオーバーライドにも resourceId を持たせない', () => {
    const result = updateEventIn(
      [makeMaster()],
      'master-1',
      { title: '臨時' },
      { occurrenceStart, scope: 'this' },
      makeContext(),
    );
    const override = findById(result, 'gen-1');
    expect(Object.hasOwn(override, 'resourceId')).toBe(false);
  });

  it('マスターに resourceIds（複数リソース割当）があればオーバーライドに継承する', () => {
    const result = updateEventIn(
      [makeMaster({ resourceIds: ['room-1', 'room-2'] })],
      'master-1',
      { title: '臨時' },
      { occurrenceStart, scope: 'this' },
      makeContext(),
    );
    const override = findById(result, 'gen-1');
    expect(override.resourceIds).toEqual(['room-1', 'room-2']);
  });

  it('patch.resourceId 指定時はマスターの resourceId より優先される', () => {
    const result = updateEventIn(
      [makeMaster({ resourceId: 'room-1' })],
      'master-1',
      { resourceId: 'room-2' },
      { occurrenceStart, scope: 'this' },
      makeContext(),
    );
    const override = findById(result, 'gen-1');
    expect(override.resourceId).toBe('room-2');
  });

  it('patch.start / patch.end 指定時はそちらが優先される', () => {
    const result = updateEventIn(
      [makeMaster()],
      'master-1',
      { start: new Date('2026-07-03T02:00:00Z'), end: new Date('2026-07-03T04:00:00Z') },
      { occurrenceStart, scope: 'this' },
      makeContext(),
    );
    const override = findById(result, 'gen-1');
    expect(override.start).toEqual(new Date('2026-07-03T02:00:00Z'));
    expect(override.end).toEqual(new Date('2026-07-03T04:00:00Z'));
    expect(override.originalStart).toEqual(occurrenceStart);
  });

  it('patch.start のみ指定時、end はオカレンスの開始＋マスターの長さに固定される', () => {
    // 仕様: end = patch.end ?? オカレンスの開始＋マスターの長さ（patch.start には追従しない）
    const result = updateEventIn(
      [makeMaster()],
      'master-1',
      { start: new Date('2026-07-03T00:30:00Z') },
      { occurrenceStart, scope: 'this' },
      makeContext(),
    );
    const override = findById(result, 'gen-1');
    expect(override.start).toEqual(new Date('2026-07-03T00:30:00Z'));
    expect(override.end).toEqual(new Date('2026-07-03T01:00:00Z')); // オカレンスの開始 + 1 時間
  });

  it('end 省略マスターの長さは defaultEventMinutes で計算する', () => {
    const master: CalendarEvent = {
      id: 'master-noend',
      title: 'リマインダー',
      start: new Date('2026-07-01T00:00:00Z'),
      timeZone: TOKYO,
      rrule: 'FREQ=DAILY;COUNT=5',
    };
    const result = updateEventIn(
      [master],
      'master-noend',
      { title: '変更' },
      { occurrenceStart: new Date('2026-07-02T00:00:00Z'), scope: 'this' },
      makeContext({ defaultEventMinutes: 90 }),
    );
    const override = findById(result, 'gen-1');
    expect(override.start).toEqual(new Date('2026-07-02T00:00:00Z'));
    expect(override.end).toEqual(new Date('2026-07-02T01:30:00Z'));
  });

  it('終日マスターは 1 日の長さと allDay フラグを引き継ぐ', () => {
    const master: CalendarEvent = {
      id: 'master-allday',
      title: '終日タスク',
      start: '2026-07-01', // 東京 7/1 0:00 = 2026-06-30T15:00:00Z
      allDay: true,
      timeZone: TOKYO,
      rrule: 'FREQ=WEEKLY;COUNT=4',
    };
    // 2 回目のオカレンス（東京 7/8 0:00）
    const result = updateEventIn(
      [master],
      'master-allday',
      { title: '変更' },
      { occurrenceStart: new Date('2026-07-07T15:00:00Z'), scope: 'this' },
      makeContext(),
    );
    const override = findById(result, 'gen-1');
    expect(override.allDay).toBe(true);
    expect(override.start).toBe('2026-07-08');
    expect(override.end).toBe('2026-07-09'); // 1 暦日分
  });

  it('既にオーバーライドされたオカレンス（originalStart 一致）への再編集はオーバーライドに直接適用する', () => {
    const events = [makeMaster(), makeOverride()];
    const result = updateEventIn(
      events,
      'master-1',
      { title: '再変更' },
      { occurrenceStart, scope: 'this' },
      makeContext(),
    );
    expect(result).toHaveLength(2); // 新しいオーバーライドは作られない
    expect(findById(result, 'ov-3')).toEqual(makeOverride({ title: '再変更' }));
    expect(findById(result, 'master-1')).toEqual(makeMaster());
  });

  it("オーバーライドの ID + scope 'this' はオーバーライド自体を変更する", () => {
    const events = [makeMaster(), makeOverride()];
    const result = updateEventIn(
      events,
      'ov-3',
      { title: '直接変更' },
      { occurrenceStart: new Date('2026-07-03T02:00:00Z'), scope: 'this' },
      makeContext(),
    );
    expect(result).toHaveLength(2);
    expect(findById(result, 'ov-3').title).toBe('直接変更');
  });

  it('オーバーライドの ID + target 省略もオーバーライド自体を変更する', () => {
    const events = [makeMaster(), makeOverride()];
    const result = updateEventIn(events, 'ov-3', { title: '直接変更' }, undefined, makeContext());
    expect(result).toHaveLength(2);
    expect(findById(result, 'ov-3').title).toBe('直接変更');
  });

  it("オーバーライド生成 → 再編集 → 'this' 削除で exdate 化＋オーバーライド除去、の一連の流れが動く", () => {
    const context = makeContext();
    const occ = new Date('2026-07-03T00:00:00Z');
    let events: readonly CalendarEvent[] = [makeMaster()];

    // 1. 'this' 編集でオーバーライドが生まれる
    events = updateEventIn(
      events,
      'master-1',
      { start: new Date('2026-07-03T02:00:00Z'), end: new Date('2026-07-03T03:00:00Z') },
      { occurrenceStart: occ, scope: 'this' },
      context,
    );
    expect(events).toHaveLength(2);
    expect(findById(events, 'gen-1').originalStart).toEqual(occ);

    // 2. そのオーバーライドを再編集（直接適用）
    events = updateEventIn(events, 'gen-1', { title: '臨時MTG' }, undefined, context);
    expect(events).toHaveLength(2);
    expect(findById(events, 'gen-1').title).toBe('臨時MTG');

    // 3. 'this' 削除でオーバーライドが除去され、元のオカレンスが exdates に追加される
    events = deleteEventIn(
      events,
      'gen-1',
      { occurrenceStart: new Date('2026-07-03T02:00:00Z'), scope: 'this' },
      context,
    );
    expect(events).toHaveLength(1);
    expect(findById(events, 'master-1').exdates).toEqual([occ]);
  });
});

describe('findOverrideFor: originalStart を持つオーバーライドは originalStart のみで判定する', () => {
  // 再現ケース: override-a は 7/1 のオカレンス（originalStart=7/1）を未変更のまま残し、
  // override-b は本来 7/3 のオカレンス（originalStart=7/3）だったものを 7/1 へ移動済み。
  // 現在の start が override-b（7/1）と偶然一致しても、originalStart が不一致な override-b は
  // 対象外とし、originalStart が一致する override-a のみが「7/1 のオカレンスのオーバーライド」
  // として扱われるべき。配列順は override-b が先（Array.find が先に検査する）。
  function makeOverrideA(): CalendarEvent {
    return {
      id: 'override-a',
      title: '7/1 のオーバーライド（未変更）',
      start: new Date('2026-07-01T00:00:00Z'),
      end: new Date('2026-07-01T01:00:00Z'),
      recurringEventId: 'master-1',
      originalStart: new Date('2026-07-01T00:00:00Z'),
    };
  }
  function makeOverrideB(): CalendarEvent {
    return {
      id: 'override-b',
      title: '7/3 のオーバーライド（7/1 へ移動済み）',
      start: new Date('2026-07-01T00:00:00Z'), // 現在位置が override-a と偶然一致
      end: new Date('2026-07-01T01:00:00Z'),
      recurringEventId: 'master-1',
      originalStart: new Date('2026-07-03T00:00:00Z'),
    };
  }

  it('updateEventIn: 7/1 の originalStart に一致する override-a のみが更新され、override-b は変更されない', () => {
    const events = [makeMaster(), makeOverrideB(), makeOverrideA()]; // override-b が先
    const result = updateEventIn(
      events,
      'master-1',
      { title: '再変更' },
      { occurrenceStart: new Date('2026-07-01T00:00:00Z'), scope: 'this' },
      makeContext(),
    );
    expect(result).toHaveLength(3); // 新しいオーバーライドは作られない
    expect(findById(result, 'override-a').title).toBe('再変更');
    expect(findById(result, 'override-b')).toEqual(makeOverrideB());
  });

  it('deleteEventIn: 7/1 の originalStart に一致する override-a のみが除去され、override-b は変更されない', () => {
    const events = [makeMaster(), makeOverrideB(), makeOverrideA()]; // override-b が先
    const result = deleteEventIn(
      events,
      'master-1',
      { occurrenceStart: new Date('2026-07-01T00:00:00Z'), scope: 'this' },
      makeContext(),
    );
    expect(result).toHaveLength(2); // override-a のみ除去される
    expect(result.some((event) => event.id === 'override-a')).toBe(false);
    expect(findById(result, 'override-b')).toEqual(makeOverrideB());
    expect(findById(result, 'master-1').exdates).toEqual([new Date('2026-07-01T00:00:00Z')]);
  });
});

describe("updateEventIn: scope 'thisAndFollowing'（シリーズ分割）", () => {
  // COUNT=10 の 4 回目（東京 7/4 9:00）で分割する
  const splitPoint = new Date('2026-07-04T00:00:00Z');

  it('COUNT=10 の 4 回目で分割すると旧シリーズは UNTIL 打ち切り・新シリーズは COUNT=7 になる', () => {
    const result = updateEventIn(
      [makeMaster()],
      'master-1',
      { title: '新シリーズ' },
      { occurrenceStart: splitPoint, scope: 'thisAndFollowing' },
      makeContext(),
    );
    expect(result).toHaveLength(2);
    // 旧シリーズ: COUNT は削除され、分割点の直前で UNTIL 打ち切り。patch は適用されない
    expect(findById(result, 'master-1')).toEqual(
      makeMaster({ rrule: 'FREQ=DAILY;UNTIL=20260703T090000Z' }),
    );
    // 新シリーズ: 末尾に追加され、patch が適用される
    const created = result[result.length - 1];
    expect(created).toEqual(
      makeMaster({
        id: 'gen-1',
        title: '新シリーズ',
        start: new Date('2026-07-04T00:00:00Z'),
        end: new Date('2026-07-04T01:00:00Z'),
        rrule: 'FREQ=DAILY;COUNT=7',
      }),
    );
  });

  it('新シリーズはマスターの resourceId を継承する（{ ...master } スプレッドによる自動継承）', () => {
    const result = updateEventIn(
      [makeMaster({ resourceId: 'room-1' })],
      'master-1',
      {},
      { occurrenceStart: splitPoint, scope: 'thisAndFollowing' },
      makeContext(),
    );
    expect(findById(result, 'master-1').resourceId).toBe('room-1');
    expect(findById(result, 'gen-1').resourceId).toBe('room-1');
  });

  it('分割後のオカレンス集合は旧 3 回・新 7 回で、元のオカレンスの日時を保つ', () => {
    const result = updateEventIn(
      [makeMaster()],
      'master-1',
      {},
      { occurrenceStart: splitPoint, scope: 'thisAndFollowing' },
      makeContext(),
    );
    const oldMaster = findById(result, 'master-1');
    const created = findById(result, 'gen-1');
    if (oldMaster.rrule === undefined || created.rrule === undefined) {
      throw new Error('分割後の rrule がありません');
    }
    const oldOccurrences = expandRecurrence({
      rrule: oldMaster.rrule,
      dtstart: new Date('2026-07-01T00:00:00Z'),
      timeZone: TOKYO,
      range: JULY_RANGE,
    });
    expect(toISO(oldOccurrences)).toEqual([
      '2026-07-01T00:00:00.000Z',
      '2026-07-02T00:00:00.000Z',
      '2026-07-03T00:00:00.000Z',
    ]);
    const newOccurrences = expandRecurrence({
      rrule: created.rrule,
      dtstart: new Date('2026-07-04T00:00:00Z'),
      timeZone: TOKYO,
      range: JULY_RANGE,
    });
    expect(newOccurrences).toHaveLength(7);
    expect(toISO(newOccurrences)[0]).toBe('2026-07-04T00:00:00.000Z');
    expect(toISO(newOccurrences)[6]).toBe('2026-07-10T00:00:00.000Z');
  });

  it('分割点以降のオーバーライドは新シリーズに付け替わり、それより前は旧シリーズに残る', () => {
    const before = makeOverride({
      id: 'ov-2',
      start: new Date('2026-07-02T02:00:00Z'),
      end: new Date('2026-07-02T03:00:00Z'),
      originalStart: new Date('2026-07-02T00:00:00Z'),
    });
    const atBoundary = makeOverride({
      id: 'ov-4',
      start: new Date('2026-07-04T02:00:00Z'),
      end: new Date('2026-07-04T03:00:00Z'),
      originalStart: new Date('2026-07-04T00:00:00Z'), // ちょうど分割点（>= なので新シリーズへ）
    });
    const after = makeOverride({
      id: 'ov-5',
      start: new Date('2026-07-05T02:00:00Z'),
      end: new Date('2026-07-05T03:00:00Z'),
      originalStart: new Date('2026-07-05T00:00:00Z'),
    });
    const result = updateEventIn(
      [makeMaster(), before, atBoundary, after],
      'master-1',
      {},
      { occurrenceStart: splitPoint, scope: 'thisAndFollowing' },
      makeContext(),
    );
    expect(result).toHaveLength(5);
    expect(findById(result, 'ov-2').recurringEventId).toBe('master-1');
    expect(findById(result, 'ov-4').recurringEventId).toBe('gen-1');
    expect(findById(result, 'ov-5').recurringEventId).toBe('gen-1');
    // 付け替え以外のフィールドは変更されない
    expect(findById(result, 'ov-5')).toEqual({ ...after, recurringEventId: 'gen-1' });
  });

  it('分割点ちょうどのオーバーライドは新シリーズへ付け替わるが、patch はそのオーバーライドには適用されない', () => {
    const atBoundary = makeOverride({
      id: 'ov-4',
      start: new Date('2026-07-04T02:00:00Z'),
      end: new Date('2026-07-04T03:00:00Z'),
      originalStart: new Date('2026-07-04T00:00:00Z'), // ちょうど分割点（>= なので新シリーズへ）
    });
    const result = updateEventIn(
      [makeMaster(), atBoundary],
      'master-1',
      { title: '新シリーズ' },
      { occurrenceStart: splitPoint, scope: 'thisAndFollowing' },
      makeContext(),
    );
    // オーバーライドは recurringEventId の付け替えのみ行われ、patch（title）は適用されない
    expect(findById(result, 'ov-4')).toEqual({ ...atBoundary, recurringEventId: 'gen-1' });
    // patch は新シリーズの初回オカレンス（マスター相当のイベント）にのみ適用される
    expect(findById(result, 'gen-1').title).toBe('新シリーズ');
  });

  it('EXDATE は分割点を境（>= は新シリーズ）に振り分けられる', () => {
    const master = makeMaster({
      exdates: [new Date('2026-07-03T00:00:00Z'), new Date('2026-07-04T00:00:00Z')],
    });
    const result = updateEventIn(
      [master],
      'master-1',
      {},
      { occurrenceStart: splitPoint, scope: 'thisAndFollowing' },
      makeContext(),
    );
    expect(findById(result, 'master-1').exdates).toEqual([new Date('2026-07-03T00:00:00Z')]);
    expect(findById(result, 'gen-1').exdates).toEqual([new Date('2026-07-04T00:00:00Z')]);
  });

  describe('開始時刻を変えるパッチでの分割', () => {
    /** 展開したオカレンスの開始 ISO 文字列一覧を返す。 */
    function occurrenceStarts(events: readonly CalendarEvent[]): string[] {
      return expandEvents({
        events,
        range: { start: new Date('2026-06-25T00:00:00Z'), end: new Date('2026-07-31T00:00:00Z') },
        displayTimeZone: TOKYO,
        defaultEventMinutes: 60,
      }).map((o) => o.start.toISOString());
    }

    it('分割点より後の EXDATE は新シリーズの時刻へ移り、除外が保たれる', () => {
      // 7/4 9:00 を EXDATE 済みの毎日 9:00（COUNT 5）を、7/3 以降 10:00 へ変更する。
      // EXDATE も 10:00 へ平行移動し、7/4 は引き続き除外される
      const master = makeMaster({
        rrule: 'FREQ=DAILY;COUNT=5',
        exdates: [new Date('2026-07-04T00:00:00Z')], // 東京 7/4 9:00
      });
      const result = updateEventIn(
        [master],
        'master-1',
        { start: new Date('2026-07-03T01:00:00Z'), end: new Date('2026-07-03T02:00:00Z') },
        { occurrenceStart: new Date('2026-07-03T00:00:00Z'), scope: 'thisAndFollowing' },
        makeContext(),
      );
      expect(findById(result, 'gen-1').exdates).toEqual([new Date('2026-07-04T01:00:00Z')]);
      expect(occurrenceStarts(result)).toEqual([
        '2026-07-01T00:00:00.000Z', // 7/1 9:00（旧シリーズ）
        '2026-07-02T00:00:00.000Z', // 7/2 9:00（旧シリーズ）
        '2026-07-03T01:00:00.000Z', // 7/3 10:00（新シリーズ。7/4 は除外のまま）
        '2026-07-05T01:00:00.000Z', // 7/5 10:00
      ]);
    });

    it('分割点より後のオーバーライドは originalStart が新シリーズの時刻へ移り、置換が保たれる', () => {
      // 7/4 のオカレンスを 11:00 へ移動済みの状態で 7/3 以降を 10:00 へ変更する。
      // 7/4 は移動済みの 11:00 の 1 件だけになる（新シリーズの 10:00 と二重にならない）
      const master = makeMaster({ rrule: 'FREQ=DAILY;COUNT=5' });
      // 7/4 9:00 のオカレンスを 7/4 11:00 へ移動済み（originalStart = 7/4 9:00）
      const override = makeOverride({
        start: new Date('2026-07-04T02:00:00Z'),
        end: new Date('2026-07-04T03:00:00Z'),
        originalStart: new Date('2026-07-04T00:00:00Z'),
      });
      const result = updateEventIn(
        [master, override],
        'master-1',
        { start: new Date('2026-07-03T01:00:00Z'), end: new Date('2026-07-03T02:00:00Z') },
        { occurrenceStart: new Date('2026-07-03T00:00:00Z'), scope: 'thisAndFollowing' },
        makeContext(),
      );
      expect(findById(result, 'ov-3').originalStart).toEqual(new Date('2026-07-04T01:00:00Z'));
      expect(occurrenceStarts(result)).toEqual([
        '2026-07-01T00:00:00.000Z', // 7/1 9:00（旧シリーズ）
        '2026-07-02T00:00:00.000Z', // 7/2 9:00（旧シリーズ）
        '2026-07-03T01:00:00.000Z', // 7/3 10:00（新シリーズ）
        '2026-07-04T02:00:00.000Z', // 7/4 11:00（オーバーライド。10:00 は現れない）
        '2026-07-05T01:00:00.000Z', // 7/5 10:00
      ]);
    });

    it('分割点が RDATE 由来のとき、時刻を変えても元の時刻のオカレンスが残らない', () => {
      // 隔週月曜 9:00（7/6 起点）＋臨時回 rdates 7/13 9:00。7/13 を「これ以降」で
      // 10:00 へ変更すると、7/13 は 10:00 の 1 件だけになる。
      // 新シリーズは臨時回（7/13）と、それより後のルールのオカレンス（7/20・8/3）を 10:00 で持つ
      const master = makeMaster({
        start: new Date('2026-07-06T00:00:00Z'), // 東京 7/6(月) 9:00
        end: new Date('2026-07-06T01:00:00Z'),
        rrule: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO;COUNT=3',
        rdates: [new Date('2026-07-13T00:00:00Z')], // 東京 7/13(月) 9:00
      });
      const result = updateEventIn(
        [master],
        'master-1',
        { start: new Date('2026-07-13T01:00:00Z'), end: new Date('2026-07-13T02:00:00Z') },
        { occurrenceStart: new Date('2026-07-13T00:00:00Z'), scope: 'thisAndFollowing' },
        makeContext(),
      );
      const starts = occurrenceStarts(result);
      expect(starts).not.toContain('2026-07-13T00:00:00.000Z');
      expect(starts).toContain('2026-07-13T01:00:00.000Z');
      // 7/13 に 2 件現れない
      expect(starts.filter((s) => s.startsWith('2026-07-13'))).toHaveLength(1);
      // 隔週の位相は元のシリーズのまま（7/20 はあり、7/27 はない）
      expect(starts).toContain('2026-07-20T01:00:00.000Z');
      expect(starts.filter((s) => s.startsWith('2026-07-27'))).toEqual([]);
    });
  });

  it('RDATE は EXDATE と対称に分割点を境（>= は新シリーズ）に振り分けられる', () => {
    const master = makeMaster({
      rdates: [new Date('2026-07-03T05:00:00Z'), new Date('2026-07-04T05:00:00Z')],
    });
    const result = updateEventIn(
      [master],
      'master-1',
      {},
      { occurrenceStart: splitPoint, scope: 'thisAndFollowing' },
      makeContext(),
    );
    expect(findById(result, 'master-1').rdates).toEqual([new Date('2026-07-03T05:00:00Z')]);
    expect(findById(result, 'gen-1').rdates).toEqual([new Date('2026-07-04T05:00:00Z')]);
  });

  it('UNTIL 付きルールの分割では新シリーズが UNTIL をそのまま引き継ぐ', () => {
    const master = makeMaster({ rrule: 'FREQ=DAILY;UNTIL=20260710T090000Z' });
    const result = updateEventIn(
      [master],
      'master-1',
      {},
      { occurrenceStart: splitPoint, scope: 'thisAndFollowing' },
      makeContext(),
    );
    expect(findById(result, 'master-1').rrule).toBe('FREQ=DAILY;UNTIL=20260703T090000Z');
    expect(findById(result, 'gen-1').rrule).toBe('FREQ=DAILY;UNTIL=20260710T090000Z');
  });

  it('終了条件なし（無限）ルールの分割では新シリーズが rrule をそのまま引き継ぐ', () => {
    const master = makeMaster({ rrule: 'FREQ=DAILY' });
    const result = updateEventIn(
      [master],
      'master-1',
      {},
      { occurrenceStart: splitPoint, scope: 'thisAndFollowing' },
      makeContext(),
    );
    expect(findById(result, 'master-1').rrule).toBe('FREQ=DAILY;UNTIL=20260703T090000Z');
    expect(findById(result, 'gen-1').rrule).toBe('FREQ=DAILY');
  });

  it("最初のオカレンス（dtstart と一致）での分割は 'all' と同じ扱いになる", () => {
    const result = updateEventIn(
      [makeMaster()],
      'master-1',
      { title: '全変更' },
      { occurrenceStart: new Date('2026-07-01T00:00:00Z'), scope: 'thisAndFollowing' },
      makeContext(),
    );
    expect(result).toHaveLength(1); // 新イベントは作られない
    expect(findById(result, 'master-1')).toEqual(makeMaster({ title: '全変更' }));
  });

  it('DST 跨ぎの分割でも現地時刻（NY 9:00）が保たれる', () => {
    const nyMaster: CalendarEvent = {
      id: 'ny-master',
      title: 'NY 朝会',
      start: new Date('2026-03-06T14:00:00Z'), // NY 3/6 9:00 EST
      end: new Date('2026-03-06T15:00:00Z'),
      timeZone: NY,
      rrule: 'FREQ=DAILY;COUNT=6',
    };
    // 3 回目のオカレンス = DST 切替日 3/8 の 9:00 EDT = 13:00Z で分割
    const result = updateEventIn(
      [nyMaster],
      'ny-master',
      {},
      { occurrenceStart: new Date('2026-03-08T13:00:00Z'), scope: 'thisAndFollowing' },
      makeContext(), // displayTimeZone は東京 → イベントの timeZone が優先されることの検証
    );
    const oldMaster = findById(result, 'ny-master');
    const created = findById(result, 'gen-1');
    expect(oldMaster.rrule).toBe('FREQ=DAILY;UNTIL=20260307T090000Z');
    expect(created.start).toEqual(new Date('2026-03-08T13:00:00Z'));
    expect(created.end).toEqual(new Date('2026-03-08T14:00:00Z'));
    expect(created.rrule).toBe('FREQ=DAILY;COUNT=4'); // 消化済み 2 回を差し引く

    const marchRange = {
      start: new Date('2026-03-01T00:00:00Z'),
      end: new Date('2026-04-01T00:00:00Z'),
    };
    if (oldMaster.rrule === undefined || created.rrule === undefined) {
      throw new Error('分割後の rrule がありません');
    }
    const oldOccurrences = expandRecurrence({
      rrule: oldMaster.rrule,
      dtstart: new Date('2026-03-06T14:00:00Z'),
      timeZone: NY,
      range: marchRange,
    });
    expect(toISO(oldOccurrences)).toEqual(['2026-03-06T14:00:00.000Z', '2026-03-07T14:00:00.000Z']);
    const newOccurrences = expandRecurrence({
      rrule: created.rrule,
      dtstart: new Date('2026-03-08T13:00:00Z'),
      timeZone: NY,
      range: marchRange,
    });
    expect(toISO(newOccurrences)).toEqual([
      '2026-03-08T13:00:00.000Z',
      '2026-03-09T13:00:00.000Z',
      '2026-03-10T13:00:00.000Z',
      '2026-03-11T13:00:00.000Z',
    ]);
    for (const occurrence of newOccurrences) {
      const wall = getWallClock(occurrence, NY);
      expect([wall.hours, wall.minutes]).toEqual([9, 0]);
    }
  });
});

describe("updateEventIn: scope 'all'", () => {
  it('patch をマスターに適用し、rrule は変更しない', () => {
    const result = updateEventIn(
      [makeMaster()],
      'master-1',
      { title: '全体変更', color: '#ff0000' },
      { occurrenceStart: new Date('2026-07-03T00:00:00Z'), scope: 'all' },
      makeContext(),
    );
    expect(result).toEqual([makeMaster({ title: '全体変更', color: '#ff0000' })]);
  });

  it('既存のオーバーライドは維持される', () => {
    const result = updateEventIn(
      [makeMaster(), makeOverride()],
      'master-1',
      { title: '全体変更' },
      { occurrenceStart: new Date('2026-07-03T00:00:00Z'), scope: 'all' },
      makeContext(),
    );
    expect(result).toHaveLength(2);
    expect(findById(result, 'ov-3')).toEqual(makeOverride());
  });
});

describe('updateEventIn: オーバーライドの ID で親シリーズに適用', () => {
  it("scope 'all' は親シリーズに patch を適用し、オーバーライドは維持する", () => {
    const result = updateEventIn(
      [makeMaster(), makeOverride()],
      'ov-3',
      { title: '全体変更' },
      { occurrenceStart: new Date('2026-07-03T02:00:00Z'), scope: 'all' },
      makeContext(),
    );
    expect(findById(result, 'master-1')).toEqual(makeMaster({ title: '全体変更' }));
    expect(findById(result, 'ov-3')).toEqual(makeOverride());
  });

  it("scope 'thisAndFollowing' はオーバーライドの originalStart を分割点として親を分割する", () => {
    // ov-3 の originalStart は 7/3 9:00（3 回目のオカレンス）。現在の開始 11:00 ではなく本来の 9:00 で分割される
    const result = updateEventIn(
      [makeMaster(), makeOverride()],
      'ov-3',
      { title: '以降変更' },
      { occurrenceStart: new Date('2026-07-03T02:00:00Z'), scope: 'thisAndFollowing' },
      makeContext(),
    );
    expect(result).toHaveLength(3);
    // 旧シリーズは 7/3 9:00 の直前で打ち切り（7/1・7/2 の 2 回が残る）
    expect(findById(result, 'master-1').rrule).toBe('FREQ=DAILY;UNTIL=20260702T090000Z');
    // 新シリーズは分割点（originalStart）から始まり、COUNT は 10 - 2 = 8
    const created = findById(result, 'gen-1');
    expect(created.start).toEqual(new Date('2026-07-03T00:00:00Z'));
    expect(created.rrule).toBe('FREQ=DAILY;COUNT=8');
    expect(created.title).toBe('以降変更');
    // オーバーライドは新シリーズに付け替わる
    expect(findById(result, 'ov-3').recurringEventId).toBe('gen-1');
  });
});

describe('deleteEventIn: 参照先のないオーバーライド（親マスター不在）', () => {
  it("親が存在しないオーバーライドの 'this' 削除はオーバーライドの除去のみ行う", () => {
    const orphan: CalendarEvent = {
      id: 'orphan-1',
      title: '参照先のないオーバーライド',
      start: new Date('2026-07-03T02:00:00Z'),
      end: new Date('2026-07-03T03:00:00Z'),
      recurringEventId: 'missing-master',
      originalStart: new Date('2026-07-03T00:00:00Z'),
    };
    const other: CalendarEvent = {
      id: 'other-1',
      title: '無関係',
      start: new Date('2026-07-04T00:00:00Z'),
    };

    const result = deleteEventIn([orphan, other], 'orphan-1', undefined, makeContext());

    // 参照先のないオーバーライドは取り除かれ、他イベントは EXDATE 追加などの影響を受けない
    expect(result).toEqual([other]);
  });
});

describe('updateEventIn: 参照先のないオーバーライド（親マスター不在）', () => {
  it('target を省略した更新は、単発イベントと同様に直接パッチを適用する', () => {
    const orphan: CalendarEvent = {
      id: 'orphan-1',
      title: '参照先のないオーバーライド',
      start: new Date('2026-07-03T02:00:00Z'),
      end: new Date('2026-07-03T03:00:00Z'),
      recurringEventId: 'missing-master',
      originalStart: new Date('2026-07-03T00:00:00Z'),
    };
    const result = updateEventIn(
      [orphan],
      'orphan-1',
      { title: '変更後' },
      undefined,
      makeContext(),
    );
    expect(result).toHaveLength(1);
    expect(result[0]?.title).toBe('変更後');
  });
});

describe('オーバーライドの日時解釈: 終日区分はマスターに従う', () => {
  // 時間指定の繰り返しの 1 オカレンスを終日へ変換すると、オーバーライドは
  // allDay: true を持つが originalStart はマスターのオカレンス（9:00 の時刻）を
  // 指したまま。以後の操作もこの originalStart を expansion と同じく
  // 「マスターの区分 = 時刻」として解釈し、オーバーライドを見失わないこと
  const july3 = new Date('2026-07-03T00:00:00Z'); // 東京 7/3 9:00

  /** master-1 の 7/3 のオカレンスを scope: 'this' で終日へ変換した配列を返す。 */
  function convertJuly3ToAllDay(context: MutationContext): CalendarEvent[] {
    return moveOccurrenceIn(
      [makeMaster()],
      'master-1',
      { occurrenceStart: july3, newStart: july3, allDay: true, scope: 'this' },
      context,
    );
  }

  /** 展開したオカレンスの開始 ISO 文字列一覧を返す。 */
  function occurrenceStarts(events: readonly CalendarEvent[]): string[] {
    return expandEvents({
      events,
      range: { start: new Date('2026-06-25T00:00:00Z'), end: new Date('2026-07-20T00:00:00Z') },
      displayTimeZone: TOKYO,
      defaultEventMinutes: 60,
    }).map((o) => o.start.toISOString());
  }

  it('終日化した後の scope: this の削除で、そのオカレンスが消える', () => {
    const context = makeContext();
    const converted = convertJuly3ToAllDay(context);
    // 変換直後: 7/3 だけが終日（東京の 7/3 0:00 = 7/2 15:00Z）になっている
    expect(occurrenceStarts(converted)).toContain('2026-07-02T15:00:00.000Z');
    const deleted = deleteEventIn(
      converted,
      'master-1',
      { occurrenceStart: july3, scope: 'this' },
      context,
    );
    const starts = occurrenceStarts(deleted);
    // 終日オカレンスもマスターの 9:00 も現れず、残りは 9 件
    expect(starts).not.toContain('2026-07-02T15:00:00.000Z');
    expect(starts).not.toContain('2026-07-03T00:00:00.000Z');
    expect(starts).toHaveLength(9);
  });

  it('終日化した後の scope: this の再変更は、既存のオーバーライドに適用される', () => {
    const context = makeContext();
    const converted = convertJuly3ToAllDay(context);
    const renamed = updateEventIn(
      converted,
      'master-1',
      { title: '朝会（終日）' },
      { occurrenceStart: july3, scope: 'this' },
      context,
    );
    // 2 件目のオーバーライドを作らず、既存の gen-1 に適用される
    expect(renamed).toHaveLength(2);
    expect(findById(renamed, 'gen-1').title).toBe('朝会（終日）');
  });

  it('終日化したオーバーライドを ID で削除すると元のオカレンスが EXDATE になり、9:00 が復活しない', () => {
    const context = makeContext();
    const converted = convertJuly3ToAllDay(context);
    const deleted = deleteEventIn(converted, 'gen-1', undefined, context);
    expect(findById(deleted, 'master-1').exdates).toEqual([new Date('2026-07-03T00:00:00Z')]);
    const starts = occurrenceStarts(deleted);
    expect(starts).not.toContain('2026-07-03T00:00:00.000Z');
    expect(starts).toHaveLength(9);
  });
});

describe('オーバーライドの日時解釈: マスターの timeZone にフォールバックする', () => {
  // 外部データ同期パターン: マスターに明示 TZ（America/New_York）があり、
  // オーバーライド側は timeZone フィールドを持たない。
  // originalStart 'YYYY-MM-DDTHH:mm' は expansion.ts と同じく
  // 「オーバーライド TZ → マスター TZ → 表示 TZ」の順で解釈されるべき。
  // 2026 年 7 月の NY は EDT（UTC-4）なので 10:00 NY = 14:00Z。
  // 表示 TZ（Asia/Tokyo）で誤って解釈すると 01:00Z になり 13 時間ずれる。

  /** 毎朝 10:00 NY 開始・FREQ=DAILY のマスター。 */
  function makeNyMaster(): CalendarEvent {
    return {
      id: 'ny-master',
      title: 'NY 定例',
      start: '2026-07-01T10:00',
      end: '2026-07-01T11:00',
      timeZone: NY,
      rrule: 'FREQ=DAILY',
    };
  }

  /** 7/3 のオカレンスを 12:00 に移動したオーバーライド（timeZone フィールドなし）。 */
  function makeNyOverride(): CalendarEvent {
    return {
      id: 'ny-ov',
      title: '移動済み',
      start: '2026-07-03T12:00',
      end: '2026-07-03T13:00',
      recurringEventId: 'ny-master',
      originalStart: '2026-07-03T10:00',
    };
  }

  it("deleteEventIn: オーバーライド ID の 'this' 削除で親に追加される EXDATE がマスター TZ 基準になる", () => {
    const result = deleteEventIn(
      [makeNyMaster(), makeNyOverride()],
      'ny-ov',
      undefined,
      makeContext(),
    );

    const parent = findById(result, 'ny-master');
    expect(toISO((parent.exdates ?? []).map((d) => new Date(d)))).toEqual([
      '2026-07-03T14:00:00.000Z', // 10:00 EDT
    ]);
  });

  it("updateEventIn: オーバーライド ID の 'thisAndFollowing' がマスター TZ 基準の分割点でシリーズを分割する", () => {
    const result = updateEventIn(
      [makeNyMaster(), makeNyOverride()],
      'ny-ov',
      { title: '以降変更' },
      { occurrenceStart: new Date('2026-07-03T16:00:00Z'), scope: 'thisAndFollowing' },
      makeContext(),
    );

    // 新シリーズは 7/3 10:00 NY（= 14:00Z）から始まる
    const created = findById(result, 'gen-1');
    expect(created.start).toEqual(new Date('2026-07-03T14:00:00Z'));
    // 旧シリーズは 7/1・7/2 の 2 回のみ（分割点 14:00Z の直前で打ち切り）
    const oldMaster = findById(result, 'ny-master');
    const kept = expandRecurrence({
      rrule: oldMaster.rrule ?? '',
      dtstart: new Date('2026-07-01T14:00:00Z'),
      timeZone: NY,
      range: { start: new Date('2026-06-30T00:00:00Z'), end: new Date('2026-08-01T00:00:00Z') },
    });
    expect(toISO(kept)).toEqual(['2026-07-01T14:00:00.000Z', '2026-07-02T14:00:00.000Z']);
    // オーバーライドは新シリーズに付け替わる
    expect(findById(result, 'ny-ov').recurringEventId).toBe('gen-1');
  });

  it("updateEventIn: マスター ID + 'this' が既存オーバーライドをマスター TZ 基準で照合し、重複オーバーライドを作らない", () => {
    const result = updateEventIn(
      [makeNyMaster(), makeNyOverride()],
      'ny-master',
      { title: '再変更' },
      { occurrenceStart: new Date('2026-07-03T14:00:00Z'), scope: 'this' },
      makeContext(),
    );

    // 既存オーバーライドへの適用であり、新規イベントは増えない
    expect(result).toHaveLength(2);
    expect(findById(result, 'ny-ov').title).toBe('再変更');
  });
});

describe('deleteEventIn: 単発イベント', () => {
  it('イベントを取り除く', () => {
    const single: CalendarEvent = {
      id: 'single-1',
      title: '歯医者',
      start: new Date('2026-07-01T05:00:00Z'),
    };
    const result = deleteEventIn([single, makeMaster()], 'single-1', undefined, makeContext());
    expect(result).toEqual([makeMaster()]);
  });

  it('存在しない id には Error を投げる（空配列を含む）', () => {
    expect(() => deleteEventIn([], 'nothing', undefined, makeContext())).toThrow(
      /イベントが見つかりません/,
    );
  });
});

describe('deleteEventIn: 繰り返しイベント', () => {
  it('target 省略時は繰り返し全体と、それを参照するオーバーライドをすべて取り除く', () => {
    const other: CalendarEvent = {
      id: 'other-1',
      title: '無関係',
      start: new Date('2026-07-01T05:00:00Z'),
    };
    const result = deleteEventIn(
      [makeMaster(), makeOverride(), other],
      'master-1',
      undefined,
      makeContext(),
    );
    expect(result).toEqual([other]);
  });

  it("scope 'all' も繰り返し全体とオーバーライドを取り除く", () => {
    const result = deleteEventIn(
      [makeMaster(), makeOverride()],
      'master-1',
      { occurrenceStart: new Date('2026-07-05T00:00:00Z'), scope: 'all' },
      makeContext(),
    );
    expect(result).toEqual([]);
  });

  it("scope 'this'（未オーバーライドのオカレンス）は対象オカレンスを EXDATE に追加する", () => {
    const occ = new Date('2026-07-05T00:00:00Z');
    const result = deleteEventIn(
      [makeMaster()],
      'master-1',
      { occurrenceStart: occ, scope: 'this' },
      makeContext(),
    );
    expect(result).toEqual([makeMaster({ exdates: [occ] })]);
  });

  it("scope 'this' で既に除外済みのオカレンスを再度削除しても EXDATE は重複しない", () => {
    const occ = new Date('2026-07-05T00:00:00Z');
    const once = deleteEventIn(
      [makeMaster()],
      'master-1',
      { occurrenceStart: occ, scope: 'this' },
      makeContext(),
    );
    const twice = deleteEventIn(
      once,
      'master-1',
      { occurrenceStart: occ, scope: 'this' },
      makeContext(),
    );
    expect(findById(twice, 'master-1').exdates).toEqual([occ]);
  });

  it("scope 'this' は既存の EXDATE の末尾に追加する", () => {
    const master = makeMaster({ exdates: [new Date('2026-07-02T00:00:00Z')] });
    const result = deleteEventIn(
      [master],
      'master-1',
      { occurrenceStart: new Date('2026-07-05T00:00:00Z'), scope: 'this' },
      makeContext(),
    );
    expect(findById(result, 'master-1').exdates).toEqual([
      new Date('2026-07-02T00:00:00Z'),
      new Date('2026-07-05T00:00:00Z'),
    ]);
  });

  it("オーバーライドの ID + scope 'this' はオーバーライドを除去し、元のオカレンス（originalStart）を EXDATE に追加する", () => {
    const result = deleteEventIn(
      [makeMaster(), makeOverride()],
      'ov-3',
      { occurrenceStart: new Date('2026-07-03T02:00:00Z'), scope: 'this' },
      makeContext(),
    );
    expect(result).toEqual([makeMaster({ exdates: [new Date('2026-07-03T00:00:00Z')] })]);
  });

  it('オーバーライドの ID + target 省略も同様にオーバーライド除去＋EXDATE 追加になる', () => {
    const result = deleteEventIn([makeMaster(), makeOverride()], 'ov-3', undefined, makeContext());
    expect(result).toEqual([makeMaster({ exdates: [new Date('2026-07-03T00:00:00Z')] })]);
  });

  it("マスターの ID + 本来の開始時刻（originalStart）でオーバーライド済みのオカレンスを 'this' 削除できる", () => {
    // ov-3 は 7/3 9:00（originalStart）のオカレンスを 11:00 に移動済み。
    // 呼び出し規約どおり、occurrenceStart には本来の開始時刻（originalStart）を渡す
    const result = deleteEventIn(
      [makeMaster(), makeOverride()],
      'master-1',
      { occurrenceStart: new Date('2026-07-03T00:00:00Z'), scope: 'this' },
      makeContext(),
    );
    expect(result).toEqual([makeMaster({ exdates: [new Date('2026-07-03T00:00:00Z')] })]);
  });

  it("scope 'thisAndFollowing' は分割点の直前で打ち切り、以降（>=）の EXDATE とオーバーライドを取り除く", () => {
    const master = makeMaster({
      exdates: [new Date('2026-07-03T00:00:00Z'), new Date('2026-07-04T00:00:00Z')],
    });
    const atBoundary = makeOverride({
      id: 'ov-4',
      start: new Date('2026-07-04T02:00:00Z'),
      originalStart: new Date('2026-07-04T00:00:00Z'), // ちょうど分割点 → 除去される
    });
    const before = makeOverride({
      id: 'ov-2',
      start: new Date('2026-07-02T02:00:00Z'),
      originalStart: new Date('2026-07-02T00:00:00Z'), // 分割点より前 → 残る
    });
    const result = deleteEventIn(
      [master, atBoundary, before],
      'master-1',
      { occurrenceStart: new Date('2026-07-04T00:00:00Z'), scope: 'thisAndFollowing' },
      makeContext(),
    );
    expect(result).toHaveLength(2);
    const updated = findById(result, 'master-1');
    expect(updated.rrule).toBe('FREQ=DAILY;UNTIL=20260703T090000Z');
    expect(updated.exdates).toEqual([new Date('2026-07-03T00:00:00Z')]);
    expect(findById(result, 'ov-2')).toEqual(before);
    expect(result.some((event) => event.id === 'ov-4')).toBe(false);
  });

  it("scope 'thisAndFollowing' の打ち切りは分割点以降（>=）の RDATE も取り除く", () => {
    const master = makeMaster({
      rdates: [new Date('2026-07-03T05:00:00Z'), new Date('2026-07-04T05:00:00Z')],
    });
    const result = deleteEventIn(
      [master],
      'master-1',
      { occurrenceStart: new Date('2026-07-04T00:00:00Z'), scope: 'thisAndFollowing' },
      makeContext(),
    );
    const updated = findById(result, 'master-1');
    expect(updated.rrule).toBe('FREQ=DAILY;UNTIL=20260703T090000Z');
    expect(updated.rdates).toEqual([new Date('2026-07-03T05:00:00Z')]);
  });

  it("scope 'thisAndFollowing' の打ち切り後は分割点より前のオカレンスだけが残る", () => {
    const result = deleteEventIn(
      [makeMaster()],
      'master-1',
      { occurrenceStart: new Date('2026-07-04T00:00:00Z'), scope: 'thisAndFollowing' },
      makeContext(),
    );
    const updated = findById(result, 'master-1');
    if (updated.rrule === undefined) {
      throw new Error('打ち切り後の rrule がありません');
    }
    const occurrences = expandRecurrence({
      rrule: updated.rrule,
      dtstart: new Date('2026-07-01T00:00:00Z'),
      timeZone: TOKYO,
      range: JULY_RANGE,
    });
    expect(toISO(occurrences)).toEqual([
      '2026-07-01T00:00:00.000Z',
      '2026-07-02T00:00:00.000Z',
      '2026-07-03T00:00:00.000Z',
    ]);
  });

  it("最初のオカレンスでの 'thisAndFollowing' 削除は繰り返し全体を削除する", () => {
    const result = deleteEventIn(
      [makeMaster(), makeOverride()],
      'master-1',
      { occurrenceStart: new Date('2026-07-01T00:00:00Z'), scope: 'thisAndFollowing' },
      makeContext(),
    );
    expect(result).toEqual([]);
  });
});

describe('moveOccurrenceIn', () => {
  it('オーバーライド済みのオカレンスをマスター ID + 本来の開始時刻（originalStart）で移動すると、オーバーライド固有の長さが維持される', () => {
    // 7/3 のオカレンスは 11:00〜12:30 JST（90 分）に変更済み（マスターの既定は 60 分）
    const override = makeOverride({ end: new Date('2026-07-03T03:30:00Z') });
    const result = moveOccurrenceIn(
      [makeMaster(), override],
      'master-1',
      {
        // 呼び出し規約どおり、occurrenceStart には本来の開始時刻（originalStart = 9:00 JST）を渡す
        occurrenceStart: new Date('2026-07-03T00:00:00Z'),
        newStart: new Date('2026-07-03T05:00:00Z'), // 14:00 JST へ移動
        scope: 'this',
      },
      makeContext(),
    );
    const moved = findById(result, 'ov-3');
    expect(moved.start).toEqual(new Date('2026-07-03T05:00:00Z'));
    // マスターの 60 分ではなく、オーバーライドの 90 分が維持される
    expect(moved.end).toEqual(new Date('2026-07-03T06:30:00Z'));
  });

  it('単発イベントの移動では長さ（90 分）が維持される', () => {
    const single: CalendarEvent = {
      id: 'single-1',
      title: '打ち合わせ',
      start: '2026-07-01T10:00', // 東京の現地時刻 → 01:00Z
      end: '2026-07-01T11:30', // 02:30Z（90 分）
    };
    const result = moveOccurrenceIn(
      [single],
      'single-1',
      {
        occurrenceStart: new Date('2026-07-01T01:00:00Z'),
        newStart: new Date('2026-07-02T05:00:00Z'),
      },
      makeContext(),
    );
    expect(findById(result, 'single-1').start).toEqual(new Date('2026-07-02T05:00:00Z'));
    expect(findById(result, 'single-1').end).toEqual(new Date('2026-07-02T06:30:00Z'));
  });

  it('end 省略イベントの移動は defaultEventMinutes の長さになる', () => {
    const single: CalendarEvent = {
      id: 'single-1',
      title: 'メモ',
      start: new Date('2026-07-01T01:00:00Z'),
    };
    const result = moveOccurrenceIn(
      [single],
      'single-1',
      {
        occurrenceStart: new Date('2026-07-01T01:00:00Z'),
        newStart: new Date('2026-07-01T03:00:00Z'),
      },
      makeContext({ defaultEventMinutes: 45 }),
    );
    expect(findById(result, 'single-1').end).toEqual(new Date('2026-07-01T03:45:00Z'));
  });

  it('newEnd 指定時はリサイズとして end に newEnd を使う', () => {
    const single: CalendarEvent = {
      id: 'single-1',
      title: '作業',
      start: new Date('2026-07-01T01:00:00Z'),
      end: new Date('2026-07-01T02:00:00Z'),
    };
    const result = moveOccurrenceIn(
      [single],
      'single-1',
      {
        occurrenceStart: new Date('2026-07-01T01:00:00Z'),
        newStart: new Date('2026-07-01T01:00:00Z'),
        newEnd: new Date('2026-07-01T04:00:00Z'),
      },
      makeContext(),
    );
    expect(findById(result, 'single-1')).toEqual({
      ...single,
      end: new Date('2026-07-01T04:00:00Z'),
    });
  });

  it('allDay: true 指定時は allDay フラグもパッチに含まれる（時間 → 終日）', () => {
    const single: CalendarEvent = {
      id: 'single-1',
      title: '作業',
      start: new Date('2026-07-01T01:00:00Z'),
      end: new Date('2026-07-01T02:00:00Z'),
    };
    const result = moveOccurrenceIn(
      [single],
      'single-1',
      {
        occurrenceStart: new Date('2026-07-01T01:00:00Z'),
        newStart: new Date('2026-07-01T15:00:00Z'), // 東京 7/2 0:00
        allDay: true,
      },
      makeContext(),
    );
    const moved = findById(result, 'single-1');
    expect(moved.allDay).toBe(true);
    expect(moved.start).toBe('2026-07-02');
    expect(moved.end).toBe('2026-07-03');
  });

  it('allDay: false + newEnd 指定で終日 → 時間指定に変換できる', () => {
    const allDayEvent: CalendarEvent = {
      id: 'allday-1',
      title: '終日タスク',
      start: '2026-07-01',
      end: '2026-07-02',
      allDay: true,
    };
    const result = moveOccurrenceIn(
      [allDayEvent],
      'allday-1',
      {
        occurrenceStart: new Date('2026-06-30T15:00:00Z'),
        newStart: new Date('2026-07-01T01:00:00Z'),
        newEnd: new Date('2026-07-01T02:00:00Z'),
        allDay: false,
      },
      makeContext(),
    );
    expect(findById(result, 'allday-1')).toEqual({
      ...allDayEvent,
      start: new Date('2026-07-01T01:00:00Z'),
      end: new Date('2026-07-01T02:00:00Z'),
      allDay: false,
    });
  });

  it('allDay: true への変換で newEnd 省略時、変換前の長さ（26 時間）を引き継がずちょうど 1 日になる', () => {
    // 26 時間の時間指定イベント（allDay 変換前の実ミリ秒差をそのまま使うと 2 日にまたがってしまう）
    const timed: CalendarEvent = {
      id: 'timed-1',
      title: '長時間イベント',
      start: new Date('2026-07-01T00:00:00Z'),
      end: new Date('2026-07-02T02:00:00Z'), // 26 時間後
    };
    const result = moveOccurrenceIn(
      [timed],
      'timed-1',
      {
        occurrenceStart: new Date('2026-07-01T00:00:00Z'),
        newStart: new Date('2026-07-10T00:00:00Z'),
        allDay: true,
      },
      makeContext(),
    );
    const moved = findById(result, 'timed-1');
    expect(moved.allDay).toBe(true);
    expect(moved.start).toBe('2026-07-10');
    expect(moved.end).toBe('2026-07-11'); // ちょうど 1 暦日後（26 時間ではない）
  });

  it('allDay: false への変換で newEnd 省略時、変換前の長さ（3 日間）を引き継がず defaultEventMinutes になる', () => {
    // 3 日間の終日イベント（allDay 変換前の日数×24時間をそのまま使うと 3 日間の時間指定イベントになってしまう）
    const allDayEvent: CalendarEvent = {
      id: 'allday-3d',
      title: '3 日間の終日イベント',
      start: '2026-07-01',
      end: '2026-07-04',
      allDay: true,
    };
    const result = moveOccurrenceIn(
      [allDayEvent],
      'allday-3d',
      {
        occurrenceStart: new Date('2026-06-30T15:00:00Z'), // 東京 7/1 0:00
        newStart: new Date('2026-07-10T01:00:00Z'),
        allDay: false,
      },
      makeContext({ defaultEventMinutes: 45 }),
    );
    const moved = findById(result, 'allday-3d');
    expect(moved.allDay).toBe(false);
    expect(moved.start).toEqual(new Date('2026-07-10T01:00:00Z'));
    expect(moved.end).toEqual(new Date('2026-07-10T01:45:00Z')); // defaultEventMinutes（45 分）。3 日間ではない
  });

  it("繰り返しの 'this' 移動ではオーバーライドが生まれ、マスターの長さ（1 時間）が維持される", () => {
    const occ = new Date('2026-07-03T00:00:00Z');
    const result = moveOccurrenceIn(
      [makeMaster()],
      'master-1',
      {
        occurrenceStart: occ,
        newStart: new Date('2026-07-03T06:00:00Z'), // 東京 7/3 15:00 へ移動
        scope: 'this',
      },
      makeContext(),
    );
    expect(result).toHaveLength(2);
    expect(findById(result, 'master-1')).toEqual(makeMaster());
    const override = findById(result, 'gen-1');
    expect(override.start).toEqual(new Date('2026-07-03T06:00:00Z'));
    expect(override.end).toEqual(new Date('2026-07-03T07:00:00Z'));
    expect(override.recurringEventId).toBe('master-1');
    expect(override.originalStart).toEqual(occ);
  });

  it("繰り返しの 'thisAndFollowing' 移動では新シリーズが移動先から始まる", () => {
    const result = moveOccurrenceIn(
      [makeMaster()],
      'master-1',
      {
        occurrenceStart: new Date('2026-07-04T00:00:00Z'),
        newStart: new Date('2026-07-04T02:00:00Z'),
        scope: 'thisAndFollowing',
      },
      makeContext(),
    );
    expect(findById(result, 'master-1').rrule).toBe('FREQ=DAILY;UNTIL=20260703T090000Z');
    const created = findById(result, 'gen-1');
    expect(created.start).toEqual(new Date('2026-07-04T02:00:00Z'));
    expect(created.end).toEqual(new Date('2026-07-04T03:00:00Z'));
    expect(created.rrule).toBe('FREQ=DAILY;COUNT=7');
  });

  it("scope 'all' で最初のオカレンスを移動するとマスターの start / end が変わる", () => {
    const result = moveOccurrenceIn(
      [makeMaster()],
      'master-1',
      {
        occurrenceStart: new Date('2026-07-01T00:00:00Z'),
        newStart: new Date('2026-07-01T02:00:00Z'),
        scope: 'all',
      },
      makeContext(),
    );
    expect(result).toEqual([
      makeMaster({
        start: new Date('2026-07-01T02:00:00Z'),
        end: new Date('2026-07-01T03:00:00Z'),
      }),
    ]);
  });

  it('繰り返しイベントで scope 未指定の場合は Error を投げる', () => {
    expect(() =>
      moveOccurrenceIn(
        [makeMaster()],
        'master-1',
        {
          occurrenceStart: new Date('2026-07-03T00:00:00Z'),
          newStart: new Date('2026-07-03T06:00:00Z'),
        },
        makeContext(),
      ),
    ).toThrow(/scope/);
  });

  it('オーバーライドイベントでも scope 未指定の場合は Error を投げる', () => {
    expect(() =>
      moveOccurrenceIn(
        [makeMaster(), makeOverride()],
        'ov-3',
        {
          occurrenceStart: new Date('2026-07-03T02:00:00Z'),
          newStart: new Date('2026-07-03T06:00:00Z'),
        },
        makeContext(),
      ),
    ).toThrow(/scope/);
  });

  it('存在しない id には Error を投げる', () => {
    expect(() =>
      moveOccurrenceIn(
        [],
        'nothing',
        {
          occurrenceStart: new Date('2026-07-01T00:00:00Z'),
          newStart: new Date('2026-07-02T00:00:00Z'),
        },
        makeContext(),
      ),
    ).toThrow(/イベントが見つかりません/);
  });
});

describe('終日繰り返しの変更境界', () => {
  const auditRange = {
    start: new Date('2026-06-29T00:00:00Z'),
    end: new Date('2026-11-10T00:00:00Z'),
  };

  function occurrenceTitles(
    events: readonly CalendarEvent[],
    displayTimeZone: string,
  ): readonly [string, string][] {
    return expandEvents({
      events,
      range: auditRange,
      displayTimeZone,
      defaultEventMinutes: 60,
    }).map((occurrence) => [occurrence.start.toISOString(), occurrence.event.title]);
  }

  it('イベント TZ と表示 TZ が異なっても this 更新は対象の日付だけに作用する', () => {
    const master: CalendarEvent = {
      id: 'cross-zone-all-day',
      title: '変更前',
      start: '2026-07-01',
      end: '2026-07-02',
      allDay: true,
      timeZone: NY,
      rrule: 'FREQ=DAILY;COUNT=3',
    };
    // 東京 7/2 0:00。ニューヨークでは 7/1 11:00 だが、終日は東京表示上の
    // 日付キー 7/2 を対象として維持しなければならない。
    const target = new Date('2026-07-01T15:00:00Z');
    const result = updateEventIn(
      [master],
      master.id,
      { title: '変更後' },
      { occurrenceStart: target, scope: 'this' },
      makeContext({ displayTimeZone: TOKYO }),
    );

    expect(occurrenceTitles(result, TOKYO).slice(0, 3)).toEqual([
      ['2026-06-30T15:00:00.000Z', '変更前'],
      ['2026-07-01T15:00:00.000Z', '変更後'],
      ['2026-07-02T15:00:00.000Z', '変更前'],
    ]);
  });

  it('イベント TZ と表示 TZ が異なっても this 削除は対象の日付だけを除外する', () => {
    const master: CalendarEvent = {
      id: 'cross-zone-delete',
      title: '終日',
      start: '2026-07-01',
      end: '2026-07-02',
      allDay: true,
      timeZone: NY,
      rrule: 'FREQ=DAILY;COUNT=3',
    };
    const result = deleteEventIn(
      [master],
      master.id,
      { occurrenceStart: new Date('2026-07-01T15:00:00Z'), scope: 'this' },
      makeContext({ displayTimeZone: TOKYO }),
    );

    expect(occurrenceTitles(result, TOKYO).slice(0, 3)).toEqual([
      ['2026-06-30T15:00:00.000Z', '終日'],
      ['2026-07-02T15:00:00.000Z', '終日'],
    ]);
  });

  it('イベント TZ と表示 TZ が異なっても thisAndFollowing の分割日はずれない', () => {
    const master: CalendarEvent = {
      id: 'cross-zone-following',
      title: '変更前',
      start: '2026-07-01',
      end: '2026-07-02',
      allDay: true,
      timeZone: NY,
      rrule: 'FREQ=DAILY;COUNT=3',
    };
    const result = updateEventIn(
      [master],
      master.id,
      { title: '変更後' },
      {
        occurrenceStart: new Date('2026-07-01T15:00:00Z'),
        scope: 'thisAndFollowing',
      },
      makeContext({ displayTimeZone: TOKYO }),
    );

    expect(occurrenceTitles(result, TOKYO).slice(0, 3)).toEqual([
      ['2026-06-30T15:00:00.000Z', '変更前'],
      ['2026-07-01T15:00:00.000Z', '変更後'],
      ['2026-07-02T15:00:00.000Z', '変更後'],
    ]);
  });

  it('イベント TZ と表示 TZ が異なる this 移動も対象の日付キーを維持する', () => {
    const master: CalendarEvent = {
      id: 'cross-zone-move',
      title: '終日',
      start: '2026-07-01',
      end: '2026-07-02',
      allDay: true,
      timeZone: NY,
      rrule: 'FREQ=DAILY;COUNT=3',
    };
    const result = moveOccurrenceIn(
      [master],
      master.id,
      {
        occurrenceStart: new Date('2026-07-01T15:00:00Z'),
        newStart: new Date('2026-07-04T15:00:00Z'),
        scope: 'this',
      },
      makeContext({ displayTimeZone: TOKYO }),
    );

    expect(
      occurrenceTitles(result, TOKYO)
        .slice(0, 3)
        .map(([start]) => start),
    ).toEqual(['2026-06-30T15:00:00.000Z', '2026-07-02T15:00:00.000Z', '2026-07-04T15:00:00.000Z']);
    const override = result.find((event) => event.recurringEventId === master.id);
    expect(override?.originalStart).toBe('2026-07-02');
    expect(override?.start).toBe('2026-07-05');
    expect(override?.end).toBe('2026-07-06');
  });

  it('DST 終了日の this 更新でも終日オカレンスが 1 暦日のまま残る', () => {
    const master: CalendarEvent = {
      id: 'dst-fall-all-day',
      title: '変更前',
      start: '2026-10-25',
      allDay: true,
      rrule: 'FREQ=WEEKLY;COUNT=3',
    };
    const target = new Date('2026-11-01T04:00:00Z'); // NY 11/1 0:00（25 時間の日）
    const result = updateEventIn(
      [master],
      master.id,
      { title: '変更後' },
      { occurrenceStart: target, scope: 'this' },
      makeContext({ displayTimeZone: NY }),
    );
    const occurrences = expandEvents({
      events: result,
      range: auditRange,
      displayTimeZone: NY,
      defaultEventMinutes: 60,
    });

    expect(occurrences).toHaveLength(3);
    const changed = occurrences.find((occurrence) => occurrence.event.title === '変更後');
    expect(changed?.start.toISOString()).toBe('2026-11-01T04:00:00.000Z');
    expect(changed?.end.toISOString()).toBe('2026-11-02T05:00:00.000Z');
  });

  it('DST 開始日の this 更新でも終日オカレンスが 1 暦日のまま残る', () => {
    const master: CalendarEvent = {
      id: 'dst-spring-all-day',
      title: '変更前',
      start: '2026-03-01',
      allDay: true,
      rrule: 'FREQ=WEEKLY;COUNT=3',
    };
    const result = updateEventIn(
      [master],
      master.id,
      { title: '変更後' },
      { occurrenceStart: new Date('2026-03-08T05:00:00Z'), scope: 'this' },
      makeContext({ displayTimeZone: NY }),
    );
    const occurrences = expandEvents({
      events: result,
      range: {
        start: new Date('2026-02-28T00:00:00Z'),
        end: new Date('2026-03-20T00:00:00Z'),
      },
      displayTimeZone: NY,
      defaultEventMinutes: 60,
    });

    expect(occurrences).toHaveLength(3);
    const changed = occurrences.find((occurrence) => occurrence.event.title === '変更後');
    expect(changed?.start.toISOString()).toBe('2026-03-08T05:00:00.000Z');
    expect(changed?.end.toISOString()).toBe('2026-03-09T04:00:00.000Z');
  });

  it('明示 end を持つ複数日の終日予定も DST 終了日に同じ暦日数を維持する', () => {
    const master: CalendarEvent = {
      id: 'dst-explicit-end',
      title: '変更前',
      start: '2026-10-25',
      end: '2026-10-27',
      allDay: true,
      rrule: 'FREQ=WEEKLY;COUNT=3',
    };
    const result = updateEventIn(
      [master],
      master.id,
      { title: '変更後' },
      { occurrenceStart: new Date('2026-11-01T04:00:00Z'), scope: 'this' },
      makeContext({ displayTimeZone: NY }),
    );
    const changed = expandEvents({
      events: result,
      range: auditRange,
      displayTimeZone: NY,
      defaultEventMinutes: 60,
    }).find((occurrence) => occurrence.event.title === '変更後');

    expect(changed?.start.toISOString()).toBe('2026-11-01T04:00:00.000Z');
    expect(changed?.end.toISOString()).toBe('2026-11-03T05:00:00.000Z');
  });

  it('DST 終了日の終日オカレンス移動で newEnd を省略しても 1 暦日を維持する', () => {
    const master: CalendarEvent = {
      id: 'dst-move',
      title: '終日',
      start: '2026-10-25',
      allDay: true,
      rrule: 'FREQ=WEEKLY;COUNT=3',
    };
    const result = moveOccurrenceIn(
      [master],
      master.id,
      {
        occurrenceStart: new Date('2026-11-01T04:00:00Z'),
        newStart: new Date('2026-11-03T05:00:00Z'),
        scope: 'this',
      },
      makeContext({ displayTimeZone: NY }),
    );
    const override = result.find((event) => event.recurringEventId === master.id);

    expect(override?.originalStart).toBe('2026-11-01');
    expect(override?.start).toBe('2026-11-03');
    expect(override?.end).toBe('2026-11-04');
  });
});

describe('rdates のみの繰り返しスコープ', () => {
  const master: CalendarEvent = {
    id: 'rdates-only',
    title: '変更前',
    start: '2026-07-01T09:00:00Z',
    end: '2026-07-01T10:00:00Z',
    rdates: ['2026-07-02T09:00:00Z', '2026-07-03T09:00:00Z'],
  };
  const context = makeContext({ displayTimeZone: 'UTC' });
  const range = {
    start: new Date('2026-07-01T00:00:00Z'),
    end: new Date('2026-07-05T00:00:00Z'),
  };

  function expand(events: readonly CalendarEvent[]) {
    return expandEvents({ events, range, displayTimeZone: 'UTC', defaultEventMinutes: 60 });
  }

  it('this 更新は選択した RDATE オカレンスだけを変更する', () => {
    const result = updateEventIn(
      [master],
      master.id,
      { title: '変更後' },
      { occurrenceStart: new Date('2026-07-02T09:00:00Z'), scope: 'this' },
      context,
    );

    expect(expand(result).map((occurrence) => occurrence.event.title)).toEqual([
      '変更前',
      '変更後',
      '変更前',
    ]);
  });

  it('this 削除は選択した RDATE オカレンスだけを除外する', () => {
    const result = deleteEventIn(
      [master],
      master.id,
      { occurrenceStart: new Date('2026-07-02T09:00:00Z'), scope: 'this' },
      context,
    );

    expect(expand(result).map((occurrence) => occurrence.start.toISOString())).toEqual([
      '2026-07-01T09:00:00.000Z',
      '2026-07-03T09:00:00.000Z',
    ]);
  });

  it('thisAndFollowing 更新は RDATE 集合を前後のシリーズへ分割する', () => {
    const result = updateEventIn(
      [master],
      master.id,
      { title: '変更後' },
      { occurrenceStart: new Date('2026-07-02T09:00:00Z'), scope: 'thisAndFollowing' },
      context,
    );

    expect(
      expand(result).map((occurrence) => [occurrence.start.toISOString(), occurrence.event.title]),
    ).toEqual([
      ['2026-07-01T09:00:00.000Z', '変更前'],
      ['2026-07-02T09:00:00.000Z', '変更後'],
      ['2026-07-03T09:00:00.000Z', '変更後'],
    ]);
  });

  it('thisAndFollowing 削除は分割点より前のオカレンスだけを残す', () => {
    const result = deleteEventIn(
      [master],
      master.id,
      { occurrenceStart: new Date('2026-07-02T09:00:00Z'), scope: 'thisAndFollowing' },
      context,
    );

    expect(expand(result).map((occurrence) => occurrence.start.toISOString())).toEqual([
      '2026-07-01T09:00:00.000Z',
    ]);
  });

  it('moveOccurrenceIn は scope を要求し、this で選択した RDATE だけを移動する', () => {
    expect(() =>
      moveOccurrenceIn(
        [master],
        master.id,
        {
          occurrenceStart: new Date('2026-07-02T09:00:00Z'),
          newStart: new Date('2026-07-02T11:00:00Z'),
        },
        context,
      ),
    ).toThrow('scope');

    const result = moveOccurrenceIn(
      [master],
      master.id,
      {
        occurrenceStart: new Date('2026-07-02T09:00:00Z'),
        newStart: new Date('2026-07-02T11:00:00Z'),
        scope: 'this',
      },
      context,
    );
    expect(expand(result).map((occurrence) => occurrence.start.toISOString())).toEqual([
      '2026-07-01T09:00:00.000Z',
      '2026-07-02T11:00:00.000Z',
      '2026-07-03T09:00:00.000Z',
    ]);
  });
});

describe('終日シリーズの分割データ移送', () => {
  const makeAllDayContext = (): MutationContext => makeContext({ displayTimeZone: TOKYO });

  it('RRULE の thisAndFollowing 更新で EXDATE・RDATE・オーバーライドを前後へ振り分ける', () => {
    const master: CalendarEvent = {
      id: 'all-day-rrule-split',
      title: '変更前',
      start: '2026-07-01',
      end: '2026-07-03',
      allDay: true,
      rrule: 'FREQ=DAILY;COUNT=5',
      exdates: ['2026-07-02', '2026-07-04'],
      rdates: ['2026-06-30', '2026-07-06'],
    };
    const beforeOverride: CalendarEvent = {
      id: 'before-override',
      title: '前',
      start: '2026-07-02',
      allDay: true,
      recurringEventId: master.id,
      originalStart: '2026-07-02',
    };
    const afterOverride: CalendarEvent = {
      id: 'after-override',
      title: '後',
      start: '2026-07-04',
      allDay: true,
      recurringEventId: master.id,
      originalStart: '2026-07-04',
    };
    const unrelated: CalendarEvent = {
      id: 'unrelated',
      title: '無関係',
      start: '2026-07-01',
      allDay: true,
    };
    const result = updateEventIn(
      [master, beforeOverride, afterOverride, unrelated],
      master.id,
      { title: '変更後' },
      {
        occurrenceStart: new Date('2026-07-02T15:00:00Z'),
        scope: 'thisAndFollowing',
      },
      makeAllDayContext(),
    );

    const oldMaster = findById(result, master.id);
    const newMaster = findById(result, 'gen-1');
    expect(oldMaster.exdates).toEqual(['2026-07-02']);
    expect(oldMaster.rdates).toEqual(['2026-06-30']);
    expect(newMaster).toMatchObject({
      title: '変更後',
      start: '2026-07-03',
      end: '2026-07-05',
      exdates: ['2026-07-04'],
      rdates: ['2026-07-06'],
    });
    expect(findById(result, beforeOverride.id).recurringEventId).toBe(master.id);
    expect(findById(result, afterOverride.id).recurringEventId).toBe('gen-1');
    expect(findById(result, unrelated.id)).toEqual(unrelated);
  });

  it('日付を動かす thisAndFollowing 更新では、引き継ぐ EXDATE・RDATE・originalStart も同じ日数だけ移る', () => {
    const master: CalendarEvent = {
      id: 'all-day-shift',
      title: '変更前',
      start: '2026-07-01',
      allDay: true,
      rrule: 'FREQ=DAILY;COUNT=5',
      exdates: ['2026-07-04'],
      rdates: ['2026-07-08'],
    };
    const afterOverride: CalendarEvent = {
      id: 'after-override',
      title: '後',
      start: '2026-07-10',
      allDay: true,
      recurringEventId: master.id,
      originalStart: '2026-07-04',
    };
    // 7/3 以降を 2 日後ろ（7/5 開始）へ動かす
    const result = updateEventIn(
      [master, afterOverride],
      master.id,
      { start: '2026-07-05', end: '2026-07-06' },
      { occurrenceStart: new Date('2026-07-02T15:00:00Z'), scope: 'thisAndFollowing' },
      makeAllDayContext(),
    );
    const newMaster = findById(result, 'gen-1');
    // 除外 7/4・臨時回 7/8・置換対象 7/4 は、新シリーズでも同じ回（+2 日）を指す
    expect(newMaster.exdates).toEqual(['2026-07-06']);
    expect(newMaster.rdates).toEqual(['2026-07-10']);
    expect(findById(result, 'after-override').originalStart).toBe('2026-07-06');
  });

  it('分割点が RDATE 由来の終日シリーズで日付を動かしても、元の日にオカレンスが残らない', () => {
    // 毎週水曜（7/1 起点）＋臨時回 7/3(金)。7/3 を「これ以降」で 7/4 へ動かす
    const master: CalendarEvent = {
      id: 'all-day-rdate-split',
      title: '臨時回つき',
      start: '2026-07-01',
      allDay: true,
      rrule: 'FREQ=WEEKLY;COUNT=3',
      rdates: ['2026-07-03'],
    };
    const result = updateEventIn(
      [master],
      master.id,
      { start: '2026-07-04', end: '2026-07-05' },
      { occurrenceStart: new Date('2026-07-02T15:00:00Z'), scope: 'thisAndFollowing' },
      makeAllDayContext(),
    );
    const keys = expandEvents({
      events: result,
      range: { start: new Date('2026-06-25T00:00:00Z'), end: new Date('2026-07-31T00:00:00Z') },
      displayTimeZone: TOKYO,
      defaultEventMinutes: 60,
    }).map((o) => o.start.toISOString());
    // 7/3（東京の終日 = 7/2 15:00Z）は現れず、臨時回は 7/4 へ動く。それより後のルールの
    // オカレンス（7/8・7/15）も 1 日後ろ（7/9・7/16）へ動く
    expect(findById(result, 'gen-1')).toMatchObject({
      start: '2026-07-09',
      end: '2026-07-10',
      rrule: 'FREQ=WEEKLY;COUNT=2',
      rdates: ['2026-07-04'],
    });
    expect(keys).toEqual([
      '2026-06-30T15:00:00.000Z', // 7/1（旧シリーズ）
      '2026-07-03T15:00:00.000Z', // 7/4
      '2026-07-08T15:00:00.000Z', // 7/9
      '2026-07-15T15:00:00.000Z', // 7/16
    ]);
  });

  it('RRULE の thisAndFollowing 削除で分割点以降の付随データだけを除く', () => {
    const master: CalendarEvent = {
      id: 'all-day-rrule-truncate',
      title: '終日',
      start: '2026-07-01',
      allDay: true,
      rrule: 'FREQ=DAILY;COUNT=5',
      exdates: ['2026-07-02', '2026-07-04'],
      rdates: ['2026-06-30', '2026-07-06'],
    };
    const beforeOverride: CalendarEvent = {
      id: 'kept-override',
      title: '前',
      start: '2026-07-02',
      allDay: true,
      recurringEventId: master.id,
      originalStart: '2026-07-02',
    };
    const afterOverride: CalendarEvent = {
      id: 'removed-override',
      title: '後',
      start: '2026-07-04',
      allDay: true,
      recurringEventId: master.id,
      originalStart: '2026-07-04',
    };
    const unrelated: CalendarEvent = {
      id: 'truncate-unrelated',
      title: '無関係',
      start: '2026-07-01',
    };
    const result = deleteEventIn(
      [master, beforeOverride, afterOverride, unrelated],
      master.id,
      {
        occurrenceStart: new Date('2026-07-02T15:00:00Z'),
        scope: 'thisAndFollowing',
      },
      makeAllDayContext(),
    );

    expect(findById(result, master.id).exdates).toEqual(['2026-07-02']);
    expect(findById(result, master.id).rdates).toEqual(['2026-06-30']);
    expect(result.map((event) => event.id)).toEqual([master.id, beforeOverride.id, unrelated.id]);
  });

  it('RRULE の先頭から thisAndFollowing 削除するとマスターとオーバーライドを削除する', () => {
    const master: CalendarEvent = {
      id: 'all-day-delete-first',
      title: '終日',
      start: '2026-07-01',
      allDay: true,
      rrule: 'FREQ=DAILY;COUNT=2',
    };
    const override: CalendarEvent = {
      id: 'first-override',
      title: '変更',
      start: '2026-07-02',
      allDay: true,
      recurringEventId: master.id,
      originalStart: '2026-07-02',
    };
    const unrelated: CalendarEvent = { id: 'first-unrelated', title: '残る', start: '2026-07-01' };

    expect(
      deleteEventIn(
        [master, override, unrelated],
        master.id,
        {
          occurrenceStart: new Date('2026-06-30T15:00:00Z'),
          scope: 'thisAndFollowing',
        },
        makeAllDayContext(),
      ),
    ).toEqual([unrelated]);
  });

  it('終日 RDATE-only の thisAndFollowing 更新で日数と付随データを維持する', () => {
    const master: CalendarEvent = {
      id: 'all-day-rdates-split',
      title: '変更前',
      start: '2026-07-01',
      end: '2026-07-03',
      allDay: true,
      rdates: ['2026-07-03', '2026-07-05'],
      exdates: ['2026-07-02', '2026-07-04'],
    };
    const beforeOverride: CalendarEvent = {
      id: 'rdate-before',
      title: '前',
      start: '2026-07-02',
      allDay: true,
      recurringEventId: master.id,
      originalStart: '2026-07-02',
    };
    const afterOverride: CalendarEvent = {
      id: 'rdate-after',
      title: '後',
      start: '2026-07-05',
      allDay: true,
      recurringEventId: master.id,
      originalStart: new Date('2026-07-04T15:00:00Z'),
    };
    const unrelated: CalendarEvent = {
      id: 'rdate-unrelated',
      title: '無関係',
      start: '2026-07-01',
    };
    const result = updateEventIn(
      [master, beforeOverride, afterOverride, unrelated],
      master.id,
      { title: '変更後' },
      {
        occurrenceStart: new Date('2026-07-02T15:00:00Z'),
        scope: 'thisAndFollowing',
      },
      makeAllDayContext(),
    );

    expect(findById(result, master.id)).toMatchObject({
      exdates: ['2026-07-02'],
    });
    expect(findById(result, master.id).rdates).toBeUndefined();
    expect(findById(result, 'gen-1')).toMatchObject({
      title: '変更後',
      start: '2026-07-03',
      end: '2026-07-05',
      exdates: ['2026-07-04'],
      rdates: ['2026-07-05'],
    });
    expect(findById(result, beforeOverride.id).recurringEventId).toBe(master.id);
    expect(findById(result, afterOverride.id).recurringEventId).toBe('gen-1');
    expect(findById(result, unrelated.id)).toEqual(unrelated);
  });

  it('終日 RDATE-only の thisAndFollowing 削除で分割点より前だけを残す', () => {
    const master: CalendarEvent = {
      id: 'all-day-rdates-truncate',
      title: '終日',
      start: '2026-07-01',
      allDay: true,
      rdates: ['2026-07-03', '2026-07-05'],
      exdates: ['2026-07-02', '2026-07-04'],
    };
    const beforeOverride: CalendarEvent = {
      id: 'rdate-kept',
      title: '前',
      start: '2026-07-02',
      allDay: true,
      recurringEventId: master.id,
      originalStart: '2026-07-02',
    };
    const afterOverride: CalendarEvent = {
      id: 'rdate-removed',
      title: '後',
      start: '2026-07-05',
      allDay: true,
      recurringEventId: master.id,
      originalStart: '2026-07-05',
    };
    const unrelated: CalendarEvent = {
      id: 'rdate-truncate-unrelated',
      title: '残る',
      start: '2026-07-01',
    };
    const result = deleteEventIn(
      [master, beforeOverride, afterOverride, unrelated],
      master.id,
      {
        occurrenceStart: new Date('2026-07-02T15:00:00Z'),
        scope: 'thisAndFollowing',
      },
      makeAllDayContext(),
    );

    expect(findById(result, master.id).exdates).toEqual(['2026-07-02']);
    expect(findById(result, master.id).rdates).toBeUndefined();
    expect(result.map((event) => event.id)).toEqual([master.id, beforeOverride.id, unrelated.id]);
  });

  it('終日 RDATE-only の先頭から thisAndFollowing 削除すると関連イベントを全削除する', () => {
    const master: CalendarEvent = {
      id: 'all-day-rdates-first',
      title: '終日',
      start: '2026-07-01',
      allDay: true,
      rdates: ['2026-07-03'],
    };
    const override: CalendarEvent = {
      id: 'rdates-first-override',
      title: '変更',
      start: '2026-07-03',
      allDay: true,
      recurringEventId: master.id,
      originalStart: '2026-07-03',
    };

    expect(
      deleteEventIn(
        [master, override],
        master.id,
        {
          occurrenceStart: new Date('2026-06-30T15:00:00Z'),
          scope: 'thisAndFollowing',
        },
        makeAllDayContext(),
      ),
    ).toEqual([]);
  });

  it('既存終日オーバーライドは originalStart の Date・文字列・欠落を照合できる', () => {
    const master: CalendarEvent = {
      id: 'anchor-master',
      title: '終日',
      start: '2026-07-01',
      allDay: true,
      rrule: 'FREQ=DAILY;COUNT=4',
    };
    const cases: readonly CalendarEvent[] = [
      {
        id: 'anchor-date',
        title: 'Date',
        start: '2026-07-02',
        allDay: true,
        recurringEventId: master.id,
        originalStart: new Date('2026-07-01T15:00:00Z'),
      },
      {
        id: 'anchor-string',
        title: '文字列',
        start: '2026-07-03',
        allDay: true,
        recurringEventId: master.id,
        originalStart: '2026-07-03',
      },
      {
        id: 'anchor-start',
        title: 'start',
        start: '2026-07-04',
        allDay: true,
        recurringEventId: master.id,
      },
    ];

    for (const [index, override] of cases.entries()) {
      const day = index + 2;
      const result = updateEventIn(
        [master, ...cases],
        master.id,
        { title: `更新${day}` },
        {
          occurrenceStart: new Date(`2026-07-0${day - 1}T15:00:00Z`),
          scope: 'this',
        },
        makeAllDayContext(),
      );
      expect(findById(result, override.id).title).toBe(`更新${day}`);
    }
  });
});

describe('不変性: 入力配列・入力イベントオブジェクトを変更しない', () => {
  it('createEventIn は入力を変更しない', () => {
    const events = [makeMaster(), makeOverride()];
    const before = structuredClone(events);
    createEventIn(
      events,
      { title: '追加', start: new Date('2026-07-01T05:00:00Z') },
      makeContext(),
    );
    expect(events).toEqual(before);
  });

  it("updateEventIn（'this' でのオーバーライド作成）は入力を変更しない", () => {
    const events = [makeMaster()];
    const before = structuredClone(events);
    updateEventIn(
      events,
      'master-1',
      { title: '変更' },
      { occurrenceStart: new Date('2026-07-03T00:00:00Z'), scope: 'this' },
      makeContext(),
    );
    expect(events).toEqual(before);
  });

  it("updateEventIn（'thisAndFollowing' での分割）は入力を変更しない", () => {
    const events = [
      makeMaster({ exdates: [new Date('2026-07-05T00:00:00Z')] }),
      makeOverride({ id: 'ov-5', originalStart: new Date('2026-07-06T00:00:00Z') }),
    ];
    const before = structuredClone(events);
    updateEventIn(
      events,
      'master-1',
      { title: '変更' },
      { occurrenceStart: new Date('2026-07-04T00:00:00Z'), scope: 'thisAndFollowing' },
      makeContext(),
    );
    expect(events).toEqual(before);
  });

  it("deleteEventIn（'this' での EXDATE 追加・オーバーライド除去）は入力を変更しない", () => {
    const events = [makeMaster({ exdates: [new Date('2026-07-02T00:00:00Z')] }), makeOverride()];
    const before = structuredClone(events);
    deleteEventIn(
      events,
      'ov-3',
      { occurrenceStart: new Date('2026-07-03T02:00:00Z'), scope: 'this' },
      makeContext(),
    );
    expect(events).toEqual(before);
  });

  it('moveOccurrenceIn は入力を変更しない', () => {
    const events = [makeMaster()];
    const before = structuredClone(events);
    moveOccurrenceIn(
      events,
      'master-1',
      {
        occurrenceStart: new Date('2026-07-03T00:00:00Z'),
        newStart: new Date('2026-07-03T06:00:00Z'),
        scope: 'this',
      },
      makeContext(),
    );
    expect(events).toEqual(before);
  });
});

describe('before/after スナップショット（undo 基盤）', () => {
  /** イベント配列を id をキーにした Record に変換する（順序に依存しない比較のため）。 */
  function byId(events: readonly CalendarEvent[]): Record<string, CalendarEvent> {
    return Object.fromEntries(events.map((event) => [event.id, event]));
  }

  /**
   * 変更後のイベント配列と changes から、変更前の状態（id → イベント）を復元する。
   * 新規作成されたイベント（`before` なし）は復元後の状態に含めない。
   */
  function reconstructBefore(
    after: readonly CalendarEvent[],
    changes: readonly EventChangeEntry[],
  ): Record<string, CalendarEvent> {
    const map = byId(after);
    for (const change of changes) {
      if (change.after !== undefined) {
        delete map[change.after.id];
      }
    }
    for (const change of changes) {
      if (change.before !== undefined) {
        map[change.before.id] = change.before;
      }
    }
    return map;
  }

  /**
   * 変更前のイベント配列と changes から、変更後の状態（id → イベント）を復元する。
   * 削除されたイベント（`after` なし）は復元後の状態に含めない。
   */
  function reconstructAfter(
    before: readonly CalendarEvent[],
    changes: readonly EventChangeEntry[],
  ): Record<string, CalendarEvent> {
    const map = byId(before);
    for (const change of changes) {
      if (change.before !== undefined && change.after === undefined) {
        delete map[change.before.id];
      }
    }
    for (const change of changes) {
      if (change.after !== undefined) {
        map[change.after.id] = change.after;
      }
    }
    return map;
  }

  describe('updateEventInWithChanges: 単発イベントの移動', () => {
    it('before/after 1 件のみが含まれ、双方向に状態を完全に復元できる', () => {
      const single: CalendarEvent = {
        id: 'single-1',
        title: '歯医者',
        start: new Date('2026-07-01T05:00:00Z'),
        end: new Date('2026-07-01T06:00:00Z'),
      };
      const result = updateEventInWithChanges(
        [single],
        'single-1',
        { start: new Date('2026-07-02T05:00:00Z'), end: new Date('2026-07-02T06:00:00Z') },
        undefined,
        makeContext(),
      );
      expect(result.changes).toEqual([
        { before: single, after: findById(result.events, 'single-1'), index: 0 },
      ]);
      expect(reconstructAfter([single], result.changes)).toEqual(byId(result.events));
      expect(reconstructBefore(result.events, result.changes)).toEqual(byId([single]));
    });
  });

  describe("updateEventInWithChanges: scope 'this'（オーバーライド作成）", () => {
    it('作成されたオーバーライドのみが changes に含まれ（before なし）、マスターは含まれない', () => {
      const master = makeMaster();
      const occurrenceStart = new Date('2026-07-03T00:00:00Z');
      const result = updateEventInWithChanges(
        [master],
        'master-1',
        { title: '臨時' },
        { occurrenceStart, scope: 'this' },
        makeContext(),
      );
      // 新規作成のみのエントリの index は変更後の一覧内での位置（[master, gen-1] の 1）
      expect(result.changes).toEqual([{ after: findById(result.events, 'gen-1'), index: 1 }]);
      expect(reconstructAfter([master], result.changes)).toEqual(byId(result.events));
      expect(reconstructBefore(result.events, result.changes)).toEqual(byId([master]));
    });
  });

  describe("updateEventInWithChanges: scope 'thisAndFollowing'（シリーズ分割）", () => {
    it('旧マスター（変更）・新シリーズ（作成）・分割点以降のオーバーライド（付け替え）が漏れなく changes に含まれる', () => {
      const beforeSplit = makeOverride({
        id: 'ov-2',
        start: new Date('2026-07-02T02:00:00Z'),
        end: new Date('2026-07-02T03:00:00Z'),
        originalStart: new Date('2026-07-02T00:00:00Z'),
      });
      const afterSplit = makeOverride({
        id: 'ov-5',
        start: new Date('2026-07-05T02:00:00Z'),
        end: new Date('2026-07-05T03:00:00Z'),
        originalStart: new Date('2026-07-05T00:00:00Z'),
      });
      const master = makeMaster();
      const events = [master, beforeSplit, afterSplit];
      const splitPoint = new Date('2026-07-04T00:00:00Z');
      const result = updateEventInWithChanges(
        events,
        'master-1',
        { title: '新シリーズ' },
        { occurrenceStart: splitPoint, scope: 'thisAndFollowing' },
        makeContext(),
      );

      // 旧マスター（変更）・新シリーズ（作成）・ov-5（recurringEventId 付け替え）の 3 件のみ
      expect(result.changes).toHaveLength(3);
      const byChangeId = (id: string) =>
        result.changes.find((change) => (change.before ?? change.after)?.id === id);
      // before があるエントリの index は元の配列（[master, ov-2, ov-5]）内での位置
      expect(byChangeId('master-1')).toEqual({
        before: master,
        after: findById(result.events, 'master-1'),
        index: 0,
      });
      // 新規作成のみのエントリの index は変更後の配列（[master-1, ov-2, ov-5, gen-1]）内での位置
      expect(byChangeId('gen-1')).toEqual({ after: findById(result.events, 'gen-1'), index: 3 });
      expect(byChangeId('ov-5')).toEqual({
        before: afterSplit,
        after: findById(result.events, 'ov-5'),
        index: 2,
      });
      // 分割点より前の ov-2 は付け替えの対象外なので changes に含まれない
      expect(byChangeId('ov-2')).toBeUndefined();

      expect(reconstructAfter(events, result.changes)).toEqual(byId(result.events));
      expect(reconstructBefore(result.events, result.changes)).toEqual(byId(events));
    });
  });

  describe("updateEventInWithChanges: scope 'all'", () => {
    it('マスターの before/after のみが changes に含まれ、既存のオーバーライドは含まれない', () => {
      const master = makeMaster();
      const override = makeOverride();
      const events = [master, override];
      const result = updateEventInWithChanges(
        events,
        'master-1',
        { title: '全体変更' },
        { occurrenceStart: new Date('2026-07-03T00:00:00Z'), scope: 'all' },
        makeContext(),
      );
      expect(result.changes).toEqual([
        { before: master, after: findById(result.events, 'master-1'), index: 0 },
      ]);
      expect(reconstructAfter(events, result.changes)).toEqual(byId(result.events));
      expect(reconstructBefore(result.events, result.changes)).toEqual(byId(events));
    });
  });

  describe('deleteEventInWithChanges: 単発イベント', () => {
    it('削除されたイベントのみが before のみで changes に含まれる', () => {
      const single: CalendarEvent = {
        id: 'single-1',
        title: '歯医者',
        start: new Date('2026-07-01T05:00:00Z'),
      };
      const result = deleteEventInWithChanges([single], 'single-1', undefined, makeContext());
      expect(result.changes).toEqual([{ before: single, index: 0 }]);
      expect(reconstructAfter([single], result.changes)).toEqual(byId(result.events));
      expect(reconstructBefore(result.events, result.changes)).toEqual(byId([single]));
    });
  });

  describe("deleteEventInWithChanges: scope 'this'", () => {
    it('未オーバーライドのオカレンス削除は、マスターの before/after（EXDATE 追加）のみが changes に含まれる', () => {
      const master = makeMaster();
      const occ = new Date('2026-07-05T00:00:00Z');
      const result = deleteEventInWithChanges(
        [master],
        'master-1',
        { occurrenceStart: occ, scope: 'this' },
        makeContext(),
      );
      expect(result.changes).toEqual([
        { before: master, after: findById(result.events, 'master-1'), index: 0 },
      ]);
      expect(reconstructAfter([master], result.changes)).toEqual(byId(result.events));
      expect(reconstructBefore(result.events, result.changes)).toEqual(byId([master]));
    });

    it('オーバーライド済みのオカレンス削除は、オーバーライド除去（before のみ）とマスターの EXDATE 追加（before/after）の 2 件が changes に含まれる', () => {
      const master = makeMaster();
      const override = makeOverride();
      const events = [master, override];
      const result = deleteEventInWithChanges(
        events,
        'ov-3',
        { occurrenceStart: new Date('2026-07-03T02:00:00Z'), scope: 'this' },
        makeContext(),
      );
      expect(result.changes).toHaveLength(2);
      const byChangeId = (id: string) =>
        result.changes.find((change) => (change.before ?? change.after)?.id === id);
      // index は元の配列（[master, override]）内での位置
      expect(byChangeId('ov-3')).toEqual({ before: override, index: 1 });
      expect(byChangeId('master-1')).toEqual({
        before: master,
        after: findById(result.events, 'master-1'),
        index: 0,
      });
      expect(reconstructAfter(events, result.changes)).toEqual(byId(result.events));
      expect(reconstructBefore(result.events, result.changes)).toEqual(byId(events));
    });
  });

  describe("deleteEventInWithChanges: scope 'thisAndFollowing'", () => {
    it('マスターの打ち切り（before/after）と分割点以降のオーバーライド除去（before のみ）が漏れなく changes に含まれる', () => {
      const master = makeMaster();
      const atBoundary = makeOverride({
        id: 'ov-4',
        start: new Date('2026-07-04T02:00:00Z'),
        originalStart: new Date('2026-07-04T00:00:00Z'),
      });
      const beforeBoundary = makeOverride({
        id: 'ov-2',
        start: new Date('2026-07-02T02:00:00Z'),
        originalStart: new Date('2026-07-02T00:00:00Z'),
      });
      const events = [master, atBoundary, beforeBoundary];
      const result = deleteEventInWithChanges(
        events,
        'master-1',
        { occurrenceStart: new Date('2026-07-04T00:00:00Z'), scope: 'thisAndFollowing' },
        makeContext(),
      );
      expect(result.changes).toHaveLength(2);
      const byChangeId = (id: string) =>
        result.changes.find((change) => (change.before ?? change.after)?.id === id);
      // index は元の配列（[master, atBoundary, beforeBoundary]）内での位置
      expect(byChangeId('master-1')).toEqual({
        before: master,
        after: findById(result.events, 'master-1'),
        index: 0,
      });
      expect(byChangeId('ov-4')).toEqual({ before: atBoundary, index: 1 });
      // 分割点より前の ov-2 は変更されないので changes に含まれない
      expect(byChangeId('ov-2')).toBeUndefined();
      expect(reconstructAfter(events, result.changes)).toEqual(byId(result.events));
      expect(reconstructBefore(result.events, result.changes)).toEqual(byId(events));
    });
  });

  describe("deleteEventInWithChanges: scope 'all'", () => {
    it('マスターとそれを参照するすべてのオーバーライドが before のみで changes に含まれる', () => {
      const master = makeMaster();
      const override = makeOverride();
      const events = [master, override];
      const result = deleteEventInWithChanges(
        events,
        'master-1',
        { occurrenceStart: new Date('2026-07-05T00:00:00Z'), scope: 'all' },
        makeContext(),
      );
      expect(result.events).toEqual([]);
      expect(result.changes).toHaveLength(2);
      const byChangeId = (id: string) =>
        result.changes.find((change) => (change.before ?? change.after)?.id === id);
      // index は元の配列（[master, override]）内での位置
      expect(byChangeId('master-1')).toEqual({ before: master, index: 0 });
      expect(byChangeId('ov-3')).toEqual({ before: override, index: 1 });
      expect(reconstructAfter(events, result.changes)).toEqual(byId(result.events));
      expect(reconstructBefore(result.events, result.changes)).toEqual(byId(events));
    });
  });

  describe('moveOccurrenceInWithChanges', () => {
    it("繰り返しの 'this' 移動でオーバーライドが作成され、changes にはオーバーライドのみ（before なし）が含まれる", () => {
      const master = makeMaster();
      const occ = new Date('2026-07-03T00:00:00Z');
      const result = moveOccurrenceInWithChanges(
        [master],
        'master-1',
        { occurrenceStart: occ, newStart: new Date('2026-07-03T06:00:00Z'), scope: 'this' },
        makeContext(),
      );
      // 新規作成のみのエントリの index は変更後の一覧内での位置（[master, gen-1] の 1）
      expect(result.changes).toEqual([{ after: findById(result.events, 'gen-1'), index: 1 }]);
      expect(reconstructAfter([master], result.changes)).toEqual(byId(result.events));
      expect(reconstructBefore(result.events, result.changes)).toEqual(byId([master]));
    });
  });

  describe('updateEventInWithChanges: 値として無変化のパッチ', () => {
    it('空パッチ（{}）を適用しても changes は空になる（applyPatch が新しい参照を返しても値は同一）', () => {
      const single: CalendarEvent = {
        id: 'single-1',
        title: '歯医者',
        start: new Date('2026-07-01T05:00:00Z'),
        end: new Date('2026-07-01T06:00:00Z'),
      };
      const result = updateEventInWithChanges([single], 'single-1', {}, undefined, makeContext());
      expect(result.changes).toEqual([]);
    });

    it('既存の値と同じ値を明示的に指定したパッチでも changes は空になる（extendedProps・exdates 等の構造比較を含む）', () => {
      const master = makeMaster({ exdates: [new Date('2026-07-05T00:00:00Z')] });
      const result = updateEventInWithChanges(
        [master],
        'master-1',
        {
          title: master.title,
          color: master.color,
          // 同じ内容だが別参照の Date / 配列 / オブジェクトを明示的に指定する
          exdates: [new Date('2026-07-05T00:00:00Z')],
          extendedProps: { team: 'dev' },
        },
        undefined,
        makeContext(),
      );
      expect(result.changes).toEqual([]);
    });

    it('exdates が同じ集合で並び順だけ異なるパッチは「無変化」と判定され changes は空になる', () => {
      const master = makeMaster({
        exdates: [new Date('2026-07-05T00:00:00Z'), new Date('2026-07-12T00:00:00Z')],
      });
      const result = updateEventInWithChanges(
        [master],
        'master-1',
        // 同じ 2 日付を逆順で指定する（exdates は概念上は日付の集合であり、順序に意味はない）
        { exdates: [new Date('2026-07-12T00:00:00Z'), new Date('2026-07-05T00:00:00Z')] },
        undefined,
        makeContext(),
      );
      expect(result.changes).toEqual([]);
    });

    it('rdates が同じ集合で並び順だけ異なるパッチも「無変化」と判定される', () => {
      const master = makeMaster({
        rdates: [new Date('2026-07-06T00:00:00Z'), new Date('2026-07-13T00:00:00Z')],
      });
      const result = updateEventInWithChanges(
        [master],
        'master-1',
        { rdates: [new Date('2026-07-13T00:00:00Z'), new Date('2026-07-06T00:00:00Z')] },
        undefined,
        makeContext(),
      );
      expect(result.changes).toEqual([]);
    });

    it('exdates の集合として実際に異なるパッチは changes に含まれる', () => {
      const master = makeMaster({ exdates: [new Date('2026-07-05T00:00:00Z')] });
      const result = updateEventInWithChanges(
        [master],
        'master-1',
        { exdates: [new Date('2026-07-19T00:00:00Z')] },
        undefined,
        makeContext(),
      );
      expect(result.changes).toHaveLength(1);
    });

    it('実際に値が変わるフィールドが 1 つでもあれば、通常どおり changes に含まれる', () => {
      const master = makeMaster();
      const result = updateEventInWithChanges(
        [master],
        'master-1',
        { title: master.title, color: '#000000' },
        undefined,
        makeContext(),
      );
      expect(result.changes).toEqual([
        { before: master, after: findById(result.events, 'master-1'), index: 0 },
      ]);
    });
  });
});

describe('applyEventChangeEntries', () => {
  /** テスト用の最小イベント。 */
  function ev(id: string, overrides: Partial<CalendarEvent> = {}): CalendarEvent {
    return {
      id,
      title: `イベント${id}`,
      start: new Date('2026-07-01T00:00:00Z'),
      ...overrides,
    };
  }

  it("'before' 方向で after のみ（作成）のエントリを適用すると対象 id を削除する", () => {
    const created = ev('a');
    const events = [ev('x'), created];
    const result = applyEventChangeEntries(events, [{ after: created }], 'before');
    expect(result.map((event) => event.id)).toEqual(['x']);
  });

  it("'before' 方向で before のみ（削除）のエントリを適用すると対象 id を before の内容で復元する", () => {
    const deleted = ev('a', { title: '元のタイトル' });
    const events = [ev('x')];
    const result = applyEventChangeEntries(events, [{ before: deleted }], 'before');
    expect(result).toHaveLength(2);
    expect(result).toContainEqual(deleted);
  });

  it("'before' 方向で before/after 両方（更新）のエントリを適用すると before の内容に戻す", () => {
    const before = ev('a', { title: '変更前' });
    const after = ev('a', { title: '変更後' });
    const result = applyEventChangeEntries([after], [{ before, after }], 'before');
    expect(result).toEqual([before]);
  });

  it("'after' 方向では 3 パターンが対称に動作する（作成の再現・削除の再現・after への変更）", () => {
    // 作成の再現: before なし・after ありのエントリを 'after' で適用すると作成される
    const created = ev('a');
    expect(applyEventChangeEntries([], [{ after: created }], 'after')).toEqual([created]);

    // 削除の再現: before あり・after なしのエントリを 'after' で適用すると削除される
    const deleted = ev('b');
    expect(applyEventChangeEntries([deleted], [{ before: deleted }], 'after')).toEqual([]);

    // 変更の適用: before/after 両方のエントリを 'after' で適用すると after の内容になる
    const changeBefore = ev('c', { title: '変更前' });
    const changeAfter = ev('c', { title: '変更後' });
    expect(
      applyEventChangeEntries(
        [changeBefore],
        [{ before: changeBefore, after: changeAfter }],
        'after',
      ),
    ).toEqual([changeAfter]);
  });

  it("ドリフト検出: 'before' 適用時、期待する現在値（after）に対応する id が現在の一覧に存在しない場合はそのエントリをスキップし、他のイベントには影響しない", () => {
    // id 'a' は外部要因で既に一覧から消えている想定（期待する現在値 after が存在しない）
    const missingBefore = ev('a', { title: 'a-変更前' });
    const missingAfter = ev('a', { title: 'a-変更後' });
    const presentBefore = ev('b', { title: 'b-変更前' });
    const presentAfter = ev('b', { title: 'b-変更後' });
    const events = [presentAfter];

    const result = applyEventChangeEntries(
      events,
      [
        { before: missingBefore, after: missingAfter },
        { before: presentBefore, after: presentAfter },
      ],
      'before',
    );

    // id 'a' のエントリはスキップされ、events に存在しないまま（誤って作成されない）
    expect(result.some((event) => event.id === 'a')).toBe(false);
    // id 'b' のエントリは正しく before の内容に戻る
    expect(result).toEqual([presentBefore]);
  });

  it("ドリフト検出: 'before' 適用時、削除の取り消し（before のみ）のエントリで、本来存在しないはずの id が別内容で既に存在する場合は上書きせずスキップする", () => {
    const originalDeleted = ev('a', { title: '元のタイトル' });
    // id 'a' が外部要因で別内容として再利用されている想定（想定外に存在している）
    const unexpectedCurrent = ev('a', { title: '別内容（外部要因で再利用された id）' });

    const result = applyEventChangeEntries(
      [unexpectedCurrent],
      [{ before: originalDeleted }],
      'before',
    );

    // 復元（上書き）されず、現在の内容がそのまま残る
    expect(result).toEqual([unexpectedCurrent]);
  });

  it("複数エントリ（3 件以上）を一括で 'before' 方向に適用すると影響を受けた全イベントが一括で元に戻る", () => {
    const changes: EventChangeEntry[] = [
      { before: ev('a', { title: 'a-変更前' }), after: ev('a', { title: 'a-変更後' }) },
      { after: ev('b', { title: 'b-新規' }) },
      { before: ev('c', { title: 'c-削除前' }) },
    ];
    const events = [
      ev('a', { title: 'a-変更後' }),
      ev('b', { title: 'b-新規' }),
      ev('z', { title: '無関係' }),
    ];

    const result = applyEventChangeEntries(events, changes, 'before');
    const byId = new Map(result.map((event) => [event.id, event]));

    expect(byId.get('a')?.title).toBe('a-変更前');
    expect(byId.has('b')).toBe(false);
    expect(byId.get('c')?.title).toBe('c-削除前');
    expect(byId.get('z')?.title).toBe('無関係');
  });

  it('入力の events 配列・各 CalendarEvent オブジェクトを変更しない（参照比較で確認）', () => {
    const untouched = ev('z');
    const changedAfter = ev('a', { title: '変更後' });
    const events = [untouched, changedAfter];
    const before = structuredClone(events);

    applyEventChangeEntries(
      events,
      [{ before: ev('a', { title: '変更前' }), after: changedAfter }],
      'before',
    );

    expect(events).toEqual(before);
    expect(events[0]).toBe(untouched);
    expect(events[1]).toBe(changedAfter);
  });

  describe('index による挿入位置の復元', () => {
    it("削除の取り消し（'before' 方向）は index の位置（元の配列内での位置）に復元する", () => {
      const a = ev('a');
      const b = ev('b', { title: '元のタイトル' });
      const c = ev('c');
      // [a, b, c] から b（index 1）を削除した後の一覧が [a, c] という想定
      const result = applyEventChangeEntries([a, c], [{ before: b, index: 1 }], 'before');
      expect(result).toEqual([a, b, c]);
    });

    it('先頭・末尾の削除も、それぞれ index 0・末尾へ復元する', () => {
      const a = ev('a');
      const b = ev('b');
      const c = ev('c');
      expect(applyEventChangeEntries([b, c], [{ before: a, index: 0 }], 'before')).toEqual([
        a,
        b,
        c,
      ]);
      expect(applyEventChangeEntries([a, b], [{ before: c, index: 2 }], 'before')).toEqual([
        a,
        b,
        c,
      ]);
    });

    it('複数の削除（シリーズ分割相当）を index 昇順に処理し、元の並び順を安定して復元する', () => {
      const a = ev('a');
      const b = ev('b');
      const c = ev('c');
      const d = ev('d');
      // [a, b, c, d] から b（index 1）・c（index 2）をまとめて削除した想定。
      // changes の記載順序を意図的に入れ替えても、index 昇順で処理されるため結果は変わらない
      const result = applyEventChangeEntries(
        [a, d],
        [
          { before: c, index: 2 },
          { before: b, index: 1 },
        ],
        'before',
      );
      expect(result).toEqual([a, b, c, d]);
    });

    it("作成のやり直し（'after' 方向）も index の位置（変更後の配列内での位置）に復元する", () => {
      const a = ev('a');
      const b = ev('b');
      const c = ev('c');
      // [a, b, c] で b（index 1）が新規作成されたエントリの再現
      const result = applyEventChangeEntries([a, c], [{ after: b, index: 1 }], 'after');
      expect(result).toEqual([a, b, c]);
    });

    it('index を省略した挿入エントリは末尾に追加される（後方互換）', () => {
      const a = ev('a');
      const b = ev('b');
      expect(applyEventChangeEntries([a], [{ after: b }], 'after')).toEqual([a, b]);
    });

    it('index が現在の要素数以上の場合は末尾にクランプされる', () => {
      const a = ev('a');
      const b = ev('b');
      const result = applyEventChangeEntries([a], [{ before: b, index: 99 }], 'before');
      expect(result).toEqual([a, b]);
    });

    it('既存 id への書き込み（更新）は index の指定にかかわらず元の位置を維持する', () => {
      const a = ev('a', { title: '変更前' });
      const b = ev('b');
      const updatedA = ev('a', { title: '変更後' });
      const result = applyEventChangeEntries(
        [a, b],
        [{ before: a, after: updatedA, index: 99 }],
        'after',
      );
      expect(result).toEqual([updatedA, b]);
    });
  });
});

describe('applyEventChangeEntriesWithApplied', () => {
  /** テスト用の最小イベント。 */
  function ev(id: string, overrides: Partial<CalendarEvent> = {}): CalendarEvent {
    return {
      id,
      title: `イベント${id}`,
      start: new Date('2026-07-01T00:00:00Z'),
      ...overrides,
    };
  }

  it('全エントリが適用された場合、applied に changes と同じ内容が含まれ、events は applyEventChangeEntries と同じ結果になる', () => {
    const before = ev('a', { title: '変更前' });
    const after = ev('a', { title: '変更後' });
    const changes: EventChangeEntry[] = [{ before, after }];
    const result = applyEventChangeEntriesWithApplied([after], changes, 'before');
    expect(result.applied).toEqual(changes);
    expect(result.events).toEqual(applyEventChangeEntries([after], changes, 'before'));
  });

  it('一部エントリがドリフトによりスキップされた場合、applied には適用できたエントリのみが含まれる', () => {
    const missingBefore = ev('a', { title: 'a-変更前' });
    const missingAfter = ev('a', { title: 'a-変更後' });
    const presentBefore = ev('b', { title: 'b-変更前' });
    const presentAfter = ev('b', { title: 'b-変更後' });
    const changes: EventChangeEntry[] = [
      { before: missingBefore, after: missingAfter },
      { before: presentBefore, after: presentAfter },
    ];

    const result = applyEventChangeEntriesWithApplied([presentAfter], changes, 'before');

    expect(result.applied).toEqual([{ before: presentBefore, after: presentAfter }]);
    expect(result.events).toEqual([presentBefore]);
  });

  it('全エントリがドリフトによりスキップされた場合、applied は空配列になり events は変化しない', () => {
    const missingBefore = ev('a', { title: 'a-変更前' });
    const missingAfter = ev('a', { title: 'a-変更後' });
    const events = [ev('z')];

    const result = applyEventChangeEntriesWithApplied(
      events,
      [{ before: missingBefore, after: missingAfter }],
      'before',
    );

    expect(result.applied).toEqual([]);
    expect(result.events).toEqual(events);
  });

  it('削除を適用したエントリの applied には、記録時の index ではなく削除直前の実際の位置が入る（部分ドリフト後の逆適用で並び順を復元するため）', () => {
    const a = ev('a');
    const b = ev('b');
    // 記録時は [a, b, c] だったが、外部同期で a が消えて [b, c] になっている想定。
    // b の記録時 index は 1 だが、削除直前の実際の位置は 0
    const changes: EventChangeEntry[] = [
      { after: a, index: 0 },
      { after: b, index: 1 },
    ];

    const result = applyEventChangeEntriesWithApplied([b, ev('c')], changes, 'before');

    expect(result.events).toEqual([ev('c')]);
    expect(result.applied).toEqual([{ after: b, index: 0 }]);
  });

  it('挿入を適用したエントリの applied には、記録時の index ではなく挿入後の実際の位置が入る（クランプされた場合の往復を安定させるため）', () => {
    const b = ev('b');
    // 記録時 index 5 は現在の要素数を超えるため末尾（位置 1）へクランプされる
    const result = applyEventChangeEntriesWithApplied([ev('c')], [{ after: b, index: 5 }], 'after');

    expect(result.events).toEqual([ev('c'), b]);
    expect(result.applied).toEqual([{ after: b, index: 1 }]);
  });
});

describe('buildOccurrenceCopy', () => {
  it('単発イベントのコピーは id を持たず、他のフィールドをそのまま引き継ぐ（元イベントは変更しない）', () => {
    const single: CalendarEvent = {
      id: 'single-1',
      title: '打ち合わせ',
      start: new Date('2026-07-01T05:00:00Z'),
      end: new Date('2026-07-01T06:00:00Z'),
      timeZone: TOKYO,
      color: '#ef4444',
      location: '会議室B',
      description: '単発の予定',
      resourceId: 'room-a',
      extendedProps: { team: 'sales' },
    };
    const events = [single];
    const copy = buildOccurrenceCopy(events, 'single-1', {}, makeContext());
    expect(copy).toEqual({
      title: '打ち合わせ',
      start: new Date('2026-07-01T05:00:00Z'),
      end: new Date('2026-07-01T06:00:00Z'),
      timeZone: TOKYO,
      color: '#ef4444',
      location: '会議室B',
      description: '単発の予定',
      resourceId: 'room-a',
      extendedProps: { team: 'sales' },
    });
    expect('id' in copy).toBe(false);
    expect(events[0]).toEqual(single); // 純粋関数（入力は変更しない）
  });

  it('繰り返しマスター + occurrenceStart のコピーは、当該オカレンスを単発化する（rrule を引き継がない）', () => {
    const copy = buildOccurrenceCopy(
      [makeMaster()],
      'master-1',
      { occurrenceStart: new Date('2026-07-03T00:00:00Z') },
      makeContext(),
    );
    // 7/3 のオカレンスの絶対時刻に配置され、繰り返し関連フィールドを持たない
    expect(copy.start).toEqual(new Date('2026-07-03T00:00:00Z'));
    expect(copy.end).toEqual(new Date('2026-07-03T01:00:00Z'));
    expect(copy.title).toBe('朝会');
    expect(copy.color).toBe('#3b82f6');
    expect('rrule' in copy).toBe(false);
    expect('recurringEventId' in copy).toBe(false);
    expect('originalStart' in copy).toBe(false);
    expect('id' in copy).toBe(false);
  });

  it('exdates / rdates を持つマスターのコピーにも exdates / rdates は引き継がれない', () => {
    const master = makeMaster({
      exdates: [new Date('2026-07-02T00:00:00Z')],
      rdates: [new Date('2026-07-20T00:00:00Z')],
    });
    const copy = buildOccurrenceCopy(
      [master],
      'master-1',
      { occurrenceStart: new Date('2026-07-03T00:00:00Z') },
      makeContext(),
    );
    expect('exdates' in copy).toBe(false);
    expect('rdates' in copy).toBe(false);
  });

  it('オーバーライドの id のコピーは recurringEventId / originalStart を持たない単発コピーになる', () => {
    const copy = buildOccurrenceCopy([makeMaster(), makeOverride()], 'ov-3', {}, makeContext());
    expect(copy.title).toBe('朝会（変更済み）');
    expect(copy.start).toEqual(new Date('2026-07-03T02:00:00Z')); // 移動済みの現在位置
    expect(copy.end).toEqual(new Date('2026-07-03T03:00:00Z'));
    expect('recurringEventId' in copy).toBe(false);
    expect('originalStart' in copy).toBe(false);
    expect('id' in copy).toBe(false);
  });

  it('マスターの id + オーバーライド済みオカレンスの occurrenceStart は、オーバーライドの内容をコピーする', () => {
    const copy = buildOccurrenceCopy(
      [makeMaster(), makeOverride()],
      'master-1',
      { occurrenceStart: new Date('2026-07-03T00:00:00Z') }, // 本来の開始（originalStart）
      makeContext(),
    );
    expect(copy.title).toBe('朝会（変更済み）');
    expect(copy.start).toEqual(new Date('2026-07-03T02:00:00Z'));
    expect('recurringEventId' in copy).toBe(false);
  });

  it('終日の繰り返しマスターのコピーは対象日の日付キーになり、日数を維持する', () => {
    const master: CalendarEvent = {
      id: 'master-allday',
      title: '合宿',
      start: '2026-07-01',
      end: '2026-07-03', // 2 日間（排他的）
      allDay: true,
      timeZone: TOKYO,
      rrule: 'FREQ=WEEKLY;COUNT=4',
    };
    // 2 回目のオカレンス（東京 7/8 0:00 = 2026-07-07T15:00:00Z）
    const copy = buildOccurrenceCopy(
      [master],
      'master-allday',
      { occurrenceStart: new Date('2026-07-07T15:00:00Z') },
      makeContext(),
    );
    expect(copy.start).toBe('2026-07-08');
    expect(copy.end).toBe('2026-07-10'); // 2 暦日分を維持
    expect(copy.allDay).toBe(true);
    expect('rrule' in copy).toBe(false);
  });

  it('end 省略の繰り返しマスターのコピーは defaultEventMinutes の長さになる', () => {
    const master: CalendarEvent = {
      id: 'master-noend',
      title: '朝会',
      start: new Date('2026-07-01T00:00:00Z'),
      timeZone: TOKYO,
      rrule: 'FREQ=DAILY;COUNT=5',
    };
    const copy = buildOccurrenceCopy(
      [master],
      'master-noend',
      { occurrenceStart: new Date('2026-07-02T00:00:00Z') },
      makeContext({ defaultEventMinutes: 90 }),
    );
    expect(copy.start).toEqual(new Date('2026-07-02T00:00:00Z'));
    expect(copy.end).toEqual(new Date('2026-07-02T01:30:00Z'));
  });

  it('繰り返しイベントで occurrenceStart 省略は例外を投げる', () => {
    expect(() => buildOccurrenceCopy([makeMaster()], 'master-1', {}, makeContext())).toThrow(
      /occurrenceStart/,
    );
  });

  it('存在しない id は例外を投げる', () => {
    expect(() => buildOccurrenceCopy([], 'missing', {}, makeContext())).toThrow(/missing/);
  });
});

describe('placeEventInputAt', () => {
  /** 10:00〜11:30 JST の時間指定入力。 */
  function timedInput(): CalendarEventInput {
    return {
      title: '打ち合わせ',
      start: new Date('2026-07-01T01:00:00Z'),
      end: new Date('2026-07-01T02:30:00Z'),
      color: '#ef4444',
    };
  }

  it('時間指定の入力を newStart に配置し、元の長さを維持する', () => {
    const placed = placeEventInputAt(
      timedInput(),
      { newStart: new Date('2026-07-05T03:00:00Z') },
      makeContext(),
    );
    expect(placed.start).toEqual(new Date('2026-07-05T03:00:00Z'));
    expect(placed.end).toEqual(new Date('2026-07-05T04:30:00Z')); // 90 分を維持
    expect(placed.title).toBe('打ち合わせ');
    expect(placed.color).toBe('#ef4444');
  });

  it('入力に id があっても配置結果は id を持たない（貼り付けは常に新しいイベントになる）', () => {
    const placed = placeEventInputAt(
      { ...timedInput(), id: 'src-1' },
      { newStart: new Date('2026-07-05T03:00:00Z') },
      makeContext(),
    );
    expect('id' in placed).toBe(false);
  });

  it('終日の入力は表示タイムゾーンの日付キーに配置され、日数を維持する', () => {
    const placed = placeEventInputAt(
      { title: '合宿', start: '2026-07-01', end: '2026-07-03', allDay: true },
      // 東京 7/10 0:00 = 2026-07-09T15:00:00Z
      { newStart: new Date('2026-07-09T15:00:00Z') },
      makeContext(),
    );
    expect(placed.start).toBe('2026-07-10');
    expect(placed.end).toBe('2026-07-12'); // 2 暦日分を維持
    expect(placed.allDay).toBe(true);
  });

  it('allDay: true への変換（時間指定 → 終日）はちょうど 1 日になる', () => {
    const placed = placeEventInputAt(
      timedInput(),
      { newStart: new Date('2026-07-09T15:00:00Z'), allDay: true },
      makeContext(),
    );
    expect(placed.start).toBe('2026-07-10');
    expect(placed.end).toBe('2026-07-11');
    expect(placed.allDay).toBe(true);
  });

  it('allDay: false への変換（終日 → 時間指定）は defaultEventMinutes の長さになる', () => {
    const placed = placeEventInputAt(
      { title: '合宿', start: '2026-07-01', end: '2026-07-03', allDay: true },
      { newStart: new Date('2026-07-05T03:00:00Z'), allDay: false },
      makeContext({ defaultEventMinutes: 45 }),
    );
    expect(placed.start).toEqual(new Date('2026-07-05T03:00:00Z'));
    expect(placed.end).toEqual(new Date('2026-07-05T03:45:00Z'));
    expect(placed.allDay).toBe(false);
  });

  it('end 省略の時間指定入力は defaultEventMinutes の長さで配置される', () => {
    const placed = placeEventInputAt(
      { title: '打ち合わせ', start: new Date('2026-07-01T01:00:00Z') },
      { newStart: new Date('2026-07-05T03:00:00Z') },
      makeContext({ defaultEventMinutes: 30 }),
    );
    expect(placed.end).toEqual(new Date('2026-07-05T03:30:00Z'));
  });

  it('allDay を指定しない時間指定入力の配置結果には allDay キーを追加しない', () => {
    const placed = placeEventInputAt(
      timedInput(),
      { newStart: new Date('2026-07-05T03:00:00Z') },
      makeContext(),
    );
    expect('allDay' in placed).toBe(false);
  });
});

describe('pasteEventIn / pasteEventInWithChanges', () => {
  it('配置した入力を新しい id で末尾に追加する', () => {
    const events = [makeMaster()];
    const result = pasteEventIn(
      events,
      {
        title: '貼り付け',
        start: new Date('2026-07-01T01:00:00Z'),
        end: new Date('2026-07-01T02:00:00Z'),
      },
      { newStart: new Date('2026-07-05T03:00:00Z') },
      makeContext(),
    );
    expect(result.events).toHaveLength(2);
    expect(result.created.id).toBe('gen-1');
    expect(result.created.start).toEqual(new Date('2026-07-05T03:00:00Z'));
    expect(result.events.at(-1)).toBe(result.created);
    expect(events).toHaveLength(1); // 入力配列は変更しない
  });

  it('入力の id は無視して常に新しい id を採番する（同じクリップボードを 2 回貼り付けできる）', () => {
    const context = makeContext();
    const first = pasteEventIn(
      [],
      { id: 'src-1', title: '貼り付け', start: new Date('2026-07-01T01:00:00Z') },
      { newStart: new Date('2026-07-05T03:00:00Z') },
      context,
    );
    const second = pasteEventIn(
      first.events,
      { id: 'src-1', title: '貼り付け', start: new Date('2026-07-01T01:00:00Z') },
      { newStart: new Date('2026-07-06T03:00:00Z') },
      context,
    );
    expect(second.events).toHaveLength(2);
    expect(second.events.map((event) => event.id)).toEqual(['gen-1', 'gen-2']);
  });

  it('WithChanges は after のみのエントリ（新規作成）と挿入位置を返す', () => {
    const events = [makeMaster()];
    const result = pasteEventInWithChanges(
      events,
      {
        title: '貼り付け',
        start: new Date('2026-07-01T01:00:00Z'),
        end: new Date('2026-07-01T02:00:00Z'),
      },
      { newStart: new Date('2026-07-05T03:00:00Z') },
      makeContext(),
    );
    expect(result.changes).toEqual([{ after: result.created, index: 1 }]);
    // undo（'before' 方向）で貼り付け前に戻せる
    expect(applyEventChangeEntries(result.events, result.changes, 'before')).toEqual(events);
  });
});

describe('duplicateEventIn / duplicateEventInWithChanges', () => {
  it('単発イベントを同じ日時のまま新しい id で複製し、末尾に追加する', () => {
    const single: CalendarEvent = {
      id: 'single-1',
      title: '打ち合わせ',
      start: new Date('2026-07-01T05:00:00Z'),
      end: new Date('2026-07-01T06:00:00Z'),
    };
    const result = duplicateEventIn([single], 'single-1', {}, makeContext());
    expect(result.events).toHaveLength(2);
    expect(result.created).toEqual({
      id: 'gen-1',
      title: '打ち合わせ',
      start: new Date('2026-07-01T05:00:00Z'),
      end: new Date('2026-07-01T06:00:00Z'),
    });
  });

  it('繰り返しマスター + occurrenceStart は当該オカレンスを単発化した複製を追加する（マスターは変更しない）', () => {
    const result = duplicateEventIn(
      [makeMaster()],
      'master-1',
      { occurrenceStart: new Date('2026-07-03T00:00:00Z') },
      makeContext(),
    );
    expect(findById(result.events, 'master-1')).toEqual(makeMaster());
    expect(result.created.rrule).toBeUndefined();
    expect(result.created.start).toEqual(new Date('2026-07-03T00:00:00Z'));
    // 展開すると元の 10 オカレンス + 複製 1 件になる
    const occurrences = expandEvents({
      events: result.events,
      range: JULY_RANGE,
      displayTimeZone: TOKYO,
      defaultEventMinutes: 60,
    });
    expect(occurrences).toHaveLength(11);
  });

  it('WithChanges の changes を undo（before 方向）へ適用すると複製前に戻る', () => {
    const events = [makeMaster()];
    const result = duplicateEventInWithChanges(
      events,
      'master-1',
      { occurrenceStart: new Date('2026-07-03T00:00:00Z') },
      makeContext(),
    );
    expect(result.changes).toEqual([{ after: result.created, index: 1 }]);
    expect(applyEventChangeEntries(result.events, result.changes, 'before')).toEqual(events);
  });
});

describe("updateEventIn: scope 'all' で日時を変えるパッチ", () => {
  // パッチの start / end / allDay は「対象オカレンスの新しい範囲」を表す。シリーズ全体が
  // 対象オカレンスと同じだけ（イベントのタイムゾーンの現地時刻の差で）動く
  const third = new Date('2026-07-03T00:00:00Z'); // 3 回目のオカレンス（東京 7/3 9:00）

  /** 毎朝 9:00〜10:00 JST・7/1〜7/5 の 5 回。 */
  function makeFiveDays(overrides: Partial<CalendarEvent> = {}): CalendarEvent {
    return makeMaster({ rrule: 'FREQ=DAILY;COUNT=5', ...overrides });
  }

  it('最初以外のオカレンスを 1 時間後ろへ動かす → 全オカレンスが 1 時間後ろへ動く', () => {
    const result = moveOccurrenceIn(
      [makeFiveDays()],
      'master-1',
      { occurrenceStart: third, newStart: new Date('2026-07-03T01:00:00Z'), scope: 'all' },
      makeContext(),
    );
    expect(result).toEqual([
      makeFiveDays({
        start: new Date('2026-07-01T01:00:00Z'),
        end: new Date('2026-07-01T02:00:00Z'),
      }),
    ]);
    expect(expandStarts(result)).toEqual([
      '2026-07-01T01:00:00.000Z',
      '2026-07-02T01:00:00.000Z',
      '2026-07-03T01:00:00.000Z',
      '2026-07-04T01:00:00.000Z',
      '2026-07-05T01:00:00.000Z',
    ]);
  });

  it('最初のオカレンスを対象にしたパッチ → マスターへそのまま適用した結果と同じになる', () => {
    const master = makeFiveDays({ start: '2026-07-01T09:00:00', end: '2026-07-01T10:00:00' });
    const patch = { start: '2026-07-01T10:00:00', end: '2026-07-01T11:00:00' };
    const result = updateEventIn(
      [master],
      'master-1',
      patch,
      { occurrenceStart: new Date('2026-07-01T00:00:00Z'), scope: 'all' },
      makeContext(),
    );
    // 日時文字列の表記もパッチのまま保たれる
    expect(result).toEqual([{ ...master, ...patch }]);
  });

  it('end だけのパッチ（リサイズ） → 起点は動かず、全オカレンスの長さが変わる', () => {
    const result = updateEventIn(
      [makeFiveDays()],
      'master-1',
      { end: new Date('2026-07-03T02:00:00Z') }, // 3 回目を 9:00〜11:00 にする
      { occurrenceStart: third, scope: 'all' },
      makeContext(),
    );
    const updated = findById(result, 'master-1');
    expect(updated.start).toEqual(new Date('2026-07-01T00:00:00Z'));
    expect(updated.end).toEqual(new Date('2026-07-01T02:00:00Z'));
    const twoHours = 2 * 60 * 60 * 1000;
    expect(expandAll(result).map((o) => o.end.getTime() - o.start.getTime())).toEqual([
      twoHours,
      twoHours,
      twoHours,
      twoHours,
      twoHours,
    ]);
  });

  it('occurrenceStart を伴わない更新（target 省略） → start はマスターの値をそのまま置き換える', () => {
    const result = updateEventIn(
      [makeFiveDays()],
      'master-1',
      { start: new Date('2026-07-03T01:00:00Z'), end: new Date('2026-07-03T02:00:00Z') },
      undefined,
      makeContext(),
    );
    expect(result).toEqual([
      makeFiveDays({
        start: new Date('2026-07-03T01:00:00Z'),
        end: new Date('2026-07-03T02:00:00Z'),
      }),
    ]);
  });

  it('終日シリーズの最初以外のオカレンスを 2 日後ろへ動かす → 全オカレンスが 2 日後ろへ動く', () => {
    const master: CalendarEvent = {
      id: 'all-day',
      title: '終日',
      start: '2026-07-01',
      allDay: true,
      rrule: 'FREQ=DAILY;COUNT=5',
    };
    const result = updateEventIn(
      [master],
      'all-day',
      { start: '2026-07-05', end: '2026-07-06' }, // 7/3 のオカレンスを 7/5 へ
      { occurrenceStart: new Date('2026-07-02T15:00:00Z'), scope: 'all' },
      makeContext(),
    );
    expect(findById(result, 'all-day')).toMatchObject({ start: '2026-07-03', end: '2026-07-04' });
    // 東京の 7/3〜7/7 の 0:00
    expect(expandStarts(result)).toEqual([
      '2026-07-02T15:00:00.000Z',
      '2026-07-03T15:00:00.000Z',
      '2026-07-04T15:00:00.000Z',
      '2026-07-05T15:00:00.000Z',
      '2026-07-06T15:00:00.000Z',
    ]);
  });

  it('終日シリーズの最初以外のオカレンスを 2 日間へ伸ばす → 起点は動かず、全オカレンスが 2 日間になる', () => {
    const master: CalendarEvent = {
      id: 'all-day',
      title: '終日',
      start: '2026-07-01',
      allDay: true,
      rrule: 'FREQ=DAILY;COUNT=5',
    };
    const result = updateEventIn(
      [master],
      'all-day',
      { start: '2026-07-03', end: '2026-07-05' },
      { occurrenceStart: new Date('2026-07-02T15:00:00Z'), scope: 'all' },
      makeContext(),
    );
    expect(findById(result, 'all-day')).toMatchObject({ start: '2026-07-01', end: '2026-07-03' });
    const occurrences = expandAll(result);
    expect(occurrences[0]?.start.toISOString()).toBe('2026-06-30T15:00:00.000Z');
    expect(occurrences[0]?.end.toISOString()).toBe('2026-07-02T15:00:00.000Z');
    expect(occurrences).toHaveLength(5);
  });

  it('DST 開始をまたぐシリーズ（ニューヨーク）でも、全オカレンスが現地時刻で同じだけ動く', () => {
    // 毎朝 9:00 NY・3/6〜3/10。3/8 に夏時間へ切り替わる（9:00 は 14:00Z → 13:00Z）
    const master: CalendarEvent = {
      id: 'ny',
      title: 'NY 朝会',
      start: new Date('2026-03-06T14:00:00Z'),
      end: new Date('2026-03-06T15:00:00Z'),
      timeZone: NY,
      rrule: 'FREQ=DAILY;COUNT=5',
    };
    // 切替後の 3/9 9:00 EDT（13:00Z）を 10:00 EDT（14:00Z）へ
    const result = moveOccurrenceIn(
      [master],
      'ny',
      {
        occurrenceStart: new Date('2026-03-09T13:00:00Z'),
        newStart: new Date('2026-03-09T14:00:00Z'),
        scope: 'all',
      },
      makeContext(),
    );
    const march = {
      start: new Date('2026-03-01T00:00:00Z'),
      end: new Date('2026-04-01T00:00:00Z'),
    };
    // 切替前の回も現地 10:00（EST なので 15:00Z）になる
    expect(expandStarts(result, TOKYO, march)).toEqual([
      '2026-03-06T15:00:00.000Z',
      '2026-03-07T15:00:00.000Z',
      '2026-03-08T14:00:00.000Z',
      '2026-03-09T14:00:00.000Z',
      '2026-03-10T14:00:00.000Z',
    ]);
  });

  it('DST 終了をまたぐシリーズ（ニューヨーク）でも、全オカレンスが現地時刻で同じだけ動く', () => {
    // 毎朝 9:00 NY・10/30〜11/3。11/1 に標準時へ戻る（9:00 は 13:00Z → 14:00Z）
    const master: CalendarEvent = {
      id: 'ny',
      title: 'NY 朝会',
      start: new Date('2026-10-30T13:00:00Z'),
      end: new Date('2026-10-30T14:00:00Z'),
      timeZone: NY,
      rrule: 'FREQ=DAILY;COUNT=5',
    };
    // 切替後の 11/2 9:00 EST（14:00Z）を 8:00 EST（13:00Z）へ
    const result = moveOccurrenceIn(
      [master],
      'ny',
      {
        occurrenceStart: new Date('2026-11-02T14:00:00Z'),
        newStart: new Date('2026-11-02T13:00:00Z'),
        scope: 'all',
      },
      makeContext(),
    );
    const autumn = {
      start: new Date('2026-10-25T00:00:00Z'),
      end: new Date('2026-11-10T00:00:00Z'),
    };
    // 切替前の回も現地 8:00（EDT なので 12:00Z）になる
    expect(expandStarts(result, TOKYO, autumn)).toEqual([
      '2026-10-30T12:00:00.000Z',
      '2026-10-31T12:00:00.000Z',
      '2026-11-01T13:00:00.000Z',
      '2026-11-02T13:00:00.000Z',
      '2026-11-03T13:00:00.000Z',
    ]);
  });

  it('表示タイムゾーンより東のイベントタイムゾーン（シドニー）でも、日と時刻の両方の移動が全オカレンスへ及ぶ', () => {
    // 毎朝 9:00 シドニー（前日 23:00Z）・7/1〜7/5
    const master: CalendarEvent = {
      id: 'sydney',
      title: 'シドニー朝会',
      start: new Date('2026-06-30T23:00:00Z'),
      end: new Date('2026-07-01T00:00:00Z'),
      timeZone: SYDNEY,
      rrule: 'FREQ=DAILY;COUNT=5',
    };
    // 7/3 9:00 を翌日の 8:00（7/3 22:00Z）へ
    const result = moveOccurrenceIn(
      [master],
      'sydney',
      {
        occurrenceStart: new Date('2026-07-02T23:00:00Z'),
        newStart: new Date('2026-07-03T22:00:00Z'),
        scope: 'all',
      },
      makeContext(),
    );
    expect(expandStarts(result)).toEqual([
      '2026-07-01T22:00:00.000Z',
      '2026-07-02T22:00:00.000Z',
      '2026-07-03T22:00:00.000Z',
      '2026-07-04T22:00:00.000Z',
      '2026-07-05T22:00:00.000Z',
    ]);
  });

  it('オーバーライドの ID で指定する → 本来の開始からの差でシリーズが動き、オーバーライド自身の日時は変わらない', () => {
    // ov-3 は 7/3 9:00 のオカレンスを 11:00〜12:00 へ移動済み。パッチは 12:00〜13:00
    const result = updateEventIn(
      [makeFiveDays(), makeOverride()],
      'ov-3',
      { start: new Date('2026-07-03T03:00:00Z'), end: new Date('2026-07-03T04:00:00Z') },
      { occurrenceStart: new Date('2026-07-03T02:00:00Z'), scope: 'all' },
      makeContext(),
    );
    // 本来の 9:00 → 12:00（+3 時間）
    expect(findById(result, 'master-1').start).toEqual(new Date('2026-07-01T03:00:00Z'));
    // 置き換える対象（originalStart）だけがシリーズに追従する
    expect(findById(result, 'ov-3')).toEqual(
      makeOverride({ originalStart: new Date('2026-07-03T03:00:00Z') }),
    );
    expect(expandStarts(result)).toEqual([
      '2026-07-01T03:00:00.000Z',
      '2026-07-02T03:00:00.000Z',
      '2026-07-03T02:00:00.000Z', // オーバーライド（11:00 のまま）
      '2026-07-04T03:00:00.000Z',
      '2026-07-05T03:00:00.000Z',
    ]);
  });
});

describe('シリーズ全体の移動に伴う EXDATE・RDATE・originalStart・UNTIL', () => {
  const first = new Date('2026-07-01T00:00:00Z'); // 最初のオカレンス（東京 7/1 9:00）
  const third = new Date('2026-07-03T00:00:00Z');

  /** 毎朝 9:00〜10:00 JST・7/1〜7/5 の 5 回。 */
  function makeFiveDays(overrides: Partial<CalendarEvent> = {}): CalendarEvent {
    return makeMaster({ rrule: 'FREQ=DAILY;COUNT=5', ...overrides });
  }

  /** 対象オカレンスを 1 時間後ろへ動かすパッチ。 */
  function oneHourLater(occurrenceStart: Date): CalendarEventPatch {
    return {
      start: new Date(occurrenceStart.getTime() + 60 * 60 * 1000),
      end: new Date(occurrenceStart.getTime() + 2 * 60 * 60 * 1000),
    };
  }

  it.each(['all', 'thisAndFollowing'] as const)(
    "最初のオカレンスを '%s' で動かす → EXDATE も同じだけ動き、除外が保たれる",
    (scope) => {
      const master = makeFiveDays({ exdates: [new Date('2026-07-02T00:00:00Z')] });
      const result = updateEventIn(
        [master],
        'master-1',
        oneHourLater(first),
        { occurrenceStart: first, scope },
        makeContext(),
      );
      expect(result).toHaveLength(1); // 新しいシリーズは作られない
      expect(findById(result, 'master-1').exdates).toEqual([new Date('2026-07-02T01:00:00Z')]);
      expect(expandStarts(result)).toEqual([
        '2026-07-01T01:00:00.000Z',
        '2026-07-03T01:00:00.000Z',
        '2026-07-04T01:00:00.000Z',
        '2026-07-05T01:00:00.000Z',
      ]);
    },
  );

  it("'all' で動かす → オーバーライドの originalStart も同じだけ動き、置換が保たれる", () => {
    // 7/3 のオカレンスを 14:00 へ移動済み
    const override = makeOverride({
      start: new Date('2026-07-03T05:00:00Z'),
      end: new Date('2026-07-03T06:00:00Z'),
    });
    const result = updateEventIn(
      [makeFiveDays(), override],
      'master-1',
      oneHourLater(first),
      { occurrenceStart: first, scope: 'all' },
      makeContext(),
    );
    expect(findById(result, 'ov-3')).toEqual({
      ...override,
      originalStart: new Date('2026-07-03T01:00:00Z'),
    });
    // 7/3 はオーバーライドの 1 件だけ（シリーズの 10:00 と二重にならない）
    expect(expandStarts(result)).toEqual([
      '2026-07-01T01:00:00.000Z',
      '2026-07-02T01:00:00.000Z',
      '2026-07-03T05:00:00.000Z',
      '2026-07-04T01:00:00.000Z',
      '2026-07-05T01:00:00.000Z',
    ]);
  });

  it("'all' で動かす → RDATE も同じだけ動く", () => {
    const master = makeFiveDays({ rdates: [new Date('2026-07-08T05:00:00Z')] }); // 東京 7/8 14:00
    const result = updateEventIn(
      [master],
      'master-1',
      oneHourLater(third),
      { occurrenceStart: third, scope: 'all' },
      makeContext(),
    );
    expect(findById(result, 'master-1').rdates).toEqual([new Date('2026-07-08T06:00:00Z')]);
  });

  it('パッチが exdates / rdates を指定する → その値をそのまま使い、動かさない', () => {
    const master = makeFiveDays({
      exdates: [new Date('2026-07-02T00:00:00Z')],
      rdates: [new Date('2026-07-08T05:00:00Z')],
    });
    const exdates = [new Date('2026-07-04T01:00:00Z')];
    const result = updateEventIn(
      [master],
      'master-1',
      { ...oneHourLater(first), exdates, rdates: undefined },
      { occurrenceStart: first, scope: 'all' },
      makeContext(),
    );
    const updated = findById(result, 'master-1');
    expect(updated.exdates).toEqual(exdates);
    expect(Object.hasOwn(updated, 'rdates')).toBe(false);
  });

  it('終日シリーズを日単位で動かす → 日付キーの EXDATE・RDATE・originalStart が同じ日数だけ動く', () => {
    const master: CalendarEvent = {
      id: 'all-day',
      title: '終日',
      start: '2026-07-01',
      allDay: true,
      rrule: 'FREQ=DAILY;COUNT=5',
      exdates: ['2026-07-02'],
      rdates: ['2026-07-10'],
    };
    const override: CalendarEvent = {
      id: 'all-day-ov',
      title: '変更済み',
      start: '2026-07-20',
      allDay: true,
      recurringEventId: 'all-day',
      originalStart: '2026-07-04',
    };
    const result = updateEventIn(
      [master, override],
      'all-day',
      { start: '2026-07-03', end: '2026-07-04' }, // 7/1 のオカレンスを 2 日後ろへ
      { occurrenceStart: new Date('2026-06-30T15:00:00Z'), scope: 'all' },
      makeContext(),
    );
    expect(findById(result, 'all-day')).toMatchObject({
      start: '2026-07-03',
      exdates: ['2026-07-04'],
      rdates: ['2026-07-12'],
    });
    expect(findById(result, 'all-day-ov').originalStart).toBe('2026-07-06');
  });

  describe('RDATE のみのシリーズ', () => {
    /** 9:00〜10:00 JST の 7/1 起点 + 臨時回 7/3・7/5・7/8。 */
    function makeRdateOnly(overrides: Partial<CalendarEvent> = {}): CalendarEvent {
      return {
        id: 'rdate-only',
        title: '臨時',
        start: new Date('2026-07-01T00:00:00Z'),
        end: new Date('2026-07-01T01:00:00Z'),
        timeZone: TOKYO,
        rdates: [
          new Date('2026-07-03T00:00:00Z'),
          new Date('2026-07-05T00:00:00Z'),
          new Date('2026-07-08T00:00:00Z'),
        ],
        ...overrides,
      };
    }

    it("途中のオカレンスを 'thisAndFollowing' で動かす → それ以降の RDATE も同じだけ動く", () => {
      const result = moveOccurrenceIn(
        [makeRdateOnly()],
        'rdate-only',
        {
          occurrenceStart: third,
          newStart: new Date('2026-07-03T01:00:00Z'),
          scope: 'thisAndFollowing',
        },
        makeContext(),
      );
      expect(expandStarts(result)).toEqual([
        '2026-07-01T00:00:00.000Z',
        '2026-07-03T01:00:00.000Z',
        '2026-07-05T01:00:00.000Z',
        '2026-07-08T01:00:00.000Z',
      ]);
    });

    it("途中のオカレンスを 'thisAndFollowing' で動かす → それ以降の EXDATE・originalStart も同じだけ動く", () => {
      const override: CalendarEvent = {
        id: 'rdate-ov',
        title: '変更済み',
        start: new Date('2026-07-08T05:00:00Z'),
        end: new Date('2026-07-08T06:00:00Z'),
        timeZone: TOKYO,
        recurringEventId: 'rdate-only',
        originalStart: new Date('2026-07-08T00:00:00Z'),
      };
      const result = moveOccurrenceIn(
        [makeRdateOnly({ exdates: [new Date('2026-07-05T00:00:00Z')] }), override],
        'rdate-only',
        {
          occurrenceStart: third,
          newStart: new Date('2026-07-03T01:00:00Z'),
          scope: 'thisAndFollowing',
        },
        makeContext(),
      );
      expect(findById(result, 'gen-1').exdates).toEqual([new Date('2026-07-05T01:00:00Z')]);
      expect(findById(result, 'rdate-ov').originalStart).toEqual(new Date('2026-07-08T01:00:00Z'));
      // 7/5 は除外のまま、7/8 はオーバーライドの 1 件だけ
      expect(expandStarts(result)).toEqual([
        '2026-07-01T00:00:00.000Z',
        '2026-07-03T01:00:00.000Z',
        '2026-07-08T05:00:00.000Z',
      ]);
    });

    it.each(['all', 'thisAndFollowing'] as const)(
      "最初のオカレンスを '%s' で動かす → すべての RDATE が同じだけ動く",
      (scope) => {
        const result = moveOccurrenceIn(
          [makeRdateOnly()],
          'rdate-only',
          { occurrenceStart: first, newStart: new Date('2026-07-01T01:00:00Z'), scope },
          makeContext(),
        );
        expect(result).toHaveLength(1);
        expect(expandStarts(result)).toEqual([
          '2026-07-01T01:00:00.000Z',
          '2026-07-03T01:00:00.000Z',
          '2026-07-05T01:00:00.000Z',
          '2026-07-08T01:00:00.000Z',
        ]);
      },
    );
  });

  describe('UNTIL', () => {
    /** 毎朝 9:00 JST・UNTIL が最後のオカレンス（7/5 9:00）ちょうどのシリーズ。 */
    function makeUntilMaster(): CalendarEvent {
      return makeMaster({ rrule: 'FREQ=DAILY;UNTIL=20260705T090000Z' });
    }

    it("'all' で後ろの時刻へ動かす → UNTIL も動き、最後のオカレンスが残る", () => {
      const result = moveOccurrenceIn(
        [makeUntilMaster()],
        'master-1',
        { occurrenceStart: first, newStart: new Date('2026-07-01T01:00:00Z'), scope: 'all' },
        makeContext(),
      );
      expect(findById(result, 'master-1').rrule).toBe('FREQ=DAILY;UNTIL=20260705T100000Z');
      expect(expandStarts(result)).toHaveLength(5);
    });

    it("'thisAndFollowing' で後ろの時刻へ動かす → 新シリーズの UNTIL も動き、最後のオカレンスが残る", () => {
      const result = moveOccurrenceIn(
        [makeUntilMaster()],
        'master-1',
        {
          occurrenceStart: third,
          newStart: new Date('2026-07-03T01:00:00Z'),
          scope: 'thisAndFollowing',
        },
        makeContext(),
      );
      expect(expandStarts(result)).toEqual([
        '2026-07-01T00:00:00.000Z',
        '2026-07-02T00:00:00.000Z',
        '2026-07-03T01:00:00.000Z',
        '2026-07-04T01:00:00.000Z',
        '2026-07-05T01:00:00.000Z',
      ]);
    });

    it("'all' で前の日へ動かす → UNTIL も前へ動き、オカレンスが増えない", () => {
      const result = moveOccurrenceIn(
        [makeUntilMaster()],
        'master-1',
        { occurrenceStart: third, newStart: new Date('2026-07-02T00:00:00Z'), scope: 'all' },
        makeContext(),
      );
      expect(expandStarts(result)).toEqual([
        '2026-06-30T00:00:00.000Z',
        '2026-07-01T00:00:00.000Z',
        '2026-07-02T00:00:00.000Z',
        '2026-07-03T00:00:00.000Z',
        '2026-07-04T00:00:00.000Z',
      ]);
    });

    it('終日シリーズの日付のみの UNTIL → 日単位の移動では日付のみの形式のまま動く', () => {
      const master: CalendarEvent = {
        id: 'all-day',
        title: '終日',
        start: '2026-07-01',
        allDay: true,
        rrule: 'FREQ=DAILY;UNTIL=20260705',
      };
      const result = updateEventIn(
        [master],
        'all-day',
        { start: '2026-07-05', end: '2026-07-06' }, // 7/3 以降を 2 日後ろへ
        { occurrenceStart: new Date('2026-07-02T15:00:00Z'), scope: 'thisAndFollowing' },
        makeContext(),
      );
      expect(findById(result, 'gen-1').rrule).toBe('FREQ=DAILY;UNTIL=20260707');
      // 旧シリーズ 7/1・7/2、新シリーズ 7/5・7/6・7/7（東京の 0:00）
      expect(expandStarts(result)).toEqual([
        '2026-06-30T15:00:00.000Z',
        '2026-07-01T15:00:00.000Z',
        '2026-07-04T15:00:00.000Z',
        '2026-07-05T15:00:00.000Z',
        '2026-07-06T15:00:00.000Z',
      ]);
    });
  });
});

describe('曜日・日・時刻を固定するルールを持つシリーズの移動', () => {
  /** 毎週月曜 9:00〜10:00 JST・7/6, 13, 20, 27 の 4 回。 */
  function makeWeekly(overrides: Partial<CalendarEvent> = {}): CalendarEvent {
    return {
      id: 'weekly',
      title: '週次',
      start: new Date('2026-07-06T00:00:00Z'),
      end: new Date('2026-07-06T01:00:00Z'),
      timeZone: TOKYO,
      rrule: 'FREQ=WEEKLY;BYDAY=MO;COUNT=4',
      ...overrides,
    };
  }

  const summer = { start: new Date('2026-06-25T00:00:00Z'), end: new Date('2026-10-01T00:00:00Z') };

  it("毎週月曜の途中のオカレンスを 'thisAndFollowing' で火曜へ動かす → それ以降が毎週火曜になる", () => {
    const result = moveOccurrenceIn(
      [makeWeekly()],
      'weekly',
      {
        occurrenceStart: new Date('2026-07-13T00:00:00Z'),
        newStart: new Date('2026-07-14T00:00:00Z'),
        scope: 'thisAndFollowing',
      },
      makeContext(),
    );
    expect(findById(result, 'gen-1').rrule).toBe('FREQ=WEEKLY;BYDAY=TU;COUNT=3');
    expect(expandStarts(result)).toEqual([
      '2026-07-06T00:00:00.000Z',
      '2026-07-14T00:00:00.000Z',
      '2026-07-21T00:00:00.000Z',
      '2026-07-28T00:00:00.000Z',
    ]);
  });

  it("毎週月曜の最初のオカレンスを 'all' で火曜へ動かす → 全オカレンスが火曜になる", () => {
    const result = moveOccurrenceIn(
      [makeWeekly()],
      'weekly',
      {
        occurrenceStart: new Date('2026-07-06T00:00:00Z'),
        newStart: new Date('2026-07-07T00:00:00Z'),
        scope: 'all',
      },
      makeContext(),
    );
    expect(findById(result, 'weekly').rrule).toBe('FREQ=WEEKLY;BYDAY=TU;COUNT=4');
    expect(expandStarts(result)).toEqual([
      '2026-07-07T00:00:00.000Z',
      '2026-07-14T00:00:00.000Z',
      '2026-07-21T00:00:00.000Z',
      '2026-07-28T00:00:00.000Z',
    ]);
  });

  it('終日の毎週月曜を 2 日後ろへ動かす → 毎週水曜になる', () => {
    const master: CalendarEvent = {
      id: 'weekly-all-day',
      title: '終日の週次',
      start: '2026-07-06',
      allDay: true,
      rrule: 'FREQ=WEEKLY;BYDAY=MO;COUNT=4',
    };
    const result = updateEventIn(
      [master],
      'weekly-all-day',
      { start: '2026-07-15', end: '2026-07-16' }, // 7/13(月) のオカレンスを 7/15(水) へ
      { occurrenceStart: new Date('2026-07-12T15:00:00Z'), scope: 'all' },
      makeContext(),
    );
    expect(findById(result, 'weekly-all-day')).toMatchObject({
      start: '2026-07-08',
      rrule: 'FREQ=WEEKLY;BYDAY=WE;COUNT=4',
    });
    // 東京の 7/8・15・22・29 の 0:00
    expect(expandStarts(result)).toEqual([
      '2026-07-07T15:00:00.000Z',
      '2026-07-14T15:00:00.000Z',
      '2026-07-21T15:00:00.000Z',
      '2026-07-28T15:00:00.000Z',
    ]);
  });

  it('毎月 15 日を 16 日へ動かす → 毎月 16 日になる', () => {
    const master = makeWeekly({
      id: 'monthly',
      start: new Date('2026-07-15T00:00:00Z'),
      end: new Date('2026-07-15T01:00:00Z'),
      rrule: 'FREQ=MONTHLY;BYMONTHDAY=15;COUNT=2',
    });
    const result = moveOccurrenceIn(
      [master],
      'monthly',
      {
        occurrenceStart: new Date('2026-07-15T00:00:00Z'),
        newStart: new Date('2026-07-16T00:00:00Z'),
        scope: 'all',
      },
      makeContext(),
    );
    expect(findById(result, 'monthly').rrule).toBe('FREQ=MONTHLY;BYMONTHDAY=16;COUNT=2');
    expect(expandStarts(result, TOKYO, summer)).toEqual([
      '2026-07-16T00:00:00.000Z',
      '2026-08-16T00:00:00.000Z',
    ]);
  });

  it('毎月第 2 火曜を第 3 金曜の日へ動かす → 毎月第 3 金曜になる', () => {
    const master = makeWeekly({
      id: 'monthly',
      start: new Date('2026-07-14T00:00:00Z'), // 7/14 は第 2 火曜
      end: new Date('2026-07-14T01:00:00Z'),
      rrule: 'FREQ=MONTHLY;BYDAY=2TU;COUNT=2',
    });
    const result = moveOccurrenceIn(
      [master],
      'monthly',
      {
        occurrenceStart: new Date('2026-07-14T00:00:00Z'),
        newStart: new Date('2026-07-17T00:00:00Z'), // 第 3 金曜
        scope: 'all',
      },
      makeContext(),
    );
    expect(findById(result, 'monthly').rrule).toBe('FREQ=MONTHLY;BYDAY=3FR;COUNT=2');
    expect(expandStarts(result, TOKYO, summer)).toEqual([
      '2026-07-17T00:00:00.000Z',
      '2026-08-21T00:00:00.000Z', // 8 月の第 3 金曜
    ]);
  });

  it('毎年 7 月 15 日を 8 月 2 日へ動かす → 毎年 8 月 2 日になる', () => {
    const master = makeWeekly({
      id: 'yearly',
      start: new Date('2026-07-15T00:00:00Z'),
      end: new Date('2026-07-15T01:00:00Z'),
      rrule: 'FREQ=YEARLY;BYMONTH=7;BYMONTHDAY=15;COUNT=2',
    });
    const result = moveOccurrenceIn(
      [master],
      'yearly',
      {
        occurrenceStart: new Date('2026-07-15T00:00:00Z'),
        newStart: new Date('2026-08-02T00:00:00Z'),
        scope: 'all',
      },
      makeContext(),
    );
    expect(findById(result, 'yearly')).toMatchObject({
      start: new Date('2026-08-02T00:00:00Z'),
      rrule: 'FREQ=YEARLY;BYMONTH=8;BYMONTHDAY=2;COUNT=2',
    });
  });

  it('時刻を固定するルール（BYHOUR / BYMINUTE）を別の時刻へ動かす → 固定する時刻も移動先になる', () => {
    const master = makeMaster({ rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0;COUNT=3' });
    const result = moveOccurrenceIn(
      [master],
      'master-1',
      {
        occurrenceStart: new Date('2026-07-02T00:00:00Z'),
        newStart: new Date('2026-07-02T01:30:00Z'), // 東京 10:30
        scope: 'all',
      },
      makeContext(),
    );
    expect(findById(result, 'master-1').rrule).toBe('FREQ=DAILY;BYHOUR=10;BYMINUTE=30;COUNT=3');
    expect(expandStarts(result)).toEqual([
      '2026-07-01T01:30:00.000Z',
      '2026-07-02T01:30:00.000Z',
      '2026-07-03T01:30:00.000Z',
    ]);
  });

  describe('曜日・日の判定に使うタイムゾーン', () => {
    /** 毎週月曜 20:00 NY（東京では火曜 9:00）・7/6, 13, 20, 27 の 4 回。 */
    function makeNyWeekly(): CalendarEvent {
      return {
        id: 'ny-weekly',
        title: 'NY 週次',
        start: new Date('2026-07-07T00:00:00Z'),
        end: new Date('2026-07-07T01:00:00Z'),
        timeZone: NY,
        rrule: 'FREQ=WEEKLY;BYDAY=MO;COUNT=4',
      };
    }

    it('イベントのタイムゾーンで曜日が変わる移動 → 表示タイムゾーンでは同じ日でも曜日を回す', () => {
      // NY 月曜 20:00 → NY 火曜 1:00（東京では火曜 9:00 → 火曜 14:00 で同じ日）
      const result = moveOccurrenceIn(
        [makeNyWeekly()],
        'ny-weekly',
        {
          occurrenceStart: new Date('2026-07-14T00:00:00Z'),
          newStart: new Date('2026-07-14T05:00:00Z'),
          scope: 'thisAndFollowing',
        },
        makeContext(),
      );
      expect(findById(result, 'gen-1').rrule).toBe('FREQ=WEEKLY;BYDAY=TU;COUNT=3');
      expect(expandStarts(result)).toEqual([
        '2026-07-07T00:00:00.000Z',
        '2026-07-14T05:00:00.000Z',
        '2026-07-21T05:00:00.000Z',
        '2026-07-28T05:00:00.000Z',
      ]);
    });

    it('イベントのタイムゾーンで曜日が変わらない移動 → 表示タイムゾーンでは日が変わっても曜日を回さない', () => {
      // NY 月曜 20:00 → NY 月曜 9:00（東京では火曜 9:00 → 月曜 22:00 で前の日）
      const result = moveOccurrenceIn(
        [makeNyWeekly()],
        'ny-weekly',
        {
          occurrenceStart: new Date('2026-07-14T00:00:00Z'),
          newStart: new Date('2026-07-13T13:00:00Z'),
          scope: 'thisAndFollowing',
        },
        makeContext(),
      );
      expect(findById(result, 'gen-1').rrule).toBe('FREQ=WEEKLY;BYDAY=MO;COUNT=3');
      expect(expandStarts(result)).toEqual([
        '2026-07-07T00:00:00.000Z',
        '2026-07-13T13:00:00.000Z',
        '2026-07-20T13:00:00.000Z',
        '2026-07-27T13:00:00.000Z',
      ]);
    });

    it('表示タイムゾーンより東のイベントタイムゾーン（シドニー）の毎月 1 日 → イベントのタイムゾーンの日で一致を判定する', () => {
      // シドニー 7/1 0:30（東京ではまだ 6/30 23:30）の毎月 1 日
      const master: CalendarEvent = {
        id: 'sydney-monthly',
        title: '月初',
        start: new Date('2026-06-30T14:30:00Z'),
        end: new Date('2026-06-30T15:30:00Z'),
        timeZone: SYDNEY,
        rrule: 'FREQ=MONTHLY;BYMONTHDAY=1;COUNT=2',
      };
      // シドニー 7/2 0:30 へ
      const result = moveOccurrenceIn(
        [master],
        'sydney-monthly',
        {
          occurrenceStart: new Date('2026-06-30T14:30:00Z'),
          newStart: new Date('2026-07-01T14:30:00Z'),
          scope: 'all',
        },
        makeContext(),
      );
      expect(findById(result, 'sydney-monthly').rrule).toBe('FREQ=MONTHLY;BYMONTHDAY=2;COUNT=2');
      expect(expandStarts(result, TOKYO, summer)).toEqual([
        '2026-07-01T14:30:00.000Z',
        '2026-08-01T14:30:00.000Z',
      ]);
    });
  });

  it('パッチが rrule を指定する → その rrule をそのまま使う', () => {
    const result = updateEventIn(
      [makeWeekly()],
      'weekly',
      {
        start: new Date('2026-07-07T00:00:00Z'),
        end: new Date('2026-07-07T01:00:00Z'),
        rrule: 'FREQ=WEEKLY;BYDAY=FR;COUNT=4',
      },
      { occurrenceStart: new Date('2026-07-06T00:00:00Z'), scope: 'all' },
      makeContext(),
    );
    expect(findById(result, 'weekly').rrule).toBe('FREQ=WEEKLY;BYDAY=FR;COUNT=4');
  });

  it('動かせない形のルール（BYSETPOS）を別の日へ動かす → 例外を投げず、ルールはそのまま残る', () => {
    const rrule = 'FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=1;COUNT=3'; // 毎月最初の平日
    const master = makeMaster({ rrule });
    const result = moveOccurrenceIn(
      [master],
      'master-1',
      {
        occurrenceStart: new Date('2026-07-01T00:00:00Z'),
        newStart: new Date('2026-07-02T00:00:00Z'),
        scope: 'all',
      },
      makeContext(),
    );
    expect(findById(result, 'master-1')).toMatchObject({
      start: new Date('2026-07-02T00:00:00Z'),
      rrule,
    });
  });
});

describe('時間指定 ⇔ 終日の変換をシリーズへ適用する', () => {
  /** 終日・毎日・7/1〜7/6（7/5 は除外済み）。 */
  function makeAllDayMaster(overrides: Partial<CalendarEvent> = {}): CalendarEvent {
    return {
      id: 'm',
      title: '終日',
      start: '2026-07-01',
      allDay: true,
      rrule: 'FREQ=DAILY;COUNT=6',
      exdates: ['2026-07-05'],
      ...overrides,
    };
  }

  /** 終日シリーズの 7/4 を変更済みのオーバーライド。 */
  function makeAllDayOverride(): CalendarEvent {
    return {
      id: 'ov',
      title: '特別回',
      start: '2026-07-04',
      end: '2026-07-05',
      allDay: true,
      recurringEventId: 'm',
      originalStart: '2026-07-04',
    };
  }

  it("終日 → 時間指定を 'thisAndFollowing' で適用する → 引き継ぐ EXDATE・originalStart が新しい時刻の時点になる", () => {
    const result = updateEventIn(
      [makeAllDayMaster(), makeAllDayOverride()],
      'm',
      {
        start: new Date('2026-07-03T01:00:00Z'), // 東京 7/3 10:00
        end: new Date('2026-07-03T02:00:00Z'),
        allDay: false,
      },
      { occurrenceStart: new Date('2026-07-02T15:00:00Z'), scope: 'thisAndFollowing' },
      makeContext(),
    );
    expect(findById(result, 'gen-1').exdates).toEqual([new Date('2026-07-05T01:00:00Z')]);
    expect(findById(result, 'ov').originalStart).toEqual(new Date('2026-07-04T01:00:00Z'));
    // 7/4 はオーバーライドの 1 件だけ、7/5 は除外のまま
    expect(expandKeys(result)).toEqual([
      'm@2026-06-30T15:00:00.000Z',
      'm@2026-07-01T15:00:00.000Z',
      'gen-1@2026-07-03T01:00:00.000Z',
      'ov@2026-07-03T15:00:00.000Z',
      'gen-1@2026-07-06T01:00:00.000Z',
    ]);
  });

  it("終日 → 時間指定を 'all' で適用する → EXDATE・RDATE・originalStart が新しい時刻の時点になる", () => {
    const result = updateEventIn(
      [makeAllDayMaster({ rdates: ['2026-07-10'] }), makeAllDayOverride()],
      'm',
      {
        start: new Date('2026-07-01T01:00:00Z'), // 東京 7/1 10:00
        end: new Date('2026-07-01T02:00:00Z'),
        allDay: false,
      },
      { occurrenceStart: new Date('2026-06-30T15:00:00Z'), scope: 'all' },
      makeContext(),
    );
    const updated = findById(result, 'm');
    expect(updated.exdates).toEqual([new Date('2026-07-05T01:00:00Z')]);
    expect(updated.rdates).toEqual([new Date('2026-07-10T01:00:00Z')]);
    expect(findById(result, 'ov').originalStart).toEqual(new Date('2026-07-04T01:00:00Z'));
    expect(expandKeys(result)).toEqual([
      'm@2026-07-01T01:00:00.000Z',
      'm@2026-07-02T01:00:00.000Z',
      'm@2026-07-03T01:00:00.000Z',
      'ov@2026-07-03T15:00:00.000Z',
      'm@2026-07-06T01:00:00.000Z',
      'm@2026-07-10T01:00:00.000Z',
    ]);
  });

  it("時間指定 → 終日を 'all' で適用する → EXDATE・RDATE・originalStart が日付キーになる", () => {
    const master = makeMaster({
      rrule: 'FREQ=DAILY;COUNT=6',
      exdates: [new Date('2026-07-05T00:00:00Z')],
      // シリーズの時刻（9:00）より早い時刻の臨時回（東京 7/9 6:00）も、その日の日付になる
      rdates: [new Date('2026-07-08T21:00:00Z')],
    });
    const override = makeOverride({
      id: 'ov-4',
      start: new Date('2026-07-04T02:00:00Z'),
      end: new Date('2026-07-04T03:00:00Z'),
      originalStart: new Date('2026-07-04T00:00:00Z'),
    });
    const result = updateEventIn(
      [master, override],
      'master-1',
      { start: '2026-07-01', end: '2026-07-02', allDay: true },
      { occurrenceStart: new Date('2026-07-01T00:00:00Z'), scope: 'all' },
      makeContext(),
    );
    expect(findById(result, 'master-1')).toMatchObject({
      start: '2026-07-01',
      end: '2026-07-02',
      allDay: true,
      exdates: ['2026-07-05'],
      rdates: ['2026-07-09'],
    });
    expect(findById(result, 'ov-4').originalStart).toBe('2026-07-04');
    expect(expandKeys(result)).toEqual([
      'master-1@2026-06-30T15:00:00.000Z',
      'master-1@2026-07-01T15:00:00.000Z',
      'master-1@2026-07-02T15:00:00.000Z',
      'ov-4@2026-07-04T02:00:00.000Z',
      'master-1@2026-07-05T15:00:00.000Z',
      'master-1@2026-07-08T15:00:00.000Z',
    ]);
  });

  it("時間指定 → 終日を 'thisAndFollowing' で適用した後、引き継いだオーバーライドを削除する → 表示タイムゾーンが違っても同じ日が除外される", () => {
    // イベントは東京、表示はニューヨーク
    const master: CalendarEvent = {
      id: 'm',
      title: '朝会',
      start: '2026-07-01T09:00:00',
      end: '2026-07-01T10:00:00',
      timeZone: TOKYO,
      rrule: 'FREQ=DAILY;COUNT=6',
    };
    const override: CalendarEvent = {
      id: 'ov',
      title: '朝会（移動済み）',
      start: '2026-07-05T14:00:00',
      end: '2026-07-05T15:00:00',
      timeZone: TOKYO,
      recurringEventId: 'm',
      originalStart: '2026-07-05T09:00:00',
    };
    const context = makeContext({ displayTimeZone: NY });
    const converted = updateEventIn(
      [master, override],
      'm',
      { start: '2026-07-03', end: '2026-07-04', allDay: true },
      { occurrenceStart: new Date('2026-07-03T00:00:00Z'), scope: 'thisAndFollowing' },
      context,
    );
    expect(findById(converted, 'ov').originalStart).toBe('2026-07-05');
    expect(expandKeys(converted, NY)).toEqual([
      'm@2026-07-01T00:00:00.000Z',
      'm@2026-07-02T00:00:00.000Z',
      'gen-1@2026-07-03T04:00:00.000Z',
      'gen-1@2026-07-04T04:00:00.000Z',
      'ov@2026-07-05T05:00:00.000Z',
      'gen-1@2026-07-06T04:00:00.000Z',
    ]);
    const deleted = deleteEventIn(converted, 'ov', undefined, context);
    expect(expandKeys(deleted, NY)).toEqual([
      'm@2026-07-01T00:00:00.000Z',
      'm@2026-07-02T00:00:00.000Z',
      'gen-1@2026-07-03T04:00:00.000Z',
      'gen-1@2026-07-04T04:00:00.000Z',
      'gen-1@2026-07-06T04:00:00.000Z',
    ]);
  });

  it('日付のみの UNTIL を持つ終日シリーズを時間指定へ変換する → UNTIL が新しい時刻まで延び、最後の日のオカレンスが残る', () => {
    const master: CalendarEvent = {
      id: 'm',
      title: '終日',
      start: '2026-07-01',
      allDay: true,
      rrule: 'FREQ=DAILY;UNTIL=20260704',
    };
    const result = updateEventIn(
      [master],
      'm',
      {
        start: new Date('2026-07-01T01:00:00Z'), // 東京 7/1 10:00
        end: new Date('2026-07-01T02:00:00Z'),
        allDay: false,
      },
      { occurrenceStart: new Date('2026-06-30T15:00:00Z'), scope: 'all' },
      makeContext(),
    );
    expect(findById(result, 'm').rrule).toBe('FREQ=DAILY;UNTIL=20260704T100000Z');
    expect(expandStarts(result)).toEqual([
      '2026-07-01T01:00:00.000Z',
      '2026-07-02T01:00:00.000Z',
      '2026-07-03T01:00:00.000Z',
      '2026-07-04T01:00:00.000Z',
    ]);
  });
});

describe('終日マスターのオーバーライドが持つ Date の originalStart', () => {
  // 展開（expandEvents）と同じく「オーバーライド TZ → マスター TZ → 表示 TZ」で日付を読む。
  // イベントはニューヨーク、表示は東京。2026-07-02T20:00Z は NY では 7/2、東京では 7/3
  const master: CalendarEvent = {
    id: 'ny-all-day',
    title: '終日',
    start: '2026-07-01',
    allDay: true,
    timeZone: NY,
    rrule: 'FREQ=DAILY;COUNT=3',
  };
  const override: CalendarEvent = {
    id: 'ny-all-day-ov',
    title: '変更済み',
    start: '2026-07-02',
    allDay: true,
    recurringEventId: 'ny-all-day',
    originalStart: new Date('2026-07-02T20:00:00Z'),
  };

  it('展開は 7/2 のオカレンスをオーバーライドで置き換える', () => {
    expect(expandKeys([master, override])).toEqual([
      'ny-all-day@2026-06-30T15:00:00.000Z',
      'ny-all-day-ov@2026-07-01T15:00:00.000Z',
      'ny-all-day@2026-07-02T15:00:00.000Z',
    ]);
  });

  it('オーバーライドを削除する → 展開が置き換えていた 7/2 が除外される', () => {
    const result = deleteEventIn([master, override], 'ny-all-day-ov', undefined, makeContext());
    expect(findById(result, 'ny-all-day').exdates).toEqual(['2026-07-02']);
    expect(expandKeys(result)).toEqual([
      'ny-all-day@2026-06-30T15:00:00.000Z',
      'ny-all-day@2026-07-02T15:00:00.000Z',
    ]);
  });

  it("7/2 のオカレンスを 'this' で再変更する → 既存のオーバーライドに適用され、重複して作られない", () => {
    const result = updateEventIn(
      [master, override],
      'ny-all-day',
      { title: '再変更' },
      { occurrenceStart: new Date('2026-07-01T15:00:00Z'), scope: 'this' }, // 東京 7/2 0:00
      makeContext(),
    );
    expect(result).toHaveLength(2);
    expect(findById(result, 'ny-all-day-ov').title).toBe('再変更');
  });
});

describe("'thisAndFollowing' の分割で残り回数がない場合", () => {
  it('COUNT を使い切った後の RDATE で分割する → 新しいイベントは rrule を持たず、対象のオカレンスが残る', () => {
    // 7/1〜7/3 の 3 回 + 臨時回 7/10
    const master = makeMaster({
      title: '旧',
      rrule: 'FREQ=DAILY;COUNT=3',
      rdates: [new Date('2026-07-10T00:00:00Z')],
    });
    const result = updateEventIn(
      [master],
      'master-1',
      { title: '新' },
      { occurrenceStart: new Date('2026-07-10T00:00:00Z'), scope: 'thisAndFollowing' },
      makeContext(),
    );
    expect(Object.hasOwn(findById(result, 'gen-1'), 'rrule')).toBe(false);
    expect(
      result.map((event) => event.rrule ?? '').filter((rule) => rule.includes('COUNT=0')),
    ).toEqual([]);
    expect(expandAll(result).map((o) => `${o.event.title}@${o.start.toISOString()}`)).toEqual([
      '旧@2026-07-01T00:00:00.000Z',
      '旧@2026-07-02T00:00:00.000Z',
      '旧@2026-07-03T00:00:00.000Z',
      '新@2026-07-10T00:00:00.000Z',
    ]);
  });
});

describe("scope 'this' で作るオーバーライドが継承するフィールド", () => {
  it('overlap / constraint を含む、識別と繰り返し以外のフィールドをマスターから継承する', () => {
    const master = makeMaster({
      overlap: false,
      constraint: 'businessHours',
      exdates: [new Date('2026-07-02T00:00:00Z')],
      rdates: [new Date('2026-07-20T00:00:00Z')],
    });
    const result = updateEventIn(
      [master],
      'master-1',
      { title: '会議（変更）' },
      { occurrenceStart: new Date('2026-07-03T00:00:00Z'), scope: 'this' },
      makeContext(),
    );
    expect(findById(result, 'gen-1')).toEqual({
      id: 'gen-1',
      title: '会議（変更）',
      start: new Date('2026-07-03T00:00:00Z'),
      end: new Date('2026-07-03T01:00:00Z'),
      timeZone: TOKYO,
      color: '#3b82f6',
      location: '会議室A',
      description: '毎朝の定例',
      editable: true,
      overlap: false,
      constraint: 'businessHours',
      extendedProps: { team: 'dev' },
      recurringEventId: 'master-1',
      originalStart: new Date('2026-07-03T00:00:00Z'),
    });
  });
});

describe("'thisAndFollowing' の対象より前にオカレンスがないシリーズ", () => {
  // 起点（7/1 水曜）がルール（毎週金曜）に一致しないため、最初のオカレンスは 7/3
  const firstFriday = new Date('2026-07-03T00:00:00Z');

  /** 起点が水曜の「毎週金曜 9:00 JST・3 回」。 */
  function makeFridays(overrides: Partial<CalendarEvent> = {}): CalendarEvent {
    return makeMaster({ title: '金曜会', rrule: 'FREQ=WEEKLY;BYDAY=FR;COUNT=3', ...overrides });
  }

  it('最初のオカレンスから削除する → シリーズ全体を削除する（オカレンスのないマスターを残さない）', () => {
    const result = deleteEventIn(
      [makeFridays()],
      'master-1',
      { occurrenceStart: firstFriday, scope: 'thisAndFollowing' },
      makeContext(),
    );
    expect(result).toEqual([]);
  });

  it('最初のオカレンスから更新する → 分割せず、シリーズ全体へ適用する', () => {
    const result = updateEventIn(
      [makeFridays()],
      'master-1',
      { title: '金曜会（改）' },
      { occurrenceStart: firstFriday, scope: 'thisAndFollowing' },
      makeContext(),
    );
    expect(result).toEqual([makeFridays({ title: '金曜会（改）' })]);
  });

  it('終日シリーズでも、最初のオカレンスから削除するとシリーズ全体を削除する', () => {
    const master: CalendarEvent = {
      id: 'all-day-fridays',
      title: '金曜の終日',
      start: '2026-07-01',
      allDay: true,
      rrule: 'FREQ=WEEKLY;BYDAY=FR;COUNT=3',
    };
    const result = deleteEventIn(
      [master],
      'all-day-fridays',
      { occurrenceStart: new Date('2026-07-02T15:00:00Z'), scope: 'thisAndFollowing' }, // 東京 7/3 0:00
      makeContext(),
    );
    expect(result).toEqual([]);
  });

  it('対象より前に RDATE のオカレンスがある → 最初のオカレンスとは扱わず、それより前を残す', () => {
    const master = makeFridays({ rdates: [new Date('2026-07-02T00:00:00Z')] });
    const result = deleteEventIn(
      [master],
      'master-1',
      { occurrenceStart: firstFriday, scope: 'thisAndFollowing' },
      makeContext(),
    );
    expect(result).toHaveLength(1);
    expect(expandStarts(result)).toEqual(['2026-07-02T00:00:00.000Z']);
  });
});

describe('日時フィールドの検証', () => {
  const single: CalendarEvent = {
    id: 'e',
    title: '予定',
    start: new Date('2026-07-01T00:00:00Z'),
    end: new Date('2026-07-01T01:00:00Z'),
  };

  it.each([
    ['start', { start: 'garbage' }, "イベント 'bad' の start が不正です: 'garbage'"],
    [
      'end',
      { end: '2026-13-01T09:00:00' },
      "イベント 'bad' の end が不正です: '2026-13-01T09:00:00'",
    ],
    [
      'exdates',
      { exdates: [new Date('2026-07-02T00:00:00Z'), 'x'] },
      "イベント 'bad' の exdates が不正です: 'x'",
    ],
    ['rdates', { rdates: ['2026-07-02T25:00:00'] }, "イベント 'bad' の rdates が不正です"],
    [
      'originalStart',
      { originalStart: '7/3' },
      "イベント 'bad' の originalStart が不正です: '7/3'",
    ],
  ] as const)(
    'createEventIn: 解釈できない %s → イベント ID を含む Error を投げる',
    (_field, fields, message) => {
      expect(() =>
        createEventIn(
          [],
          { id: 'bad', title: '壊れた予定', start: new Date('2026-07-01T00:00:00Z'), ...fields },
          makeContext(),
        ),
      ).toThrow(message);
    },
  );

  it('createEventIn: 無効な Date の start → Error を投げる', () => {
    expect(() =>
      createEventIn([], { title: '壊れた予定', start: new Date(Number.NaN) }, makeContext()),
    ).toThrow("イベント 'gen-1' の start が不正です");
  });

  it.each([
    ['start', { start: 'garbage' }, "イベント 'e' の start が不正です: 'garbage'"],
    ['end', { end: new Date(Number.NaN) }, "イベント 'e' の end が不正です"],
    ['exdates', { exdates: ['x'] }, "イベント 'e' の exdates が不正です: 'x'"],
    ['rdates', { rdates: ['x'] }, "イベント 'e' の rdates が不正です: 'x'"],
    ['originalStart', { originalStart: 'x' }, "イベント 'e' の originalStart が不正です: 'x'"],
  ] as const)(
    'updateEventIn: 解釈できない %s のパッチ → イベント ID を含む Error を投げ、適用しない',
    (_field, patch, message) => {
      expect(() => updateEventIn([single], 'e', patch, undefined, makeContext())).toThrow(message);
    },
  );

  it('updateEventIn: 値が undefined のキー（フィールドの削除） → 検証の対象にせず適用する', () => {
    const result = updateEventIn([single], 'e', undefinedPatch('end'), undefined, makeContext());
    expect(Object.hasOwn(findById(result, 'e'), 'end')).toBe(false);
  });
});

describe('start だけを指定するパッチ', () => {
  // 対象オカレンスの新しい範囲は [patch.start, オカレンスの元の終了)。元の終了が新しい開始より
  // 後でない場合に限り、オカレンスの長さを保つ（終了 = 新しい開始 + 元の長さ）
  const third = new Date('2026-07-03T00:00:00Z'); // 東京 7/3 9:00〜10:00（終了は 01:00Z）
  const scopes = ['this', 'thisAndFollowing', 'all'] as const;

  /** 指定した開始時刻のオカレンスの `[開始, 終了]` を ISO 文字列で返す。 */
  function rangeStartingAt(events: readonly CalendarEvent[], start: string): string[] {
    const found = expandAll(events).find((o) => o.start.toISOString() === start);
    if (found === undefined) {
      throw new Error(`テスト対象のオカレンスが見つかりません: ${start}`);
    }
    return [found.start.toISOString(), found.end.toISOString()];
  }

  describe.each(scopes)("scope '%s'", (scope) => {
    it('新しい開始が元の終了より前 → 終了は元の終了のまま', () => {
      const result = updateEventIn(
        [makeMaster()],
        'master-1',
        { start: new Date('2026-07-03T00:59:00Z') },
        { occurrenceStart: third, scope },
        makeContext(),
      );
      expect(rangeStartingAt(result, '2026-07-03T00:59:00.000Z')).toEqual([
        '2026-07-03T00:59:00.000Z',
        '2026-07-03T01:00:00.000Z',
      ]);
    });

    it('新しい開始が元の終了ちょうど → 元の長さ（1 時間）を保つ', () => {
      const result = updateEventIn(
        [makeMaster()],
        'master-1',
        { start: new Date('2026-07-03T01:00:00Z') },
        { occurrenceStart: third, scope },
        makeContext(),
      );
      expect(rangeStartingAt(result, '2026-07-03T01:00:00.000Z')).toEqual([
        '2026-07-03T01:00:00.000Z',
        '2026-07-03T02:00:00.000Z',
      ]);
    });

    it('新しい開始が元の終了より後 → 元の長さ（1 時間）を保つ', () => {
      const result = updateEventIn(
        [makeMaster()],
        'master-1',
        { start: new Date('2026-07-03T01:30:00Z') },
        { occurrenceStart: third, scope },
        makeContext(),
      );
      expect(rangeStartingAt(result, '2026-07-03T01:30:00.000Z')).toEqual([
        '2026-07-03T01:30:00.000Z',
        '2026-07-03T02:30:00.000Z',
      ]);
    });

    it('終日（2 日間）で新しい開始日が元の終了日以降 → 元の日数（2 日間）を保つ', () => {
      // 毎週水曜から 2 日間（7/1〜7/2、7/8〜7/9、…）。7/8 の回の終了日（排他）は 7/10
      const master: CalendarEvent = {
        id: 'all-day',
        title: '終日',
        start: '2026-07-01',
        end: '2026-07-03',
        allDay: true,
        rrule: 'FREQ=WEEKLY;COUNT=3',
      };
      const target = { occurrenceStart: new Date('2026-07-07T15:00:00Z'), scope }; // 東京 7/8 0:00
      const context = makeContext();
      // 元の終了日より前（7/9）: 終了日は 7/10 のまま（1 日間になる）
      expect(
        rangeStartingAt(
          updateEventIn([master], 'all-day', { start: '2026-07-09' }, target, context),
          '2026-07-08T15:00:00.000Z',
        ),
      ).toEqual(['2026-07-08T15:00:00.000Z', '2026-07-09T15:00:00.000Z']);
      // 元の終了日ちょうど（7/10）: 2 日間を保ち 7/12 まで
      expect(
        rangeStartingAt(
          updateEventIn([master], 'all-day', { start: '2026-07-10' }, target, context),
          '2026-07-09T15:00:00.000Z',
        ),
      ).toEqual(['2026-07-09T15:00:00.000Z', '2026-07-11T15:00:00.000Z']);
    });
  });

  it("9:00〜9:30 のシリーズを 'thisAndFollowing' で 10:00 へ動かす → 新シリーズは 10:00〜10:30 になる", () => {
    const master: CalendarEvent = {
      id: 'm',
      title: '短い定例',
      start: '2026-07-01T09:00:00',
      end: '2026-07-01T09:30:00',
      timeZone: TOKYO,
      rrule: 'FREQ=DAILY;COUNT=5',
    };
    const result = updateEventIn(
      [master],
      'm',
      { start: '2026-07-03T10:00:00' },
      { occurrenceStart: third, scope: 'thisAndFollowing' },
      makeContext(),
    );
    expect(findById(result, 'gen-1').start).toBe('2026-07-03T10:00:00');
    expect(
      expandAll(result)
        .filter((o) => o.eventId === 'gen-1')
        .map((o) => [o.start.toISOString(), o.end.toISOString()]),
    ).toEqual([
      ['2026-07-03T01:00:00.000Z', '2026-07-03T01:30:00.000Z'],
      ['2026-07-04T01:00:00.000Z', '2026-07-04T01:30:00.000Z'],
      ['2026-07-05T01:00:00.000Z', '2026-07-05T01:30:00.000Z'],
    ]);
  });

  it.each([
    ['マスターの ID + 本来の開始時刻', 'master-1', new Date('2026-07-03T00:00:00Z')],
    ['オーバーライドの ID', 'ov-3', new Date('2026-07-03T02:00:00Z')],
  ] as const)(
    "オーバーライド済みのオカレンス（%s）を 'this' で終了以降へ動かす → オーバーライドの長さを保つ",
    (_label, id, occurrenceStart) => {
      // ov-3 は 11:00〜12:00（02:00Z〜03:00Z）。新しい開始は 12:00
      const result = updateEventIn(
        [makeMaster(), makeOverride()],
        id,
        { start: new Date('2026-07-03T03:00:00Z') },
        { occurrenceStart, scope: 'this' },
        makeContext(),
      );
      expect(findById(result, 'ov-3')).toEqual(
        makeOverride({
          start: new Date('2026-07-03T03:00:00Z'),
          end: new Date('2026-07-03T04:00:00Z'),
        }),
      );
    },
  );
});

describe('シリーズの移動で動かす日時値の表記', () => {
  // 動かした値は元の値と同じ表記で保つ（オフセットなしの日時文字列は文字列のまま、Date は Date のまま、
  // 終日の日付キーは日付キーのまま）
  const third = new Date('2026-07-03T00:00:00Z'); // 東京 7/3 9:00
  /** 対象オカレンス（7/3 9:00〜10:00）を 10:00〜11:00 へ動かすパッチ。 */
  const oneHourLater = { start: '2026-07-03T10:00:00', end: '2026-07-03T11:00:00' };

  /** 毎朝 9:00〜10:00（東京の現地時刻の文字列）・7/1〜7/5。7/4 は除外、7/10 は臨時回。 */
  function makeLocalStringMaster(): CalendarEvent {
    return {
      id: 'local',
      title: '朝会',
      start: '2026-07-01T09:00:00',
      end: '2026-07-01T10:00:00',
      timeZone: TOKYO,
      rrule: 'FREQ=DAILY;COUNT=5',
      exdates: ['2026-07-04T09:00:00'],
      rdates: ['2026-07-10T09:00:00'],
    };
  }

  /** 7/5 のオカレンスを 14:00 へ移動済みのオーバーライド。 */
  function makeLocalStringOverride(): CalendarEvent {
    return {
      id: 'local-ov',
      title: '朝会（移動済み）',
      start: '2026-07-05T14:00:00',
      end: '2026-07-05T15:00:00',
      timeZone: TOKYO,
      recurringEventId: 'local',
      originalStart: '2026-07-05T09:00:00',
    };
  }

  it("オフセットなしの日時文字列を 'thisAndFollowing' で動かす → EXDATE・RDATE・originalStart は同じ表記のまま動く", () => {
    const result = updateEventIn(
      [makeLocalStringMaster(), makeLocalStringOverride()],
      'local',
      oneHourLater,
      { occurrenceStart: third, scope: 'thisAndFollowing' },
      makeContext(),
    );
    expect(findById(result, 'gen-1')).toMatchObject({
      start: '2026-07-03T10:00:00',
      end: '2026-07-03T11:00:00',
      exdates: ['2026-07-04T10:00:00'],
      rdates: ['2026-07-10T10:00:00'],
    });
    expect(findById(result, 'local-ov').originalStart).toBe('2026-07-05T10:00:00');
    expect(expandKeys(result)).toEqual([
      'local@2026-07-01T00:00:00.000Z',
      'local@2026-07-02T00:00:00.000Z',
      'gen-1@2026-07-03T01:00:00.000Z',
      'local-ov@2026-07-05T05:00:00.000Z',
      'gen-1@2026-07-10T01:00:00.000Z',
    ]);
  });

  it("オフセットなしの日時文字列を 'all' で動かす → start・end・EXDATE・RDATE・originalStart は同じ表記のまま動く", () => {
    const result = updateEventIn(
      [makeLocalStringMaster(), makeLocalStringOverride()],
      'local',
      oneHourLater,
      { occurrenceStart: third, scope: 'all' },
      makeContext(),
    );
    expect(findById(result, 'local')).toEqual({
      ...makeLocalStringMaster(),
      start: '2026-07-01T10:00:00',
      end: '2026-07-01T11:00:00',
      exdates: ['2026-07-04T10:00:00'],
      rdates: ['2026-07-10T10:00:00'],
    });
    expect(findById(result, 'local-ov')).toEqual({
      ...makeLocalStringOverride(),
      originalStart: '2026-07-05T10:00:00',
    });
  });

  it('表記の異なる値が混ざった EXDATE → Date は Date、オフセットなしは現地時刻の文字列、オフセット付きは UTC の文字列になる', () => {
    const master = makeMaster({
      rrule: 'FREQ=DAILY;COUNT=5',
      exdates: [
        new Date('2026-07-02T00:00:00Z'),
        '2026-07-03T09:00:00',
        '2026-07-04T09:00:00+09:00',
        '2026-07-05T00:00:00Z',
      ],
    });
    const result = moveOccurrenceIn(
      [master],
      'master-1',
      {
        occurrenceStart: new Date('2026-07-01T00:00:00Z'),
        newStart: new Date('2026-07-01T01:00:00Z'),
        scope: 'all',
      },
      makeContext(),
    );
    expect(findById(result, 'master-1').exdates).toEqual([
      new Date('2026-07-02T01:00:00Z'),
      '2026-07-03T10:00:00',
      '2026-07-04T01:00:00.000Z',
      '2026-07-05T01:00:00.000Z',
    ]);
    expect(expandStarts(result)).toEqual(['2026-07-01T01:00:00.000Z']);
  });

  it('DST 開始をまたぐ現地時刻の文字列（ニューヨーク） → 切替後の値も現地時刻で同じだけ動く', () => {
    // 毎朝 9:00 NY・3/6〜3/10。3/8 に夏時間へ切り替わる。切替後の 3/9 は除外済み
    const master: CalendarEvent = {
      id: 'ny',
      title: 'NY 朝会',
      start: '2026-03-06T09:00:00',
      end: '2026-03-06T10:00:00',
      timeZone: NY,
      rrule: 'FREQ=DAILY;COUNT=5',
      exdates: ['2026-03-09T09:00:00'],
    };
    // 切替前の 3/7 9:00 EST（14:00Z）を 10:00 EST（15:00Z）へ
    const result = moveOccurrenceIn(
      [master],
      'ny',
      {
        occurrenceStart: new Date('2026-03-07T14:00:00Z'),
        newStart: new Date('2026-03-07T15:00:00Z'),
        scope: 'all',
      },
      makeContext(),
    );
    expect(findById(result, 'ny')).toMatchObject({
      start: '2026-03-06T10:00:00',
      end: '2026-03-06T11:00:00',
      exdates: ['2026-03-09T10:00:00'],
    });
    const march = {
      start: new Date('2026-03-01T00:00:00Z'),
      end: new Date('2026-04-01T00:00:00Z'),
    };
    expect(expandStarts(result, TOKYO, march)).toEqual([
      '2026-03-06T15:00:00.000Z',
      '2026-03-07T15:00:00.000Z',
      '2026-03-08T14:00:00.000Z',
      '2026-03-10T14:00:00.000Z',
    ]);
  });

  it('終日シリーズの Date の EXDATE・originalStart を日単位で動かす → Date のまま、移動先の日の 0:00 になる', () => {
    const master: CalendarEvent = {
      id: 'all-day',
      title: '終日',
      start: '2026-07-01',
      allDay: true,
      rrule: 'FREQ=DAILY;COUNT=5',
      exdates: [new Date('2026-07-01T15:00:00Z')], // 東京 7/2 0:00
    };
    const override: CalendarEvent = {
      id: 'all-day-ov',
      title: '変更済み',
      start: '2026-07-20',
      allDay: true,
      recurringEventId: 'all-day',
      originalStart: new Date('2026-07-03T15:00:00Z'), // 東京 7/4 0:00
    };
    const result = updateEventIn(
      [master, override],
      'all-day',
      { start: '2026-07-03', end: '2026-07-04' }, // 7/1 のオカレンスを 2 日後ろへ
      { occurrenceStart: new Date('2026-06-30T15:00:00Z'), scope: 'all' },
      makeContext(),
    );
    expect(findById(result, 'all-day').exdates).toEqual([new Date('2026-07-03T15:00:00Z')]); // 東京 7/4
    expect(findById(result, 'all-day-ov').originalStart).toEqual(new Date('2026-07-05T15:00:00Z')); // 東京 7/6
    // 7/3〜7/7 のうち 7/4 は除外、7/6 はオーバーライド（7/20 へ移動済み）
    expect(expandKeys(result)).toEqual([
      'all-day@2026-07-02T15:00:00.000Z',
      'all-day@2026-07-04T15:00:00.000Z',
      'all-day@2026-07-06T15:00:00.000Z',
      'all-day-ov@2026-07-19T15:00:00.000Z',
    ]);
  });
});

/** 絶対時刻を、タイムゾーンの現地日時の文字列（`'YYYY-MM-DDTHH:mm'`）にする。 */
function localText(date: Date, timeZone: string): string {
  const wall = getWallClock(date, timeZone);
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${wall.year}-${pad(wall.month)}-${pad(wall.day)}T${pad(wall.hours)}:${pad(wall.minutes)}`;
}

describe('月・年単位の繰り返しを別の日へ動かす', () => {
  const span = { start: new Date('2024-01-01T00:00:00Z'), end: new Date('2033-01-01T00:00:00Z') };

  /** 展開したオカレンスの開始を、東京の現地日時の文字列で返す。 */
  function localStarts(events: readonly CalendarEvent[]): string[] {
    return expandAll(events, TOKYO, span).map((occurrence) => localText(occurrence.start, TOKYO));
  }

  /** 東京の現地日時で書いた月次・年次のマスター（10:00〜11:00）。 */
  function makeSeries(startDate: string, rrule: string, extra: Partial<CalendarEvent> = {}) {
    const master: CalendarEvent = {
      id: 'series',
      title: '定例',
      start: `${startDate}T10:00:00`,
      end: `${startDate}T11:00:00`,
      timeZone: TOKYO,
      rrule,
      ...extra,
    };
    return master;
  }

  it("毎月 3 日の途中のオカレンスを 'all' で前の月の 25 日へ動かす → 全オカレンスが 1 か月前の 25 日になり、除外・置換も同じ回に効く", () => {
    // 2/3・3/3・4/3（除外）・5/3（オーバーライド）・6/3
    const master = makeSeries('2026-02-03', 'FREQ=MONTHLY;BYMONTHDAY=3;COUNT=5', {
      exdates: ['2026-04-03T10:00:00'],
    });
    const override: CalendarEvent = {
      id: 'ov',
      title: '定例（変更）',
      start: '2026-05-03T13:00:00',
      end: '2026-05-03T14:00:00',
      timeZone: TOKYO,
      recurringEventId: 'series',
      originalStart: '2026-05-03T10:00:00',
    };
    const result = updateEventIn(
      [master, override],
      'series',
      { start: '2026-02-25T10:00:00', end: '2026-02-25T11:00:00' },
      { occurrenceStart: new Date('2026-03-03T01:00:00Z'), scope: 'all' },
      makeContext(),
    );
    expect(findById(result, 'series')).toMatchObject({
      start: '2026-01-25T10:00:00',
      end: '2026-01-25T11:00:00',
      rrule: 'FREQ=MONTHLY;BYMONTHDAY=25;COUNT=5',
      exdates: ['2026-03-25T10:00:00'],
    });
    expect(findById(result, 'ov').originalStart).toBe('2026-04-25T10:00:00');
    // 1/25・2/25・3/25（除外）・4/25（オーバーライドが 5/3 13:00 に置換）・5/25
    expect(expandKeys(result, TOKYO, span)).toEqual([
      'series@2026-01-25T01:00:00.000Z',
      'series@2026-02-25T01:00:00.000Z',
      'ov@2026-05-03T04:00:00.000Z',
      'series@2026-05-25T01:00:00.000Z',
    ]);
  });

  it("毎月第 2 火曜の途中のオカレンスを 'all' で同じ月の第 3 木曜へ動かす → 全オカレンスが各月の第 3 木曜になる", () => {
    // 6/9・7/14・8/11（除外）・9/8
    const master = makeSeries('2026-06-09', 'FREQ=MONTHLY;BYDAY=2TU;COUNT=4', {
      exdates: ['2026-08-11T10:00:00'],
    });
    const result = updateEventIn(
      [master],
      'series',
      { start: '2026-07-16T10:00:00', end: '2026-07-16T11:00:00' },
      { occurrenceStart: new Date('2026-07-14T01:00:00Z'), scope: 'all' },
      makeContext(),
    );
    expect(findById(result, 'series')).toMatchObject({
      start: '2026-06-18T10:00:00',
      rrule: 'FREQ=MONTHLY;BYDAY=3TH;COUNT=4',
      exdates: ['2026-08-20T10:00:00'],
    });
    expect(localStarts(result)).toEqual([
      '2026-06-18T10:00',
      '2026-07-16T10:00',
      '2026-09-17T10:00',
    ]);
  });

  it("毎月第 2 火曜の途中のオカレンスを 'thisAndFollowing' で第 3 木曜へ動かす → 新シリーズの除外も各月の第 3 木曜へ動く", () => {
    const master = makeSeries('2026-06-09', 'FREQ=MONTHLY;BYDAY=2TU;COUNT=4', {
      exdates: ['2026-08-11T10:00:00'],
    });
    const result = updateEventIn(
      [master],
      'series',
      { start: '2026-07-16T10:00:00', end: '2026-07-16T11:00:00' },
      { occurrenceStart: new Date('2026-07-14T01:00:00Z'), scope: 'thisAndFollowing' },
      makeContext(),
    );
    expect(findById(result, 'gen-1')).toMatchObject({
      start: '2026-07-16T10:00:00',
      rrule: 'FREQ=MONTHLY;BYDAY=3TH;COUNT=3',
      exdates: ['2026-08-20T10:00:00'],
    });
    expect(localStarts(result)).toEqual([
      '2026-06-09T10:00',
      '2026-07-16T10:00',
      '2026-09-17T10:00',
    ]);
  });

  it('BY* を持たない毎月のシリーズを 31 日へ動かす → 対象は 31 日になり、起点は 31 日のある月へ進む', () => {
    // 2/3・3/3・4/3・5/3。3/3 を 3/31 へ動かす（2 月には 31 日がない）
    const master = makeSeries('2026-02-03', 'FREQ=MONTHLY;COUNT=4');
    const result = updateEventIn(
      [master],
      'series',
      { start: '2026-03-31T10:00:00', end: '2026-03-31T11:00:00' },
      { occurrenceStart: new Date('2026-03-03T01:00:00Z'), scope: 'all' },
      makeContext(),
    );
    expect(findById(result, 'series')).toMatchObject({
      start: '2026-03-31T10:00:00',
      end: '2026-03-31T11:00:00',
      rrule: 'FREQ=MONTHLY;COUNT=4',
    });
    // 31 日のある月にだけオカレンスが生じる
    expect(localStarts(result)).toEqual([
      '2026-03-31T10:00',
      '2026-05-31T10:00',
      '2026-07-31T10:00',
      '2026-08-31T10:00',
    ]);
  });

  it('毎月 3 日を 31 日へ動かす → 31 日のない月を指していた除外は、その月の末日になる', () => {
    // 1/3・2/3・3/3・4/3（除外）。3/3 を 3/31 へ動かす
    const master = makeSeries('2026-01-03', 'FREQ=MONTHLY;BYMONTHDAY=3;COUNT=4', {
      exdates: ['2026-04-03T10:00:00'],
    });
    const result = updateEventIn(
      [master],
      'series',
      { start: '2026-03-31T10:00:00', end: '2026-03-31T11:00:00' },
      { occurrenceStart: new Date('2026-03-03T01:00:00Z'), scope: 'all' },
      makeContext(),
    );
    expect(findById(result, 'series')).toMatchObject({
      start: '2026-01-31T10:00:00',
      rrule: 'FREQ=MONTHLY;BYMONTHDAY=31;COUNT=4',
      exdates: ['2026-04-30T10:00:00'],
    });
    expect(localStarts(result).slice(0, 2)).toEqual(['2026-01-31T10:00', '2026-03-31T10:00']);
  });

  it('毎月第 1 木曜を第 5 木曜へ動かす → 起点は第 5 木曜のある月へ進む', () => {
    // 8/6・9/3・10/1・11/5。10/1 を 10/29（第 5 木曜）へ動かす（8 月・9 月には第 5 木曜がない）
    const master = makeSeries('2026-08-06', 'FREQ=MONTHLY;BYDAY=1TH;COUNT=4');
    const result = updateEventIn(
      [master],
      'series',
      { start: '2026-10-29T10:00:00', end: '2026-10-29T11:00:00' },
      { occurrenceStart: new Date('2026-10-01T01:00:00Z'), scope: 'all' },
      makeContext(),
    );
    expect(findById(result, 'series')).toMatchObject({
      start: '2026-10-29T10:00:00',
      rrule: 'FREQ=MONTHLY;BYDAY=5TH;COUNT=4',
    });
    expect(localStarts(result).slice(0, 2)).toEqual(['2026-10-29T10:00', '2026-12-31T10:00']);
  });

  it('毎年 3 月 1 日を 2 月 29 日へ動かす → 起点はうるう年の 2 月 29 日へ進む', () => {
    const master = makeSeries('2025-03-01', 'FREQ=YEARLY;COUNT=5');
    const result = updateEventIn(
      [master],
      'series',
      { start: '2028-02-29T10:00:00', end: '2028-02-29T11:00:00' },
      { occurrenceStart: new Date('2028-03-01T01:00:00Z'), scope: 'all' },
      makeContext(),
    );
    expect(findById(result, 'series')).toMatchObject({
      start: '2028-02-29T10:00:00',
      end: '2028-02-29T11:00:00',
      rrule: 'FREQ=YEARLY;COUNT=5',
    });
    expect(localStarts(result).slice(0, 2)).toEqual(['2028-02-29T10:00', '2032-02-29T10:00']);
  });

  it('月末から数える BYMONTHDAY（対応しない形）を別の月へ動かす → 同じ日数だけ動かし、ルールはそのまま残る', () => {
    const master = makeSeries('2026-01-31', 'FREQ=MONTHLY;BYMONTHDAY=-1;COUNT=3');
    const result = updateEventIn(
      [master],
      'series',
      { start: '2026-03-03T10:00:00', end: '2026-03-03T11:00:00' },
      { occurrenceStart: new Date('2026-02-28T01:00:00Z'), scope: 'all' },
      makeContext(),
    );
    // 2/28 → 3/3 は 3 日後ろ。起点（1/31）も 3 日後ろへ動く
    expect(findById(result, 'series')).toMatchObject({
      start: '2026-02-03T10:00:00',
      rrule: 'FREQ=MONTHLY;BYMONTHDAY=-1;COUNT=3',
    });
  });
});

describe('月・年単位の繰り返しの移動で保たれる対応', () => {
  /** 月内の位置の種類（日 / 月初から数えた第 n 曜日 / 月末から数えた第 n 曜日）。 */
  type PositionKind = 'day' | 'fromStart' | 'fromEnd';

  interface Shape {
    label: string;
    rrule: string;
    startDate: string;
    position: PositionKind;
  }

  // 2026 年 1 月: 1/13 は第 2 火曜、1/30 は最終金曜
  const shapes: readonly Shape[] = [
    { label: '毎月（BY* なし）', rrule: 'FREQ=MONTHLY', startDate: '2026-01-10', position: 'day' },
    {
      label: '毎月 10 日',
      rrule: 'FREQ=MONTHLY;BYMONTHDAY=10',
      startDate: '2026-01-10',
      position: 'day',
    },
    {
      label: '隔月 10 日',
      rrule: 'FREQ=MONTHLY;INTERVAL=2;BYMONTHDAY=10',
      startDate: '2026-01-10',
      position: 'day',
    },
    {
      label: '毎月第 2 火曜',
      rrule: 'FREQ=MONTHLY;BYDAY=2TU',
      startDate: '2026-01-13',
      position: 'fromStart',
    },
    {
      label: '毎月最終金曜',
      rrule: 'FREQ=MONTHLY;BYDAY=-1FR',
      startDate: '2026-01-30',
      position: 'fromEnd',
    },
    { label: '毎年（BY* なし）', rrule: 'FREQ=YEARLY', startDate: '2026-01-10', position: 'day' },
    {
      label: '毎年 1 月 10 日',
      rrule: 'FREQ=YEARLY;BYMONTH=1;BYMONTHDAY=10',
      startDate: '2026-01-10',
      position: 'day',
    },
  ];

  /** 対象オカレンスを動かす日数と、時間指定の場合の移動先の時刻。 */
  const moves: readonly { days: number; time: string }[] = [
    { days: 7, time: '09:00' }, // 同じ月の中
    { days: -5, time: '13:30' }, // 同じ月の中（時刻も変える）
    { days: 33, time: '09:00' }, // 翌月
    { days: -33, time: '13:30' }, // 前月（時刻も変える）
    { days: 61, time: '08:15' }, // 2 か月先
  ];

  const wide = { start: new Date('2025-01-01T00:00:00Z'), end: new Date('2033-01-01T00:00:00Z') };

  /** `'YYYY-MM-DD'` の年・月・日。 */
  function dateParts(text: string): { year: number; month: number; day: number } {
    return {
      year: Number(text.slice(0, 4)),
      month: Number(text.slice(5, 7)),
      day: Number(text.slice(8, 10)),
    };
  }

  /** `'YYYY-MM-DD'` に日数を足す。 */
  function addDays(text: string, amount: number): string {
    const { year, month, day } = dateParts(text);
    return new Date(Date.UTC(year, month - 1, day + amount)).toISOString().slice(0, 10);
  }

  /** その月の日数。 */
  function daysInMonth(text: string): number {
    const { year, month } = dateParts(text);
    return new Date(Date.UTC(year, month, 0)).getUTCDate();
  }

  /** 年と月を通し番号にする（月をまたぐ移動量の比較用）。 */
  function monthIndex(text: string): number {
    const { year, month } = dateParts(text);
    return year * 12 + month;
  }

  /** 日付の月内の位置を、比較できる文字列にする。 */
  function positionOf(text: string, kind: PositionKind): string {
    const { year, month, day } = dateParts(text);
    if (kind === 'day') {
      return `${day} 日`;
    }
    const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
    const ordinal =
      kind === 'fromStart'
        ? Math.floor((day - 1) / 7) + 1
        : -(Math.floor((daysInMonth(text) - day) / 7) + 1);
    return `第 ${ordinal} / 曜日 ${weekday}`;
  }

  /** どの月にもある位置になるよう、移動先の日付を週単位でずらす。 */
  function existingEveryMonth(text: string, kind: PositionKind): string {
    const { day } = dateParts(text);
    if (kind === 'fromEnd') {
      return daysInMonth(text) - day > 27 ? addDays(text, 7) : text;
    }
    return day > 28 ? addDays(text, -7) : text;
  }

  /** 展開したオカレンスの開始時刻（絶対時刻）を返す。 */
  function starts(events: readonly CalendarEvent[], zone: string): Date[] {
    return expandAll(events, zone, wide).map((occurrence) => occurrence.start);
  }

  /** 除外を持たないイベントの複製を返す。 */
  function withoutExdates(event: CalendarEvent): CalendarEvent {
    const { exdates: _exdates, ...rest } = event;
    return rest;
  }

  /** `all` の各要素が `kept` に残っていない位置（除外された回）の一覧を返す。 */
  function missingIndices(all: readonly Date[], kept: readonly Date[]): number[] {
    const times = new Set(kept.map((date) => date.getTime()));
    return all.flatMap((date, index) => (times.has(date.getTime()) ? [] : [index]));
  }

  describe.each([TOKYO, NY, SYDNEY])('イベントと表示のタイムゾーンが %s', (zone) => {
    describe.each(['timed', 'allDay'] as const)('%s のシリーズ', (kind) => {
      it.each(['all', 'thisAndFollowing'] as const)(
        "'%s' で動かす → 対象は移動先に、各回は同じ月数だけ先の同じ位置になり、回数・除外・置換の対応が保たれる",
        (scope) => {
          for (const shape of shapes) {
            for (const bound of ['COUNT', 'UNTIL'] as const) {
              for (const targetIndex of [0, 2]) {
                for (const move of moves) {
                  const label = `${shape.label} / ${bound} / ${targetIndex + 1} 回目 / ${move.days} 日`;
                  const base: CalendarEvent =
                    kind === 'timed'
                      ? {
                          id: 'm',
                          title: '定例',
                          start: `${shape.startDate}T09:00:00`,
                          end: `${shape.startDate}T10:00:00`,
                          timeZone: zone,
                          rrule: `${shape.rrule};COUNT=5`,
                        }
                      : {
                          id: 'm',
                          title: '定例',
                          start: shape.startDate,
                          allDay: true,
                          timeZone: zone,
                          rrule: `${shape.rrule};COUNT=5`,
                        };
                  const oldStarts = starts([base], zone);
                  expect(oldStarts, label).toHaveLength(5);
                  const oldLocal = oldStarts.map((date) => localText(date, zone));
                  const at = (list: readonly Date[], index: number): Date => {
                    const found = list[index];
                    if (found === undefined) {
                      throw new Error(`${label}: ${index} 番目のオカレンスがありません`);
                    }
                    return found;
                  };

                  // 終了条件（5 回目までを含む UNTIL）・除外（4 回目）・オーバーライド（2 回目）を付ける
                  const lastLocal = oldLocal[4] ?? '';
                  const until =
                    kind === 'timed'
                      ? `${lastLocal.replace(/[-:]/g, '')}00Z`
                      : lastLocal.slice(0, 10).replace(/-/g, '');
                  const excludedLocal = oldLocal[3] ?? '';
                  const overriddenLocal = oldLocal[1] ?? '';
                  const master: CalendarEvent = {
                    ...base,
                    rrule:
                      bound === 'COUNT'
                        ? `${shape.rrule};COUNT=5`
                        : `${shape.rrule};UNTIL=${until}`,
                    exdates: [kind === 'timed' ? at(oldStarts, 3) : excludedLocal.slice(0, 10)],
                  };
                  const override: CalendarEvent =
                    kind === 'timed'
                      ? {
                          id: 'ov',
                          title: '変更済み',
                          start: new Date(at(oldStarts, 1).getTime() + 2 * 3_600_000),
                          end: new Date(at(oldStarts, 1).getTime() + 3 * 3_600_000),
                          timeZone: zone,
                          recurringEventId: 'm',
                          originalStart: at(oldStarts, 1),
                        }
                      : {
                          id: 'ov',
                          title: '変更済み',
                          start: overriddenLocal.slice(0, 10),
                          allDay: true,
                          timeZone: zone,
                          recurringEventId: 'm',
                          originalStart: overriddenLocal.slice(0, 10),
                        };
                  expect(starts([master], zone), label).toHaveLength(4);

                  // 対象オカレンスの移動先
                  const targetLocal = oldLocal[targetIndex] ?? '';
                  const newDate = existingEveryMonth(
                    addDays(targetLocal.slice(0, 10), move.days),
                    shape.position,
                  );
                  const [hours = '09', minutes = '00'] = move.time.split(':');
                  const patch: CalendarEventPatch =
                    kind === 'timed'
                      ? {
                          start: `${newDate}T${move.time}:00`,
                          end: `${newDate}T${String(Number(hours) + 1).padStart(2, '0')}:${minutes}:00`,
                        }
                      : { start: newDate, end: addDays(newDate, 1) };
                  const newTargetLocal =
                    kind === 'timed' ? `${newDate}T${move.time}` : `${newDate}T00:00`;
                  const monthDelta = monthIndex(newDate) - monthIndex(targetLocal);

                  const result = updateEventIn(
                    [master, override],
                    'm',
                    patch,
                    { occurrenceStart: at(oldStarts, targetIndex), scope },
                    makeContext({ displayTimeZone: zone }),
                  );

                  // 新しいシリーズ（'thisAndFollowing' で途中の回を対象にした場合は分割後のシリーズ）
                  const splits = scope === 'thisAndFollowing' && targetIndex > 0;
                  const offset = splits ? targetIndex : 0;
                  const moved = findById(result, splits ? 'gen-1' : 'm');
                  const tailLocal = oldLocal.slice(offset);
                  const newStarts = starts([withoutExdates(moved)], zone);
                  const newLocal = newStarts.map((date) => localText(date, zone));

                  // 回数は変わらず、対象は移動先ちょうどになる
                  expect(newLocal, label).toHaveLength(tailLocal.length);
                  expect(newLocal[targetIndex - offset], label).toBe(newTargetLocal);
                  // 各回は「元の回の月 + 動かした月数」の月の、移動先と同じ位置・同じ時刻になる
                  expect(
                    newLocal.map((text) => monthIndex(text)),
                    label,
                  ).toEqual(tailLocal.map((text) => monthIndex(text) + monthDelta));
                  expect(
                    newLocal.map((text) => `${positionOf(text, shape.position)} ${text.slice(11)}`),
                    label,
                  ).toEqual(
                    newLocal.map(
                      () => `${positionOf(newDate, shape.position)} ${newTargetLocal.slice(11)}`,
                    ),
                  );
                  // 除外は同じ回（元の 4 回目）に効く
                  expect(missingIndices(newStarts, starts([moved], zone)), label).toEqual([
                    3 - offset,
                  ]);
                  // オーバーライドは同じ回（元の 2 回目）を置き換える
                  const replaced = expandAll(result, zone, wide).find(
                    (occurrence) => occurrence.eventId === 'ov',
                  );
                  if (replaced === undefined) {
                    throw new Error(`${label}: オーバーライドのオカレンスがありません`);
                  }
                  if (offset > 1) {
                    // 分割点より前のオーバーライドは旧シリーズに残る
                    expect(findById(result, 'ov').recurringEventId, label).toBe('m');
                    expect(replaced.originalStart.getTime(), label).toBe(
                      at(oldStarts, 1).getTime(),
                    );
                  } else {
                    expect(findById(result, 'ov').recurringEventId, label).toBe(moved.id);
                    expect(
                      newStarts
                        .map((date) => date.getTime())
                        .indexOf(replaced.originalStart.getTime()),
                      label,
                    ).toBe(1 - offset);
                  }
                }
              }
            }
          }
        },
      );
    });
  });
});

describe('対象とルールのオカレンスで時刻が異なるシリーズの移動', () => {
  const july = { start: new Date('2026-07-01T00:00:00Z'), end: new Date('2026-07-24T00:00:00Z') };

  it('深夜 23:00 の毎週月・水と 10:00 の臨時回。臨時回を 2 時間後ろへ動かす → ルールのオカレンスは翌日の 1:00 になり、曜日が火・木へ回る', () => {
    const master: CalendarEvent = {
      id: 'm',
      title: '夜間',
      start: '2026-07-06T23:00:00',
      timeZone: TOKYO,
      rrule: 'FREQ=WEEKLY;BYDAY=MO,WE',
      rdates: ['2026-07-09T10:00:00'],
      exdates: ['2026-07-15T23:00:00'],
    };
    const result = updateEventIn(
      [master],
      'm',
      { start: '2026-07-09T12:00:00' },
      { occurrenceStart: new Date('2026-07-09T01:00:00Z'), scope: 'all' },
      makeContext(),
    );
    expect(findById(result, 'm')).toMatchObject({
      start: '2026-07-07T01:00:00',
      rrule: 'FREQ=WEEKLY;BYDAY=TU,TH',
      exdates: ['2026-07-16T01:00:00'],
      rdates: ['2026-07-09T12:00:00'],
    });
    // 元の各回（7/6・7/8・7/9 臨時・7/13・7/15 除外・7/20・7/22）が 2 時間ずつ後ろへ動く
    expect(expandStarts(result, TOKYO, july)).toEqual([
      '2026-07-06T16:00:00.000Z', // 7/7 1:00
      '2026-07-08T16:00:00.000Z', // 7/9 1:00
      '2026-07-09T03:00:00.000Z', // 7/9 12:00（臨時回）
      '2026-07-13T16:00:00.000Z', // 7/14 1:00
      '2026-07-20T16:00:00.000Z', // 7/21 1:00
      '2026-07-22T16:00:00.000Z', // 7/23 1:00
    ]);
  });

  it('9:00 の毎週月・水と 23:00 の臨時回。臨時回を翌日の 1:00 へ動かす → ルールのオカレンスは同じ日の 11:00 になり、曜日は変わらない', () => {
    const master: CalendarEvent = {
      id: 'm',
      title: '朝',
      start: '2026-07-06T09:00:00',
      timeZone: TOKYO,
      rrule: 'FREQ=WEEKLY;BYDAY=MO,WE',
      rdates: ['2026-07-09T23:00:00'],
      exdates: ['2026-07-15T09:00:00'],
    };
    const result = updateEventIn(
      [master],
      'm',
      { start: '2026-07-10T01:00:00' },
      { occurrenceStart: new Date('2026-07-09T14:00:00Z'), scope: 'all' },
      makeContext(),
    );
    expect(findById(result, 'm')).toMatchObject({
      start: '2026-07-06T11:00:00',
      rrule: 'FREQ=WEEKLY;BYDAY=MO,WE',
      exdates: ['2026-07-15T11:00:00'],
      rdates: ['2026-07-10T01:00:00'],
    });
    expect(expandStarts(result, TOKYO, july)).toEqual([
      '2026-07-06T02:00:00.000Z', // 7/6 11:00
      '2026-07-08T02:00:00.000Z', // 7/8 11:00
      '2026-07-09T16:00:00.000Z', // 7/10 1:00（臨時回）
      '2026-07-13T02:00:00.000Z', // 7/13 11:00
      '2026-07-20T02:00:00.000Z', // 7/20 11:00
      '2026-07-22T02:00:00.000Z', // 7/22 11:00
    ]);
  });

  it('起点（21:00）が BYHOUR=22 と一致しないシリーズを 2 時間後ろへ動かす → 各回が 2 時間後ろへ動き、起点は動かした最初のオカレンスになる', () => {
    // 7/6・7/13・7/20 の 22:00
    const master: CalendarEvent = {
      id: 'm',
      title: '夜間',
      start: '2026-07-06T21:00:00',
      timeZone: TOKYO,
      rrule: 'FREQ=WEEKLY;BYHOUR=22;COUNT=3',
    };
    const range = {
      start: new Date('2026-07-01T00:00:00Z'),
      end: new Date('2026-08-10T00:00:00Z'),
    };
    expect(expandStarts([master], TOKYO, range)).toEqual([
      '2026-07-06T13:00:00.000Z',
      '2026-07-13T13:00:00.000Z',
      '2026-07-20T13:00:00.000Z',
    ]);
    const result = updateEventIn(
      [master],
      'm',
      { start: '2026-07-14T00:00:00' },
      { occurrenceStart: new Date('2026-07-13T13:00:00Z'), scope: 'all' },
      makeContext(),
    );
    expect(findById(result, 'm')).toMatchObject({
      start: '2026-07-07T00:00:00',
      rrule: 'FREQ=WEEKLY;BYHOUR=0;COUNT=3',
    });
    expect(expandStarts(result, TOKYO, range)).toEqual([
      '2026-07-06T15:00:00.000Z', // 7/7 0:00
      '2026-07-13T15:00:00.000Z', // 7/14 0:00
      '2026-07-20T15:00:00.000Z', // 7/21 0:00
    ]);
  });

  it('起点がルールに一致しなくても、動かした起点から同じオカレンスが生じる → 起点は同じだけ動く', () => {
    // 起点は水曜 7/1。オカレンスは金曜 7/3・10・17。7/10 を土曜 7/11 へ動かす
    const master = makeMaster({ rrule: 'FREQ=WEEKLY;BYDAY=FR;COUNT=3' });
    const result = moveOccurrenceIn(
      [master],
      'master-1',
      {
        occurrenceStart: new Date('2026-07-10T00:00:00Z'),
        newStart: new Date('2026-07-11T00:00:00Z'),
        scope: 'all',
      },
      makeContext(),
    );
    expect(findById(result, 'master-1')).toMatchObject({
      start: new Date('2026-07-02T00:00:00Z'),
      rrule: 'FREQ=WEEKLY;BYDAY=SA;COUNT=3',
    });
    expect(expandStarts(result)).toEqual([
      '2026-07-04T00:00:00.000Z',
      '2026-07-11T00:00:00.000Z',
      '2026-07-18T00:00:00.000Z',
    ]);
  });

  it('時刻の異なる臨時回を対象に、時間指定のシリーズを終日へ変換する → UNTIL はルールのオカレンスの時刻を基準に動き、最後の日が残る', () => {
    // 毎日 9:00（7/1〜7/5）と、7/3 15:00 の臨時回
    const master: CalendarEvent = {
      id: 'm',
      title: '朝会',
      start: '2026-07-01T09:00:00',
      end: '2026-07-01T10:00:00',
      timeZone: TOKYO,
      rrule: 'FREQ=DAILY;UNTIL=20260705T090000Z',
      rdates: ['2026-07-03T15:00:00'],
    };
    const result = updateEventIn(
      [master],
      'm',
      { start: '2026-07-03', end: '2026-07-04', allDay: true },
      { occurrenceStart: new Date('2026-07-03T06:00:00Z'), scope: 'all' },
      makeContext(),
    );
    expect(findById(result, 'm')).toMatchObject({
      start: '2026-07-01',
      end: '2026-07-02',
      allDay: true,
      rrule: 'FREQ=DAILY;UNTIL=20260705T000000Z',
    });
    // 東京の 7/1〜7/5 の 0:00（7/3 の臨時回は同じ日のオカレンスと重なる）
    expect(expandStarts(result)).toEqual([
      '2026-06-30T15:00:00.000Z',
      '2026-07-01T15:00:00.000Z',
      '2026-07-02T15:00:00.000Z',
      '2026-07-03T15:00:00.000Z',
      '2026-07-04T15:00:00.000Z',
    ]);
  });
});

describe("ルールに一致しない RDATE を対象にした 'thisAndFollowing'", () => {
  const range = { start: new Date('2026-07-01T00:00:00Z'), end: new Date('2026-08-10T00:00:00Z') };

  /** 毎週月曜 9:00〜10:00（7/6・13・20・27）と、木曜 7/9 9:00 の臨時回。 */
  function makeMondays(overrides: Partial<CalendarEvent> = {}): CalendarEvent {
    return {
      id: 'm',
      title: '週次',
      start: '2026-07-06T09:00:00',
      end: '2026-07-06T10:00:00',
      timeZone: TOKYO,
      rrule: 'FREQ=WEEKLY;BYDAY=MO;COUNT=4',
      rdates: ['2026-07-09T09:00:00'],
      ...overrides,
    };
  }

  const thursday = { occurrenceStart: new Date('2026-07-09T00:00:00Z'), scope: 'thisAndFollowing' };

  it('日時を変えない変更 → 新シリーズは臨時回と、それより後のルールのオカレンスをすべて持つ', () => {
    const result = updateEventIn(
      [makeMondays()],
      'm',
      { title: '週次（改称）' },
      { ...thursday, scope: 'thisAndFollowing' },
      makeContext(),
    );
    // 起点は分割点より後の最初のルールのオカレンス（7/13）。臨時回は rdates で引き継ぐ
    expect(findById(result, 'gen-1')).toEqual({
      id: 'gen-1',
      title: '週次（改称）',
      start: '2026-07-13T09:00:00',
      end: '2026-07-13T10:00:00',
      timeZone: TOKYO,
      rrule: 'FREQ=WEEKLY;BYDAY=MO;COUNT=3',
      rdates: ['2026-07-09T09:00:00'],
    });
    expect(expandKeys(result, TOKYO, range)).toEqual([
      'm@2026-07-06T00:00:00.000Z',
      'gen-1@2026-07-09T00:00:00.000Z',
      'gen-1@2026-07-13T00:00:00.000Z',
      'gen-1@2026-07-20T00:00:00.000Z',
      'gen-1@2026-07-27T00:00:00.000Z',
    ]);
  });

  it('BYDAY を持たない毎週のシリーズ → 新シリーズは元の曜日・時刻のまま続き、分割点より後の除外も効き続ける', () => {
    // 毎週月曜 9:00（7/6・13・20 除外・27）と、木曜 7/9 15:00 の臨時回
    const master = makeMondays({
      rrule: 'FREQ=WEEKLY;COUNT=4',
      rdates: ['2026-07-09T15:00:00'],
      exdates: ['2026-07-20T09:00:00'],
    });
    const result = updateEventIn(
      [master],
      'm',
      { title: '週次（改称）' },
      { occurrenceStart: new Date('2026-07-09T06:00:00Z'), scope: 'thisAndFollowing' },
      makeContext(),
    );
    expect(findById(result, 'gen-1')).toMatchObject({
      start: '2026-07-13T09:00:00',
      rrule: 'FREQ=WEEKLY;COUNT=3',
      rdates: ['2026-07-09T15:00:00'],
      exdates: ['2026-07-20T09:00:00'],
    });
    expect(expandKeys(result, TOKYO, range)).toEqual([
      'm@2026-07-06T00:00:00.000Z',
      'gen-1@2026-07-09T06:00:00.000Z',
      'gen-1@2026-07-13T00:00:00.000Z',
      'gen-1@2026-07-27T00:00:00.000Z',
    ]);
  });

  it('臨時回を 1 時間後ろへ動かす → 新シリーズの臨時回もルールのオカレンスも 1 時間後ろへ動く', () => {
    const result = updateEventIn(
      [makeMondays()],
      'm',
      { start: '2026-07-09T10:00:00', end: '2026-07-09T11:30:00' },
      { ...thursday, scope: 'thisAndFollowing' },
      makeContext(),
    );
    expect(findById(result, 'gen-1')).toMatchObject({
      start: '2026-07-13T10:00:00',
      end: '2026-07-13T11:30:00',
      rrule: 'FREQ=WEEKLY;BYDAY=MO;COUNT=3',
      rdates: ['2026-07-09T10:00:00'],
    });
    expect(expandKeys(result, TOKYO, range)).toEqual([
      'm@2026-07-06T00:00:00.000Z',
      'gen-1@2026-07-09T01:00:00.000Z',
      'gen-1@2026-07-13T01:00:00.000Z',
      'gen-1@2026-07-20T01:00:00.000Z',
      'gen-1@2026-07-27T01:00:00.000Z',
    ]);
  });

  it('分割点より後にルールのオカレンスが残っていない（UNTIL より後の臨時回） → 新しいイベントは rrule を持たず、臨時回を起点にする', () => {
    // 毎週月曜（7/6・13 まで）と、7/23 の臨時回
    const master = makeMondays({
      rrule: 'FREQ=WEEKLY;BYDAY=MO;UNTIL=20260713T090000Z',
      rdates: ['2026-07-23T09:00:00'],
    });
    const result = updateEventIn(
      [master],
      'm',
      { title: '臨時' },
      { occurrenceStart: new Date('2026-07-23T00:00:00Z'), scope: 'thisAndFollowing' },
      makeContext(),
    );
    const created = findById(result, 'gen-1');
    expect(Object.hasOwn(created, 'rrule')).toBe(false);
    expect(expandKeys(result, TOKYO, range)).toEqual([
      'm@2026-07-06T00:00:00.000Z',
      'm@2026-07-13T00:00:00.000Z',
      'gen-1@2026-07-23T00:00:00.000Z',
    ]);
  });

  it('パッチが rrule を指定する → 新シリーズは臨時回を起点に、指定したルールで繰り返す', () => {
    const result = updateEventIn(
      [makeMondays()],
      'm',
      { rrule: 'FREQ=DAILY;COUNT=2' },
      { ...thursday, scope: 'thisAndFollowing' },
      makeContext(),
    );
    const created = findById(result, 'gen-1');
    expect(created.rrule).toBe('FREQ=DAILY;COUNT=2');
    expect(Object.hasOwn(created, 'rdates')).toBe(false);
    expect(expandKeys(result, TOKYO, range)).toEqual([
      'm@2026-07-06T00:00:00.000Z',
      'gen-1@2026-07-09T00:00:00.000Z',
      'gen-1@2026-07-10T00:00:00.000Z',
    ]);
  });

  describe('起点より前に臨時回を持つシリーズ（分割後の新シリーズ）への操作', () => {
    /** 7/9（臨時回）・7/13・7/20・7/27 を持つ新シリーズ gen-1 と、7/6 だけの旧シリーズ。 */
    function splitAtThursday(context: MutationContext): CalendarEvent[] {
      return updateEventIn(
        [makeMondays()],
        'm',
        { title: '週次（改称）' },
        { ...thursday, scope: 'thisAndFollowing' },
        context,
      );
    }

    it("起点のオカレンス（7/13）から 'thisAndFollowing' で削除する → 起点より前の臨時回は残る", () => {
      const context = makeContext();
      const result = deleteEventIn(
        splitAtThursday(context),
        'gen-1',
        { occurrenceStart: new Date('2026-07-13T00:00:00Z'), scope: 'thisAndFollowing' },
        context,
      );
      expect(expandKeys(result, TOKYO, range)).toEqual([
        'm@2026-07-06T00:00:00.000Z',
        'gen-1@2026-07-09T00:00:00.000Z',
      ]);
    });

    it("途中のオカレンス（7/20）で 'thisAndFollowing' の変更をする → 残り回数を引き継いで分割する", () => {
      const context = makeContext();
      const result = updateEventIn(
        splitAtThursday(context),
        'gen-1',
        { title: '週次（後半）' },
        { occurrenceStart: new Date('2026-07-20T00:00:00Z'), scope: 'thisAndFollowing' },
        context,
      );
      expect(findById(result, 'gen-2').rrule).toBe('FREQ=WEEKLY;BYDAY=MO;COUNT=2');
      expect(expandKeys(result, TOKYO, range)).toEqual([
        'm@2026-07-06T00:00:00.000Z',
        'gen-1@2026-07-09T00:00:00.000Z',
        'gen-1@2026-07-13T00:00:00.000Z',
        'gen-2@2026-07-20T00:00:00.000Z',
        'gen-2@2026-07-27T00:00:00.000Z',
      ]);
    });

    it("臨時回（7/9）を 'all' で 1 時間後ろへ動かす → 起点とルールのオカレンスも 1 時間後ろへ動く", () => {
      const context = makeContext();
      const result = updateEventIn(
        splitAtThursday(context),
        'gen-1',
        { start: '2026-07-09T10:00:00', end: '2026-07-09T11:00:00' },
        { occurrenceStart: new Date('2026-07-09T00:00:00Z'), scope: 'all' },
        context,
      );
      expect(findById(result, 'gen-1')).toMatchObject({
        start: '2026-07-13T10:00:00',
        rdates: ['2026-07-09T10:00:00'],
      });
      expect(expandKeys(result, TOKYO, range)).toEqual([
        'm@2026-07-06T00:00:00.000Z',
        'gen-1@2026-07-09T01:00:00.000Z',
        'gen-1@2026-07-13T01:00:00.000Z',
        'gen-1@2026-07-20T01:00:00.000Z',
        'gen-1@2026-07-27T01:00:00.000Z',
      ]);
    });

    it("臨時回（7/9）を 'this' で変更する → その回だけがオーバーライドになる", () => {
      const context = makeContext();
      const result = updateEventIn(
        splitAtThursday(context),
        'gen-1',
        { title: '臨時回' },
        { occurrenceStart: new Date('2026-07-09T00:00:00Z'), scope: 'this' },
        context,
      );
      expect(
        expandAll(result, TOKYO, range).map((o) => `${o.event.title}@${o.start.toISOString()}`),
      ).toEqual([
        '週次@2026-07-06T00:00:00.000Z',
        '臨時回@2026-07-09T00:00:00.000Z',
        '週次（改称）@2026-07-13T00:00:00.000Z',
        '週次（改称）@2026-07-20T00:00:00.000Z',
        '週次（改称）@2026-07-27T00:00:00.000Z',
      ]);
    });
  });
});

describe('対象より前のオカレンスがすべて除外済みのシリーズ', () => {
  const second = { occurrenceStart: new Date('2026-07-02T00:00:00Z'), scope: 'thisAndFollowing' };

  /** 毎朝 9:00（7/1〜7/5）。最初の 7/1 は除外済み。 */
  function makeFirstExcluded(overrides: Partial<CalendarEvent> = {}): CalendarEvent {
    return makeMaster({
      rrule: 'FREQ=DAILY;COUNT=5',
      exdates: [new Date('2026-07-01T00:00:00Z')],
      ...overrides,
    });
  }

  it("'thisAndFollowing' で削除する → シリーズ全体を削除する（オカレンスのないマスターを残さない）", () => {
    const result = deleteEventIn(
      [makeFirstExcluded()],
      'master-1',
      { ...second, scope: 'thisAndFollowing' },
      makeContext(),
    );
    expect(result).toEqual([]);
  });

  it("'thisAndFollowing' で変更する → 分割せず、シリーズ全体へ適用する", () => {
    const result = updateEventIn(
      [makeFirstExcluded()],
      'master-1',
      { title: '朝会（改称）' },
      { ...second, scope: 'thisAndFollowing' },
      makeContext(),
    );
    expect(result).toEqual([makeFirstExcluded({ title: '朝会（改称）' })]);
  });

  it('対象より前の RDATE も除外済み → シリーズ全体を削除する', () => {
    // 起点（水曜 7/1）は毎週金曜のルールに一致しない。臨時回 7/2 は除外済みで、最初のオカレンスは 7/3
    const master = makeMaster({
      rrule: 'FREQ=WEEKLY;BYDAY=FR;COUNT=3',
      rdates: [new Date('2026-07-02T00:00:00Z')],
      exdates: [new Date('2026-07-02T00:00:00Z')],
    });
    const result = deleteEventIn(
      [master],
      'master-1',
      { occurrenceStart: new Date('2026-07-03T00:00:00Z'), scope: 'thisAndFollowing' },
      makeContext(),
    );
    expect(result).toEqual([]);
  });

  it('RDATE のみのシリーズで起点が除外済み → 最初の臨時回からの削除はシリーズ全体を削除する', () => {
    const master: CalendarEvent = {
      id: 'rdates-only',
      title: '不定期',
      start: new Date('2026-07-01T00:00:00Z'),
      end: new Date('2026-07-01T01:00:00Z'),
      rdates: [new Date('2026-07-03T00:00:00Z'), new Date('2026-07-05T00:00:00Z')],
      exdates: [new Date('2026-07-01T00:00:00Z')],
    };
    const result = deleteEventIn(
      [master],
      'rdates-only',
      { occurrenceStart: new Date('2026-07-03T00:00:00Z'), scope: 'thisAndFollowing' },
      makeContext(),
    );
    expect(result).toEqual([]);
  });

  it('終日シリーズでも、除外済みの回だけが前にあればシリーズ全体を削除する', () => {
    const master: CalendarEvent = {
      id: 'all-day',
      title: '終日',
      start: '2026-07-01',
      allDay: true,
      rrule: 'FREQ=DAILY;COUNT=5',
      exdates: ['2026-07-01'],
    };
    const result = deleteEventIn(
      [master],
      'all-day',
      { occurrenceStart: new Date('2026-07-01T15:00:00Z'), scope: 'thisAndFollowing' }, // 東京 7/2 0:00
      makeContext(),
    );
    expect(result).toEqual([]);
  });

  it('対象より前の回がオーバーライドで置き換えられている（除外ではない） → その回を残して打ち切る', () => {
    const master = makeMaster({ rrule: 'FREQ=DAILY;COUNT=5' });
    const override = makeOverride({
      id: 'ov-1',
      start: new Date('2026-07-01T02:00:00Z'),
      end: new Date('2026-07-01T03:00:00Z'),
      originalStart: new Date('2026-07-01T00:00:00Z'),
    });
    const result = deleteEventIn(
      [master, override],
      'master-1',
      { ...second, scope: 'thisAndFollowing' },
      makeContext(),
    );
    expect(result.map((event) => event.id)).toEqual(['master-1', 'ov-1']);
    expect(expandKeys(result)).toEqual(['ov-1@2026-07-01T02:00:00.000Z']);
  });

  it('除外済みの回と、除外されていない回の両方が前にある → 分割する', () => {
    const result = updateEventIn(
      [makeFirstExcluded()],
      'master-1',
      { title: '朝会（改称）' },
      { occurrenceStart: new Date('2026-07-03T00:00:00Z'), scope: 'thisAndFollowing' },
      makeContext(),
    );
    expect(result.map((event) => event.id)).toEqual(['master-1', 'gen-1']);
    expect(expandKeys(result)).toEqual([
      'master-1@2026-07-02T00:00:00.000Z',
      'gen-1@2026-07-03T00:00:00.000Z',
      'gen-1@2026-07-04T00:00:00.000Z',
      'gen-1@2026-07-05T00:00:00.000Z',
    ]);
  });
});

describe('動かした起点が DST の切り替えで存在しない時刻に当たるシリーズ', () => {
  const march = { start: new Date('2026-03-07T00:00:00Z'), end: new Date('2026-03-20T00:00:00Z') };

  it('ニューヨークの毎日 1:30 を 2:30 へ動かす（3/8 の 2:30 は存在しない） → 全オカレンスが 3:30 になり、除外・置換も同じ回に効く', () => {
    // 3/8〜3/12 の 1:30。3/10 は除外、3/11 はオーバーライド
    const master: CalendarEvent = {
      id: 'm',
      title: '深夜',
      start: '2026-03-08T01:30:00',
      end: '2026-03-08T01:45:00',
      rrule: 'FREQ=DAILY;COUNT=5',
      exdates: ['2026-03-10T01:30:00'],
    };
    const override: CalendarEvent = {
      id: 'ov',
      title: '深夜（変更）',
      start: '2026-03-11T12:00:00',
      end: '2026-03-11T12:15:00',
      recurringEventId: 'm',
      originalStart: '2026-03-11T01:30:00',
    };
    const context = makeContext({ displayTimeZone: NY });
    expect(expandStarts([master, override], NY, march)).toHaveLength(4);
    const result = updateEventIn(
      [master, override],
      'm',
      { start: '2026-03-09T02:30:00', end: '2026-03-09T02:45:00' },
      { occurrenceStart: new Date('2026-03-09T05:30:00Z'), scope: 'all' },
      context,
    );
    expect(findById(result, 'm')).toMatchObject({
      start: '2026-03-08T03:30:00',
      end: '2026-03-08T03:45:00',
      exdates: ['2026-03-10T03:30:00'],
    });
    expect(findById(result, 'ov').originalStart).toBe('2026-03-11T03:30:00');
    expect(expandKeys(result, NY, march)).toEqual([
      'm@2026-03-08T07:30:00.000Z', // 3/8 3:30 EDT
      'm@2026-03-09T07:30:00.000Z',
      'ov@2026-03-11T16:00:00.000Z', // 3/11 12:00 EDT
      'm@2026-03-12T07:30:00.000Z',
    ]);
  });
});

describe('originalStart を持たない recurringEventId 付きイベントとシリーズの移動', () => {
  /** マスター（毎朝 9:00・5 回）と、originalStart を持たず recurringEventId だけを持つイベント。 */
  function makeLinked(): CalendarEvent[] {
    return [
      makeMaster({ rrule: 'FREQ=DAILY;COUNT=5' }),
      {
        id: 'linked',
        title: '関連',
        start: new Date('2026-07-03T00:00:00Z'),
        end: new Date('2026-07-03T00:30:00Z'),
        timeZone: TOKYO,
        recurringEventId: 'master-1',
      },
    ];
  }

  const oneHourLater = {
    start: new Date('2026-07-02T01:00:00Z'),
    end: new Date('2026-07-02T02:00:00Z'),
  };

  it("'all' でシリーズを動かす → originalStart を書き込まず、どのオカレンスも隠さない", () => {
    const events = makeLinked();
    const result = updateEventIn(
      events,
      'master-1',
      oneHourLater,
      { occurrenceStart: new Date('2026-07-02T00:00:00Z'), scope: 'all' },
      makeContext(),
    );
    expect(findById(result, 'linked')).toBe(events[1]);
    expect(expandKeys(result)).toEqual([
      'master-1@2026-07-01T01:00:00.000Z',
      'master-1@2026-07-02T01:00:00.000Z',
      'linked@2026-07-03T00:00:00.000Z',
      'master-1@2026-07-03T01:00:00.000Z',
      'master-1@2026-07-04T01:00:00.000Z',
      'master-1@2026-07-05T01:00:00.000Z',
    ]);
  });

  it("'thisAndFollowing' でシリーズを動かす → 分割点以降のイベントは新シリーズへ付け替わるが、originalStart は書き込まない", () => {
    const result = updateEventIn(
      makeLinked(),
      'master-1',
      oneHourLater,
      { occurrenceStart: new Date('2026-07-02T00:00:00Z'), scope: 'thisAndFollowing' },
      makeContext(),
    );
    const linked = findById(result, 'linked');
    expect(linked.recurringEventId).toBe('gen-1');
    expect(Object.hasOwn(linked, 'originalStart')).toBe(false);
    expect(expandKeys(result)).toEqual([
      'master-1@2026-07-01T00:00:00.000Z',
      'gen-1@2026-07-02T01:00:00.000Z',
      'linked@2026-07-03T00:00:00.000Z',
      'gen-1@2026-07-03T01:00:00.000Z',
      'gen-1@2026-07-04T01:00:00.000Z',
      'gen-1@2026-07-05T01:00:00.000Z',
    ]);
  });
});

describe('allDay: true だけを指定するパッチ', () => {
  /** 東京の現地日時で書いた単発イベント。 */
  function makeTimed(start: string, end?: string): CalendarEvent {
    const event: CalendarEvent = { id: 'e', title: '作業', start };
    if (end !== undefined) {
      event.end = end;
    }
    return event;
  }

  describe('単発イベント', () => {
    it('同じ日の中の時間指定イベント → その日 1 日の終日イベントになる', () => {
      const result = updateEventIn(
        [makeTimed('2026-07-01T09:00:00', '2026-07-01T10:00:00')],
        'e',
        { allDay: true },
        undefined,
        makeContext(),
      );
      expect(result).toEqual([
        { id: 'e', title: '作業', start: '2026-07-01', end: '2026-07-02', allDay: true },
      ]);
      expect(expandStarts(result)).toEqual(['2026-06-30T15:00:00.000Z']); // 東京 7/1 0:00
    });

    it('日をまたぐ時間指定イベント → かかっていた日をすべて含む', () => {
      const result = updateEventIn(
        [makeTimed('2026-07-01T22:00:00', '2026-07-02T01:00:00')],
        'e',
        { allDay: true },
        undefined,
        makeContext(),
      );
      expect(findById(result, 'e')).toMatchObject({ start: '2026-07-01', end: '2026-07-03' });
    });

    it('終了がちょうど 0:00 → 終了の日は含まない', () => {
      const result = updateEventIn(
        [makeTimed('2026-07-01T22:00:00', '2026-07-02T00:00:00')],
        'e',
        { allDay: true },
        undefined,
        makeContext(),
      );
      expect(findById(result, 'e')).toMatchObject({ start: '2026-07-01', end: '2026-07-02' });
    });

    it('end を持たないイベントで既定の長さが日をまたぐ → 翌日も含む', () => {
      const result = updateEventIn(
        [makeTimed('2026-07-01T23:30:00')],
        'e',
        { allDay: true },
        undefined,
        makeContext(),
      );
      expect(findById(result, 'e')).toMatchObject({ start: '2026-07-01', end: '2026-07-03' });
    });

    it('end を持たないイベントで既定の長さが同じ日に収まる → end を持たない 1 日の終日イベントになる', () => {
      const result = updateEventIn(
        [makeTimed('2026-07-01T09:00:00')],
        'e',
        { allDay: true },
        undefined,
        makeContext(),
      );
      expect(result).toEqual([{ id: 'e', title: '作業', start: '2026-07-01', allDay: true }]);
    });

    it('日付はイベントのタイムゾーンで数える → 表示タイムゾーンでは翌日でも、イベントの現地の日になる', () => {
      // ニューヨーク 7/1 22:00〜23:00（東京では 7/2 11:00〜12:00）
      const event: CalendarEvent = {
        id: 'e',
        title: '作業',
        start: '2026-07-01T22:00:00',
        end: '2026-07-01T23:00:00',
        timeZone: NY,
      };
      const result = updateEventIn([event], 'e', { allDay: true }, undefined, makeContext());
      expect(findById(result, 'e')).toMatchObject({ start: '2026-07-01', end: '2026-07-02' });
    });

    it('allDay: false だけを指定する → start / end はそのまま', () => {
      const event: CalendarEvent = {
        id: 'e',
        title: '休暇',
        start: '2026-07-01',
        end: '2026-07-03',
        allDay: true,
      };
      const result = updateEventIn([event], 'e', { allDay: false }, undefined, makeContext());
      expect(result).toEqual([{ ...event, allDay: false }]);
    });

    it('start または end を伴う → パッチの値をそのまま使う', () => {
      const result = updateEventIn(
        [makeTimed('2026-07-01T09:00:00', '2026-07-01T10:00:00')],
        'e',
        { allDay: true, start: '2026-07-05', end: '2026-07-07' },
        undefined,
        makeContext(),
      );
      expect(findById(result, 'e')).toMatchObject({ start: '2026-07-05', end: '2026-07-07' });
    });
  });

  describe('繰り返しのスコープ', () => {
    /** 毎朝 9:00〜10:00（東京）・7/1〜7/5。7/3 は除外。 */
    function makeDaily(): CalendarEvent {
      return {
        id: 'm',
        title: '朝会',
        start: '2026-07-01T09:00:00',
        end: '2026-07-01T10:00:00',
        rrule: 'FREQ=DAILY;COUNT=5',
        exdates: ['2026-07-03T09:00:00'],
      };
    }

    const second = new Date('2026-07-02T00:00:00Z');

    it("'this' → 対象オカレンスの日 1 日の終日オーバーライドになる", () => {
      const result = updateEventIn(
        [makeDaily()],
        'm',
        { allDay: true },
        { occurrenceStart: second, scope: 'this' },
        makeContext(),
      );
      expect(findById(result, 'gen-1')).toMatchObject({
        start: '2026-07-02',
        end: '2026-07-03',
        allDay: true,
      });
      expect(expandAll(result).map((o) => `${o.allDay}@${o.start.toISOString()}`)).toEqual([
        'false@2026-07-01T00:00:00.000Z',
        'true@2026-07-01T15:00:00.000Z', // 東京 7/2 0:00
        'false@2026-07-04T00:00:00.000Z',
        'false@2026-07-05T00:00:00.000Z',
      ]);
    });

    it("'all' → 全オカレンスがその日 1 日の終日になり、除外も同じ回に効く", () => {
      const result = updateEventIn(
        [makeDaily()],
        'm',
        { allDay: true },
        { occurrenceStart: second, scope: 'all' },
        makeContext(),
      );
      expect(findById(result, 'm')).toMatchObject({
        start: '2026-07-01',
        end: '2026-07-02',
        allDay: true,
        exdates: ['2026-07-03'],
      });
      // 東京の 7/1・7/2・7/4・7/5 の 0:00
      expect(expandStarts(result)).toEqual([
        '2026-06-30T15:00:00.000Z',
        '2026-07-01T15:00:00.000Z',
        '2026-07-03T15:00:00.000Z',
        '2026-07-04T15:00:00.000Z',
      ]);
    });

    it("'thisAndFollowing' → 対象以降のオカレンスがその日 1 日の終日になる", () => {
      const result = updateEventIn(
        [makeDaily()],
        'm',
        { allDay: true },
        { occurrenceStart: second, scope: 'thisAndFollowing' },
        makeContext(),
      );
      expect(findById(result, 'gen-1')).toMatchObject({
        start: '2026-07-02',
        end: '2026-07-03',
        allDay: true,
        exdates: ['2026-07-03'],
      });
      expect(expandAll(result).map((o) => `${o.allDay}@${o.start.toISOString()}`)).toEqual([
        'false@2026-07-01T00:00:00.000Z',
        'true@2026-07-01T15:00:00.000Z', // 東京 7/2 0:00
        'true@2026-07-03T15:00:00.000Z', // 東京 7/4 0:00
        'true@2026-07-04T15:00:00.000Z', // 東京 7/5 0:00
      ]);
    });

    it('target を省略してマスターへ適用する → マスターの start / end がその日 1 日の終日になる', () => {
      const result = updateEventIn([makeDaily()], 'm', { allDay: true }, undefined, makeContext());
      expect(findById(result, 'm')).toMatchObject({
        start: '2026-07-01',
        end: '2026-07-02',
        allDay: true,
      });
    });
  });
});

describe('end を持たないシリーズに start だけを指定するパッチ', () => {
  /** 毎朝 9:00（東京）・7/1〜7/3。end を持たず、長さは既定の 60 分。 */
  function makeEndless(): CalendarEvent {
    return { id: 'm', title: '朝会', start: '2026-07-01T09:00:00', rrule: 'FREQ=DAILY;COUNT=3' };
  }

  /** 7/2（東京 9:00）のオカレンス。 */
  const second = new Date('2026-07-02T00:00:00Z');

  /** 6 月〜7 月（シリーズを前の月へ動かしても全オカレンスが入る範囲）。 */
  const JUNE_TO_JULY = {
    start: new Date('2026-05-31T15:00:00Z'),
    end: new Date('2026-07-31T15:00:00Z'),
  };

  /** `start` の時刻に始まるオカレンスの「開始〜終了」を返す。 */
  function rangeStartingAt(events: readonly CalendarEvent[], start: string): string[] {
    return expandAll(events, TOKYO, JUNE_TO_JULY)
      .filter((o) => o.start.toISOString() === start)
      .map((o) => `${o.start.toISOString()}〜${o.end.toISOString()}`);
  }

  describe.each(['this', 'thisAndFollowing', 'all'] as const)("scope '%s'", (scope) => {
    it('開始を 30 分後ろへ動かす → 既定の長さ（60 分）のまま動く', () => {
      const result = updateEventIn(
        [makeEndless()],
        'm',
        { start: '2026-07-02T09:30:00' },
        { occurrenceStart: second, scope },
        makeContext(),
      );
      // 9:30〜10:30
      expect(rangeStartingAt(result, '2026-07-02T00:30:00.000Z')).toEqual([
        '2026-07-02T00:30:00.000Z〜2026-07-02T01:30:00.000Z',
      ]);
    });

    it('開始を前の日へ動かす → 既定の長さ（60 分）のまま動く（元の終了まで延びない）', () => {
      const result = updateEventIn(
        [makeEndless()],
        'm',
        { start: '2026-06-30T09:00:00' },
        { occurrenceStart: second, scope },
        makeContext(),
      );
      // 6/30 9:00〜10:00
      expect(rangeStartingAt(result, '2026-06-30T00:00:00.000Z')).toEqual([
        '2026-06-30T00:00:00.000Z〜2026-06-30T01:00:00.000Z',
      ]);
      // どのオカレンスも 60 分
      for (const occurrence of expandAll(result, TOKYO, JUNE_TO_JULY)) {
        expect(occurrence.end.getTime() - occurrence.start.getTime()).toBe(60 * 60 * 1000);
      }
    });
  });

  it("'this' で作られるオーバーライドは、動かした開始 + 既定の長さの end を持つ", () => {
    const result = updateEventIn(
      [makeEndless()],
      'm',
      { start: '2026-07-02T09:30:00' },
      { occurrenceStart: second, scope: 'this' },
      makeContext(),
    );
    const override = result.find((event) => event.recurringEventId === 'm');
    expect(override?.end).toEqual(new Date('2026-07-02T01:30:00Z'));
  });

  it.each(['thisAndFollowing', 'all'] as const)(
    "'%s' の後も、シリーズは end を持たない",
    (scope) => {
      const result = updateEventIn(
        [makeEndless()],
        'm',
        { start: '2026-07-02T09:30:00' },
        { occurrenceStart: second, scope },
        makeContext(),
      );
      for (const event of result) {
        expect(Object.hasOwn(event, 'end')).toBe(false);
      }
    },
  );

  it("'all' で途中のオカレンスを動かす → マスターの start は同じ表記のまま同じだけ動く", () => {
    const result = updateEventIn(
      [makeEndless()],
      'm',
      { start: '2026-07-02T09:30:00' },
      { occurrenceStart: second, scope: 'all' },
      makeContext(),
    );
    expect(findById(result, 'm').start).toBe('2026-07-01T09:30:00');
  });

  it('既にあるオーバーライド（end を持つ）に start だけを指定する → 終了は元のまま', () => {
    const override: CalendarEvent = {
      id: 'o',
      title: '朝会',
      start: new Date('2026-07-02T00:00:00Z'),
      end: new Date('2026-07-02T01:00:00Z'),
      recurringEventId: 'm',
      originalStart: new Date('2026-07-02T00:00:00Z'),
    };
    const result = updateEventIn(
      [makeEndless(), override],
      'm',
      { start: '2026-07-02T09:30:00' },
      { occurrenceStart: second, scope: 'this' },
      makeContext(),
    );
    // 9:30〜10:00
    expect(rangeStartingAt(result, '2026-07-02T00:30:00.000Z')).toEqual([
      '2026-07-02T00:30:00.000Z〜2026-07-02T01:00:00.000Z',
    ]);
  });

  it('終日シリーズ（1 日）の開始日を後ろへ動かす → 1 日のまま', () => {
    const master: CalendarEvent = {
      id: 'm',
      title: '終日',
      start: '2026-07-01',
      allDay: true,
      rrule: 'FREQ=DAILY;COUNT=3',
    };
    const result = updateEventIn(
      [master],
      'm',
      { start: '2026-07-04' },
      { occurrenceStart: new Date('2026-07-01T15:00:00Z'), scope: 'all' }, // 東京 7/2 0:00
      makeContext(),
    );
    const updated = findById(result, 'm');
    expect(updated.start).toBe('2026-07-03');
    expect(Object.hasOwn(updated, 'end')).toBe(false);
  });

  it("終日シリーズ（1 日）の 'this' で開始日を前へ動かす → 1 日のまま動く", () => {
    const master: CalendarEvent = {
      id: 'm',
      title: '終日',
      start: '2026-07-01',
      allDay: true,
      rrule: 'FREQ=DAILY;COUNT=3',
    };
    const result = updateEventIn(
      [master],
      'm',
      { start: '2026-06-28' },
      { occurrenceStart: new Date('2026-07-01T15:00:00Z'), scope: 'this' }, // 東京 7/2 0:00
      makeContext(),
    );
    const override = result.find((event) => event.recurringEventId === 'm');
    expect(override).toMatchObject({ start: '2026-06-28', end: '2026-06-29' });
  });
});
