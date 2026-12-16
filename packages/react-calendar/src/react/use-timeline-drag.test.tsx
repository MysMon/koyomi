/**
 * use-timeline-drag.ts のテスト。
 *
 * `TimelineView` を `CalendarProvider` 配下で描画し、実際の DOM に対する
 * pointerdown → pointermove → pointerup / keydown のディスパッチを通じて
 * フックの挙動を検証する（`timeline-view.test.tsx` と同じハーネス流儀、
 * ドラッグ操作のシミュレーションは `use-resource-grid-drag.test.tsx` の手法を踏襲）。
 *
 * 行（`data-koyomi="timeline-row"`）の `getBoundingClientRect` をモックし、
 * 幅を `timelineDays * 1440`px（= 表示分 1 分 1px）にすることで、clientX が
 * そのまま「表示分」になるようにする（§7.2 の座標系）。
 */
import { act, fireEvent, render, renderHook } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from 'vitest';
import { parseDateValue } from '../core/timezone';
import type {
  BusinessHoursRule,
  CalendarEvent,
  CalendarResource,
  RecurringEditScope,
  TimelineScale,
} from '../core/types';
import { TimelineView } from './components/timeline-view';
import { CalendarProvider } from './context';
import type { CalendarInteractionCallbacks, UseCalendarResult } from './types';
import { useCalendar } from './use-calendar';
import { useTimelineDrag } from './use-timeline-drag';

/** 表示タイムゾーン。 */
const TOKYO = 'Asia/Tokyo';
/** テスト用の固定「現在時刻」。Asia/Tokyo で 2026-07-15（水） 10:00。 */
const NOW = new Date('2026-07-15T01:00:00Z');
/** タイムラインの表示 1 日目（NOW の属する日）。 */
const DAY0 = '2026-07-15';
/** タイムラインの表示 2 日目（`timelineDays: 2` のときのみ使用）。 */
const DAY1 = '2026-07-16';
/** DAY0 の前日（日をまたぐオカレンスの検証用）。 */
const PREV_DAY = '2026-07-14';

/** 東京タイムゾーンの現地時刻 `'YYYY-MM-DDTHH:mm'` から絶対時刻を作るテストヘルパ。 */
function at(isoLocal: string): Date {
  return parseDateValue(isoLocal, TOKYO, false);
}

/** events 未指定時に毎レンダー同じ参照を渡し、useCalendar の開発時警告を避ける。 */
const EMPTY_EVENTS: readonly CalendarEvent[] = [];

/** 2 リソース分の固定フィクスチャ。 */
const CRANE_1: CalendarResource = { id: 'crane-1', title: 'クレーン1号機' };
const CRANE_2: CalendarResource = { id: 'crane-2', title: 'クレーン2号機' };

/** 1 日の分（24:00 = 1440 分）。 */
const MINUTES_PER_DAY = 1440;
/** 行の高さ（px）。行ごとに重ならない範囲を割り当てる。 */
const ROW_HEIGHT = 100;

/** テスト用ハーネスの props。 */
interface HarnessProps {
  events?: readonly CalendarEvent[];
  resources?: readonly CalendarResource[];
  unassignedLane?: 'auto' | 'always';
  timelineDays?: number;
  timelineScale?: TimelineScale;
  callbacks?: CalendarInteractionCallbacks;
  snapMinutes?: number;
  defaultEventMinutes?: number;
  eventOverlap?: boolean;
  eventConstraint?: 'businessHours' | readonly BusinessHoursRule[];
  businessHours?: readonly BusinessHoursRule[];
  sink?: { current: UseCalendarResult | null };
}

/** `TimelineView` を `CalendarProvider` 配下で描画するテスト用ハーネス。 */
function Harness(props: HarnessProps): ReactElement {
  const calendar = useCalendar({
    timeZone: TOKYO,
    now: () => NOW,
    initialDate: NOW,
    initialView: 'timeline',
    events: props.events ?? EMPTY_EVENTS,
    resources: props.resources ?? EMPTY_EVENTS,
    unassignedLane: props.unassignedLane ?? 'auto',
    ...(props.timelineDays !== undefined ? { timelineDays: props.timelineDays } : {}),
    ...(props.timelineScale !== undefined ? { timelineScale: props.timelineScale } : {}),
    ...(props.snapMinutes !== undefined ? { snapMinutes: props.snapMinutes } : {}),
    ...(props.defaultEventMinutes !== undefined
      ? { defaultEventMinutes: props.defaultEventMinutes }
      : {}),
    ...(props.eventOverlap !== undefined ? { eventOverlap: props.eventOverlap } : {}),
    ...(props.eventConstraint !== undefined ? { eventConstraint: props.eventConstraint } : {}),
    ...(props.businessHours !== undefined ? { businessHours: props.businessHours } : {}),
  });
  if (props.sink) {
    props.sink.current = calendar;
  }
  return (
    <CalendarProvider value={calendar} callbacks={props.callbacks ?? {}}>
      <TimelineView />
    </CalendarProvider>
  );
}

/** テスト用カレンダー＋ハーネスを描画するヘルパ。 */
function renderHarness(options: HarnessProps = {}): {
  container: HTMLElement;
  sink: { current: UseCalendarResult | null };
} {
  const sink: { current: UseCalendarResult | null } = { current: null };
  const { container } = render(<Harness {...options} sink={sink} />);
  return { container, sink };
}

/**
 * 行（`timeline-row`）の `getBoundingClientRect` を固定矩形にモックする（DOM 順 = 行順）。
 * 幅を `timelineDays * 1440`px にすることで、clientX(px) がそのまま表示分になる。
 */
function mockAllRowRects(container: HTMLElement, timelineDays: number): void {
  const totalMinutes = timelineDays * MINUTES_PER_DAY;
  const rows = container.querySelectorAll('[data-koyomi="timeline-row"]');
  rows.forEach((element, index) => {
    vi.spyOn(element as HTMLElement, 'getBoundingClientRect').mockReturnValue(
      DOMRect.fromRect({ x: 0, y: index * ROW_HEIGHT, width: totalMinutes, height: ROW_HEIGHT }),
    );
  });
}

/** 指定インデックスの行の中心 clientY を返す。 */
function rowCenterY(index: number): number {
  return index * ROW_HEIGHT + ROW_HEIGHT / 2;
}

/** 表示分（`dayIndex 日目の hh:mm`）から clientX（px = 表示分）を返す。 */
function dm(dayIndex: number, hh: number, mm: number): number {
  return dayIndex * MINUTES_PER_DAY + hh * 60 + mm;
}

/** オカレンスキー（`${eventId}@${開始時刻の ISO 文字列}`）から帯要素を取得する。 */
function getItemElement(container: HTMLElement, eventId: string, startIso: string): HTMLElement {
  const key = `${eventId}@${at(startIso).toISOString()}`;
  const element = container.querySelector(`[data-koyomi-occurrence="${key}"]`);
  if (element === null) {
    throw new Error(`帯要素が見つかりません: ${key}`);
  }
  return element as HTMLElement;
}

/**
 * React 要素への pointerdown ディスパッチ。
 * jsdom は `PointerEvent` 未実装のため、`MouseEvent` を `'pointerdown'` として
 * 明示的に生成しディスパッチする（`use-resource-grid-drag.test.tsx` と同じ手法）。
 */
function firePointerDown(element: Element, clientX: number, clientY: number): void {
  fireEvent(
    element,
    new MouseEvent('pointerdown', { clientX, clientY, button: 0, bubbles: true, cancelable: true }),
  );
}

/** document への pointermove ディスパッチ（同期）。 */
function movePointer(clientX: number, clientY: number): void {
  act(() => {
    document.dispatchEvent(new MouseEvent('pointermove', { clientX, clientY, bubbles: true }));
  });
}

/** document への pointerup ディスパッチ（同期）。 */
function releasePointer(clientX: number, clientY: number): void {
  act(() => {
    document.dispatchEvent(new MouseEvent('pointerup', { clientX, clientY, bubbles: true }));
  });
}

/** document への Escape キー押下ディスパッチ。 */
function pressEscape(): void {
  act(() => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
}

/** document への pointercancel ディスパッチ（`use-time-grid-drag.test.tsx` と同じ手法）。 */
function firePointerCancel(): void {
  act(() => {
    document.dispatchEvent(new MouseEvent('pointercancel', { bubbles: true }));
  });
}

describe('useTimelineDrag - 作成', () => {
  it('行の横ドラッグで onSelectRange が選択行の resourceId 付きで呼ばれる', () => {
    const onSelectRange = vi.fn();
    const { container, sink } = renderHarness({
      resources: [CRANE_1, CRANE_2],
      timelineDays: 1,
      callbacks: { onSelectRange },
    });
    mockAllRowRects(container, 1);
    const rows = container.querySelectorAll('[data-koyomi="timeline-row"]');
    const craneTwoRow = rows[1];
    if (craneTwoRow === undefined) {
      throw new Error('crane-2 行が見つかりません');
    }
    const y = rowCenterY(1);

    firePointerDown(craneTwoRow, dm(0, 10, 0), y); // 10:00
    movePointer(dm(0, 11, 30), y); // 11:30
    releasePointer(dm(0, 11, 30), y);

    expect(onSelectRange).toHaveBeenCalledWith({
      range: { start: at(`${DAY0}T10:00`), end: at(`${DAY0}T11:30`) },
      allDay: false,
      resourceId: 'crane-2',
    });
    expect(sink.current?.api.getEvents()).toHaveLength(0);
  });
});

describe('useTimelineDrag - 移動・リサイズ', () => {
  it('帯の横ドラッグで行をまたぐと時間と resourceId の変更が 1 回の updateEvent に合成される', () => {
    const onEventChange = vi.fn();
    const event: CalendarEvent = {
      id: 'ev-move',
      title: '荷揚げ',
      start: `${DAY0}T09:00`,
      end: `${DAY0}T10:00`,
      resourceId: 'crane-1',
    };
    const { container, sink } = renderHarness({
      resources: [CRANE_1, CRANE_2],
      timelineDays: 1,
      events: [event],
      callbacks: { onEventChange },
    });
    mockAllRowRects(container, 1);
    const itemEl = getItemElement(container, 'ev-move', `${DAY0}T09:00`);
    if (sink.current === null) {
      throw new Error('sink が設定されていません');
    }
    const updateEventSpy = vi.spyOn(sink.current.api, 'updateEvent');

    firePointerDown(itemEl, dm(0, 9, 0), rowCenterY(0)); // crane-1 行 9:00 を掴む
    movePointer(dm(0, 10, 0), rowCenterY(1)); // crane-2 行 10:00 へ（+1h）
    releasePointer(dm(0, 10, 0), rowCenterY(1));

    expect(updateEventSpy).toHaveBeenCalledTimes(1);
    expect(updateEventSpy).toHaveBeenCalledWith(
      'ev-move',
      { start: at(`${DAY0}T10:00`), end: at(`${DAY0}T11:00`), resourceId: 'crane-2' },
      undefined,
    );
    const events = sink.current.api.getEvents();
    expect(events[0]).toMatchObject({
      resourceId: 'crane-2',
      start: at(`${DAY0}T10:00`),
      end: at(`${DAY0}T11:00`),
    });
    expect(onEventChange).toHaveBeenCalledWith({
      occurrence: expect.objectContaining({ eventId: 'ev-move' }),
      newRange: { start: at(`${DAY0}T10:00`), end: at(`${DAY0}T11:00`) },
      allDay: false,
      scope: null,
      resourceId: 'crane-2',
      // 単発イベントの移動では、変更前（event）・変更後（events[0]）の
      // before/after が 1 件のみ含まれる
      changes: [{ before: event, after: events[0], index: 0 }],
    });
  });

  it('右端リサイズで終了時刻だけが変わり、resourceId は不変', () => {
    const event: CalendarEvent = {
      id: 'ev-resize',
      title: '荷揚げ',
      start: `${DAY0}T09:00`,
      end: `${DAY0}T10:00`,
      resourceId: 'crane-1',
    };
    const { container, sink } = renderHarness({
      resources: [CRANE_1],
      timelineDays: 1,
      events: [event],
    });
    mockAllRowRects(container, 1);
    const itemEl = getItemElement(container, 'ev-resize', `${DAY0}T09:00`);
    const handleEl = itemEl.querySelector('[data-koyomi-resize-handle="end"]');
    if (handleEl === null) {
      throw new Error('リサイズハンドルが見つかりません');
    }

    firePointerDown(handleEl, dm(0, 10, 0), rowCenterY(0)); // 10:00（終了端）
    movePointer(dm(0, 11, 0), rowCenterY(0)); // 11:00
    releasePointer(dm(0, 11, 0), rowCenterY(0));

    const events = sink.current?.api.getEvents() ?? [];
    expect(events[0]).toMatchObject({
      start: at(`${DAY0}T09:00`),
      end: at(`${DAY0}T11:00`),
      resourceId: 'crane-1',
    });
  });

  it('editable: false の帯はドラッグを開始しない（変更されない）', () => {
    const event: CalendarEvent = {
      id: 'ev-locked',
      title: '固定',
      start: `${DAY0}T09:00`,
      end: `${DAY0}T10:00`,
      resourceId: 'crane-1',
      editable: false,
    };
    const { container, sink } = renderHarness({
      resources: [CRANE_1, CRANE_2],
      timelineDays: 1,
      events: [event],
    });
    mockAllRowRects(container, 1);
    const itemEl = getItemElement(container, 'ev-locked', `${DAY0}T09:00`);

    firePointerDown(itemEl, dm(0, 9, 0), rowCenterY(0));
    movePointer(dm(0, 11, 0), rowCenterY(1));
    releasePointer(dm(0, 11, 0), rowCenterY(1));

    const events = sink.current?.api.getEvents() ?? [];
    // 変更されていないため、ソースイベントの start/end は元の文字列のまま
    expect(events[0]).toMatchObject({
      start: `${DAY0}T09:00`,
      end: `${DAY0}T10:00`,
      resourceId: 'crane-1',
    });
    expect(sink.current?.state.dragPreview).toBeNull();
  });
});

describe('useTimelineDrag - 複数リソース割当（resourceIds）', () => {
  /** 指定行キーの行内にある帯要素を取得する（複数レーンに同一オカレンスが表示されるため）。 */
  function getItemElementInRow(
    container: HTMLElement,
    rowKey: string,
    eventId: string,
    startIso: string,
  ): HTMLElement {
    const key = `${eventId}@${at(startIso).toISOString()}`;
    const element = container.querySelector(
      `[data-koyomi="timeline-row"][data-koyomi-resource="${rowKey}"] [data-koyomi-occurrence="${key}"]`,
    );
    if (element === null) {
      throw new Error(`行 ${rowKey} 内に帯要素が見つかりません: ${key}`);
    }
    return element as HTMLElement;
  }

  const CRANE_3: CalendarResource = { id: 'crane-3', title: 'クレーン3号機' };

  it('ドラッグした行の割当だけが移動先に変わり、他の行の割当は保持される', () => {
    const event: CalendarEvent = {
      id: 'ev-multi',
      title: '共同作業',
      start: `${DAY0}T09:00`,
      end: `${DAY0}T10:00`,
      resourceIds: ['crane-1', 'crane-3'],
    };
    const { container, sink } = renderHarness({
      resources: [CRANE_1, CRANE_2, CRANE_3],
      timelineDays: 1,
      events: [event],
    });
    mockAllRowRects(container, 1);
    const itemEl = getItemElementInRow(container, 'r:crane-1', 'ev-multi', `${DAY0}T09:00`);

    firePointerDown(itemEl, dm(0, 9, 0), rowCenterY(0)); // crane-1 行 9:00 を掴む
    movePointer(dm(0, 9, 0), rowCenterY(1)); // crane-2 行へ（時間は不変）
    releasePointer(dm(0, 9, 0), rowCenterY(1));

    const events = sink.current?.api.getEvents() ?? [];
    expect(events[0]?.resourceIds).toEqual(['crane-2', 'crane-3']);
    expect(events[0]).not.toHaveProperty('resourceId');
  });

  it('ArrowDown でフォーカス中の行の割当だけが隣の行へ移る（時間は不変）', async () => {
    const event: CalendarEvent = {
      id: 'ev-multi-key',
      title: '共同作業',
      start: `${DAY0}T09:00`,
      end: `${DAY0}T10:00`,
      resourceIds: ['crane-1', 'crane-3'],
    };
    const { container, sink } = renderHarness({
      resources: [CRANE_1, CRANE_2, CRANE_3],
      timelineDays: 1,
      events: [event],
    });
    const itemEl = getItemElementInRow(container, 'r:crane-1', 'ev-multi-key', `${DAY0}T09:00`);

    await act(async () => {
      fireEvent.keyDown(itemEl, { key: 'ArrowDown' });
    });

    const events = sink.current?.api.getEvents() ?? [];
    expect(events[0]?.resourceIds).toEqual(['crane-2', 'crane-3']);
    expect(events[0]).toMatchObject({ start: `${DAY0}T09:00`, end: `${DAY0}T10:00` });
  });

  it('未割り当て行へドラッグするとドラッグした行の割当だけが外れる', () => {
    const event: CalendarEvent = {
      id: 'ev-multi-unassign',
      title: '共同作業',
      start: `${DAY0}T09:00`,
      end: `${DAY0}T10:00`,
      resourceIds: ['crane-1', 'crane-2'],
    };
    const { container, sink } = renderHarness({
      resources: [CRANE_1, CRANE_2],
      unassignedLane: 'always',
      timelineDays: 1,
      events: [event],
    });
    mockAllRowRects(container, 1);
    const itemEl = getItemElementInRow(
      container,
      'r:crane-2',
      'ev-multi-unassign',
      `${DAY0}T09:00`,
    );

    firePointerDown(itemEl, dm(0, 9, 0), rowCenterY(1)); // crane-2 行を掴む
    movePointer(dm(0, 9, 0), rowCenterY(2)); // 未割り当て行へ
    releasePointer(dm(0, 9, 0), rowCenterY(2));

    const events = sink.current?.api.getEvents() ?? [];
    expect(events[0]?.resourceIds).toEqual(['crane-1']);
  });
});

describe('useTimelineDrag - 追加通知（onEventDoubleClick / onEventContextMenu / onEventHover / onEventHoverEnd）', () => {
  const EVENT: CalendarEvent = {
    id: 'ev-notify',
    title: '会議',
    start: `${DAY0}T10:00`,
    end: `${DAY0}T11:00`,
    resourceId: 'crane-1',
  };

  it('ダブルクリックで onEventDoubleClick がオカレンスと nativeEvent を受け取る', () => {
    const onEventDoubleClick = vi.fn();
    const { container } = renderHarness({
      resources: [CRANE_1],
      timelineDays: 1,
      events: [EVENT],
      callbacks: { onEventDoubleClick },
    });
    mockAllRowRects(container, 1);
    const itemEl = getItemElement(container, 'ev-notify', `${DAY0}T10:00`);

    fireEvent.dblClick(itemEl);

    expect(onEventDoubleClick).toHaveBeenCalledTimes(1);
    expect(onEventDoubleClick.mock.calls[0]?.[0]?.event.title).toBe('会議');
    expect(onEventDoubleClick.mock.calls[0]?.[1]).toBeInstanceOf(MouseEvent);
  });

  it('コンテキストメニュー操作で onEventContextMenu が呼ばれ、ライブラリは preventDefault しない', () => {
    const onEventContextMenu = vi.fn();
    const { container } = renderHarness({
      resources: [CRANE_1],
      timelineDays: 1,
      events: [EVENT],
      callbacks: { onEventContextMenu },
    });
    mockAllRowRects(container, 1);
    const itemEl = getItemElement(container, 'ev-notify', `${DAY0}T10:00`);

    const contextMenuEvent = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    const preventDefaultSpy = vi.spyOn(contextMenuEvent, 'preventDefault');
    fireEvent(itemEl, contextMenuEvent);

    expect(onEventContextMenu).toHaveBeenCalledTimes(1);
    expect(preventDefaultSpy).not.toHaveBeenCalled();
  });

  it('pointerover/pointerout（外部要素からの出入り）で onEventHover / onEventHoverEnd が呼ばれる', () => {
    const onEventHover = vi.fn();
    const onEventHoverEnd = vi.fn();
    const { container } = renderHarness({
      resources: [CRANE_1],
      timelineDays: 1,
      events: [EVENT],
      callbacks: { onEventHover, onEventHoverEnd },
    });
    mockAllRowRects(container, 1);
    const itemEl = getItemElement(container, 'ev-notify', `${DAY0}T10:00`);
    const outside = document.createElement('div');
    document.body.appendChild(outside);

    fireEvent(itemEl, new MouseEvent('pointerover', { bubbles: true, relatedTarget: outside }));
    expect(onEventHover).toHaveBeenCalledTimes(1);

    fireEvent(itemEl, new MouseEvent('pointerout', { bubbles: true, relatedTarget: outside }));
    expect(onEventHoverEnd).toHaveBeenCalledTimes(1);
  });

  it('コールバック未指定時は getItemProps() のキー集合が従来と完全一致する（追加通知系のキーを含まない）', () => {
    const { result } = renderHook(() => {
      const calendar = useCalendar({
        timeZone: TOKYO,
        now: () => NOW,
        initialDate: NOW,
        initialView: 'timeline',
        events: [EVENT],
        resources: [CRANE_1],
        timelineDays: 1,
      });
      const drag = useTimelineDrag({ calendar });
      return { calendar, drag };
    });

    const { viewModel } = result.current.calendar;
    if (viewModel.type !== 'timeline') {
      throw new Error('テストはタイムラインビューを前提とする');
    }
    const item = viewModel.rows
      .flatMap((row) => row.items)
      .find((positioned) => positioned.occurrence.eventId === 'ev-notify');
    if (item === undefined) {
      throw new Error('アイテムが見つかりません');
    }

    const props = result.current.drag.getItemProps(item);

    expect(Object.keys(props).sort()).toEqual(
      ['data-koyomi-occurrence', 'onClick', 'onKeyDown', 'onPointerDown', 'tabIndex'].sort(),
    );
  });

  describe('props を組み立てた後にコールバックを差し替えた場合', () => {
    /** 追加通知系コールバック 1 つ分のモックの型（4 つとも同じシグネチャ）。 */
    type NotifyMock = Mock<NonNullable<CalendarInteractionCallbacks['onEventDoubleClick']>>;

    /** 4 つの追加通知系コールバックのモック一式を作る。 */
    function makeNotifyCallbacks(): {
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

    /** 各コールバックが呼ばれた回数を取り出す。 */
    function callCounts(callbacks: ReturnType<typeof makeNotifyCallbacks>): Record<string, number> {
      return {
        onEventDoubleClick: callbacks.onEventDoubleClick.mock.calls.length,
        onEventContextMenu: callbacks.onEventContextMenu.mock.calls.length,
        onEventHover: callbacks.onEventHover.mock.calls.length,
        onEventHoverEnd: callbacks.onEventHoverEnd.mock.calls.length,
      };
    }

    /** props に含まれる追加通知系のキーだけを取り出す。 */
    function notificationKeys(props: object): string[] {
      const names = ['onDoubleClick', 'onContextMenu', 'onPointerEnter', 'onPointerLeave'];
      return Object.keys(props).filter((key) => names.includes(key));
    }

    const EVENTS: readonly CalendarEvent[] = [EVENT];
    const RESOURCES: readonly CalendarResource[] = [CRANE_1];

    /**
     * `initial` のコールバックでフックを描画する。`buildProps` は呼んだ時点のフックから
     * 帯の props を組み立て、`replaceCallbacks` はコールバックを差し替えて再レンダーする。
     */
    function setup(initial: CalendarInteractionCallbacks): {
      buildProps: () => ReturnType<ReturnType<typeof useTimelineDrag>['getItemProps']>;
      replaceCallbacks: (next: CalendarInteractionCallbacks) => void;
    } {
      const { result, rerender } = renderHook(
        (callbacks: CalendarInteractionCallbacks) => {
          const calendar = useCalendar({
            timeZone: TOKYO,
            now: () => NOW,
            initialDate: NOW,
            initialView: 'timeline',
            events: EVENTS,
            resources: RESOURCES,
            timelineDays: 1,
          });
          const drag = useTimelineDrag({ calendar, callbacks });
          return { calendar, drag };
        },
        { initialProps: initial },
      );
      return {
        buildProps: () => {
          const { viewModel } = result.current.calendar;
          if (viewModel.type !== 'timeline') {
            throw new Error('テストはタイムラインビューを前提とする');
          }
          const item = viewModel.rows
            .flatMap((row) => row.items)
            .find((positioned) => positioned.occurrence.eventId === 'ev-notify');
          if (item === undefined) {
            throw new Error('アイテムが見つかりません');
          }
          return result.current.drag.getItemProps(item);
        },
        replaceCallbacks: (next) => {
          rerender(next);
        },
      };
    }

    /**
     * 組み立て済みの props をそのまま付けた要素を描画し、dblclick / contextmenu /
     * pointerenter / pointerleave を 1 回ずつ起こす。props を組み立て直さずに使い続ける
     * 要素（メモ化された予定要素）に相当する。
     */
    function fireAllNotificationsWith(
      props: ReturnType<ReturnType<typeof useTimelineDrag>['getItemProps']>,
    ): void {
      const { getByTestId } = render(<div data-testid="kept-props" {...props} />);
      const element = getByTestId('kept-props');
      const outside = document.createElement('div');
      document.body.appendChild(outside);
      fireEvent.dblClick(element);
      fireEvent.contextMenu(element);
      fireEvent(element, new MouseEvent('pointerover', { bubbles: true, relatedTarget: outside }));
      fireEvent(element, new MouseEvent('pointerout', { bubbles: true, relatedTarget: outside }));
    }

    it('組み立て済みの props のハンドラは、差し替え後のコールバックを呼ぶ', () => {
      const initial = makeNotifyCallbacks();
      const replaced = makeNotifyCallbacks();
      const { buildProps, replaceCallbacks } = setup(initial);
      const props = buildProps();

      replaceCallbacks(replaced);
      fireAllNotificationsWith(props);

      expect(callCounts(replaced)).toEqual({
        onEventDoubleClick: 1,
        onEventContextMenu: 1,
        onEventHover: 1,
        onEventHoverEnd: 1,
      });
      expect(callCounts(initial)).toEqual({
        onEventDoubleClick: 0,
        onEventContextMenu: 0,
        onEventHover: 0,
        onEventHoverEnd: 0,
      });
    });

    it('組み立て済みの props のハンドラは、外されたコールバックを呼ばない', () => {
      const initial = makeNotifyCallbacks();
      const { buildProps, replaceCallbacks } = setup(initial);
      const props = buildProps();

      replaceCallbacks({});
      fireAllNotificationsWith(props);

      expect(callCounts(initial)).toEqual({
        onEventDoubleClick: 0,
        onEventContextMenu: 0,
        onEventHover: 0,
        onEventHoverEnd: 0,
      });
    });

    it('リスナーの有無は props を組み立てた時点の指定で決まり、指定の有無が変わった後に組み立てた props へ反映される', () => {
      const { buildProps, replaceCallbacks } = setup({});
      expect(notificationKeys(buildProps())).toEqual([]);

      replaceCallbacks({ onEventDoubleClick: vi.fn(), onEventHover: vi.fn() });
      expect(notificationKeys(buildProps()).sort()).toEqual(['onDoubleClick', 'onPointerEnter']);

      replaceCallbacks({});
      expect(notificationKeys(buildProps())).toEqual([]);
    });
  });
});

describe('useTimelineDrag - 終日帯の日単位移動', () => {
  it('終日帯の横ドラッグは日単位でスナップ移動する', () => {
    const onEventChange = vi.fn();
    const event: CalendarEvent = {
      id: 'ev-allday',
      title: '定期点検',
      start: DAY0,
      end: DAY1,
      allDay: true,
      resourceId: 'crane-1',
    };
    const { container, sink } = renderHarness({
      resources: [CRANE_1],
      timelineDays: 2,
      events: [event],
      callbacks: { onEventChange },
    });
    mockAllRowRects(container, 2);
    const itemEl = container.querySelector('[data-koyomi="timeline-item"][data-all-day="true"]');
    if (itemEl === null) {
      throw new Error('終日の帯が見つかりません');
    }

    firePointerDown(itemEl, dm(0, 10, 0), rowCenterY(0)); // 1 日目 10:00 を掴む
    movePointer(dm(1, 10, 0), rowCenterY(0)); // 2 日目 10:00（+1 日）
    releasePointer(dm(1, 10, 0), rowCenterY(0));

    // 終日帯の移動はタイムゾーンに依存しない日付キー文字列で書き込まれる
    const events = sink.current?.api.getEvents() ?? [];
    expect(events[0]).toMatchObject({
      allDay: true,
      resourceId: 'crane-1',
      start: DAY1,
      end: '2026-07-17',
    });
    expect(onEventChange).toHaveBeenCalledWith({
      occurrence: expect.objectContaining({ eventId: 'ev-allday' }),
      newRange: { start: at(`${DAY1}T00:00`), end: at('2026-07-17T00:00') },
      allDay: true,
      scope: null,
      resourceId: 'crane-1',
      changes: [{ before: event, after: events[0], index: 0 }],
    });
  });
});

describe("useTimelineDrag - timelineScale !== 'hour' の日単位スナップ", () => {
  it('時間指定の帯をドラッグすると日単位スナップで移動する（時刻は維持）', () => {
    const onEventChange = vi.fn();
    const event: CalendarEvent = {
      id: 'ev-week-move',
      title: '荷揚げ',
      start: `${DAY0}T10:00`,
      end: `${DAY0}T11:00`,
      resourceId: 'crane-1',
    };
    const { container, sink } = renderHarness({
      resources: [CRANE_1],
      timelineDays: 3,
      timelineScale: 'week',
      events: [event],
      callbacks: { onEventChange },
    });
    mockAllRowRects(container, 3);
    const itemEl = getItemElement(container, 'ev-week-move', `${DAY0}T10:00`);

    firePointerDown(itemEl, dm(0, 10, 0), rowCenterY(0));
    movePointer(dm(1, 15, 0), rowCenterY(0)); // 2 日目のどこでも 1 日分の移動になる（分は無視）
    releasePointer(dm(1, 15, 0), rowCenterY(0));

    const events = sink.current?.api.getEvents() ?? [];
    expect(events[0]).toMatchObject({
      start: at(`${DAY1}T10:00`),
      end: at(`${DAY1}T11:00`),
      resourceId: 'crane-1',
    });
    expect(onEventChange).toHaveBeenCalledWith({
      occurrence: expect.objectContaining({ eventId: 'ev-week-move' }),
      newRange: { start: at(`${DAY1}T10:00`), end: at(`${DAY1}T11:00`) },
      allDay: false,
      scope: null,
      resourceId: 'crane-1',
      changes: [{ before: event, after: events[0], index: 0 }],
    });
  });

  it('新規作成のドラッグは日単位（終日ドラッグ相当の計算）になる（作成イベント自体は allDay: false）', () => {
    const { container, sink } = renderHarness({
      resources: [CRANE_1],
      timelineDays: 3,
      timelineScale: 'week',
    });
    mockAllRowRects(container, 3);
    const rowEl = container.querySelector('[data-koyomi="timeline-row"]');
    if (rowEl === null) {
      throw new Error('行が見つかりません');
    }

    firePointerDown(rowEl, dm(0, 10, 0), rowCenterY(0));
    movePointer(dm(1, 15, 0), rowCenterY(0));
    releasePointer(dm(1, 15, 0), rowCenterY(0));

    const events = sink.current?.api.getEvents() ?? [];
    // allDay: false は既定作成の付与規則により省略される（createDefaultEvent）
    expect(events[0]).not.toHaveProperty('allDay');
    expect(events[0]).toMatchObject({
      start: at(`${DAY0}T00:00`),
      end: at('2026-07-17T00:00'),
    });
  });

  it('onSelectRange 省略時は onEventCreate が作成イベント・changes・selection 付きで呼ばれる', () => {
    const onEventCreate = vi.fn();
    const { container, sink } = renderHarness({
      resources: [CRANE_1],
      timelineDays: 3,
      timelineScale: 'week',
      callbacks: { onEventCreate },
    });
    mockAllRowRects(container, 3);
    const rowEl = container.querySelector('[data-koyomi="timeline-row"]');
    if (rowEl === null) {
      throw new Error('行が見つかりません');
    }

    firePointerDown(rowEl, dm(0, 10, 0), rowCenterY(0));
    movePointer(dm(1, 15, 0), rowCenterY(0));
    releasePointer(dm(1, 15, 0), rowCenterY(0));

    const events = sink.current?.api.getEvents() ?? [];
    expect(events).toHaveLength(1);
    expect(onEventCreate).toHaveBeenCalledWith({
      event: events[0],
      changes: [{ after: events[0], index: 0 }],
      selection: {
        range: { start: at(`${DAY0}T00:00`), end: at('2026-07-17T00:00') },
        allDay: false,
        resourceId: 'crane-1',
      },
    });
  });

  it('onSelectRange 指定時は onEventCreate が呼ばれない（既定即時作成自体が行われないため）', () => {
    const onSelectRange = vi.fn();
    const onEventCreate = vi.fn();
    const { container, sink } = renderHarness({
      resources: [CRANE_1],
      timelineDays: 3,
      timelineScale: 'week',
      callbacks: { onSelectRange, onEventCreate },
    });
    mockAllRowRects(container, 3);
    const rowEl = container.querySelector('[data-koyomi="timeline-row"]');
    if (rowEl === null) {
      throw new Error('行が見つかりません');
    }

    firePointerDown(rowEl, dm(0, 10, 0), rowCenterY(0));
    movePointer(dm(1, 15, 0), rowCenterY(0));
    releasePointer(dm(1, 15, 0), rowCenterY(0));

    expect(onSelectRange).toHaveBeenCalledTimes(1);
    expect(onEventCreate).not.toHaveBeenCalled();
    expect(sink.current?.api.getEvents()).toHaveLength(0);
  });

  it('複数日にまたがる帯の終了ハンドルを掴んでも動かさなければ変更されない（アンカー日は掴んだ位置の日）', () => {
    const onEventChange = vi.fn();
    const event: CalendarEvent = {
      id: 'ev-multiday-resize-nomove',
      title: '長期作業',
      start: `${DAY0}T10:00`,
      end: `${DAY1}T11:00`, // 1 日目 10:00 〜 2 日目 11:00（日をまたぐ）
      resourceId: 'crane-1',
    };
    const { container, sink } = renderHarness({
      resources: [CRANE_1],
      timelineDays: 3,
      timelineScale: 'week',
      events: [event],
      callbacks: { onEventChange },
    });
    mockAllRowRects(container, 3);
    const itemEl = getItemElement(container, 'ev-multiday-resize-nomove', `${DAY0}T10:00`);
    const handle = itemEl.querySelector('[data-koyomi-resize-handle="end"]');
    if (handle === null) {
      throw new Error('リサイズハンドルが見つかりません');
    }

    firePointerDown(handle, dm(1, 11, 0), rowCenterY(0)); // 終了（2 日目 11:00）の位置を掴む
    movePointer(dm(1, 11, 0), rowCenterY(0)); // 動かさない
    releasePointer(dm(1, 11, 0), rowCenterY(0));

    expect(onEventChange).not.toHaveBeenCalled();
    const events = sink.current?.api.getEvents() ?? [];
    expect(events[0]).toMatchObject({ start: `${DAY0}T10:00`, end: `${DAY1}T11:00` });
  });

  it('複数日にまたがる帯の終了ハンドルを 1 日先へドラッグすると終了日が 1 日延長される（時刻は維持）', () => {
    const event: CalendarEvent = {
      id: 'ev-multiday-resize-move',
      title: '長期作業',
      start: `${DAY0}T10:00`,
      end: `${DAY1}T11:00`,
      resourceId: 'crane-1',
    };
    const { container, sink } = renderHarness({
      resources: [CRANE_1],
      timelineDays: 3,
      timelineScale: 'week',
      events: [event],
    });
    mockAllRowRects(container, 3);
    const itemEl = getItemElement(container, 'ev-multiday-resize-move', `${DAY0}T10:00`);
    const handle = itemEl.querySelector('[data-koyomi-resize-handle="end"]');
    if (handle === null) {
      throw new Error('リサイズハンドルが見つかりません');
    }

    firePointerDown(handle, dm(1, 11, 0), rowCenterY(0));
    movePointer(dm(2, 11, 0), rowCenterY(0)); // 3 日目へ（+1 日）
    releasePointer(dm(2, 11, 0), rowCenterY(0));

    const events = sink.current?.api.getEvents() ?? [];
    expect(events[0]).toMatchObject({
      start: at(`${DAY0}T10:00`),
      end: at('2026-07-17T11:00'),
    });
  });

  it('非終日アイテムも ArrowRight で 1 日先へ移動する（hour スケールの ±snapMinutes 分から変わる）', async () => {
    const event: CalendarEvent = {
      id: 'ev-week-arrow',
      title: '荷揚げ',
      start: `${DAY0}T10:00`,
      end: `${DAY0}T11:00`,
      resourceId: 'crane-1',
    };
    const { container, sink } = renderHarness({
      resources: [CRANE_1],
      timelineDays: 3,
      timelineScale: 'week',
      events: [event],
    });
    const itemEl = getItemElement(container, 'ev-week-arrow', `${DAY0}T10:00`);

    await act(async () => {
      fireEvent.keyDown(itemEl, { key: 'ArrowRight' });
    });

    const events = sink.current?.api.getEvents() ?? [];
    expect(events[0]).toMatchObject({ start: at(`${DAY1}T10:00`), end: at(`${DAY1}T11:00`) });
  });

  it('非終日アイテムの Shift+ArrowRight は終了日を 1 日延長する（新規: hour スケールでは分単位）', async () => {
    const event: CalendarEvent = {
      id: 'ev-week-shift-arrow',
      title: '荷揚げ',
      start: `${DAY0}T10:00`,
      end: `${DAY0}T11:00`,
      resourceId: 'crane-1',
    };
    const { container, sink } = renderHarness({
      resources: [CRANE_1],
      timelineDays: 3,
      timelineScale: 'week',
      events: [event],
    });
    const itemEl = getItemElement(container, 'ev-week-shift-arrow', `${DAY0}T10:00`);

    await act(async () => {
      fireEvent.keyDown(itemEl, { key: 'ArrowRight', shiftKey: true });
    });

    const events = sink.current?.api.getEvents() ?? [];
    expect(events[0]).toMatchObject({ start: at(`${DAY0}T10:00`), end: at(`${DAY1}T11:00`) });
  });

  it('終日アイテムは timelineScale に関わらず Shift+矢印キーのリサイズを提供しない（既存の制限を維持）', async () => {
    const event: CalendarEvent = {
      id: 'ev-week-allday-shift',
      title: '定期点検',
      start: DAY0,
      end: DAY1,
      allDay: true,
      resourceId: 'crane-1',
    };
    const { container, sink } = renderHarness({
      resources: [CRANE_1],
      timelineDays: 3,
      timelineScale: 'week',
      events: [event],
    });
    const itemEl = container.querySelector('[data-koyomi="timeline-item"][data-all-day="true"]');
    if (itemEl === null) {
      throw new Error('終日の帯が見つかりません');
    }

    await act(async () => {
      fireEvent.keyDown(itemEl, { key: 'ArrowRight', shiftKey: true });
    });

    const events = sink.current?.api.getEvents() ?? [];
    expect(events[0]).toMatchObject({ start: DAY0, end: DAY1 });
  });
});

describe('useTimelineDrag - キーボード操作', () => {
  it('ArrowRight で snapMinutes 分だけ未来方向に移動する', async () => {
    const onEventChange = vi.fn();
    const event: CalendarEvent = {
      id: 'ev-arrow-right',
      title: '荷揚げ',
      start: `${DAY0}T10:00`,
      end: `${DAY0}T11:00`,
      resourceId: 'crane-1',
    };
    const { container, sink } = renderHarness({
      resources: [CRANE_1],
      timelineDays: 1,
      events: [event],
      callbacks: { onEventChange },
    });
    const itemEl = getItemElement(container, 'ev-arrow-right', `${DAY0}T10:00`);

    await act(async () => {
      fireEvent.keyDown(itemEl, { key: 'ArrowRight' });
    });

    const events = sink.current?.api.getEvents() ?? [];
    expect(events[0]).toMatchObject({
      start: at(`${DAY0}T10:15`),
      end: at(`${DAY0}T11:15`),
      resourceId: 'crane-1',
    });
    expect(onEventChange).toHaveBeenCalledWith({
      occurrence: expect.objectContaining({ eventId: 'ev-arrow-right' }),
      newRange: { start: at(`${DAY0}T10:15`), end: at(`${DAY0}T11:15`) },
      allDay: false,
      scope: null,
      resourceId: 'crane-1',
      changes: [{ before: event, after: events[0], index: 0 }],
    });
  });

  it('Shift+ArrowRight で終了時刻だけが snapMinutes 分延長される', async () => {
    const event: CalendarEvent = {
      id: 'ev-shift-arrow',
      title: '荷揚げ',
      start: `${DAY0}T10:00`,
      end: `${DAY0}T11:00`,
      resourceId: 'crane-1',
    };
    const { container, sink } = renderHarness({
      resources: [CRANE_1],
      timelineDays: 1,
      events: [event],
    });
    const itemEl = getItemElement(container, 'ev-shift-arrow', `${DAY0}T10:00`);

    await act(async () => {
      fireEvent.keyDown(itemEl, { key: 'ArrowRight', shiftKey: true });
    });

    const events = sink.current?.api.getEvents() ?? [];
    expect(events[0]).toMatchObject({
      start: at(`${DAY0}T10:00`),
      end: at(`${DAY0}T11:15`),
    });
  });

  it('ArrowDown で隣の行（リソース）へ移動する（時間は不変）', async () => {
    const onEventChange = vi.fn();
    const event: CalendarEvent = {
      id: 'ev-row',
      title: '荷揚げ',
      start: `${DAY0}T10:00`,
      end: `${DAY0}T11:00`,
      resourceId: 'crane-1',
    };
    const { container, sink } = renderHarness({
      resources: [CRANE_1, CRANE_2],
      timelineDays: 1,
      events: [event],
      callbacks: { onEventChange },
    });
    const itemEl = getItemElement(container, 'ev-row', `${DAY0}T10:00`);

    await act(async () => {
      fireEvent.keyDown(itemEl, { key: 'ArrowDown' });
    });

    const events = sink.current?.api.getEvents() ?? [];
    // 時間は変更されていないため、ソースイベントの start/end は元の文字列のまま
    expect(events[0]).toMatchObject({
      resourceId: 'crane-2',
      start: `${DAY0}T10:00`,
      end: `${DAY0}T11:00`,
    });
    expect(onEventChange).toHaveBeenCalledWith({
      occurrence: expect.objectContaining({ eventId: 'ev-row' }),
      newRange: { start: at(`${DAY0}T10:00`), end: at(`${DAY0}T11:00`) },
      allDay: false,
      scope: null,
      resourceId: 'crane-2',
      changes: [{ before: event, after: events[0], index: 0 }],
    });
  });

  it('終日の帯は矢印キーで 1 日単位に移動する', async () => {
    const event: CalendarEvent = {
      id: 'ev-allday-arrow',
      title: '定期点検',
      start: DAY0,
      end: DAY1,
      allDay: true,
      resourceId: 'crane-1',
    };
    const { container, sink } = renderHarness({
      resources: [CRANE_1],
      timelineDays: 2,
      events: [event],
    });
    const itemEl = container.querySelector('[data-koyomi="timeline-item"][data-all-day="true"]');
    if (itemEl === null) {
      throw new Error('終日の帯が見つかりません');
    }

    await act(async () => {
      fireEvent.keyDown(itemEl, { key: 'ArrowRight' });
    });

    // 終日帯の移動はタイムゾーンに依存しない日付キー文字列で書き込まれる
    const events = sink.current?.api.getEvents() ?? [];
    expect(events[0]).toMatchObject({
      allDay: true,
      start: DAY1,
      end: '2026-07-17',
    });
  });

  it('矢印キー: editable: false の帯は無視される', async () => {
    const event: CalendarEvent = {
      id: 'ev-arrow-locked',
      title: '固定',
      start: `${DAY0}T10:00`,
      end: `${DAY0}T11:00`,
      resourceId: 'crane-1',
      editable: false,
    };
    const { container, sink } = renderHarness({
      resources: [CRANE_1, CRANE_2],
      timelineDays: 1,
      events: [event],
    });
    const itemEl = getItemElement(container, 'ev-arrow-locked', `${DAY0}T10:00`);

    await act(async () => {
      fireEvent.keyDown(itemEl, { key: 'ArrowRight' });
    });
    await act(async () => {
      fireEvent.keyDown(itemEl, { key: 'ArrowDown' });
    });

    const events = sink.current?.api.getEvents() ?? [];
    expect(events[0]).toMatchObject({
      start: `${DAY0}T10:00`,
      end: `${DAY0}T11:00`,
      resourceId: 'crane-1',
    });
  });

  it('Enter キーで onEventClick 相当のクリックが発火する', () => {
    const onEventClick = vi.fn();
    const event: CalendarEvent = {
      id: 'tl-enter',
      title: '作業',
      start: `${DAY0}T09:00`,
      end: `${DAY0}T09:30`,
      resourceId: 'crane-1',
    };
    const { container } = renderHarness({
      resources: [CRANE_1],
      timelineDays: 1,
      events: [event],
      callbacks: { onEventClick },
    });
    const itemEl = getItemElement(container, 'tl-enter', `${DAY0}T09:00`);

    fireEvent.keyDown(itemEl, { key: 'Enter' });

    expect(onEventClick).toHaveBeenCalledTimes(1);
    expect(onEventClick.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({ eventId: 'tl-enter' }),
    );
  });

  it('Delete キーで単発の予定が削除される', () => {
    const onEventDelete = vi.fn();
    const event: CalendarEvent = {
      id: 'tl-delete',
      title: '作業',
      start: `${DAY0}T09:00`,
      end: `${DAY0}T09:30`,
      resourceId: 'crane-1',
    };
    const { container, sink } = renderHarness({
      resources: [CRANE_1],
      timelineDays: 1,
      events: [event],
      callbacks: { onEventDelete },
    });
    const itemEl = getItemElement(container, 'tl-delete', `${DAY0}T09:00`);

    fireEvent.keyDown(itemEl, { key: 'Delete' });

    expect(sink.current?.api.getEvents()).toHaveLength(0);
    expect(onEventDelete).toHaveBeenCalledWith(
      expect.objectContaining({
        occurrence: expect.objectContaining({ eventId: 'tl-delete' }),
        scope: null,
      }),
    );
  });

  it('ArrowLeft で snapMinutes 分だけ過去方向に移動する', async () => {
    const event: CalendarEvent = {
      id: 'tl-left',
      title: '作業',
      start: `${DAY0}T10:00`,
      end: `${DAY0}T11:00`,
      resourceId: 'crane-1',
    };
    const { container, sink } = renderHarness({
      resources: [CRANE_1],
      timelineDays: 1,
      events: [event],
    });
    const itemEl = getItemElement(container, 'tl-left', `${DAY0}T10:00`);

    await act(async () => {
      fireEvent.keyDown(itemEl, { key: 'ArrowLeft' });
    });

    const events = sink.current?.api.getEvents() ?? [];
    expect(events[0]).toMatchObject({ start: at(`${DAY0}T09:45`), end: at(`${DAY0}T10:45`) });
  });

  it('Shift+ArrowLeft で終了時刻が snapMinutes 分だけ短縮される', async () => {
    const event: CalendarEvent = {
      id: 'tl-shift-left',
      title: '作業',
      start: `${DAY0}T10:00`,
      end: `${DAY0}T11:00`,
      resourceId: 'crane-1',
    };
    const { container, sink } = renderHarness({
      resources: [CRANE_1],
      timelineDays: 1,
      events: [event],
    });
    const itemEl = getItemElement(container, 'tl-shift-left', `${DAY0}T10:00`);

    await act(async () => {
      fireEvent.keyDown(itemEl, { key: 'ArrowLeft', shiftKey: true });
    });

    const events = sink.current?.api.getEvents() ?? [];
    expect(events[0]).toMatchObject({ start: at(`${DAY0}T10:00`), end: at(`${DAY0}T10:45`) });
  });

  it('2 行目の帯で ArrowUp を押すと隣（前）の行（リソース）へ移動する', async () => {
    const event: CalendarEvent = {
      id: 'tl-up',
      title: '作業',
      start: `${DAY0}T10:00`,
      end: `${DAY0}T11:00`,
      resourceId: 'crane-2',
    };
    const { container, sink } = renderHarness({
      resources: [CRANE_1, CRANE_2],
      timelineDays: 1,
      events: [event],
    });
    const itemEl = getItemElement(container, 'tl-up', `${DAY0}T10:00`);

    await act(async () => {
      fireEvent.keyDown(itemEl, { key: 'ArrowUp' });
    });

    const events = sink.current?.api.getEvents() ?? [];
    expect(events[0]).toMatchObject({
      resourceId: 'crane-1',
      start: `${DAY0}T10:00`,
      end: `${DAY0}T11:00`,
    });
  });

  it('繰り返し予定を矢印キーで移動しようとすると resolveRecurringScope が action: "move" で呼ばれる', async () => {
    const resolveRecurringScope = vi.fn().mockResolvedValue('this' as RecurringEditScope);
    const event: CalendarEvent = {
      id: 'recurring-timeline-move',
      title: '定例作業',
      start: '2026-07-01T10:00',
      end: '2026-07-01T11:00',
      resourceId: 'crane-1',
      rrule: 'FREQ=WEEKLY;BYDAY=WE',
    };
    const { container, sink } = renderHarness({
      resources: [CRANE_1, CRANE_2],
      timelineDays: 1,
      events: [event],
      callbacks: { resolveRecurringScope },
    });
    const itemEl = getItemElement(container, 'recurring-timeline-move', `${DAY0}T10:00`);

    await act(async () => {
      fireEvent.keyDown(itemEl, { key: 'ArrowRight' });
    });

    expect(resolveRecurringScope).toHaveBeenCalledWith(
      expect.objectContaining({ eventId: 'recurring-timeline-move' }),
      'move',
    );
    const override = (sink.current?.api.getEvents() ?? []).find(
      (candidate) => candidate.recurringEventId === 'recurring-timeline-move',
    );
    expect(override).toMatchObject({ start: at(`${DAY0}T10:15`), end: at(`${DAY0}T11:15`) });
  });

  it('繰り返し予定を Delete キーで削除しようとすると resolveRecurringScope が action: "delete" で呼ばれる', async () => {
    const resolveRecurringScope = vi.fn().mockResolvedValue('this' as RecurringEditScope);
    const onEventDelete = vi.fn();
    const event: CalendarEvent = {
      id: 'recurring-timeline-delete',
      title: '定例作業',
      start: '2026-07-01T10:00',
      end: '2026-07-01T11:00',
      resourceId: 'crane-1',
      rrule: 'FREQ=WEEKLY;BYDAY=WE',
    };
    const { container } = renderHarness({
      resources: [CRANE_1],
      timelineDays: 1,
      events: [event],
      callbacks: { resolveRecurringScope, onEventDelete },
    });
    const itemEl = getItemElement(container, 'recurring-timeline-delete', `${DAY0}T10:00`);

    await act(async () => {
      fireEvent.keyDown(itemEl, { key: 'Delete' });
    });

    expect(resolveRecurringScope).toHaveBeenCalledWith(
      expect.objectContaining({ eventId: 'recurring-timeline-delete' }),
      'delete',
    );
    expect(onEventDelete).toHaveBeenCalledWith(expect.objectContaining({ scope: 'this' }));
  });
});

describe('useTimelineDrag - キーボード削除後のフォーカス管理', () => {
  const CRANE_3: CalendarResource = { id: 'crane-3', title: 'クレーン3号機' };

  it('削除後、DOM 順（行順）で次の予定にフォーカスが移る', () => {
    const eventA: CalendarEvent = {
      id: 'tl-a',
      title: 'A',
      start: `${DAY0}T09:00`,
      end: `${DAY0}T09:30`,
      resourceId: 'crane-1',
    };
    const eventB: CalendarEvent = {
      id: 'tl-b',
      title: 'B',
      start: `${DAY0}T09:00`,
      end: `${DAY0}T09:30`,
      resourceId: 'crane-2',
    };
    const eventC: CalendarEvent = {
      id: 'tl-c',
      title: 'C',
      start: `${DAY0}T09:00`,
      end: `${DAY0}T09:30`,
      resourceId: 'crane-3',
    };
    const { container, sink } = renderHarness({
      resources: [CRANE_1, CRANE_2, CRANE_3],
      timelineDays: 1,
      events: [eventA, eventB, eventC],
    });
    const aEl = getItemElement(container, 'tl-a', `${DAY0}T09:00`);
    const bKey = `tl-b@${at(`${DAY0}T09:00`).toISOString()}`;

    fireEvent.keyDown(aEl, { key: 'Delete' });

    expect(sink.current?.api.getEvents()).toHaveLength(2);
    expect(document.activeElement?.getAttribute('data-koyomi-occurrence')).toBe(bKey);
  });

  it('削除対象が DOM 順で最後の予定の場合、前の予定にフォーカスが移る', () => {
    const eventB: CalendarEvent = {
      id: 'tl-b',
      title: 'B',
      start: `${DAY0}T09:00`,
      end: `${DAY0}T09:30`,
      resourceId: 'crane-2',
    };
    const eventC: CalendarEvent = {
      id: 'tl-c',
      title: 'C',
      start: `${DAY0}T09:00`,
      end: `${DAY0}T09:30`,
      resourceId: 'crane-3',
    };
    const { container, sink } = renderHarness({
      resources: [CRANE_1, CRANE_2, CRANE_3],
      timelineDays: 1,
      events: [eventB, eventC],
    });
    const cEl = getItemElement(container, 'tl-c', `${DAY0}T09:00`);
    const bKey = `tl-b@${at(`${DAY0}T09:00`).toISOString()}`;

    fireEvent.keyDown(cEl, { key: 'Delete' });

    expect(sink.current?.api.getEvents()).toHaveLength(1);
    expect(document.activeElement?.getAttribute('data-koyomi-occurrence')).toBe(bKey);
  });

  it('削除後に予定が 1 件も残らない場合、フォーカス移動先の候補がなく何もしない（例外も発生しない）', () => {
    // タイムラインの行本体には use-grid-navigation.ts の FOCUSABLE セル相当の要素が
    // 存在しないため、次・前の予定がなければフォールバック先もなく「何もしない」。
    const event: CalendarEvent = {
      id: 'tl-only',
      title: 'A',
      start: `${DAY0}T09:00`,
      end: `${DAY0}T09:30`,
      resourceId: 'crane-1',
    };
    const { container, sink } = renderHarness({
      resources: [CRANE_1],
      timelineDays: 1,
      events: [event],
    });
    const itemEl = getItemElement(container, 'tl-only', `${DAY0}T09:00`);
    itemEl.focus();
    expect(document.activeElement).toBe(itemEl);

    expect(() => {
      fireEvent.keyDown(itemEl, { key: 'Delete' });
    }).not.toThrow();

    expect(sink.current?.api.getEvents()).toHaveLength(0);
    expect(document.activeElement).toBe(document.body);
  });
});

describe('useTimelineDrag - 予定を動かした後のフォーカス', () => {
  const event: CalendarEvent = {
    id: 'ev-move',
    title: '荷揚げ',
    start: `${DAY0}T09:00`,
    end: `${DAY0}T10:00`,
    resourceId: 'crane-1',
  };

  /** 東京の現地時刻に始まる `ev-move` のオカレンスのキー。 */
  function keyAt(isoLocal: string): string {
    return `ev-move@${at(isoLocal).toISOString()}`;
  }

  /** フォーカス中の要素が持つオカレンスキー（帯でなければ `null`）。 */
  function focusedOccurrenceKey(): string | null {
    return document.activeElement?.getAttribute('data-koyomi-occurrence') ?? null;
  }

  it('左右の矢印キーで時刻を動かした後も、動かした帯にフォーカスが残り、続けてキーで操作できる', async () => {
    const { container, sink } = renderHarness({
      resources: [CRANE_1, CRANE_2],
      timelineDays: 1,
      events: [event],
    });
    const itemEl = getItemElement(container, 'ev-move', `${DAY0}T09:00`);
    itemEl.focus();

    await act(async () => {
      fireEvent.keyDown(itemEl, { key: 'ArrowRight' });
    });
    expect(focusedOccurrenceKey()).toBe(keyAt(`${DAY0}T09:15`));

    await act(async () => {
      fireEvent.keyDown(document.activeElement ?? document.body, { key: 'ArrowRight' });
    });
    expect(focusedOccurrenceKey()).toBe(keyAt(`${DAY0}T09:30`));
    expect(sink.current?.api.getEvents()[0]).toMatchObject({ start: at(`${DAY0}T09:30`) });
  });

  it('上下の矢印キーで隣の行（リソース）へ動かした後も、動かした帯にフォーカスが残る', async () => {
    const { container, sink } = renderHarness({
      resources: [CRANE_1, CRANE_2],
      timelineDays: 1,
      events: [event],
    });
    const itemEl = getItemElement(container, 'ev-move', `${DAY0}T09:00`);
    itemEl.focus();

    await act(async () => {
      fireEvent.keyDown(itemEl, { key: 'ArrowDown' });
    });

    expect(sink.current?.api.getEvents()[0]).toMatchObject({ resourceId: 'crane-2' });
    // 開始は変わらないためキーは同じだが、帯は隣の行に作り直される
    expect(document.activeElement).toBe(getItemElement(container, 'ev-move', `${DAY0}T09:00`));
  });

  it('フォーカスを持つ帯をポインタで別の行・時刻へ動かした後も、動かした帯にフォーカスが残る', () => {
    const { container } = renderHarness({
      resources: [CRANE_1, CRANE_2],
      timelineDays: 1,
      events: [event],
    });
    mockAllRowRects(container, 1);
    const itemEl = getItemElement(container, 'ev-move', `${DAY0}T09:00`);
    itemEl.focus();

    firePointerDown(itemEl, dm(0, 9, 0), rowCenterY(0));
    movePointer(dm(0, 10, 0), rowCenterY(1));
    releasePointer(dm(0, 10, 0), rowCenterY(1));

    expect(focusedOccurrenceKey()).toBe(keyAt(`${DAY0}T10:00`));
  });

  it('フォーカスが帯の外にあるときにポインタで動かしても、フォーカスは動かない', () => {
    const { container } = renderHarness({
      resources: [CRANE_1, CRANE_2],
      timelineDays: 1,
      events: [event],
    });
    mockAllRowRects(container, 1);
    const outside = document.createElement('button');
    document.body.appendChild(outside);
    outside.focus();
    const itemEl = getItemElement(container, 'ev-move', `${DAY0}T09:00`);

    firePointerDown(itemEl, dm(0, 9, 0), rowCenterY(0));
    movePointer(dm(0, 10, 0), rowCenterY(1));
    releasePointer(dm(0, 10, 0), rowCenterY(1));

    expect(getItemElement(container, 'ev-move', `${DAY0}T10:00`)).toBeInTheDocument();
    expect(document.activeElement).toBe(outside);
    outside.remove();
  });
});

describe('useTimelineDrag - Escape キャンセル', () => {
  it('Escape でドラッグをキャンセルする（イベントは変更されない）', () => {
    const event: CalendarEvent = {
      id: 'ev-escape',
      title: '荷揚げ',
      start: `${DAY0}T10:00`,
      end: `${DAY0}T11:00`,
      resourceId: 'crane-1',
    };
    const { container, sink } = renderHarness({
      resources: [CRANE_1, CRANE_2],
      timelineDays: 1,
      events: [event],
    });
    mockAllRowRects(container, 1);
    const itemEl = getItemElement(container, 'ev-escape', `${DAY0}T10:00`);

    firePointerDown(itemEl, dm(0, 10, 0), rowCenterY(0));
    movePointer(dm(0, 12, 0), rowCenterY(1));
    expect(sink.current?.state.dragPreview).not.toBeNull();

    pressEscape();
    expect(sink.current?.state.dragPreview).toBeNull();

    // Escape 後は document のリスナーが外れているため、以降の pointerup は無視される
    releasePointer(dm(0, 12, 0), rowCenterY(1));

    const events = sink.current?.api.getEvents() ?? [];
    expect(events[0]).toMatchObject({
      start: `${DAY0}T10:00`,
      end: `${DAY0}T11:00`,
      resourceId: 'crane-1',
    });
  });
});

describe('useTimelineDrag - previewFor（ドラッグプレビューの行別表示）', () => {
  it('作成ドラッグ中、対象行にのみ timeline-preview が出現し、対象外の行には出ない', () => {
    const { container } = renderHarness({ resources: [CRANE_1, CRANE_2], timelineDays: 1 });
    mockAllRowRects(container, 1);
    const rows = container.querySelectorAll('[data-koyomi="timeline-row"]');
    const craneTwoRow = rows[1];
    if (craneTwoRow === undefined) {
      throw new Error('crane-2 行が見つかりません');
    }
    const y = rowCenterY(1);

    firePointerDown(craneTwoRow, dm(0, 10, 0), y); // 10:00
    movePointer(dm(0, 11, 30), y); // 11:30

    const preview = craneTwoRow.querySelector('[data-koyomi="timeline-preview"]');
    expect(preview).not.toBeNull();
    expect(preview).toHaveAttribute('data-kind', 'create');
    const style = (preview as HTMLElement).style;
    expect(style.insetInlineStart).toContain('41.66');
    expect(style.width).toBe('6.25%'); // (690-600)/1440*100

    // 対象外の行（crane-1）にはプレビューが出ない
    expect(rows[0]?.querySelector('[data-koyomi="timeline-preview"]')).toBeNull();

    releasePointer(dm(0, 11, 30), y);
  });

  it('移動ドラッグで行をまたぐと、元の行のプレビューは消え、移動先の行にのみ出現する', () => {
    const event: CalendarEvent = {
      id: 'ev-move-preview',
      title: '荷揚げ',
      start: `${DAY0}T09:00`,
      end: `${DAY0}T10:00`,
      resourceId: 'crane-1',
    };
    const { container } = renderHarness({
      resources: [CRANE_1, CRANE_2],
      timelineDays: 1,
      events: [event],
    });
    mockAllRowRects(container, 1);
    const itemEl = getItemElement(container, 'ev-move-preview', `${DAY0}T09:00`);
    const rows = container.querySelectorAll('[data-koyomi="timeline-row"]');

    firePointerDown(itemEl, dm(0, 9, 0), rowCenterY(0)); // crane-1 行 9:00 を掴む
    movePointer(dm(0, 10, 0), rowCenterY(1)); // crane-2 行 10:00 へ（+1h）

    // 元の行（crane-1）にはプレビューが残らない
    expect(rows[0]?.querySelector('[data-koyomi="timeline-preview"]')).toBeNull();
    const preview = rows[1]?.querySelector('[data-koyomi="timeline-preview"]');
    expect(preview).not.toBeNull();
    expect(preview).toHaveAttribute('data-kind', 'move');
    const style = (preview as HTMLElement).style;
    expect(style.insetInlineStart).toContain('41.66');
    expect(style.width).toContain('4.16');

    releasePointer(dm(0, 10, 0), rowCenterY(1));
  });

  it('前日から続く帯をリサイズすると、プレビュー開始が範囲先頭（insetInlineStart 0%）にクランプされる', () => {
    const event: CalendarEvent = {
      id: 'ev-continues-before',
      title: '夜間作業',
      start: `${PREV_DAY}T22:00`,
      end: `${DAY0}T02:00`,
      resourceId: 'crane-1',
    };
    const { container } = renderHarness({ resources: [CRANE_1], timelineDays: 1, events: [event] });
    mockAllRowRects(container, 1);
    const itemEl = getItemElement(container, 'ev-continues-before', `${PREV_DAY}T22:00`);
    const handleEl = itemEl.querySelector('[data-koyomi-resize-handle="end"]');
    if (handleEl === null) {
      throw new Error('終了端のリサイズハンドルが見つかりません');
    }
    const row = container.querySelector('[data-koyomi="timeline-row"]');
    if (row === null) {
      throw new Error('行が見つかりません');
    }

    firePointerDown(handleEl, dm(0, 10, 0), rowCenterY(0));
    movePointer(dm(0, 12, 0), rowCenterY(0)); // 12:00

    const preview = row.querySelector('[data-koyomi="timeline-preview"]');
    expect(preview).not.toBeNull();
    expect(preview).toHaveAttribute('data-kind', 'resize');
    const style = (preview as HTMLElement).style;
    // 実際の開始（前日22:00）は表示範囲より前のため 0% にクランプされる
    expect(style.insetInlineStart).toBe('0%');
    expect(style.width).toBe('50%'); // (720-0)/1440*100

    releasePointer(dm(0, 12, 0), rowCenterY(0));
  });

  it('翌日へ続く帯をリサイズすると、プレビュー終了が範囲終端（width 込みで 100%）にクランプされる', () => {
    const event: CalendarEvent = {
      id: 'ev-continues-after',
      title: '夜間作業',
      start: `${DAY0}T22:00`,
      end: `${DAY1}T02:00`,
      resourceId: 'crane-1',
    };
    const { container } = renderHarness({ resources: [CRANE_1], timelineDays: 1, events: [event] });
    mockAllRowRects(container, 1);
    const itemEl = getItemElement(container, 'ev-continues-after', `${DAY0}T22:00`);
    const handleEl = itemEl.querySelector('[data-koyomi-resize-handle="start"]');
    if (handleEl === null) {
      throw new Error('開始端のリサイズハンドルが見つかりません');
    }
    const row = container.querySelector('[data-koyomi="timeline-row"]');
    if (row === null) {
      throw new Error('行が見つかりません');
    }

    firePointerDown(handleEl, dm(0, 22, 0), rowCenterY(0));
    movePointer(dm(0, 18, 0), rowCenterY(0)); // 18:00

    const preview = row.querySelector('[data-koyomi="timeline-preview"]');
    expect(preview).not.toBeNull();
    expect(preview).toHaveAttribute('data-kind', 'resize');
    const style = (preview as HTMLElement).style;
    expect(style.insetInlineStart).toBe('75%'); // 1080/1440*100
    // 実際の終了（翌日02:00）は表示範囲より後のため終端（width 込みで 100%）にクランプされる
    expect(style.width).toBe('25%'); // (1440-1080)/1440*100

    releasePointer(dm(0, 18, 0), rowCenterY(0));
  });

  it('終日帯の日単位移動中、移動先行にのみプレビューが出る', () => {
    const event: CalendarEvent = {
      id: 'ev-allday-preview',
      title: '定期点検',
      start: DAY0,
      end: DAY1,
      allDay: true,
      resourceId: 'crane-1',
    };
    const { container } = renderHarness({
      resources: [CRANE_1, CRANE_2],
      timelineDays: 2,
      events: [event],
    });
    mockAllRowRects(container, 2);
    const itemEl = container.querySelector('[data-koyomi="timeline-item"][data-all-day="true"]');
    if (itemEl === null) {
      throw new Error('終日の帯が見つかりません');
    }
    const rows = container.querySelectorAll('[data-koyomi="timeline-row"]');

    firePointerDown(itemEl, dm(0, 10, 0), rowCenterY(0)); // 1 日目 10:00 を掴む
    movePointer(dm(1, 10, 0), rowCenterY(1)); // 2 日目 10:00・crane-2 行へ

    expect(rows[0]?.querySelector('[data-koyomi="timeline-preview"]')).toBeNull();
    const preview = rows[1]?.querySelector('[data-koyomi="timeline-preview"]');
    expect(preview).not.toBeNull();
    expect(preview).toHaveAttribute('data-kind', 'move');
    const style = (preview as HTMLElement).style;
    expect(style.insetInlineStart).toBe('50%'); // 1440/2880*100
    expect(style.width).toBe('50%'); // (2880-1440)/2880*100

    releasePointer(dm(1, 10, 0), rowCenterY(1));
  });
});

describe('useTimelineDrag - pointercancel によるキャンセル', () => {
  it('ドラッグ中に pointercancel が発生するとキャンセルされ、イベントは変更されない（コミットもされない）', () => {
    const event: CalendarEvent = {
      id: 'ev-pointercancel',
      title: '荷揚げ',
      start: `${DAY0}T10:00`,
      end: `${DAY0}T11:00`,
      resourceId: 'crane-1',
    };
    const { container, sink } = renderHarness({
      resources: [CRANE_1, CRANE_2],
      timelineDays: 1,
      events: [event],
    });
    mockAllRowRects(container, 1);
    const itemEl = getItemElement(container, 'ev-pointercancel', `${DAY0}T10:00`);

    firePointerDown(itemEl, dm(0, 10, 0), rowCenterY(0));
    movePointer(dm(0, 12, 0), rowCenterY(1));
    expect(sink.current?.state.dragPreview).not.toBeNull();

    firePointerCancel();

    expect(sink.current?.state.dragPreview).toBeNull();

    // pointercancel 後は document のリスナーが外れているため、以降の pointerup は無視される
    releasePointer(dm(0, 12, 0), rowCenterY(1));

    const events = sink.current?.api.getEvents() ?? [];
    expect(events[0]).toMatchObject({
      start: `${DAY0}T10:00`,
      end: `${DAY0}T11:00`,
      resourceId: 'crane-1',
    });
  });
});

describe('useTimelineDrag - 適用前フック（onBeforeSelectRange / onBeforeEventChange / onBeforeEventDelete）', () => {
  it('onBeforeSelectRange が false を返すと、行の横ドラッグによる作成は行われず onSelectRange も呼ばれない', () => {
    const onBeforeSelectRange = vi.fn().mockReturnValue(false);
    const onSelectRange = vi.fn();
    const { container, sink } = renderHarness({
      resources: [CRANE_1, CRANE_2],
      timelineDays: 1,
      callbacks: { onBeforeSelectRange, onSelectRange },
    });
    mockAllRowRects(container, 1);
    const rows = container.querySelectorAll('[data-koyomi="timeline-row"]');
    const craneTwoRow = rows[1];
    if (craneTwoRow === undefined) {
      throw new Error('crane-2 行が見つかりません');
    }
    const y = rowCenterY(1);

    firePointerDown(craneTwoRow, dm(0, 10, 0), y); // 10:00
    movePointer(dm(0, 11, 30), y); // 11:30
    releasePointer(dm(0, 11, 30), y);

    expect(onBeforeSelectRange).toHaveBeenCalledWith({
      range: { start: at(`${DAY0}T10:00`), end: at(`${DAY0}T11:30`) },
      allDay: false,
      resourceId: 'crane-2',
    });
    expect(onSelectRange).not.toHaveBeenCalled();
    expect(sink.current?.api.getEvents()).toHaveLength(0);
  });

  it('onBeforeSelectRange が Promise<false> を返す場合も、既定の即時作成が拒否される', async () => {
    const onBeforeSelectRange = vi.fn().mockResolvedValue(false);
    const { container, sink } = renderHarness({
      resources: [CRANE_1, CRANE_2],
      timelineDays: 1,
      callbacks: { onBeforeSelectRange },
    });
    mockAllRowRects(container, 1);
    const rows = container.querySelectorAll('[data-koyomi="timeline-row"]');
    const craneOneRow = rows[0];
    if (craneOneRow === undefined) {
      throw new Error('crane-1 行が見つかりません');
    }
    const y = rowCenterY(0);

    firePointerDown(craneOneRow, dm(0, 9, 0), y); // 9:00
    movePointer(dm(0, 10, 0), y); // 10:00
    await act(async () => {
      releasePointer(dm(0, 10, 0), y);
    });

    expect(sink.current?.api.getEvents()).toHaveLength(0);
  });

  it('onBeforeSelectRange が true を返す（または省略する）と従来どおり作成される', () => {
    const onBeforeSelectRange = vi.fn().mockReturnValue(true);
    const { container, sink } = renderHarness({
      resources: [CRANE_1, CRANE_2],
      timelineDays: 1,
      callbacks: { onBeforeSelectRange },
    });
    mockAllRowRects(container, 1);
    const rows = container.querySelectorAll('[data-koyomi="timeline-row"]');
    const craneOneRow = rows[0];
    if (craneOneRow === undefined) {
      throw new Error('crane-1 行が見つかりません');
    }
    const y = rowCenterY(0);

    firePointerDown(craneOneRow, dm(0, 9, 0), y);
    movePointer(dm(0, 10, 0), y);
    releasePointer(dm(0, 10, 0), y);

    expect(sink.current?.api.getEvents()).toHaveLength(1);
  });

  it('onBeforeEventChange が false を返すと、行をまたぐ移動は適用されず onEventChange も呼ばれない', () => {
    const onBeforeEventChange = vi.fn().mockReturnValue(false);
    const onEventChange = vi.fn();
    const event: CalendarEvent = {
      id: 'ev-before-change-move',
      title: '荷揚げ',
      start: `${DAY0}T09:00`,
      end: `${DAY0}T10:00`,
      resourceId: 'crane-1',
    };
    const { container, sink } = renderHarness({
      resources: [CRANE_1, CRANE_2],
      timelineDays: 1,
      events: [event],
      callbacks: { onBeforeEventChange, onEventChange },
    });
    mockAllRowRects(container, 1);
    const itemEl = getItemElement(container, 'ev-before-change-move', `${DAY0}T09:00`);

    firePointerDown(itemEl, dm(0, 9, 0), rowCenterY(0)); // crane-1 9:00
    movePointer(dm(0, 10, 0), rowCenterY(1)); // crane-2 10:00
    releasePointer(dm(0, 10, 0), rowCenterY(1));

    expect(onBeforeEventChange).toHaveBeenCalledWith({
      occurrence: expect.objectContaining({ eventId: 'ev-before-change-move' }),
      range: { start: at(`${DAY0}T10:00`), end: at(`${DAY0}T11:00`) },
      allDay: false,
      resourceId: 'crane-2',
      action: 'move',
    });
    expect(onEventChange).not.toHaveBeenCalled();
    expect(sink.current?.api.getEvents()).toEqual([event]);
  });

  it('帯のリサイズで onBeforeEventChange が Promise<false> を返すと適用されない（action: "resize"）', async () => {
    const onBeforeEventChange = vi.fn().mockResolvedValue(false);
    const event: CalendarEvent = {
      id: 'ev-before-change-resize',
      title: '荷揚げ',
      start: `${DAY0}T09:00`,
      end: `${DAY0}T10:00`,
      resourceId: 'crane-1',
    };
    const { container, sink } = renderHarness({
      resources: [CRANE_1],
      timelineDays: 1,
      events: [event],
      callbacks: { onBeforeEventChange },
    });
    mockAllRowRects(container, 1);
    const itemEl = getItemElement(container, 'ev-before-change-resize', `${DAY0}T09:00`);
    const handleEl = itemEl.querySelector('[data-koyomi-resize-handle="end"]');
    if (handleEl === null) {
      throw new Error('リサイズハンドルが見つかりません');
    }

    firePointerDown(handleEl, dm(0, 10, 0), rowCenterY(0)); // 10:00（終了端）
    movePointer(dm(0, 11, 0), rowCenterY(0)); // 11:00
    await act(async () => {
      releasePointer(dm(0, 11, 0), rowCenterY(0));
    });

    expect(onBeforeEventChange).toHaveBeenCalledWith(expect.objectContaining({ action: 'resize' }));
    expect(sink.current?.api.getEvents()).toEqual([event]);
  });

  it('onBeforeEventChange が false を返すと、矢印キーによる移動（キーボード）も適用されない', async () => {
    const onBeforeEventChange = vi.fn().mockReturnValue(false);
    const onEventChange = vi.fn();
    const event: CalendarEvent = {
      id: 'ev-before-change-arrow',
      title: '荷揚げ',
      start: `${DAY0}T09:00`,
      end: `${DAY0}T10:00`,
      resourceId: 'crane-1',
    };
    const { container, sink } = renderHarness({
      resources: [CRANE_1, CRANE_2],
      timelineDays: 1,
      events: [event],
      callbacks: { onBeforeEventChange, onEventChange },
    });
    const itemEl = getItemElement(container, 'ev-before-change-arrow', `${DAY0}T09:00`);

    await act(async () => {
      fireEvent.keyDown(itemEl, { key: 'ArrowRight' });
    });

    expect(onBeforeEventChange).toHaveBeenCalledWith(expect.objectContaining({ action: 'move' }));
    expect(onEventChange).not.toHaveBeenCalled();
    expect(sink.current?.api.getEvents()).toEqual([event]);
  });

  it('onBeforeEventDelete が false を返すと、キーボード削除は適用されず onEventDelete も呼ばれない', () => {
    const onBeforeEventDelete = vi.fn().mockReturnValue(false);
    const onEventDelete = vi.fn();
    const event: CalendarEvent = {
      id: 'ev-before-delete',
      title: '荷揚げ',
      start: `${DAY0}T09:00`,
      end: `${DAY0}T10:00`,
      resourceId: 'crane-1',
    };
    const { container, sink } = renderHarness({
      resources: [CRANE_1],
      timelineDays: 1,
      events: [event],
      callbacks: { onBeforeEventDelete, onEventDelete },
    });
    const itemEl = getItemElement(container, 'ev-before-delete', `${DAY0}T09:00`);

    fireEvent.keyDown(itemEl, { key: 'Delete' });

    expect(onBeforeEventDelete).toHaveBeenCalledWith(
      expect.objectContaining({ eventId: 'ev-before-delete' }),
    );
    expect(onEventDelete).not.toHaveBeenCalled();
    expect(sink.current?.api.getEvents()).toHaveLength(1);
  });

  it('onBeforeEventDelete が Promise<false> を返す場合も削除は適用されない', async () => {
    const onBeforeEventDelete = vi.fn().mockResolvedValue(false);
    const event: CalendarEvent = {
      id: 'ev-before-delete-async',
      title: '荷揚げ',
      start: `${DAY0}T09:00`,
      end: `${DAY0}T10:00`,
      resourceId: 'crane-1',
    };
    const { container, sink } = renderHarness({
      resources: [CRANE_1],
      timelineDays: 1,
      events: [event],
      callbacks: { onBeforeEventDelete },
    });
    const itemEl = getItemElement(container, 'ev-before-delete-async', `${DAY0}T09:00`);

    await act(async () => {
      fireEvent.keyDown(itemEl, { key: 'Backspace' });
    });

    expect(sink.current?.api.getEvents()).toHaveLength(1);
  });
});

describe('useTimelineDrag - 宣言的な重なり・配置制約', () => {
  it('eventOverlap: false では同一行内で既存イベントと重なる移動が拒否され、dragPreview.invalid が true になる', () => {
    const existing: CalendarEvent = {
      id: 'existing',
      title: '既存',
      start: `${DAY0}T11:00`,
      end: `${DAY0}T12:00`,
      resourceId: 'crane-1',
    };
    const moving: CalendarEvent = {
      id: 'moving',
      title: '対象',
      start: `${DAY0}T09:00`,
      end: `${DAY0}T10:00`,
      resourceId: 'crane-1',
    };
    const onEventChange = vi.fn();
    const { container, sink } = renderHarness({
      resources: [CRANE_1],
      timelineDays: 1,
      events: [existing, moving],
      callbacks: { onEventChange },
      eventOverlap: false,
    });
    mockAllRowRects(container, 1);
    const itemEl = getItemElement(container, 'moving', `${DAY0}T09:00`);

    firePointerDown(itemEl, dm(0, 9, 0), rowCenterY(0));
    movePointer(dm(0, 11, 0), rowCenterY(0)); // crane-1 行 11:00（既存と重なる）
    expect(sink.current?.state.dragPreview?.invalid).toBe(true);

    releasePointer(dm(0, 11, 0), rowCenterY(0));
    expect(onEventChange).not.toHaveBeenCalled();
    expect(sink.current?.api.getEvents().find((e) => e.id === 'moving')).toMatchObject({
      start: `${DAY0}T09:00`,
    });
  });

  it('動かす側・重ねられる側の両方が overlap: true なら、eventOverlap: false でも同一行内で重ねられる', () => {
    const existing: CalendarEvent = {
      id: 'existing',
      title: '既存',
      start: `${DAY0}T11:00`,
      end: `${DAY0}T12:00`,
      resourceId: 'crane-1',
      overlap: true,
    };
    const moving: CalendarEvent = {
      id: 'moving',
      title: '対象',
      start: `${DAY0}T09:00`,
      end: `${DAY0}T10:00`,
      resourceId: 'crane-1',
      overlap: true,
    };
    const onEventChange = vi.fn();
    const { container, sink } = renderHarness({
      resources: [CRANE_1],
      timelineDays: 1,
      events: [existing, moving],
      callbacks: { onEventChange },
      eventOverlap: false,
    });
    mockAllRowRects(container, 1);
    const itemEl = getItemElement(container, 'moving', `${DAY0}T09:00`);

    firePointerDown(itemEl, dm(0, 9, 0), rowCenterY(0));
    movePointer(dm(0, 11, 0), rowCenterY(0));
    releasePointer(dm(0, 11, 0), rowCenterY(0));

    expect(onEventChange).toHaveBeenCalledTimes(1);
    expect(sink.current?.api.getEvents().find((e) => e.id === 'moving')).toMatchObject({
      start: at(`${DAY0}T11:00`),
    });
  });

  it("eventConstraint: 'businessHours' で営業時間外への移動は拒否される", () => {
    const businessHours: BusinessHoursRule[] = [
      { daysOfWeek: [0, 1, 2, 3, 4, 5, 6], startTime: '09:00', endTime: '18:00' },
    ];
    const event: CalendarEvent = {
      id: 'constrained',
      title: '荷揚げ',
      start: `${DAY0}T10:00`,
      end: `${DAY0}T11:00`,
      resourceId: 'crane-1',
    };
    const onEventChange = vi.fn();
    const { container, sink } = renderHarness({
      resources: [CRANE_1],
      timelineDays: 1,
      events: [event],
      callbacks: { onEventChange },
      eventConstraint: 'businessHours',
      businessHours,
    });
    mockAllRowRects(container, 1);
    const itemEl = getItemElement(container, 'constrained', `${DAY0}T10:00`);

    firePointerDown(itemEl, dm(0, 10, 0), rowCenterY(0));
    movePointer(dm(0, 19, 0), rowCenterY(0)); // 19:00（営業時間外）
    expect(sink.current?.state.dragPreview?.invalid).toBe(true);

    releasePointer(dm(0, 19, 0), rowCenterY(0));
    expect(onEventChange).not.toHaveBeenCalled();
    expect(sink.current?.api.getEvents().find((e) => e.id === 'constrained')).toMatchObject({
      start: `${DAY0}T10:00`,
    });
  });

  it('終日の帯の日単位移動でも eventOverlap: false による拒否の対象になる', () => {
    const existingAllDay: CalendarEvent = {
      id: 'existing-allday',
      title: '既存終日',
      start: DAY1,
      end: '2026-07-17',
      allDay: true,
      resourceId: 'crane-1',
    };
    const movingAllDay: CalendarEvent = {
      id: 'moving-allday',
      title: '対象終日',
      start: DAY0,
      end: DAY1,
      allDay: true,
      resourceId: 'crane-1',
    };
    const onEventChange = vi.fn();
    const { container, sink } = renderHarness({
      resources: [CRANE_1],
      timelineDays: 2,
      events: [existingAllDay, movingAllDay],
      callbacks: { onEventChange },
      eventOverlap: false,
    });
    mockAllRowRects(container, 2);
    const itemEl = getItemElement(container, 'moving-allday', DAY0);

    // 終日帯は日単位でスナップ移動する（+1 日で DAY1 の既存終日と重なる）
    firePointerDown(itemEl, dm(0, 12, 0), rowCenterY(0));
    movePointer(dm(1, 12, 0), rowCenterY(0));
    releasePointer(dm(1, 12, 0), rowCenterY(0));

    expect(onEventChange).not.toHaveBeenCalled();
    expect(sink.current?.api.getEvents().find((e) => e.id === 'moving-allday')).toMatchObject({
      start: DAY0,
    });
  });

  it('空き領域からの新規作成も eventOverlap: false による拒否の対象になる', () => {
    const existing: CalendarEvent = {
      id: 'existing',
      title: '既存',
      start: `${DAY0}T10:00`,
      end: `${DAY0}T11:00`,
      resourceId: 'crane-1',
    };
    const { container, sink } = renderHarness({
      resources: [CRANE_1],
      timelineDays: 1,
      events: [existing],
      eventOverlap: false,
    });
    mockAllRowRects(container, 1);
    const rows = container.querySelectorAll('[data-koyomi="timeline-row"]');
    const craneRow = rows[0];
    if (craneRow === undefined) {
      throw new Error('行が見つかりません');
    }

    firePointerDown(craneRow, dm(0, 10, 30), rowCenterY(0)); // 10:30（既存と重なる）
    releasePointer(dm(0, 10, 30), rowCenterY(0));

    expect(sink.current?.api.getEvents()).toHaveLength(1);
  });

  it('矢印キーによる移動も eventOverlap: false による拒否の対象になる', () => {
    const existing: CalendarEvent = {
      id: 'existing',
      title: '既存',
      start: `${DAY0}T11:00`,
      end: `${DAY0}T12:00`,
      resourceId: 'crane-1',
    };
    const moving: CalendarEvent = {
      id: 'moving',
      title: '対象',
      start: `${DAY0}T10:00`,
      end: `${DAY0}T11:00`,
      resourceId: 'crane-1',
    };
    const onEventChange = vi.fn();
    const { container } = renderHarness({
      resources: [CRANE_1],
      timelineDays: 1,
      events: [existing, moving],
      callbacks: { onEventChange },
      eventOverlap: false,
      snapMinutes: 60,
    });
    const itemEl = getItemElement(container, 'moving', `${DAY0}T10:00`);

    // ArrowRight で +60 分（10:00〜11:00 → 11:00〜12:00）。既存イベントと重なるため拒否される
    fireEvent.keyDown(itemEl, { key: 'ArrowRight' });

    expect(onEventChange).not.toHaveBeenCalled();
  });

  it('矢印キーによる移動は表示範囲（タイムラインの表示日数）外の日にある既存イベントとの重なりも拒否される（ビューモデルに含まれない日が対象）', () => {
    // timelineDays: 1 の表示範囲は DAY0 のみ。前日（PREV_DAY）に終始する既存の
    // 終日イベントは row.items に現れず、ビューモデル由来のブロッカー収集では見えない。
    const existingHidden: CalendarEvent = {
      id: 'existing-hidden',
      title: '既存（表示範囲外）',
      start: PREV_DAY,
      end: DAY0,
      allDay: true,
      resourceId: 'crane-1',
    };
    const moving: CalendarEvent = {
      id: 'moving',
      title: '対象',
      start: DAY0,
      end: '2026-07-16',
      allDay: true,
      resourceId: 'crane-1',
    };
    const onEventChange = vi.fn();
    const { container } = renderHarness({
      resources: [CRANE_1],
      timelineDays: 1,
      events: [existingHidden, moving],
      callbacks: { onEventChange },
      eventOverlap: false,
    });
    const itemEl = getItemElement(container, 'moving', DAY0);

    // ArrowLeft で前日（表示範囲外）へ移動。終日の帯は daySnap のため 1 日単位で
    // 移動し、前日には重なる既存の終日イベントがあるため拒否される
    fireEvent.keyDown(itemEl, { key: 'ArrowLeft' });

    expect(onEventChange).not.toHaveBeenCalled();
  });
});

describe('useTimelineDrag - 拒否通知（onOperationRejected）', () => {
  it('eventOverlap: false による帯の移動の拒否で、reason: "constraint" で呼ばれる', () => {
    const existing: CalendarEvent = {
      id: 'existing',
      title: '既存',
      start: `${DAY0}T11:00`,
      end: `${DAY0}T12:00`,
      resourceId: 'crane-1',
    };
    const moving: CalendarEvent = {
      id: 'moving',
      title: '対象',
      start: `${DAY0}T09:00`,
      end: `${DAY0}T10:00`,
      resourceId: 'crane-1',
    };
    const onOperationRejected = vi.fn();
    const { container } = renderHarness({
      resources: [CRANE_1],
      timelineDays: 1,
      events: [existing, moving],
      callbacks: { onOperationRejected },
      eventOverlap: false,
    });
    mockAllRowRects(container, 1);
    const itemEl = getItemElement(container, 'moving', `${DAY0}T09:00`);

    firePointerDown(itemEl, dm(0, 9, 0), rowCenterY(0));
    movePointer(dm(0, 11, 0), rowCenterY(0)); // crane-1 行 11:00（既存と重なる）
    releasePointer(dm(0, 11, 0), rowCenterY(0));

    expect(onOperationRejected).toHaveBeenCalledTimes(1);
    expect(onOperationRejected).toHaveBeenCalledWith({
      action: 'move',
      reason: 'constraint',
      occurrence: expect.objectContaining({ eventId: 'moving' }),
    });
  });

  it('onBeforeEventChange が false を返す行をまたぐ移動の拒否で、reason: "rejected" で呼ばれる', () => {
    const onBeforeEventChange = vi.fn().mockReturnValue(false);
    const onOperationRejected = vi.fn();
    const event: CalendarEvent = {
      id: 'ev-rejected-move',
      title: '荷揚げ',
      start: `${DAY0}T09:00`,
      end: `${DAY0}T10:00`,
      resourceId: 'crane-1',
    };
    const { container } = renderHarness({
      resources: [CRANE_1, CRANE_2],
      timelineDays: 1,
      events: [event],
      callbacks: { onBeforeEventChange, onOperationRejected },
    });
    mockAllRowRects(container, 1);
    const itemEl = getItemElement(container, 'ev-rejected-move', `${DAY0}T09:00`);

    firePointerDown(itemEl, dm(0, 9, 0), rowCenterY(0)); // crane-1 9:00
    movePointer(dm(0, 10, 0), rowCenterY(1)); // crane-2 10:00
    releasePointer(dm(0, 10, 0), rowCenterY(1));

    expect(onOperationRejected).toHaveBeenCalledTimes(1);
    expect(onOperationRejected).toHaveBeenCalledWith({
      action: 'move',
      reason: 'rejected',
      occurrence: expect.objectContaining({ eventId: 'ev-rejected-move' }),
    });
  });

  it('eventOverlap: false による空き領域からの新規作成の拒否で、reason: "constraint"・occurrence 省略で呼ばれる', () => {
    const existing: CalendarEvent = {
      id: 'existing',
      title: '既存',
      start: `${DAY0}T10:00`,
      end: `${DAY0}T11:00`,
      resourceId: 'crane-1',
    };
    const onOperationRejected = vi.fn();
    const { container } = renderHarness({
      resources: [CRANE_1],
      timelineDays: 1,
      events: [existing],
      callbacks: { onOperationRejected },
      eventOverlap: false,
    });
    mockAllRowRects(container, 1);
    const rows = container.querySelectorAll('[data-koyomi="timeline-row"]');
    const craneRow = rows[0];
    if (craneRow === undefined) {
      throw new Error('行が見つかりません');
    }

    firePointerDown(craneRow, dm(0, 10, 30), rowCenterY(0)); // 10:30（既存と重なる）
    releasePointer(dm(0, 10, 30), rowCenterY(0));

    expect(onOperationRejected).toHaveBeenCalledTimes(1);
    expect(onOperationRejected).toHaveBeenCalledWith({ action: 'create', reason: 'constraint' });
  });

  it('onBeforeSelectRange が false を返す行の横ドラッグ作成の拒否で、reason: "rejected"・occurrence 省略で呼ばれる', () => {
    const onBeforeSelectRange = vi.fn().mockReturnValue(false);
    const onOperationRejected = vi.fn();
    const { container } = renderHarness({
      resources: [CRANE_1, CRANE_2],
      timelineDays: 1,
      callbacks: { onBeforeSelectRange, onOperationRejected },
    });
    mockAllRowRects(container, 1);
    const rows = container.querySelectorAll('[data-koyomi="timeline-row"]');
    const craneTwoRow = rows[1];
    if (craneTwoRow === undefined) {
      throw new Error('crane-2 行が見つかりません');
    }
    const y = rowCenterY(1);

    firePointerDown(craneTwoRow, dm(0, 10, 0), y); // 10:00
    movePointer(dm(0, 11, 30), y); // 11:30
    releasePointer(dm(0, 11, 30), y);

    expect(onOperationRejected).toHaveBeenCalledTimes(1);
    expect(onOperationRejected).toHaveBeenCalledWith({ action: 'create', reason: 'rejected' });
  });

  it('帯のリサイズで onBeforeEventChange が false を返す拒否で、action: "resize"・reason: "rejected" で呼ばれる', () => {
    const onBeforeEventChange = vi.fn().mockReturnValue(false);
    const onOperationRejected = vi.fn();
    const event: CalendarEvent = {
      id: 'ev-rejected-resize',
      title: '荷揚げ',
      start: `${DAY0}T09:00`,
      end: `${DAY0}T10:00`,
      resourceId: 'crane-1',
    };
    const { container } = renderHarness({
      resources: [CRANE_1],
      timelineDays: 1,
      events: [event],
      callbacks: { onBeforeEventChange, onOperationRejected },
    });
    mockAllRowRects(container, 1);
    const itemEl = getItemElement(container, 'ev-rejected-resize', `${DAY0}T09:00`);
    const handleEl = itemEl.querySelector('[data-koyomi-resize-handle="end"]');
    if (handleEl === null) {
      throw new Error('リサイズハンドルが見つかりません');
    }

    firePointerDown(handleEl, dm(0, 10, 0), rowCenterY(0)); // 10:00（終了端）
    movePointer(dm(0, 11, 0), rowCenterY(0)); // 11:00
    releasePointer(dm(0, 11, 0), rowCenterY(0));

    expect(onOperationRejected).toHaveBeenCalledTimes(1);
    expect(onOperationRejected).toHaveBeenCalledWith({
      action: 'resize',
      reason: 'rejected',
      occurrence: expect.objectContaining({ eventId: 'ev-rejected-resize' }),
    });
  });

  it('onBeforeEventDelete が false を返すキーボード削除の拒否で、action: "delete"・reason: "rejected" で呼ばれる', () => {
    const onBeforeEventDelete = vi.fn().mockReturnValue(false);
    const onOperationRejected = vi.fn();
    const event: CalendarEvent = {
      id: 'ev-rejected-delete',
      title: '荷揚げ',
      start: `${DAY0}T09:00`,
      end: `${DAY0}T10:00`,
      resourceId: 'crane-1',
    };
    const { container } = renderHarness({
      resources: [CRANE_1],
      timelineDays: 1,
      events: [event],
      callbacks: { onBeforeEventDelete, onOperationRejected },
    });
    const itemEl = getItemElement(container, 'ev-rejected-delete', `${DAY0}T09:00`);

    fireEvent.keyDown(itemEl, { key: 'Delete' });

    expect(onOperationRejected).toHaveBeenCalledTimes(1);
    expect(onOperationRejected).toHaveBeenCalledWith({
      action: 'delete',
      reason: 'rejected',
      occurrence: expect.objectContaining({ eventId: 'ev-rejected-delete' }),
    });
  });

  it('境界: 正常に帯の移動が確定した場合は呼ばれない', () => {
    const onOperationRejected = vi.fn();
    const event: CalendarEvent = {
      id: 'ev-ok-move',
      title: '荷揚げ',
      start: `${DAY0}T09:00`,
      end: `${DAY0}T10:00`,
      resourceId: 'crane-1',
    };
    const { container, sink } = renderHarness({
      resources: [CRANE_1, CRANE_2],
      timelineDays: 1,
      events: [event],
      callbacks: { onOperationRejected },
    });
    mockAllRowRects(container, 1);
    const itemEl = getItemElement(container, 'ev-ok-move', `${DAY0}T09:00`);

    firePointerDown(itemEl, dm(0, 9, 0), rowCenterY(0)); // crane-1 9:00
    movePointer(dm(0, 10, 0), rowCenterY(1)); // crane-2 10:00
    releasePointer(dm(0, 10, 0), rowCenterY(1));

    expect(sink.current?.api.getEvents().find((e) => e.id === 'ev-ok-move')).toMatchObject({
      resourceId: 'crane-2',
    });
    expect(onOperationRejected).not.toHaveBeenCalled();
  });

  it('境界: editable: false の帯へのキーボード削除試行（早期 return）では呼ばれない', () => {
    const onOperationRejected = vi.fn();
    const event: CalendarEvent = {
      id: 'ev-locked-delete',
      title: '固定',
      start: `${DAY0}T09:00`,
      end: `${DAY0}T10:00`,
      resourceId: 'crane-1',
      editable: false,
    };
    const { container, sink } = renderHarness({
      resources: [CRANE_1],
      timelineDays: 1,
      events: [event],
      callbacks: { onOperationRejected },
    });
    const itemEl = getItemElement(container, 'ev-locked-delete', `${DAY0}T09:00`);

    fireEvent.keyDown(itemEl, { key: 'Delete' });

    expect(sink.current?.api.getEvents()).toHaveLength(1);
    expect(onOperationRejected).not.toHaveBeenCalled();
  });

  it('境界: 繰り返しイベントの削除で resolveRecurringScope が null を返しキャンセルされた場合は呼ばれない', async () => {
    const resolveRecurringScope = vi.fn().mockResolvedValue(null);
    const onOperationRejected = vi.fn();
    const event: CalendarEvent = {
      id: 'recurring-cancel-reject',
      title: '定例',
      start: '2026-07-01T09:00',
      end: '2026-07-01T10:00',
      rrule: 'FREQ=WEEKLY;BYDAY=WE',
      resourceId: 'crane-1',
    };
    const { container } = renderHarness({
      resources: [CRANE_1],
      timelineDays: 1,
      events: [event],
      callbacks: { resolveRecurringScope, onOperationRejected },
    });
    const itemEl = getItemElement(container, 'recurring-cancel-reject', `${DAY0}T09:00`);

    await act(async () => {
      fireEvent.keyDown(itemEl, { key: 'Delete' });
    });

    expect(resolveRecurringScope).toHaveBeenCalledTimes(1);
    expect(onOperationRejected).not.toHaveBeenCalled();
  });
});

describe('useTimelineDrag - キーボードによる行からの作成', () => {
  it('hour スケールの行の Enter で表示範囲の先頭から defaultEventMinutes 分・行の resourceId 付きで既定作成される', () => {
    const { container, sink } = renderHarness({
      resources: [CRANE_1, CRANE_2],
      timelineDays: 1,
      defaultEventMinutes: 45,
    });
    const craneTwoRow = container.querySelectorAll('[data-koyomi="timeline-row"]')[1];
    if (craneTwoRow === undefined) {
      throw new Error('crane-2 行が見つかりません');
    }

    fireEvent.keyDown(craneTwoRow, { key: 'Enter' });

    const events = sink.current?.api.getEvents() ?? [];
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      start: at(`${DAY0}T00:00`),
      end: at(`${DAY0}T00:45`),
      resourceId: 'crane-2',
    });
  });

  it('日単位スケール（timelineScale: "day"）の Enter では表示範囲の先頭 1 日分で作成される', () => {
    const { container, sink } = renderHarness({
      resources: [CRANE_1],
      timelineDays: 2,
      timelineScale: 'day',
    });
    const row = container.querySelector('[data-koyomi="timeline-row"]');
    if (row === null) {
      throw new Error('crane-1 行が見つかりません');
    }

    fireEvent.keyDown(row, { key: 'Enter' });

    const events = sink.current?.api.getEvents() ?? [];
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      start: at(`${DAY0}T00:00`),
      end: at(`${DAY1}T00:00`),
      resourceId: 'crane-1',
    });
  });

  it('行は tabIndex 0 で Tab 順に入り、Space でも作成される', () => {
    const { container, sink } = renderHarness({ resources: [CRANE_1], timelineDays: 1 });
    const row = container.querySelector('[data-koyomi="timeline-row"]');
    if (row === null) {
      throw new Error('crane-1 行が見つかりません');
    }
    expect(row).toHaveAttribute('tabindex', '0');

    fireEvent.keyDown(row, { key: ' ' });

    expect(sink.current?.api.getEvents()).toHaveLength(1);
  });

  it('既定作成の確定後、新規予定の帯へフォーカスが移る', () => {
    const { container, sink } = renderHarness({ resources: [CRANE_1], timelineDays: 1 });
    const row = container.querySelector('[data-koyomi="timeline-row"]');
    if (row === null) {
      throw new Error('crane-1 行が見つかりません');
    }

    fireEvent.keyDown(row, { key: 'Enter' });

    const events = sink.current?.api.getEvents() ?? [];
    expect(events).toHaveLength(1);
    const created = events[0];
    if (created === undefined) {
      throw new Error('作成イベントが見つかりません');
    }
    const key = `${created.id}@${at(`${DAY0}T00:00`).toISOString()}`;
    expect(document.activeElement?.getAttribute('data-koyomi-occurrence')).toBe(key);
  });

  it('onSelectRange 指定時は行の resourceId 付きで委譲され、既定作成もフォーカス移動も行われない', () => {
    const onSelectRange = vi.fn();
    const { container, sink } = renderHarness({
      resources: [CRANE_1, CRANE_2],
      timelineDays: 1,
      callbacks: { onSelectRange },
    });
    const craneTwoRow = container.querySelectorAll('[data-koyomi="timeline-row"]')[1];
    if (craneTwoRow === undefined) {
      throw new Error('crane-2 行が見つかりません');
    }

    fireEvent.keyDown(craneTwoRow, { key: 'Enter' });

    expect(onSelectRange).toHaveBeenCalledWith({
      range: { start: at(`${DAY0}T00:00`), end: at(`${DAY0}T01:00`) },
      allDay: false,
      resourceId: 'crane-2',
    });
    expect(sink.current?.api.getEvents()).toHaveLength(0);
    expect(document.activeElement).toBe(document.body);
  });

  it('eventOverlap: false で同一行の既存イベントと重なる場合は作成されず、onOperationRejected が reason: "constraint" で呼ばれる', () => {
    const onOperationRejected = vi.fn();
    const { container, sink } = renderHarness({
      resources: [CRANE_1],
      timelineDays: 1,
      eventOverlap: false,
      events: [
        {
          id: 'busy',
          title: '既存',
          start: `${DAY0}T00:30`,
          end: `${DAY0}T01:30`,
          resourceId: 'crane-1',
        },
      ],
      callbacks: { onOperationRejected },
    });
    const row = container.querySelector('[data-koyomi="timeline-row"]');
    if (row === null) {
      throw new Error('crane-1 行が見つかりません');
    }

    fireEvent.keyDown(row, { key: 'Enter' });

    expect(sink.current?.api.getEvents()).toHaveLength(1);
    expect(onOperationRejected).toHaveBeenCalledWith({ action: 'create', reason: 'constraint' });
  });

  it('onBeforeSelectRange が false を返すと作成されず、onOperationRejected が reason: "rejected" で呼ばれる', () => {
    const onBeforeSelectRange = vi.fn().mockReturnValue(false);
    const onOperationRejected = vi.fn();
    const { container, sink } = renderHarness({
      resources: [CRANE_1],
      timelineDays: 1,
      callbacks: { onBeforeSelectRange, onOperationRejected },
    });
    const row = container.querySelector('[data-koyomi="timeline-row"]');
    if (row === null) {
      throw new Error('crane-1 行が見つかりません');
    }

    fireEvent.keyDown(row, { key: 'Enter' });

    expect(sink.current?.api.getEvents()).toHaveLength(0);
    expect(onOperationRejected).toHaveBeenCalledWith({ action: 'create', reason: 'rejected' });
  });

  it('帯由来の Enter は行の作成として二重処理されない（onEventClick のみ発火する）', () => {
    const onEventClick = vi.fn();
    const { container, sink } = renderHarness({
      resources: [CRANE_1],
      timelineDays: 1,
      events: [
        {
          id: 'e1',
          title: '搬入',
          start: `${DAY0}T09:00`,
          end: `${DAY0}T10:00`,
          resourceId: 'crane-1',
        },
      ],
      callbacks: { onEventClick },
    });
    const itemEl = getItemElement(container, 'e1', `${DAY0}T09:00`);

    fireEvent.keyDown(itemEl, { key: 'Enter' });

    expect(onEventClick).toHaveBeenCalledTimes(1);
    expect(sink.current?.api.getEvents()).toHaveLength(1);
  });
});

describe('useTimelineDrag - 終日 ⇔ 時間指定の変換（A キー）', () => {
  it('時間指定の帯で A を押すと開始日 1 日分の終日イベントに変換される（レーンは不変）', () => {
    const onEventChange = vi.fn();
    const event: CalendarEvent = {
      id: 'ev-key-to-allday',
      title: '荷揚げ',
      start: `${DAY0}T10:00`,
      end: `${DAY0}T11:00`,
      resourceId: 'crane-1',
    };
    const { container, sink } = renderHarness({
      resources: [CRANE_1, CRANE_2],
      timelineDays: 1,
      events: [event],
      callbacks: { onEventChange },
    });
    const itemEl = getItemElement(container, 'ev-key-to-allday', `${DAY0}T10:00`);
    if (sink.current === null) {
      throw new Error('sink が設定されていません');
    }
    const updateEventSpy = vi.spyOn(sink.current.api, 'updateEvent');

    let notPrevented = true;
    act(() => {
      notPrevented = fireEvent.keyDown(itemEl, { key: 'a' });
    });

    // A キーは変換として処理される（既定動作は抑制される）
    expect(notPrevented).toBe(false);
    // レーンは不変のため、パッチには resourceId が含まれない。終日への変換は
    // タイムゾーンに依存しない日付キー文字列で書き込まれる
    expect(updateEventSpy).toHaveBeenCalledWith(
      'ev-key-to-allday',
      { start: DAY0, end: DAY1, allDay: true },
      undefined,
    );
    expect(sink.current.api.getEvents()[0]).toMatchObject({
      allDay: true,
      start: DAY0,
      end: DAY1,
      resourceId: 'crane-1',
    });
    expect(onEventChange).toHaveBeenCalledWith(
      expect.objectContaining({ allDay: true, resourceId: 'crane-1', scope: null }),
    );
  });

  it('終日の帯で A を押すと開始日の 0:00 から defaultEventMinutes 分の時間指定イベントに変換される', () => {
    const event: CalendarEvent = {
      id: 'ev-key-to-timed',
      title: '定期点検',
      start: DAY0,
      end: DAY1,
      allDay: true,
      resourceId: 'crane-1',
    };
    const { container, sink } = renderHarness({
      resources: [CRANE_1],
      timelineDays: 1,
      events: [event],
      defaultEventMinutes: 45,
    });
    const itemEl = container.querySelector('[data-koyomi="timeline-item"][data-all-day="true"]');
    if (itemEl === null) {
      throw new Error('終日の帯が見つかりません');
    }
    if (sink.current === null) {
      throw new Error('sink が設定されていません');
    }
    const updateEventSpy = vi.spyOn(sink.current.api, 'updateEvent');

    act(() => {
      fireEvent.keyDown(itemEl, { key: 'a' });
    });

    expect(updateEventSpy).toHaveBeenCalledWith(
      'ev-key-to-timed',
      { start: at(`${DAY0}T00:00`), end: at(`${DAY0}T00:45`), allDay: false },
      undefined,
    );
    expect(sink.current.api.getEvents()[0]).toMatchObject({
      allDay: false,
      start: at(`${DAY0}T00:00`),
      end: at(`${DAY0}T00:45`),
      resourceId: 'crane-1',
    });
  });

  it("timelineScale が 'hour' 以外（日単位スナップ）のとき、終日の帯の A 変換は開始日 1 日分の時間指定になる", () => {
    const event: CalendarEvent = {
      id: 'ev-key-to-timed-day',
      title: '定期点検',
      start: DAY0,
      end: DAY1,
      allDay: true,
      resourceId: 'crane-1',
    };
    const { container, sink } = renderHarness({
      resources: [CRANE_1],
      timelineDays: 1,
      timelineScale: 'day',
      events: [event],
    });
    const itemEl = container.querySelector('[data-koyomi="timeline-item"][data-all-day="true"]');
    if (itemEl === null) {
      throw new Error('終日の帯が見つかりません');
    }
    if (sink.current === null) {
      throw new Error('sink が設定されていません');
    }
    const updateEventSpy = vi.spyOn(sink.current.api, 'updateEvent');

    act(() => {
      fireEvent.keyDown(itemEl, { key: 'a' });
    });

    expect(updateEventSpy).toHaveBeenCalledWith(
      'ev-key-to-timed-day',
      { start: at(`${DAY0}T00:00`), end: at(`${DAY1}T00:00`), allDay: false },
      undefined,
    );
    expect(sink.current.api.getEvents()[0]).toMatchObject({
      allDay: false,
      start: at(`${DAY0}T00:00`),
      end: at(`${DAY1}T00:00`),
    });
  });

  it('eventOverlap: false のとき、同一レーンの既存の終日予定と重なる終日変換は適用されず onOperationRejected(action: "convert", reason: "constraint") が呼ばれる', () => {
    const onOperationRejected = vi.fn();
    const existing: CalendarEvent = {
      id: 'existing-allday',
      title: '既存の終日',
      start: DAY0,
      end: DAY1,
      allDay: true,
      resourceId: 'crane-1',
    };
    const converting: CalendarEvent = {
      id: 'converting',
      title: '荷揚げ',
      start: `${DAY0}T10:00`,
      end: `${DAY0}T11:00`,
      resourceId: 'crane-1',
    };
    const { container, sink } = renderHarness({
      resources: [CRANE_1],
      timelineDays: 1,
      events: [existing, converting],
      eventOverlap: false,
      callbacks: { onOperationRejected },
    });
    const itemEl = getItemElement(container, 'converting', `${DAY0}T10:00`);

    act(() => {
      fireEvent.keyDown(itemEl, { key: 'a' });
    });

    expect(
      sink.current?.api.getEvents().find((candidate) => candidate.id === 'converting')?.allDay,
    ).not.toBe(true);
    expect(onOperationRejected).toHaveBeenCalledWith({
      action: 'convert',
      reason: 'constraint',
      occurrence: expect.objectContaining({ eventId: 'converting' }),
    });
  });

  it('onBeforeEventChange が false を返すと A キー変換は適用されず、proposal は action: "convert" 付きで、onOperationRejected が reason: "rejected" で呼ばれる', () => {
    const onBeforeEventChange = vi.fn().mockReturnValue(false);
    const onOperationRejected = vi.fn();
    const event: CalendarEvent = {
      id: 'ev-key-rejected',
      title: '荷揚げ',
      start: `${DAY0}T10:00`,
      end: `${DAY0}T11:00`,
      resourceId: 'crane-1',
    };
    const { container, sink } = renderHarness({
      resources: [CRANE_1],
      timelineDays: 1,
      events: [event],
      callbacks: { onBeforeEventChange, onOperationRejected },
    });
    const itemEl = getItemElement(container, 'ev-key-rejected', `${DAY0}T10:00`);

    act(() => {
      fireEvent.keyDown(itemEl, { key: 'a' });
    });

    expect(onBeforeEventChange).toHaveBeenCalledWith(
      expect.objectContaining({ allDay: true, action: 'convert', resourceId: 'crane-1' }),
    );
    expect(sink.current?.api.getEvents()[0]?.allDay).not.toBe(true);
    expect(onOperationRejected).toHaveBeenCalledWith({
      action: 'convert',
      reason: 'rejected',
      occurrence: expect.objectContaining({ eventId: 'ev-key-rejected' }),
    });
  });

  it('editable: false の帯では A は変換しない', () => {
    const event: CalendarEvent = {
      id: 'ev-key-locked',
      title: '固定',
      start: `${DAY0}T10:00`,
      end: `${DAY0}T11:00`,
      resourceId: 'crane-1',
      editable: false,
    };
    const { container, sink } = renderHarness({
      resources: [CRANE_1],
      timelineDays: 1,
      events: [event],
    });
    const itemEl = getItemElement(container, 'ev-key-locked', `${DAY0}T10:00`);

    act(() => {
      fireEvent.keyDown(itemEl, { key: 'a' });
    });

    expect(sink.current?.api.getEvents()[0]?.allDay).not.toBe(true);
  });

  it('Ctrl / Cmd / Alt を伴う A では変換しない（既定動作も抑制しない）', () => {
    const event: CalendarEvent = {
      id: 'ev-key-modifier',
      title: '荷揚げ',
      start: `${DAY0}T10:00`,
      end: `${DAY0}T11:00`,
      resourceId: 'crane-1',
    };
    const { container, sink } = renderHarness({
      resources: [CRANE_1],
      timelineDays: 1,
      events: [event],
    });
    const itemEl = getItemElement(container, 'ev-key-modifier', `${DAY0}T10:00`);

    let notPrevented = true;
    act(() => {
      notPrevented = fireEvent.keyDown(itemEl, { key: 'a', ctrlKey: true });
      notPrevented = fireEvent.keyDown(itemEl, { key: 'a', metaKey: true }) && notPrevented;
      notPrevented = fireEvent.keyDown(itemEl, { key: 'a', altKey: true }) && notPrevented;
    });

    expect(notPrevented).toBe(true);
    expect(sink.current?.api.getEvents()[0]?.allDay).not.toBe(true);
  });

  it('繰り返しの帯の A 変換では resolveRecurringScope が呼ばれ、解決したスコープで適用される', async () => {
    const resolveRecurringScope = vi.fn().mockResolvedValue('this' as RecurringEditScope);
    const event: CalendarEvent = {
      id: 'recurring-to-allday',
      title: '定例',
      start: '2026-07-01T10:00',
      end: '2026-07-01T11:00',
      resourceId: 'crane-1',
      rrule: 'FREQ=DAILY',
    };
    const { container, sink } = renderHarness({
      resources: [CRANE_1],
      timelineDays: 1,
      events: [event],
      callbacks: { resolveRecurringScope },
    });
    const itemEl = getItemElement(container, 'recurring-to-allday', `${DAY0}T10:00`);

    await act(async () => {
      fireEvent.keyDown(itemEl, { key: 'a' });
    });

    expect(resolveRecurringScope).toHaveBeenCalledWith(
      expect.objectContaining({ eventId: 'recurring-to-allday' }),
      'move',
    );
    const events = sink.current?.api.getEvents() ?? [];
    const override = events.find(
      (candidate) => candidate.recurringEventId === 'recurring-to-allday',
    );
    // 終日への変換はタイムゾーンに依存しない日付キー文字列で書き込まれる
    expect(override).toMatchObject({
      allDay: true,
      start: DAY0,
      end: DAY1,
    });
  });
});

describe('useTimelineDrag - ドラッグ直後の click 抑制の有効範囲', () => {
  /** crane-2 の行の空き領域で作成ドラッグを始め、Escape でキャンセルしてからボタンを離す。 */
  function cancelCreateDragWithEscape(container: HTMLElement): void {
    const craneTwoRow = container.querySelectorAll('[data-koyomi="timeline-row"]')[1];
    if (craneTwoRow === undefined) {
      throw new Error('crane-2 行が見つかりません');
    }
    const y = rowCenterY(1);
    firePointerDown(craneTwoRow, dm(0, 10, 0), y);
    movePointer(dm(0, 11, 30), y);
    pressEscape();
    releasePointer(dm(0, 11, 30), y);
    // ボタンを離した位置は空き領域のため、ブラウザの click は帯には届かない
    fireEvent.click(craneTwoRow);
  }

  const EVENT: CalendarEvent = {
    id: 'ev-after-escape',
    title: '搬入',
    start: `${DAY0}T10:00`,
    end: `${DAY0}T11:00`,
    resourceId: 'crane-1',
  };

  it('行の作成ドラッグを Escape でキャンセルした後、帯を押して離したときの click で onEventClick が呼ばれる', () => {
    const onEventClick = vi.fn();
    const { container } = renderHarness({
      resources: [CRANE_1, CRANE_2],
      timelineDays: 1,
      events: [EVENT],
      callbacks: { onEventClick },
    });
    mockAllRowRects(container, 1);
    cancelCreateDragWithEscape(container);

    const itemEl = getItemElement(container, 'ev-after-escape', `${DAY0}T10:00`);
    firePointerDown(itemEl, dm(0, 10, 30), rowCenterY(0));
    releasePointer(dm(0, 10, 30), rowCenterY(0));
    fireEvent.click(itemEl);

    expect(onEventClick).toHaveBeenCalledTimes(1);
  });

  it.each([['Enter'], [' ']])(
    '行の作成ドラッグを Escape でキャンセルした後、帯の %j キーで onEventClick が呼ばれる',
    (key) => {
      const onEventClick = vi.fn();
      const { container } = renderHarness({
        resources: [CRANE_1, CRANE_2],
        timelineDays: 1,
        events: [EVENT],
        callbacks: { onEventClick },
      });
      mockAllRowRects(container, 1);
      cancelCreateDragWithEscape(container);

      fireEvent.keyDown(getItemElement(container, 'ev-after-escape', `${DAY0}T10:00`), { key });

      expect(onEventClick).toHaveBeenCalledTimes(1);
    },
  );
});

describe('useTimelineDrag - 動かしてから元の位置へ戻して離した場合', () => {
  it('別の行・別の時刻へ動かしてから元の行・元の時刻へ戻すと、onEventChange が呼ばれず、イベントも変更されない', () => {
    const onEventChange = vi.fn();
    const onBeforeEventChange = vi.fn().mockReturnValue(true);
    const event: CalendarEvent = {
      id: 'ev-back',
      title: '搬入',
      start: `${DAY0}T10:00`,
      end: `${DAY0}T11:00`,
      resourceId: 'crane-1',
    };
    const { container, sink } = renderHarness({
      resources: [CRANE_1, CRANE_2],
      timelineDays: 1,
      events: [event],
      callbacks: { onEventChange, onBeforeEventChange },
    });
    mockAllRowRects(container, 1);
    const itemEl = getItemElement(container, 'ev-back', `${DAY0}T10:00`);

    firePointerDown(itemEl, dm(0, 10, 30), rowCenterY(0));
    movePointer(dm(0, 12, 0), rowCenterY(1)); // 別の行・別の時刻へ
    movePointer(dm(0, 10, 30), rowCenterY(0)); // 元へ戻す
    releasePointer(dm(0, 10, 30), rowCenterY(0));

    expect(onBeforeEventChange).not.toHaveBeenCalled();
    expect(onEventChange).not.toHaveBeenCalled();
    expect(sink.current?.api.getEvents()).toEqual([event]);
    expect(sink.current?.state.dragPreview).toBeNull();
  });
});

describe('useTimelineDrag - ドラッグプレビューの後始末', () => {
  const FIRST: CalendarEvent = {
    id: 'ev-first',
    title: '先に動かす予定',
    start: `${DAY0}T10:00`,
    end: `${DAY0}T11:00`,
    resourceId: 'crane-1',
  };
  const SECOND: CalendarEvent = {
    id: 'ev-second',
    title: '後から動かす予定',
    start: `${DAY0}T14:00`,
    end: `${DAY0}T15:00`,
    resourceId: 'crane-2',
  };

  it('ドラッグ中にビューがアンマウントされると、ストアの dragPreview が消える', () => {
    const sink: { current: UseCalendarResult | null } = { current: null };
    const { container, unmount } = render(
      <Harness resources={[CRANE_1, CRANE_2]} timelineDays={1} events={[FIRST]} sink={sink} />,
    );
    mockAllRowRects(container, 1);
    const api = sink.current?.api;

    firePointerDown(
      getItemElement(container, 'ev-first', `${DAY0}T10:00`),
      dm(0, 10, 30),
      rowCenterY(0),
    );
    movePointer(dm(0, 12, 0), rowCenterY(0));
    expect(api?.getState().dragPreview).not.toBeNull();

    unmount();

    expect(api?.getState().dragPreview).toBeNull();
  });

  it('ドラッグしていないビューのアンマウントでは、他の操作が設定した dragPreview を消さない', () => {
    const sink: { current: UseCalendarResult | null } = { current: null };
    const { unmount } = render(
      <Harness resources={[CRANE_1, CRANE_2]} timelineDays={1} sink={sink} />,
    );
    const api = sink.current?.api;
    const preview = {
      kind: 'create',
      occurrenceKey: null,
      range: { start: at(`${DAY0}T10:00`), end: at(`${DAY0}T11:00`) },
      allDay: false,
    } as const;
    act(() => {
      api?.setDragPreview(preview);
    });

    unmount();

    expect(api?.getState().dragPreview).toEqual(preview);
  });

  it('非同期の適用前フックが保留中に始めた次のドラッグのプレビューは、先の確定処理が完了しても消えない', async () => {
    let resolveGate: (allowed: boolean) => void = () => {};
    const onBeforeEventChange = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          resolveGate = resolve;
        }),
    );
    const { container, sink } = renderHarness({
      resources: [CRANE_1, CRANE_2],
      timelineDays: 1,
      events: [FIRST, SECOND],
      callbacks: { onBeforeEventChange },
    });
    mockAllRowRects(container, 1);
    const secondKey = `ev-second@${at(`${DAY0}T14:00`).toISOString()}`;

    // 1 件目を移動して離す（適用前フックの解決待ち）
    firePointerDown(
      getItemElement(container, 'ev-first', `${DAY0}T10:00`),
      dm(0, 10, 30),
      rowCenterY(0),
    );
    movePointer(dm(0, 12, 0), rowCenterY(0));
    releasePointer(dm(0, 12, 0), rowCenterY(0));
    expect(onBeforeEventChange).toHaveBeenCalledTimes(1);

    // 保留中に 2 件目のドラッグを始める
    firePointerDown(
      getItemElement(container, 'ev-second', `${DAY0}T14:00`),
      dm(0, 14, 30),
      rowCenterY(1),
    );
    movePointer(dm(0, 16, 0), rowCenterY(1));
    expect(sink.current?.state.dragPreview?.occurrenceKey).toBe(secondKey);

    // 1 件目の適用前フックが解決する（2 件目のドラッグは継続中）
    await act(async () => {
      resolveGate(true);
    });

    expect(sink.current?.api.getEvents()[0]).toMatchObject({ start: at(`${DAY0}T11:30`) });
    expect(sink.current?.state.dragPreview?.occurrenceKey).toBe(secondKey);
    pressEscape();
  });

  it('キーボード作成の適用前フックが保留中に始めたドラッグのプレビューは、作成の確定処理が完了しても消えない', async () => {
    let resolveGate: (allowed: boolean) => void = () => {};
    const onBeforeSelectRange = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          resolveGate = resolve;
        }),
    );
    const { container, sink } = renderHarness({
      resources: [CRANE_1, CRANE_2],
      timelineDays: 1,
      events: [SECOND],
      callbacks: { onBeforeSelectRange },
    });
    mockAllRowRects(container, 1);
    const secondKey = `ev-second@${at(`${DAY0}T14:00`).toISOString()}`;
    const craneOneRow = container.querySelectorAll('[data-koyomi="timeline-row"]')[0];
    if (craneOneRow === undefined) {
      throw new Error('crane-1 行が見つかりません');
    }

    fireEvent.keyDown(craneOneRow, { key: 'Enter' });
    expect(onBeforeSelectRange).toHaveBeenCalledTimes(1);

    firePointerDown(
      getItemElement(container, 'ev-second', `${DAY0}T14:00`),
      dm(0, 14, 30),
      rowCenterY(1),
    );
    movePointer(dm(0, 16, 0), rowCenterY(1));
    expect(sink.current?.state.dragPreview?.occurrenceKey).toBe(secondKey);

    await act(async () => {
      resolveGate(true);
    });

    expect(sink.current?.api.getEvents()).toHaveLength(2);
    expect(sink.current?.state.dragPreview?.occurrenceKey).toBe(secondKey);
    pressEscape();
  });
});

/** ポインタの識別情報（複数のポインタが同時に存在する場面の検証用）。 */
interface PointerIdentity {
  pointerId: number;
  isPrimary: boolean;
}

/** 最初に触れた指（主ポインタ）。 */
const FIRST_POINTER: PointerIdentity = { pointerId: 1, isPrimary: true };
/** 1 本目が触れている間に触れた 2 本目の指（主ポインタでない）。 */
const SECOND_POINTER: PointerIdentity = { pointerId: 2, isPrimary: false };

/**
 * ポインタの識別情報（`pointerId` / `isPrimary`）を持つポインタイベントを作る。
 * 他のヘルパと同じく `MouseEvent` を土台にする（`PointerEvent` の実装有無に依存しない）。
 */
function pointerEventOf(
  type: string,
  clientX: number,
  clientY: number,
  pointer: PointerIdentity,
): MouseEvent {
  const event = new MouseEvent(type, {
    clientX,
    clientY,
    button: 0,
    bubbles: true,
    cancelable: true,
  });
  Object.defineProperty(event, 'pointerId', { value: pointer.pointerId });
  Object.defineProperty(event, 'isPrimary', { value: pointer.isPrimary });
  // 指（タッチ）のポインタとして作る。機器の種類が空のイベントは合成イベントとみなされる
  Object.defineProperty(event, 'pointerType', { value: 'touch' });
  return event;
}

/** 識別情報付きのポインタイベントを document へディスパッチする（同期）。 */
function dispatchPointer(
  type: string,
  clientX: number,
  clientY: number,
  pointer: PointerIdentity,
): void {
  act(() => {
    document.dispatchEvent(pointerEventOf(type, clientX, clientY, pointer));
  });
}

/** 指定インデックスの行要素（`data-koyomi="timeline-row"`）を取得する。 */
function getRowElement(container: HTMLElement, index: number): HTMLElement {
  const row = container.querySelectorAll('[data-koyomi="timeline-row"]')[index];
  if (!(row instanceof HTMLElement)) {
    throw new Error(`インデックス ${index} の行が見つかりません`);
  }
  return row;
}

describe('useTimelineDrag - 複数のポインタ（マルチタッチ）', () => {
  it('主ポインタでない pointerdown では作成ドラッグが始まらない', () => {
    const onSelectRange = vi.fn();
    const { container, sink } = renderHarness({
      resources: [CRANE_1, CRANE_2],
      timelineDays: 1,
      callbacks: { onSelectRange },
    });
    mockAllRowRects(container, 1);
    const down = pointerEventOf('pointerdown', dm(0, 9, 0), rowCenterY(1), SECOND_POINTER);

    fireEvent(getRowElement(container, 1), down);
    dispatchPointer('pointermove', dm(0, 11, 0), rowCenterY(1), SECOND_POINTER);
    expect(sink.current?.api.getState().dragPreview).toBeNull();
    dispatchPointer('pointerup', dm(0, 11, 0), rowCenterY(1), SECOND_POINTER);

    expect(onSelectRange).not.toHaveBeenCalled();
    expect(sink.current?.api.getEvents()).toHaveLength(0);
    // 既定動作も抑止しない（ドラッグとして扱っていないため）
    expect(down.defaultPrevented).toBe(false);
  });

  it('主ポインタでない pointerdown では帯の移動もリサイズも始まらない', () => {
    const onEventChange = vi.fn();
    const event: CalendarEvent = {
      id: 'ev-second-finger',
      title: '荷揚げ',
      start: `${DAY0}T09:00`,
      end: `${DAY0}T10:00`,
      resourceId: 'crane-1',
    };
    const { container, sink } = renderHarness({
      resources: [CRANE_1, CRANE_2],
      timelineDays: 1,
      events: [event],
      callbacks: { onEventChange },
    });
    mockAllRowRects(container, 1);
    const itemEl = getItemElement(container, 'ev-second-finger', `${DAY0}T09:00`);
    const handleEl = itemEl.querySelector('[data-koyomi-resize-handle="end"]');
    if (handleEl === null) {
      throw new Error('リサイズハンドルが見つかりません');
    }

    fireEvent(itemEl, pointerEventOf('pointerdown', dm(0, 9, 30), rowCenterY(0), SECOND_POINTER));
    dispatchPointer('pointermove', dm(0, 11, 30), rowCenterY(1), SECOND_POINTER);
    dispatchPointer('pointerup', dm(0, 11, 30), rowCenterY(1), SECOND_POINTER);
    fireEvent(handleEl, pointerEventOf('pointerdown', dm(0, 10, 0), rowCenterY(0), SECOND_POINTER));
    dispatchPointer('pointermove', dm(0, 12, 0), rowCenterY(0), SECOND_POINTER);
    dispatchPointer('pointerup', dm(0, 12, 0), rowCenterY(0), SECOND_POINTER);

    expect(onEventChange).not.toHaveBeenCalled();
    expect(sink.current?.api.getEvents()[0]).toMatchObject({
      start: `${DAY0}T09:00`,
      end: `${DAY0}T10:00`,
      resourceId: 'crane-1',
    });
  });

  it('移動ドラッグ中に 2 本目の指が別の行に触れて離れても、ドラッグは続き、予定は作成されない', () => {
    const onEventChange = vi.fn();
    const event: CalendarEvent = {
      id: 'ev-held',
      title: '荷揚げ',
      start: `${DAY0}T09:00`,
      end: `${DAY0}T10:00`,
      resourceId: 'crane-1',
    };
    const { container, sink } = renderHarness({
      resources: [CRANE_1, CRANE_2],
      timelineDays: 1,
      events: [event],
      callbacks: { onEventChange },
    });
    mockAllRowRects(container, 1);

    fireEvent(
      getItemElement(container, 'ev-held', `${DAY0}T09:00`),
      pointerEventOf('pointerdown', dm(0, 9, 30), rowCenterY(0), FIRST_POINTER),
    );
    dispatchPointer('pointermove', dm(0, 10, 30), rowCenterY(0), FIRST_POINTER); // +1 時間

    // 2 本目の指が crane-2 行の空き領域に触れて、すぐ離れる
    fireEvent(
      getRowElement(container, 1),
      pointerEventOf('pointerdown', dm(0, 15, 0), rowCenterY(1), SECOND_POINTER),
    );
    dispatchPointer('pointerup', dm(0, 15, 0), rowCenterY(1), SECOND_POINTER);

    expect(sink.current?.api.getEvents()).toHaveLength(1);
    expect(onEventChange).not.toHaveBeenCalled();
    expect(sink.current?.api.getState().dragPreview?.kind).toBe('move');

    // 1 本目の指を離すと、その位置で移動が確定する
    dispatchPointer('pointerup', dm(0, 10, 30), rowCenterY(0), FIRST_POINTER);
    expect(onEventChange).toHaveBeenCalledTimes(1);
    expect(sink.current?.api.getEvents()[0]).toMatchObject({
      start: at(`${DAY0}T10:00`),
      end: at(`${DAY0}T11:00`),
      resourceId: 'crane-1',
    });
  });

  it('進行中のドラッグは、別のポインタの pointermove / pointercancel を無視する', () => {
    const onSelectRange = vi.fn();
    const { container, sink } = renderHarness({
      resources: [CRANE_1],
      timelineDays: 1,
      callbacks: { onSelectRange },
    });
    mockAllRowRects(container, 1);

    fireEvent(
      getRowElement(container, 0),
      pointerEventOf('pointerdown', dm(0, 9, 0), rowCenterY(0), FIRST_POINTER),
    );
    dispatchPointer('pointermove', dm(0, 10, 0), rowCenterY(0), FIRST_POINTER); // 9:00〜10:00
    dispatchPointer('pointermove', dm(0, 18, 0), rowCenterY(0), SECOND_POINTER);
    dispatchPointer('pointercancel', 0, 0, SECOND_POINTER);

    expect(sink.current?.api.getState().dragPreview?.range).toEqual({
      start: at(`${DAY0}T09:00`),
      end: at(`${DAY0}T10:00`),
    });
    dispatchPointer('pointerup', dm(0, 10, 0), rowCenterY(0), FIRST_POINTER);
    expect(onSelectRange).toHaveBeenCalledTimes(1);
  });
});

describe('useTimelineDrag - 書字方向が RTL の文書', () => {
  beforeEach(() => {
    document.documentElement.dir = 'rtl';
  });

  afterEach(() => {
    document.documentElement.removeAttribute('dir');
  });

  /**
   * RTL では帯が行の右端を時間軸の始点として配置される（0:00 が右端）。`dayIndex` 日目の
   * `hh:mm` が描画されている画面上の clientX を返す（行の幅は `timelineDays * 1440`px）。
   */
  function rtlX(timelineDays: number, dayIndex: number, hh: number, mm: number): number {
    return timelineDays * MINUTES_PER_DAY - dm(dayIndex, hh, mm);
  }

  describe('ポインタ操作', () => {
    it('行のドラッグは、画面上のその位置に描画されている時刻の範囲を選択する', () => {
      const onSelectRange = vi.fn();
      const { container } = renderHarness({
        resources: [CRANE_1],
        timelineDays: 1,
        callbacks: { onSelectRange },
      });
      mockAllRowRects(container, 1);

      firePointerDown(getRowElement(container, 0), rtlX(1, 0, 14, 0), rowCenterY(0));
      movePointer(rtlX(1, 0, 15, 0), rowCenterY(0)); // 画面上で左へ 60px
      releasePointer(rtlX(1, 0, 15, 0), rowCenterY(0));

      expect(onSelectRange).toHaveBeenCalledWith({
        range: { start: at(`${DAY0}T14:00`), end: at(`${DAY0}T15:00`) },
        allDay: false,
        resourceId: 'crane-1',
      });
    });

    it('クリック（移動なし）の作成は、押した位置に描画されている時刻から始まる', () => {
      const onSelectRange = vi.fn();
      const { container } = renderHarness({
        resources: [CRANE_1],
        timelineDays: 1,
        defaultEventMinutes: 60,
        callbacks: { onSelectRange },
      });
      mockAllRowRects(container, 1);

      firePointerDown(getRowElement(container, 0), rtlX(1, 0, 14, 0), rowCenterY(0));
      releasePointer(rtlX(1, 0, 14, 0), rowCenterY(0));

      expect(onSelectRange).toHaveBeenCalledWith({
        range: { start: at(`${DAY0}T14:00`), end: at(`${DAY0}T15:00`) },
        allDay: false,
        resourceId: 'crane-1',
      });
    });

    it('帯を画面上で左へドラッグすると、その距離の分だけ遅い時刻へ移動する', () => {
      const event: CalendarEvent = {
        id: 'ev-rtl-move',
        title: '荷揚げ',
        start: `${DAY0}T10:00`,
        end: `${DAY0}T11:00`,
        resourceId: 'crane-1',
      };
      const { container, sink } = renderHarness({
        resources: [CRANE_1],
        timelineDays: 1,
        events: [event],
      });
      mockAllRowRects(container, 1);

      firePointerDown(
        getItemElement(container, 'ev-rtl-move', `${DAY0}T10:00`),
        rtlX(1, 0, 10, 30),
        rowCenterY(0),
      );
      movePointer(rtlX(1, 0, 11, 30), rowCenterY(0)); // 画面上で左へ 60px
      expect(sink.current?.api.getState().dragPreview?.range).toEqual({
        start: at(`${DAY0}T11:00`),
        end: at(`${DAY0}T12:00`),
      });
      releasePointer(rtlX(1, 0, 11, 30), rowCenterY(0));

      expect(sink.current?.api.getEvents()[0]).toMatchObject({
        start: at(`${DAY0}T11:00`),
        end: at(`${DAY0}T12:00`),
      });
    });

    it('終了側のハンドルを画面上で左へドラッグすると、終了時刻が遅くなる', () => {
      const event: CalendarEvent = {
        id: 'ev-rtl-resize-end',
        title: '荷揚げ',
        start: `${DAY0}T09:00`,
        end: `${DAY0}T10:00`,
        resourceId: 'crane-1',
      };
      const { container, sink } = renderHarness({
        resources: [CRANE_1],
        timelineDays: 1,
        events: [event],
      });
      mockAllRowRects(container, 1);
      const handleEl = getItemElement(
        container,
        'ev-rtl-resize-end',
        `${DAY0}T09:00`,
      ).querySelector('[data-koyomi-resize-handle="end"]');
      if (handleEl === null) {
        throw new Error('リサイズハンドルが見つかりません');
      }

      firePointerDown(handleEl, rtlX(1, 0, 10, 0), rowCenterY(0));
      movePointer(rtlX(1, 0, 11, 0), rowCenterY(0));
      releasePointer(rtlX(1, 0, 11, 0), rowCenterY(0));

      expect(sink.current?.api.getEvents()[0]).toMatchObject({
        start: at(`${DAY0}T09:00`),
        end: at(`${DAY0}T11:00`),
      });
    });

    it('開始側のハンドルを画面上で右へドラッグすると、開始時刻が早くなる', () => {
      const event: CalendarEvent = {
        id: 'ev-rtl-resize-start',
        title: '荷揚げ',
        start: `${DAY0}T09:00`,
        end: `${DAY0}T10:00`,
        resourceId: 'crane-1',
      };
      const { container, sink } = renderHarness({
        resources: [CRANE_1],
        timelineDays: 1,
        events: [event],
      });
      mockAllRowRects(container, 1);
      const handleEl = getItemElement(
        container,
        'ev-rtl-resize-start',
        `${DAY0}T09:00`,
      ).querySelector('[data-koyomi-resize-handle="start"]');
      if (handleEl === null) {
        throw new Error('リサイズハンドルが見つかりません');
      }

      firePointerDown(handleEl, rtlX(1, 0, 9, 0), rowCenterY(0));
      movePointer(rtlX(1, 0, 8, 0), rowCenterY(0)); // 画面上で右へ 60px
      releasePointer(rtlX(1, 0, 8, 0), rowCenterY(0));

      expect(sink.current?.api.getEvents()[0]).toMatchObject({
        start: at(`${DAY0}T08:00`),
        end: at(`${DAY0}T10:00`),
      });
    });

    it('終日の帯を画面上で左隣の日へドラッグすると、翌日へ移動する', () => {
      const event: CalendarEvent = {
        id: 'ev-rtl-allday',
        title: '定期点検',
        start: DAY0,
        end: DAY1,
        allDay: true,
        resourceId: 'crane-1',
      };
      const { container, sink } = renderHarness({
        resources: [CRANE_1],
        timelineDays: 2,
        events: [event],
      });
      mockAllRowRects(container, 2);
      const itemEl = container.querySelector('[data-koyomi="timeline-item"][data-all-day="true"]');
      if (itemEl === null) {
        throw new Error('終日の帯が見つかりません');
      }

      firePointerDown(itemEl, rtlX(2, 0, 10, 0), rowCenterY(0)); // 1 日目（画面上の右半分）
      movePointer(rtlX(2, 1, 10, 0), rowCenterY(0)); // 2 日目（画面上の左半分）
      releasePointer(rtlX(2, 1, 10, 0), rowCenterY(0));

      expect(sink.current?.api.getEvents()[0]).toMatchObject({
        allDay: true,
        start: DAY1,
        end: '2026-07-17',
      });
    });

    it('書字方向はドラッグ開始時に読み取り、pointermove のたびには算出スタイルを読まない', () => {
      const { container, sink } = renderHarness({ resources: [CRANE_1], timelineDays: 1 });
      mockAllRowRects(container, 1);

      firePointerDown(getRowElement(container, 0), rtlX(1, 0, 14, 0), rowCenterY(0));
      const getComputedStyleSpy = vi.spyOn(window, 'getComputedStyle');
      movePointer(rtlX(1, 0, 14, 30), rowCenterY(0));
      movePointer(rtlX(1, 0, 15, 0), rowCenterY(0));
      const callsDuringMoves = getComputedStyleSpy.mock.calls.length;
      getComputedStyleSpy.mockRestore();

      expect(callsDuringMoves).toBe(0);
      expect(sink.current?.api.getState().dragPreview?.range).toEqual({
        start: at(`${DAY0}T14:00`),
        end: at(`${DAY0}T15:00`),
      });
      releasePointer(rtlX(1, 0, 15, 0), rowCenterY(0));
    });
  });

  describe('キーボード操作', () => {
    it('← は遅い時刻へ、→ は早い時刻へ移動する（時間軸が右から左へ進むため）', async () => {
      const event: CalendarEvent = {
        id: 'ev-rtl-arrow',
        title: '荷揚げ',
        start: `${DAY0}T10:00`,
        end: `${DAY0}T11:00`,
        resourceId: 'crane-1',
      };
      const { container, sink } = renderHarness({
        resources: [CRANE_1],
        timelineDays: 1,
        events: [event],
      });

      await act(async () => {
        fireEvent.keyDown(getItemElement(container, 'ev-rtl-arrow', `${DAY0}T10:00`), {
          key: 'ArrowLeft',
        });
      });
      expect(sink.current?.api.getEvents()[0]).toMatchObject({
        start: at(`${DAY0}T10:15`),
        end: at(`${DAY0}T11:15`),
      });

      await act(async () => {
        fireEvent.keyDown(getItemElement(container, 'ev-rtl-arrow', `${DAY0}T10:15`), {
          key: 'ArrowRight',
        });
      });
      await act(async () => {
        fireEvent.keyDown(getItemElement(container, 'ev-rtl-arrow', `${DAY0}T10:00`), {
          key: 'ArrowRight',
        });
      });
      expect(sink.current?.api.getEvents()[0]).toMatchObject({
        start: at(`${DAY0}T09:45`),
        end: at(`${DAY0}T10:45`),
      });
    });

    it('Shift+← は終了時刻を遅らせ、Shift+→ は終了時刻を早める（終了端は画面上の左側）', async () => {
      const event: CalendarEvent = {
        id: 'ev-rtl-shift',
        title: '荷揚げ',
        start: `${DAY0}T10:00`,
        end: `${DAY0}T11:00`,
        resourceId: 'crane-1',
      };
      const { container, sink } = renderHarness({
        resources: [CRANE_1],
        timelineDays: 1,
        events: [event],
      });
      const itemEl = getItemElement(container, 'ev-rtl-shift', `${DAY0}T10:00`);

      await act(async () => {
        fireEvent.keyDown(itemEl, { key: 'ArrowLeft', shiftKey: true });
      });
      expect(sink.current?.api.getEvents()[0]).toMatchObject({
        start: at(`${DAY0}T10:00`),
        end: at(`${DAY0}T11:15`),
      });

      await act(async () => {
        fireEvent.keyDown(getItemElement(container, 'ev-rtl-shift', `${DAY0}T10:00`), {
          key: 'ArrowRight',
          shiftKey: true,
        });
      });
      await act(async () => {
        fireEvent.keyDown(getItemElement(container, 'ev-rtl-shift', `${DAY0}T10:00`), {
          key: 'ArrowRight',
          shiftKey: true,
        });
      });
      expect(sink.current?.api.getEvents()[0]).toMatchObject({
        start: at(`${DAY0}T10:00`),
        end: at(`${DAY0}T10:45`),
      });
    });

    it('終日の帯の ← は翌日への移動になる', async () => {
      const event: CalendarEvent = {
        id: 'ev-rtl-allday-arrow',
        title: '定期点検',
        start: DAY0,
        end: DAY1,
        allDay: true,
        resourceId: 'crane-1',
      };
      const { container, sink } = renderHarness({
        resources: [CRANE_1],
        timelineDays: 2,
        events: [event],
      });
      const itemEl = container.querySelector('[data-koyomi="timeline-item"][data-all-day="true"]');
      if (itemEl === null) {
        throw new Error('終日の帯が見つかりません');
      }

      await act(async () => {
        fireEvent.keyDown(itemEl, { key: 'ArrowLeft' });
      });

      expect(sink.current?.api.getEvents()[0]).toMatchObject({ start: DAY1, end: '2026-07-17' });
    });

    it('↑ / ↓ の行移動は書字方向に依存しない', async () => {
      const event: CalendarEvent = {
        id: 'ev-rtl-rows',
        title: '荷揚げ',
        start: `${DAY0}T10:00`,
        end: `${DAY0}T11:00`,
        resourceId: 'crane-1',
      };
      const { container, sink } = renderHarness({
        resources: [CRANE_1, CRANE_2],
        timelineDays: 1,
        events: [event],
      });

      await act(async () => {
        fireEvent.keyDown(getItemElement(container, 'ev-rtl-rows', `${DAY0}T10:00`), {
          key: 'ArrowDown',
        });
      });

      expect(sink.current?.api.getEvents()[0]).toMatchObject({ resourceId: 'crane-2' });
    });
  });
});

describe('useTimelineDrag - ポインタを止めたままタイムラインがスクロールした場合', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** `requestAnimationFrame` を差し替え、予約されたフレームを 1 つずつ手動で実行できるようにする。 */
  function stubAnimationFrames(): { runFrame: () => void } {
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
        act(() => {
          for (const [id, callback] of frames) {
            frames.delete(id);
            callback(0);
            return;
          }
        });
      },
    };
  }

  /**
   * スクロールコンテナ（`timeline-body`）を幅 600px の窓にし、行の矩形がスクロール位置の
   * 分だけ左へずれるようにする（行の幅は 1440px = 1 分 1px のまま）。
   */
  function mockScrollableBody(container: HTMLElement): HTMLElement {
    const body = container.querySelector('[data-koyomi="timeline-body"]');
    if (!(body instanceof HTMLElement)) {
      throw new Error('タイムライン本体の要素が見つかりません');
    }
    vi.spyOn(body, 'getBoundingClientRect').mockReturnValue(
      DOMRect.fromRect({ x: 0, y: 0, width: 600, height: 2 * ROW_HEIGHT }),
    );
    container.querySelectorAll('[data-koyomi="timeline-row"]').forEach((element, index) => {
      vi.spyOn(element, 'getBoundingClientRect').mockImplementation(() =>
        DOMRect.fromRect({
          x: -body.scrollLeft,
          y: index * ROW_HEIGHT,
          width: MINUTES_PER_DAY,
          height: ROW_HEIGHT,
        }),
      );
    });
    return body;
  }

  /** ホイールやトラックパッドによるスクロールを再現する（位置を変えて scroll イベントを発火する）。 */
  function scrollBodyTo(body: HTMLElement, scrollLeft: number): void {
    act(() => {
      body.scrollLeft = scrollLeft;
      body.dispatchEvent(new Event('scroll'));
    });
  }

  it('オートスクロールでタイムラインが動くと、プレビューはポインタ直下の時刻へ追従し、離した結果と一致する', () => {
    const frames = stubAnimationFrames();
    const onSelectRange = vi.fn();
    const { container, sink } = renderHarness({
      resources: [CRANE_1],
      timelineDays: 1,
      callbacks: { onSelectRange },
    });
    const body = mockScrollableBody(container);

    firePointerDown(getRowElement(container, 0), 300, rowCenterY(0)); // 05:00
    movePointer(596, rowCenterY(0)); // コンテナ右端（600）の手前で止める
    expect(sink.current?.api.getState().dragPreview?.range).toEqual({
      start: at(`${DAY0}T05:00`),
      end: at(`${DAY0}T10:00`),
    });

    // ポインタは動かさず、オートスクロールだけが 9 フレーム進む（1 フレームあたり約 13.3px）
    for (let frame = 0; frame < 9; frame += 1) {
      frames.runFrame();
    }
    expect(body.scrollLeft).toBeCloseTo(120);

    // ポインタ（x=596）の直下は 716 分 → 12:00 にスナップ
    const shown = sink.current?.api.getState().dragPreview?.range;
    expect(shown).toEqual({ start: at(`${DAY0}T05:00`), end: at(`${DAY0}T12:00`) });

    releasePointer(596, rowCenterY(0));
    expect(onSelectRange).toHaveBeenCalledWith({
      range: shown,
      allDay: false,
      resourceId: 'crane-1',
    });
  });

  it('ドラッグ中にホイール等でタイムラインがスクロールされると、最後のポインタ位置からプレビューを計算し直す', () => {
    const event: CalendarEvent = {
      id: 'ev-wheel',
      title: '荷揚げ',
      start: `${DAY0}T05:00`,
      end: `${DAY0}T06:00`,
      resourceId: 'crane-1',
    };
    const { container, sink } = renderHarness({
      resources: [CRANE_1],
      timelineDays: 1,
      events: [event],
    });
    const body = mockScrollableBody(container);

    firePointerDown(getItemElement(container, 'ev-wheel', `${DAY0}T05:00`), 330, rowCenterY(0));
    movePointer(360, rowCenterY(0)); // +30 分（端から離れているためオートスクロールはしない）
    scrollBodyTo(body, 120);

    // ポインタ直下は 480 分。掴んだ位置（5:30）との差 +2 時間 30 分
    const shown = sink.current?.api.getState().dragPreview?.range;
    expect(shown).toEqual({ start: at(`${DAY0}T07:30`), end: at(`${DAY0}T08:30`) });

    releasePointer(360, rowCenterY(0));
    expect(sink.current?.api.getEvents()[0]).toMatchObject({
      start: at(`${DAY0}T07:30`),
      end: at(`${DAY0}T08:30`),
    });
  });

  it('帯を押しただけでポインタを動かしていない間のスクロールでは、移動にならない', () => {
    const onEventChange = vi.fn();
    const event: CalendarEvent = {
      id: 'ev-pressed',
      title: '荷揚げ',
      start: `${DAY0}T05:00`,
      end: `${DAY0}T06:00`,
      resourceId: 'crane-1',
    };
    const { container, sink } = renderHarness({
      resources: [CRANE_1],
      timelineDays: 1,
      events: [event],
      callbacks: { onEventChange },
    });
    const body = mockScrollableBody(container);

    firePointerDown(getItemElement(container, 'ev-pressed', `${DAY0}T05:00`), 330, rowCenterY(0));
    scrollBodyTo(body, 120);

    expect(sink.current?.api.getState().dragPreview).toBeNull();
    releasePointer(330, rowCenterY(0));
    expect(onEventChange).not.toHaveBeenCalled();
  });
});
