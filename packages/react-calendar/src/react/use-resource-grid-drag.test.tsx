/**
 * use-resource-grid-drag.ts のテスト。
 *
 * `ResourceView` を `CalendarProvider` 配下で描画し、実際の DOM に対する
 * pointerdown → pointermove → pointerup / keydown のディスパッチを通じて
 * フックの挙動を検証する（`resource-view.test.tsx` と同じハーネス流儀）。
 *
 * 列（`data-koyomi="resource-column"`）の `getBoundingClientRect` をモックし、
 * 列の幅 100px・高さ 1440px（= 1 分 1px）として、clientX で列、clientY で
 * 日内の分を指定できるようにする（`use-time-grid-drag.test.tsx` の手法を踏襲）。
 */
import { act, fireEvent, render, renderHook } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from 'vitest';
import { parseDateValue } from '../core/timezone';
import type {
  BusinessHoursRule,
  CalendarEvent,
  CalendarResource,
  EventOccurrence,
  RecurringEditScope,
} from '../core/types';
import { ResourceView } from './components/resource-view';
import { CalendarProvider } from './context';
import type { CalendarInteractionCallbacks, UseCalendarResult } from './types';
import { useCalendar } from './use-calendar';
import { useResourceGridDrag } from './use-resource-grid-drag';

// jsdom はこの環境で document.elementFromPoint を実装していない（typeof が 'undefined'）。
// フック側は未実装環境で安全に「領域外」と判定するが、変換ドラッグのテストでは
// vi.spyOn の対象として存在している必要があるため、ダミーを生やしてから spy でモックする
// （`use-time-grid-drag.test.tsx` と同じ手法）。
if (typeof document.elementFromPoint !== 'function') {
  document.elementFromPoint = () => null;
}

/** 表示タイムゾーン。 */
const TOKYO = 'Asia/Tokyo';
/** テスト用の固定「現在時刻」。Asia/Tokyo で 2026-07-15（水） 10:00。 */
const NOW = new Date('2026-07-15T01:00:00Z');
/** リソースビューの表示日（NOW の属する日）。 */
const DAY = '2026-07-15';
/** DAY の前日（日をまたぐオカレンスの検証用）。 */
const PREV_DAY = '2026-07-14';
/** DAY の翌日（日をまたぐオカレンスの検証用）。 */
const NEXT_DAY = '2026-07-16';

/** 東京タイムゾーンの現地時刻 `'YYYY-MM-DDTHH:mm'` から絶対時刻を作るテストヘルパ。 */
function at(isoLocal: string): Date {
  return parseDateValue(isoLocal, TOKYO, false);
}

/** events 未指定時に毎レンダー同じ参照を渡し、useCalendar の開発時警告を避ける。 */
const EMPTY_EVENTS: readonly CalendarEvent[] = [];

/** 2 リソース分の固定フィクスチャ。 */
const ROOM_A: CalendarResource = { id: 'room-a', title: '会議室A' };
const ROOM_B: CalendarResource = { id: 'room-b', title: '会議室B' };
const ROOM_C: CalendarResource = { id: 'room-c', title: '会議室C' };

/** 列の幅（px）。列ごとに重ならない範囲を割り当てる。 */
const COLUMN_WIDTH = 100;
/** 列の高さ（px）。1440px = 24h とし、clientY(px) がそのまま「日内の分」になるようにする。 */
const COLUMN_HEIGHT = 1440;

/** テスト用ハーネスの props。 */
interface HarnessProps {
  events?: readonly CalendarEvent[];
  resources?: readonly CalendarResource[];
  unassignedLane?: 'auto' | 'always';
  callbacks?: CalendarInteractionCallbacks;
  snapMinutes?: number;
  defaultEventMinutes?: number;
  slotMinTime?: string;
  slotMaxTime?: string;
  eventOverlap?: boolean;
  eventConstraint?: 'businessHours' | readonly BusinessHoursRule[];
  businessHours?: readonly BusinessHoursRule[];
  resourceViewDays?: number;
  sink?: { current: UseCalendarResult | null };
}

/** `ResourceView` を `CalendarProvider` 配下で描画するテスト用ハーネス。 */
function Harness(props: HarnessProps): ReactElement {
  const calendar = useCalendar({
    timeZone: TOKYO,
    now: () => NOW,
    initialDate: NOW,
    initialView: 'resource',
    events: props.events ?? EMPTY_EVENTS,
    resources: props.resources ?? EMPTY_EVENTS,
    unassignedLane: props.unassignedLane ?? 'auto',
    ...(props.snapMinutes !== undefined ? { snapMinutes: props.snapMinutes } : {}),
    ...(props.defaultEventMinutes !== undefined
      ? { defaultEventMinutes: props.defaultEventMinutes }
      : {}),
    ...(props.slotMinTime !== undefined ? { slotMinTime: props.slotMinTime } : {}),
    ...(props.slotMaxTime !== undefined ? { slotMaxTime: props.slotMaxTime } : {}),
    ...(props.eventOverlap !== undefined ? { eventOverlap: props.eventOverlap } : {}),
    ...(props.eventConstraint !== undefined ? { eventConstraint: props.eventConstraint } : {}),
    ...(props.businessHours !== undefined ? { businessHours: props.businessHours } : {}),
    ...(props.resourceViewDays !== undefined ? { resourceViewDays: props.resourceViewDays } : {}),
  });
  if (props.sink) {
    props.sink.current = calendar;
  }
  return (
    <CalendarProvider value={calendar} callbacks={props.callbacks ?? {}}>
      <ResourceView />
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

/** 列（`resource-column`）の `getBoundingClientRect` を固定矩形にモックする（DOM 順 = 列順）。 */
function mockAllColumnRects(container: HTMLElement): void {
  const columns = container.querySelectorAll('[data-koyomi="resource-column"]');
  columns.forEach((element, index) => {
    vi.spyOn(element as HTMLElement, 'getBoundingClientRect').mockReturnValue(
      DOMRect.fromRect({
        x: index * COLUMN_WIDTH,
        y: 0,
        width: COLUMN_WIDTH,
        height: COLUMN_HEIGHT,
      }),
    );
  });
}

/** 指定インデックスの列の中心 clientX を返す。 */
function columnCenterX(index: number): number {
  return index * COLUMN_WIDTH + COLUMN_WIDTH / 2;
}

/** オカレンスキー（`${eventId}@${開始時刻の ISO 文字列}`）から要素を取得する。 */
function getEventElement(container: HTMLElement, eventId: string, startIso: string): HTMLElement {
  const key = `${eventId}@${at(startIso).toISOString()}`;
  const element = container.querySelector(`[data-koyomi-occurrence="${key}"]`);
  if (element === null) {
    throw new Error(`イベント要素が見つかりません: ${key}`);
  }
  return element as HTMLElement;
}

/**
 * React 要素への pointerdown ディスパッチ。
 * jsdom は `PointerEvent` 未実装のため、`MouseEvent` を `'pointerdown'` として
 * 明示的に生成しディスパッチする（`use-time-grid-drag.test.tsx` と同じ手法）。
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

/**
 * テスト用の終日行のセル要素（`data-koyomi="resource-allday-cell"`）を作る。
 * `document.elementFromPoint` のモック戻り値として使う。DOM に接続しなくても
 * `Element#closest` は自身の祖先チェーンだけを辿るため機能する
 * （`use-time-grid-drag.test.tsx` の `makeAlldayCellElement` と同じ手法）。
 */
function makeResourceAlldayCellElement(): HTMLElement {
  const element = document.createElement('div');
  element.setAttribute('data-koyomi', 'resource-allday-cell');
  return element;
}

/** 指定インデックスの列要素（`data-koyomi="resource-column"`）を取得する。 */
function getColumnElement(container: HTMLElement, index: number): HTMLElement {
  const column = container.querySelectorAll('[data-koyomi="resource-column"]')[index];
  if (column === undefined) {
    throw new Error(`インデックス ${index} の列が見つかりません`);
  }
  // テストヘルパの絞り込み: querySelectorAll の戻り値は Element のため HTMLElement へ絞る
  if (!(column instanceof HTMLElement)) {
    throw new Error('列要素が HTMLElement ではありません');
  }
  return column;
}

describe('useResourceGridDrag - 作成', () => {
  it('空き領域のクリック（移動なし）で defaultEventMinutes 分の長さの既定作成に選択列の resourceId が付く', () => {
    const { container, sink } = renderHarness({
      resources: [ROOM_A, ROOM_B],
      defaultEventMinutes: 45,
    });
    mockAllColumnRects(container);
    const columns = container.querySelectorAll('[data-koyomi="resource-column"]');
    const roomBColumn = columns[1];
    if (roomBColumn === undefined) {
      throw new Error('room-b 列が見つかりません');
    }
    const x = columnCenterX(1);

    firePointerDown(roomBColumn, x, 600); // 10:00
    releasePointer(x, 600); // 移動なし → クリック扱い

    const events = sink.current?.api.getEvents() ?? [];
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      start: at(`${DAY}T10:00`),
      end: at(`${DAY}T10:45`),
      resourceId: 'room-b',
    });
  });

  it('onSelectRange 省略時は onEventCreate が作成イベント・changes・selection 付きで呼ばれる', () => {
    const onEventCreate = vi.fn();
    const { container, sink } = renderHarness({
      resources: [ROOM_A, ROOM_B],
      defaultEventMinutes: 45,
      callbacks: { onEventCreate },
    });
    mockAllColumnRects(container);
    const columns = container.querySelectorAll('[data-koyomi="resource-column"]');
    const roomBColumn = columns[1];
    if (roomBColumn === undefined) {
      throw new Error('room-b 列が見つかりません');
    }
    const x = columnCenterX(1);

    firePointerDown(roomBColumn, x, 600); // 10:00
    releasePointer(x, 600); // 移動なし → クリック扱い

    const events = sink.current?.api.getEvents() ?? [];
    expect(events).toHaveLength(1);
    expect(onEventCreate).toHaveBeenCalledWith({
      event: events[0],
      changes: [{ after: events[0], index: 0 }],
      selection: {
        range: { start: at(`${DAY}T10:00`), end: at(`${DAY}T10:45`) },
        allDay: false,
        resourceId: 'room-b',
      },
    });
  });

  it('onSelectRange 指定時は onEventCreate が呼ばれない（既定即時作成自体が行われないため）', () => {
    const onSelectRange = vi.fn();
    const onEventCreate = vi.fn();
    const { container, sink } = renderHarness({
      resources: [ROOM_A, ROOM_B],
      callbacks: { onSelectRange, onEventCreate },
    });
    mockAllColumnRects(container);
    const roomAColumn = container.querySelectorAll('[data-koyomi="resource-column"]')[0];
    if (roomAColumn === undefined) {
      throw new Error('room-a 列が見つかりません');
    }
    const x = columnCenterX(0);

    firePointerDown(roomAColumn, x, 600); // 10:00
    movePointer(x, 690); // 11:30
    releasePointer(x, 690);

    expect(onSelectRange).toHaveBeenCalledTimes(1);
    expect(onEventCreate).not.toHaveBeenCalled();
    expect(sink.current?.api.getEvents()).toHaveLength(0);
  });

  it('onSelectRange 指定時は選択列の resourceId 付きの RangeSelection で呼ばれ、既定作成は行われない', () => {
    const onSelectRange = vi.fn();
    const { container, sink } = renderHarness({
      resources: [ROOM_A, ROOM_B],
      callbacks: { onSelectRange },
    });
    mockAllColumnRects(container);
    const roomAColumn = container.querySelectorAll('[data-koyomi="resource-column"]')[0];
    if (roomAColumn === undefined) {
      throw new Error('room-a 列が見つかりません');
    }
    const x = columnCenterX(0);

    firePointerDown(roomAColumn, x, 600); // 10:00
    movePointer(x, 690); // 11:30
    releasePointer(x, 690);

    expect(onSelectRange).toHaveBeenCalledWith({
      range: { start: at(`${DAY}T10:00`), end: at(`${DAY}T11:30`) },
      allDay: false,
      resourceId: 'room-a',
    });
    expect(sink.current?.api.getEvents()).toHaveLength(0);
  });

  it('終日セルのクリックで allDay: true・当日 1 日・選択列の resourceId 付きのイベントが作成される', () => {
    const { container, sink } = renderHarness({ resources: [ROOM_A, ROOM_B] });
    const allDayCells = container.querySelectorAll('[data-koyomi="resource-allday-cell"]');
    const roomBCell = allDayCells[1];
    if (roomBCell === undefined) {
      throw new Error('room-b の終日セルが見つかりません');
    }

    fireEvent.click(roomBCell);

    const events = sink.current?.api.getEvents() ?? [];
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      allDay: true,
      start: at(`${DAY}T00:00`),
      end: at('2026-07-16T00:00'),
      resourceId: 'room-b',
    });
  });

  it('終日セルはフォーカス可能で、Enter を押すと allDay: true・当日 1 日・選択列の resourceId 付きのイベントが作成される', () => {
    const { container, sink } = renderHarness({ resources: [ROOM_A, ROOM_B] });
    const allDayCells = container.querySelectorAll('[data-koyomi="resource-allday-cell"]');
    const roomBCell = allDayCells[1];
    if (roomBCell === undefined) {
      throw new Error('room-b の終日セルが見つかりません');
    }
    expect(roomBCell).toHaveAttribute('tabindex', '0');

    fireEvent.keyDown(roomBCell, { key: 'Enter' });

    const events = sink.current?.api.getEvents() ?? [];
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      allDay: true,
      start: at(`${DAY}T00:00`),
      end: at('2026-07-16T00:00'),
      resourceId: 'room-b',
    });
  });

  it('終日セルで Space キーを押しても同様にイベントが作成される', () => {
    const { container, sink } = renderHarness({ resources: [ROOM_A, ROOM_B] });
    const allDayCells = container.querySelectorAll('[data-koyomi="resource-allday-cell"]');
    const roomBCell = allDayCells[1];
    if (roomBCell === undefined) {
      throw new Error('room-b の終日セルが見つかりません');
    }

    fireEvent.keyDown(roomBCell, { key: ' ' });

    const events = sink.current?.api.getEvents() ?? [];
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      allDay: true,
      start: at(`${DAY}T00:00`),
      end: at('2026-07-16T00:00'),
      resourceId: 'room-b',
    });
  });

  it('終日アイテムのボタンで Enter を押しても、セル（終日セル）の作成は二重発火しない', () => {
    const event: CalendarEvent = {
      id: 'ev-allday-keep',
      title: '休暇',
      start: DAY,
      end: NEXT_DAY,
      allDay: true,
      resourceId: 'room-a',
    };
    const onEventClick = vi.fn();
    const { container, sink } = renderHarness({
      resources: [ROOM_A, ROOM_B],
      events: [event],
      callbacks: { onEventClick },
    });
    const allDayItemEl = container.querySelector('[data-koyomi="allday-event"]');
    if (allDayItemEl === null) {
      throw new Error('終日アイテムが見つかりません');
    }

    fireEvent.keyDown(allDayItemEl, { key: 'Enter' });

    expect(onEventClick).toHaveBeenCalledTimes(1);
    // セル側の作成が二重発火していれば room-a に当日分の新規イベントが増える
    expect(sink.current?.api.getEvents()).toHaveLength(1);
  });
});

describe('useResourceGridDrag - 移動・リサイズ', () => {
  it('イベントドラッグで列をまたぐと時間と resourceId の変更が 1 回の updateEvent に合成され、onEventChange にも resourceId が入る', () => {
    const onEventChange = vi.fn();
    const event: CalendarEvent = {
      id: 'ev-move',
      title: '会議',
      start: `${DAY}T10:00`,
      end: `${DAY}T11:00`,
      resourceId: 'room-a',
    };
    const { container, sink } = renderHarness({
      resources: [ROOM_A, ROOM_B],
      events: [event],
      callbacks: { onEventChange },
    });
    mockAllColumnRects(container);
    const eventEl = getEventElement(container, 'ev-move', `${DAY}T10:00`);
    if (sink.current === null) {
      throw new Error('sink が設定されていません');
    }
    const updateEventSpy = vi.spyOn(sink.current.api, 'updateEvent');

    firePointerDown(eventEl, columnCenterX(0), 600); // room-a 列 10:00 を掴む
    movePointer(columnCenterX(1), 660); // room-b 列 11:00 へ（+1h）
    releasePointer(columnCenterX(1), 660);

    expect(updateEventSpy).toHaveBeenCalledTimes(1);
    expect(updateEventSpy).toHaveBeenCalledWith(
      'ev-move',
      { start: at(`${DAY}T11:00`), end: at(`${DAY}T12:00`), resourceId: 'room-b' },
      undefined,
    );
    const events = sink.current.api.getEvents();
    expect(events[0]).toMatchObject({
      resourceId: 'room-b',
      start: at(`${DAY}T11:00`),
      end: at(`${DAY}T12:00`),
    });
    expect(onEventChange).toHaveBeenCalledWith({
      occurrence: expect.objectContaining({ eventId: 'ev-move' }),
      newRange: { start: at(`${DAY}T11:00`), end: at(`${DAY}T12:00`) },
      allDay: false,
      scope: null,
      resourceId: 'room-b',
      // 単発イベントの移動では、変更前（event）・変更後（events[0]）の
      // before/after が 1 件のみ含まれる
      changes: [{ before: event, after: events[0], index: 0 }],
    });
  });

  it('未割り当て列へドロップすると resourceId がパッチで削除される（イベントから resourceId が消える）', () => {
    const event: CalendarEvent = {
      id: 'ev-unassign',
      title: '会議',
      start: `${DAY}T09:00`,
      end: `${DAY}T10:00`,
      resourceId: 'room-a',
    };
    const { container, sink } = renderHarness({
      resources: [ROOM_A],
      unassignedLane: 'always',
      events: [event],
    });
    mockAllColumnRects(container);
    const eventEl = getEventElement(container, 'ev-unassign', `${DAY}T09:00`);

    firePointerDown(eventEl, columnCenterX(0), 540); // room-a 列 9:00
    movePointer(columnCenterX(1), 540); // 未割り当て列（時間は変えない）
    releasePointer(columnCenterX(1), 540);

    const events = sink.current?.api.getEvents() ?? [];
    expect(events).toHaveLength(1);
    expect(events[0]).not.toHaveProperty('resourceId');
    expect(events[0]).toMatchObject({ start: at(`${DAY}T09:00`), end: at(`${DAY}T10:00`) });
  });

  it('リサイズは時間のみ変更し、ポインタが別列に入っても resourceId は不変', () => {
    const event: CalendarEvent = {
      id: 'ev-resize',
      title: '会議',
      start: `${DAY}T10:00`,
      end: `${DAY}T11:00`,
      resourceId: 'room-a',
    };
    const { container, sink } = renderHarness({ resources: [ROOM_A, ROOM_B], events: [event] });
    mockAllColumnRects(container);
    const eventEl = getEventElement(container, 'ev-resize', `${DAY}T10:00`);
    const handleEl = eventEl.querySelector('[data-koyomi-resize-handle="end"]');
    if (handleEl === null) {
      throw new Error('リサイズハンドルが見つかりません');
    }

    firePointerDown(handleEl, columnCenterX(0), 660); // room-a 列 11:00（終了端）
    movePointer(columnCenterX(1), 720); // room-b 列 12:00 へ（列は無視される）
    releasePointer(columnCenterX(1), 720);

    const events = sink.current?.api.getEvents() ?? [];
    expect(events[0]).toMatchObject({
      start: at(`${DAY}T10:00`),
      end: at(`${DAY}T12:00`),
      resourceId: 'room-a',
    });
  });

  it('editable: false のイベントはドラッグを開始しない（変更されない）', () => {
    const event: CalendarEvent = {
      id: 'ev-locked',
      title: '固定',
      start: `${DAY}T10:00`,
      end: `${DAY}T11:00`,
      resourceId: 'room-a',
      editable: false,
    };
    const { container, sink } = renderHarness({ resources: [ROOM_A, ROOM_B], events: [event] });
    mockAllColumnRects(container);
    const eventEl = getEventElement(container, 'ev-locked', `${DAY}T10:00`);

    firePointerDown(eventEl, columnCenterX(0), 600);
    movePointer(columnCenterX(1), 720);
    releasePointer(columnCenterX(1), 720);

    const events = sink.current?.api.getEvents() ?? [];
    // 変更されていないため、ソースイベントの start/end は元の文字列のまま
    expect(events[0]).toMatchObject({
      start: `${DAY}T10:00`,
      end: `${DAY}T11:00`,
      resourceId: 'room-a',
    });
    expect(sink.current?.state.dragPreview).toBeNull();
  });
});

describe('useResourceGridDrag - 複数リソース割当（resourceIds）', () => {
  /** 指定レーンの列内にあるオカレンス要素を取得する（複数レーンに同一オカレンスが表示されるため）。 */
  function getEventElementInLane(
    container: HTMLElement,
    laneKey: string,
    eventId: string,
    startIso: string,
  ): HTMLElement {
    const key = `${eventId}@${at(startIso).toISOString()}`;
    const element = container.querySelector(
      `[data-koyomi="resource-column"][data-koyomi-resource="${laneKey}"] [data-koyomi-occurrence="${key}"]`,
    );
    if (element === null) {
      throw new Error(`レーン ${laneKey} 内にイベント要素が見つかりません: ${key}`);
    }
    return element as HTMLElement;
  }

  it('ドラッグしたレーンの割当だけが移動先に変わり、他のレーンの割当は保持される', () => {
    const event: CalendarEvent = {
      id: 'ev-multi',
      title: '全体会議',
      start: `${DAY}T10:00`,
      end: `${DAY}T11:00`,
      resourceIds: ['room-a', 'room-c'],
    };
    const { container, sink } = renderHarness({
      resources: [ROOM_A, ROOM_B, ROOM_C],
      events: [event],
    });
    mockAllColumnRects(container);
    const eventEl = getEventElementInLane(container, 'r:room-a', 'ev-multi', `${DAY}T10:00`);

    firePointerDown(eventEl, columnCenterX(0), 600); // room-a 列 10:00 を掴む
    movePointer(columnCenterX(1), 600); // room-b 列へ（時間は不変）
    releasePointer(columnCenterX(1), 600);

    const events = sink.current?.api.getEvents() ?? [];
    expect(events[0]?.resourceIds).toEqual(['room-b', 'room-c']);
    expect(events[0]).not.toHaveProperty('resourceId');
  });

  it('未割り当て列へドロップするとドラッグしたレーンの割当だけが外れる', () => {
    const event: CalendarEvent = {
      id: 'ev-multi-unassign',
      title: '全体会議',
      start: `${DAY}T10:00`,
      end: `${DAY}T11:00`,
      resourceIds: ['room-a', 'room-b'],
    };
    const { container, sink } = renderHarness({
      resources: [ROOM_A, ROOM_B],
      unassignedLane: 'always',
      events: [event],
    });
    mockAllColumnRects(container);
    const eventEl = getEventElementInLane(
      container,
      'r:room-b',
      'ev-multi-unassign',
      `${DAY}T10:00`,
    );

    firePointerDown(eventEl, columnCenterX(1), 600); // room-b 列を掴む
    movePointer(columnCenterX(2), 600); // 未割り当て列へ
    releasePointer(columnCenterX(2), 600);

    const events = sink.current?.api.getEvents() ?? [];
    expect(events[0]?.resourceIds).toEqual(['room-a']);
  });

  it('ArrowRight でフォーカス中のレーンの割当だけが隣の列へ移る', async () => {
    const event: CalendarEvent = {
      id: 'ev-multi-key',
      title: '全体会議',
      start: `${DAY}T10:00`,
      end: `${DAY}T11:00`,
      resourceIds: ['room-a', 'room-c'],
    };
    const { container, sink } = renderHarness({
      resources: [ROOM_A, ROOM_B, ROOM_C],
      events: [event],
    });
    const eventEl = getEventElementInLane(container, 'r:room-a', 'ev-multi-key', `${DAY}T10:00`);

    await act(async () => {
      fireEvent.keyDown(eventEl, { key: 'ArrowRight' });
    });

    const events = sink.current?.api.getEvents() ?? [];
    expect(events[0]?.resourceIds).toEqual(['room-b', 'room-c']);
    // 時間は不変
    expect(events[0]).toMatchObject({ start: `${DAY}T10:00`, end: `${DAY}T11:00` });
  });

  it('移動先がすでに割当済みのレーンなら割当が統合される（重複しない）', async () => {
    const event: CalendarEvent = {
      id: 'ev-multi-merge',
      title: '全体会議',
      start: `${DAY}T10:00`,
      end: `${DAY}T11:00`,
      resourceIds: ['room-a', 'room-b'],
    };
    const { container, sink } = renderHarness({
      resources: [ROOM_A, ROOM_B],
      events: [event],
    });
    const eventEl = getEventElementInLane(container, 'r:room-a', 'ev-multi-merge', `${DAY}T10:00`);

    await act(async () => {
      fireEvent.keyDown(eventEl, { key: 'ArrowRight' });
    });

    const events = sink.current?.api.getEvents() ?? [];
    expect(events[0]?.resourceIds).toEqual(['room-b']);
  });
});

describe('useResourceGridDrag - 表示時間帯制限（slotMinTime/slotMaxTime）', () => {
  it('空き領域のクリック位置が範囲外でも、作成位置は slotMinTime にクランプされる', () => {
    const { container, sink } = renderHarness({
      resources: [ROOM_A],
      slotMinTime: '08:00',
      slotMaxTime: '20:00',
    });
    mockAllColumnRects(container);
    const column = container.querySelector('[data-koyomi="resource-column"]');
    if (column === null) {
      throw new Error('room-a 列が見つかりません');
    }
    const x = columnCenterX(0);

    firePointerDown(column, x, 0); // 範囲外なら 00:00 だが 08:00 にクランプされるはず
    releasePointer(x, 0);

    const events = sink.current?.api.getEvents() ?? [];
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      start: at(`${DAY}T08:00`),
      end: at(`${DAY}T09:00`),
      resourceId: 'room-a',
    });
  });

  it('既存イベントのリサイズ（下端）で範囲外までドラッグしても終了時刻が slotMaxTime 未満にクランプされる', () => {
    const event: CalendarEvent = {
      id: 'ev-resource-clamp-resize',
      title: '会議',
      start: `${DAY}T18:00`,
      end: `${DAY}T19:00`,
      resourceId: 'room-a',
    };
    const { container, sink } = renderHarness({
      resources: [ROOM_A],
      events: [event],
      slotMinTime: '08:00',
      slotMaxTime: '20:00',
    });
    mockAllColumnRects(container);
    const eventEl = getEventElement(container, 'ev-resource-clamp-resize', `${DAY}T18:00`);
    const resizeHandle = eventEl.querySelector('[data-koyomi-resize-handle="end"]');
    if (resizeHandle === null) {
      throw new Error('リサイズハンドルが見つかりません');
    }
    const x = columnCenterX(0);

    firePointerDown(resizeHandle, x, 1080);
    movePointer(x, 1440); // 範囲外（24:00 相当）だが 19:45 にクランプされるはず
    releasePointer(x, 1440);

    const events = sink.current?.api.getEvents() ?? [];
    expect(events[0]).toMatchObject({ start: at(`${DAY}T18:00`), end: at(`${DAY}T19:45`) });
  });

  it('矢印キーによる移動は slotMinTime/slotMaxTime の範囲外でも適用される（意図的にクランプしない）', () => {
    const event: CalendarEvent = {
      id: 'ev-resource-arrow-no-clamp',
      title: '会議',
      start: `${DAY}T19:45`,
      end: `${DAY}T20:00`,
      resourceId: 'room-a',
    };
    const { container, sink } = renderHarness({
      resources: [ROOM_A],
      events: [event],
      slotMinTime: '08:00',
      slotMaxTime: '20:00',
    });
    const eventEl = getEventElement(container, 'ev-resource-arrow-no-clamp', `${DAY}T19:45`);

    act(() => {
      fireEvent.keyDown(eventEl, { key: 'ArrowDown' }); // +15 分 → 20:00〜20:15（表示時間帯の外）
    });

    const events = sink.current?.api.getEvents() ?? [];
    expect(events[0]).toMatchObject({ start: at(`${DAY}T20:00`), end: at(`${DAY}T20:15`) });
  });
});

describe('useResourceGridDrag - 追加通知（onEventDoubleClick / onEventContextMenu / onEventHover / onEventHoverEnd）', () => {
  const EVENT: CalendarEvent = {
    id: 'ev-notify',
    title: '会議',
    start: `${DAY}T10:00`,
    end: `${DAY}T11:00`,
    resourceId: 'room-a',
  };

  it('ダブルクリックで onEventDoubleClick がオカレンスと nativeEvent を受け取る', () => {
    const onEventDoubleClick = vi.fn();
    const { container } = renderHarness({
      resources: [ROOM_A],
      events: [EVENT],
      callbacks: { onEventDoubleClick },
    });
    const eventEl = getEventElement(container, 'ev-notify', `${DAY}T10:00`);

    fireEvent.dblClick(eventEl);

    expect(onEventDoubleClick).toHaveBeenCalledTimes(1);
    expect(onEventDoubleClick.mock.calls[0]?.[0]?.event.title).toBe('会議');
    expect(onEventDoubleClick.mock.calls[0]?.[1]).toBeInstanceOf(MouseEvent);
  });

  it('コンテキストメニュー操作で onEventContextMenu が呼ばれ、ライブラリは preventDefault しない', () => {
    const onEventContextMenu = vi.fn();
    const { container } = renderHarness({
      resources: [ROOM_A],
      events: [EVENT],
      callbacks: { onEventContextMenu },
    });
    const eventEl = getEventElement(container, 'ev-notify', `${DAY}T10:00`);

    const contextMenuEvent = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    const preventDefaultSpy = vi.spyOn(contextMenuEvent, 'preventDefault');
    fireEvent(eventEl, contextMenuEvent);

    expect(onEventContextMenu).toHaveBeenCalledTimes(1);
    expect(preventDefaultSpy).not.toHaveBeenCalled();
  });

  it('pointerover/pointerout（外部要素からの出入り）で onEventHover / onEventHoverEnd が呼ばれる', () => {
    const onEventHover = vi.fn();
    const onEventHoverEnd = vi.fn();
    const { container } = renderHarness({
      resources: [ROOM_A],
      events: [EVENT],
      callbacks: { onEventHover, onEventHoverEnd },
    });
    const eventEl = getEventElement(container, 'ev-notify', `${DAY}T10:00`);
    const outside = document.createElement('div');
    document.body.appendChild(outside);

    fireEvent(eventEl, new MouseEvent('pointerover', { bubbles: true, relatedTarget: outside }));
    expect(onEventHover).toHaveBeenCalledTimes(1);

    fireEvent(eventEl, new MouseEvent('pointerout', { bubbles: true, relatedTarget: outside }));
    expect(onEventHoverEnd).toHaveBeenCalledTimes(1);
  });

  it('コールバック未指定時は getEventProps() のキー集合が従来と完全一致する（追加通知系のキーを含まない）', () => {
    const { result } = renderHook(() => {
      const calendar = useCalendar({
        timeZone: TOKYO,
        now: () => NOW,
        initialDate: NOW,
        initialView: 'resource',
        events: [EVENT],
        resources: [ROOM_A],
      });
      const drag = useResourceGridDrag({ calendar });
      return { calendar, drag };
    });

    const { viewModel } = result.current.calendar;
    if (viewModel.type !== 'resource') {
      throw new Error('テストはリソースビューを前提とする');
    }
    const item = viewModel.columns
      .flatMap((column) => column.items)
      .find((positioned) => positioned.occurrence.eventId === 'ev-notify');
    if (item === undefined) {
      throw new Error('アイテムが見つかりません');
    }

    const props = result.current.drag.getEventProps(item);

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
    const RESOURCES: readonly CalendarResource[] = [ROOM_A];

    /**
     * `initial` のコールバックでフックを描画する。`buildProps` は呼んだ時点のフックから
     * 予定要素の props を組み立て、`replaceCallbacks` はコールバックを差し替えて再レンダーする。
     */
    function setup(initial: CalendarInteractionCallbacks): {
      buildProps: () => ReturnType<ReturnType<typeof useResourceGridDrag>['getEventProps']>;
      replaceCallbacks: (next: CalendarInteractionCallbacks) => void;
    } {
      const { result, rerender } = renderHook(
        (callbacks: CalendarInteractionCallbacks) => {
          const calendar = useCalendar({
            timeZone: TOKYO,
            now: () => NOW,
            initialDate: NOW,
            initialView: 'resource',
            events: EVENTS,
            resources: RESOURCES,
          });
          const drag = useResourceGridDrag({ calendar, callbacks });
          return { calendar, drag };
        },
        { initialProps: initial },
      );
      return {
        buildProps: () => {
          const { viewModel } = result.current.calendar;
          if (viewModel.type !== 'resource') {
            throw new Error('テストはリソースビューを前提とする');
          }
          const item = viewModel.columns
            .flatMap((column) => column.items)
            .find((positioned) => positioned.occurrence.eventId === 'ev-notify');
          if (item === undefined) {
            throw new Error('アイテムが見つかりません');
          }
          return result.current.drag.getEventProps(item);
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
      props: ReturnType<ReturnType<typeof useResourceGridDrag>['getEventProps']>,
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

describe('useResourceGridDrag - 終日アイテムの列間移動', () => {
  it('終日アイテムのドラッグで列（resourceId）だけが変わり、時間は不変', () => {
    const onEventChange = vi.fn();
    const event: CalendarEvent = {
      id: 'ev-allday',
      title: '休暇',
      start: DAY,
      end: '2026-07-16',
      allDay: true,
      resourceId: 'room-a',
    };
    const { container, sink } = renderHarness({
      resources: [ROOM_A, ROOM_B],
      events: [event],
      callbacks: { onEventChange },
    });
    mockAllColumnRects(container);
    const allDayItemEl = container.querySelector('[data-koyomi="allday-event"]');
    if (allDayItemEl === null) {
      throw new Error('終日アイテムが見つかりません');
    }

    firePointerDown(allDayItemEl, columnCenterX(0), 10);
    movePointer(columnCenterX(1), 10);
    releasePointer(columnCenterX(1), 10);

    const events = sink.current?.api.getEvents() ?? [];
    // 時間は変更されていないため、ソースイベントの start/end は元の文字列のまま
    expect(events[0]).toMatchObject({
      resourceId: 'room-b',
      allDay: true,
      start: DAY,
      end: '2026-07-16',
    });
    expect(onEventChange).toHaveBeenCalledWith({
      occurrence: expect.objectContaining({ eventId: 'ev-allday' }),
      newRange: { start: at(`${DAY}T00:00`), end: at('2026-07-16T00:00') },
      allDay: true,
      scope: null,
      resourceId: 'room-b',
      changes: [{ before: event, after: events[0], index: 0 }],
    });
  });
});

describe('useResourceGridDrag - キーボード操作', () => {
  it('ArrowDown で snapMinutes 分だけ後ろに移動し、resourceId は不変', async () => {
    const onEventChange = vi.fn();
    const event: CalendarEvent = {
      id: 'ev-arrow-down',
      title: '会議',
      start: `${DAY}T10:00`,
      end: `${DAY}T11:00`,
      resourceId: 'room-a',
    };
    const { container, sink } = renderHarness({
      resources: [ROOM_A, ROOM_B],
      events: [event],
      callbacks: { onEventChange },
    });
    const eventEl = getEventElement(container, 'ev-arrow-down', `${DAY}T10:00`);

    await act(async () => {
      fireEvent.keyDown(eventEl, { key: 'ArrowDown' });
    });

    const events = sink.current?.api.getEvents() ?? [];
    expect(events[0]).toMatchObject({
      start: at(`${DAY}T10:15`),
      end: at(`${DAY}T11:15`),
      resourceId: 'room-a',
    });
    expect(onEventChange).toHaveBeenCalledWith({
      occurrence: expect.objectContaining({ eventId: 'ev-arrow-down' }),
      newRange: { start: at(`${DAY}T10:15`), end: at(`${DAY}T11:15`) },
      allDay: false,
      scope: null,
      resourceId: 'room-a',
      changes: [{ before: event, after: events[0], index: 0 }],
    });
  });

  it('Shift+ArrowDown で終了時刻だけが snapMinutes 分延長される', async () => {
    const event: CalendarEvent = {
      id: 'ev-shift-arrow',
      title: '会議',
      start: `${DAY}T10:00`,
      end: `${DAY}T11:00`,
      resourceId: 'room-a',
    };
    const { container, sink } = renderHarness({ resources: [ROOM_A, ROOM_B], events: [event] });
    const eventEl = getEventElement(container, 'ev-shift-arrow', `${DAY}T10:00`);

    await act(async () => {
      fireEvent.keyDown(eventEl, { key: 'ArrowDown', shiftKey: true });
    });

    const events = sink.current?.api.getEvents() ?? [];
    expect(events[0]).toMatchObject({
      start: at(`${DAY}T10:00`),
      end: at(`${DAY}T11:15`),
      resourceId: 'room-a',
    });
  });

  it('ArrowRight で隣のリソース列へ移動する（時間は不変）', async () => {
    const onEventChange = vi.fn();
    const event: CalendarEvent = {
      id: 'ev-arrow-right',
      title: '会議',
      start: `${DAY}T10:00`,
      end: `${DAY}T11:00`,
      resourceId: 'room-a',
    };
    const { container, sink } = renderHarness({
      resources: [ROOM_A, ROOM_B],
      events: [event],
      callbacks: { onEventChange },
    });
    const eventEl = getEventElement(container, 'ev-arrow-right', `${DAY}T10:00`);

    await act(async () => {
      fireEvent.keyDown(eventEl, { key: 'ArrowRight' });
    });

    const events = sink.current?.api.getEvents() ?? [];
    // 時間は変更されていないため、ソースイベントの start/end は元の文字列のまま
    expect(events[0]).toMatchObject({
      resourceId: 'room-b',
      start: `${DAY}T10:00`,
      end: `${DAY}T11:00`,
    });
    expect(onEventChange).toHaveBeenCalledWith({
      occurrence: expect.objectContaining({ eventId: 'ev-arrow-right' }),
      newRange: { start: at(`${DAY}T10:00`), end: at(`${DAY}T11:00`) },
      allDay: false,
      scope: null,
      resourceId: 'room-b',
      changes: [{ before: event, after: events[0], index: 0 }],
    });
  });

  it('先頭列で ArrowLeft を押しても隣列が無いため何も変更しない', async () => {
    const event: CalendarEvent = {
      id: 'ev-arrow-left-boundary',
      title: '会議',
      start: `${DAY}T10:00`,
      end: `${DAY}T11:00`,
      resourceId: 'room-a',
    };
    const { container, sink } = renderHarness({ resources: [ROOM_A, ROOM_B], events: [event] });
    const eventEl = getEventElement(container, 'ev-arrow-left-boundary', `${DAY}T10:00`);

    await act(async () => {
      fireEvent.keyDown(eventEl, { key: 'ArrowLeft' });
    });

    const events = sink.current?.api.getEvents() ?? [];
    expect(events[0]).toMatchObject({ resourceId: 'room-a' });
  });

  it('矢印キー: editable: false のイベントは無視される', async () => {
    const event: CalendarEvent = {
      id: 'ev-arrow-locked',
      title: '固定',
      start: `${DAY}T10:00`,
      end: `${DAY}T11:00`,
      resourceId: 'room-a',
      editable: false,
    };
    const { container, sink } = renderHarness({ resources: [ROOM_A, ROOM_B], events: [event] });
    const eventEl = getEventElement(container, 'ev-arrow-locked', `${DAY}T10:00`);

    await act(async () => {
      fireEvent.keyDown(eventEl, { key: 'ArrowDown' });
    });
    await act(async () => {
      fireEvent.keyDown(eventEl, { key: 'ArrowRight' });
    });

    const events = sink.current?.api.getEvents() ?? [];
    // 変更されていないため、ソースイベントの start/end は元の文字列のまま
    expect(events[0]).toMatchObject({
      start: `${DAY}T10:00`,
      end: `${DAY}T11:00`,
      resourceId: 'room-a',
    });
  });

  it('Enter キーで onEventClick 相当のクリックが発火する', () => {
    const onEventClick = vi.fn();
    const event: CalendarEvent = {
      id: 'ev-enter',
      title: '会議',
      start: `${DAY}T09:00`,
      end: `${DAY}T09:30`,
      resourceId: 'room-a',
    };
    const { container } = renderHarness({
      resources: [ROOM_A],
      events: [event],
      callbacks: { onEventClick },
    });
    const eventEl = getEventElement(container, 'ev-enter', `${DAY}T09:00`);

    fireEvent.keyDown(eventEl, { key: 'Enter' });

    expect(onEventClick).toHaveBeenCalledTimes(1);
    expect(onEventClick.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({ eventId: 'ev-enter' }),
    );
  });

  it('Delete キーで単発の予定が削除される', () => {
    const onEventDelete = vi.fn();
    const event: CalendarEvent = {
      id: 'ev-delete',
      title: '会議',
      start: `${DAY}T09:00`,
      end: `${DAY}T09:30`,
      resourceId: 'room-a',
    };
    const { container, sink } = renderHarness({
      resources: [ROOM_A],
      events: [event],
      callbacks: { onEventDelete },
    });
    const eventEl = getEventElement(container, 'ev-delete', `${DAY}T09:00`);

    fireEvent.keyDown(eventEl, { key: 'Delete' });

    expect(sink.current?.api.getEvents()).toHaveLength(0);
    expect(onEventDelete).toHaveBeenCalledWith(
      expect.objectContaining({
        occurrence: expect.objectContaining({ eventId: 'ev-delete' }),
        scope: null,
      }),
    );
  });

  it('ArrowUp で snapMinutes 分だけ前に移動する', async () => {
    const event: CalendarEvent = {
      id: 'ev-up',
      title: '会議',
      start: `${DAY}T10:00`,
      end: `${DAY}T11:00`,
      resourceId: 'room-a',
    };
    const { container, sink } = renderHarness({ resources: [ROOM_A], events: [event] });
    const eventEl = getEventElement(container, 'ev-up', `${DAY}T10:00`);

    await act(async () => {
      fireEvent.keyDown(eventEl, { key: 'ArrowUp' });
    });

    const events = sink.current?.api.getEvents() ?? [];
    expect(events[0]).toMatchObject({ start: at(`${DAY}T09:45`), end: at(`${DAY}T10:45`) });
  });

  it('Shift+ArrowUp で終了時刻が snapMinutes 分だけ短縮される', async () => {
    const event: CalendarEvent = {
      id: 'ev-shift-up',
      title: '会議',
      start: `${DAY}T10:00`,
      end: `${DAY}T11:00`,
      resourceId: 'room-a',
    };
    const { container, sink } = renderHarness({ resources: [ROOM_A], events: [event] });
    const eventEl = getEventElement(container, 'ev-shift-up', `${DAY}T10:00`);

    await act(async () => {
      fireEvent.keyDown(eventEl, { key: 'ArrowUp', shiftKey: true });
    });

    const events = sink.current?.api.getEvents() ?? [];
    expect(events[0]).toMatchObject({ start: at(`${DAY}T10:00`), end: at(`${DAY}T10:45`) });
  });

  it('先頭以外の列で ArrowLeft を押すと隣（前）のリソース列へ移動する', async () => {
    const event: CalendarEvent = {
      id: 'ev-left',
      title: '会議',
      start: `${DAY}T10:00`,
      end: `${DAY}T11:00`,
      resourceId: 'room-b',
    };
    const { container, sink } = renderHarness({
      resources: [ROOM_A, ROOM_B, ROOM_C],
      events: [event],
    });
    const eventEl = getEventElement(container, 'ev-left', `${DAY}T10:00`);

    await act(async () => {
      fireEvent.keyDown(eventEl, { key: 'ArrowLeft' });
    });

    const events = sink.current?.api.getEvents() ?? [];
    expect(events[0]).toMatchObject({
      resourceId: 'room-a',
      start: `${DAY}T10:00`,
      end: `${DAY}T11:00`,
    });
  });

  it('繰り返し予定を矢印キーで移動しようとすると resolveRecurringScope が action: "move" で呼ばれる（リソース移動も this / thisAndFollowing / all の選択対象）', async () => {
    const resolveRecurringScope = vi.fn().mockResolvedValue('this' as RecurringEditScope);
    const event: CalendarEvent = {
      id: 'recurring-resource-move',
      title: '定例',
      start: '2026-07-01T10:00',
      end: '2026-07-01T11:00',
      resourceId: 'room-a',
      rrule: 'FREQ=WEEKLY;BYDAY=WE',
    };
    const { container, sink } = renderHarness({
      resources: [ROOM_A, ROOM_B],
      events: [event],
      callbacks: { resolveRecurringScope },
    });
    const eventEl = getEventElement(container, 'recurring-resource-move', `${DAY}T10:00`);

    await act(async () => {
      fireEvent.keyDown(eventEl, { key: 'ArrowDown' });
    });

    expect(resolveRecurringScope).toHaveBeenCalledWith(
      expect.objectContaining({ eventId: 'recurring-resource-move' }),
      'move',
    );
    const override = (sink.current?.api.getEvents() ?? []).find(
      (candidate) => candidate.recurringEventId === 'recurring-resource-move',
    );
    expect(override).toMatchObject({ start: at(`${DAY}T10:15`), end: at(`${DAY}T11:15`) });
  });

  it('繰り返し予定を Delete キーで削除しようとすると resolveRecurringScope が action: "delete" で呼ばれる', async () => {
    const resolveRecurringScope = vi.fn().mockResolvedValue('this' as RecurringEditScope);
    const onEventDelete = vi.fn();
    const event: CalendarEvent = {
      id: 'recurring-resource-delete',
      title: '定例',
      start: '2026-07-01T10:00',
      end: '2026-07-01T11:00',
      resourceId: 'room-a',
      rrule: 'FREQ=WEEKLY;BYDAY=WE',
    };
    const { container } = renderHarness({
      resources: [ROOM_A],
      events: [event],
      callbacks: { resolveRecurringScope, onEventDelete },
    });
    const eventEl = getEventElement(container, 'recurring-resource-delete', `${DAY}T10:00`);

    await act(async () => {
      fireEvent.keyDown(eventEl, { key: 'Delete' });
    });

    expect(resolveRecurringScope).toHaveBeenCalledWith(
      expect.objectContaining({ eventId: 'recurring-resource-delete' }),
      'delete',
    );
    expect(onEventDelete).toHaveBeenCalledWith(expect.objectContaining({ scope: 'this' }));
  });
});

describe('useResourceGridDrag - キーボード削除後のフォーカス管理', () => {
  it('削除後、DOM 順（列順）で次の予定にフォーカスが移る', () => {
    const eventA: CalendarEvent = {
      id: 'ev-a',
      title: 'A',
      start: `${DAY}T09:00`,
      end: `${DAY}T09:30`,
      resourceId: 'room-a',
    };
    const eventB: CalendarEvent = {
      id: 'ev-b',
      title: 'B',
      start: `${DAY}T09:00`,
      end: `${DAY}T09:30`,
      resourceId: 'room-b',
    };
    const eventC: CalendarEvent = {
      id: 'ev-c',
      title: 'C',
      start: `${DAY}T09:00`,
      end: `${DAY}T09:30`,
      resourceId: 'room-c',
    };
    const { container, sink } = renderHarness({
      resources: [ROOM_A, ROOM_B, ROOM_C],
      events: [eventA, eventB, eventC],
    });
    const aEl = getEventElement(container, 'ev-a', `${DAY}T09:00`);
    const bKey = `ev-b@${at(`${DAY}T09:00`).toISOString()}`;

    fireEvent.keyDown(aEl, { key: 'Delete' });

    expect(sink.current?.api.getEvents()).toHaveLength(2);
    expect(document.activeElement?.getAttribute('data-koyomi-occurrence')).toBe(bKey);
  });

  it('削除対象が DOM 順で最後の予定の場合、前の予定にフォーカスが移る', () => {
    const eventB: CalendarEvent = {
      id: 'ev-b',
      title: 'B',
      start: `${DAY}T09:00`,
      end: `${DAY}T09:30`,
      resourceId: 'room-b',
    };
    const eventC: CalendarEvent = {
      id: 'ev-c',
      title: 'C',
      start: `${DAY}T09:00`,
      end: `${DAY}T09:30`,
      resourceId: 'room-c',
    };
    const { container, sink } = renderHarness({
      resources: [ROOM_A, ROOM_B, ROOM_C],
      events: [eventB, eventC],
    });
    const cEl = getEventElement(container, 'ev-c', `${DAY}T09:00`);
    const bKey = `ev-b@${at(`${DAY}T09:00`).toISOString()}`;

    fireEvent.keyDown(cEl, { key: 'Delete' });

    expect(sink.current?.api.getEvents()).toHaveLength(1);
    expect(document.activeElement?.getAttribute('data-koyomi-occurrence')).toBe(bKey);
  });

  it('削除後に予定が 1 件も残らない場合、フォーカス移動先の候補がなく何もしない（例外も発生しない）', () => {
    // リソース列本体には use-grid-navigation.ts の FOCUSABLE セル相当の要素が
    // 存在しないため（終日行のセルは data-koyomi="resource-allday-cell" で対象外）、
    // 次・前の予定がなければフォールバック先もなく「何もしない」。
    const event: CalendarEvent = {
      id: 'ev-only',
      title: 'A',
      start: `${DAY}T09:00`,
      end: `${DAY}T09:30`,
      resourceId: 'room-a',
    };
    const { container, sink } = renderHarness({ resources: [ROOM_A], events: [event] });
    const eventEl = getEventElement(container, 'ev-only', `${DAY}T09:00`);
    eventEl.focus();
    expect(document.activeElement).toBe(eventEl);

    expect(() => {
      fireEvent.keyDown(eventEl, { key: 'Delete' });
    }).not.toThrow();

    expect(sink.current?.api.getEvents()).toHaveLength(0);
    expect(document.activeElement).toBe(document.body);
  });
});

describe('useResourceGridDrag - 予定を動かした後のフォーカス', () => {
  const event: CalendarEvent = {
    id: 'ev-move',
    title: 'A',
    start: `${DAY}T09:00`,
    end: `${DAY}T10:00`,
    resourceId: 'room-a',
  };

  /** 東京の現地時刻に始まる `ev-move` のオカレンスのキー。 */
  function keyAt(isoLocal: string): string {
    return `ev-move@${at(isoLocal).toISOString()}`;
  }

  /** フォーカス中の要素が持つオカレンスキー（予定要素でなければ `null`）。 */
  function focusedOccurrenceKey(): string | null {
    return document.activeElement?.getAttribute('data-koyomi-occurrence') ?? null;
  }

  it('矢印キーで時刻を動かした後も、動かした予定にフォーカスが残り、続けてキーで操作できる', async () => {
    const { container, sink } = renderHarness({ resources: [ROOM_A, ROOM_B], events: [event] });
    const eventEl = getEventElement(container, 'ev-move', `${DAY}T09:00`);
    eventEl.focus();

    await act(async () => {
      fireEvent.keyDown(eventEl, { key: 'ArrowDown' });
    });
    expect(focusedOccurrenceKey()).toBe(keyAt(`${DAY}T09:15`));

    await act(async () => {
      fireEvent.keyDown(document.activeElement ?? document.body, { key: 'ArrowDown' });
    });
    expect(focusedOccurrenceKey()).toBe(keyAt(`${DAY}T09:30`));
    expect(sink.current?.api.getEvents()[0]).toMatchObject({ start: at(`${DAY}T09:30`) });
  });

  it('左右の矢印キーで隣のリソースの列へ動かした後も、動かした予定にフォーカスが残る', async () => {
    const { container, sink } = renderHarness({ resources: [ROOM_A, ROOM_B], events: [event] });
    const eventEl = getEventElement(container, 'ev-move', `${DAY}T09:00`);
    eventEl.focus();

    await act(async () => {
      fireEvent.keyDown(eventEl, { key: 'ArrowRight' });
    });

    expect(sink.current?.api.getEvents()[0]).toMatchObject({ resourceId: 'room-b' });
    // 開始は変わらないためキーは同じだが、要素は隣の列に作り直される
    expect(focusedOccurrenceKey()).toBe(keyAt(`${DAY}T09:00`));
    expect(document.activeElement).toBe(getEventElement(container, 'ev-move', `${DAY}T09:00`));
  });

  it('フォーカスを持つ予定をポインタで別のリソース・時刻へ動かした後も、動かした予定にフォーカスが残る', () => {
    const { container } = renderHarness({ resources: [ROOM_A, ROOM_B], events: [event] });
    mockAllColumnRects(container);
    const eventEl = getEventElement(container, 'ev-move', `${DAY}T09:00`);
    eventEl.focus();

    firePointerDown(eventEl, columnCenterX(0), 9 * 60 + 30);
    movePointer(columnCenterX(1), 13 * 60 + 30);
    releasePointer(columnCenterX(1), 13 * 60 + 30);

    expect(focusedOccurrenceKey()).toBe(keyAt(`${DAY}T13:00`));
  });

  it('フォーカスが予定の外にあるときにポインタで動かしても、フォーカスは動かない', () => {
    const { container } = renderHarness({ resources: [ROOM_A, ROOM_B], events: [event] });
    mockAllColumnRects(container);
    const outside = document.createElement('button');
    document.body.appendChild(outside);
    outside.focus();
    const eventEl = getEventElement(container, 'ev-move', `${DAY}T09:00`);

    firePointerDown(eventEl, columnCenterX(0), 9 * 60 + 30);
    movePointer(columnCenterX(1), 13 * 60 + 30);
    releasePointer(columnCenterX(1), 13 * 60 + 30);

    expect(getEventElement(container, 'ev-move', `${DAY}T13:00`)).toBeInTheDocument();
    expect(document.activeElement).toBe(outside);
    outside.remove();
  });
});

describe('useResourceGridDrag - Escape キャンセル', () => {
  it('Escape でドラッグをキャンセルする（イベントは変更されない）', () => {
    const event: CalendarEvent = {
      id: 'ev-escape',
      title: '会議',
      start: `${DAY}T10:00`,
      end: `${DAY}T11:00`,
      resourceId: 'room-a',
    };
    const { container, sink } = renderHarness({ resources: [ROOM_A, ROOM_B], events: [event] });
    mockAllColumnRects(container);
    const eventEl = getEventElement(container, 'ev-escape', `${DAY}T10:00`);

    firePointerDown(eventEl, columnCenterX(0), 600);
    movePointer(columnCenterX(1), 720);
    expect(sink.current?.state.dragPreview).not.toBeNull();

    pressEscape();
    expect(sink.current?.state.dragPreview).toBeNull();

    // Escape 後は document のリスナーが外れているため、以降の pointerup は無視される
    releasePointer(columnCenterX(1), 720);

    const events = sink.current?.api.getEvents() ?? [];
    // 変更されていないため、ソースイベントの start/end は元の文字列のまま
    expect(events[0]).toMatchObject({
      start: `${DAY}T10:00`,
      end: `${DAY}T11:00`,
      resourceId: 'room-a',
    });
  });
});

describe('useResourceGridDrag - resources に存在しない resourceId を持つ予定（未割り当てレーンとして扱う）', () => {
  it('参照先のないリソース ID を持つ予定は未割り当てレーン扱いになり、←キーで隣のリソース列へ移動できる', () => {
    // resources に存在しない 'ghost' を持つ予定 → 未割り当て列（末尾）に表示される。
    // 現在レーン = 未割り当て（null）と正規化されていれば、← で左隣（room-b）へ移動できる
    const { container, sink } = renderHarness({
      resources: [ROOM_A, ROOM_B],
      events: [
        {
          id: 'orphan-1',
          title: '会議',
          start: `${DAY}T10:00`,
          end: `${DAY}T11:00`,
          resourceId: 'ghost',
        },
      ],
    });
    const eventButton = container.querySelector('[data-koyomi="timegrid-event"]');
    expect(eventButton).toBeInstanceOf(HTMLElement);
    if (!(eventButton instanceof HTMLElement)) {
      throw new Error('イベントが見つかりません');
    }
    fireEvent.keyDown(eventButton, { key: 'ArrowLeft' });
    // 単発イベントのキーボード変更は同期的に完結するため、直接検証できる
    const events = sink.current?.api.getEvents() ?? [];
    expect(events[0]?.resourceId).toBe('room-b');
  });
});

describe('useResourceGridDrag - previewFor（ドラッグプレビューの列別表示）', () => {
  it('作成ドラッグ中、対象列にのみ timegrid-preview が出現し、対象外の列には出ない', () => {
    const { container } = renderHarness({ resources: [ROOM_A, ROOM_B] });
    mockAllColumnRects(container);
    const columns = container.querySelectorAll('[data-koyomi="resource-column"]');
    const roomAColumn = columns[0];
    if (roomAColumn === undefined) {
      throw new Error('room-a 列が見つかりません');
    }
    const x = columnCenterX(0);

    firePointerDown(roomAColumn, x, 600); // 10:00
    movePointer(x, 690); // 11:30

    const preview = roomAColumn.querySelector('[data-koyomi="timegrid-preview"]');
    expect(preview).not.toBeNull();
    expect(preview).toHaveAttribute('data-kind', 'create');
    const style = (preview as HTMLElement).style;
    expect(style.top).toContain('41.66');
    expect(style.height).toBe('6.25%'); // (690-600)/1440*100

    // 対象外の列（room-b）にはプレビューが出ない
    expect(columns[1]?.querySelector('[data-koyomi="timegrid-preview"]')).toBeNull();

    releasePointer(x, 690);
  });

  it('移動ドラッグで列をまたぐと、元の列のプレビューは消え、移動先の列にのみ出現する', () => {
    const event: CalendarEvent = {
      id: 'ev-move-preview',
      title: '会議',
      start: `${DAY}T10:00`,
      end: `${DAY}T11:00`,
      resourceId: 'room-a',
    };
    const { container } = renderHarness({ resources: [ROOM_A, ROOM_B], events: [event] });
    mockAllColumnRects(container);
    const eventEl = getEventElement(container, 'ev-move-preview', `${DAY}T10:00`);
    const columns = container.querySelectorAll('[data-koyomi="resource-column"]');

    firePointerDown(eventEl, columnCenterX(0), 600); // room-a 列 10:00 を掴む
    movePointer(columnCenterX(1), 660); // room-b 列 11:00 へ（+1h）

    // 元の列（room-a）にはプレビューが残らない
    expect(columns[0]?.querySelector('[data-koyomi="timegrid-preview"]')).toBeNull();
    const preview = columns[1]?.querySelector('[data-koyomi="timegrid-preview"]');
    expect(preview).not.toBeNull();
    expect(preview).toHaveAttribute('data-kind', 'move');
    const style = (preview as HTMLElement).style;
    expect(style.top).toContain('45.83');
    expect(style.height).toContain('4.16');

    releasePointer(columnCenterX(1), 660);
  });

  it('前日から続くオカレンスをリサイズすると、プレビュー開始が日の 0 分（top: 0%）にクランプされる', () => {
    const event: CalendarEvent = {
      id: 'ev-continues-before',
      title: '夜間作業',
      start: `${PREV_DAY}T22:00`,
      end: `${DAY}T02:00`,
      resourceId: 'room-a',
    };
    const { container } = renderHarness({ resources: [ROOM_A], events: [event] });
    mockAllColumnRects(container);
    const eventEl = getEventElement(container, 'ev-continues-before', `${PREV_DAY}T22:00`);
    const handleEl = eventEl.querySelector('[data-koyomi-resize-handle="end"]');
    if (handleEl === null) {
      throw new Error('終了端のリサイズハンドルが見つかりません');
    }
    const column = container.querySelector('[data-koyomi="resource-column"]');
    if (column === null) {
      throw new Error('列が見つかりません');
    }

    firePointerDown(handleEl, columnCenterX(0), 600);
    movePointer(columnCenterX(0), 720); // 12:00

    const preview = column.querySelector('[data-koyomi="timegrid-preview"]');
    expect(preview).not.toBeNull();
    expect(preview).toHaveAttribute('data-kind', 'resize');
    const style = (preview as HTMLElement).style;
    // 実際の開始（前日22:00）は表示日より前のため 0% にクランプされる
    expect(style.top).toBe('0%');
    expect(style.height).toBe('50%'); // (720-0)/1440*100

    releasePointer(columnCenterX(0), 720);
  });

  it('翌日へ続くオカレンスをリサイズすると、プレビュー終了が終端（0〜1440 分の 1440 分側）にクランプされる', () => {
    const event: CalendarEvent = {
      id: 'ev-continues-after',
      title: '夜間作業',
      start: `${DAY}T22:00`,
      end: `${NEXT_DAY}T02:00`,
      resourceId: 'room-a',
    };
    const { container } = renderHarness({ resources: [ROOM_A], events: [event] });
    mockAllColumnRects(container);
    const eventEl = getEventElement(container, 'ev-continues-after', `${DAY}T22:00`);
    const handleEl = eventEl.querySelector('[data-koyomi-resize-handle="start"]');
    if (handleEl === null) {
      throw new Error('開始端のリサイズハンドルが見つかりません');
    }
    const column = container.querySelector('[data-koyomi="resource-column"]');
    if (column === null) {
      throw new Error('列が見つかりません');
    }

    firePointerDown(handleEl, columnCenterX(0), 1320);
    movePointer(columnCenterX(0), 1080); // 18:00

    const preview = column.querySelector('[data-koyomi="timegrid-preview"]');
    expect(preview).not.toBeNull();
    expect(preview).toHaveAttribute('data-kind', 'resize');
    const style = (preview as HTMLElement).style;
    expect(style.top).toBe('75%'); // 1080/1440*100
    // 実際の終了（翌日02:00）は表示日より後のため 1440 分側（height 込みで 100%）にクランプされる
    expect(style.height).toBe('25%'); // (1440-1080)/1440*100

    releasePointer(columnCenterX(0), 1080);
  });
});

describe('useResourceGridDrag - isAllDayPreviewTarget（終日プレビューの対象列）', () => {
  it('終日アイテムの列間移動中、移動先の列にのみ data-koyomi-preview-target が付く', () => {
    const event: CalendarEvent = {
      id: 'ev-allday-preview',
      title: '休暇',
      start: DAY,
      end: NEXT_DAY,
      allDay: true,
      resourceId: 'room-a',
    };
    const { container } = renderHarness({ resources: [ROOM_A, ROOM_B], events: [event] });
    mockAllColumnRects(container);
    const allDayItemEl = container.querySelector('[data-koyomi="allday-event"]');
    if (allDayItemEl === null) {
      throw new Error('終日アイテムが見つかりません');
    }
    const allDayCells = container.querySelectorAll('[data-koyomi="resource-allday-cell"]');

    firePointerDown(allDayItemEl, columnCenterX(0), 10);
    movePointer(columnCenterX(1), 10);

    expect(allDayCells[0]).not.toHaveAttribute('data-koyomi-preview-target');
    expect(allDayCells[1]).toHaveAttribute('data-koyomi-preview-target', 'true');

    releasePointer(columnCenterX(1), 10);
  });
});

describe('useResourceGridDrag - pointercancel によるキャンセル', () => {
  it('ドラッグ中に pointercancel が発生するとキャンセルされ、イベントは変更されない（コミットもされない）', () => {
    const event: CalendarEvent = {
      id: 'ev-pointercancel',
      title: '会議',
      start: `${DAY}T10:00`,
      end: `${DAY}T11:00`,
      resourceId: 'room-a',
    };
    const { container, sink } = renderHarness({ resources: [ROOM_A, ROOM_B], events: [event] });
    mockAllColumnRects(container);
    const eventEl = getEventElement(container, 'ev-pointercancel', `${DAY}T10:00`);

    firePointerDown(eventEl, columnCenterX(0), 600);
    movePointer(columnCenterX(1), 720);
    expect(sink.current?.state.dragPreview).not.toBeNull();

    firePointerCancel();

    expect(sink.current?.state.dragPreview).toBeNull();

    // pointercancel 後は document のリスナーが外れているため、以降の pointerup は無視される
    releasePointer(columnCenterX(1), 720);

    const events = sink.current?.api.getEvents() ?? [];
    // 変更されていないため、ソースイベントの start/end は元の文字列のまま
    expect(events[0]).toMatchObject({
      start: `${DAY}T10:00`,
      end: `${DAY}T11:00`,
      resourceId: 'room-a',
    });
  });
});

describe('useResourceGridDrag - 適用前フック（onBeforeSelectRange / onBeforeEventChange / onBeforeEventDelete）', () => {
  it('onBeforeSelectRange が false を返すと、空き領域のクリック作成は行われず onSelectRange も呼ばれない', () => {
    const onBeforeSelectRange = vi.fn().mockReturnValue(false);
    const onSelectRange = vi.fn();
    const { container, sink } = renderHarness({
      resources: [ROOM_A, ROOM_B],
      callbacks: { onBeforeSelectRange, onSelectRange },
    });
    mockAllColumnRects(container);
    const roomBColumn = container.querySelectorAll('[data-koyomi="resource-column"]')[1];
    if (roomBColumn === undefined) {
      throw new Error('room-b 列が見つかりません');
    }
    const x = columnCenterX(1);

    firePointerDown(roomBColumn, x, 600); // 10:00
    releasePointer(x, 600);

    expect(onBeforeSelectRange).toHaveBeenCalledWith({
      range: { start: at(`${DAY}T10:00`), end: at(`${DAY}T11:00`) },
      allDay: false,
      resourceId: 'room-b',
    });
    expect(onSelectRange).not.toHaveBeenCalled();
    expect(sink.current?.api.getEvents()).toHaveLength(0);
  });

  it('onBeforeSelectRange が Promise<false> を返す場合も、終日セルのクリック作成が拒否される', async () => {
    const onBeforeSelectRange = vi.fn().mockResolvedValue(false);
    const { container, sink } = renderHarness({
      resources: [ROOM_A, ROOM_B],
      callbacks: { onBeforeSelectRange },
    });
    const allDayCells = container.querySelectorAll('[data-koyomi="resource-allday-cell"]');
    const roomBCell = allDayCells[1];
    if (roomBCell === undefined) {
      throw new Error('room-b の終日セルが見つかりません');
    }

    await act(async () => {
      fireEvent.click(roomBCell);
    });

    expect(sink.current?.api.getEvents()).toHaveLength(0);
  });

  it('onBeforeSelectRange が true を返す（または省略する）と従来どおり作成される', () => {
    const onBeforeSelectRange = vi.fn().mockReturnValue(true);
    const { container, sink } = renderHarness({
      resources: [ROOM_A, ROOM_B],
      callbacks: { onBeforeSelectRange },
    });
    mockAllColumnRects(container);
    const roomBColumn = container.querySelectorAll('[data-koyomi="resource-column"]')[1];
    if (roomBColumn === undefined) {
      throw new Error('room-b 列が見つかりません');
    }
    const x = columnCenterX(1);

    firePointerDown(roomBColumn, x, 600);
    releasePointer(x, 600);

    expect(sink.current?.api.getEvents()).toHaveLength(1);
  });

  it('onBeforeEventChange が false を返すと、列をまたぐ移動は適用されず onEventChange も呼ばれない', () => {
    const onBeforeEventChange = vi.fn().mockReturnValue(false);
    const onEventChange = vi.fn();
    const event: CalendarEvent = {
      id: 'ev-before-change-move',
      title: '会議',
      start: `${DAY}T10:00`,
      end: `${DAY}T11:00`,
      resourceId: 'room-a',
    };
    const { container, sink } = renderHarness({
      resources: [ROOM_A, ROOM_B],
      events: [event],
      callbacks: { onBeforeEventChange, onEventChange },
    });
    mockAllColumnRects(container);
    const eventEl = getEventElement(container, 'ev-before-change-move', `${DAY}T10:00`);

    firePointerDown(eventEl, columnCenterX(0), 600); // room-a 10:00
    movePointer(columnCenterX(1), 660); // room-b 11:00
    releasePointer(columnCenterX(1), 660);

    expect(onBeforeEventChange).toHaveBeenCalledWith({
      occurrence: expect.objectContaining({ eventId: 'ev-before-change-move' }),
      range: { start: at(`${DAY}T11:00`), end: at(`${DAY}T12:00`) },
      allDay: false,
      resourceId: 'room-b',
      action: 'move',
    });
    expect(onEventChange).not.toHaveBeenCalled();
    expect(sink.current?.api.getEvents()).toEqual([event]);
  });

  it('onBeforeEventChange が Promise<false> を返すと、終日アイテムの列間移動（allday-move、action: "move"）も適用されない', async () => {
    const onBeforeEventChange = vi.fn().mockResolvedValue(false);
    const onEventChange = vi.fn();
    const event: CalendarEvent = {
      id: 'ev-before-change-allday',
      title: '休暇',
      start: DAY,
      end: NEXT_DAY,
      allDay: true,
      resourceId: 'room-a',
    };
    const { container, sink } = renderHarness({
      resources: [ROOM_A, ROOM_B],
      events: [event],
      callbacks: { onBeforeEventChange, onEventChange },
    });
    mockAllColumnRects(container);
    const allDayItemEl = container.querySelector('[data-koyomi="allday-event"]');
    if (allDayItemEl === null) {
      throw new Error('終日アイテムが見つかりません');
    }

    firePointerDown(allDayItemEl, columnCenterX(0), 10);
    movePointer(columnCenterX(1), 10);
    await act(async () => {
      releasePointer(columnCenterX(1), 10);
    });

    expect(onBeforeEventChange).toHaveBeenCalledWith(
      expect.objectContaining({ allDay: true, resourceId: 'room-b', action: 'move' }),
    );
    expect(onEventChange).not.toHaveBeenCalled();
    expect(sink.current?.api.getEvents()).toEqual([event]);
  });

  it('onBeforeEventChange が false を返すと、矢印キーによる移動（キーボード）も適用されない', async () => {
    const onBeforeEventChange = vi.fn().mockReturnValue(false);
    const onEventChange = vi.fn();
    const event: CalendarEvent = {
      id: 'ev-before-change-arrow',
      title: '会議',
      start: `${DAY}T10:00`,
      end: `${DAY}T11:00`,
      resourceId: 'room-a',
    };
    const { container, sink } = renderHarness({
      resources: [ROOM_A, ROOM_B],
      events: [event],
      callbacks: { onBeforeEventChange, onEventChange },
    });
    const eventEl = getEventElement(container, 'ev-before-change-arrow', `${DAY}T10:00`);

    await act(async () => {
      fireEvent.keyDown(eventEl, { key: 'ArrowDown' });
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
      title: '会議',
      start: `${DAY}T10:00`,
      end: `${DAY}T11:00`,
      resourceId: 'room-a',
    };
    const { container, sink } = renderHarness({
      resources: [ROOM_A, ROOM_B],
      events: [event],
      callbacks: { onBeforeEventDelete, onEventDelete },
    });
    const eventEl = getEventElement(container, 'ev-before-delete', `${DAY}T10:00`);

    fireEvent.keyDown(eventEl, { key: 'Delete' });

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
      title: '会議',
      start: `${DAY}T10:00`,
      end: `${DAY}T11:00`,
      resourceId: 'room-a',
    };
    const { container, sink } = renderHarness({
      resources: [ROOM_A, ROOM_B],
      events: [event],
      callbacks: { onBeforeEventDelete },
    });
    const eventEl = getEventElement(container, 'ev-before-delete-async', `${DAY}T10:00`);

    await act(async () => {
      fireEvent.keyDown(eventEl, { key: 'Backspace' });
    });

    expect(sink.current?.api.getEvents()).toHaveLength(1);
  });
});

describe('useResourceGridDrag - 宣言的な重なり・配置制約', () => {
  it('eventOverlap: false では同一列内で既存イベントと重なる移動が拒否され、dragPreview.invalid が true になる', () => {
    const existing: CalendarEvent = {
      id: 'existing',
      title: '既存',
      start: `${DAY}T11:00`,
      end: `${DAY}T12:00`,
      resourceId: 'room-a',
    };
    const moving: CalendarEvent = {
      id: 'moving',
      title: '対象',
      start: `${DAY}T09:00`,
      end: `${DAY}T10:00`,
      resourceId: 'room-a',
    };
    const onEventChange = vi.fn();
    const { container, sink } = renderHarness({
      resources: [ROOM_A],
      events: [existing, moving],
      callbacks: { onEventChange },
      eventOverlap: false,
    });
    mockAllColumnRects(container);
    const eventEl = getEventElement(container, 'moving', `${DAY}T09:00`);

    firePointerDown(eventEl, columnCenterX(0), 540); // room-a 列 9:00
    movePointer(columnCenterX(0), 660); // room-a 列 11:00（既存と重なる）
    expect(sink.current?.state.dragPreview?.invalid).toBe(true);

    releasePointer(columnCenterX(0), 660);
    expect(onEventChange).not.toHaveBeenCalled();
    expect(sink.current?.api.getEvents().find((e) => e.id === 'moving')).toMatchObject({
      start: `${DAY}T09:00`,
    });
  });

  it('列をまたぐ移動でも移動先の列のブロッカーで判定される（別列は重ならないため許可される）', () => {
    const existing: CalendarEvent = {
      id: 'existing',
      title: '既存',
      start: `${DAY}T11:00`,
      end: `${DAY}T12:00`,
      resourceId: 'room-a',
    };
    const moving: CalendarEvent = {
      id: 'moving',
      title: '対象',
      start: `${DAY}T11:00`,
      end: `${DAY}T12:00`,
      resourceId: 'room-b',
    };
    const onEventChange = vi.fn();
    const { container, sink } = renderHarness({
      resources: [ROOM_A, ROOM_B],
      events: [existing, moving],
      callbacks: { onEventChange },
      eventOverlap: false,
    });
    mockAllColumnRects(container);
    const eventEl = getEventElement(container, 'moving', `${DAY}T11:00`);

    // room-b 列内（同じ時間帯だが他に何もない）で少しだけ移動させる（列は変えない）
    firePointerDown(eventEl, columnCenterX(1), 660); // room-b 列 11:00
    movePointer(columnCenterX(1), 720); // room-b 列 12:00（+1h、room-a の既存とは無関係）
    expect(sink.current?.state.dragPreview?.invalid).toBeUndefined();

    releasePointer(columnCenterX(1), 720);
    expect(onEventChange).toHaveBeenCalledTimes(1);
  });

  it('動かす側・重ねられる側の両方が overlap: true なら、eventOverlap: false でも同一列内で重ねられる', () => {
    const existing: CalendarEvent = {
      id: 'existing',
      title: '既存',
      start: `${DAY}T11:00`,
      end: `${DAY}T12:00`,
      resourceId: 'room-a',
      overlap: true,
    };
    const moving: CalendarEvent = {
      id: 'moving',
      title: '対象',
      start: `${DAY}T09:00`,
      end: `${DAY}T10:00`,
      resourceId: 'room-a',
      overlap: true,
    };
    const onEventChange = vi.fn();
    const { container, sink } = renderHarness({
      resources: [ROOM_A],
      events: [existing, moving],
      callbacks: { onEventChange },
      eventOverlap: false,
    });
    mockAllColumnRects(container);
    const eventEl = getEventElement(container, 'moving', `${DAY}T09:00`);

    firePointerDown(eventEl, columnCenterX(0), 540);
    movePointer(columnCenterX(0), 660);
    releasePointer(columnCenterX(0), 660);

    expect(onEventChange).toHaveBeenCalledTimes(1);
    expect(sink.current?.api.getEvents().find((e) => e.id === 'moving')).toMatchObject({
      start: at(`${DAY}T11:00`),
    });
  });

  it("eventConstraint: 'businessHours' で営業時間外への移動は拒否される", () => {
    const businessHours: BusinessHoursRule[] = [
      { daysOfWeek: [0, 1, 2, 3, 4, 5, 6], startTime: '09:00', endTime: '18:00' },
    ];
    const event: CalendarEvent = {
      id: 'constrained',
      title: 'MTG',
      start: `${DAY}T10:00`,
      end: `${DAY}T11:00`,
      resourceId: 'room-a',
    };
    const onEventChange = vi.fn();
    const { container, sink } = renderHarness({
      resources: [ROOM_A],
      events: [event],
      callbacks: { onEventChange },
      eventConstraint: 'businessHours',
      businessHours,
    });
    mockAllColumnRects(container);
    const eventEl = getEventElement(container, 'constrained', `${DAY}T10:00`);

    firePointerDown(eventEl, columnCenterX(0), 600); // 10:00
    movePointer(columnCenterX(0), 1140); // 19:00（営業時間外）
    expect(sink.current?.state.dragPreview?.invalid).toBe(true);

    releasePointer(columnCenterX(0), 1140);
    expect(onEventChange).not.toHaveBeenCalled();
    expect(sink.current?.api.getEvents().find((e) => e.id === 'constrained')).toMatchObject({
      start: `${DAY}T10:00`,
    });
  });

  it('終日アイテムの列間移動でも eventOverlap: false による拒否の対象になる', () => {
    const existingAllDay: CalendarEvent = {
      id: 'existing-allday',
      title: '既存終日',
      start: DAY,
      end: NEXT_DAY,
      allDay: true,
      resourceId: 'room-b',
    };
    const movingAllDay: CalendarEvent = {
      id: 'moving-allday',
      title: '対象終日',
      start: DAY,
      end: NEXT_DAY,
      allDay: true,
      resourceId: 'room-a',
    };
    const onEventChange = vi.fn();
    const { container, sink } = renderHarness({
      resources: [ROOM_A, ROOM_B],
      events: [existingAllDay, movingAllDay],
      callbacks: { onEventChange },
      eventOverlap: false,
    });
    mockAllColumnRects(container);
    const eventEl = getEventElement(container, 'moving-allday', DAY);

    firePointerDown(eventEl, columnCenterX(0), 10); // room-a 列（終日行相当）
    movePointer(columnCenterX(1), 10); // room-b 列（既存終日と重なる）
    releasePointer(columnCenterX(1), 10);

    expect(onEventChange).not.toHaveBeenCalled();
    expect(sink.current?.api.getEvents().find((e) => e.id === 'moving-allday')).toMatchObject({
      resourceId: 'room-a',
    });
  });

  it('空き領域からの新規作成も eventOverlap: false による拒否の対象になる', () => {
    const existing: CalendarEvent = {
      id: 'existing',
      title: '既存',
      start: `${DAY}T10:00`,
      end: `${DAY}T11:00`,
      resourceId: 'room-a',
    };
    const { container, sink } = renderHarness({
      resources: [ROOM_A],
      events: [existing],
      eventOverlap: false,
    });
    mockAllColumnRects(container);
    const columns = container.querySelectorAll('[data-koyomi="resource-column"]');
    const roomAColumn = columns[0];
    if (roomAColumn === undefined) {
      throw new Error('列が見つかりません');
    }

    firePointerDown(roomAColumn, columnCenterX(0), 630); // 10:30（既存と重なる）
    releasePointer(columnCenterX(0), 630);

    expect(sink.current?.api.getEvents()).toHaveLength(1);
  });

  it('矢印キーによる移動も eventOverlap: false による拒否の対象になる', () => {
    const existing: CalendarEvent = {
      id: 'existing',
      title: '既存',
      start: `${DAY}T11:00`,
      end: `${DAY}T12:00`,
      resourceId: 'room-a',
    };
    const moving: CalendarEvent = {
      id: 'moving',
      title: '対象',
      start: `${DAY}T10:00`,
      end: `${DAY}T11:00`,
      resourceId: 'room-a',
    };
    const onEventChange = vi.fn();
    const { container } = renderHarness({
      resources: [ROOM_A],
      events: [existing, moving],
      callbacks: { onEventChange },
      eventOverlap: false,
      snapMinutes: 60,
    });
    const eventEl = getEventElement(container, 'moving', `${DAY}T10:00`);

    // ArrowDown で +60 分（10:00〜11:00 → 11:00〜12:00）。既存イベントと重なるため拒否される
    fireEvent.keyDown(eventEl, { key: 'ArrowDown' });

    expect(onEventChange).not.toHaveBeenCalled();
  });

  it('矢印キーによる移動は表示時間帯（slotMinTime/slotMaxTime）外にある同一列の既存イベントとの重なりも拒否され、別列なら許可される（ビューモデルに描画されない予定が対象）', () => {
    // slotMaxTime: '18:00' の表示時間帯外（19:00〜20:00）にある既存イベントは
    // room-a 列の column.items に含まれず、ビューモデル由来のブロッカー収集では見えない。
    const existingHidden: CalendarEvent = {
      id: 'existing-hidden',
      title: '既存（表示時間帯外）',
      start: `${DAY}T19:00`,
      end: `${DAY}T20:00`,
      resourceId: 'room-a',
    };
    const movingSameRoom: CalendarEvent = {
      id: 'moving-same-room',
      title: '対象（同列）',
      start: `${DAY}T17:00`,
      end: `${DAY}T18:00`,
      resourceId: 'room-a',
    };
    const movingOtherRoom: CalendarEvent = {
      id: 'moving-other-room',
      title: '対象（別列）',
      start: `${DAY}T17:00`,
      end: `${DAY}T18:00`,
      resourceId: 'room-b',
    };
    const onEventChange = vi.fn();
    const { container } = renderHarness({
      resources: [ROOM_A, ROOM_B],
      events: [existingHidden, movingSameRoom, movingOtherRoom],
      callbacks: { onEventChange },
      eventOverlap: false,
      slotMinTime: '08:00',
      slotMaxTime: '18:00',
      snapMinutes: 120,
    });

    // 同一列（room-a）: ArrowDown で 17:00〜18:00 → 19:00〜20:00。表示時間帯外の
    // 既存イベントと完全に重なるため拒否される
    const sameRoomEl = getEventElement(container, 'moving-same-room', `${DAY}T17:00`);
    fireEvent.keyDown(sameRoomEl, { key: 'ArrowDown' });
    expect(onEventChange).not.toHaveBeenCalled();

    // 別列（room-b）: 同じ移動でも room-a のブロッカーは対象外なので許可される
    const otherRoomEl = getEventElement(container, 'moving-other-room', `${DAY}T17:00`);
    fireEvent.keyDown(otherRoomEl, { key: 'ArrowDown' });
    expect(onEventChange).toHaveBeenCalledTimes(1);
  });
});

describe('useResourceGridDrag - 複数日表示（resourceViewDays）', () => {
  // resources: [ROOM_A, ROOM_B]、resourceViewDays: 2 のとき、列は
  // [room-a@7/15, room-a@7/16, room-b@7/15, room-b@7/16] の並び（DOM 順 = 列順）

  it('イベントドラッグで別リソースの別日の列へ移動すると、日付と resourceId の変更が 1 回の updateEvent に合成される', () => {
    const event: CalendarEvent = {
      id: 'ev-cross-day-move',
      title: '会議',
      start: `${DAY}T10:00`,
      end: `${DAY}T11:00`,
      resourceId: 'room-a',
    };
    const { container, sink } = renderHarness({
      resources: [ROOM_A, ROOM_B],
      resourceViewDays: 2,
      events: [event],
    });
    mockAllColumnRects(container);
    const eventEl = getEventElement(container, 'ev-cross-day-move', `${DAY}T10:00`);
    if (sink.current === null) {
      throw new Error('sink が設定されていません');
    }
    const updateEventSpy = vi.spyOn(sink.current.api, 'updateEvent');

    firePointerDown(eventEl, columnCenterX(0), 600); // room-a@7/15 の 10:00 を掴む
    movePointer(columnCenterX(3), 600); // room-b@7/16 の 10:00 へ（時刻は同じ）
    releasePointer(columnCenterX(3), 600);

    expect(updateEventSpy).toHaveBeenCalledTimes(1);
    expect(updateEventSpy).toHaveBeenCalledWith(
      'ev-cross-day-move',
      { start: at(`${NEXT_DAY}T10:00`), end: at(`${NEXT_DAY}T11:00`), resourceId: 'room-b' },
      undefined,
    );
  });

  it('同一リソース内の別日の列への移動は日付だけが変わる（resourceId は不変）', () => {
    const event: CalendarEvent = {
      id: 'ev-same-resource-day-move',
      title: '会議',
      start: `${DAY}T10:00`,
      end: `${DAY}T11:00`,
      resourceId: 'room-a',
    };
    const { container, sink } = renderHarness({
      resources: [ROOM_A, ROOM_B],
      resourceViewDays: 2,
      events: [event],
    });
    mockAllColumnRects(container);
    const eventEl = getEventElement(container, 'ev-same-resource-day-move', `${DAY}T10:00`);

    firePointerDown(eventEl, columnCenterX(0), 600); // room-a@7/15 の 10:00
    movePointer(columnCenterX(1), 600); // room-a@7/16 の 10:00
    releasePointer(columnCenterX(1), 600);

    const events = sink.current?.api.getEvents() ?? [];
    expect(events[0]).toMatchObject({
      start: at(`${NEXT_DAY}T10:00`),
      end: at(`${NEXT_DAY}T11:00`),
      resourceId: 'room-a',
    });
  });

  it('終日アイテムのドラッグで別日の列へ移動すると開始・終了が日数分シフトする', () => {
    const event: CalendarEvent = {
      id: 'ev-allday-day-move',
      title: '休暇',
      start: DAY,
      end: NEXT_DAY,
      allDay: true,
      resourceId: 'room-a',
    };
    const { container, sink } = renderHarness({
      resources: [ROOM_A, ROOM_B],
      resourceViewDays: 2,
      events: [event],
    });
    mockAllColumnRects(container);
    const allDayItems = container.querySelectorAll('[data-koyomi="allday-event"]');
    const firstItem = allDayItems[0];
    if (firstItem === undefined) {
      throw new Error('終日アイテムが見つかりません');
    }

    firePointerDown(firstItem, columnCenterX(0), 10); // room-a@7/15
    movePointer(columnCenterX(1), 10); // room-a@7/16
    releasePointer(columnCenterX(1), 10);

    // 終日イベントの移動はタイムゾーンに依存しない日付キー文字列で書き込まれる
    const events = sink.current?.api.getEvents() ?? [];
    expect(events[0]).toMatchObject({
      start: NEXT_DAY,
      end: '2026-07-17',
      allDay: true,
      resourceId: 'room-a',
    });
  });

  it('終日アイテムのドラッグで別リソースの別日の列へ移動すると、日数シフトと resourceId 変更が合成される', () => {
    const event: CalendarEvent = {
      id: 'ev-allday-cross-move',
      title: '休暇',
      start: DAY,
      end: NEXT_DAY,
      allDay: true,
      resourceId: 'room-a',
    };
    const { container, sink } = renderHarness({
      resources: [ROOM_A, ROOM_B],
      resourceViewDays: 2,
      events: [event],
    });
    mockAllColumnRects(container);
    const firstItem = container.querySelector('[data-koyomi="allday-event"]');
    if (firstItem === null) {
      throw new Error('終日アイテムが見つかりません');
    }

    firePointerDown(firstItem, columnCenterX(0), 10); // room-a@7/15
    movePointer(columnCenterX(3), 10); // room-b@7/16
    releasePointer(columnCenterX(3), 10);

    // 終日イベントの移動はタイムゾーンに依存しない日付キー文字列で書き込まれる
    const events = sink.current?.api.getEvents() ?? [];
    expect(events[0]).toMatchObject({
      start: NEXT_DAY,
      end: '2026-07-17',
      allDay: true,
      resourceId: 'room-b',
    });
  });

  it('作成ドラッグは開始列の日に固定される（ポインタが別日の列へ入っても日は変わらない）', () => {
    const { container, sink } = renderHarness({
      resources: [ROOM_A, ROOM_B],
      resourceViewDays: 2,
    });
    mockAllColumnRects(container);
    const columns = container.querySelectorAll('[data-koyomi="resource-column"]');
    const secondDayColumn = columns[1]; // room-a@7/16
    if (secondDayColumn === undefined) {
      throw new Error('room-a@7/16 列が見つかりません');
    }

    firePointerDown(secondDayColumn, columnCenterX(1), 600); // 7/16 10:00
    movePointer(columnCenterX(0), 690); // 別日の列（room-a@7/15）の 11:30 相当へ
    releasePointer(columnCenterX(0), 690);

    const events = sink.current?.api.getEvents() ?? [];
    expect(events).toHaveLength(1);
    // 日は開始列（7/16）に固定され、縦方向の 11:30 だけが反映される
    expect(events[0]).toMatchObject({
      start: at(`${NEXT_DAY}T10:00`),
      end: at(`${NEXT_DAY}T11:30`),
      resourceId: 'room-a',
    });
  });

  it('終日セルのクリックはその列の日の 1 日分の終日イベントを作成する', () => {
    const { container, sink } = renderHarness({
      resources: [ROOM_A, ROOM_B],
      resourceViewDays: 2,
    });
    const allDayCells = container.querySelectorAll('[data-koyomi="resource-allday-cell"]');
    const secondDayCell = allDayCells[1]; // room-a@7/16
    if (secondDayCell === undefined) {
      throw new Error('room-a@7/16 の終日セルが見つかりません');
    }

    fireEvent.click(secondDayCell);

    const events = sink.current?.api.getEvents() ?? [];
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      allDay: true,
      start: at(`${NEXT_DAY}T00:00`),
      end: at('2026-07-17T00:00'),
      resourceId: 'room-a',
    });
  });

  it('移動ドラッグ中のプレビューは移動先の（リソース, 日）の列にのみ出現する', () => {
    const event: CalendarEvent = {
      id: 'ev-preview-day',
      title: '会議',
      start: `${DAY}T10:00`,
      end: `${DAY}T11:00`,
      resourceId: 'room-a',
    };
    const { container } = renderHarness({
      resources: [ROOM_A, ROOM_B],
      resourceViewDays: 2,
      events: [event],
    });
    mockAllColumnRects(container);
    const eventEl = getEventElement(container, 'ev-preview-day', `${DAY}T10:00`);
    const columns = container.querySelectorAll('[data-koyomi="resource-column"]');

    firePointerDown(eventEl, columnCenterX(0), 600); // room-a@7/15 の 10:00
    movePointer(columnCenterX(1), 600); // room-a@7/16 の 10:00

    expect(columns[0]?.querySelector('[data-koyomi="timegrid-preview"]')).toBeNull();
    expect(columns[1]?.querySelector('[data-koyomi="timegrid-preview"]')).not.toBeNull();
    expect(columns[2]?.querySelector('[data-koyomi="timegrid-preview"]')).toBeNull();
    expect(columns[3]?.querySelector('[data-koyomi="timegrid-preview"]')).toBeNull();

    releasePointer(columnCenterX(1), 600);
  });

  it('ArrowRight は同一リソース内の翌日の列へ移動する（時間帯は同じまま日付 +1）', async () => {
    const event: CalendarEvent = {
      id: 'ev-arrow-next-day',
      title: '会議',
      start: `${DAY}T10:00`,
      end: `${DAY}T11:00`,
      resourceId: 'room-a',
    };
    const { container, sink } = renderHarness({
      resources: [ROOM_A, ROOM_B],
      resourceViewDays: 2,
      events: [event],
    });
    const eventEl = getEventElement(container, 'ev-arrow-next-day', `${DAY}T10:00`);

    await act(async () => {
      fireEvent.keyDown(eventEl, { key: 'ArrowRight' });
    });

    const events = sink.current?.api.getEvents() ?? [];
    expect(events[0]).toMatchObject({
      start: at(`${NEXT_DAY}T10:00`),
      end: at(`${NEXT_DAY}T11:00`),
      resourceId: 'room-a',
    });
  });

  it('リソースの最終日の列で ArrowRight を押すと、次のリソースの先頭日の列へ移動する（視覚上の隣の列）', async () => {
    const event: CalendarEvent = {
      id: 'ev-arrow-next-resource',
      title: '会議',
      start: `${NEXT_DAY}T10:00`,
      end: `${NEXT_DAY}T11:00`,
      resourceId: 'room-a',
    };
    const { container, sink } = renderHarness({
      resources: [ROOM_A, ROOM_B],
      resourceViewDays: 2,
      events: [event],
    });
    const eventEl = getEventElement(container, 'ev-arrow-next-resource', `${NEXT_DAY}T10:00`);

    await act(async () => {
      fireEvent.keyDown(eventEl, { key: 'ArrowRight' });
    });

    const events = sink.current?.api.getEvents() ?? [];
    // room-a@7/16 の視覚上の右隣は room-b@7/15（日付 -1・リソース変更が合成される）
    expect(events[0]).toMatchObject({
      start: at(`${DAY}T10:00`),
      end: at(`${DAY}T11:00`),
      resourceId: 'room-b',
    });
  });

  it('ArrowLeft は同一リソース内の前日の列へ移動し、先頭の列では何も変更しない', async () => {
    const event: CalendarEvent = {
      id: 'ev-arrow-prev-day',
      title: '会議',
      start: `${NEXT_DAY}T10:00`,
      end: `${NEXT_DAY}T11:00`,
      resourceId: 'room-a',
    };
    const { container, sink } = renderHarness({
      resources: [ROOM_A, ROOM_B],
      resourceViewDays: 2,
      events: [event],
    });
    const eventEl = getEventElement(container, 'ev-arrow-prev-day', `${NEXT_DAY}T10:00`);

    await act(async () => {
      fireEvent.keyDown(eventEl, { key: 'ArrowLeft' });
    });

    let events = sink.current?.api.getEvents() ?? [];
    expect(events[0]).toMatchObject({
      start: at(`${DAY}T10:00`),
      end: at(`${DAY}T11:00`),
      resourceId: 'room-a',
    });

    // 先頭の列（room-a@7/15）でさらに ArrowLeft → 隣が無いため変更されない
    const movedEl = getEventElement(container, 'ev-arrow-prev-day', `${DAY}T10:00`);
    await act(async () => {
      fireEvent.keyDown(movedEl, { key: 'ArrowLeft' });
    });
    events = sink.current?.api.getEvents() ?? [];
    expect(events[0]).toMatchObject({
      start: at(`${DAY}T10:00`),
      resourceId: 'room-a',
    });
  });

  it('終日アイテムの ArrowRight も翌日の列へ移動する（日数シフト）', async () => {
    const event: CalendarEvent = {
      id: 'ev-allday-arrow',
      title: '休暇',
      start: DAY,
      end: NEXT_DAY,
      allDay: true,
      resourceId: 'room-a',
    };
    const { container, sink } = renderHarness({
      resources: [ROOM_A, ROOM_B],
      resourceViewDays: 2,
      events: [event],
    });
    const firstItem = container.querySelector('[data-koyomi="allday-event"]');
    if (firstItem === null) {
      throw new Error('終日アイテムが見つかりません');
    }

    await act(async () => {
      fireEvent.keyDown(firstItem, { key: 'ArrowRight' });
    });

    // 終日イベントの移動はタイムゾーンに依存しない日付キー文字列で書き込まれる
    const events = sink.current?.api.getEvents() ?? [];
    expect(events[0]).toMatchObject({
      start: NEXT_DAY,
      end: '2026-07-17',
      allDay: true,
      resourceId: 'room-a',
    });
  });

  it('終日アイテムの列間移動中、日をまたぐプレビュー対象の終日セルにのみ data-koyomi-preview-target が付く', () => {
    const event: CalendarEvent = {
      id: 'ev-allday-preview-day',
      title: '休暇',
      start: DAY,
      end: NEXT_DAY,
      allDay: true,
      resourceId: 'room-a',
    };
    const { container } = renderHarness({
      resources: [ROOM_A, ROOM_B],
      resourceViewDays: 2,
      events: [event],
    });
    mockAllColumnRects(container);
    const firstItem = container.querySelector('[data-koyomi="allday-event"]');
    if (firstItem === null) {
      throw new Error('終日アイテムが見つかりません');
    }
    const allDayCells = container.querySelectorAll('[data-koyomi="resource-allday-cell"]');

    firePointerDown(firstItem, columnCenterX(0), 10); // room-a@7/15
    movePointer(columnCenterX(1), 10); // room-a@7/16 へ（+1 日）

    // シフト後の範囲（7/16〜7/17）は room-a@7/16 の列にのみ重なる
    expect(allDayCells[0]).not.toHaveAttribute('data-koyomi-preview-target');
    expect(allDayCells[1]).toHaveAttribute('data-koyomi-preview-target', 'true');
    expect(allDayCells[2]).not.toHaveAttribute('data-koyomi-preview-target');
    expect(allDayCells[3]).not.toHaveAttribute('data-koyomi-preview-target');

    releasePointer(columnCenterX(1), 10);
  });

  it('resource-column / resource-allday-cell には列の日付キーが data-koyomi-date として付く', () => {
    const { container } = renderHarness({
      resources: [ROOM_A],
      resourceViewDays: 2,
      unassignedLane: 'always',
    });
    const columns = container.querySelectorAll('[data-koyomi="resource-column"]');
    expect(columns[0]).toHaveAttribute('data-koyomi-date', DAY);
    expect(columns[1]).toHaveAttribute('data-koyomi-date', NEXT_DAY);
    const cells = container.querySelectorAll('[data-koyomi="resource-allday-cell"]');
    expect(cells[0]).toHaveAttribute('data-koyomi-date', DAY);
    expect(cells[1]).toHaveAttribute('data-koyomi-date', NEXT_DAY);
  });
});

describe('useResourceGridDrag - 拒否通知（onOperationRejected）', () => {
  it('eventOverlap: false による移動の拒否で、reason: "constraint" で呼ばれる', () => {
    const existing: CalendarEvent = {
      id: 'existing',
      title: '既存',
      start: `${DAY}T11:00`,
      end: `${DAY}T12:00`,
      resourceId: 'room-a',
    };
    const moving: CalendarEvent = {
      id: 'moving',
      title: '対象',
      start: `${DAY}T09:00`,
      end: `${DAY}T10:00`,
      resourceId: 'room-a',
    };
    const onOperationRejected = vi.fn();
    const { container } = renderHarness({
      resources: [ROOM_A],
      events: [existing, moving],
      callbacks: { onOperationRejected },
      eventOverlap: false,
    });
    mockAllColumnRects(container);
    const eventEl = getEventElement(container, 'moving', `${DAY}T09:00`);

    firePointerDown(eventEl, columnCenterX(0), 540); // room-a 列 9:00
    movePointer(columnCenterX(0), 660); // room-a 列 11:00（既存と重なる）
    releasePointer(columnCenterX(0), 660);

    expect(onOperationRejected).toHaveBeenCalledTimes(1);
    expect(onOperationRejected).toHaveBeenCalledWith({
      action: 'move',
      reason: 'constraint',
      occurrence: expect.objectContaining({ eventId: 'moving' }),
    });
  });

  it('onBeforeEventChange が false を返す列をまたぐ移動の拒否で、reason: "rejected" で呼ばれる', () => {
    const onBeforeEventChange = vi.fn().mockReturnValue(false);
    const onOperationRejected = vi.fn();
    const event: CalendarEvent = {
      id: 'ev-rejected-move',
      title: '会議',
      start: `${DAY}T10:00`,
      end: `${DAY}T11:00`,
      resourceId: 'room-a',
    };
    const { container } = renderHarness({
      resources: [ROOM_A, ROOM_B],
      events: [event],
      callbacks: { onBeforeEventChange, onOperationRejected },
    });
    mockAllColumnRects(container);
    const eventEl = getEventElement(container, 'ev-rejected-move', `${DAY}T10:00`);

    firePointerDown(eventEl, columnCenterX(0), 600); // room-a 10:00
    movePointer(columnCenterX(1), 660); // room-b 11:00
    releasePointer(columnCenterX(1), 660);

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
      start: `${DAY}T10:00`,
      end: `${DAY}T11:00`,
      resourceId: 'room-a',
    };
    const onOperationRejected = vi.fn();
    const { container } = renderHarness({
      resources: [ROOM_A],
      events: [existing],
      callbacks: { onOperationRejected },
      eventOverlap: false,
    });
    mockAllColumnRects(container);
    const columns = container.querySelectorAll('[data-koyomi="resource-column"]');
    const roomAColumn = columns[0];
    if (roomAColumn === undefined) {
      throw new Error('列が見つかりません');
    }

    firePointerDown(roomAColumn, columnCenterX(0), 630); // 10:30（既存と重なる）
    releasePointer(columnCenterX(0), 630);

    expect(onOperationRejected).toHaveBeenCalledTimes(1);
    expect(onOperationRejected).toHaveBeenCalledWith({ action: 'create', reason: 'constraint' });
  });

  it('onBeforeSelectRange が false を返す空き領域クリック作成の拒否で、reason: "rejected"・occurrence 省略で呼ばれる', () => {
    const onBeforeSelectRange = vi.fn().mockReturnValue(false);
    const onOperationRejected = vi.fn();
    const { container } = renderHarness({
      resources: [ROOM_A, ROOM_B],
      callbacks: { onBeforeSelectRange, onOperationRejected },
    });
    mockAllColumnRects(container);
    const roomBColumn = container.querySelectorAll('[data-koyomi="resource-column"]')[1];
    if (roomBColumn === undefined) {
      throw new Error('room-b 列が見つかりません');
    }
    const x = columnCenterX(1);

    firePointerDown(roomBColumn, x, 600); // 10:00
    releasePointer(x, 600);

    expect(onOperationRejected).toHaveBeenCalledTimes(1);
    expect(onOperationRejected).toHaveBeenCalledWith({ action: 'create', reason: 'rejected' });
  });

  it('eventOverlap: false による終日アイテムの列間移動の拒否で、action: "move"・reason: "constraint" で呼ばれる', () => {
    const existingAllDay: CalendarEvent = {
      id: 'existing-allday',
      title: '既存終日',
      start: DAY,
      end: NEXT_DAY,
      allDay: true,
      resourceId: 'room-b',
    };
    const movingAllDay: CalendarEvent = {
      id: 'moving-allday',
      title: '対象終日',
      start: DAY,
      end: NEXT_DAY,
      allDay: true,
      resourceId: 'room-a',
    };
    const onOperationRejected = vi.fn();
    const { container } = renderHarness({
      resources: [ROOM_A, ROOM_B],
      events: [existingAllDay, movingAllDay],
      callbacks: { onOperationRejected },
      eventOverlap: false,
    });
    mockAllColumnRects(container);
    const eventEl = getEventElement(container, 'moving-allday', DAY);

    firePointerDown(eventEl, columnCenterX(0), 10); // room-a 列（終日行相当）
    movePointer(columnCenterX(1), 10); // room-b 列（既存終日と重なる）
    releasePointer(columnCenterX(1), 10);

    expect(onOperationRejected).toHaveBeenCalledTimes(1);
    expect(onOperationRejected).toHaveBeenCalledWith({
      action: 'move',
      reason: 'constraint',
      occurrence: expect.objectContaining({ eventId: 'moving-allday' }),
    });
  });

  it('onBeforeEventChange が Promise<false> を返す終日アイテムの列間移動の拒否で、reason: "rejected" で呼ばれる', async () => {
    const onBeforeEventChange = vi.fn().mockResolvedValue(false);
    const onOperationRejected = vi.fn();
    const event: CalendarEvent = {
      id: 'ev-rejected-allday',
      title: '休暇',
      start: DAY,
      end: NEXT_DAY,
      allDay: true,
      resourceId: 'room-a',
    };
    const { container } = renderHarness({
      resources: [ROOM_A, ROOM_B],
      events: [event],
      callbacks: { onBeforeEventChange, onOperationRejected },
    });
    mockAllColumnRects(container);
    const allDayItemEl = container.querySelector('[data-koyomi="allday-event"]');
    if (allDayItemEl === null) {
      throw new Error('終日アイテムが見つかりません');
    }

    firePointerDown(allDayItemEl, columnCenterX(0), 10);
    movePointer(columnCenterX(1), 10);
    await act(async () => {
      releasePointer(columnCenterX(1), 10);
    });

    expect(onOperationRejected).toHaveBeenCalledTimes(1);
    expect(onOperationRejected).toHaveBeenCalledWith({
      action: 'move',
      reason: 'rejected',
      occurrence: expect.objectContaining({ eventId: 'ev-rejected-allday' }),
    });
  });

  it('onBeforeEventDelete が false を返すキーボード削除の拒否で、action: "delete"・reason: "rejected" で呼ばれる', () => {
    const onBeforeEventDelete = vi.fn().mockReturnValue(false);
    const onOperationRejected = vi.fn();
    const event: CalendarEvent = {
      id: 'ev-rejected-delete',
      title: '会議',
      start: `${DAY}T10:00`,
      end: `${DAY}T11:00`,
      resourceId: 'room-a',
    };
    const { container } = renderHarness({
      resources: [ROOM_A, ROOM_B],
      events: [event],
      callbacks: { onBeforeEventDelete, onOperationRejected },
    });
    const eventEl = getEventElement(container, 'ev-rejected-delete', `${DAY}T10:00`);

    fireEvent.keyDown(eventEl, { key: 'Delete' });

    expect(onOperationRejected).toHaveBeenCalledTimes(1);
    expect(onOperationRejected).toHaveBeenCalledWith({
      action: 'delete',
      reason: 'rejected',
      occurrence: expect.objectContaining({ eventId: 'ev-rejected-delete' }),
    });
  });

  it('境界: 正常に移動が確定した場合は呼ばれない', () => {
    const onOperationRejected = vi.fn();
    const event: CalendarEvent = {
      id: 'ev-ok-move',
      title: '会議',
      start: `${DAY}T10:00`,
      end: `${DAY}T11:00`,
      resourceId: 'room-a',
    };
    const { container, sink } = renderHarness({
      resources: [ROOM_A, ROOM_B],
      events: [event],
      callbacks: { onOperationRejected },
    });
    mockAllColumnRects(container);
    const eventEl = getEventElement(container, 'ev-ok-move', `${DAY}T10:00`);

    firePointerDown(eventEl, columnCenterX(0), 600); // room-a 10:00
    movePointer(columnCenterX(1), 660); // room-b 11:00
    releasePointer(columnCenterX(1), 660);

    expect(sink.current?.api.getEvents().find((e) => e.id === 'ev-ok-move')).toMatchObject({
      resourceId: 'room-b',
    });
    expect(onOperationRejected).not.toHaveBeenCalled();
  });

  it('境界: editable: false のイベントへのキーボード削除試行（早期 return）では呼ばれない', () => {
    const onOperationRejected = vi.fn();
    const event: CalendarEvent = {
      id: 'ev-locked-delete',
      title: '固定',
      start: `${DAY}T10:00`,
      end: `${DAY}T11:00`,
      resourceId: 'room-a',
      editable: false,
    };
    const { container, sink } = renderHarness({
      resources: [ROOM_A],
      events: [event],
      callbacks: { onOperationRejected },
    });
    const eventEl = getEventElement(container, 'ev-locked-delete', `${DAY}T10:00`);

    fireEvent.keyDown(eventEl, { key: 'Delete' });

    expect(sink.current?.api.getEvents()).toHaveLength(1);
    expect(onOperationRejected).not.toHaveBeenCalled();
  });

  it('境界: 繰り返しイベントの削除で resolveRecurringScope が null を返しキャンセルされた場合は呼ばれない', async () => {
    const resolveRecurringScope = vi.fn().mockResolvedValue(null);
    const onOperationRejected = vi.fn();
    const event: CalendarEvent = {
      id: 'recurring-cancel-reject',
      title: '定例',
      start: '2026-07-01T10:00',
      end: '2026-07-01T11:00',
      rrule: 'FREQ=WEEKLY;BYDAY=WE',
      resourceId: 'room-a',
    };
    const { container } = renderHarness({
      resources: [ROOM_A],
      events: [event],
      callbacks: { resolveRecurringScope, onOperationRejected },
    });
    const eventEl = getEventElement(container, 'recurring-cancel-reject', `${DAY}T10:00`);

    await act(async () => {
      fireEvent.keyDown(eventEl, { key: 'Delete' });
    });

    expect(resolveRecurringScope).toHaveBeenCalledTimes(1);
    expect(onOperationRejected).not.toHaveBeenCalled();
  });
});

describe('useResourceGridDrag - キーボードによる列からの作成', () => {
  it('リソース列の Enter で slotMinTime 起点・defaultEventMinutes 分・選択列の resourceId 付きで既定作成される', () => {
    const { container, sink } = renderHarness({
      resources: [ROOM_A, ROOM_B],
      slotMinTime: '08:00',
      defaultEventMinutes: 45,
    });
    const roomBColumn = container.querySelectorAll('[data-koyomi="resource-column"]')[1];
    if (roomBColumn === undefined) {
      throw new Error('room-b 列が見つかりません');
    }

    fireEvent.keyDown(roomBColumn, { key: 'Enter' });

    const events = sink.current?.api.getEvents() ?? [];
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      start: at(`${DAY}T08:00`),
      end: at(`${DAY}T08:45`),
      resourceId: 'room-b',
    });
  });

  it('列は tabIndex 0 で Tab 順に入り、Space でも作成される', () => {
    const { container, sink } = renderHarness({ resources: [ROOM_A] });
    const column = container.querySelector('[data-koyomi="resource-column"]');
    if (column === null) {
      throw new Error('room-a 列が見つかりません');
    }
    expect(column).toHaveAttribute('tabindex', '0');

    fireEvent.keyDown(column, { key: ' ' });

    const events = sink.current?.api.getEvents() ?? [];
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      start: at(`${DAY}T00:00`),
      end: at(`${DAY}T01:00`),
      resourceId: 'room-a',
    });
  });

  it('既定作成の確定後、新規予定の要素へフォーカスが移る', () => {
    const { container, sink } = renderHarness({ resources: [ROOM_A] });
    const column = container.querySelector('[data-koyomi="resource-column"]');
    if (column === null) {
      throw new Error('room-a 列が見つかりません');
    }

    fireEvent.keyDown(column, { key: 'Enter' });

    const events = sink.current?.api.getEvents() ?? [];
    expect(events).toHaveLength(1);
    const created = events[0];
    if (created === undefined) {
      throw new Error('作成イベントが見つかりません');
    }
    const key = `${created.id}@${at(`${DAY}T00:00`).toISOString()}`;
    expect(document.activeElement?.getAttribute('data-koyomi-occurrence')).toBe(key);
  });

  it('onSelectRange 指定時は選択列の resourceId 付きで委譲され、既定作成もフォーカス移動も行われない', () => {
    const onSelectRange = vi.fn();
    const { container, sink } = renderHarness({
      resources: [ROOM_A, ROOM_B],
      callbacks: { onSelectRange },
    });
    const roomBColumn = container.querySelectorAll('[data-koyomi="resource-column"]')[1];
    if (roomBColumn === undefined) {
      throw new Error('room-b 列が見つかりません');
    }

    fireEvent.keyDown(roomBColumn, { key: 'Enter' });

    expect(onSelectRange).toHaveBeenCalledWith({
      range: { start: at(`${DAY}T00:00`), end: at(`${DAY}T01:00`) },
      allDay: false,
      resourceId: 'room-b',
    });
    expect(sink.current?.api.getEvents()).toHaveLength(0);
    expect(document.activeElement).toBe(document.body);
  });

  it('eventOverlap: false で同一レーンの既存イベントと重なる場合は作成されず、onOperationRejected が reason: "constraint" で呼ばれる', () => {
    const onOperationRejected = vi.fn();
    const { container, sink } = renderHarness({
      resources: [ROOM_A],
      eventOverlap: false,
      events: [
        {
          id: 'busy',
          title: '既存',
          start: `${DAY}T00:30`,
          end: `${DAY}T01:30`,
          resourceId: 'room-a',
        },
      ],
      callbacks: { onOperationRejected },
    });
    const column = container.querySelector('[data-koyomi="resource-column"]');
    if (column === null) {
      throw new Error('room-a 列が見つかりません');
    }

    fireEvent.keyDown(column, { key: 'Enter' });

    expect(sink.current?.api.getEvents()).toHaveLength(1);
    expect(onOperationRejected).toHaveBeenCalledWith({ action: 'create', reason: 'constraint' });
  });

  it('onBeforeSelectRange が false を返すと作成されず、onOperationRejected が reason: "rejected" で呼ばれる', () => {
    const onBeforeSelectRange = vi.fn().mockReturnValue(false);
    const onOperationRejected = vi.fn();
    const { container, sink } = renderHarness({
      resources: [ROOM_A],
      callbacks: { onBeforeSelectRange, onOperationRejected },
    });
    const column = container.querySelector('[data-koyomi="resource-column"]');
    if (column === null) {
      throw new Error('room-a 列が見つかりません');
    }

    fireEvent.keyDown(column, { key: 'Enter' });

    expect(sink.current?.api.getEvents()).toHaveLength(0);
    expect(onOperationRejected).toHaveBeenCalledWith({ action: 'create', reason: 'rejected' });
  });

  it('予定ボタン由来の Enter は列の作成として二重処理されない（onEventClick のみ発火する）', () => {
    const onEventClick = vi.fn();
    const { container, sink } = renderHarness({
      resources: [ROOM_A],
      events: [
        {
          id: 'e1',
          title: '会議',
          start: `${DAY}T10:00`,
          end: `${DAY}T11:00`,
          resourceId: 'room-a',
        },
      ],
      callbacks: { onEventClick },
    });
    const eventEl = getEventElement(container, 'e1', `${DAY}T10:00`);

    fireEvent.keyDown(eventEl, { key: 'Enter' });

    expect(onEventClick).toHaveBeenCalledTimes(1);
    expect(sink.current?.api.getEvents()).toHaveLength(1);
  });
});

describe('useResourceGridDrag - 終日 ⇔ 時間指定の変換（ドラッグ）', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('時間指定イベントを終日行の上で離すと、ドロップ先の列の日 1 日・その列のリソース割当の終日イベントに変換される', () => {
    const onEventChange = vi.fn();
    const event: CalendarEvent = {
      id: 'ev-to-allday',
      title: '会議',
      start: `${DAY}T10:00`,
      end: `${DAY}T11:00`,
      resourceId: 'room-a',
    };
    const { container, sink } = renderHarness({
      resources: [ROOM_A, ROOM_B],
      events: [event],
      callbacks: { onEventChange },
    });
    mockAllColumnRects(container);
    const eventEl = getEventElement(container, 'ev-to-allday', `${DAY}T10:00`);
    if (sink.current === null) {
      throw new Error('sink が設定されていません');
    }
    const updateEventSpy = vi.spyOn(sink.current.api, 'updateEvent');
    vi.spyOn(document, 'elementFromPoint').mockReturnValue(makeResourceAlldayCellElement());

    firePointerDown(eventEl, columnCenterX(0), 600); // room-a 列 10:00 を掴む
    movePointer(columnCenterX(1), 10); // room-b 列の終日行相当の位置（elementFromPoint モックで判定）
    releasePointer(columnCenterX(1), 10);

    expect(updateEventSpy).toHaveBeenCalledTimes(1);
    // 終日への変換はタイムゾーンに依存しない日付キー文字列で書き込まれる
    expect(updateEventSpy).toHaveBeenCalledWith(
      'ev-to-allday',
      {
        start: DAY,
        end: NEXT_DAY,
        allDay: true,
        resourceId: 'room-b',
      },
      undefined,
    );
    const events = sink.current.api.getEvents();
    expect(events[0]).toMatchObject({
      allDay: true,
      start: DAY,
      end: NEXT_DAY,
      resourceId: 'room-b',
    });
    expect(onEventChange).toHaveBeenCalledWith({
      occurrence: expect.objectContaining({ eventId: 'ev-to-allday' }),
      newRange: { start: at(`${DAY}T00:00`), end: at(`${NEXT_DAY}T00:00`) },
      allDay: true,
      scope: null,
      resourceId: 'room-b',
      changes: [{ before: event, after: events[0], index: 0 }],
    });
  });

  it('複数日にまたがる時間指定イベントの終日変換は、ドロップ先の日から暦日数分の終日イベントになる', () => {
    const event: CalendarEvent = {
      id: 'ev-to-allday-multiday',
      title: '夜間作業',
      start: `${DAY}T22:00`,
      end: `${NEXT_DAY}T02:00`,
      resourceId: 'room-a',
    };
    const { container, sink } = renderHarness({ resources: [ROOM_A, ROOM_B], events: [event] });
    mockAllColumnRects(container);
    const eventEl = getEventElement(container, 'ev-to-allday-multiday', `${DAY}T22:00`);
    vi.spyOn(document, 'elementFromPoint').mockReturnValue(makeResourceAlldayCellElement());

    firePointerDown(eventEl, columnCenterX(0), 1350); // 22:30 相当を掴む
    movePointer(columnCenterX(0), 10); // 同じ列の終日行相当の位置
    releasePointer(columnCenterX(0), 10);

    // 終日への変換はタイムゾーンに依存しない日付キー文字列で書き込まれる
    const events = sink.current?.api.getEvents() ?? [];
    expect(events[0]).toMatchObject({
      allDay: true,
      start: DAY,
      end: '2026-07-17', // DAY・NEXT_DAY の 2 暦日分
      resourceId: 'room-a',
    });
  });

  it('終日変換のプレビュー中は dragPreview が allDay: true・ドロップ先の resourceId になり、対象の終日セルに data-koyomi-preview-target が付く', () => {
    const event: CalendarEvent = {
      id: 'ev-preview-allday',
      title: '会議',
      start: `${DAY}T10:00`,
      end: `${DAY}T11:00`,
      resourceId: 'room-a',
    };
    const { container, sink } = renderHarness({ resources: [ROOM_A, ROOM_B], events: [event] });
    mockAllColumnRects(container);
    const eventEl = getEventElement(container, 'ev-preview-allday', `${DAY}T10:00`);
    vi.spyOn(document, 'elementFromPoint').mockReturnValue(makeResourceAlldayCellElement());

    firePointerDown(eventEl, columnCenterX(0), 600);
    movePointer(columnCenterX(1), 10);

    const preview = sink.current?.state.dragPreview;
    expect(preview).toMatchObject({
      kind: 'move',
      allDay: true,
      resourceId: 'room-b',
      range: { start: at(`${DAY}T00:00`), end: at(`${NEXT_DAY}T00:00`) },
    });
    const roomBCell = container.querySelectorAll('[data-koyomi="resource-allday-cell"]')[1];
    expect(roomBCell).toHaveAttribute('data-koyomi-preview-target', 'true');

    releasePointer(columnCenterX(1), 10);
  });

  it('終日行から列本体へ戻ると通常の move プレビュー（allDay: false）に戻り、変換されずに確定する', () => {
    const event: CalendarEvent = {
      id: 'ev-back-to-column',
      title: '会議',
      start: `${DAY}T10:00`,
      end: `${DAY}T11:00`,
      resourceId: 'room-a',
    };
    const { container, sink } = renderHarness({ resources: [ROOM_A, ROOM_B], events: [event] });
    mockAllColumnRects(container);
    const eventEl = getEventElement(container, 'ev-back-to-column', `${DAY}T10:00`);
    const spy = vi.spyOn(document, 'elementFromPoint');
    spy.mockReturnValue(makeResourceAlldayCellElement());

    firePointerDown(eventEl, columnCenterX(0), 600);
    movePointer(columnCenterX(0), 10); // 終日行へ
    expect(sink.current?.state.dragPreview?.allDay).toBe(true);

    spy.mockReturnValue(null); // 列本体へ戻る
    movePointer(columnCenterX(0), 720); // 12:00

    const previewBack = sink.current?.state.dragPreview;
    expect(previewBack?.allDay).toBe(false);
    expect(previewBack?.range).toEqual({ start: at(`${DAY}T12:00`), end: at(`${DAY}T13:00`) });

    releasePointer(columnCenterX(0), 720);
    const events = sink.current?.api.getEvents() ?? [];
    expect(events[0]?.allDay).not.toBe(true);
    expect(events[0]).toMatchObject({ start: at(`${DAY}T12:00`), end: at(`${DAY}T13:00`) });
  });

  it('終日アイテムを列本体へドラッグして離すと、ドロップ位置の時刻から defaultEventMinutes 分・ドロップ先の列のリソース割当の時間指定イベントに変換される', () => {
    const onEventChange = vi.fn();
    const event: CalendarEvent = {
      id: 'ev-to-timed',
      title: '休暇',
      start: DAY,
      end: NEXT_DAY,
      allDay: true,
      resourceId: 'room-a',
    };
    const { container, sink } = renderHarness({
      resources: [ROOM_A, ROOM_B],
      events: [event],
      defaultEventMinutes: 45,
      callbacks: { onEventChange },
    });
    mockAllColumnRects(container);
    const allDayItemEl = container.querySelector('[data-koyomi="allday-event"]');
    if (allDayItemEl === null) {
      throw new Error('終日アイテムが見つかりません');
    }
    if (sink.current === null) {
      throw new Error('sink が設定されていません');
    }
    const updateEventSpy = vi.spyOn(sink.current.api, 'updateEvent');
    // ポインタは room-b 列本体の上にある想定（elementFromPoint モックで判定）
    vi.spyOn(document, 'elementFromPoint').mockReturnValue(getColumnElement(container, 1));

    firePointerDown(allDayItemEl, columnCenterX(0), 10); // room-a の終日アイテムを掴む
    movePointer(columnCenterX(1), 600); // room-b 列 10:00 へ
    releasePointer(columnCenterX(1), 600);

    expect(updateEventSpy).toHaveBeenCalledTimes(1);
    expect(updateEventSpy).toHaveBeenCalledWith(
      'ev-to-timed',
      {
        start: at(`${DAY}T10:00`),
        end: at(`${DAY}T10:45`),
        allDay: false,
        resourceId: 'room-b',
      },
      undefined,
    );
    const events = sink.current.api.getEvents();
    expect(events[0]).toMatchObject({
      allDay: false,
      start: at(`${DAY}T10:00`),
      end: at(`${DAY}T10:45`),
      resourceId: 'room-b',
    });
    expect(onEventChange).toHaveBeenCalledWith({
      occurrence: expect.objectContaining({ eventId: 'ev-to-timed' }),
      newRange: { start: at(`${DAY}T10:00`), end: at(`${DAY}T10:45`) },
      allDay: false,
      scope: null,
      resourceId: 'room-b',
      changes: [{ before: event, after: events[0], index: 0 }],
    });
  });

  it('時間指定変換のプレビュー中は dragPreview が allDay: false になり、対象列に timegrid-preview が描画される', () => {
    const event: CalendarEvent = {
      id: 'ev-timed-preview',
      title: '休暇',
      start: DAY,
      end: NEXT_DAY,
      allDay: true,
      resourceId: 'room-a',
    };
    const { container, sink } = renderHarness({
      resources: [ROOM_A, ROOM_B],
      events: [event],
      defaultEventMinutes: 45,
    });
    mockAllColumnRects(container);
    const allDayItemEl = container.querySelector('[data-koyomi="allday-event"]');
    if (allDayItemEl === null) {
      throw new Error('終日アイテムが見つかりません');
    }
    vi.spyOn(document, 'elementFromPoint').mockReturnValue(getColumnElement(container, 1));

    firePointerDown(allDayItemEl, columnCenterX(0), 10);
    movePointer(columnCenterX(1), 600); // room-b 列 10:00

    const preview = sink.current?.state.dragPreview;
    expect(preview).toMatchObject({
      kind: 'move',
      allDay: false,
      resourceId: 'room-b',
      range: { start: at(`${DAY}T10:00`), end: at(`${DAY}T10:45`) },
    });
    expect(
      getColumnElement(container, 1).querySelector('[data-koyomi="timegrid-preview"]'),
    ).not.toBeNull();

    releasePointer(columnCenterX(1), 600);
  });

  it('列本体から終日行へ戻ると時間指定変換は解除され、終日のままの列間移動として確定する', () => {
    const event: CalendarEvent = {
      id: 'ev-timed-cancel',
      title: '休暇',
      start: DAY,
      end: NEXT_DAY,
      allDay: true,
      resourceId: 'room-a',
    };
    const { container, sink } = renderHarness({ resources: [ROOM_A, ROOM_B], events: [event] });
    mockAllColumnRects(container);
    const allDayItemEl = container.querySelector('[data-koyomi="allday-event"]');
    if (allDayItemEl === null) {
      throw new Error('終日アイテムが見つかりません');
    }
    const spy = vi.spyOn(document, 'elementFromPoint');
    spy.mockReturnValue(getColumnElement(container, 1));

    firePointerDown(allDayItemEl, columnCenterX(0), 10);
    movePointer(columnCenterX(1), 600); // 列本体（時間指定変換プレビュー）
    expect(sink.current?.state.dragPreview?.allDay).toBe(false);

    spy.mockReturnValue(null); // 終日行へ戻る
    movePointer(columnCenterX(1), 10);
    expect(sink.current?.state.dragPreview?.allDay).toBe(true);

    releasePointer(columnCenterX(1), 10);
    const events = sink.current?.api.getEvents() ?? [];
    expect(events[0]).toMatchObject({
      allDay: true,
      start: DAY,
      end: NEXT_DAY,
      resourceId: 'room-b',
    });
  });

  it('eventOverlap: false のとき、変換先レーンの既存の終日予定と重なる終日変換は適用されず onOperationRejected(action: "convert", reason: "constraint") が呼ばれる', () => {
    const onOperationRejected = vi.fn();
    const existing: CalendarEvent = {
      id: 'existing-allday',
      title: '既存の終日',
      start: DAY,
      end: NEXT_DAY,
      allDay: true,
      resourceId: 'room-b',
    };
    const converting: CalendarEvent = {
      id: 'converting',
      title: '会議',
      start: `${DAY}T10:00`,
      end: `${DAY}T11:00`,
      resourceId: 'room-a',
    };
    const { container, sink } = renderHarness({
      resources: [ROOM_A, ROOM_B],
      events: [existing, converting],
      eventOverlap: false,
      callbacks: { onOperationRejected },
    });
    mockAllColumnRects(container);
    const eventEl = getEventElement(container, 'converting', `${DAY}T10:00`);
    vi.spyOn(document, 'elementFromPoint').mockReturnValue(makeResourceAlldayCellElement());

    firePointerDown(eventEl, columnCenterX(0), 600);
    movePointer(columnCenterX(1), 10); // room-b の終日行相当

    // 変換プレビューの時点で違反が示され、対象の終日セルに data-koyomi-invalid が付く
    expect(sink.current?.state.dragPreview?.invalid).toBe(true);
    const roomBCell = container.querySelectorAll('[data-koyomi="resource-allday-cell"]')[1];
    expect(roomBCell).toHaveAttribute('data-koyomi-invalid', 'true');

    releasePointer(columnCenterX(1), 10);

    expect(
      sink.current?.api.getEvents().find((candidate) => candidate.id === 'converting')?.allDay,
    ).not.toBe(true);
    expect(onOperationRejected).toHaveBeenCalledWith({
      action: 'convert',
      reason: 'constraint',
      occurrence: expect.objectContaining({ eventId: 'converting' }),
    });
  });

  it('onBeforeEventChange が false を返すと変換は適用されず、proposal は action: "convert"・resourceId 付きで、onOperationRejected が reason: "rejected" で呼ばれる', () => {
    const onBeforeEventChange = vi.fn().mockReturnValue(false);
    const onOperationRejected = vi.fn();
    const event: CalendarEvent = {
      id: 'ev-convert-rejected',
      title: '会議',
      start: `${DAY}T10:00`,
      end: `${DAY}T11:00`,
      resourceId: 'room-a',
    };
    const { container, sink } = renderHarness({
      resources: [ROOM_A, ROOM_B],
      events: [event],
      callbacks: { onBeforeEventChange, onOperationRejected },
    });
    mockAllColumnRects(container);
    const eventEl = getEventElement(container, 'ev-convert-rejected', `${DAY}T10:00`);
    vi.spyOn(document, 'elementFromPoint').mockReturnValue(makeResourceAlldayCellElement());

    firePointerDown(eventEl, columnCenterX(0), 600);
    movePointer(columnCenterX(1), 10);
    releasePointer(columnCenterX(1), 10);

    expect(onBeforeEventChange).toHaveBeenCalledWith(
      expect.objectContaining({ allDay: true, action: 'convert', resourceId: 'room-b' }),
    );
    expect(sink.current?.api.getEvents()[0]?.allDay).not.toBe(true);
    expect(onOperationRejected).toHaveBeenCalledWith({
      action: 'convert',
      reason: 'rejected',
      occurrence: expect.objectContaining({ eventId: 'ev-convert-rejected' }),
    });
  });

  it('繰り返しイベントの終日変換では resolveRecurringScope が呼ばれ、解決したスコープで適用される', async () => {
    const resolveRecurringScope = vi.fn(
      async (
        _occurrence: EventOccurrence,
        _action: 'move' | 'resize' | 'delete' | 'update',
      ): Promise<RecurringEditScope | null> => 'this',
    );
    const event: CalendarEvent = {
      id: 'recurring-to-allday',
      title: '定例',
      start: '2026-07-01T10:00',
      end: '2026-07-01T11:00',
      resourceId: 'room-a',
      rrule: 'FREQ=DAILY',
    };
    const { container, sink } = renderHarness({
      resources: [ROOM_A, ROOM_B],
      events: [event],
      callbacks: { resolveRecurringScope },
    });
    mockAllColumnRects(container);
    const eventEl = getEventElement(container, 'recurring-to-allday', `${DAY}T10:00`);
    vi.spyOn(document, 'elementFromPoint').mockReturnValue(makeResourceAlldayCellElement());

    firePointerDown(eventEl, columnCenterX(0), 600);
    movePointer(columnCenterX(1), 10);
    await act(async () => {
      document.dispatchEvent(
        new MouseEvent('pointerup', { clientX: columnCenterX(1), clientY: 10, bubbles: true }),
      );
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
      start: DAY,
      end: NEXT_DAY,
      resourceId: 'room-b',
    });
  });
});

describe('useResourceGridDrag - 終日 ⇔ 時間指定の変換（A キー）', () => {
  it('時間指定の予定で A を押すと開始日 1 日分の終日イベントに変換される（レーンは不変）', () => {
    const onEventChange = vi.fn();
    const event: CalendarEvent = {
      id: 'ev-key-to-allday',
      title: '会議',
      start: `${DAY}T10:00`,
      end: `${DAY}T11:00`,
      resourceId: 'room-a',
    };
    const { container, sink } = renderHarness({
      resources: [ROOM_A, ROOM_B],
      events: [event],
      callbacks: { onEventChange },
    });
    const eventEl = getEventElement(container, 'ev-key-to-allday', `${DAY}T10:00`);
    if (sink.current === null) {
      throw new Error('sink が設定されていません');
    }
    const updateEventSpy = vi.spyOn(sink.current.api, 'updateEvent');

    act(() => {
      fireEvent.keyDown(eventEl, { key: 'a' });
    });

    // レーンは不変のため、パッチには resourceId が含まれない。終日への変換は
    // タイムゾーンに依存しない日付キー文字列で書き込まれる
    expect(updateEventSpy).toHaveBeenCalledWith(
      'ev-key-to-allday',
      { start: DAY, end: NEXT_DAY, allDay: true },
      undefined,
    );
    expect(sink.current.api.getEvents()[0]).toMatchObject({
      allDay: true,
      start: DAY,
      end: NEXT_DAY,
      resourceId: 'room-a',
    });
    expect(onEventChange).toHaveBeenCalledWith(
      expect.objectContaining({ allDay: true, resourceId: 'room-a', scope: null }),
    );
  });

  it('終日の予定で A を押すと開始日の slotMinTime から defaultEventMinutes 分の時間指定イベントに変換される', () => {
    const event: CalendarEvent = {
      id: 'ev-key-to-timed',
      title: '休暇',
      start: DAY,
      end: NEXT_DAY,
      allDay: true,
      resourceId: 'room-a',
    };
    const { container, sink } = renderHarness({
      resources: [ROOM_A],
      events: [event],
      slotMinTime: '08:00',
      defaultEventMinutes: 45,
    });
    const allDayItemEl = container.querySelector('[data-koyomi="allday-event"]');
    if (allDayItemEl === null) {
      throw new Error('終日アイテムが見つかりません');
    }
    if (sink.current === null) {
      throw new Error('sink が設定されていません');
    }
    const updateEventSpy = vi.spyOn(sink.current.api, 'updateEvent');

    act(() => {
      fireEvent.keyDown(allDayItemEl, { key: 'a' });
    });

    expect(updateEventSpy).toHaveBeenCalledWith(
      'ev-key-to-timed',
      { start: at(`${DAY}T08:00`), end: at(`${DAY}T08:45`), allDay: false },
      undefined,
    );
    expect(sink.current.api.getEvents()[0]).toMatchObject({
      allDay: false,
      start: at(`${DAY}T08:00`),
      end: at(`${DAY}T08:45`),
      resourceId: 'room-a',
    });
  });

  it('終日行に表示される複数日の時間指定の予定では A は何もしない（既定動作も抑制しない）', () => {
    const event: CalendarEvent = {
      id: 'ev-key-band-timed',
      title: '長時間作業',
      start: `${DAY}T09:00`,
      end: `${NEXT_DAY}T10:00`, // 24 時間以上 → 終日行に入る
      resourceId: 'room-a',
    };
    const { container, sink } = renderHarness({ resources: [ROOM_A], events: [event] });
    const allDayItemEl = container.querySelector('[data-koyomi="allday-event"]');
    if (allDayItemEl === null) {
      throw new Error('終日行の帯が見つかりません');
    }

    let notPrevented = true;
    act(() => {
      notPrevented = fireEvent.keyDown(allDayItemEl, { key: 'a' });
    });

    expect(notPrevented).toBe(true);
    expect(sink.current?.api.getEvents()[0]).toMatchObject({
      start: `${DAY}T09:00`,
      end: `${NEXT_DAY}T10:00`,
    });
  });

  it('Ctrl / Cmd / Alt を伴う A では変換しない（既定動作も抑制しない）', () => {
    const event: CalendarEvent = {
      id: 'ev-key-modifier',
      title: '会議',
      start: `${DAY}T10:00`,
      end: `${DAY}T11:00`,
      resourceId: 'room-a',
    };
    const { container, sink } = renderHarness({ resources: [ROOM_A], events: [event] });
    const eventEl = getEventElement(container, 'ev-key-modifier', `${DAY}T10:00`);

    let notPrevented = true;
    act(() => {
      notPrevented = fireEvent.keyDown(eventEl, { key: 'a', ctrlKey: true });
      notPrevented = fireEvent.keyDown(eventEl, { key: 'a', metaKey: true }) && notPrevented;
      notPrevented = fireEvent.keyDown(eventEl, { key: 'a', altKey: true }) && notPrevented;
    });

    expect(notPrevented).toBe(true);
    expect(sink.current?.api.getEvents()[0]?.allDay).not.toBe(true);
  });

  it('editable: false の予定では A は変換しない', () => {
    const event: CalendarEvent = {
      id: 'ev-key-locked',
      title: '固定',
      start: `${DAY}T10:00`,
      end: `${DAY}T11:00`,
      resourceId: 'room-a',
      editable: false,
    };
    const { container, sink } = renderHarness({ resources: [ROOM_A], events: [event] });
    const eventEl = getEventElement(container, 'ev-key-locked', `${DAY}T10:00`);

    act(() => {
      fireEvent.keyDown(eventEl, { key: 'a' });
    });

    expect(sink.current?.api.getEvents()[0]?.allDay).not.toBe(true);
  });

  it('onBeforeEventChange が false を返すと A キー変換は適用されず onOperationRejected(action: "convert", reason: "rejected") が呼ばれる', () => {
    const onBeforeEventChange = vi.fn().mockReturnValue(false);
    const onOperationRejected = vi.fn();
    const event: CalendarEvent = {
      id: 'ev-key-rejected',
      title: '会議',
      start: `${DAY}T10:00`,
      end: `${DAY}T11:00`,
      resourceId: 'room-a',
    };
    const { container, sink } = renderHarness({
      resources: [ROOM_A],
      events: [event],
      callbacks: { onBeforeEventChange, onOperationRejected },
    });
    const eventEl = getEventElement(container, 'ev-key-rejected', `${DAY}T10:00`);

    act(() => {
      fireEvent.keyDown(eventEl, { key: 'a' });
    });

    expect(onBeforeEventChange).toHaveBeenCalledWith(
      expect.objectContaining({ allDay: true, action: 'convert', resourceId: 'room-a' }),
    );
    expect(sink.current?.api.getEvents()[0]?.allDay).not.toBe(true);
    expect(onOperationRejected).toHaveBeenCalledWith({
      action: 'convert',
      reason: 'rejected',
      occurrence: expect.objectContaining({ eventId: 'ev-key-rejected' }),
    });
  });
});

describe('useResourceGridDrag - ドラッグ直後の click 抑制の有効範囲', () => {
  /** room-b の列の空き領域で作成ドラッグを始め、Escape でキャンセルしてからボタンを離す。 */
  function cancelCreateDragWithEscape(container: HTMLElement): void {
    const roomBColumn = getColumnElement(container, 1);
    firePointerDown(roomBColumn, columnCenterX(1), 600);
    movePointer(columnCenterX(1), 700);
    pressEscape();
    releasePointer(columnCenterX(1), 700);
    // ボタンを離した位置は空き領域のため、ブラウザの click は予定要素には届かない
    fireEvent.click(roomBColumn);
  }

  const EVENT: CalendarEvent = {
    id: 'ev-after-escape',
    title: '会議',
    start: `${DAY}T10:00`,
    end: `${DAY}T11:00`,
    resourceId: 'room-a',
  };

  it('列の作成ドラッグを Escape でキャンセルした後、予定を押して離したときの click で onEventClick が呼ばれる', () => {
    const onEventClick = vi.fn();
    const { container } = renderHarness({
      resources: [ROOM_A, ROOM_B],
      events: [EVENT],
      callbacks: { onEventClick },
    });
    mockAllColumnRects(container);
    cancelCreateDragWithEscape(container);

    const eventEl = getEventElement(container, 'ev-after-escape', `${DAY}T10:00`);
    firePointerDown(eventEl, columnCenterX(0), 630);
    releasePointer(columnCenterX(0), 630);
    fireEvent.click(eventEl);

    expect(onEventClick).toHaveBeenCalledTimes(1);
  });

  it.each([['Enter'], [' ']])(
    '列の作成ドラッグを Escape でキャンセルした後、予定上の %j キーで onEventClick が呼ばれる',
    (key) => {
      const onEventClick = vi.fn();
      const { container } = renderHarness({
        resources: [ROOM_A, ROOM_B],
        events: [EVENT],
        callbacks: { onEventClick },
      });
      mockAllColumnRects(container);
      cancelCreateDragWithEscape(container);

      fireEvent.keyDown(getEventElement(container, 'ev-after-escape', `${DAY}T10:00`), { key });

      expect(onEventClick).toHaveBeenCalledTimes(1);
    },
  );

  it.each([['Enter'], [' ']])(
    '列の作成ドラッグを Escape でキャンセルした後、終日セルの %j キーでその列の終日イベントが作成される',
    (key) => {
      const { container, sink } = renderHarness({ resources: [ROOM_A, ROOM_B] });
      mockAllColumnRects(container);
      cancelCreateDragWithEscape(container);
      expect(sink.current?.api.getEvents()).toHaveLength(0);

      const roomACell = container.querySelectorAll('[data-koyomi="resource-allday-cell"]')[0];
      if (roomACell === undefined) {
        throw new Error('終日セルが見つかりません');
      }
      fireEvent.keyDown(roomACell, { key });

      expect(sink.current?.api.getEvents()).toEqual([
        expect.objectContaining({ allDay: true, resourceId: 'room-a' }),
      ]);
    },
  );
});

describe('useResourceGridDrag - 動かしてから元の位置へ戻して離した場合', () => {
  const EVENT: CalendarEvent = {
    id: 'ev-back',
    title: '会議',
    start: `${DAY}T10:00`,
    end: `${DAY}T11:00`,
    resourceId: 'room-a',
  };

  it('別の列・別の時刻へ動かしてから元の列・元の時刻へ戻すと、onEventChange が呼ばれず、イベントも変更されない', () => {
    const onEventChange = vi.fn();
    const onBeforeEventChange = vi.fn().mockReturnValue(true);
    const { container, sink } = renderHarness({
      resources: [ROOM_A, ROOM_B],
      events: [EVENT],
      callbacks: { onEventChange, onBeforeEventChange },
    });
    mockAllColumnRects(container);
    const eventEl = getEventElement(container, 'ev-back', `${DAY}T10:00`);

    firePointerDown(eventEl, columnCenterX(0), 630);
    movePointer(columnCenterX(1), 700); // 別の列・別の時刻へ
    movePointer(columnCenterX(0), 630); // 元へ戻す
    releasePointer(columnCenterX(0), 630);

    expect(onBeforeEventChange).not.toHaveBeenCalled();
    expect(onEventChange).not.toHaveBeenCalled();
    expect(sink.current?.api.getEvents()).toEqual([EVENT]);
    expect(sink.current?.state.dragPreview).toBeNull();
  });

  it('元の時刻のまま別の列で離した場合は、リソースの変更として確定する', () => {
    const onEventChange = vi.fn();
    const { container, sink } = renderHarness({
      resources: [ROOM_A, ROOM_B],
      events: [EVENT],
      callbacks: { onEventChange },
    });
    mockAllColumnRects(container);
    const eventEl = getEventElement(container, 'ev-back', `${DAY}T10:00`);

    firePointerDown(eventEl, columnCenterX(0), 630);
    movePointer(columnCenterX(1), 630);
    releasePointer(columnCenterX(1), 630);

    expect(onEventChange).toHaveBeenCalledTimes(1);
    expect(sink.current?.api.getEvents()[0]).toMatchObject({ resourceId: 'room-b' });
  });

  it('直後に予定へ届く click では onEventClick が呼ばれない（ドラッグ操作の一部として扱う）', () => {
    const onEventClick = vi.fn();
    const { container } = renderHarness({
      resources: [ROOM_A, ROOM_B],
      events: [EVENT],
      callbacks: { onEventClick },
    });
    mockAllColumnRects(container);
    const eventEl = getEventElement(container, 'ev-back', `${DAY}T10:00`);

    firePointerDown(eventEl, columnCenterX(0), 630);
    movePointer(columnCenterX(1), 700);
    movePointer(columnCenterX(0), 630);
    releasePointer(columnCenterX(0), 630);
    fireEvent.click(eventEl);

    expect(onEventClick).not.toHaveBeenCalled();
  });
});

describe('useResourceGridDrag - ドラッグプレビューの後始末', () => {
  const FIRST: CalendarEvent = {
    id: 'ev-first',
    title: '先に動かす予定',
    start: `${DAY}T10:00`,
    end: `${DAY}T11:00`,
    resourceId: 'room-a',
  };
  const SECOND: CalendarEvent = {
    id: 'ev-second',
    title: '後から動かす予定',
    start: `${DAY}T14:00`,
    end: `${DAY}T15:00`,
    resourceId: 'room-b',
  };

  it('ドラッグ中にビューがアンマウントされると、ストアの dragPreview が消える', () => {
    const sink: { current: UseCalendarResult | null } = { current: null };
    const { container, unmount } = render(
      <Harness resources={[ROOM_A, ROOM_B]} events={[FIRST]} sink={sink} />,
    );
    mockAllColumnRects(container);
    const api = sink.current?.api;

    firePointerDown(getEventElement(container, 'ev-first', `${DAY}T10:00`), columnCenterX(0), 630);
    movePointer(columnCenterX(1), 720);
    expect(api?.getState().dragPreview).not.toBeNull();

    unmount();

    expect(api?.getState().dragPreview).toBeNull();
  });

  it('ドラッグしていないビューのアンマウントでは、他の操作が設定した dragPreview を消さない', () => {
    const sink: { current: UseCalendarResult | null } = { current: null };
    const { unmount } = render(<Harness resources={[ROOM_A, ROOM_B]} sink={sink} />);
    const api = sink.current?.api;
    const preview = {
      kind: 'create',
      occurrenceKey: null,
      range: { start: at(`${DAY}T10:00`), end: at(`${DAY}T11:00`) },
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
      resources: [ROOM_A, ROOM_B],
      events: [FIRST, SECOND],
      callbacks: { onBeforeEventChange },
    });
    mockAllColumnRects(container);
    const secondKey = `ev-second@${at(`${DAY}T14:00`).toISOString()}`;

    // 1 件目を移動して離す（適用前フックの解決待ち）
    firePointerDown(getEventElement(container, 'ev-first', `${DAY}T10:00`), columnCenterX(0), 630);
    movePointer(columnCenterX(0), 720);
    releasePointer(columnCenterX(0), 720);
    expect(onBeforeEventChange).toHaveBeenCalledTimes(1);

    // 保留中に 2 件目のドラッグを始める
    firePointerDown(getEventElement(container, 'ev-second', `${DAY}T14:00`), columnCenterX(1), 870);
    movePointer(columnCenterX(1), 930);
    expect(sink.current?.state.dragPreview?.occurrenceKey).toBe(secondKey);

    // 1 件目の適用前フックが解決する（2 件目のドラッグは継続中）
    await act(async () => {
      resolveGate(true);
    });

    expect(sink.current?.api.getEvents()[0]).toMatchObject({ start: at(`${DAY}T11:30`) });
    expect(sink.current?.state.dragPreview?.occurrenceKey).toBe(secondKey);
    pressEscape();
  });

  it('終日セルのクリック作成の適用前フックが保留中に始めたドラッグのプレビューは、作成の確定処理が完了しても消えない', async () => {
    let resolveGate: (allowed: boolean) => void = () => {};
    const onBeforeSelectRange = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          resolveGate = resolve;
        }),
    );
    const { container, sink } = renderHarness({
      resources: [ROOM_A, ROOM_B],
      events: [SECOND],
      callbacks: { onBeforeSelectRange },
    });
    mockAllColumnRects(container);
    const secondKey = `ev-second@${at(`${DAY}T14:00`).toISOString()}`;
    const roomACell = container.querySelectorAll('[data-koyomi="resource-allday-cell"]')[0];
    if (roomACell === undefined) {
      throw new Error('終日セルが見つかりません');
    }

    fireEvent.click(roomACell);
    expect(onBeforeSelectRange).toHaveBeenCalledTimes(1);

    firePointerDown(getEventElement(container, 'ev-second', `${DAY}T14:00`), columnCenterX(1), 870);
    movePointer(columnCenterX(1), 930);
    expect(sink.current?.state.dragPreview?.occurrenceKey).toBe(secondKey);

    await act(async () => {
      resolveGate(true);
    });

    expect(sink.current?.api.getEvents()).toHaveLength(2);
    expect(sink.current?.state.dragPreview?.occurrenceKey).toBe(secondKey);
    pressEscape();
  });
});

describe('useResourceGridDrag - 終日行の列間移動のプレビューと確定の一致', () => {
  /** 毎日 9:00〜18:00 のみ配置を許可する制約。 */
  const RULES: readonly BusinessHoursRule[] = [
    { daysOfWeek: [0, 1, 2, 3, 4, 5, 6], startTime: '09:00', endTime: '18:00' },
  ];

  it('終日行に表示される複数日の時間指定の予定は、時間指定として制約を判定する（違反する移動はプレビューが invalid になり、確定も拒否される）', () => {
    const onEventChange = vi.fn();
    const onOperationRejected = vi.fn();
    // 7/15 10:00 〜 7/16 12:00（2 日にまたがる時間指定）。夜間を含むため制約に違反する
    const event: CalendarEvent = {
      id: 'ev-multi-day',
      title: '合宿',
      start: `${DAY}T10:00`,
      end: `${NEXT_DAY}T12:00`,
      resourceId: 'room-a',
    };
    const { container, sink } = renderHarness({
      resources: [ROOM_A, ROOM_B],
      events: [event],
      eventConstraint: RULES,
      callbacks: { onEventChange, onOperationRejected },
    });
    mockAllColumnRects(container);
    const allDayItemEl = container.querySelector('[data-koyomi="allday-event"]');
    if (allDayItemEl === null) {
      throw new Error('終日行のアイテムが見つかりません');
    }

    firePointerDown(allDayItemEl, columnCenterX(0), 10);
    movePointer(columnCenterX(1), 10);
    expect(sink.current?.state.dragPreview).toMatchObject({
      allDay: true,
      resourceId: 'room-b',
      invalid: true,
    });

    releasePointer(columnCenterX(1), 10);
    expect(onEventChange).not.toHaveBeenCalled();
    expect(sink.current?.api.getEvents()[0]).toMatchObject({ resourceId: 'room-a' });
    expect(onOperationRejected).toHaveBeenCalledWith({
      action: 'move',
      reason: 'constraint',
      occurrence: expect.objectContaining({ eventId: 'ev-multi-day' }),
    });
  });

  it('終日イベントは時間帯の制約の対象外のため、同じ制約のもとでもプレビューは有効で、確定も通る', () => {
    const onOperationRejected = vi.fn();
    const event: CalendarEvent = {
      id: 'ev-all-day',
      title: '休暇',
      start: DAY,
      end: NEXT_DAY,
      allDay: true,
      resourceId: 'room-a',
    };
    const { container, sink } = renderHarness({
      resources: [ROOM_A, ROOM_B],
      events: [event],
      eventConstraint: RULES,
      callbacks: { onOperationRejected },
    });
    mockAllColumnRects(container);
    const allDayItemEl = container.querySelector('[data-koyomi="allday-event"]');
    if (allDayItemEl === null) {
      throw new Error('終日アイテムが見つかりません');
    }

    firePointerDown(allDayItemEl, columnCenterX(0), 10);
    movePointer(columnCenterX(1), 10);
    expect(sink.current?.state.dragPreview?.invalid).toBeUndefined();

    releasePointer(columnCenterX(1), 10);
    expect(sink.current?.api.getEvents()[0]).toMatchObject({ resourceId: 'room-b' });
    expect(onOperationRejected).not.toHaveBeenCalled();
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

describe('useResourceGridDrag - 複数のポインタ（マルチタッチ）', () => {
  it('主ポインタでない pointerdown では作成ドラッグが始まらない', () => {
    const onSelectRange = vi.fn();
    const { container, sink } = renderHarness({
      resources: [ROOM_A, ROOM_B],
      callbacks: { onSelectRange },
    });
    mockAllColumnRects(container);
    const down = pointerEventOf('pointerdown', columnCenterX(1), 300, SECOND_POINTER);

    fireEvent(getColumnElement(container, 1), down);
    dispatchPointer('pointermove', columnCenterX(1), 420, SECOND_POINTER);
    expect(sink.current?.api.getState().dragPreview).toBeNull();
    dispatchPointer('pointerup', columnCenterX(1), 420, SECOND_POINTER);

    expect(onSelectRange).not.toHaveBeenCalled();
    expect(sink.current?.api.getEvents()).toHaveLength(0);
    // 既定動作も抑止しない（ドラッグとして扱っていないため）
    expect(down.defaultPrevented).toBe(false);
  });

  it('主ポインタでない pointerdown では予定の移動が始まらない', () => {
    const onEventChange = vi.fn();
    const event: CalendarEvent = {
      id: 'ev-second-finger',
      title: '会議',
      start: `${DAY}T10:00`,
      end: `${DAY}T11:00`,
      resourceId: 'room-a',
    };
    const { container, sink } = renderHarness({
      resources: [ROOM_A, ROOM_B],
      events: [event],
      callbacks: { onEventChange },
    });
    mockAllColumnRects(container);

    fireEvent(
      getEventElement(container, 'ev-second-finger', `${DAY}T10:00`),
      pointerEventOf('pointerdown', columnCenterX(0), 630, SECOND_POINTER),
    );
    dispatchPointer('pointermove', columnCenterX(1), 720, SECOND_POINTER);
    dispatchPointer('pointerup', columnCenterX(1), 720, SECOND_POINTER);

    expect(onEventChange).not.toHaveBeenCalled();
    expect(sink.current?.api.getEvents()[0]).toMatchObject({
      start: `${DAY}T10:00`,
      resourceId: 'room-a',
    });
  });

  it('移動ドラッグ中に 2 本目の指が別の列に触れて離れても、ドラッグは続き、予定は作成されない', () => {
    const onEventChange = vi.fn();
    const event: CalendarEvent = {
      id: 'ev-held',
      title: '会議',
      start: `${DAY}T10:00`,
      end: `${DAY}T11:00`,
      resourceId: 'room-a',
    };
    const { container, sink } = renderHarness({
      resources: [ROOM_A, ROOM_B],
      events: [event],
      callbacks: { onEventChange },
    });
    mockAllColumnRects(container);

    fireEvent(
      getEventElement(container, 'ev-held', `${DAY}T10:00`),
      pointerEventOf('pointerdown', columnCenterX(0), 630, FIRST_POINTER),
    );
    dispatchPointer('pointermove', columnCenterX(0), 690, FIRST_POINTER); // +1 時間

    // 2 本目の指が room-b 列の空き領域に触れて、すぐ離れる
    fireEvent(
      getColumnElement(container, 1),
      pointerEventOf('pointerdown', columnCenterX(1), 300, SECOND_POINTER),
    );
    dispatchPointer('pointerup', columnCenterX(1), 300, SECOND_POINTER);

    expect(sink.current?.api.getEvents()).toHaveLength(1);
    expect(onEventChange).not.toHaveBeenCalled();
    expect(sink.current?.api.getState().dragPreview?.kind).toBe('move');

    // 1 本目の指を離すと、その位置で移動が確定する
    dispatchPointer('pointerup', columnCenterX(0), 690, FIRST_POINTER);
    expect(onEventChange).toHaveBeenCalledTimes(1);
    expect(sink.current?.api.getEvents()[0]).toMatchObject({
      start: at(`${DAY}T11:00`),
      end: at(`${DAY}T12:00`),
      resourceId: 'room-a',
    });
  });

  it('進行中のドラッグは、別のポインタの pointermove / pointercancel を無視する', () => {
    const onSelectRange = vi.fn();
    const { container, sink } = renderHarness({
      resources: [ROOM_A, ROOM_B],
      callbacks: { onSelectRange },
    });
    mockAllColumnRects(container);
    const x = columnCenterX(0);

    fireEvent(getColumnElement(container, 0), pointerEventOf('pointerdown', x, 600, FIRST_POINTER));
    dispatchPointer('pointermove', x, 660, FIRST_POINTER); // 10:00〜11:00
    dispatchPointer('pointermove', x, 900, SECOND_POINTER);
    dispatchPointer('pointercancel', 0, 0, SECOND_POINTER);

    expect(sink.current?.api.getState().dragPreview?.range).toEqual({
      start: at(`${DAY}T10:00`),
      end: at(`${DAY}T11:00`),
    });
    dispatchPointer('pointerup', x, 660, FIRST_POINTER);
    expect(onSelectRange).toHaveBeenCalledTimes(1);
  });
});

describe('useResourceGridDrag - 書字方向が RTL の文書でのキーボード操作', () => {
  beforeEach(() => {
    document.documentElement.dir = 'rtl';
  });

  afterEach(() => {
    document.documentElement.removeAttribute('dir');
  });

  it('← は画面上の左隣の列（列が右から左へ並ぶため、並び順で次のリソース）へ移動する', async () => {
    const event: CalendarEvent = {
      id: 'ev-rtl-left',
      title: '会議',
      start: `${DAY}T10:00`,
      end: `${DAY}T11:00`,
      resourceId: 'room-a',
    };
    const { container, sink } = renderHarness({ resources: [ROOM_A, ROOM_B], events: [event] });

    await act(async () => {
      fireEvent.keyDown(getEventElement(container, 'ev-rtl-left', `${DAY}T10:00`), {
        key: 'ArrowLeft',
      });
    });

    expect(sink.current?.api.getEvents()[0]).toMatchObject({ resourceId: 'room-b' });
  });

  it('→ は画面上の右隣の列（並び順で前のリソース）へ移動する', async () => {
    const event: CalendarEvent = {
      id: 'ev-rtl-right',
      title: '会議',
      start: `${DAY}T10:00`,
      end: `${DAY}T11:00`,
      resourceId: 'room-b',
    };
    const { container, sink } = renderHarness({ resources: [ROOM_A, ROOM_B], events: [event] });

    await act(async () => {
      fireEvent.keyDown(getEventElement(container, 'ev-rtl-right', `${DAY}T10:00`), {
        key: 'ArrowRight',
      });
    });

    expect(sink.current?.api.getEvents()[0]).toMatchObject({ resourceId: 'room-a' });
  });

  it('複数日表示では、← は同一リソース内の翌日の列（画面上の左隣）へ移動する', async () => {
    const event: CalendarEvent = {
      id: 'ev-rtl-days',
      title: '会議',
      start: `${DAY}T10:00`,
      end: `${DAY}T11:00`,
      resourceId: 'room-a',
    };
    const { container, sink } = renderHarness({
      resources: [ROOM_A, ROOM_B],
      resourceViewDays: 2,
      events: [event],
    });

    await act(async () => {
      fireEvent.keyDown(getEventElement(container, 'ev-rtl-days', `${DAY}T10:00`), {
        key: 'ArrowLeft',
      });
    });

    expect(sink.current?.api.getEvents()[0]).toMatchObject({
      start: at(`${NEXT_DAY}T10:00`),
      end: at(`${NEXT_DAY}T11:00`),
      resourceId: 'room-a',
    });
  });

  it('↑ / ↓ の時間移動は書字方向に依存しない', async () => {
    const event: CalendarEvent = {
      id: 'ev-rtl-vertical',
      title: '会議',
      start: `${DAY}T10:00`,
      end: `${DAY}T11:00`,
      resourceId: 'room-a',
    };
    const { container, sink } = renderHarness({ resources: [ROOM_A, ROOM_B], events: [event] });

    await act(async () => {
      fireEvent.keyDown(getEventElement(container, 'ev-rtl-vertical', `${DAY}T10:00`), {
        key: 'ArrowDown',
      });
    });

    expect(sink.current?.api.getEvents()[0]).toMatchObject({
      start: at(`${DAY}T10:15`),
      end: at(`${DAY}T11:15`),
      resourceId: 'room-a',
    });
  });
});

describe('useResourceGridDrag - ポインタを止めたままグリッドがスクロールした場合', () => {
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
   * スクロールコンテナ（ルートの `resource`）を高さ 600px の窓にし、列の矩形がスクロール位置の
   * 分だけ上へずれるようにする（列の高さは 1440px = 1 分 1px のまま）。
   */
  function mockScrollableRoot(container: HTMLElement): HTMLElement {
    const root = container.querySelector('[data-koyomi="resource"]');
    if (!(root instanceof HTMLElement)) {
      throw new Error('リソースビューのルート要素が見つかりません');
    }
    vi.spyOn(root, 'getBoundingClientRect').mockReturnValue(
      DOMRect.fromRect({ x: 0, y: 0, width: 2 * COLUMN_WIDTH, height: 600 }),
    );
    container.querySelectorAll('[data-koyomi="resource-column"]').forEach((element, index) => {
      vi.spyOn(element, 'getBoundingClientRect').mockImplementation(() =>
        DOMRect.fromRect({
          x: index * COLUMN_WIDTH,
          y: -root.scrollTop,
          width: COLUMN_WIDTH,
          height: COLUMN_HEIGHT,
        }),
      );
    });
    return root;
  }

  /** ホイールやトラックパッドによるスクロールを再現する（位置を変えて scroll イベントを発火する）。 */
  function scrollRootTo(root: HTMLElement, scrollTop: number): void {
    act(() => {
      root.scrollTop = scrollTop;
      root.dispatchEvent(new Event('scroll'));
    });
  }

  it('オートスクロールでグリッドが動くと、プレビューはポインタ直下の時刻へ追従し、離した結果と一致する', () => {
    const frames = stubAnimationFrames();
    const onSelectRange = vi.fn();
    const { container, sink } = renderHarness({
      resources: [ROOM_A, ROOM_B],
      callbacks: { onSelectRange },
    });
    const root = mockScrollableRoot(container);
    const x = columnCenterX(0);

    firePointerDown(getColumnElement(container, 0), x, 300); // 05:00
    movePointer(x, 596); // コンテナ下端（600）の手前で止める
    expect(sink.current?.api.getState().dragPreview?.range).toEqual({
      start: at(`${DAY}T05:00`),
      end: at(`${DAY}T10:00`),
    });

    // ポインタは動かさず、オートスクロールだけが 9 フレーム進む（1 フレームあたり約 13.3px）
    for (let frame = 0; frame < 9; frame += 1) {
      frames.runFrame();
    }
    expect(root.scrollTop).toBeCloseTo(120);

    // ポインタ（y=596）の直下は 716 分 → 12:00 にスナップ
    const shown = sink.current?.api.getState().dragPreview?.range;
    expect(shown).toEqual({ start: at(`${DAY}T05:00`), end: at(`${DAY}T12:00`) });

    releasePointer(x, 596);
    expect(onSelectRange).toHaveBeenCalledWith({
      range: shown,
      allDay: false,
      resourceId: 'room-a',
    });
  });

  it('ドラッグ中にホイール等でグリッドがスクロールされると、最後のポインタ位置からプレビューを計算し直す', () => {
    const event: CalendarEvent = {
      id: 'ev-wheel',
      title: '会議',
      start: `${DAY}T05:00`,
      end: `${DAY}T06:00`,
      resourceId: 'room-a',
    };
    const { container, sink } = renderHarness({ resources: [ROOM_A, ROOM_B], events: [event] });
    const root = mockScrollableRoot(container);

    firePointerDown(getEventElement(container, 'ev-wheel', `${DAY}T05:00`), columnCenterX(0), 330);
    movePointer(columnCenterX(1), 360); // room-b 列へ、+30 分（端から離れているためオートスクロールはしない）
    scrollRootTo(root, 120);

    // ポインタ直下は 480 分。掴んだ位置（5:30）との差 +2 時間 30 分
    const shown = sink.current?.api.getState().dragPreview;
    expect(shown).toMatchObject({
      range: { start: at(`${DAY}T07:30`), end: at(`${DAY}T08:30`) },
      resourceId: 'room-b',
    });

    releasePointer(columnCenterX(1), 360);
    expect(sink.current?.api.getEvents()[0]).toMatchObject({
      start: at(`${DAY}T07:30`),
      end: at(`${DAY}T08:30`),
      resourceId: 'room-b',
    });
  });

  it('予定を押しただけでポインタを動かしていない間のスクロールでは、移動にならない', () => {
    const onEventChange = vi.fn();
    const event: CalendarEvent = {
      id: 'ev-pressed',
      title: '会議',
      start: `${DAY}T05:00`,
      end: `${DAY}T06:00`,
      resourceId: 'room-a',
    };
    const { container, sink } = renderHarness({
      resources: [ROOM_A, ROOM_B],
      events: [event],
      callbacks: { onEventChange },
    });
    const root = mockScrollableRoot(container);

    firePointerDown(
      getEventElement(container, 'ev-pressed', `${DAY}T05:00`),
      columnCenterX(0),
      330,
    );
    scrollRootTo(root, 120);

    expect(sink.current?.api.getState().dragPreview).toBeNull();
    releasePointer(columnCenterX(0), 330);
    expect(onEventChange).not.toHaveBeenCalled();
  });
});
