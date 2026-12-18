/**
 * drag-common.ts のヘルパー（{@link eventNotificationProps} /
 * {@link collectOverlapBlockersInRange} / {@link createClickSuppression} /
 * {@link createDragPreviewWriter} など）のテスト。
 *
 * ドラッグ操作を経由しない純粋なプロップゲッター・ヘルパーのため、DOM 描画を介さず
 * 直接呼び出して検証する（DOM 経由の統合テスト・pointermove 起点でのキャッシュ効果の
 * 検証は各ビューのフック・コンポーネントのテストファイル側で行う。例:
 * `use-time-grid-drag.test.tsx` の「pointermove を繰り返しても getOccurrences は
 * 1 回だけ」テスト）。
 */
import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from 'react';
import { afterEach, describe, expect, it, type Mock, vi } from 'vitest';
import { createCalendar } from '../core/calendar';
import { createEventHistory } from '../core/history';
import { parseDateValue } from '../core/timezone';
import type {
  CalendarApi,
  CalendarEvent,
  CalendarResource,
  DragPreview,
  EventChangeEntry,
  EventOccurrence,
} from '../core/types';
import {
  allDayPatchRange,
  attachDragSessionListeners,
  captureOccurrenceDeleteFocusContext,
  collectOverlapBlockersInRange,
  createAutoScrollLoop,
  createClickSuppression,
  createDefaultEvent,
  createDragPreviewWriter,
  createMovedOccurrenceFocusController,
  createOccurrenceDeleteFocusController,
  createOverlapBlockerCache,
  eventNotificationProps,
  eventNotificationSignature,
  isNonPrimaryPointer,
  pointerIdOf,
  reportOperationRejected,
  slotTimeRangeMinutes,
} from './drag-common';
import type { CalendarInteractionCallbacks, OperationRejection, RangeSelection } from './types';

/** テスト用の最小限のオカレンス。 */
function makeOccurrence(): EventOccurrence {
  const event: CalendarEvent = { id: 'e1', title: '会議', start: '2026-07-15T10:00' };
  return {
    key: 'e1::2026-07-15T01:00:00.000Z',
    eventId: 'e1',
    event,
    start: new Date('2026-07-15T01:00:00Z'),
    end: new Date('2026-07-15T02:00:00Z'),
    originalStart: new Date('2026-07-15T01:00:00Z'),
    allDay: false,
    isRecurring: false,
  };
}

/**
 * テスト用の最小限の `ReactMouseEvent`（`nativeEvent` のみ参照される）。
 * 本物の SyntheticEvent は React が生成するため、テストでは `nativeEvent` だけを
 * 持つ最小限の値を用意し、実装が読む唯一のプロパティであることを型で保証する
 * 手段がないためここでのみ `as` キャストを使う。
 */
function makeMouseEvent(nativeEvent: MouseEvent): ReactMouseEvent<HTMLElement> {
  return { nativeEvent } as ReactMouseEvent<HTMLElement>;
}

/** {@link makeMouseEvent} の `ReactPointerEvent` 版。 */
function makePointerEvent(nativeEvent: MouseEvent): ReactPointerEvent<HTMLElement> {
  return { nativeEvent } as ReactPointerEvent<HTMLElement>;
}

describe('allDayPatchRange', () => {
  it('表示タイムゾーンの終日範囲を日付キー文字列の start / end（排他）に変換する', () => {
    const range = {
      start: new Date('2026-07-07T15:00:00Z'), // 東京 7/8 0:00
      end: new Date('2026-07-09T15:00:00Z'), // 東京 7/10 0:00（排他）
    };
    expect(allDayPatchRange(range, 'Asia/Tokyo')).toEqual({
      start: '2026-07-08',
      end: '2026-07-10',
    });
  });

  it('深夜 0:00 に DST が切り替わる日の繰り上げ済み範囲も、その日の日付キーになる', () => {
    // America/Santiago の 2026-09-06 は 0:00 が存在せず、日の開始は 1:00（= 04:00Z）
    const range = {
      start: new Date('2026-09-06T04:00:00Z'), // 9/6 1:00（日の開始）
      end: new Date('2026-09-07T03:00:00Z'), // 9/7 0:00（排他）
    };
    expect(allDayPatchRange(range, 'America/Santiago')).toEqual({
      start: '2026-09-06',
      end: '2026-09-07',
    });
  });
});

describe('eventNotificationProps', () => {
  it('コールバックが 1 つも指定されていない場合、キーを 1 つも含まないオブジェクトを返す', () => {
    const occurrence = makeOccurrence();
    const props = eventNotificationProps(undefined, occurrence);
    expect(Object.keys(props)).toEqual([]);
  });

  it('onEventDoubleClick のみ指定時、onDoubleClick だけを含み、オカレンスと nativeEvent を渡す', () => {
    const occurrence = makeOccurrence();
    const onEventDoubleClick = vi.fn();
    const callbacks: CalendarInteractionCallbacks = { onEventDoubleClick };
    const props = eventNotificationProps(callbacks, occurrence);

    expect(Object.keys(props)).toEqual(['onDoubleClick']);
    const nativeEvent = new MouseEvent('dblclick');
    props.onDoubleClick?.(makeMouseEvent(nativeEvent));
    expect(onEventDoubleClick).toHaveBeenCalledTimes(1);
    expect(onEventDoubleClick).toHaveBeenCalledWith(occurrence, nativeEvent);
  });

  it('onEventContextMenu のみ指定時、onContextMenu だけを含み、preventDefault は呼ばれない', () => {
    const occurrence = makeOccurrence();
    const onEventContextMenu = vi.fn();
    const props = eventNotificationProps({ onEventContextMenu }, occurrence);

    expect(Object.keys(props)).toEqual(['onContextMenu']);
    const nativeEvent = new MouseEvent('contextmenu', { cancelable: true });
    const preventDefaultSpy = vi.spyOn(nativeEvent, 'preventDefault');
    props.onContextMenu?.(makeMouseEvent(nativeEvent));

    expect(onEventContextMenu).toHaveBeenCalledTimes(1);
    expect(onEventContextMenu).toHaveBeenCalledWith(occurrence, nativeEvent);
    expect(preventDefaultSpy).not.toHaveBeenCalled();
  });

  it('onEventHover のみ指定時、onPointerEnter だけを含む', () => {
    const occurrence = makeOccurrence();
    const onEventHover = vi.fn();
    const props = eventNotificationProps({ onEventHover }, occurrence);

    expect(Object.keys(props)).toEqual(['onPointerEnter']);
    const nativeEvent = new MouseEvent('pointerover');
    props.onPointerEnter?.(makePointerEvent(nativeEvent));
    expect(onEventHover).toHaveBeenCalledTimes(1);
    expect(onEventHover).toHaveBeenCalledWith(occurrence, nativeEvent);
  });

  it('onEventHoverEnd のみ指定時、onPointerLeave だけを含む', () => {
    const occurrence = makeOccurrence();
    const onEventHoverEnd = vi.fn();
    const props = eventNotificationProps({ onEventHoverEnd }, occurrence);

    expect(Object.keys(props)).toEqual(['onPointerLeave']);
    const nativeEvent = new MouseEvent('pointerout');
    props.onPointerLeave?.(makePointerEvent(nativeEvent));
    expect(onEventHoverEnd).toHaveBeenCalledTimes(1);
    expect(onEventHoverEnd).toHaveBeenCalledWith(occurrence, nativeEvent);
  });

  it('4 つとも指定時、4 つのキーすべてを含む', () => {
    const occurrence = makeOccurrence();
    const callbacks: CalendarInteractionCallbacks = {
      onEventDoubleClick: vi.fn(),
      onEventContextMenu: vi.fn(),
      onEventHover: vi.fn(),
      onEventHoverEnd: vi.fn(),
    };
    const props = eventNotificationProps(callbacks, occurrence);
    expect(Object.keys(props).sort()).toEqual(
      ['onContextMenu', 'onDoubleClick', 'onPointerEnter', 'onPointerLeave'].sort(),
    );
  });

  describe('呼び出し時点のコールバックを返す関数（第 3 引数）を渡した場合', () => {
    /** 追加通知系コールバック 1 つ分のモックの型（4 つとも同じシグネチャ）。 */
    type NotifyMock = Mock<NonNullable<CalendarInteractionCallbacks['onEventDoubleClick']>>;

    /** 4 つの追加通知系コールバックをすべてモックで持つコールバック集合を作る。 */
    function makeAllCallbacks(): {
      onEventDoubleClick: NotifyMock;
      onEventContextMenu: NotifyMock;
      onEventHover: NotifyMock;
      onEventHoverEnd: NotifyMock;
    } {
      return {
        onEventDoubleClick: vi.fn(),
        onEventContextMenu: vi.fn(),
        onEventHover: vi.fn(),
        onEventHoverEnd: vi.fn(),
      };
    }

    it('各ハンドラは、組み立て時点ではなく呼び出し時点のコールバックを呼ぶ', () => {
      const occurrence = makeOccurrence();
      const atBuild = makeAllCallbacks();
      const atCall = makeAllCallbacks();
      let latest: CalendarInteractionCallbacks | undefined = atBuild;
      const props = eventNotificationProps(atBuild, occurrence, () => latest);

      latest = atCall;
      const dblclick = new MouseEvent('dblclick');
      const contextmenu = new MouseEvent('contextmenu');
      const pointerenter = new MouseEvent('pointerover');
      const pointerleave = new MouseEvent('pointerout');
      props.onDoubleClick?.(makeMouseEvent(dblclick));
      props.onContextMenu?.(makeMouseEvent(contextmenu));
      props.onPointerEnter?.(makePointerEvent(pointerenter));
      props.onPointerLeave?.(makePointerEvent(pointerleave));

      expect(atCall.onEventDoubleClick).toHaveBeenCalledExactlyOnceWith(occurrence, dblclick);
      expect(atCall.onEventContextMenu).toHaveBeenCalledExactlyOnceWith(occurrence, contextmenu);
      expect(atCall.onEventHover).toHaveBeenCalledExactlyOnceWith(occurrence, pointerenter);
      expect(atCall.onEventHoverEnd).toHaveBeenCalledExactlyOnceWith(occurrence, pointerleave);
      expect(atBuild.onEventDoubleClick).not.toHaveBeenCalled();
      expect(atBuild.onEventContextMenu).not.toHaveBeenCalled();
      expect(atBuild.onEventHover).not.toHaveBeenCalled();
      expect(atBuild.onEventHoverEnd).not.toHaveBeenCalled();
    });

    it.each<[string, CalendarInteractionCallbacks | undefined]>([
      ['該当コールバックが外されている', {}],
      ['コールバック集合そのものが未指定の', undefined],
    ])('呼び出し時点で%s場合、ハンドラは何も呼ばず例外も投げない', (_label, atCall) => {
      const occurrence = makeOccurrence();
      const atBuild = makeAllCallbacks();
      let latest: CalendarInteractionCallbacks | undefined = atBuild;
      const props = eventNotificationProps(atBuild, occurrence, () => latest);

      latest = atCall;
      expect(() => {
        props.onDoubleClick?.(makeMouseEvent(new MouseEvent('dblclick')));
        props.onContextMenu?.(makeMouseEvent(new MouseEvent('contextmenu')));
        props.onPointerEnter?.(makePointerEvent(new MouseEvent('pointerover')));
        props.onPointerLeave?.(makePointerEvent(new MouseEvent('pointerout')));
      }).not.toThrow();

      expect(atBuild.onEventDoubleClick).not.toHaveBeenCalled();
      expect(atBuild.onEventContextMenu).not.toHaveBeenCalled();
      expect(atBuild.onEventHover).not.toHaveBeenCalled();
      expect(atBuild.onEventHoverEnd).not.toHaveBeenCalled();
    });

    it('キーの有無は組み立て時点の指定（第 1 引数）だけで決まり、第 3 引数が返す内容には左右されない', () => {
      const occurrence = makeOccurrence();
      const all = makeAllCallbacks();

      // 組み立て時点で未指定なら、呼び出し時点の集合が 4 つとも持っていてもキーを含めない
      expect(Object.keys(eventNotificationProps({}, occurrence, () => all))).toEqual([]);
      expect(Object.keys(eventNotificationProps(undefined, occurrence, () => all))).toEqual([]);
      // 組み立て時点で指定済みなら、呼び出し時点の集合が空でもキーを含める
      expect(
        Object.keys(
          eventNotificationProps({ onEventHover: all.onEventHover }, occurrence, () => ({})),
        ),
      ).toEqual(['onPointerEnter']);
    });
  });
});

describe('eventNotificationSignature', () => {
  const noop = (): void => {};

  it('追加通知系コールバックが 1 つも指定されていない場合は、集合の有無・他のコールバックの有無によらず同じ値を返す', () => {
    const none = eventNotificationSignature(undefined);
    expect(eventNotificationSignature({})).toBe(none);
    expect(eventNotificationSignature({ onEventClick: noop })).toBe(none);
  });

  it('指定の有無の組み合わせ 16 通りすべてで値が異なる（eventNotificationProps のキー集合と 1 対 1）', () => {
    const occurrence = makeOccurrence();
    const signatures = new Map<number, string>();
    for (let mask = 0; mask < 16; mask += 1) {
      const callbacks: CalendarInteractionCallbacks = {
        ...((mask & 1) !== 0 ? { onEventDoubleClick: noop } : {}),
        ...((mask & 2) !== 0 ? { onEventContextMenu: noop } : {}),
        ...((mask & 4) !== 0 ? { onEventHover: noop } : {}),
        ...((mask & 8) !== 0 ? { onEventHoverEnd: noop } : {}),
      };
      const keys = Object.keys(eventNotificationProps(callbacks, occurrence)).sort().join(',');
      signatures.set(eventNotificationSignature(callbacks), keys);
    }
    expect(signatures.size).toBe(16);
    expect(new Set(signatures.values()).size).toBe(16);
  });

  it('指定の有無が同じなら、コールバックの関数を差し替えても値は変わらない', () => {
    const before = eventNotificationSignature({
      onEventDoubleClick: () => {},
      onEventHoverEnd: () => {},
    });
    const after = eventNotificationSignature({
      onEventDoubleClick: () => {},
      onEventHoverEnd: () => {},
    });
    expect(after).toBe(before);
  });
});

describe('createDefaultEvent', () => {
  const range = {
    start: new Date('2026-07-16T01:00:00Z'),
    end: new Date('2026-07-16T02:00:00Z'),
  };

  it('第3引数（defaultEventTitle）・range.start/end で作成し、allDay と resourceId は既定では省略する', () => {
    const api = createCalendar();
    const selection: RangeSelection = { range, allDay: false };

    const created = createDefaultEvent(api, selection, '（無題）');

    expect(created).toMatchObject({ title: '（無題）', start: range.start, end: range.end });
    expect(created.allDay).toBeUndefined();
    expect(created.resourceId).toBeUndefined();
    expect(api.getEvents()).toEqual([created]);
  });

  it('defaultEventTitle 省略時は既定値 "(タイトルなし)" になる', () => {
    const api = createCalendar();
    const selection: RangeSelection = { range, allDay: false };

    const created = createDefaultEvent(api, selection);

    expect(created.title).toBe('(タイトルなし)');
  });

  it('allDay: true の選択では作成イベントにも allDay: true を付与する', () => {
    const api = createCalendar();
    const selection: RangeSelection = { range, allDay: true };

    const created = createDefaultEvent(api, selection);

    expect(created.allDay).toBe(true);
  });

  it('resourceId が文字列のときのみ作成イベントに含め、null/undefined のときは含めない', () => {
    const api = createCalendar();

    const withResource = createDefaultEvent(api, { range, allDay: false, resourceId: 'r1' });
    expect(withResource.resourceId).toBe('r1');

    const unassigned = createDefaultEvent(api, { range, allDay: false, resourceId: null });
    expect(unassigned.resourceId).toBeUndefined();

    const notApplicable = createDefaultEvent(api, { range, allDay: false });
    expect(notApplicable.resourceId).toBeUndefined();
  });

  it('callbacks.onEventCreate が指定されている場合、作成後に作成イベント・changes・selection を渡して呼ぶ', () => {
    const api = createCalendar();
    const selection: RangeSelection = { range, allDay: false };
    const onEventCreate = vi.fn();

    const created = createDefaultEvent(api, selection, '（無題）', { onEventCreate });

    expect(onEventCreate).toHaveBeenCalledTimes(1);
    expect(onEventCreate).toHaveBeenCalledWith({
      event: created,
      changes: [{ after: created, index: 0 }],
      selection,
    });
  });

  it('callbacks.onEventCreate 省略時は呼ばれず、例外にもならない', () => {
    const api = createCalendar();
    const selection: RangeSelection = { range, allDay: false };

    expect(() => createDefaultEvent(api, selection, '（無題）', {})).not.toThrow();
    expect(() => createDefaultEvent(api, selection, '（無題）')).not.toThrow();
  });

  it('既存イベントがある状態で作成した場合、changes.index は作成後の末尾位置になる', () => {
    const api = createCalendar();
    api.createEvent({ title: '既存1', start: range.start, end: range.end });
    api.createEvent({ title: '既存2', start: range.start, end: range.end });
    const selection: RangeSelection = { range, allDay: false };
    const onEventCreate = vi.fn();

    const created = createDefaultEvent(api, selection, '（無題）', { onEventCreate });

    expect(onEventCreate).toHaveBeenCalledWith({
      event: created,
      changes: [{ after: created, index: 2 }],
      selection,
    });
  });

  it('onEventCreate が積んだ changes を history.push に渡すと、undo で作成したイベントが消える', () => {
    const api = createCalendar();
    const history = createEventHistory({ api });
    const selection: RangeSelection = { range, allDay: false };
    const onEventCreate: NonNullable<CalendarInteractionCallbacks['onEventCreate']> = (info) => {
      history.push(info.changes);
    };

    createDefaultEvent(api, selection, '（無題）', { onEventCreate });
    expect(api.getEvents()).toHaveLength(1);

    const undone = history.undo();

    expect(undone).toBe(true);
    expect(api.getEvents()).toHaveLength(0);
  });
});

describe('collectOverlapBlockersInRange', () => {
  const TOKYO = 'Asia/Tokyo';
  // 2026-07-15T10:00 JST（水）。
  const NOW = new Date('2026-07-15T01:00:00Z');

  /** 東京タイムゾーンの現地時刻 `'YYYY-MM-DDTHH:mm'` から絶対時刻を作るテストヘルパ。 */
  function at(isoLocal: string): Date {
    return parseDateValue(isoLocal, TOKYO, false);
  }

  /**
   * テスト用カレンダーを作る（週ビュー、表示週は 2026-07-12（日）〜 2026-07-18（土））。
   * 対象範囲の合成（`getVisibleRange()` との union）の挙動を検証しやすくするため、
   * 全テストで週ビュー・同じ基準日に固定する。
   */
  function makeWeekCalendar(options: {
    events?: readonly CalendarEvent[];
    resources?: readonly CalendarResource[];
  }): CalendarApi {
    return createCalendar({
      timeZone: TOKYO,
      initialView: 'week',
      weekStartsOn: 0,
      initialDate: NOW,
      now: () => NOW,
      events: options.events ?? [],
      resources: options.resources ?? [],
    });
  }

  it('同一イベント状態で候補範囲を変えて連続 2 回呼んでも展開は 1 回だけ走り、2 回目もフィルタ結果が正しい', () => {
    const existing: CalendarEvent = {
      id: 'existing',
      title: '既存',
      start: '2026-07-13T10:00',
      end: '2026-07-13T11:00',
    };
    const api = makeWeekCalendar({ events: [existing] });
    const getOccurrencesSpy = vi.spyOn(api, 'getOccurrences');
    const cache = createOverlapBlockerCache();

    const overlapping = collectOverlapBlockersInRange(
      api,
      cache,
      { start: at('2026-07-13T10:30'), end: at('2026-07-13T11:30') },
      true,
    );
    const notOverlapping = collectOverlapBlockersInRange(
      api,
      cache,
      { start: at('2026-07-13T13:00'), end: at('2026-07-13T14:00') },
      true,
    );

    expect(getOccurrencesSpy).toHaveBeenCalledTimes(1);
    expect(overlapping).toHaveLength(1);
    expect(overlapping[0]?.key).toContain('existing@');
    expect(notOverlapping).toEqual([]);
  });

  it('api.setEvents でイベント配列が置き換わると再展開され、新しいイベントが blocker に反映される', () => {
    const api = makeWeekCalendar({});
    const getOccurrencesSpy = vi.spyOn(api, 'getOccurrences');
    const cache = createOverlapBlockerCache();
    const range = { start: at('2026-07-13T10:00'), end: at('2026-07-13T11:00') };

    const before = collectOverlapBlockersInRange(api, cache, range, true);
    expect(before).toEqual([]);

    const added: CalendarEvent = {
      id: 'added',
      title: '追加',
      start: '2026-07-13T10:00',
      end: '2026-07-13T11:00',
    };
    api.setEvents([added]);
    const after = collectOverlapBlockersInRange(api, cache, range, true);

    expect(getOccurrencesSpy).toHaveBeenCalledTimes(2);
    expect(after).toHaveLength(1);
    expect(after[0]?.key).toContain('added@');
  });

  it('表示範囲外の候補（前日の範囲など）では対象日を含めて再展開され、そこにある非表示イベントとの重なりを検出できる', () => {
    // 表示週は 2026-07-12（日）〜 2026-07-18（土）。前日の 7/11（表示範囲外）にある
    // 既存イベントは getVisibleRange の展開結果には含まれない。
    const hidden: CalendarEvent = {
      id: 'hidden',
      title: '前週の既存イベント',
      start: '2026-07-11T10:00',
      end: '2026-07-11T11:00',
    };
    const api = makeWeekCalendar({ events: [hidden] });
    const getOccurrencesSpy = vi.spyOn(api, 'getOccurrences');
    const cache = createOverlapBlockerCache();

    // まず表示範囲内の候補で 1 回展開させ、対象範囲を「表示範囲」に固定する
    collectOverlapBlockersInRange(
      api,
      cache,
      { start: at('2026-07-13T10:00'), end: at('2026-07-13T11:00') },
      true,
    );
    expect(getOccurrencesSpy).toHaveBeenCalledTimes(1);

    const blockers = collectOverlapBlockersInRange(
      api,
      cache,
      { start: at('2026-07-11T10:00'), end: at('2026-07-11T11:00') },
      true,
    );

    expect(getOccurrencesSpy).toHaveBeenCalledTimes(2);
    expect(blockers).toHaveLength(1);
    expect(blockers[0]?.key).toContain('hidden@');
  });

  it('対象範囲に複数の既存オカレンスが展開されても、実際の候補範囲に重ならないものは blocker に含まれない', () => {
    const morning: CalendarEvent = {
      id: 'morning',
      title: '午前',
      start: '2026-07-13T10:00',
      end: '2026-07-13T11:00',
    };
    const afternoon: CalendarEvent = {
      id: 'afternoon',
      title: '午後',
      start: '2026-07-13T15:00',
      end: '2026-07-13T16:00',
    };
    const api = makeWeekCalendar({ events: [morning, afternoon] });
    const cache = createOverlapBlockerCache();

    const blockers = collectOverlapBlockersInRange(
      api,
      cache,
      { start: at('2026-07-13T10:30'), end: at('2026-07-13T10:45') },
      true,
    );

    expect(blockers).toHaveLength(1);
    expect(blockers[0]?.key).toContain('morning@');
  });

  it('lane 指定はキャッシュヒット時にも呼び出しごとに正しく適用される（同一キャッシュで laneId を変えて 2 回呼ぶ）', () => {
    const resources: readonly CalendarResource[] = [
      { id: 'r1', title: '会議室 A' },
      { id: 'r2', title: '会議室 B' },
    ];
    const inRoomA: CalendarEvent = {
      id: 'in-room-a',
      title: 'A の予定',
      start: '2026-07-13T10:00',
      end: '2026-07-13T11:00',
      resourceId: 'r1',
    };
    const inRoomB: CalendarEvent = {
      id: 'in-room-b',
      title: 'B の予定',
      start: '2026-07-13T10:00',
      end: '2026-07-13T11:00',
      resourceId: 'r2',
    };
    const api = makeWeekCalendar({ events: [inRoomA, inRoomB], resources });
    const getOccurrencesSpy = vi.spyOn(api, 'getOccurrences');
    const cache = createOverlapBlockerCache();
    const range = { start: at('2026-07-13T10:00'), end: at('2026-07-13T11:00') };

    const roomA = collectOverlapBlockersInRange(api, cache, range, true, {
      resources,
      laneId: 'r1',
    });
    const roomB = collectOverlapBlockersInRange(api, cache, range, true, {
      resources,
      laneId: 'r2',
    });

    expect(getOccurrencesSpy).toHaveBeenCalledTimes(1);
    expect(roomA).toHaveLength(1);
    expect(roomA[0]?.key).toContain('in-room-a@');
    expect(roomB).toHaveLength(1);
    expect(roomB[0]?.key).toContain('in-room-b@');
  });
});

describe('captureOccurrenceDeleteFocusContext', () => {
  /** `data-koyomi-occurrence` を持つ最小限の要素を作る。 */
  function makeOccurrenceElement(key: string): HTMLDivElement {
    const element = document.createElement('div');
    element.setAttribute('data-koyomi-occurrence', key);
    return element;
  }

  it('target が Element でない場合、null を返す', () => {
    const result = captureOccurrenceDeleteFocusContext({
      target: null,
      occurrenceKey: 'a',
      viewRootSelector: '[data-koyomi="month"]',
    });
    expect(result).toBeNull();
  });

  it('viewRootSelector に一致する祖先が見つからない場合、null を返す', () => {
    const root = document.createElement('div'); // data-koyomi 属性なし
    const target = makeOccurrenceElement('a');
    root.appendChild(target);

    const result = captureOccurrenceDeleteFocusContext({
      target,
      occurrenceKey: 'a',
      viewRootSelector: '[data-koyomi="month"]',
    });
    expect(result).toBeNull();
  });

  it('DOM 順で対象キーの前後をそれぞれ次/前の予定として記録する', () => {
    const root = document.createElement('div');
    root.setAttribute('data-koyomi', 'month');
    const a = makeOccurrenceElement('a');
    const b = makeOccurrenceElement('b');
    const c = makeOccurrenceElement('c');
    root.append(a, b, c);

    const result = captureOccurrenceDeleteFocusContext({
      target: b,
      occurrenceKey: 'b',
      viewRootSelector: '[data-koyomi="month"]',
    });

    expect(result?.viewRoot).toBe(root);
    expect(result?.nextKey).toBe('c');
    expect(result?.prevKey).toBe('a');
  });

  it('削除対象が DOM 順の先頭の場合、前の予定は null になる', () => {
    const root = document.createElement('div');
    root.setAttribute('data-koyomi', 'month');
    const a = makeOccurrenceElement('a');
    const b = makeOccurrenceElement('b');
    root.append(a, b);

    const result = captureOccurrenceDeleteFocusContext({
      target: a,
      occurrenceKey: 'a',
      viewRootSelector: '[data-koyomi="month"]',
    });

    expect(result?.nextKey).toBe('b');
    expect(result?.prevKey).toBeNull();
  });

  it('削除対象が DOM 順の末尾の場合、次の予定は null になる', () => {
    const root = document.createElement('div');
    root.setAttribute('data-koyomi', 'month');
    const a = makeOccurrenceElement('a');
    const b = makeOccurrenceElement('b');
    root.append(a, b);

    const result = captureOccurrenceDeleteFocusContext({
      target: b,
      occurrenceKey: 'b',
      viewRootSelector: '[data-koyomi="month"]',
    });

    expect(result?.nextKey).toBeNull();
    expect(result?.prevKey).toBe('a');
  });

  it('同じキーが複数の DOM 要素に現れる場合（週またぎの帯等）、重複を排除してから前後を求める', () => {
    const root = document.createElement('div');
    root.setAttribute('data-koyomi', 'month');
    const aWeek1 = makeOccurrenceElement('a'); // 週をまたぐ帯の 1 週目
    const b = makeOccurrenceElement('b');
    const aWeek2 = makeOccurrenceElement('a'); // 同じオカレンスの 2 週目
    const c = makeOccurrenceElement('c');
    root.append(aWeek1, b, aWeek2, c);

    const result = captureOccurrenceDeleteFocusContext({
      target: aWeek1,
      occurrenceKey: 'a',
      viewRootSelector: '[data-koyomi="month"]',
    });

    // 重複排除後の並びは [a, b, c] になるため、次は b・前はなし
    expect(result?.nextKey).toBe('b');
    expect(result?.prevKey).toBeNull();
  });

  it('FOCUSABLE セルに一致する祖先があれば fallbackCell として記録する', () => {
    const root = document.createElement('div');
    root.setAttribute('data-koyomi', 'month');
    const cell = document.createElement('div');
    cell.setAttribute('data-koyomi', 'month-day');
    cell.setAttribute('data-koyomi-date', '2026-07-08');
    const segment = makeOccurrenceElement('a');
    cell.appendChild(segment);
    root.appendChild(cell);

    const result = captureOccurrenceDeleteFocusContext({
      target: segment,
      occurrenceKey: 'a',
      viewRootSelector: '[data-koyomi="month"]',
    });

    expect(result?.fallbackCell).toBe(cell);
  });

  it('FOCUSABLE セルに一致する祖先がなければ fallbackCell は null になる', () => {
    const root = document.createElement('div');
    root.setAttribute('data-koyomi', 'timegrid');
    const segment = makeOccurrenceElement('a');
    root.appendChild(segment);

    const result = captureOccurrenceDeleteFocusContext({
      target: segment,
      occurrenceKey: 'a',
      viewRootSelector: '[data-koyomi="timegrid"]',
    });

    expect(result?.fallbackCell).toBeNull();
  });
});

describe('createOccurrenceDeleteFocusController', () => {
  /** `data-koyomi-occurrence` とフォーカス可能にする `tabIndex` を持つ要素を作る。 */
  function makeOccurrenceElement(key: string): HTMLDivElement {
    const element = document.createElement('div');
    element.setAttribute('data-koyomi-occurrence', key);
    element.tabIndex = 0;
    return element;
  }

  it('consume: 次の予定が DOM に見つかれば、そこへフォーカスを移す', () => {
    const root = document.createElement('div');
    document.body.appendChild(root);
    const b = makeOccurrenceElement('b');
    root.appendChild(b);
    const controller = createOccurrenceDeleteFocusController();

    controller.arm({ viewRoot: root, nextKey: 'b', prevKey: null, fallbackCell: null });
    controller.consume();

    expect(document.activeElement).toBe(b);
    root.remove();
  });

  it('consume: 次の予定が見つからなければ前の予定へフォーカスを移す', () => {
    const root = document.createElement('div');
    document.body.appendChild(root);
    const a = makeOccurrenceElement('a');
    root.appendChild(a);
    const controller = createOccurrenceDeleteFocusController();

    // next（'b'）は同じオカレンスの削除で DOM から既に消えている想定
    controller.arm({ viewRoot: root, nextKey: 'b', prevKey: 'a', fallbackCell: null });
    controller.consume();

    expect(document.activeElement).toBe(a);
    root.remove();
  });

  it('consume: 次・前のどちらも見つからない場合、fallbackCell（接続中）へフォーカスを移す', () => {
    const root = document.createElement('div');
    document.body.appendChild(root);
    const cell = document.createElement('div');
    cell.tabIndex = 0;
    root.appendChild(cell);
    const controller = createOccurrenceDeleteFocusController();

    controller.arm({ viewRoot: root, nextKey: null, prevKey: null, fallbackCell: cell });
    controller.consume();

    expect(document.activeElement).toBe(cell);
    root.remove();
  });

  it('consume: fallbackCell が DOM から切り離されている場合、フォーカスを移さない', () => {
    const root = document.createElement('div');
    root.tabIndex = 0;
    document.body.appendChild(root);
    root.focus();
    expect(document.activeElement).toBe(root);

    const detachedCell = document.createElement('div');
    detachedCell.tabIndex = 0;
    const controller = createOccurrenceDeleteFocusController();

    controller.arm({ viewRoot: root, nextKey: null, prevKey: null, fallbackCell: detachedCell });
    controller.consume();

    expect(document.activeElement).toBe(root); // 変化しない
    root.remove();
  });

  it('arm(null) の場合、consume は何もしない', () => {
    const root = document.createElement('div');
    document.body.appendChild(root);
    const a = makeOccurrenceElement('a');
    root.appendChild(a);
    a.focus();
    const controller = createOccurrenceDeleteFocusController();

    controller.arm(null);
    controller.consume();

    expect(document.activeElement).toBe(a); // 変化しない
    root.remove();
  });

  it('consume は予約を 1 回消費すると、再度呼んでも何もしない', () => {
    const root = document.createElement('div');
    document.body.appendChild(root);
    const a = makeOccurrenceElement('a');
    const b = makeOccurrenceElement('b');
    root.append(a, b);
    const controller = createOccurrenceDeleteFocusController();

    controller.arm({ viewRoot: root, nextKey: 'b', prevKey: null, fallbackCell: null });
    controller.consume();
    expect(document.activeElement).toBe(b);

    a.focus(); // フォーカスを a に戻す
    controller.consume(); // 予約は既に消費済みのため何もしない

    expect(document.activeElement).toBe(a);
    root.remove();
  });
});

describe('reportOperationRejected', () => {
  it('onOperationRejected が指定されていれば、渡された拒否内容でそのまま呼ばれる', () => {
    const onOperationRejected = vi.fn();
    const occurrence = makeOccurrence();
    const rejection: OperationRejection = { action: 'move', reason: 'constraint', occurrence };

    reportOperationRejected({ onOperationRejected }, rejection);

    expect(onOperationRejected).toHaveBeenCalledTimes(1);
    expect(onOperationRejected).toHaveBeenCalledWith(rejection);
  });

  it('occurrence を持たない拒否内容（action: "create"）もそのまま渡す', () => {
    const onOperationRejected = vi.fn();
    const rejection: OperationRejection = { action: 'create', reason: 'rejected' };

    reportOperationRejected({ onOperationRejected }, rejection);

    expect(onOperationRejected).toHaveBeenCalledWith(rejection);
  });

  it('onOperationRejected 未指定、または callbacks 自体が省略されている場合は何もしない（例外を投げない）', () => {
    const rejection: OperationRejection = { action: 'delete', reason: 'rejected' };

    expect(() => reportOperationRejected({}, rejection)).not.toThrow();
    expect(() => reportOperationRejected(undefined, rejection)).not.toThrow();
  });
});

describe('createClickSuppression', () => {
  /**
   * document へ pointerdown をディスパッチする。`isPrimary` を指定した場合は、指（タッチ）の
   * ポインタとして `isPrimary` / `pointerType` を持たせる。
   */
  function dispatchPointerDown(isPrimary?: boolean): void {
    const event = new MouseEvent('pointerdown', { bubbles: true });
    if (isPrimary !== undefined) {
      Object.defineProperty(event, 'isPrimary', { value: isPrimary });
      Object.defineProperty(event, 'pointerType', { value: 'touch' });
    }
    document.body.dispatchEvent(event);
  }

  it('予約していない状態の consume は false を返す', () => {
    const suppression = createClickSuppression();
    expect(suppression.consume()).toBe(false);
  });

  it('arm の後の consume は 1 回だけ true を返す', () => {
    const suppression = createClickSuppression();
    suppression.arm();
    expect(suppression.consume()).toBe(true);
    expect(suppression.consume()).toBe(false);
  });

  it('reset で予約が解除される', () => {
    const suppression = createClickSuppression();
    suppression.arm();
    suppression.reset();
    expect(suppression.consume()).toBe(false);
  });

  it('attach 中は、次の pointerdown で予約が解除される', () => {
    const suppression = createClickSuppression();
    const detach = suppression.attach();
    suppression.arm();
    dispatchPointerDown();
    expect(suppression.consume()).toBe(false);
    detach();
  });

  it('attach 中でも、主ポインタでない pointerdown（2 本目以降の指）では予約が解除されない', () => {
    const suppression = createClickSuppression();
    const detach = suppression.attach();
    suppression.arm();
    dispatchPointerDown(false);
    expect(suppression.consume()).toBe(true);
    detach();
  });

  it('pointerdown が途中の要素で伝播を止められても予約が解除される（キャプチャフェーズで受ける）', () => {
    const suppression = createClickSuppression();
    const detach = suppression.attach();
    const blocker = document.createElement('div');
    blocker.addEventListener('pointerdown', (event) => {
      event.stopPropagation();
    });
    document.body.appendChild(blocker);
    suppression.arm();
    blocker.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    expect(suppression.consume()).toBe(false);
    blocker.remove();
    detach();
  });

  it('attach の戻り値を呼んだ後は、pointerdown が来ても予約が解除されない', () => {
    const suppression = createClickSuppression();
    const detach = suppression.attach();
    detach();
    suppression.arm();
    dispatchPointerDown();
    expect(suppression.consume()).toBe(true);
  });
});

describe('createDragPreviewWriter', () => {
  /** テスト用の最小限のプレビュー（`range.start` の時刻で区別できるようにする）。 */
  function makePreview(hour: number): DragPreview {
    return {
      kind: 'create',
      occurrenceKey: null,
      range: {
        start: new Date(Date.UTC(2026, 6, 15, hour)),
        end: new Date(Date.UTC(2026, 6, 15, hour + 1)),
      },
      allDay: false,
    };
  }

  /** テスト用のカレンダーを作る。 */
  function makeApi(): CalendarApi {
    return createCalendar({ timeZone: 'Asia/Tokyo', initialView: 'week' });
  }

  it('set でストアのプレビューを設定し、clear で消す', () => {
    const api = makeApi();
    const writer = createDragPreviewWriter(api);

    writer.set(makePreview(1));
    expect(api.getState().dragPreview).toEqual(makePreview(1));

    writer.clear();
    expect(api.getState().dragPreview).toBeNull();
  });

  it('一度も set していない書き込み口の clear は、他の書き込み口が設定したプレビューを消さない', () => {
    const api = makeApi();
    const dragging = createDragPreviewWriter(api);
    const idle = createDragPreviewWriter(api);
    dragging.set(makePreview(1));

    idle.clear();

    expect(api.getState().dragPreview).toEqual(makePreview(1));
  });

  it('後から別の書き込み口が set した後は、先の書き込み口の clear ではプレビューが消えない', () => {
    const api = makeApi();
    const earlier = createDragPreviewWriter(api);
    const later = createDragPreviewWriter(api);
    earlier.set(makePreview(1));
    later.set(makePreview(3));

    earlier.clear();
    expect(api.getState().dragPreview).toEqual(makePreview(3));

    later.clear();
    expect(api.getState().dragPreview).toBeNull();
  });

  it('後から set した書き込み口が clear した後は、先の書き込み口の clear は何もしない（次に設定されたプレビューを消さない）', () => {
    const api = makeApi();
    const earlier = createDragPreviewWriter(api);
    const later = createDragPreviewWriter(api);
    const next = createDragPreviewWriter(api);
    earlier.set(makePreview(1));
    later.set(makePreview(3));
    later.clear();
    next.set(makePreview(5));

    earlier.clear();

    expect(api.getState().dragPreview).toEqual(makePreview(5));
  });

  it('clear した書き込み口でも、もう一度 set すれば再び自分のプレビューを消せる', () => {
    const api = makeApi();
    const writer = createDragPreviewWriter(api);
    writer.set(makePreview(1));
    writer.clear();

    writer.set(makePreview(2));
    expect(api.getState().dragPreview).toEqual(makePreview(2));
    writer.clear();
    expect(api.getState().dragPreview).toBeNull();
  });

  it('clear を続けて呼んでも、2 回目以降は何もしない', () => {
    const api = makeApi();
    const writer = createDragPreviewWriter(api);
    writer.set(makePreview(1));
    const setDragPreview = vi.spyOn(api, 'setDragPreview');

    writer.clear();
    writer.clear();

    expect(setDragPreview).toHaveBeenCalledTimes(1);
    expect(setDragPreview).toHaveBeenCalledWith(null);
  });

  it('持ち主の判定はカレンダーごとに独立している（別のカレンダーへの set は影響しない）', () => {
    const apiA = makeApi();
    const apiB = makeApi();
    const writerA = createDragPreviewWriter(apiA);
    const writerB = createDragPreviewWriter(apiB);
    writerA.set(makePreview(1));
    writerB.set(makePreview(3));

    writerA.clear();

    expect(apiA.getState().dragPreview).toBeNull();
    expect(apiB.getState().dragPreview).toEqual(makePreview(3));
  });
});

describe('slotTimeRangeMinutes', () => {
  it('slotMinTime / slotMaxTime を、日の 0:00 からの分に換算して返す', () => {
    expect(slotTimeRangeMinutes({ slotMinTime: '08:00', slotMaxTime: '18:30' })).toEqual({
      rangeStartMinutes: 480,
      rangeEndMinutes: 1110,
    });
  });

  it('既定の表示時間帯（00:00〜24:00）は 0〜1440 分になる', () => {
    expect(slotTimeRangeMinutes({ slotMinTime: '00:00', slotMaxTime: '24:00' })).toEqual({
      rangeStartMinutes: 0,
      rangeEndMinutes: 1440,
    });
  });
});

describe('createAutoScrollLoop', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** `requestAnimationFrame` を差し替え、予約されたフレームを 1 つずつ手動で実行できるようにする。 */
  function stubAnimationFrames(): { runFrame: () => void; pendingCount: () => number } {
    const frames = new Map<number, FrameRequestCallback>();
    let nextId = 1;
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback): number => {
      const id = nextId;
      nextId += 1;
      frames.set(id, callback);
      return id;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number): void => {
      frames.delete(id);
    });
    return {
      runFrame: (): void => {
        for (const [id, callback] of frames) {
          frames.delete(id);
          callback(0);
          return;
        }
      },
      pendingCount: (): number => frames.size,
    };
  }

  /** スクロール位置が 0〜`max` の範囲に収まる要素（スクロール可能範囲の端を再現する）。 */
  function makeScrollable(max: number): HTMLElement {
    const element = document.createElement('div');
    let top = 0;
    let left = 0;
    Object.defineProperty(element, 'scrollTop', {
      configurable: true,
      get: () => top,
      set: (value: number) => {
        top = Math.min(Math.max(value, 0), max);
      },
    });
    Object.defineProperty(element, 'scrollLeft', {
      configurable: true,
      get: () => left,
      set: (value: number) => {
        left = Math.min(Math.max(value, 0), max);
      },
    });
    return element;
  }

  it('スクロール位置が変わったフレームごとに、位置を進めた後で通知する', () => {
    const frames = stubAnimationFrames();
    const container = makeScrollable(1000);
    const positions: number[] = [];
    const loop = createAutoScrollLoop('vertical', () => {
      positions.push(container.scrollTop);
    });

    loop.update(container, 10);
    frames.runFrame();
    frames.runFrame();

    expect(positions).toEqual([10, 20]);
    loop.stop();
  });

  it('横方向のループは scrollLeft の変化を通知する', () => {
    const frames = stubAnimationFrames();
    const container = makeScrollable(1000);
    const positions: number[] = [];
    const loop = createAutoScrollLoop('horizontal', () => {
      positions.push(container.scrollLeft);
    });

    loop.update(container, 8);
    frames.runFrame();

    expect(positions).toEqual([8]);
    expect(container.scrollTop).toBe(0);
    loop.stop();
  });

  it('スクロール可能範囲の端に達して位置が変わらないフレームでは通知しない', () => {
    const frames = stubAnimationFrames();
    const container = makeScrollable(15);
    const onScrolled = vi.fn();
    const loop = createAutoScrollLoop('vertical', onScrolled);

    loop.update(container, 10);
    frames.runFrame(); // 0 → 10
    frames.runFrame(); // 10 → 15（端で頭打ち）
    frames.runFrame(); // 15 のまま
    frames.runFrame(); // 15 のまま

    expect(container.scrollTop).toBe(15);
    expect(onScrolled).toHaveBeenCalledTimes(2);
    loop.stop();
  });

  it('通知の中で stop を呼ぶと、以降のフレームは実行されない', () => {
    const frames = stubAnimationFrames();
    const container = makeScrollable(1000);
    const loop = createAutoScrollLoop('vertical', () => {
      loop.stop();
    });

    loop.update(container, 10);
    frames.runFrame();

    expect(frames.pendingCount()).toBe(0);
    frames.runFrame();
    expect(container.scrollTop).toBe(10);
  });

  it('通知先を省略してもスクロール位置は進む', () => {
    const frames = stubAnimationFrames();
    const container = makeScrollable(1000);
    const loop = createAutoScrollLoop('vertical');

    loop.update(container, 10);
    frames.runFrame();

    expect(container.scrollTop).toBe(10);
    loop.stop();
  });
});

describe('pointerIdOf / isNonPrimaryPointer', () => {
  /** `pointerId` / `isPrimary` / `pointerType` を指定した場合のみ持たせた pointerdown を作る。 */
  function makePointerDown(pointer: {
    pointerId?: number;
    isPrimary?: boolean;
    pointerType?: string;
  }): MouseEvent {
    const event = new MouseEvent('pointerdown', { bubbles: true });
    if (pointer.pointerId !== undefined) {
      Object.defineProperty(event, 'pointerId', { value: pointer.pointerId });
    }
    if (pointer.isPrimary !== undefined) {
      Object.defineProperty(event, 'isPrimary', { value: pointer.isPrimary });
    }
    if (pointer.pointerType !== undefined) {
      Object.defineProperty(event, 'pointerType', { value: pointer.pointerType });
    }
    return event;
  }

  it('pointerIdOf はイベントの pointerId を返す', () => {
    expect(pointerIdOf(makePointerDown({ pointerId: 7 }))).toBe(7);
  });

  it('pointerIdOf は pointerId が 0 のイベントでも 0 を返す（未指定と区別する）', () => {
    expect(pointerIdOf(makePointerDown({ pointerId: 0 }))).toBe(0);
  });

  it('pointerIdOf は pointerId を持たないイベント（MouseEvent）では undefined を返す', () => {
    expect(pointerIdOf(makePointerDown({}))).toBeUndefined();
  });

  it('isNonPrimaryPointer は isPrimary が true のイベントを主ポインタとして扱う', () => {
    expect(isNonPrimaryPointer(makePointerDown({ isPrimary: true, pointerType: 'touch' }))).toBe(
      false,
    );
  });

  it('isNonPrimaryPointer は isPrimary を持たないイベント（MouseEvent）を主ポインタとして扱う', () => {
    expect(isNonPrimaryPointer(makePointerDown({}))).toBe(false);
  });

  it('isNonPrimaryPointer は 2 本目以降の指（pointerType が touch で isPrimary が false）で true を返す', () => {
    expect(isNonPrimaryPointer(makePointerDown({ isPrimary: false, pointerType: 'touch' }))).toBe(
      true,
    );
  });

  it('isNonPrimaryPointer は機器の種類が空（pointerType が空文字）のイベントを、isPrimary が false でも主ポインタとして扱う', () => {
    // 初期化値を指定せずに合成した PointerEvent は isPrimary: false・pointerType: '' になる
    // （テストコードの `fireEvent.pointerDown` 等）。実際の 2 本目以降の指は機器の種類を持つ
    expect(isNonPrimaryPointer(makePointerDown({ isPrimary: false, pointerType: '' }))).toBe(false);
  });

  it.each(['mouse', 'pen'])(
    'isNonPrimaryPointer は pointerType が %s のイベントを、isPrimary が false でも主ポインタとして扱う',
    (pointerType) => {
      // マウスは常に主ポインタで、isPrimary が false になるのは isPrimary を指定せずに合成した
      // イベント（`fireEvent.pointerDown(element, { pointerType: 'mouse' })` 等）だけ
      expect(isNonPrimaryPointer(makePointerDown({ isPrimary: false, pointerType }))).toBe(false);
    },
  );

  it('isNonPrimaryPointer は pointerType を持たないイベントを、isPrimary が false でも主ポインタとして扱う', () => {
    expect(isNonPrimaryPointer(makePointerDown({ isPrimary: false }))).toBe(false);
  });
});

describe('attachDragSessionListeners', () => {
  /** 呼び出しを記録するハンドラ一式を作る。 */
  function makeHandlers(): {
    pointermove: Mock<(event: MouseEvent) => void>;
    pointerup: Mock<(event: MouseEvent) => void>;
    pointercancel: Mock<(event: PointerEvent) => void>;
    keydown: Mock<(event: KeyboardEvent) => void>;
  } {
    return {
      pointermove: vi.fn<(event: MouseEvent) => void>(),
      pointerup: vi.fn<(event: MouseEvent) => void>(),
      pointercancel: vi.fn<(event: PointerEvent) => void>(),
      keydown: vi.fn<(event: KeyboardEvent) => void>(),
    };
  }

  /**
   * document へポインタイベントをディスパッチする（`pointerId` / `pointerType` は指定した
   * 場合のみ持たせる）。
   */
  function dispatchPointer(type: string, pointerId?: number, pointerType?: string): void {
    const event = new MouseEvent(type, { bubbles: true });
    if (pointerId !== undefined) {
      Object.defineProperty(event, 'pointerId', { value: pointerId });
    }
    if (pointerType !== undefined) {
      Object.defineProperty(event, 'pointerType', { value: pointerType });
    }
    document.dispatchEvent(event);
  }

  it('セッションのポインタ ID を渡すと、別のポインタの pointermove / pointerup / pointercancel をハンドラへ渡さない', () => {
    const handlers = makeHandlers();
    const detach = attachDragSessionListeners(handlers, 1);

    dispatchPointer('pointermove', 2);
    dispatchPointer('pointerup', 2);
    dispatchPointer('pointercancel', 2);

    expect(handlers.pointermove).not.toHaveBeenCalled();
    expect(handlers.pointerup).not.toHaveBeenCalled();
    expect(handlers.pointercancel).not.toHaveBeenCalled();
    detach();
  });

  it('セッションと同じポインタ ID のイベントはハンドラへ渡す', () => {
    const handlers = makeHandlers();
    const detach = attachDragSessionListeners(handlers, 1);

    dispatchPointer('pointermove', 1);
    dispatchPointer('pointerup', 1);
    dispatchPointer('pointercancel', 1);

    expect(handlers.pointermove).toHaveBeenCalledTimes(1);
    expect(handlers.pointerup).toHaveBeenCalledTimes(1);
    expect(handlers.pointercancel).toHaveBeenCalledTimes(1);
    detach();
  });

  it('ポインタ ID を持たないイベント（MouseEvent）は、セッションのポインタのものとして扱う', () => {
    const handlers = makeHandlers();
    const detach = attachDragSessionListeners(handlers, 1);

    dispatchPointer('pointermove');
    dispatchPointer('pointerup');
    dispatchPointer('pointercancel');

    expect(handlers.pointermove).toHaveBeenCalledTimes(1);
    expect(handlers.pointerup).toHaveBeenCalledTimes(1);
    expect(handlers.pointercancel).toHaveBeenCalledTimes(1);
    detach();
  });

  it('機器の種類が空（pointerType が空文字）のイベントは、ポインタ ID が違ってもセッションのポインタのものとして扱う', () => {
    // 初期化値を指定せずに合成した PointerEvent は pointerId: 0・pointerType: '' になる
    // （pointerdown にだけ pointerId を指定したテストコードの move / up 等）
    const handlers = makeHandlers();
    const detach = attachDragSessionListeners(handlers, 1);

    dispatchPointer('pointermove', 0, '');
    dispatchPointer('pointerup', 0, '');
    dispatchPointer('pointercancel', 0, '');

    expect(handlers.pointermove).toHaveBeenCalledTimes(1);
    expect(handlers.pointerup).toHaveBeenCalledTimes(1);
    expect(handlers.pointercancel).toHaveBeenCalledTimes(1);
    detach();
  });

  it('機器の種類を持つ別のポインタ（2 本目の指など）のイベントはハンドラへ渡さない', () => {
    const handlers = makeHandlers();
    const detach = attachDragSessionListeners(handlers, 1);

    dispatchPointer('pointermove', 2, 'touch');
    dispatchPointer('pointerup', 2, 'touch');
    dispatchPointer('pointercancel', 2, 'touch');

    expect(handlers.pointermove).not.toHaveBeenCalled();
    expect(handlers.pointerup).not.toHaveBeenCalled();
    expect(handlers.pointercancel).not.toHaveBeenCalled();
    detach();
  });

  it('ポインタ ID を渡さないセッションは、どのポインタのイベントもハンドラへ渡す', () => {
    const handlers = makeHandlers();
    const detach = attachDragSessionListeners(handlers);

    dispatchPointer('pointermove', 2);
    dispatchPointer('pointerup', 3);
    dispatchPointer('pointercancel', 4);

    expect(handlers.pointermove).toHaveBeenCalledTimes(1);
    expect(handlers.pointerup).toHaveBeenCalledTimes(1);
    expect(handlers.pointercancel).toHaveBeenCalledTimes(1);
    detach();
  });

  it('keydown はポインタ ID に関係なくハンドラへ渡す', () => {
    const handlers = makeHandlers();
    const detach = attachDragSessionListeners(handlers, 1);

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

    expect(handlers.keydown).toHaveBeenCalledTimes(1);
    detach();
  });

  it('scroll ハンドラを渡すと、文書内の要素のスクロール（バブルしない scroll イベント）でも呼ばれる', () => {
    const scroll = vi.fn<() => void>();
    const detach = attachDragSessionListeners({ ...makeHandlers(), scroll }, 1);
    const scroller = document.createElement('div');
    document.body.appendChild(scroller);

    scroller.dispatchEvent(new Event('scroll'));
    document.dispatchEvent(new Event('scroll'));

    expect(scroll).toHaveBeenCalledTimes(2);
    scroller.remove();
    detach();
  });

  it('戻り値を呼ぶと、scroll を含むすべてのリスナーが解除される', () => {
    const scroll = vi.fn<() => void>();
    const handlers = { ...makeHandlers(), scroll };
    const detach = attachDragSessionListeners(handlers, 1);

    detach();
    dispatchPointer('pointermove', 1);
    dispatchPointer('pointerup', 1);
    dispatchPointer('pointercancel', 1);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    document.dispatchEvent(new Event('scroll'));

    expect(handlers.pointermove).not.toHaveBeenCalled();
    expect(handlers.pointerup).not.toHaveBeenCalled();
    expect(handlers.pointercancel).not.toHaveBeenCalled();
    expect(handlers.keydown).not.toHaveBeenCalled();
    expect(scroll).not.toHaveBeenCalled();
  });
});

describe('createMovedOccurrenceFocusController', () => {
  const VIEW_ROOT_SELECTOR = '[data-koyomi="timegrid"]';
  const OLD_START = new Date('2026-07-15T01:00:00Z');
  const NEW_START = new Date('2026-07-16T01:00:00Z');
  const OLD_KEY = `e1@${OLD_START.toISOString()}`;
  const NEW_KEY = `e1@${NEW_START.toISOString()}`;

  /** 動かす対象のオカレンス（キーは `イベント ID@開始`）。 */
  function makeMovingOccurrence(): EventOccurrence {
    return { ...makeOccurrence(), key: OLD_KEY };
  }

  /** ビュールートと、その中の予定要素を追加・削除するヘルパを作る。 */
  function mountView(): {
    root: HTMLElement;
    add: (key: string) => HTMLElement;
    outside: HTMLButtonElement;
  } {
    const root = document.createElement('div');
    root.setAttribute('data-koyomi', 'timegrid');
    const outside = document.createElement('button');
    document.body.append(root, outside);
    const add = (key: string): HTMLElement => {
      const element = document.createElement('div');
      element.tabIndex = 0;
      element.setAttribute('data-koyomi-occurrence', key);
      root.appendChild(element);
      return element;
    };
    return { root, add, outside };
  }

  /** `id` のイベントを表す最小限の `CalendarEvent`。 */
  function eventOf(id: string): CalendarEvent {
    return { id, title: '会議', start: '2026-07-15T10:00' };
  }

  afterEach(() => {
    document.body.replaceChildren();
  });

  it('フォーカス中の予定を動かすと、次の consume で動かした後の要素へフォーカスが移る', () => {
    const { add } = mountView();
    const before = add(OLD_KEY);
    before.focus();
    const controller = createMovedOccurrenceFocusController();
    const changes: EventChangeEntry[] = [{ before: eventOf('e1'), after: eventOf('e1') }];

    const result = controller.track(
      {
        occurrence: makeMovingOccurrence(),
        newStart: NEW_START,
        viewRootSelector: VIEW_ROOT_SELECTOR,
      },
      () => changes,
    );
    // 再レンダー: キーが変わるため、元の要素は取り除かれて新しい要素が作られる
    before.remove();
    const after = add(NEW_KEY);
    expect(document.activeElement).toBe(document.body);
    controller.consume();

    expect(result).toBe(changes);
    expect(document.activeElement).toBe(after);
  });

  it('予定の内側の要素（リサイズハンドル等）にフォーカスがある場合も、動かした後の要素へフォーカスが移る', () => {
    const { add } = mountView();
    const before = add(OLD_KEY);
    const inner = document.createElement('button');
    before.appendChild(inner);
    inner.focus();
    const controller = createMovedOccurrenceFocusController();

    controller.track(
      {
        occurrence: makeMovingOccurrence(),
        newStart: NEW_START,
        viewRootSelector: VIEW_ROOT_SELECTOR,
      },
      () => [{ before: eventOf('e1'), after: eventOf('e1') }],
    );
    before.remove();
    const after = add(NEW_KEY);
    controller.consume();

    expect(document.activeElement).toBe(after);
  });

  it('変更で新しく作られたイベント（オーバーライド・分割後のシリーズ）の要素を、元のイベントの要素より優先する', () => {
    const { add } = mountView();
    const before = add(OLD_KEY);
    before.focus();
    const controller = createMovedOccurrenceFocusController();

    controller.track(
      {
        occurrence: makeMovingOccurrence(),
        newStart: NEW_START,
        viewRootSelector: VIEW_ROOT_SELECTOR,
      },
      // マスターの変更（EXDATE の追加）と、オーバーライドの作成
      () => [{ before: eventOf('e1'), after: eventOf('e1') }, { after: eventOf('override-1') }],
    );
    before.remove();
    // 元のシリーズにも、動かした先と同じ開始のオカレンスがある
    add(NEW_KEY);
    const override = add(`override-1@${NEW_START.toISOString()}`);
    controller.consume();

    expect(document.activeElement).toBe(override);
  });

  it('対象の予定にフォーカスがなければ、変更後もフォーカスを動かさない', () => {
    const { add, outside } = mountView();
    const before = add(OLD_KEY);
    outside.focus();
    const controller = createMovedOccurrenceFocusController();

    controller.track(
      {
        occurrence: makeMovingOccurrence(),
        newStart: NEW_START,
        viewRootSelector: VIEW_ROOT_SELECTOR,
      },
      () => [{ before: eventOf('e1'), after: eventOf('e1') }],
    );
    before.remove();
    add(NEW_KEY);
    controller.consume();

    expect(document.activeElement).toBe(outside);
  });

  it('別の予定にフォーカスがある場合は、変更後もフォーカスを動かさない', () => {
    const { add } = mountView();
    const before = add(OLD_KEY);
    const other = add('other@2026-07-15T03:00:00.000Z');
    other.focus();
    const controller = createMovedOccurrenceFocusController();

    controller.track(
      {
        occurrence: makeMovingOccurrence(),
        newStart: NEW_START,
        viewRootSelector: VIEW_ROOT_SELECTOR,
      },
      () => [{ before: eventOf('e1'), after: eventOf('e1') }],
    );
    before.remove();
    add(NEW_KEY);
    controller.consume();

    expect(document.activeElement).toBe(other);
  });

  it('変更の適用後に利用者側が別の要素へフォーカスを移していたら、そのフォーカスを奪わない', () => {
    const { add, outside } = mountView();
    const before = add(OLD_KEY);
    before.focus();
    const controller = createMovedOccurrenceFocusController();

    controller.track(
      {
        occurrence: makeMovingOccurrence(),
        newStart: NEW_START,
        viewRootSelector: VIEW_ROOT_SELECTOR,
      },
      () => [{ before: eventOf('e1'), after: eventOf('e1') }],
    );
    // onEventChange でダイアログを開いてフォーカスを移した場合など
    outside.focus();
    before.remove();
    add(NEW_KEY);
    controller.consume();

    expect(document.activeElement).toBe(outside);
  });

  it('動かした後の要素が見つからなければ何もせず、予約は 1 回で消える', () => {
    const { add } = mountView();
    const before = add(OLD_KEY);
    before.focus();
    const controller = createMovedOccurrenceFocusController();

    controller.track(
      {
        occurrence: makeMovingOccurrence(),
        newStart: NEW_START,
        viewRootSelector: VIEW_ROOT_SELECTOR,
      },
      () => [{ before: eventOf('e1'), after: eventOf('e1') }],
    );
    // 表示範囲の外へ動いた場合など
    before.remove();
    controller.consume();
    expect(document.activeElement).toBe(document.body);

    // 後から同じキーの要素が現れても、消費済みの予約ではフォーカスを移さない
    add(NEW_KEY);
    controller.consume();
    expect(document.activeElement).toBe(document.body);
  });

  it('適用が例外を投げた場合は例外をそのまま伝え、フォーカスの移動を予約しない', () => {
    const { add } = mountView();
    const before = add(OLD_KEY);
    before.focus();
    const controller = createMovedOccurrenceFocusController();

    expect(() =>
      controller.track(
        {
          occurrence: makeMovingOccurrence(),
          newStart: NEW_START,
          viewRootSelector: VIEW_ROOT_SELECTOR,
        },
        () => {
          throw new Error('適用に失敗');
        },
      ),
    ).toThrow('適用に失敗');
    before.remove();
    add(NEW_KEY);
    controller.consume();

    expect(document.activeElement).toBe(document.body);
  });

  it('ビュールートが見つからない要素にフォーカスがある場合は、フォーカスの移動を予約しない', () => {
    const stray = document.createElement('div');
    stray.tabIndex = 0;
    stray.setAttribute('data-koyomi-occurrence', OLD_KEY);
    document.body.appendChild(stray);
    stray.focus();
    const controller = createMovedOccurrenceFocusController();

    controller.track(
      {
        occurrence: makeMovingOccurrence(),
        newStart: NEW_START,
        viewRootSelector: VIEW_ROOT_SELECTOR,
      },
      () => [{ before: eventOf('e1'), after: eventOf('e1') }],
    );
    stray.remove();
    const { add } = mountView();
    add(NEW_KEY);
    controller.consume();

    expect(document.activeElement).toBe(document.body);
  });
});
