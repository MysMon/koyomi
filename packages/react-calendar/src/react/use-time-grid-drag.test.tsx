/**
 * use-time-grid-drag.ts のテスト。
 *
 * `useCalendar` は未実装のため、`createCalendar` と `useSyncExternalStore` を
 * 直接組み合わせた最小限のテストハーネスで `UseCalendarResult` 相当の値を作る。
 *
 * jsdom は PointerEvent 未実装のことがあるため、document へのポインタ操作の
 * ディスパッチには `MouseEvent` を使う。列要素の矩形は `getBoundingClientRect` を
 * モックして固定する（列の幅 100px・高さ 1440px = 1 分 1px として clientY を分に
 * 対応させる）。
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { ReactElement, Ref } from 'react';
import { useRef, useSyncExternalStore } from 'react';
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from 'vitest';
import { createCalendar } from '../core/calendar';
import { parseDateValue } from '../core/timezone';
import type {
  BusinessHoursRule,
  CalendarApi,
  CalendarEvent,
  EventOccurrence,
  RecurringEditScope,
  TimeGridDay,
} from '../core/types';
import { autoScrollVelocity } from './drag-common';
import type { CalendarInteractionCallbacks, UseCalendarResult } from './types';
import type { TimeGridDragHandlers } from './use-time-grid-drag';
import { useTimeGridDrag } from './use-time-grid-drag';

// jsdom はこの環境で document.elementFromPoint を実装していない（typeof が 'undefined'）。
// vi.spyOn は既存の関数にしかスパイできないため、既定実装（常に null＝領域外）を
// 一度だけ用意しておく（各テストでは vi.spyOn でこれを上書きし、afterEach で復元する）。
if (typeof document.elementFromPoint !== 'function') {
  document.elementFromPoint = () => null;
}

const TOKYO = 'Asia/Tokyo';
const NOW = new Date('2026-07-15T01:00:00Z');

/** 東京タイムゾーンの現地時刻 `'YYYY-MM-DDTHH:mm'` から絶対時刻を作るテストヘルパ。 */
function at(isoLocal: string): Date {
  return parseDateValue(isoLocal, TOKYO, false);
}

// 表示週（weekStartsOn: 0）は 2026-07-12（日）〜 2026-07-18（土）。
const SUN = '2026-07-12';
const MON = '2026-07-13';
const TUE = '2026-07-14';
const WED = '2026-07-15';
const THU = '2026-07-16';
const FRI = '2026-07-17';
const SAT = '2026-07-18';
const WEEK_KEYS = [SUN, MON, TUE, WED, THU, FRI, SAT];

/** 列の幅（px）。列ごとに重ならない範囲を割り当てる。 */
const COLUMN_WIDTH = 100;
/** 列の高さ（px）。1440px = 24h とし、clientY(px) がそのまま「日内の分」になるようにする。 */
const COLUMN_HEIGHT = 1440;

/** 指定した日付キーの列の中心 clientX を返す。 */
function columnCenterX(key: string): number {
  const index = WEEK_KEYS.indexOf(key);
  return index * COLUMN_WIDTH + COLUMN_WIDTH / 2;
}

/** テストで `useTimeGridDrag` の戻り値と `UseCalendarResult` を横取りするための入れ物。 */
interface Sink {
  calendar: UseCalendarResult;
  drag: TimeGridDragHandlers;
}

/** `createCalendar` を一度だけ作成し、`useSyncExternalStore` で購読する最小ハーネス。 */
function useHarnessCalendar(factory: () => CalendarApi): UseCalendarResult {
  const apiRef = useRef<CalendarApi | null>(null);
  if (apiRef.current === null) {
    apiRef.current = factory();
  }
  const api = apiRef.current;
  const state = useSyncExternalStore(api.subscribe, api.getState);
  return { api, state, viewModel: api.getViewModel() };
}

/**
 * `Ref<HTMLElement>` を `<div>`（`Ref<HTMLDivElement>`）にそのまま渡せるようにする
 * テスト用アダプタ。`getDayProps` の `ref` は要素の具体的なタグ名を問わないため
 * `HTMLElement` 型だが、JSX の `<div ref={...}>` は `HTMLDivElement` を要求する。
 */
function toDivRef(ref: Ref<HTMLElement>): (element: HTMLDivElement | null) => void {
  return (element) => {
    if (typeof ref === 'function') {
      ref(element);
      return;
    }
    if (ref !== null) {
      ref.current = element;
    }
  };
}

/** 週ビューを描画し、各日列とその中の予定・リサイズハンドルに props をスプレッドするハーネス。 */
function Harness(props: {
  factory: () => CalendarApi;
  callbacks?: CalendarInteractionCallbacks;
  sink: { current: Sink | null };
}): ReactElement {
  const calendar = useHarnessCalendar(props.factory);
  const drag = useTimeGridDrag(
    props.callbacks === undefined ? { calendar } : { calendar, callbacks: props.callbacks },
  );
  props.sink.current = { calendar, drag };

  const { viewModel } = calendar;
  if (viewModel.type !== 'timeGrid') {
    throw new Error('テストは時間グリッドビューを前提とする');
  }

  return (
    // ルート要素は本番の時間グリッドビュー（`time-grid-view.tsx`）と同じ
    // `data-koyomi="timegrid"` を持つ（`use-time-grid-drag.ts` のキーボード削除後の
    // フォーカス管理が、このビュールートを基点にオカレンスを探索するため）。
    <div data-koyomi="timegrid">
      <div data-koyomi="timegrid-body" data-testid="timegrid-body">
        {viewModel.days.map((day) => {
          const { ref: dayRef, ...dayProps } = drag.getDayProps(day);
          return (
            <div key={day.key} {...dayProps} ref={toDivRef(dayRef)} data-testid={`day-${day.key}`}>
              {day.items.map((item) => {
                const eventProps = drag.getEventProps(item);
                const endResizeProps = drag.getResizeHandleProps(item);
                const startResizeProps = drag.getResizeHandleProps(item, 'start');
                return (
                  <div
                    key={item.occurrence.key}
                    {...eventProps}
                    data-testid={`event-${item.occurrence.key}`}
                  >
                    <div
                      {...startResizeProps}
                      data-testid={`resize-start-${item.occurrence.key}`}
                    />
                    <div {...endResizeProps} data-testid={`resize-${item.occurrence.key}`} />
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** 各日列の `getBoundingClientRect` をモックし、列ごとに重ならない矩形を割り当てる。 */
function mockAllColumnRects(): void {
  WEEK_KEYS.forEach((key, index) => {
    const element = screen.getByTestId(`day-${key}`);
    vi.spyOn(element, 'getBoundingClientRect').mockReturnValue(
      DOMRect.fromRect({
        x: index * COLUMN_WIDTH,
        y: 0,
        width: COLUMN_WIDTH,
        height: COLUMN_HEIGHT,
      }),
    );
  });
}

/** テスト用カレンダー＋ハーネスを描画するヘルパ。 */
function renderHarness(
  options: {
    events?: readonly CalendarEvent[];
    callbacks?: CalendarInteractionCallbacks;
    snapMinutes?: number;
    defaultEventMinutes?: number;
    slotMinTime?: string;
    slotMaxTime?: string;
    eventOverlap?: boolean;
    eventConstraint?: 'businessHours' | readonly BusinessHoursRule[];
    businessHours?: readonly BusinessHoursRule[];
  } = {},
): { sink: { current: Sink | null }; unmount: () => void } {
  const {
    events = [],
    callbacks,
    snapMinutes = 15,
    defaultEventMinutes = 60,
    slotMinTime,
    slotMaxTime,
    eventOverlap,
    eventConstraint,
    businessHours,
  } = options;
  const sink: { current: Sink | null } = { current: null };
  const factory = (): CalendarApi =>
    createCalendar({
      timeZone: TOKYO,
      initialView: 'week',
      weekStartsOn: 0,
      initialDate: NOW,
      now: () => NOW,
      events,
      snapMinutes,
      defaultEventMinutes,
      ...(slotMinTime !== undefined ? { slotMinTime } : {}),
      ...(slotMaxTime !== undefined ? { slotMaxTime } : {}),
      ...(eventOverlap !== undefined ? { eventOverlap } : {}),
      ...(eventConstraint !== undefined ? { eventConstraint } : {}),
      ...(businessHours !== undefined ? { businessHours } : {}),
    });

  const view =
    callbacks === undefined
      ? render(<Harness factory={factory} sink={sink} />)
      : render(<Harness factory={factory} sink={sink} callbacks={callbacks} />);

  mockAllColumnRects();
  return { sink, unmount: view.unmount };
}

/**
 * React 要素への pointerdown ディスパッチ。
 *
 * jsdom 26 は `PointerEvent` 未実装のため、`fireEvent.pointerDown` は内部で
 * `Event` にフォールバックし `clientX` / `clientY` / `button` が失われる。
 * ここでは `MouseEvent` を `'pointerdown'` として明示的に生成し、それらの
 * プロパティを確実に持たせた上でディスパッチする。
 */
function firePointerDown(element: Element, clientX: number, clientY: number): void {
  fireEvent(
    element,
    new MouseEvent('pointerdown', { clientX, clientY, button: 0, bubbles: true, cancelable: true }),
  );
}

/** 非左ボタン（右クリック等）の pointerdown ディスパッチ。 */
function fireNonPrimaryPointerDown(element: Element, clientX: number, clientY: number): void {
  fireEvent(
    element,
    new MouseEvent('pointerdown', { clientX, clientY, button: 2, bubbles: true, cancelable: true }),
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

/** document への pointerup ディスパッチ（繰り返しのスコープ解決など非同期処理を待つ版）。 */
async function releasePointerAsync(clientX: number, clientY: number): Promise<void> {
  await act(async () => {
    document.dispatchEvent(new MouseEvent('pointerup', { clientX, clientY, bubbles: true }));
  });
}

/** document への Escape キー押下ディスパッチ。 */
function pressEscape(): void {
  act(() => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
}

/** document への pointercancel ディスパッチ。 */
function firePointerCancel(): void {
  act(() => {
    document.dispatchEvent(new MouseEvent('pointercancel', { bubbles: true }));
  });
}

/**
 * テスト用の終日行の要素（`data-koyomi="allday-cell"`）を作る。
 * `document.elementFromPoint` のモック戻り値として使う。DOM に接続しなくても
 * `Element#closest` は自身の祖先チェーンだけを辿るため機能する。
 */
function makeAlldayCellElement(): HTMLElement {
  const element = document.createElement('div');
  element.setAttribute('data-koyomi', 'allday-cell');
  return element;
}

/** ハーネスが描画している時間グリッドビューの `days` を取得する。 */
function getTimeGridDays(sink: Sink): readonly TimeGridDay[] {
  const { viewModel } = sink.calendar;
  if (viewModel.type !== 'timeGrid') {
    throw new Error('テストは時間グリッドビューを前提とする');
  }
  return viewModel.days;
}

describe('useTimeGridDrag', () => {
  it('空き領域のドラッグで onSelectRange が snap 済みの範囲で呼ばれる', () => {
    const onSelectRange = vi.fn();
    const { sink } = renderHarness({ callbacks: { onSelectRange } });
    const dayEl = screen.getByTestId(`day-${MON}`);
    const x = columnCenterX(MON);

    firePointerDown(dayEl, x, 600); // 10:00
    movePointer(x, 690); // 11:30
    releasePointer(x, 690);

    expect(onSelectRange).toHaveBeenCalledWith({
      range: { start: at(`${MON}T10:00`), end: at(`${MON}T11:30`) },
      allDay: false,
    });
    expect(sink.current?.calendar.api.getEvents()).toHaveLength(0);
  });

  it('onSelectRange 省略時は createEvent で即時作成される', () => {
    const { sink } = renderHarness();
    const dayEl = screen.getByTestId(`day-${SUN}`);
    const x = columnCenterX(SUN);

    firePointerDown(dayEl, x, 540); // 9:00
    movePointer(x, 600); // 10:00
    releasePointer(x, 600);

    const events = sink.current?.calendar.api.getEvents() ?? [];
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      title: '(タイトルなし)',
      start: at(`${SUN}T09:00`),
      end: at(`${SUN}T10:00`),
    });
  });

  it('onSelectRange 省略時は onEventCreate が作成イベント・changes・selection 付きで呼ばれる', () => {
    const onEventCreate = vi.fn();
    const { sink } = renderHarness({ callbacks: { onEventCreate } });
    const dayEl = screen.getByTestId(`day-${SUN}`);
    const x = columnCenterX(SUN);

    firePointerDown(dayEl, x, 540); // 9:00
    movePointer(x, 600); // 10:00
    releasePointer(x, 600);

    const events = sink.current?.calendar.api.getEvents() ?? [];
    expect(events).toHaveLength(1);
    expect(onEventCreate).toHaveBeenCalledWith({
      event: events[0],
      changes: [{ after: events[0], index: 0 }],
      selection: { range: { start: at(`${SUN}T09:00`), end: at(`${SUN}T10:00`) }, allDay: false },
    });
  });

  it('onSelectRange 指定時は onEventCreate が呼ばれない（既定即時作成自体が行われないため）', () => {
    const onSelectRange = vi.fn();
    const onEventCreate = vi.fn();
    renderHarness({ callbacks: { onSelectRange, onEventCreate } });
    const dayEl = screen.getByTestId(`day-${SUN}`);
    const x = columnCenterX(SUN);

    firePointerDown(dayEl, x, 540); // 9:00
    movePointer(x, 600); // 10:00
    releasePointer(x, 600);

    expect(onSelectRange).toHaveBeenCalledTimes(1);
    expect(onEventCreate).not.toHaveBeenCalled();
  });

  it('クリック（移動なし）で defaultEventMinutes の長さの範囲になる', () => {
    const onSelectRange = vi.fn();
    const { sink } = renderHarness({ callbacks: { onSelectRange }, defaultEventMinutes: 45 });
    const dayEl = screen.getByTestId(`day-${MON}`);
    const x = columnCenterX(MON);

    firePointerDown(dayEl, x, 600); // 10:00
    releasePointer(x, 600);

    expect(onSelectRange).toHaveBeenCalledWith({
      range: { start: at(`${MON}T10:00`), end: at(`${MON}T10:45`) },
      allDay: false,
    });
    expect(sink.current?.calendar.api.getEvents()).toHaveLength(0);
  });

  it('pointerdown 直後に同一位置相当の pointermove が発生しても空き領域の作成はクリック扱いになる（defaultEventMinutes 長）', () => {
    // 実ブラウザではクリック操作でも微小な pointermove が発生することがある。
    // 座標が変わらず計算結果（プレビュー範囲）も変化しない場合は「実質的な移動なし」
    // として扱い、snapMinutes 長ではなく defaultEventMinutes 長で作成されるべき。
    const onSelectRange = vi.fn();
    const { sink } = renderHarness({ callbacks: { onSelectRange }, defaultEventMinutes: 45 });
    const dayEl = screen.getByTestId(`day-${MON}`);
    const x = columnCenterX(MON);

    firePointerDown(dayEl, x, 600); // 10:00
    movePointer(x, 600); // 同一位置相当の pointermove（実質移動なし）
    releasePointer(x, 600);

    expect(onSelectRange).toHaveBeenCalledWith({
      range: { start: at(`${MON}T10:00`), end: at(`${MON}T10:45`) },
      allDay: false,
    });
    expect(sink.current?.calendar.api.getEvents()).toHaveLength(0);
  });

  it('pointerdown 直後に同一位置相当の pointermove が発生してもイベント上のドラッグは確定せず、後続 click で onEventClick が呼ばれる', () => {
    const onEventClick = vi.fn();
    const onEventChange = vi.fn();
    const event: CalendarEvent = {
      id: 'ev-jitter-click',
      title: '対象',
      start: `${TUE}T09:00`,
      end: `${TUE}T09:30`,
    };
    renderHarness({ events: [event], callbacks: { onEventClick, onEventChange } });
    const occurrenceKey = `ev-jitter-click@${at(`${TUE}T09:00`).toISOString()}`;
    const eventEl = screen.getByTestId(`event-${occurrenceKey}`);
    const x = columnCenterX(TUE);

    firePointerDown(eventEl, x, 540); // 09:00 を掴む
    movePointer(x, 540); // 同一位置相当の pointermove（実質移動なし）
    releasePointer(x, 540);

    // ドラッグは確定していないため、変更コールバックは呼ばれない
    expect(onEventChange).not.toHaveBeenCalled();

    // 移動確定による抑制がかからないため、click は onEventClick に委譲される
    fireEvent.click(eventEl);
    expect(onEventClick).toHaveBeenCalledTimes(1);
  });

  it('イベントのドラッグ移動で開始・終了が更新される（単発イベント）', () => {
    const onEventChange = vi.fn();
    const event: CalendarEvent = {
      id: 'ev-move',
      title: '会議',
      start: `${TUE}T10:00`,
      end: `${TUE}T11:00`,
    };
    const { sink } = renderHarness({ events: [event], callbacks: { onEventChange } });

    const occurrenceKey = `ev-move@${at(`${TUE}T10:00`).toISOString()}`;
    const eventEl = screen.getByTestId(`event-${occurrenceKey}`);
    const x = columnCenterX(TUE);

    firePointerDown(eventEl, x, 615); // 10:15 を掴む
    movePointer(x, 735); // 12:15 まで移動（+2h）
    releasePointer(x, 735);

    const events = sink.current?.calendar.api.getEvents() ?? [];
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ start: at(`${TUE}T12:00`), end: at(`${TUE}T13:00`) });
    expect(onEventChange).toHaveBeenCalledWith({
      occurrence: expect.objectContaining({ eventId: 'ev-move' }),
      newRange: { start: at(`${TUE}T12:00`), end: at(`${TUE}T13:00`) },
      allDay: false,
      scope: null,
      // 単発イベントの移動では、変更前（event）・変更後（events[0]）の
      // before/after が 1 件のみ含まれる
      changes: [{ before: event, after: events[0], index: 0 }],
    });
  });

  it('繰り返しイベントの移動で resolveRecurringScope が呼ばれ、this を選ぶとオーバーライドが作成される', async () => {
    const resolveRecurringScope = vi.fn(
      async (
        _occurrence: EventOccurrence,
        _action: 'move' | 'resize' | 'delete' | 'update',
      ): Promise<RecurringEditScope | null> => 'this',
    );
    const event: CalendarEvent = {
      id: 'recurring-1',
      title: '定例',
      start: '2026-07-01T10:00',
      end: '2026-07-01T11:00',
      rrule: 'FREQ=WEEKLY;BYDAY=WE',
    };
    const { sink } = renderHarness({ events: [event], callbacks: { resolveRecurringScope } });

    const occurrenceKey = `recurring-1@${at(`${WED}T10:00`).toISOString()}`;
    const eventEl = screen.getByTestId(`event-${occurrenceKey}`);
    const x = columnCenterX(WED);

    firePointerDown(eventEl, x, 600); // 10:00
    movePointer(x, 720); // 12:00（+2h）
    await releasePointerAsync(x, 720);

    expect(resolveRecurringScope).toHaveBeenCalledWith(
      expect.objectContaining({ eventId: 'recurring-1' }),
      'move',
    );
    const events = sink.current?.calendar.api.getEvents() ?? [];
    expect(events).toHaveLength(2);
    const override = events.find((candidate) => candidate.recurringEventId === 'recurring-1');
    expect(override).toMatchObject({ start: at(`${WED}T12:00`), end: at(`${WED}T13:00`) });
  });

  it('RDATE-only の移動でも this スコープが選択したオカレンスだけに適用される', async () => {
    const resolveRecurringScope = vi.fn().mockResolvedValue('this' as RecurringEditScope);
    const event: CalendarEvent = {
      id: 'rdates-only-drag',
      title: '臨時開催',
      start: `${WED}T10:00`,
      end: `${WED}T11:00`,
      rdates: [`${THU}T10:00`],
    };
    const { sink } = renderHarness({ events: [event], callbacks: { resolveRecurringScope } });
    const occurrenceKey = `rdates-only-drag@${at(`${THU}T10:00`).toISOString()}`;
    const eventEl = screen.getByTestId(`event-${occurrenceKey}`);
    const x = columnCenterX(THU);

    firePointerDown(eventEl, x, 600);
    movePointer(x, 720);
    await releasePointerAsync(x, 720);

    expect(resolveRecurringScope).toHaveBeenCalledWith(
      expect.objectContaining({ eventId: 'rdates-only-drag' }),
      'move',
    );
    const occurrences = sink.current?.calendar.api.getOccurrences({
      start: at(`${WED}T00:00`),
      end: at(`${FRI}T00:00`),
    });
    expect(occurrences?.map((occurrence) => occurrence.start.toISOString())).toEqual([
      at(`${WED}T10:00`).toISOString(),
      at(`${THU}T12:00`).toISOString(),
    ]);
  });

  it('繰り返しイベントの移動で resolveRecurringScope が null を返すとキャンセルされる', async () => {
    const resolveRecurringScope = vi.fn(
      async (
        _occurrence: EventOccurrence,
        _action: 'move' | 'resize' | 'delete' | 'update',
      ): Promise<RecurringEditScope | null> => null,
    );
    const event: CalendarEvent = {
      id: 'recurring-2',
      title: '定例',
      start: '2026-07-01T10:00',
      end: '2026-07-01T11:00',
      rrule: 'FREQ=WEEKLY;BYDAY=WE',
    };
    const { sink } = renderHarness({ events: [event], callbacks: { resolveRecurringScope } });

    const occurrenceKey = `recurring-2@${at(`${WED}T10:00`).toISOString()}`;
    const eventEl = screen.getByTestId(`event-${occurrenceKey}`);
    const x = columnCenterX(WED);

    firePointerDown(eventEl, x, 600);
    movePointer(x, 720);
    await releasePointerAsync(x, 720);

    const events = sink.current?.calendar.api.getEvents() ?? [];
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ start: '2026-07-01T10:00', end: '2026-07-01T11:00' });
    expect(sink.current?.calendar.state.dragPreview).toBeNull();
  });

  it('editable: false のイベントはドラッグを開始しない', () => {
    const event: CalendarEvent = {
      id: 'ev-fixed',
      title: '固定',
      start: `${THU}T10:00`,
      end: `${THU}T11:00`,
      editable: false,
    };
    const { sink } = renderHarness({ events: [event] });
    const occurrenceKey = `ev-fixed@${at(`${THU}T10:00`).toISOString()}`;
    const eventEl = screen.getByTestId(`event-${occurrenceKey}`);
    const x = columnCenterX(THU);

    firePointerDown(eventEl, x, 600);
    movePointer(x, 720);
    releasePointer(x, 720);

    const events = sink.current?.calendar.api.getEvents() ?? [];
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ start: `${THU}T10:00`, end: `${THU}T11:00` });
    expect(sink.current?.calendar.state.dragPreview).toBeNull();
    expect(eventEl).not.toHaveAttribute('data-koyomi-dragging');
  });

  it('リサイズで終了時刻だけが変わる', () => {
    const event: CalendarEvent = {
      id: 'ev-resize',
      title: '会議',
      start: `${FRI}T10:00`,
      end: `${FRI}T11:00`,
    };
    const { sink } = renderHarness({ events: [event] });
    const occurrenceKey = `ev-resize@${at(`${FRI}T10:00`).toISOString()}`;
    const handleEl = screen.getByTestId(`resize-${occurrenceKey}`);
    const x = columnCenterX(FRI);

    firePointerDown(handleEl, x, 660); // 11:00
    movePointer(x, 720); // 12:00
    releasePointer(x, 720);

    const events = sink.current?.calendar.api.getEvents() ?? [];
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ start: at(`${FRI}T10:00`), end: at(`${FRI}T12:00`) });
  });

  it('リサイズは最小 snap 分の長さを下回らない（開始より前に戻しても end は開始+snap 分）', () => {
    const event: CalendarEvent = {
      id: 'ev-resize-min',
      title: '会議',
      start: `${FRI}T10:00`,
      end: `${FRI}T11:00`,
    };
    const { sink } = renderHarness({ events: [event] });
    const occurrenceKey = `ev-resize-min@${at(`${FRI}T10:00`).toISOString()}`;
    const handleEl = screen.getByTestId(`resize-${occurrenceKey}`);
    const x = columnCenterX(FRI);

    firePointerDown(handleEl, x, 660); // 11:00
    movePointer(x, 300); // 5:00（開始より前）
    releasePointer(x, 300);

    const events = sink.current?.calendar.api.getEvents() ?? [];
    expect(events[0]).toMatchObject({ start: at(`${FRI}T10:00`), end: at(`${FRI}T10:15`) });
  });

  it('リサイズハンドルの単純クリックは親の onClick に伝播せず onEventClick が誤発火しない', () => {
    // pointerdown → pointerup（移動なし）の後、実ブラウザは click イベントを発火する。
    // ハンドルが click を握りつぶさないと親のイベント要素まで伝播し、
    // 誤って onEventClick が呼ばれてしまう。
    const onEventClick = vi.fn();
    const event: CalendarEvent = {
      id: 'ev-handle-click',
      title: '対象',
      start: `${FRI}T09:00`,
      end: `${FRI}T09:30`,
    };
    renderHarness({ events: [event], callbacks: { onEventClick } });
    const occurrenceKey = `ev-handle-click@${at(`${FRI}T09:00`).toISOString()}`;
    const handleEl = screen.getByTestId(`resize-${occurrenceKey}`);
    const x = columnCenterX(FRI);

    firePointerDown(handleEl, x, 540); // 09:00
    releasePointer(x, 540); // 移動なしで即リリース

    fireEvent.click(handleEl);

    expect(onEventClick).not.toHaveBeenCalled();
  });

  it('Escape でドラッグをキャンセルする（イベントは変更されない）', () => {
    const event: CalendarEvent = {
      id: 'ev-escape',
      title: '会議',
      start: `${SAT}T10:00`,
      end: `${SAT}T11:00`,
    };
    const { sink } = renderHarness({ events: [event] });
    const occurrenceKey = `ev-escape@${at(`${SAT}T10:00`).toISOString()}`;
    const eventEl = screen.getByTestId(`event-${occurrenceKey}`);
    const x = columnCenterX(SAT);

    firePointerDown(eventEl, x, 600);
    movePointer(x, 720);
    expect(sink.current?.calendar.state.dragPreview).not.toBeNull();

    pressEscape();
    expect(sink.current?.calendar.state.dragPreview).toBeNull();

    // Escape 後は document のリスナーが外れているため、以降の pointerup は無視される
    releasePointer(x, 720);

    const events = sink.current?.calendar.api.getEvents() ?? [];
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ start: `${SAT}T10:00`, end: `${SAT}T11:00` });
  });

  it('previewFor が対象日のその日に該当する区間を返し、他の日は null になる', () => {
    const { sink } = renderHarness();
    const dayEl = screen.getByTestId(`day-${MON}`);
    const x = columnCenterX(MON);

    firePointerDown(dayEl, x, 600); // 10:00
    movePointer(x, 690); // 11:30

    const viewModel = sink.current?.calendar.viewModel;
    if (viewModel === undefined || viewModel.type !== 'timeGrid') {
      throw new Error('timeGrid ビューモデルを期待');
    }
    const monday = viewModel.days.find((day) => day.key === MON);
    const tuesday = viewModel.days.find((day) => day.key === TUE);
    if (monday === undefined || tuesday === undefined) {
      throw new Error('対象日が見つからない');
    }

    expect(sink.current?.drag.previewFor(monday)).toEqual({
      kind: 'create',
      startMinutes: 600,
      endMinutes: 690,
    });
    expect(sink.current?.drag.previewFor(tuesday)).toBeNull();

    releasePointer(x, 690);
  });

  it('非左クリック（button !== 0）では作成・移動・リサイズのドラッグが一切開始されない', () => {
    const event: CalendarEvent = {
      id: 'ev-rightclick',
      title: '対象',
      start: `${TUE}T10:00`,
      end: `${TUE}T11:00`,
    };
    const { sink } = renderHarness({ events: [event] });
    const occurrenceKey = `ev-rightclick@${at(`${TUE}T10:00`).toISOString()}`;
    const dayEl = screen.getByTestId(`day-${MON}`);
    const eventEl = screen.getByTestId(`event-${occurrenceKey}`);
    const handleEl = screen.getByTestId(`resize-${occurrenceKey}`);
    const x = columnCenterX(TUE);

    // 作成
    fireNonPrimaryPointerDown(dayEl, columnCenterX(MON), 600);
    movePointer(columnCenterX(MON), 700);
    releasePointer(columnCenterX(MON), 700);
    // 移動
    fireNonPrimaryPointerDown(eventEl, x, 630);
    movePointer(x, 720);
    releasePointer(x, 720);
    // リサイズ
    fireNonPrimaryPointerDown(handleEl, x, 660);
    movePointer(x, 750);
    releasePointer(x, 750);

    const events = sink.current?.calendar.api.getEvents() ?? [];
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ start: `${TUE}T10:00`, end: `${TUE}T11:00` });
    expect(sink.current?.calendar.state.dragPreview).toBeNull();
  });

  it('onKeyDown: Delete で単発イベントが削除される', () => {
    const event: CalendarEvent = {
      id: 'ev-delete',
      title: '削除対象',
      start: `${TUE}T09:00`,
      end: `${TUE}T09:30`,
    };
    const { sink } = renderHarness({ events: [event] });
    const occurrenceKey = `ev-delete@${at(`${TUE}T09:00`).toISOString()}`;
    const eventEl = screen.getByTestId(`event-${occurrenceKey}`);

    fireEvent.keyDown(eventEl, { key: 'Delete' });

    expect(sink.current?.calendar.api.getEvents()).toHaveLength(0);
  });

  it('onKeyDown: editable: false の単発イベントは Delete でも削除されない', () => {
    const event: CalendarEvent = {
      id: 'ev-locked',
      title: '固定（削除不可）',
      start: `${TUE}T09:00`,
      end: `${TUE}T09:30`,
      editable: false,
    };
    const { sink } = renderHarness({ events: [event] });
    const occurrenceKey = `ev-locked@${at(`${TUE}T09:00`).toISOString()}`;
    const eventEl = screen.getByTestId(`event-${occurrenceKey}`);

    fireEvent.keyDown(eventEl, { key: 'Delete' });
    fireEvent.keyDown(eventEl, { key: 'Backspace' });

    expect(sink.current?.calendar.api.getEvents()).toHaveLength(1);
  });

  it('onKeyDown: editable: false の繰り返しイベントは Delete でもスコープ解決すら呼ばれない', () => {
    const resolveRecurringScope = vi.fn().mockResolvedValue('all' as RecurringEditScope);
    const event: CalendarEvent = {
      id: 'ev-locked-recurring',
      title: '固定（繰り返し・削除不可）',
      start: '2026-07-01T10:00',
      end: '2026-07-01T11:00',
      rrule: 'FREQ=DAILY',
      editable: false,
    };
    const { sink } = renderHarness({ events: [event], callbacks: { resolveRecurringScope } });
    const occurrenceKey = `ev-locked-recurring@${at(`${TUE}T10:00`).toISOString()}`;
    const eventEl = screen.getByTestId(`event-${occurrenceKey}`);

    fireEvent.keyDown(eventEl, { key: 'Delete' });

    expect(resolveRecurringScope).not.toHaveBeenCalled();
    expect(sink.current?.calendar.api.getEvents()).toHaveLength(1);
    expect(sink.current?.calendar.api.getEvents()[0]?.exdates).toBeUndefined();
  });

  it('onKeyDown: Enter で onEventClick 相当の処理が呼ばれる', () => {
    const onEventClick = vi.fn();
    const event: CalendarEvent = {
      id: 'ev-enter',
      title: '対象',
      start: `${TUE}T09:00`,
      end: `${TUE}T09:30`,
    };
    renderHarness({ events: [event], callbacks: { onEventClick } });
    const occurrenceKey = `ev-enter@${at(`${TUE}T09:00`).toISOString()}`;
    const eventEl = screen.getByTestId(`event-${occurrenceKey}`);

    fireEvent.keyDown(eventEl, { key: 'Enter' });

    expect(onEventClick).toHaveBeenCalledTimes(1);
    expect(onEventClick).toHaveBeenCalledWith(
      expect.objectContaining({ eventId: 'ev-enter' }),
      expect.any(MouseEvent),
    );
  });

  it('クリック（移動なしの pointerup）だけでは onEventClick は呼ばれない（onClick に委譲）', () => {
    const onEventClick = vi.fn();
    const event: CalendarEvent = {
      id: 'ev-click-only',
      title: '対象',
      start: `${TUE}T09:00`,
      end: `${TUE}T09:30`,
    };
    renderHarness({ events: [event], callbacks: { onEventClick } });
    const occurrenceKey = `ev-click-only@${at(`${TUE}T09:00`).toISOString()}`;
    const eventEl = screen.getByTestId(`event-${occurrenceKey}`);
    const x = columnCenterX(TUE);

    firePointerDown(eventEl, x, 540);
    releasePointer(x, 540);

    expect(onEventClick).not.toHaveBeenCalled();

    fireEvent.click(eventEl);
    expect(onEventClick).toHaveBeenCalledTimes(1);
  });

  it('ドラッグ移動を確定した直後の click は抑制される', () => {
    const onEventClick = vi.fn();
    const event: CalendarEvent = {
      id: 'ev-suppress',
      title: '対象',
      start: `${TUE}T10:00`,
      end: `${TUE}T11:00`,
    };
    renderHarness({ events: [event], callbacks: { onEventClick } });
    const occurrenceKey = `ev-suppress@${at(`${TUE}T10:00`).toISOString()}`;
    const eventEl = screen.getByTestId(`event-${occurrenceKey}`);
    const x = columnCenterX(TUE);

    firePointerDown(eventEl, x, 600);
    movePointer(x, 660); // 10:00 → 11:00 へ移動
    releasePointer(x, 660);

    // occurrence.key は開始時刻を含むため、移動により対応する DOM 要素も入れ替わる
    const movedKey = `ev-suppress@${at(`${TUE}T11:00`).toISOString()}`;
    const movedEl = screen.getByTestId(`event-${movedKey}`);

    // ブラウザは pointerup 後に click を発火することがあるが、直前の移動確定分は抑制される
    fireEvent.click(movedEl);
    expect(onEventClick).not.toHaveBeenCalled();

    // 抑制は 1 回限り。次のクリックは通常どおり通知される
    fireEvent.click(movedEl);
    expect(onEventClick).toHaveBeenCalledTimes(1);
  });

  it('アンマウント後は document のポインタ操作が反映されない', () => {
    const event: CalendarEvent = {
      id: 'ev-unmount',
      title: '会議',
      start: `${TUE}T10:00`,
      end: `${TUE}T11:00`,
    };
    const { sink, unmount } = renderHarness({ events: [event] });
    const occurrenceKey = `ev-unmount@${at(`${TUE}T10:00`).toISOString()}`;
    const eventEl = screen.getByTestId(`event-${occurrenceKey}`);
    const x = columnCenterX(TUE);

    firePointerDown(eventEl, x, 600);
    movePointer(x, 720); // ドラッグ中に preview が設定される

    unmount();

    expect(() => {
      movePointer(x, 780);
      releasePointer(x, 780);
      pressEscape();
    }).not.toThrow();

    // アンマウント後の操作は無視されるため、イベントは変更されない
    const events = sink.current?.calendar.api.getEvents() ?? [];
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ start: `${TUE}T10:00`, end: `${TUE}T11:00` });
  });

  it('pointercancel でドラッグをキャンセルする（イベントは変更されない、コミットもされない）', () => {
    const event: CalendarEvent = {
      id: 'ev-cancel',
      title: '会議',
      start: `${SAT}T10:00`,
      end: `${SAT}T11:00`,
    };
    const { sink } = renderHarness({ events: [event] });
    const occurrenceKey = `ev-cancel@${at(`${SAT}T10:00`).toISOString()}`;
    const eventEl = screen.getByTestId(`event-${occurrenceKey}`);
    const x = columnCenterX(SAT);

    firePointerDown(eventEl, x, 600);
    movePointer(x, 720);
    expect(sink.current?.calendar.state.dragPreview).not.toBeNull();
    expect(sink.current?.drag.isDragging).toBe(true);

    firePointerCancel();

    expect(sink.current?.calendar.state.dragPreview).toBeNull();
    expect(sink.current?.drag.isDragging).toBe(false);

    // pointercancel 後は document のリスナーが外れているため、以降の pointerup は無視される
    releasePointer(x, 720);

    const events = sink.current?.calendar.api.getEvents() ?? [];
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ start: `${SAT}T10:00`, end: `${SAT}T11:00` });
  });

  it('Escape キャンセル直後の click では onEventClick が呼ばれない', () => {
    const onEventClick = vi.fn();
    const event: CalendarEvent = {
      id: 'ev-escape-click',
      title: '会議',
      start: `${SAT}T10:00`,
      end: `${SAT}T11:00`,
    };
    renderHarness({ events: [event], callbacks: { onEventClick } });
    const occurrenceKey = `ev-escape-click@${at(`${SAT}T10:00`).toISOString()}`;
    const eventEl = screen.getByTestId(`event-${occurrenceKey}`);
    const x = columnCenterX(SAT);

    firePointerDown(eventEl, x, 600);
    movePointer(x, 720);
    pressEscape();
    releasePointer(x, 720);

    // Escape によるキャンセル直後にブラウザが発火する click は抑制される
    fireEvent.click(eventEl);

    expect(onEventClick).not.toHaveBeenCalled();
  });

  it('resolveRecurringScope が reject した場合、dragPreview が null に戻り onError が呼ばれる', async () => {
    const boom = new Error('boom');
    const resolveRecurringScope = vi.fn().mockRejectedValue(boom);
    const onError = vi.fn();
    const event: CalendarEvent = {
      id: 'recurring-error',
      title: '定例',
      start: '2026-07-01T10:00',
      end: '2026-07-01T11:00',
      rrule: 'FREQ=WEEKLY;BYDAY=WE',
    };
    const { sink } = renderHarness({
      events: [event],
      callbacks: { resolveRecurringScope, onError },
    });

    const occurrenceKey = `recurring-error@${at(`${WED}T10:00`).toISOString()}`;
    const eventEl = screen.getByTestId(`event-${occurrenceKey}`);
    const x = columnCenterX(WED);

    firePointerDown(eventEl, x, 600);
    movePointer(x, 720);
    await releasePointerAsync(x, 720);

    expect(onError).toHaveBeenCalledWith(boom);
    expect(sink.current?.calendar.state.dragPreview).toBeNull();
  });

  it('onEventDelete: 単発イベントの削除で scope: null で通知される', () => {
    const onEventDelete = vi.fn();
    const event: CalendarEvent = {
      id: 'ev-delete-notify',
      title: '削除対象',
      start: `${TUE}T09:00`,
      end: `${TUE}T09:30`,
    };
    const { sink } = renderHarness({ events: [event], callbacks: { onEventDelete } });
    const occurrenceKey = `ev-delete-notify@${at(`${TUE}T09:00`).toISOString()}`;
    const eventEl = screen.getByTestId(`event-${occurrenceKey}`);

    fireEvent.keyDown(eventEl, { key: 'Delete' });

    expect(sink.current?.calendar.api.getEvents()).toHaveLength(0);
    expect(onEventDelete).toHaveBeenCalledWith({
      occurrence: expect.objectContaining({ eventId: 'ev-delete-notify' }),
      scope: null,
      // 単発イベントの削除では、削除前のイベント（event）のみが before として
      // 1 件含まれる（after は持たない）
      changes: [{ before: event, index: 0 }],
    });
  });

  it('onEventDelete: 繰り返しイベントの削除でスコープ込みで通知される', async () => {
    const resolveRecurringScope = vi.fn().mockResolvedValue('this' as RecurringEditScope);
    const onEventDelete = vi.fn();
    const event: CalendarEvent = {
      id: 'recurring-delete-notify',
      title: '定例',
      start: '2026-07-01T10:00',
      end: '2026-07-01T11:00',
      rrule: 'FREQ=WEEKLY;BYDAY=WE',
    };
    const { sink } = renderHarness({
      events: [event],
      callbacks: { resolveRecurringScope, onEventDelete },
    });
    const occurrenceKey = `recurring-delete-notify@${at(`${WED}T10:00`).toISOString()}`;
    const eventEl = screen.getByTestId(`event-${occurrenceKey}`);

    await act(async () => {
      fireEvent.keyDown(eventEl, { key: 'Delete' });
    });

    // scope: 'this' でオーバーライドが未作成の場合はマスターへの EXDATE 追加になる
    // （マスター自体は残る）ため、マスターの before/after が 1 件のみ含まれる
    const events = sink.current?.calendar.api.getEvents() ?? [];
    expect(events).toHaveLength(1);
    expect(onEventDelete).toHaveBeenCalledWith({
      occurrence: expect.objectContaining({ eventId: 'recurring-delete-notify' }),
      scope: 'this',
      changes: [{ before: event, after: events[0], index: 0 }],
    });
  });

  it('onEventDelete: スコープ解決がキャンセル（null）の場合は通知されない', async () => {
    const resolveRecurringScope = vi.fn().mockResolvedValue(null);
    const onEventDelete = vi.fn();
    const event: CalendarEvent = {
      id: 'recurring-delete-cancel',
      title: '定例',
      start: '2026-07-01T10:00',
      end: '2026-07-01T11:00',
      rrule: 'FREQ=WEEKLY;BYDAY=WE',
    };
    renderHarness({ events: [event], callbacks: { resolveRecurringScope, onEventDelete } });
    const occurrenceKey = `recurring-delete-cancel@${at(`${WED}T10:00`).toISOString()}`;
    const eventEl = screen.getByTestId(`event-${occurrenceKey}`);

    await act(async () => {
      fireEvent.keyDown(eventEl, { key: 'Delete' });
    });

    expect(onEventDelete).not.toHaveBeenCalled();
  });

  it('上端ハンドルのドラッグ（resize-start）で開始時刻だけが変わる', () => {
    const event: CalendarEvent = {
      id: 'ev-resize-start',
      title: '会議',
      start: `${FRI}T10:00`,
      end: `${FRI}T11:00`,
    };
    const { sink } = renderHarness({ events: [event] });
    const occurrenceKey = `ev-resize-start@${at(`${FRI}T10:00`).toISOString()}`;
    const handleEl = screen.getByTestId(`resize-start-${occurrenceKey}`);
    const x = columnCenterX(FRI);

    firePointerDown(handleEl, x, 600); // 10:00
    movePointer(x, 540); // 9:00
    releasePointer(x, 540);

    const events = sink.current?.calendar.api.getEvents() ?? [];
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ start: at(`${FRI}T09:00`), end: at(`${FRI}T11:00`) });
  });

  it('上端ハンドルのリサイズは最小 snap 分の長さを下回らない（終了より後ろに動かしても start は終了-snap 分）', () => {
    const event: CalendarEvent = {
      id: 'ev-resize-start-min',
      title: '会議',
      start: `${FRI}T10:00`,
      end: `${FRI}T11:00`,
    };
    const { sink } = renderHarness({ events: [event] });
    const occurrenceKey = `ev-resize-start-min@${at(`${FRI}T10:00`).toISOString()}`;
    const handleEl = screen.getByTestId(`resize-start-${occurrenceKey}`);
    const x = columnCenterX(FRI);

    firePointerDown(handleEl, x, 600); // 10:00
    movePointer(x, 900); // 15:00（終了より後ろ）
    releasePointer(x, 900);

    const events = sink.current?.calendar.api.getEvents() ?? [];
    expect(events[0]).toMatchObject({ start: at(`${FRI}T10:45`), end: at(`${FRI}T11:00`) });
  });

  it('data-koyomi-resize-handle は edge に応じて start/end になる', () => {
    const event: CalendarEvent = {
      id: 'ev-resize-attr',
      title: '会議',
      start: `${FRI}T10:00`,
      end: `${FRI}T11:00`,
    };
    renderHarness({ events: [event] });
    const occurrenceKey = `ev-resize-attr@${at(`${FRI}T10:00`).toISOString()}`;
    const startHandle = screen.getByTestId(`resize-start-${occurrenceKey}`);
    const endHandle = screen.getByTestId(`resize-${occurrenceKey}`);

    expect(startHandle).toHaveAttribute('data-koyomi-resize-handle', 'start');
    expect(endHandle).toHaveAttribute('data-koyomi-resize-handle', 'end');
  });

  it('矢印キー: ArrowDown で単発イベントが snapMinutes 分だけ後ろに移動する', async () => {
    const onEventChange = vi.fn();
    const event: CalendarEvent = {
      id: 'ev-arrow-down',
      title: '会議',
      start: `${TUE}T10:00`,
      end: `${TUE}T11:00`,
    };
    const { sink } = renderHarness({ events: [event], callbacks: { onEventChange } });
    const occurrenceKey = `ev-arrow-down@${at(`${TUE}T10:00`).toISOString()}`;
    const eventEl = screen.getByTestId(`event-${occurrenceKey}`);

    await act(async () => {
      fireEvent.keyDown(eventEl, { key: 'ArrowDown' });
    });

    const events = sink.current?.calendar.api.getEvents() ?? [];
    expect(events[0]).toMatchObject({ start: at(`${TUE}T10:15`), end: at(`${TUE}T11:15`) });
    expect(onEventChange).toHaveBeenCalledWith({
      occurrence: expect.objectContaining({ eventId: 'ev-arrow-down' }),
      newRange: { start: at(`${TUE}T10:15`), end: at(`${TUE}T11:15`) },
      allDay: false,
      scope: null,
      changes: [{ before: event, after: events[0], index: 0 }],
    });
  });

  it('矢印キー: Shift+ArrowDown で終了時刻が snapMinutes 分だけ延長される', async () => {
    const event: CalendarEvent = {
      id: 'ev-shift-arrow-down',
      title: '会議',
      start: `${TUE}T10:00`,
      end: `${TUE}T11:00`,
    };
    const { sink } = renderHarness({ events: [event] });
    const occurrenceKey = `ev-shift-arrow-down@${at(`${TUE}T10:00`).toISOString()}`;
    const eventEl = screen.getByTestId(`event-${occurrenceKey}`);

    await act(async () => {
      fireEvent.keyDown(eventEl, { key: 'ArrowDown', shiftKey: true });
    });

    const events = sink.current?.calendar.api.getEvents() ?? [];
    expect(events[0]).toMatchObject({ start: at(`${TUE}T10:00`), end: at(`${TUE}T11:15`) });
  });

  it('矢印キー: Shift+ArrowUp は最小 snap 分の長さを下回る場合は変更しない', async () => {
    const event: CalendarEvent = {
      id: 'ev-shift-arrow-up-min',
      title: '会議',
      start: `${TUE}T10:00`,
      end: `${TUE}T10:15`, // すでに snapMinutes（15 分）ちょうどの長さ
    };
    const { sink } = renderHarness({ events: [event] });
    const occurrenceKey = `ev-shift-arrow-up-min@${at(`${TUE}T10:00`).toISOString()}`;
    const eventEl = screen.getByTestId(`event-${occurrenceKey}`);

    await act(async () => {
      fireEvent.keyDown(eventEl, { key: 'ArrowUp', shiftKey: true });
    });

    // 変更が適用されなかったため、ソースイベントの start/end は元の文字列のまま
    const events = sink.current?.calendar.api.getEvents() ?? [];
    expect(events[0]).toMatchObject({ start: `${TUE}T10:00`, end: `${TUE}T10:15` });
  });

  it('矢印キー: ArrowLeft/ArrowRight で 1 日単位に移動する', async () => {
    const event: CalendarEvent = {
      id: 'ev-arrow-day',
      title: '会議',
      start: `${TUE}T10:00`,
      end: `${TUE}T11:00`,
    };
    const { sink } = renderHarness({ events: [event] });
    const occurrenceKey = `ev-arrow-day@${at(`${TUE}T10:00`).toISOString()}`;
    const eventEl = screen.getByTestId(`event-${occurrenceKey}`);

    await act(async () => {
      fireEvent.keyDown(eventEl, { key: 'ArrowRight' });
    });

    const events = sink.current?.calendar.api.getEvents() ?? [];
    expect(events[0]).toMatchObject({ start: at(`${WED}T10:00`), end: at(`${WED}T11:00`) });
  });

  it('矢印キー: editable: false のイベントは無視される', async () => {
    const event: CalendarEvent = {
      id: 'ev-arrow-locked',
      title: '固定',
      start: `${TUE}T10:00`,
      end: `${TUE}T11:00`,
      editable: false,
    };
    const { sink } = renderHarness({ events: [event] });
    const occurrenceKey = `ev-arrow-locked@${at(`${TUE}T10:00`).toISOString()}`;
    const eventEl = screen.getByTestId(`event-${occurrenceKey}`);

    await act(async () => {
      fireEvent.keyDown(eventEl, { key: 'ArrowDown' });
    });

    const events = sink.current?.calendar.api.getEvents() ?? [];
    expect(events[0]).toMatchObject({ start: `${TUE}T10:00`, end: `${TUE}T11:00` });
  });

  it('矢印キー: 繰り返しイベントは resolveRecurringScope で解決される', async () => {
    const resolveRecurringScope = vi.fn(
      async (
        _occurrence: EventOccurrence,
        _action: 'move' | 'resize' | 'delete' | 'update',
      ): Promise<RecurringEditScope | null> => 'this',
    );
    const event: CalendarEvent = {
      id: 'recurring-arrow',
      title: '定例',
      start: '2026-07-01T10:00',
      end: '2026-07-01T11:00',
      rrule: 'FREQ=WEEKLY;BYDAY=WE',
    };
    const { sink } = renderHarness({ events: [event], callbacks: { resolveRecurringScope } });
    const occurrenceKey = `recurring-arrow@${at(`${WED}T10:00`).toISOString()}`;
    const eventEl = screen.getByTestId(`event-${occurrenceKey}`);

    await act(async () => {
      fireEvent.keyDown(eventEl, { key: 'ArrowDown' });
    });

    expect(resolveRecurringScope).toHaveBeenCalledWith(
      expect.objectContaining({ eventId: 'recurring-arrow' }),
      'move',
    );
    const events = sink.current?.calendar.api.getEvents() ?? [];
    const override = events.find((candidate) => candidate.recurringEventId === 'recurring-arrow');
    expect(override).toMatchObject({ start: at(`${WED}T10:15`), end: at(`${WED}T11:15`) });
  });

  it('ドラッグ中に自動スクロール対象領域へ移動してもクリーンアップでエラーにならない', () => {
    const event: CalendarEvent = {
      id: 'ev-autoscroll',
      title: '会議',
      start: `${TUE}T10:00`,
      end: `${TUE}T11:00`,
    };
    renderHarness({ events: [event] });
    const bodyEl = screen.getByTestId('timegrid-body');
    vi.spyOn(bodyEl, 'getBoundingClientRect').mockReturnValue(
      DOMRect.fromRect({ x: 0, y: 0, width: COLUMN_WIDTH * WEEK_KEYS.length, height: 600 }),
    );
    const occurrenceKey = `ev-autoscroll@${at(`${TUE}T10:00`).toISOString()}`;
    const eventEl = screen.getByTestId(`event-${occurrenceKey}`);
    const x = columnCenterX(TUE);

    expect(() => {
      firePointerDown(eventEl, x, 600);
      movePointer(x, 0); // オートスクロール対象領域（上端）へ
      releasePointer(x, 0);
    }).not.toThrow();
  });
});

describe('useTimeGridDrag - キーボード削除後のフォーカス管理', () => {
  it('削除後、DOM 順（日付順）で次の予定にフォーカスが移る', () => {
    const eventMon: CalendarEvent = {
      id: 'ev-mon',
      title: 'A',
      start: `${MON}T09:00`,
      end: `${MON}T10:00`,
    };
    const eventWed: CalendarEvent = {
      id: 'ev-wed',
      title: 'B',
      start: `${WED}T09:00`,
      end: `${WED}T10:00`,
    };
    const eventFri: CalendarEvent = {
      id: 'ev-fri',
      title: 'C',
      start: `${FRI}T09:00`,
      end: `${FRI}T10:00`,
    };
    const { sink } = renderHarness({ events: [eventMon, eventWed, eventFri] });
    const monEl = screen.getByTestId(`event-ev-mon@${at(`${MON}T09:00`).toISOString()}`);
    const wedKey = `ev-wed@${at(`${WED}T09:00`).toISOString()}`;

    fireEvent.keyDown(monEl, { key: 'Delete' });

    expect(sink.current?.calendar.api.getEvents()).toHaveLength(2);
    expect(document.activeElement?.getAttribute('data-koyomi-occurrence')).toBe(wedKey);
  });

  it('削除対象が DOM 順で最後の予定の場合、前の予定にフォーカスが移る', () => {
    const eventWed: CalendarEvent = {
      id: 'ev-wed',
      title: 'B',
      start: `${WED}T09:00`,
      end: `${WED}T10:00`,
    };
    const eventFri: CalendarEvent = {
      id: 'ev-fri',
      title: 'C',
      start: `${FRI}T09:00`,
      end: `${FRI}T10:00`,
    };
    const { sink } = renderHarness({ events: [eventWed, eventFri] });
    const friEl = screen.getByTestId(`event-ev-fri@${at(`${FRI}T09:00`).toISOString()}`);
    const wedKey = `ev-wed@${at(`${WED}T09:00`).toISOString()}`;

    fireEvent.keyDown(friEl, { key: 'Delete' });

    expect(sink.current?.calendar.api.getEvents()).toHaveLength(1);
    expect(document.activeElement?.getAttribute('data-koyomi-occurrence')).toBe(wedKey);
  });

  it('削除後に予定が 1 件も残らない場合、フォーカス移動先の候補がなく何もしない（例外も発生しない）', () => {
    // 時間グリッド本体には use-grid-navigation.ts の FOCUSABLE セル相当の要素が
    // 存在しないため、次・前の予定がなければフォールバック先もなく「何もしない」。
    const event: CalendarEvent = {
      id: 'ev-only',
      title: 'A',
      start: `${WED}T09:00`,
      end: `${WED}T10:00`,
    };
    const { sink } = renderHarness({ events: [event] });
    const eventEl = screen.getByTestId(`event-ev-only@${at(`${WED}T09:00`).toISOString()}`);
    eventEl.focus();
    expect(document.activeElement).toBe(eventEl);

    expect(() => {
      fireEvent.keyDown(eventEl, { key: 'Delete' });
    }).not.toThrow();

    expect(sink.current?.calendar.api.getEvents()).toHaveLength(0);
    expect(document.activeElement).toBe(document.body);
  });
});

describe('useTimeGridDrag - 予定を動かした後のフォーカス', () => {
  const event: CalendarEvent = {
    id: 'ev-move',
    title: 'A',
    start: `${WED}T09:00`,
    end: `${WED}T10:00`,
  };

  /** 東京の現地時刻に始まるオカレンスのキー。 */
  function keyAt(isoLocal: string, id = 'ev-move'): string {
    return `${id}@${at(isoLocal).toISOString()}`;
  }

  /** フォーカス中の要素が持つオカレンスキー（予定要素でなければ `null`）。 */
  function focusedOccurrenceKey(): string | null {
    return document.activeElement?.getAttribute('data-koyomi-occurrence') ?? null;
  }

  it('矢印キーで時刻を動かした後も、動かした予定にフォーカスが残り、続けてキーで操作できる', async () => {
    const { sink } = renderHarness({ events: [event] });
    const eventEl = screen.getByTestId(`event-${keyAt(`${WED}T09:00`)}`);
    eventEl.focus();

    await act(async () => {
      fireEvent.keyDown(eventEl, { key: 'ArrowDown' });
    });
    expect(focusedOccurrenceKey()).toBe(keyAt(`${WED}T09:15`));

    await act(async () => {
      fireEvent.keyDown(document.activeElement ?? document.body, { key: 'ArrowDown' });
    });
    expect(focusedOccurrenceKey()).toBe(keyAt(`${WED}T09:30`));
    expect(sink.current?.calendar.api.getEvents()[0]).toMatchObject({
      start: at(`${WED}T09:30`),
      end: at(`${WED}T10:30`),
    });
  });

  it('左右の矢印キーで別の日の列へ動かした後も、動かした予定にフォーカスが残る', async () => {
    renderHarness({ events: [event] });
    const eventEl = screen.getByTestId(`event-${keyAt(`${WED}T09:00`)}`);
    eventEl.focus();

    await act(async () => {
      fireEvent.keyDown(eventEl, { key: 'ArrowRight' });
    });

    expect(focusedOccurrenceKey()).toBe(keyAt(`${THU}T09:00`));
  });

  it('Shift+矢印キーで終了だけを変えた後も、予定はフォーカスを保つ', async () => {
    renderHarness({ events: [event] });
    const eventEl = screen.getByTestId(`event-${keyAt(`${WED}T09:00`)}`);
    eventEl.focus();

    await act(async () => {
      fireEvent.keyDown(eventEl, { key: 'ArrowDown', shiftKey: true });
    });

    expect(focusedOccurrenceKey()).toBe(keyAt(`${WED}T09:00`));
  });

  it('繰り返しの予定を「この予定のみ」で動かした後は、作られたオーバーライドの要素にフォーカスが移る', async () => {
    const recurring: CalendarEvent = {
      id: 'weekly',
      title: '定例',
      start: '2026-07-01T10:00',
      end: '2026-07-01T11:00',
      rrule: 'FREQ=WEEKLY;BYDAY=WE',
    };
    const { sink } = renderHarness({
      events: [recurring],
      callbacks: { resolveRecurringScope: async () => 'this' },
    });
    const eventEl = screen.getByTestId(`event-${keyAt(`${WED}T10:00`, 'weekly')}`);
    eventEl.focus();

    await act(async () => {
      fireEvent.keyDown(eventEl, { key: 'ArrowDown' });
    });

    const override = sink.current?.calendar.api
      .getEvents()
      .find((candidate) => candidate.recurringEventId === 'weekly');
    expect(override).toBeDefined();
    expect(focusedOccurrenceKey()).toBe(keyAt(`${WED}T10:15`, override?.id));
  });

  it('フォーカスを持つ予定をポインタで別の日時へ動かした後も、動かした予定にフォーカスが残る', () => {
    renderHarness({ events: [event] });
    const eventEl = screen.getByTestId(`event-${keyAt(`${WED}T09:00`)}`);
    eventEl.focus();

    firePointerDown(eventEl, columnCenterX(WED), 9 * 60 + 30);
    movePointer(columnCenterX(FRI), 13 * 60 + 30);
    releasePointer(columnCenterX(FRI), 13 * 60 + 30);

    expect(focusedOccurrenceKey()).toBe(keyAt(`${FRI}T13:00`));
  });

  it('フォーカスが予定の外にあるときにポインタで動かしても、フォーカスは動かない', () => {
    renderHarness({ events: [event] });
    const outside = document.createElement('button');
    document.body.appendChild(outside);
    outside.focus();
    const eventEl = screen.getByTestId(`event-${keyAt(`${WED}T09:00`)}`);

    firePointerDown(eventEl, columnCenterX(WED), 9 * 60 + 30);
    movePointer(columnCenterX(FRI), 13 * 60 + 30);
    releasePointer(columnCenterX(FRI), 13 * 60 + 30);

    expect(screen.getByTestId(`event-${keyAt(`${FRI}T13:00`)}`)).toBeInTheDocument();
    expect(document.activeElement).toBe(outside);
    outside.remove();
  });
});

describe('useTimeGridDrag - 表示時間帯制限（slotMinTime/slotMaxTime）', () => {
  it('空き領域のクリック位置が範囲外でも、作成位置は slotMinTime にクランプされる', () => {
    const { sink } = renderHarness({ slotMinTime: '08:00', slotMaxTime: '20:00' });
    const dayEl = screen.getByTestId(`day-${MON}`);
    const x = columnCenterX(MON);

    firePointerDown(dayEl, x, 0); // 範囲外なら 00:00 だが 08:00 にクランプされるはず
    releasePointer(x, 0);

    const events = sink.current?.calendar.api.getEvents() ?? [];
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ start: at(`${MON}T08:00`), end: at(`${MON}T09:00`) });
  });

  it('作成ドラッグの終端位置が範囲外でも slotMaxTime 未満にクランプされる', () => {
    const onSelectRange = vi.fn();
    renderHarness({ callbacks: { onSelectRange }, slotMinTime: '08:00', slotMaxTime: '20:00' });
    const dayEl = screen.getByTestId(`day-${MON}`);
    const x = columnCenterX(MON);

    firePointerDown(dayEl, x, 600); // 480 + (600/1440)*720 = 780 分 = 13:00
    movePointer(x, 1440); // 範囲外（24:00 相当）だが 19:45 にクランプされるはず
    releasePointer(x, 1440);

    expect(onSelectRange).toHaveBeenCalledWith({
      range: { start: at(`${MON}T13:00`), end: at(`${MON}T19:45`) },
      allDay: false,
    });
  });

  it('既存イベントのリサイズ（下端）で範囲外までドラッグしても終了時刻が slotMaxTime 未満にクランプされる', async () => {
    const event: CalendarEvent = {
      id: 'ev-clamp-resize',
      title: '会議',
      start: `${WED}T18:00`,
      end: `${WED}T19:00`,
    };
    const { sink } = renderHarness({
      events: [event],
      slotMinTime: '08:00',
      slotMaxTime: '20:00',
    });
    const occurrenceKey = `ev-clamp-resize@${at(`${WED}T18:00`).toISOString()}`;
    const resizeHandle = screen.getByTestId(`resize-${occurrenceKey}`);
    const x = columnCenterX(WED);

    firePointerDown(resizeHandle, x, 1080);
    movePointer(x, 1440); // 範囲外（24:00 相当）だが 19:45 にクランプされるはず
    await releasePointerAsync(x, 1440);

    const events = sink.current?.calendar.api.getEvents() ?? [];
    expect(events[0]).toMatchObject({ start: at(`${WED}T18:00`), end: at(`${WED}T19:45`) });
  });

  it('矢印キーによる移動は slotMinTime/slotMaxTime の範囲外でも適用される（意図的にクランプしない）', async () => {
    const event: CalendarEvent = {
      id: 'ev-arrow-no-clamp',
      title: '会議',
      start: `${WED}T19:45`,
      end: `${WED}T20:00`,
    };
    const { sink } = renderHarness({
      events: [event],
      slotMinTime: '08:00',
      slotMaxTime: '20:00',
    });
    const occurrenceKey = `ev-arrow-no-clamp@${at(`${WED}T19:45`).toISOString()}`;
    const eventEl = screen.getByTestId(`event-${occurrenceKey}`);

    await act(async () => {
      fireEvent.keyDown(eventEl, { key: 'ArrowDown' }); // +15 分 → 20:00〜20:15（表示時間帯の外）
    });

    const events = sink.current?.calendar.api.getEvents() ?? [];
    expect(events[0]).toMatchObject({ start: at(`${WED}T20:00`), end: at(`${WED}T20:15`) });
  });
});

describe('useTimeGridDrag - 追加通知（onEventDoubleClick / onEventContextMenu / onEventHover / onEventHoverEnd）', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const EVENT: CalendarEvent = {
    id: 'ev-notify',
    title: '会議',
    start: `${WED}T09:00`,
    end: `${WED}T09:30`,
  };

  function renderNotifyHarness(callbacks: CalendarInteractionCallbacks): HTMLElement {
    renderHarness({ events: [EVENT], callbacks });
    const occurrenceKey = `ev-notify@${at(`${WED}T09:00`).toISOString()}`;
    return screen.getByTestId(`event-${occurrenceKey}`);
  }

  it('ダブルクリックで onEventDoubleClick がオカレンスと nativeEvent を受け取る', () => {
    const onEventDoubleClick = vi.fn();
    const eventEl = renderNotifyHarness({ onEventDoubleClick });

    fireEvent.dblClick(eventEl);

    expect(onEventDoubleClick).toHaveBeenCalledTimes(1);
    expect(onEventDoubleClick.mock.calls[0]?.[0]?.event.title).toBe('会議');
    expect(onEventDoubleClick.mock.calls[0]?.[1]).toBeInstanceOf(MouseEvent);
  });

  it('コンテキストメニュー操作で onEventContextMenu が呼ばれ、ライブラリは preventDefault しない', () => {
    const onEventContextMenu = vi.fn();
    const eventEl = renderNotifyHarness({ onEventContextMenu });

    const contextMenuEvent = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    const preventDefaultSpy = vi.spyOn(contextMenuEvent, 'preventDefault');
    fireEvent(eventEl, contextMenuEvent);

    expect(onEventContextMenu).toHaveBeenCalledTimes(1);
    expect(preventDefaultSpy).not.toHaveBeenCalled();
  });

  it('pointerover/pointerout（外部要素からの出入り）で onEventHover / onEventHoverEnd が呼ばれる', () => {
    const onEventHover = vi.fn();
    const onEventHoverEnd = vi.fn();
    const eventEl = renderNotifyHarness({ onEventHover, onEventHoverEnd });
    const outside = document.createElement('div');
    document.body.appendChild(outside);

    fireEvent(eventEl, new MouseEvent('pointerover', { bubbles: true, relatedTarget: outside }));
    expect(onEventHover).toHaveBeenCalledTimes(1);

    fireEvent(eventEl, new MouseEvent('pointerout', { bubbles: true, relatedTarget: outside }));
    expect(onEventHoverEnd).toHaveBeenCalledTimes(1);
  });

  it('コールバック未指定時は getEventProps() のキー集合が従来と完全一致する（追加通知系のキーを含まない）', () => {
    const { sink } = renderHarness({ events: [EVENT] });
    if (sink.current === null) {
      throw new Error('sink が設定されていません');
    }
    const days = getTimeGridDays(sink.current);
    const item = days
      .flatMap((day) => day.items)
      .find((positioned) => positioned.occurrence.eventId === 'ev-notify');
    if (item === undefined) {
      throw new Error('アイテムが見つかりません');
    }
    const props = sink.current.drag.getEventProps(item);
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

    /**
     * `initial` のコールバックでフックを描画する。`buildProps` は呼んだ時点のフックから
     * 予定要素の props を組み立て、`replaceCallbacks` はコールバックを差し替えて再レンダーする。
     */
    function setup(initial: CalendarInteractionCallbacks): {
      buildProps: () => ReturnType<TimeGridDragHandlers['getEventProps']>;
      replaceCallbacks: (next: CalendarInteractionCallbacks) => void;
    } {
      const sink: { current: Sink | null } = { current: null };
      const api = createCalendar({
        timeZone: TOKYO,
        initialView: 'week',
        weekStartsOn: 0,
        initialDate: NOW,
        now: () => NOW,
        events: [EVENT],
      });
      const factory = (): CalendarApi => api;
      const view = render(<Harness factory={factory} sink={sink} callbacks={initial} />);
      return {
        buildProps: () => {
          if (sink.current === null) {
            throw new Error('sink が設定されていません');
          }
          const item = getTimeGridDays(sink.current)
            .flatMap((day) => day.items)
            .find((positioned) => positioned.occurrence.eventId === 'ev-notify');
          if (item === undefined) {
            throw new Error('アイテムが見つかりません');
          }
          return sink.current.drag.getEventProps(item);
        },
        replaceCallbacks: (next) => {
          view.rerender(<Harness factory={factory} sink={sink} callbacks={next} />);
        },
      };
    }

    /**
     * 組み立て済みの props をそのまま付けた要素を描画し、dblclick / contextmenu /
     * pointerenter / pointerleave を 1 回ずつ起こす。props を組み立て直さずに使い続ける
     * 要素（メモ化された予定要素）に相当する。
     */
    function fireAllNotificationsWith(
      props: ReturnType<TimeGridDragHandlers['getEventProps']>,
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

describe('useTimeGridDrag - 終日行への変換ドラッグ', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('時間指定イベントを終日行の上で離すと allDay: true・その日 1 日のイベントに変換される', () => {
    const onEventChange = vi.fn();
    const event: CalendarEvent = {
      id: 'ev-to-allday',
      title: '会議',
      start: `${TUE}T10:00`,
      end: `${TUE}T11:00`,
    };
    const { sink } = renderHarness({ events: [event], callbacks: { onEventChange } });
    const occurrenceKey = `ev-to-allday@${at(`${TUE}T10:00`).toISOString()}`;
    const eventEl = screen.getByTestId(`event-${occurrenceKey}`);
    const x = columnCenterX(TUE);

    vi.spyOn(document, 'elementFromPoint').mockReturnValue(makeAlldayCellElement());

    firePointerDown(eventEl, x, 600); // 10:00 を掴む
    movePointer(x, 10); // 終日行相当の位置（elementFromPoint モックで判定）
    releasePointer(x, 10);

    // 終日への変換はタイムゾーンに依存しない日付キー文字列で書き込まれる
    const events = sink.current?.calendar.api.getEvents() ?? [];
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      allDay: true,
      start: TUE,
      end: WED,
    });
    expect(onEventChange).toHaveBeenCalledWith({
      occurrence: expect.objectContaining({ eventId: 'ev-to-allday' }),
      newRange: { start: at(`${TUE}T00:00`), end: at(`${WED}T00:00`) },
      allDay: true,
      scope: null,
      changes: [{ before: event, after: events[0], index: 0 }],
    });
  });

  it('複数日にまたがる時間指定イベントを終日行の上で離すと、暦日数分の終日イベントに変換される', () => {
    const event: CalendarEvent = {
      id: 'ev-to-allday-multiday',
      title: '夜間出張',
      start: `${TUE}T22:00`,
      end: `${WED}T02:00`,
    };
    const { sink } = renderHarness({ events: [event] });
    const occurrenceKey = `ev-to-allday-multiday@${at(`${TUE}T22:00`).toISOString()}`;
    // 日をまたぐ時間指定イベントは日ごとに分割されて描画されるため、TUE 側の断片を使う。
    const eventEl = screen.getAllByTestId(`event-${occurrenceKey}`)[0];
    if (eventEl === undefined) {
      throw new Error('イベント要素が見つかりません');
    }
    const x = columnCenterX(TUE);

    vi.spyOn(document, 'elementFromPoint').mockReturnValue(makeAlldayCellElement());

    firePointerDown(eventEl, x, 1350); // TUE 22:30 相当を掴む
    movePointer(x, 10); // 終日行相当の位置（TUE 列のまま）
    releasePointer(x, 10);

    // 終日への変換はタイムゾーンに依存しない日付キー文字列で書き込まれる
    const events = sink.current?.calendar.api.getEvents() ?? [];
    expect(events[0]).toMatchObject({
      allDay: true,
      start: TUE,
      end: THU, // TUE・WED の 2 暦日分
    });
  });

  it('変換ドラッグ中はプレビューが allDay: true になり、時間グリッド側の previewFor は null を返す', () => {
    const event: CalendarEvent = {
      id: 'ev-preview-allday',
      title: '会議',
      start: `${TUE}T10:00`,
      end: `${TUE}T11:00`,
    };
    const { sink } = renderHarness({ events: [event] });
    const occurrenceKey = `ev-preview-allday@${at(`${TUE}T10:00`).toISOString()}`;
    const eventEl = screen.getByTestId(`event-${occurrenceKey}`);
    const x = columnCenterX(TUE);

    vi.spyOn(document, 'elementFromPoint').mockReturnValue(makeAlldayCellElement());

    firePointerDown(eventEl, x, 600);
    movePointer(x, 10);

    if (sink.current === null) {
      throw new Error('sink が設定されていません');
    }
    const preview = sink.current.calendar.state.dragPreview;
    expect(preview?.allDay).toBe(true);
    expect(preview?.range).toEqual({ start: at(`${TUE}T00:00`), end: at(`${WED}T00:00`) });

    const tueDay = getTimeGridDays(sink.current).find((day) => day.key === TUE);
    if (tueDay === undefined) {
      throw new Error('TUE の列が見つかりません');
    }
    // allDay: true のプレビューは時間グリッド側では描画しない（useDayDrag 側が担当する）
    expect(sink.current.drag.previewFor(tueDay)).toBeNull();

    releasePointer(x, 10);
  });

  it('elementFromPoint が領域外（null）を返す場合は従来どおり時間グリッド内の移動として扱われる', () => {
    const onEventChange = vi.fn();
    const event: CalendarEvent = {
      id: 'ev-no-conversion',
      title: '会議',
      start: `${TUE}T10:00`,
      end: `${TUE}T11:00`,
    };
    const { sink } = renderHarness({ events: [event], callbacks: { onEventChange } });
    const occurrenceKey = `ev-no-conversion@${at(`${TUE}T10:00`).toISOString()}`;
    const eventEl = screen.getByTestId(`event-${occurrenceKey}`);
    const x = columnCenterX(TUE);

    vi.spyOn(document, 'elementFromPoint').mockReturnValue(null);

    firePointerDown(eventEl, x, 600); // 10:00
    movePointer(x, 720); // 12:00（+2h、同じ列内の通常移動）
    releasePointer(x, 720);

    // 通常移動は allDay を patch に含めないため、変換されていないことは
    // イベント自体に allDay: true が付与されていないことで確認する。
    const events = sink.current?.calendar.api.getEvents() ?? [];
    expect(events[0]?.allDay).not.toBe(true);
    expect(events[0]).toMatchObject({
      start: at(`${TUE}T12:00`),
      end: at(`${TUE}T13:00`),
    });
    expect(onEventChange).toHaveBeenCalledWith({
      occurrence: expect.objectContaining({ eventId: 'ev-no-conversion' }),
      newRange: { start: at(`${TUE}T12:00`), end: at(`${TUE}T13:00`) },
      allDay: false,
      scope: null,
      changes: [{ before: event, after: events[0], index: 0 }],
    });
  });

  it('終日行から時間グリッドへ戻ると通常の move プレビュー（allDay: false）に戻る', () => {
    const event: CalendarEvent = {
      id: 'ev-back-to-grid',
      title: '会議',
      start: `${TUE}T10:00`,
      end: `${TUE}T11:00`,
    };
    const { sink } = renderHarness({ events: [event] });
    const occurrenceKey = `ev-back-to-grid@${at(`${TUE}T10:00`).toISOString()}`;
    const eventEl = screen.getByTestId(`event-${occurrenceKey}`);
    const x = columnCenterX(TUE);

    const spy = vi.spyOn(document, 'elementFromPoint');
    spy.mockReturnValue(makeAlldayCellElement());

    firePointerDown(eventEl, x, 600);
    movePointer(x, 10); // 終日行へ
    expect(sink.current?.calendar.state.dragPreview?.allDay).toBe(true);

    spy.mockReturnValue(null); // 時間グリッドへ戻る
    movePointer(x, 720); // 12:00

    const previewBack = sink.current?.calendar.state.dragPreview;
    expect(previewBack?.allDay).toBe(false);
    expect(previewBack?.range).toEqual({ start: at(`${TUE}T12:00`), end: at(`${TUE}T13:00`) });

    releasePointer(x, 720);
    const events = sink.current?.calendar.api.getEvents() ?? [];
    expect(events[0]?.allDay).not.toBe(true);
    expect(events[0]).toMatchObject({
      start: at(`${TUE}T12:00`),
      end: at(`${TUE}T13:00`),
    });
  });

  it('繰り返しイベントの終日変換では resolveRecurringScope が呼ばれ、解決したスコープで適用される', async () => {
    const resolveRecurringScope = vi.fn(
      async (
        _occurrence: EventOccurrence,
        _action: 'move' | 'resize' | 'delete' | 'update',
      ): Promise<RecurringEditScope | null> => 'this',
    );
    const onEventChange = vi.fn();
    const event: CalendarEvent = {
      id: 'recurring-to-allday',
      title: '定例',
      start: '2026-07-01T10:00',
      end: '2026-07-01T11:00',
      rrule: 'FREQ=WEEKLY;BYDAY=WE',
    };
    const { sink } = renderHarness({
      events: [event],
      callbacks: { resolveRecurringScope, onEventChange },
    });
    const occurrenceKey = `recurring-to-allday@${at(`${WED}T10:00`).toISOString()}`;
    const eventEl = screen.getByTestId(`event-${occurrenceKey}`);
    const x = columnCenterX(WED);

    vi.spyOn(document, 'elementFromPoint').mockReturnValue(makeAlldayCellElement());

    firePointerDown(eventEl, x, 600); // 10:00
    movePointer(x, 10); // 終日行相当
    await releasePointerAsync(x, 10);

    expect(resolveRecurringScope).toHaveBeenCalledWith(
      expect.objectContaining({ eventId: 'recurring-to-allday' }),
      'move',
    );
    const events = sink.current?.calendar.api.getEvents() ?? [];
    const override = events.find(
      (candidate) => candidate.recurringEventId === 'recurring-to-allday',
    );
    // 終日への変換はタイムゾーンに依存しない日付キー文字列で書き込まれる
    expect(override).toMatchObject({
      allDay: true,
      start: WED,
      end: THU,
    });
    expect(onEventChange).toHaveBeenCalledWith(
      expect.objectContaining({ allDay: true, scope: 'this' }),
    );
  });
});

describe('useTimeGridDrag - 適用前フック（onBeforeSelectRange / onBeforeEventChange / onBeforeEventDelete）', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('onBeforeSelectRange が false を返すと、空き領域のドラッグ作成は行われず onSelectRange も呼ばれない', () => {
    const onBeforeSelectRange = vi.fn().mockReturnValue(false);
    const onSelectRange = vi.fn();
    const { sink } = renderHarness({ callbacks: { onBeforeSelectRange, onSelectRange } });
    const dayEl = screen.getByTestId(`day-${MON}`);
    const x = columnCenterX(MON);

    firePointerDown(dayEl, x, 600); // 10:00
    movePointer(x, 690); // 11:30
    releasePointer(x, 690);

    expect(onBeforeSelectRange).toHaveBeenCalledWith({
      range: { start: at(`${MON}T10:00`), end: at(`${MON}T11:30`) },
      allDay: false,
    });
    expect(onSelectRange).not.toHaveBeenCalled();
    expect(sink.current?.calendar.api.getEvents()).toHaveLength(0);
  });

  it('onBeforeSelectRange が Promise<false> を返す場合も、既定の即時作成が拒否される', async () => {
    const onBeforeSelectRange = vi.fn().mockResolvedValue(false);
    const { sink } = renderHarness({ callbacks: { onBeforeSelectRange } });
    const dayEl = screen.getByTestId(`day-${SUN}`);
    const x = columnCenterX(SUN);

    firePointerDown(dayEl, x, 540); // 9:00
    movePointer(x, 600); // 10:00
    await releasePointerAsync(x, 600);

    expect(sink.current?.calendar.api.getEvents()).toHaveLength(0);
  });

  it('onBeforeSelectRange が true を返す（または省略する）と従来どおり即時作成される', () => {
    const onBeforeSelectRange = vi.fn().mockReturnValue(true);
    const { sink } = renderHarness({ callbacks: { onBeforeSelectRange } });
    const dayEl = screen.getByTestId(`day-${SUN}`);
    const x = columnCenterX(SUN);

    firePointerDown(dayEl, x, 540); // 9:00
    movePointer(x, 600); // 10:00
    releasePointer(x, 600);

    expect(sink.current?.calendar.api.getEvents()).toHaveLength(1);
  });

  it('onBeforeEventChange が false を返すと、移動ドラッグは適用されず onEventChange も呼ばれない', () => {
    const onBeforeEventChange = vi.fn().mockReturnValue(false);
    const onEventChange = vi.fn();
    const event: CalendarEvent = {
      id: 'ev-before-change-move',
      title: '会議',
      start: `${TUE}T10:00`,
      end: `${TUE}T11:00`,
    };
    const { sink } = renderHarness({
      events: [event],
      callbacks: { onBeforeEventChange, onEventChange },
    });
    const occurrenceKey = `ev-before-change-move@${at(`${TUE}T10:00`).toISOString()}`;
    const eventEl = screen.getByTestId(`event-${occurrenceKey}`);
    const x = columnCenterX(TUE);

    firePointerDown(eventEl, x, 600); // 10:00
    movePointer(x, 720); // 12:00（+2h）
    releasePointer(x, 720);

    expect(onBeforeEventChange).toHaveBeenCalledWith({
      occurrence: expect.objectContaining({ eventId: 'ev-before-change-move' }),
      range: { start: at(`${TUE}T12:00`), end: at(`${TUE}T13:00`) },
      allDay: false,
      action: 'move',
    });
    expect(onEventChange).not.toHaveBeenCalled();
    expect(sink.current?.calendar.api.getEvents()).toEqual([event]);
  });

  it('繰り返しイベントの移動で onBeforeEventChange が Promise<false> を返すと、resolveRecurringScope は呼ばれず適用もされない', async () => {
    const onBeforeEventChange = vi.fn().mockResolvedValue(false);
    const resolveRecurringScope = vi.fn().mockResolvedValue('this' as RecurringEditScope);
    const onEventChange = vi.fn();
    const event: CalendarEvent = {
      id: 'recurring-before-change',
      title: '定例',
      start: '2026-07-01T10:00',
      end: '2026-07-01T11:00',
      rrule: 'FREQ=WEEKLY;BYDAY=WE',
    };
    const { sink } = renderHarness({
      events: [event],
      callbacks: { onBeforeEventChange, resolveRecurringScope, onEventChange },
    });
    const occurrenceKey = `recurring-before-change@${at(`${WED}T10:00`).toISOString()}`;
    const eventEl = screen.getByTestId(`event-${occurrenceKey}`);
    const x = columnCenterX(WED);

    firePointerDown(eventEl, x, 600); // 10:00
    movePointer(x, 720); // 12:00
    await releasePointerAsync(x, 720);

    expect(resolveRecurringScope).not.toHaveBeenCalled();
    expect(onEventChange).not.toHaveBeenCalled();
    expect(sink.current?.calendar.api.getEvents()).toEqual([event]);
  });

  it('onBeforeEventChange が false を返すと、終日行への変換ドラッグ（action: "convert"）も適用されない', () => {
    const onBeforeEventChange = vi.fn().mockReturnValue(false);
    const onEventChange = vi.fn();
    const event: CalendarEvent = {
      id: 'ev-before-change-convert',
      title: '会議',
      start: `${TUE}T10:00`,
      end: `${TUE}T11:00`,
    };
    const { sink } = renderHarness({
      events: [event],
      callbacks: { onBeforeEventChange, onEventChange },
    });
    const occurrenceKey = `ev-before-change-convert@${at(`${TUE}T10:00`).toISOString()}`;
    const eventEl = screen.getByTestId(`event-${occurrenceKey}`);
    const x = columnCenterX(TUE);

    vi.spyOn(document, 'elementFromPoint').mockReturnValue(makeAlldayCellElement());

    firePointerDown(eventEl, x, 600); // 10:00 を掴む
    movePointer(x, 10); // 終日行相当
    releasePointer(x, 10);

    expect(onBeforeEventChange).toHaveBeenCalledWith(
      expect.objectContaining({ allDay: true, action: 'convert' }),
    );
    expect(onEventChange).not.toHaveBeenCalled();
    const events = sink.current?.calendar.api.getEvents() ?? [];
    expect(events[0]?.allDay).not.toBe(true);
  });

  it('onBeforeEventChange が false を返すと、矢印キーによる移動（キーボード）も適用されない', async () => {
    const onBeforeEventChange = vi.fn().mockReturnValue(false);
    const onEventChange = vi.fn();
    const event: CalendarEvent = {
      id: 'ev-before-change-arrow',
      title: '会議',
      start: `${TUE}T10:00`,
      end: `${TUE}T11:00`,
    };
    const { sink } = renderHarness({
      events: [event],
      callbacks: { onBeforeEventChange, onEventChange },
    });
    const occurrenceKey = `ev-before-change-arrow@${at(`${TUE}T10:00`).toISOString()}`;
    const eventEl = screen.getByTestId(`event-${occurrenceKey}`);

    await act(async () => {
      fireEvent.keyDown(eventEl, { key: 'ArrowDown' });
    });

    expect(onBeforeEventChange).toHaveBeenCalledWith(expect.objectContaining({ action: 'move' }));
    expect(onEventChange).not.toHaveBeenCalled();
    expect(sink.current?.calendar.api.getEvents()).toEqual([event]);
  });

  it('onBeforeEventDelete が false を返すと、キーボード削除は適用されず onEventDelete も呼ばれない', () => {
    const onBeforeEventDelete = vi.fn().mockReturnValue(false);
    const onEventDelete = vi.fn();
    const event: CalendarEvent = {
      id: 'ev-before-delete',
      title: '削除対象',
      start: `${TUE}T09:00`,
      end: `${TUE}T09:30`,
    };
    const { sink } = renderHarness({
      events: [event],
      callbacks: { onBeforeEventDelete, onEventDelete },
    });
    const occurrenceKey = `ev-before-delete@${at(`${TUE}T09:00`).toISOString()}`;
    const eventEl = screen.getByTestId(`event-${occurrenceKey}`);

    fireEvent.keyDown(eventEl, { key: 'Delete' });

    expect(onBeforeEventDelete).toHaveBeenCalledWith(
      expect.objectContaining({ eventId: 'ev-before-delete' }),
    );
    expect(onEventDelete).not.toHaveBeenCalled();
    expect(sink.current?.calendar.api.getEvents()).toHaveLength(1);
  });

  it('繰り返しイベントの削除で onBeforeEventDelete が Promise<false> を返すと、resolveRecurringScope は呼ばれず削除もされない', async () => {
    const onBeforeEventDelete = vi.fn().mockResolvedValue(false);
    const resolveRecurringScope = vi.fn().mockResolvedValue('all' as RecurringEditScope);
    const onEventDelete = vi.fn();
    const event: CalendarEvent = {
      id: 'recurring-before-delete',
      title: '定例',
      start: '2026-07-01T10:00',
      end: '2026-07-01T11:00',
      rrule: 'FREQ=WEEKLY;BYDAY=WE',
    };
    const { sink } = renderHarness({
      events: [event],
      callbacks: { onBeforeEventDelete, resolveRecurringScope, onEventDelete },
    });
    const occurrenceKey = `recurring-before-delete@${at(`${WED}T10:00`).toISOString()}`;
    const eventEl = screen.getByTestId(`event-${occurrenceKey}`);

    await act(async () => {
      fireEvent.keyDown(eventEl, { key: 'Delete' });
    });

    expect(resolveRecurringScope).not.toHaveBeenCalled();
    expect(onEventDelete).not.toHaveBeenCalled();
    expect(sink.current?.calendar.api.getEvents()).toEqual([event]);
  });
});

describe('autoScrollVelocity', () => {
  it('コンテナ中央では 0 を返す', () => {
    expect(autoScrollVelocity({ edgeStart: 0, edgeEnd: 600, pointer: 300 })).toBe(0);
  });

  it('上端の threshold 境界ちょうどでは 0 を返す', () => {
    expect(autoScrollVelocity({ edgeStart: 0, edgeEnd: 600, pointer: 24 })).toBe(0);
  });

  it('上端（pointer = edgeStart）では負の最大速度を返す', () => {
    expect(autoScrollVelocity({ edgeStart: 0, edgeEnd: 600, pointer: 0 })).toBe(-16);
  });

  it('下端の threshold 境界ちょうどでは 0 を返す', () => {
    expect(autoScrollVelocity({ edgeStart: 0, edgeEnd: 600, pointer: 576 })).toBe(0);
  });

  it('下端（pointer = edgeEnd）では正の最大速度を返す', () => {
    expect(autoScrollVelocity({ edgeStart: 0, edgeEnd: 600, pointer: 600 })).toBe(16);
  });

  it('端に近いほど速度の絶対値が大きくなる（上端寄り）', () => {
    const near = autoScrollVelocity({ edgeStart: 0, edgeEnd: 600, pointer: 6 });
    const far = autoScrollVelocity({ edgeStart: 0, edgeEnd: 600, pointer: 18 });
    expect(near).toBeLessThan(far);
    expect(far).toBeLessThan(0);
  });

  it('threshold / maxSpeed をカスタマイズできる', () => {
    expect(
      autoScrollVelocity({ edgeStart: 0, edgeEnd: 600, pointer: 0, threshold: 10, maxSpeed: 40 }),
    ).toBe(-40);
  });
});

describe('useTimeGridDrag - 宣言的な重なり・配置制約', () => {
  it('既定値（eventOverlap: true）では既存イベントと重なる移動も previewFor().invalid が undefined のまま適用される', () => {
    const existing: CalendarEvent = {
      id: 'existing',
      title: '既存',
      start: `${MON}T10:00`,
      end: `${MON}T11:00`,
    };
    const moving: CalendarEvent = {
      id: 'moving',
      title: '対象',
      start: `${TUE}T10:00`,
      end: `${TUE}T11:00`,
    };
    const onEventChange = vi.fn();
    const { sink } = renderHarness({ events: [existing, moving], callbacks: { onEventChange } });
    const occurrenceKey = `moving@${at(`${TUE}T10:00`).toISOString()}`;
    const eventEl = screen.getByTestId(`event-${occurrenceKey}`);

    firePointerDown(eventEl, columnCenterX(TUE), 600);
    movePointer(columnCenterX(MON), 600);

    const days = getTimeGridDays(sink.current as Sink);
    const monday = days.find((day) => day.key === MON);
    if (monday === undefined) {
      throw new Error('対象日が見つからない');
    }
    expect(sink.current?.drag.previewFor(monday)?.invalid).toBeUndefined();

    releasePointer(columnCenterX(MON), 600);
    expect(onEventChange).toHaveBeenCalledTimes(1);
  });

  it('eventOverlap: false では既存イベントと重なる移動が拒否され、previewFor().invalid が true になる', () => {
    const existing: CalendarEvent = {
      id: 'existing',
      title: '既存',
      start: `${MON}T10:00`,
      end: `${MON}T11:00`,
    };
    const moving: CalendarEvent = {
      id: 'moving',
      title: '対象',
      start: `${TUE}T10:00`,
      end: `${TUE}T11:00`,
    };
    const onEventChange = vi.fn();
    const { sink } = renderHarness({
      events: [existing, moving],
      callbacks: { onEventChange },
      eventOverlap: false,
    });
    const occurrenceKey = `moving@${at(`${TUE}T10:00`).toISOString()}`;
    const eventEl = screen.getByTestId(`event-${occurrenceKey}`);

    firePointerDown(eventEl, columnCenterX(TUE), 600);
    movePointer(columnCenterX(MON), 600);

    const days = getTimeGridDays(sink.current as Sink);
    const monday = days.find((day) => day.key === MON);
    if (monday === undefined) {
      throw new Error('対象日が見つからない');
    }
    expect(sink.current?.drag.previewFor(monday)?.invalid).toBe(true);

    releasePointer(columnCenterX(MON), 600);
    expect(onEventChange).not.toHaveBeenCalled();
    expect(sink.current?.calendar.api.getEvents().find((e) => e.id === 'moving')).toMatchObject({
      start: `${TUE}T10:00`,
    });
  });

  it('動かす側のみ overlap: true でも、重ねられる側が既定（拒否）なら eventOverlap: false のもとで拒否される', () => {
    const existing: CalendarEvent = {
      id: 'existing',
      title: '既存',
      start: `${MON}T10:00`,
      end: `${MON}T11:00`,
    };
    const moving: CalendarEvent = {
      id: 'moving',
      title: '対象',
      start: `${TUE}T10:00`,
      end: `${TUE}T11:00`,
      overlap: true,
    };
    const onEventChange = vi.fn();
    renderHarness({
      events: [existing, moving],
      callbacks: { onEventChange },
      eventOverlap: false,
    });
    const occurrenceKey = `moving@${at(`${TUE}T10:00`).toISOString()}`;
    const eventEl = screen.getByTestId(`event-${occurrenceKey}`);

    firePointerDown(eventEl, columnCenterX(TUE), 600);
    movePointer(columnCenterX(MON), 600);
    releasePointer(columnCenterX(MON), 600);

    expect(onEventChange).not.toHaveBeenCalled();
  });

  it('動かす側・重ねられる側の両方が overlap: true なら、eventOverlap: false でも重ねられる（双方向セマンティクス）', () => {
    const existing: CalendarEvent = {
      id: 'existing',
      title: '既存',
      start: `${MON}T10:00`,
      end: `${MON}T11:00`,
      overlap: true,
    };
    const moving: CalendarEvent = {
      id: 'moving',
      title: '対象',
      start: `${TUE}T10:00`,
      end: `${TUE}T11:00`,
      overlap: true,
    };
    const onEventChange = vi.fn();
    const { sink } = renderHarness({
      events: [existing, moving],
      callbacks: { onEventChange },
      eventOverlap: false,
    });
    const occurrenceKey = `moving@${at(`${TUE}T10:00`).toISOString()}`;
    const eventEl = screen.getByTestId(`event-${occurrenceKey}`);

    firePointerDown(eventEl, columnCenterX(TUE), 600);
    movePointer(columnCenterX(MON), 600);
    releasePointer(columnCenterX(MON), 600);

    expect(onEventChange).toHaveBeenCalledTimes(1);
    expect(sink.current?.calendar.api.getEvents().find((e) => e.id === 'moving')).toMatchObject({
      start: at(`${MON}T10:00`),
    });
  });

  it("eventConstraint: 'businessHours' で営業時間外への移動は拒否され、営業時間内へは適用される", () => {
    const businessHours: BusinessHoursRule[] = [
      { daysOfWeek: [1, 2, 3, 4, 5], startTime: '09:00', endTime: '18:00' },
    ];
    const event: CalendarEvent = {
      id: 'constrained',
      title: 'MTG',
      start: `${MON}T10:00`,
      end: `${MON}T11:00`,
    };
    const onEventChange = vi.fn();
    const { sink } = renderHarness({
      events: [event],
      callbacks: { onEventChange },
      eventConstraint: 'businessHours',
      businessHours,
    });
    const occurrenceKey = `constrained@${at(`${MON}T10:00`).toISOString()}`;
    const eventEl = screen.getByTestId(`event-${occurrenceKey}`);

    // 19:00 開始（営業時間 09:00〜18:00 の外）へ移動 → 拒否される
    firePointerDown(eventEl, columnCenterX(MON), 600);
    movePointer(columnCenterX(MON), 1140); // 10:00 → 19:00
    const days = getTimeGridDays(sink.current as Sink);
    const monday = days.find((day) => day.key === MON);
    if (monday === undefined) {
      throw new Error('対象日が見つからない');
    }
    expect(sink.current?.drag.previewFor(monday)?.invalid).toBe(true);
    releasePointer(columnCenterX(MON), 1140);
    expect(onEventChange).not.toHaveBeenCalled();

    // 火曜 10:00〜11:00（営業時間内）へ移動 → 許可される
    firePointerDown(eventEl, columnCenterX(MON), 600);
    movePointer(columnCenterX(TUE), 600);
    releasePointer(columnCenterX(TUE), 600);
    expect(onEventChange).toHaveBeenCalledTimes(1);
    expect(
      sink.current?.calendar.api.getEvents().find((e) => e.id === 'constrained'),
    ).toMatchObject({ start: at(`${TUE}T10:00`) });
  });

  it('終日行への変換ドラッグでも、変換後の範囲が既存イベントと重なる場合は拒否される（eventOverlap: false）', () => {
    const existing: CalendarEvent = {
      id: 'existing-allday',
      title: '既存終日',
      start: TUE,
      end: WED,
      allDay: true,
    };
    const converting: CalendarEvent = {
      id: 'converting',
      title: '変換対象',
      start: `${TUE}T10:00`,
      end: `${TUE}T11:00`,
    };
    const onEventChange = vi.fn();
    const { sink } = renderHarness({
      events: [existing, converting],
      callbacks: { onEventChange },
      eventOverlap: false,
    });
    const occurrenceKey = `converting@${at(`${TUE}T10:00`).toISOString()}`;
    const eventEl = screen.getByTestId(`event-${occurrenceKey}`);
    const x = columnCenterX(TUE);

    vi.spyOn(document, 'elementFromPoint').mockReturnValue(makeAlldayCellElement());

    firePointerDown(eventEl, x, 600);
    movePointer(x, 10); // 終日行相当の位置へ（変換後は TUE 1 日分の終日イベントになる）

    expect(sink.current?.calendar.state.dragPreview?.invalid).toBe(true);

    releasePointer(x, 10);
    expect(onEventChange).not.toHaveBeenCalled();
    // 拒否されたため allDay: true への変換は適用されず、時間指定のまま
    expect(
      sink.current?.calendar.api.getEvents().find((e) => e.id === 'converting')?.allDay,
    ).not.toBe(true);
  });

  it('空き領域からの新規作成も eventOverlap: false による拒否の対象になる', () => {
    const existing: CalendarEvent = {
      id: 'existing',
      title: '既存',
      start: `${MON}T10:00`,
      end: `${MON}T11:00`,
    };
    const { sink } = renderHarness({ events: [existing], eventOverlap: false });
    const dayEl = screen.getByTestId(`day-${MON}`);
    const x = columnCenterX(MON);

    firePointerDown(dayEl, x, 615); // 10:15（既存イベントと重なる）
    releasePointer(x, 615);

    // 既存の 1 件のみで、新規作成は行われない
    expect(sink.current?.calendar.api.getEvents()).toHaveLength(1);
  });

  it('矢印キーによる移動も eventOverlap: false による拒否の対象になる', () => {
    const existing: CalendarEvent = {
      id: 'existing',
      title: '既存',
      start: `${MON}T11:00`,
      end: `${MON}T12:00`,
    };
    const moving: CalendarEvent = {
      id: 'moving',
      title: '対象',
      start: `${MON}T10:00`,
      end: `${MON}T11:00`,
    };
    const onEventChange = vi.fn();
    renderHarness({
      events: [existing, moving],
      callbacks: { onEventChange },
      eventOverlap: false,
      snapMinutes: 60,
    });
    const occurrenceKey = `moving@${at(`${MON}T10:00`).toISOString()}`;
    const eventEl = screen.getByTestId(`event-${occurrenceKey}`);

    // ArrowDown で +60 分（10:00〜11:00 → 11:00〜12:00）。既存イベントと重なるため拒否される
    fireEvent.keyDown(eventEl, { key: 'ArrowDown' });

    expect(onEventChange).not.toHaveBeenCalled();
  });

  it('矢印キーによる移動は表示時間帯（slotMinTime/slotMaxTime）外にある既存イベントとの重なりも拒否される（ビューモデルに描画されない予定が対象）', () => {
    // slotMaxTime: '18:00' の表示時間帯外（19:00〜20:00）にある既存イベントは
    // day.items に含まれず、ビューモデル由来のブロッカー収集では見えない。
    const existing: CalendarEvent = {
      id: 'existing-hidden',
      title: '既存（表示時間帯外）',
      start: `${MON}T19:00`,
      end: `${MON}T20:00`,
    };
    const moving: CalendarEvent = {
      id: 'moving',
      title: '対象',
      start: `${MON}T17:00`,
      end: `${MON}T18:00`,
    };
    const onEventChange = vi.fn();
    renderHarness({
      events: [existing, moving],
      callbacks: { onEventChange },
      eventOverlap: false,
      slotMinTime: '08:00',
      slotMaxTime: '18:00',
      snapMinutes: 120,
    });
    const occurrenceKey = `moving@${at(`${MON}T17:00`).toISOString()}`;
    const eventEl = screen.getByTestId(`event-${occurrenceKey}`);

    // ArrowDown で +120 分（17:00〜18:00 → 19:00〜20:00）。矢印キーはクランプされない
    // ため表示時間帯外まで移動でき、既存イベントと完全に重なるため拒否される
    fireEvent.keyDown(eventEl, { key: 'ArrowDown' });

    expect(onEventChange).not.toHaveBeenCalled();
  });

  it('矢印キーによる移動は表示範囲（週）外の日にある既存イベントとの重なりも拒否される（ビューモデルに含まれない日が対象）', () => {
    // 表示週は SUN（7/12）〜SAT（7/18）。SUN の前日（7/11、表示週の外）にある
    // 既存イベントは viewModel.days に現れないため、ビューモデル由来のブロッカー
    // 収集では見えない。
    const existing: CalendarEvent = {
      id: 'existing-outside-week',
      title: '前週の既存イベント',
      start: '2026-07-11T10:00',
      end: '2026-07-11T11:00',
    };
    const moving: CalendarEvent = {
      id: 'moving',
      title: '対象',
      start: `${SUN}T10:00`,
      end: `${SUN}T11:00`,
    };
    const onEventChange = vi.fn();
    renderHarness({
      events: [existing, moving],
      callbacks: { onEventChange },
      eventOverlap: false,
    });
    const occurrenceKey = `moving@${at(`${SUN}T10:00`).toISOString()}`;
    const eventEl = screen.getByTestId(`event-${occurrenceKey}`);

    // ArrowLeft で前日（表示週の外）へ移動。その日に重なる既存イベントがあるため拒否される
    fireEvent.keyDown(eventEl, { key: 'ArrowLeft' });

    expect(onEventChange).not.toHaveBeenCalled();
  });
});

describe('useTimeGridDrag - 重なり判定の展開キャッシュ', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('ポインタドラッグ中に pointermove を複数回発生させても getOccurrences の呼び出しは 1 回に抑えられる', () => {
    // 前の describe（宣言的な重なり・配置制約）内のテストが
    // `document.elementFromPoint` を終日セル固定でモックしたまま復元していないため、
    // ここで明示的に「領域外（null）」へ戻す（終日行への変換プレビューに
    // 誤って切り替わり、意図しない allDay 変換で確定してしまうのを防ぐ）。
    vi.spyOn(document, 'elementFromPoint').mockReturnValue(null);

    const moving: CalendarEvent = {
      id: 'moving',
      title: '対象',
      start: `${MON}T10:00`,
      end: `${MON}T11:00`,
    };
    const { sink } = renderHarness({ events: [moving] });
    const api = sink.current?.calendar.api;
    if (api === undefined) {
      throw new Error('api を取得できない');
    }
    const getOccurrencesSpy = vi.spyOn(api, 'getOccurrences');

    const occurrenceKey = `moving@${at(`${MON}T10:00`).toISOString()}`;
    const eventEl = screen.getByTestId(`event-${occurrenceKey}`);
    const x = columnCenterX(MON);

    // 同じ日（表示範囲内）にとどまる pointermove を 3 回発生させたのち確定する。
    // 対象範囲（表示範囲）はドラッグ中ずっと変わらないため、展開（getOccurrences）は
    // 最初の 1 回だけで済むはず（以後はキャッシュヒット）。
    firePointerDown(eventEl, x, 600); // 10:00
    movePointer(x, 615); // 10:15
    movePointer(x, 630); // 10:30
    movePointer(x, 645); // 10:45
    releasePointer(x, 645);

    expect(getOccurrencesSpy).toHaveBeenCalledTimes(1);
    expect(api.getEvents()[0]).toMatchObject({
      start: at(`${MON}T10:45`),
      end: at(`${MON}T11:45`),
    });
  });
});

describe('useTimeGridDrag - 拒否通知（onOperationRejected）', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('eventOverlap: false による移動ドラッグの拒否で、reason: "constraint" で呼ばれる', () => {
    const existing: CalendarEvent = {
      id: 'existing',
      title: '既存',
      start: `${MON}T10:00`,
      end: `${MON}T11:00`,
    };
    const moving: CalendarEvent = {
      id: 'moving',
      title: '対象',
      start: `${TUE}T10:00`,
      end: `${TUE}T11:00`,
    };
    const onOperationRejected = vi.fn();
    renderHarness({
      events: [existing, moving],
      callbacks: { onOperationRejected },
      eventOverlap: false,
    });
    const occurrenceKey = `moving@${at(`${TUE}T10:00`).toISOString()}`;
    const eventEl = screen.getByTestId(`event-${occurrenceKey}`);

    firePointerDown(eventEl, columnCenterX(TUE), 600);
    movePointer(columnCenterX(MON), 600);
    releasePointer(columnCenterX(MON), 600);

    expect(onOperationRejected).toHaveBeenCalledTimes(1);
    expect(onOperationRejected).toHaveBeenCalledWith({
      action: 'move',
      reason: 'constraint',
      occurrence: expect.objectContaining({ eventId: 'moving' }),
    });
  });

  it('onBeforeEventChange が false を返す移動ドラッグの拒否で、reason: "rejected" で呼ばれる', () => {
    const onBeforeEventChange = vi.fn().mockReturnValue(false);
    const onOperationRejected = vi.fn();
    const event: CalendarEvent = {
      id: 'ev-rejected-move',
      title: '会議',
      start: `${TUE}T10:00`,
      end: `${TUE}T11:00`,
    };
    renderHarness({
      events: [event],
      callbacks: { onBeforeEventChange, onOperationRejected },
    });
    const occurrenceKey = `ev-rejected-move@${at(`${TUE}T10:00`).toISOString()}`;
    const eventEl = screen.getByTestId(`event-${occurrenceKey}`);

    firePointerDown(eventEl, columnCenterX(TUE), 600); // 10:00
    movePointer(columnCenterX(TUE), 720); // 12:00（+2h）
    releasePointer(columnCenterX(TUE), 720);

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
      start: `${MON}T10:00`,
      end: `${MON}T11:00`,
    };
    const onOperationRejected = vi.fn();
    renderHarness({ events: [existing], callbacks: { onOperationRejected }, eventOverlap: false });
    const dayEl = screen.getByTestId(`day-${MON}`);
    const x = columnCenterX(MON);

    firePointerDown(dayEl, x, 615); // 10:15（既存イベントと重なる）
    releasePointer(x, 615);

    expect(onOperationRejected).toHaveBeenCalledTimes(1);
    expect(onOperationRejected).toHaveBeenCalledWith({ action: 'create', reason: 'constraint' });
  });

  it('onBeforeSelectRange が false を返す空き領域ドラッグ作成の拒否で、reason: "rejected"・occurrence 省略で呼ばれる', () => {
    const onBeforeSelectRange = vi.fn().mockReturnValue(false);
    const onOperationRejected = vi.fn();
    renderHarness({ callbacks: { onBeforeSelectRange, onOperationRejected } });
    const dayEl = screen.getByTestId(`day-${MON}`);
    const x = columnCenterX(MON);

    firePointerDown(dayEl, x, 600); // 10:00
    movePointer(x, 690); // 11:30
    releasePointer(x, 690);

    expect(onOperationRejected).toHaveBeenCalledTimes(1);
    expect(onOperationRejected).toHaveBeenCalledWith({ action: 'create', reason: 'rejected' });
  });

  it('eventOverlap: false による終日行への変換ドラッグの拒否で、action: "convert"・reason: "constraint" で呼ばれる', () => {
    const existing: CalendarEvent = {
      id: 'existing-allday',
      title: '既存終日',
      start: TUE,
      end: WED,
      allDay: true,
    };
    const converting: CalendarEvent = {
      id: 'converting',
      title: '変換対象',
      start: `${TUE}T10:00`,
      end: `${TUE}T11:00`,
    };
    const onOperationRejected = vi.fn();
    renderHarness({
      events: [existing, converting],
      callbacks: { onOperationRejected },
      eventOverlap: false,
    });
    const occurrenceKey = `converting@${at(`${TUE}T10:00`).toISOString()}`;
    const eventEl = screen.getByTestId(`event-${occurrenceKey}`);
    const x = columnCenterX(TUE);

    vi.spyOn(document, 'elementFromPoint').mockReturnValue(makeAlldayCellElement());

    firePointerDown(eventEl, x, 600);
    movePointer(x, 10); // 終日行相当
    releasePointer(x, 10);

    expect(onOperationRejected).toHaveBeenCalledTimes(1);
    expect(onOperationRejected).toHaveBeenCalledWith({
      action: 'convert',
      reason: 'constraint',
      occurrence: expect.objectContaining({ eventId: 'converting' }),
    });
  });

  it('onBeforeEventChange が false を返す終日行への変換ドラッグの拒否で、action: "convert"・reason: "rejected" で呼ばれる', () => {
    const onBeforeEventChange = vi.fn().mockReturnValue(false);
    const onOperationRejected = vi.fn();
    const event: CalendarEvent = {
      id: 'ev-rejected-convert',
      title: '会議',
      start: `${TUE}T10:00`,
      end: `${TUE}T11:00`,
    };
    renderHarness({
      events: [event],
      callbacks: { onBeforeEventChange, onOperationRejected },
    });
    const occurrenceKey = `ev-rejected-convert@${at(`${TUE}T10:00`).toISOString()}`;
    const eventEl = screen.getByTestId(`event-${occurrenceKey}`);

    vi.spyOn(document, 'elementFromPoint').mockReturnValue(makeAlldayCellElement());

    firePointerDown(eventEl, columnCenterX(TUE), 600); // 10:00 を掴む
    movePointer(columnCenterX(TUE), 10); // 終日行相当
    releasePointer(columnCenterX(TUE), 10);

    expect(onOperationRejected).toHaveBeenCalledTimes(1);
    expect(onOperationRejected).toHaveBeenCalledWith({
      action: 'convert',
      reason: 'rejected',
      occurrence: expect.objectContaining({ eventId: 'ev-rejected-convert' }),
    });
  });

  it('onBeforeEventDelete が false を返すキーボード削除の拒否で、action: "delete"・reason: "rejected" で呼ばれる', () => {
    const onBeforeEventDelete = vi.fn().mockReturnValue(false);
    const onOperationRejected = vi.fn();
    const event: CalendarEvent = {
      id: 'ev-rejected-delete',
      title: '削除対象',
      start: `${TUE}T09:00`,
      end: `${TUE}T09:30`,
    };
    renderHarness({
      events: [event],
      callbacks: { onBeforeEventDelete, onOperationRejected },
    });
    const occurrenceKey = `ev-rejected-delete@${at(`${TUE}T09:00`).toISOString()}`;
    const eventEl = screen.getByTestId(`event-${occurrenceKey}`);

    fireEvent.keyDown(eventEl, { key: 'Delete' });

    expect(onOperationRejected).toHaveBeenCalledTimes(1);
    expect(onOperationRejected).toHaveBeenCalledWith({
      action: 'delete',
      reason: 'rejected',
      occurrence: expect.objectContaining({ eventId: 'ev-rejected-delete' }),
    });
  });

  it('境界: 正常に移動ドラッグが確定した場合は呼ばれない', () => {
    const onOperationRejected = vi.fn();
    const event: CalendarEvent = {
      id: 'ev-ok-move',
      title: '会議',
      start: `${TUE}T10:00`,
      end: `${TUE}T11:00`,
    };
    const { sink } = renderHarness({ events: [event], callbacks: { onOperationRejected } });
    const occurrenceKey = `ev-ok-move@${at(`${TUE}T10:00`).toISOString()}`;
    const eventEl = screen.getByTestId(`event-${occurrenceKey}`);

    firePointerDown(eventEl, columnCenterX(TUE), 600); // 10:00
    movePointer(columnCenterX(TUE), 720); // 12:00
    releasePointer(columnCenterX(TUE), 720);

    expect(sink.current?.calendar.api.getEvents().find((e) => e.id === 'ev-ok-move')).toMatchObject(
      { start: at(`${TUE}T12:00`) },
    );
    expect(onOperationRejected).not.toHaveBeenCalled();
  });

  it('境界: editable: false のイベントへのキーボード削除試行（早期 return）では呼ばれない', () => {
    const onOperationRejected = vi.fn();
    const event: CalendarEvent = {
      id: 'ev-locked-delete',
      title: '固定（削除不可）',
      start: `${TUE}T09:00`,
      end: `${TUE}T09:30`,
      editable: false,
    };
    const { sink } = renderHarness({ events: [event], callbacks: { onOperationRejected } });
    const occurrenceKey = `ev-locked-delete@${at(`${TUE}T09:00`).toISOString()}`;
    const eventEl = screen.getByTestId(`event-${occurrenceKey}`);

    fireEvent.keyDown(eventEl, { key: 'Delete' });

    expect(sink.current?.calendar.api.getEvents()).toHaveLength(1);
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
    };
    renderHarness({ events: [event], callbacks: { resolveRecurringScope, onOperationRejected } });
    const occurrenceKey = `recurring-cancel-reject@${at(`${WED}T10:00`).toISOString()}`;
    const eventEl = screen.getByTestId(`event-${occurrenceKey}`);

    await act(async () => {
      fireEvent.keyDown(eventEl, { key: 'Delete' });
    });

    expect(resolveRecurringScope).toHaveBeenCalledTimes(1);
    expect(onOperationRejected).not.toHaveBeenCalled();
  });
});

describe('useTimeGridDrag - A キーによる変換（時間指定 → 終日）', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('A キーで時間指定イベントが開始日 1 日分の終日イベントに変換され、onEventChange が allDay: true で呼ばれる', async () => {
    const onEventChange = vi.fn();
    const event: CalendarEvent = {
      id: 'ev-key-to-allday',
      title: '会議',
      start: `${TUE}T10:00`,
      end: `${TUE}T11:00`,
    };
    const { sink } = renderHarness({ events: [event], callbacks: { onEventChange } });
    const occurrenceKey = `ev-key-to-allday@${at(`${TUE}T10:00`).toISOString()}`;
    const eventEl = screen.getByTestId(`event-${occurrenceKey}`);

    let notPrevented = true;
    await act(async () => {
      notPrevented = fireEvent.keyDown(eventEl, { key: 'a' });
    });

    // 認識されたキーとして既定動作が抑制される（ビュー切替ショートカット等へ届かない）
    expect(notPrevented).toBe(false);
    // 終日への変換はタイムゾーンに依存しない日付キー文字列で書き込まれる
    const events = sink.current?.calendar.api.getEvents() ?? [];
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      allDay: true,
      start: TUE,
      end: WED,
    });
    expect(onEventChange).toHaveBeenCalledWith({
      occurrence: expect.objectContaining({ eventId: 'ev-key-to-allday' }),
      newRange: { start: at(`${TUE}T00:00`), end: at(`${WED}T00:00`) },
      allDay: true,
      scope: null,
      changes: [{ before: event, after: events[0], index: 0 }],
    });
  });

  it('大文字の A（Shift 併用や CapsLock）でも変換される', async () => {
    const event: CalendarEvent = {
      id: 'ev-key-upper',
      title: '会議',
      start: `${TUE}T10:00`,
      end: `${TUE}T11:00`,
    };
    const { sink } = renderHarness({ events: [event] });
    const occurrenceKey = `ev-key-upper@${at(`${TUE}T10:00`).toISOString()}`;
    const eventEl = screen.getByTestId(`event-${occurrenceKey}`);

    await act(async () => {
      fireEvent.keyDown(eventEl, { key: 'A', shiftKey: true });
    });

    // 終日への変換はタイムゾーンに依存しない日付キー文字列で書き込まれる
    const events = sink.current?.calendar.api.getEvents() ?? [];
    expect(events[0]).toMatchObject({
      allDay: true,
      start: TUE,
      end: WED,
    });
  });

  it('Ctrl / Meta / Alt を伴う A キーでは変換されず、既定動作も抑制しない', async () => {
    const event: CalendarEvent = {
      id: 'ev-key-modifier',
      title: '会議',
      start: `${TUE}T10:00`,
      end: `${TUE}T11:00`,
    };
    const { sink } = renderHarness({ events: [event] });
    const occurrenceKey = `ev-key-modifier@${at(`${TUE}T10:00`).toISOString()}`;
    const eventEl = screen.getByTestId(`event-${occurrenceKey}`);

    let notPrevented = false;
    await act(async () => {
      notPrevented = fireEvent.keyDown(eventEl, { key: 'a', ctrlKey: true });
      notPrevented = fireEvent.keyDown(eventEl, { key: 'a', metaKey: true }) && notPrevented;
      notPrevented = fireEvent.keyDown(eventEl, { key: 'a', altKey: true }) && notPrevented;
    });

    expect(notPrevented).toBe(true);
    const events = sink.current?.calendar.api.getEvents() ?? [];
    expect(events[0]?.allDay).not.toBe(true);
    expect(events[0]).toMatchObject({ start: `${TUE}T10:00`, end: `${TUE}T11:00` });
  });

  it('editable: false のイベントは A キーでも変換されない（既定動作の抑制はされる）', async () => {
    const event: CalendarEvent = {
      id: 'ev-key-locked',
      title: '固定',
      start: `${TUE}T10:00`,
      end: `${TUE}T11:00`,
      editable: false,
    };
    const { sink } = renderHarness({ events: [event] });
    const occurrenceKey = `ev-key-locked@${at(`${TUE}T10:00`).toISOString()}`;
    const eventEl = screen.getByTestId(`event-${occurrenceKey}`);

    let notPrevented = true;
    await act(async () => {
      notPrevented = fireEvent.keyDown(eventEl, { key: 'a' });
    });

    // 矢印キーと同じ扱い: 認識はする（preventDefault）が、editable: false には適用しない
    expect(notPrevented).toBe(false);
    const events = sink.current?.calendar.api.getEvents() ?? [];
    expect(events[0]?.allDay).not.toBe(true);
    expect(events[0]).toMatchObject({ start: `${TUE}T10:00`, end: `${TUE}T11:00` });
  });

  it('22:00〜翌 2:00 の日またぎイベントの A キー変換は、どの断片から操作しても開始日 1 日分の終日イベントになる', async () => {
    const event: CalendarEvent = {
      id: 'ev-key-multiday',
      title: '夜間作業',
      start: `${TUE}T22:00`,
      end: `${WED}T02:00`,
    };
    const { sink } = renderHarness({ events: [event] });
    const occurrenceKey = `ev-key-multiday@${at(`${TUE}T22:00`).toISOString()}`;
    // 日をまたぐ時間指定イベントは日ごとに分割されて描画されるため、翌日（WED）側の断片で操作する
    const fragments = screen.getAllByTestId(`event-${occurrenceKey}`);
    const wedFragment = fragments[1];
    if (wedFragment === undefined) {
      throw new Error('翌日側の断片が見つかりません');
    }

    await act(async () => {
      fireEvent.keyDown(wedFragment, { key: 'a' });
    });

    // ポインタの変換ドラッグ（暦日数分 = 2 日）と異なり、キーボードは開始日 1 日分に確定する。
    // 終日への変換はタイムゾーンに依存しない日付キー文字列で書き込まれる
    const events = sink.current?.calendar.api.getEvents() ?? [];
    expect(events[0]).toMatchObject({
      allDay: true,
      start: TUE,
      end: WED,
    });
  });

  it('eventOverlap: false で変換後の範囲が既存終日イベントと重なる場合は拒否され、onOperationRejected が action: "convert"・reason: "constraint" で呼ばれる', async () => {
    const existing: CalendarEvent = {
      id: 'existing-allday',
      title: '既存終日',
      start: TUE,
      end: WED,
      allDay: true,
    };
    const converting: CalendarEvent = {
      id: 'converting-key',
      title: '変換対象',
      start: `${TUE}T10:00`,
      end: `${TUE}T11:00`,
    };
    const onOperationRejected = vi.fn();
    const onEventChange = vi.fn();
    const { sink } = renderHarness({
      events: [existing, converting],
      callbacks: { onOperationRejected, onEventChange },
      eventOverlap: false,
    });
    const occurrenceKey = `converting-key@${at(`${TUE}T10:00`).toISOString()}`;
    const eventEl = screen.getByTestId(`event-${occurrenceKey}`);

    await act(async () => {
      fireEvent.keyDown(eventEl, { key: 'a' });
    });

    expect(onOperationRejected).toHaveBeenCalledTimes(1);
    expect(onOperationRejected).toHaveBeenCalledWith({
      action: 'convert',
      reason: 'constraint',
      occurrence: expect.objectContaining({ eventId: 'converting-key' }),
    });
    expect(onEventChange).not.toHaveBeenCalled();
    expect(
      sink.current?.calendar.api.getEvents().find((e) => e.id === 'converting-key')?.allDay,
    ).not.toBe(true);
  });

  it('onBeforeEventChange が false を返すと A キー変換は適用されず、onOperationRejected が action: "convert"・reason: "rejected" で呼ばれる', async () => {
    const onBeforeEventChange = vi.fn().mockReturnValue(false);
    const onOperationRejected = vi.fn();
    const onEventChange = vi.fn();
    const event: CalendarEvent = {
      id: 'ev-key-rejected',
      title: '会議',
      start: `${TUE}T10:00`,
      end: `${TUE}T11:00`,
    };
    const { sink } = renderHarness({
      events: [event],
      callbacks: { onBeforeEventChange, onOperationRejected, onEventChange },
    });
    const occurrenceKey = `ev-key-rejected@${at(`${TUE}T10:00`).toISOString()}`;
    const eventEl = screen.getByTestId(`event-${occurrenceKey}`);

    await act(async () => {
      fireEvent.keyDown(eventEl, { key: 'a' });
    });

    expect(onBeforeEventChange).toHaveBeenCalledWith({
      occurrence: expect.objectContaining({ eventId: 'ev-key-rejected' }),
      range: { start: at(`${TUE}T00:00`), end: at(`${WED}T00:00`) },
      allDay: true,
      action: 'convert',
    });
    expect(onOperationRejected).toHaveBeenCalledWith({
      action: 'convert',
      reason: 'rejected',
      occurrence: expect.objectContaining({ eventId: 'ev-key-rejected' }),
    });
    expect(onEventChange).not.toHaveBeenCalled();
    expect(sink.current?.calendar.api.getEvents()[0]?.allDay).not.toBe(true);
  });

  it('繰り返しイベントの A キー変換では resolveRecurringScope が呼ばれ、this を選ぶと終日のオーバーライドが作成される', async () => {
    const resolveRecurringScope = vi.fn(
      async (
        _occurrence: EventOccurrence,
        _action: 'move' | 'resize' | 'delete' | 'update',
      ): Promise<RecurringEditScope | null> => 'this',
    );
    const onEventChange = vi.fn();
    const event: CalendarEvent = {
      id: 'recurring-key-to-allday',
      title: '定例',
      start: '2026-07-01T10:00',
      end: '2026-07-01T11:00',
      rrule: 'FREQ=WEEKLY;BYDAY=WE',
    };
    const { sink } = renderHarness({
      events: [event],
      callbacks: { resolveRecurringScope, onEventChange },
    });
    const occurrenceKey = `recurring-key-to-allday@${at(`${WED}T10:00`).toISOString()}`;
    const eventEl = screen.getByTestId(`event-${occurrenceKey}`);

    await act(async () => {
      fireEvent.keyDown(eventEl, { key: 'a' });
    });

    expect(resolveRecurringScope).toHaveBeenCalledWith(
      expect.objectContaining({ eventId: 'recurring-key-to-allday' }),
      'move',
    );
    const events = sink.current?.calendar.api.getEvents() ?? [];
    const override = events.find(
      (candidate) => candidate.recurringEventId === 'recurring-key-to-allday',
    );
    // 終日への変換はタイムゾーンに依存しない日付キー文字列で書き込まれる
    expect(override).toMatchObject({
      allDay: true,
      start: WED,
      end: THU,
    });
    expect(onEventChange).toHaveBeenCalledWith(
      expect.objectContaining({ allDay: true, scope: 'this' }),
    );
  });

  it('繰り返しイベントの A キー変換で resolveRecurringScope が null を返すとキャンセルされ、onOperationRejected も呼ばれない', async () => {
    const resolveRecurringScope = vi.fn().mockResolvedValue(null);
    const onOperationRejected = vi.fn();
    const event: CalendarEvent = {
      id: 'recurring-key-cancel',
      title: '定例',
      start: '2026-07-01T10:00',
      end: '2026-07-01T11:00',
      rrule: 'FREQ=WEEKLY;BYDAY=WE',
    };
    const { sink } = renderHarness({
      events: [event],
      callbacks: { resolveRecurringScope, onOperationRejected },
    });
    const occurrenceKey = `recurring-key-cancel@${at(`${WED}T10:00`).toISOString()}`;
    const eventEl = screen.getByTestId(`event-${occurrenceKey}`);

    await act(async () => {
      fireEvent.keyDown(eventEl, { key: 'a' });
    });

    expect(resolveRecurringScope).toHaveBeenCalledTimes(1);
    expect(onOperationRejected).not.toHaveBeenCalled();
    expect(sink.current?.calendar.api.getEvents()).toEqual([event]);
  });
});

describe('useTimeGridDrag - キーボードによる日列からの作成', () => {
  it('日列の Enter で slotMinTime 起点・defaultEventMinutes 分の時間指定イベントが既定作成される', () => {
    const { sink } = renderHarness({ slotMinTime: '08:00', defaultEventMinutes: 45 });

    fireEvent.keyDown(screen.getByTestId(`day-${MON}`), { key: 'Enter' });

    const events = sink.current?.calendar.api.getEvents() ?? [];
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      title: '(タイトルなし)',
      start: at(`${MON}T08:00`),
      end: at(`${MON}T08:45`),
    });
  });

  it('slotMinTime 未指定の日列の Space では 0:00 起点・defaultEventMinutes 分で作成される', () => {
    const { sink } = renderHarness();

    fireEvent.keyDown(screen.getByTestId(`day-${TUE}`), { key: ' ' });

    const events = sink.current?.calendar.api.getEvents() ?? [];
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ start: at(`${TUE}T00:00`), end: at(`${TUE}T01:00`) });
  });

  it('getDayProps の tabIndex は 0 で、日列が Tab 順に入る', () => {
    renderHarness();
    expect(screen.getByTestId(`day-${MON}`)).toHaveAttribute('tabindex', '0');
  });

  it('既定作成の確定後、新規予定の要素へフォーカスが移る', () => {
    const { sink } = renderHarness();

    fireEvent.keyDown(screen.getByTestId(`day-${MON}`), { key: 'Enter' });

    const events = sink.current?.calendar.api.getEvents() ?? [];
    expect(events).toHaveLength(1);
    const created = events[0];
    if (created === undefined) {
      throw new Error('作成イベントが見つかりません');
    }
    const key = `${created.id}@${at(`${MON}T00:00`).toISOString()}`;
    expect(document.activeElement?.getAttribute('data-koyomi-occurrence')).toBe(key);
  });

  it('onSelectRange 指定時はアプリへ委譲され、既定作成もフォーカス移動も行われない', () => {
    const onSelectRange = vi.fn();
    const { sink } = renderHarness({ callbacks: { onSelectRange } });

    fireEvent.keyDown(screen.getByTestId(`day-${MON}`), { key: 'Enter' });

    expect(onSelectRange).toHaveBeenCalledWith({
      range: { start: at(`${MON}T00:00`), end: at(`${MON}T01:00`) },
      allDay: false,
    });
    expect(sink.current?.calendar.api.getEvents()).toHaveLength(0);
    expect(document.activeElement).toBe(document.body);
  });

  it('eventOverlap: false で既存イベントと重なる場合は作成されず、onOperationRejected が reason: "constraint" で呼ばれる', () => {
    const onOperationRejected = vi.fn();
    const { sink } = renderHarness({
      eventOverlap: false,
      events: [{ id: 'busy', title: '既存', start: `${MON}T00:30`, end: `${MON}T01:30` }],
      callbacks: { onOperationRejected },
    });

    fireEvent.keyDown(screen.getByTestId(`day-${MON}`), { key: 'Enter' });

    expect(sink.current?.calendar.api.getEvents()).toHaveLength(1);
    expect(onOperationRejected).toHaveBeenCalledWith({ action: 'create', reason: 'constraint' });
  });

  it('onBeforeSelectRange が false を返すと作成されず、onOperationRejected が reason: "rejected" で呼ばれる', () => {
    const onBeforeSelectRange = vi.fn().mockReturnValue(false);
    const onOperationRejected = vi.fn();
    const { sink } = renderHarness({ callbacks: { onBeforeSelectRange, onOperationRejected } });

    fireEvent.keyDown(screen.getByTestId(`day-${MON}`), { key: 'Enter' });

    expect(onBeforeSelectRange).toHaveBeenCalledWith({
      range: { start: at(`${MON}T00:00`), end: at(`${MON}T01:00`) },
      allDay: false,
    });
    expect(sink.current?.calendar.api.getEvents()).toHaveLength(0);
    expect(onOperationRejected).toHaveBeenCalledWith({ action: 'create', reason: 'rejected' });
  });

  it('予定ボタン由来の Enter は列の作成として二重処理されない（onEventClick のみ発火する）', () => {
    const onEventClick = vi.fn();
    const { sink } = renderHarness({
      events: [{ id: 'e1', title: '会議', start: `${MON}T10:00`, end: `${MON}T11:00` }],
      callbacks: { onEventClick },
    });
    const eventEl = screen.getByTestId(`event-e1@${at(`${MON}T10:00`).toISOString()}`);

    fireEvent.keyDown(eventEl, { key: 'Enter' });

    expect(onEventClick).toHaveBeenCalledTimes(1);
    expect(sink.current?.calendar.api.getEvents()).toHaveLength(1);
  });

  it('Enter・Space 以外のキーでは日列から作成されない', () => {
    const { sink } = renderHarness();

    fireEvent.keyDown(screen.getByTestId(`day-${MON}`), { key: 'ArrowDown' });

    expect(sink.current?.calendar.api.getEvents()).toHaveLength(0);
  });
});

describe('useTimeGridDrag - ドラッグ直後の click 抑制の有効範囲', () => {
  /** 月曜の空き領域で作成ドラッグを始め、Escape でキャンセルしてからボタンを離す。 */
  function cancelCreateDragWithEscape(): void {
    const dayEl = screen.getByTestId(`day-${MON}`);
    const x = columnCenterX(MON);
    firePointerDown(dayEl, x, 600);
    movePointer(x, 700);
    pressEscape();
    releasePointer(x, 700);
    // ボタンを離した位置は空き領域のため、ブラウザの click は予定要素には届かない
    fireEvent.click(dayEl);
  }

  it('作成ドラッグを Escape でキャンセルした後、予定を押して離したときの click で onEventClick が呼ばれる', () => {
    const onEventClick = vi.fn();
    const event: CalendarEvent = {
      id: 'ev-after-escape',
      title: '会議',
      start: `${TUE}T10:00`,
      end: `${TUE}T11:00`,
    };
    renderHarness({ events: [event], callbacks: { onEventClick } });
    cancelCreateDragWithEscape();

    const eventEl = screen.getByTestId(`event-ev-after-escape@${at(`${TUE}T10:00`).toISOString()}`);
    const x = columnCenterX(TUE);
    firePointerDown(eventEl, x, 630);
    releasePointer(x, 630);
    fireEvent.click(eventEl);

    expect(onEventClick).toHaveBeenCalledTimes(1);
  });

  it.each([['Enter'], [' ']])(
    '作成ドラッグを Escape でキャンセルした後、予定上の %j キーで onEventClick が呼ばれる',
    (key) => {
      const onEventClick = vi.fn();
      const event: CalendarEvent = {
        id: 'ev-after-escape-key',
        title: '会議',
        start: `${TUE}T10:00`,
        end: `${TUE}T11:00`,
      };
      renderHarness({ events: [event], callbacks: { onEventClick } });
      cancelCreateDragWithEscape();

      const eventEl = screen.getByTestId(
        `event-ev-after-escape-key@${at(`${TUE}T10:00`).toISOString()}`,
      );
      fireEvent.keyDown(eventEl, { key });

      expect(onEventClick).toHaveBeenCalledTimes(1);
    },
  );

  it('予定を別の日列へ移動して確定した後、別の予定を押して離したときの click で onEventClick が呼ばれる', () => {
    const onEventClick = vi.fn();
    const moved: CalendarEvent = {
      id: 'ev-moved',
      title: '移動する予定',
      start: `${TUE}T10:00`,
      end: `${TUE}T11:00`,
    };
    const other: CalendarEvent = {
      id: 'ev-other',
      title: '別の予定',
      start: `${FRI}T10:00`,
      end: `${FRI}T11:00`,
    };
    const { sink } = renderHarness({ events: [moved, other], callbacks: { onEventClick } });

    const movedEl = screen.getByTestId(`event-ev-moved@${at(`${TUE}T10:00`).toISOString()}`);
    firePointerDown(movedEl, columnCenterX(TUE), 630);
    movePointer(columnCenterX(WED), 630);
    releasePointer(columnCenterX(WED), 630);
    expect(sink.current?.calendar.api.getEvents()[0]).toMatchObject({ start: at(`${WED}T10:00`) });
    // 押した要素（火曜列の予定）は移動により DOM から外れるため、ブラウザの click は
    // 予定要素ではなく共通の祖先（グリッド本体）に届く
    fireEvent.click(screen.getByTestId('timegrid-body'));

    const otherEl = screen.getByTestId(`event-ev-other@${at(`${FRI}T10:00`).toISOString()}`);
    firePointerDown(otherEl, columnCenterX(FRI), 630);
    releasePointer(columnCenterX(FRI), 630);
    fireEvent.click(otherEl);

    expect(onEventClick).toHaveBeenCalledTimes(1);
    expect(onEventClick).toHaveBeenCalledWith(
      expect.objectContaining({ eventId: 'ev-other' }),
      expect.any(MouseEvent),
    );
  });
});

describe('useTimeGridDrag - 動かしてから元の位置へ戻して離した場合', () => {
  it('繰り返しの予定では、適用前フック・スコープ解決・onEventChange のいずれも呼ばれず、イベントも変更されない', async () => {
    const onEventChange = vi.fn();
    const onBeforeEventChange = vi.fn().mockReturnValue(true);
    const resolveRecurringScope = vi
      .fn<() => Promise<RecurringEditScope>>()
      .mockResolvedValue('this');
    const event: CalendarEvent = {
      id: 'ev-weekly',
      title: '定例',
      start: '2026-07-01T10:00',
      end: '2026-07-01T11:00',
      rrule: 'FREQ=WEEKLY;BYDAY=WE',
    };
    const { sink } = renderHarness({
      events: [event],
      callbacks: { onEventChange, onBeforeEventChange, resolveRecurringScope },
    });
    const eventEl = screen.getByTestId(`event-ev-weekly@${at(`${WED}T10:00`).toISOString()}`);
    const x = columnCenterX(WED);

    firePointerDown(eventEl, x, 630);
    movePointer(x, 700); // いったん動かす
    movePointer(x, 630); // 元の位置へ戻す
    await releasePointerAsync(x, 630);

    expect(onBeforeEventChange).not.toHaveBeenCalled();
    expect(resolveRecurringScope).not.toHaveBeenCalled();
    expect(onEventChange).not.toHaveBeenCalled();
    expect(sink.current?.calendar.api.getEvents()).toEqual([event]);
  });

  it('単発の予定の移動では onEventChange が呼ばれず、イベントも変更されない', () => {
    const onEventChange = vi.fn();
    const event: CalendarEvent = {
      id: 'ev-back',
      title: '会議',
      start: `${TUE}T10:00`,
      end: `${TUE}T11:00`,
    };
    const { sink } = renderHarness({ events: [event], callbacks: { onEventChange } });
    const eventEl = screen.getByTestId(`event-ev-back@${at(`${TUE}T10:00`).toISOString()}`);

    firePointerDown(eventEl, columnCenterX(TUE), 630);
    movePointer(columnCenterX(WED), 700); // 別の日・別の時刻へ
    movePointer(columnCenterX(TUE), 630); // 元の位置へ戻す
    releasePointer(columnCenterX(TUE), 630);

    expect(onEventChange).not.toHaveBeenCalled();
    expect(sink.current?.calendar.api.getEvents()).toEqual([event]);
    expect(sink.current?.calendar.state.dragPreview).toBeNull();
  });

  it('リサイズで元の長さへ戻して離した場合も onEventChange は呼ばれない', () => {
    const onEventChange = vi.fn();
    const event: CalendarEvent = {
      id: 'ev-resize-back',
      title: '会議',
      start: `${TUE}T10:00`,
      end: `${TUE}T11:00`,
    };
    const { sink } = renderHarness({ events: [event], callbacks: { onEventChange } });
    const handle = screen.getByTestId(`resize-ev-resize-back@${at(`${TUE}T10:00`).toISOString()}`);
    const x = columnCenterX(TUE);

    firePointerDown(handle, x, 660);
    movePointer(x, 720); // 終了を 12:00 へ
    movePointer(x, 660); // 終了を 11:00 へ戻す
    releasePointer(x, 660);

    expect(onEventChange).not.toHaveBeenCalled();
    expect(sink.current?.calendar.api.getEvents()).toEqual([event]);
  });

  it('直後に予定へ届く click では onEventClick が呼ばれない（ドラッグ操作の一部として扱う）', () => {
    const onEventClick = vi.fn();
    const event: CalendarEvent = {
      id: 'ev-back-click',
      title: '会議',
      start: `${TUE}T10:00`,
      end: `${TUE}T11:00`,
    };
    renderHarness({ events: [event], callbacks: { onEventClick } });
    const eventEl = screen.getByTestId(`event-ev-back-click@${at(`${TUE}T10:00`).toISOString()}`);
    const x = columnCenterX(TUE);

    firePointerDown(eventEl, x, 630);
    movePointer(x, 700);
    movePointer(x, 630);
    releasePointer(x, 630);
    fireEvent.click(eventEl);

    expect(onEventClick).not.toHaveBeenCalled();
  });
});

describe('useTimeGridDrag - ドラッグプレビューの後始末', () => {
  it('ドラッグ中にフックがアンマウントされると、ストアの dragPreview が消える', () => {
    const event: CalendarEvent = {
      id: 'ev-unmount-preview',
      title: '会議',
      start: `${TUE}T10:00`,
      end: `${TUE}T11:00`,
    };
    const { sink, unmount } = renderHarness({ events: [event] });
    const api = sink.current?.calendar.api;
    const eventEl = screen.getByTestId(
      `event-ev-unmount-preview@${at(`${TUE}T10:00`).toISOString()}`,
    );
    const x = columnCenterX(TUE);

    firePointerDown(eventEl, x, 630);
    movePointer(x, 720);
    expect(api?.getState().dragPreview).not.toBeNull();

    unmount();

    expect(api?.getState().dragPreview).toBeNull();
  });

  it('ドラッグしていないフックのアンマウントでは、他の操作が設定した dragPreview を消さない', () => {
    const { sink, unmount } = renderHarness();
    const api = sink.current?.calendar.api;
    const preview = {
      kind: 'create',
      occurrenceKey: null,
      range: { start: at(`${TUE}T10:00`), end: at(`${TUE}T11:00`) },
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
    const first: CalendarEvent = {
      id: 'ev-first',
      title: '先に動かす予定',
      start: `${TUE}T10:00`,
      end: `${TUE}T11:00`,
    };
    const second: CalendarEvent = {
      id: 'ev-second',
      title: '後から動かす予定',
      start: `${FRI}T10:00`,
      end: `${FRI}T11:00`,
    };
    const { sink } = renderHarness({ events: [first, second], callbacks: { onBeforeEventChange } });
    const secondKey = `ev-second@${at(`${FRI}T10:00`).toISOString()}`;

    // 1 件目を移動して離す（適用前フックの解決待ち）
    firePointerDown(
      screen.getByTestId(`event-ev-first@${at(`${TUE}T10:00`).toISOString()}`),
      columnCenterX(TUE),
      630,
    );
    movePointer(columnCenterX(TUE), 720);
    releasePointer(columnCenterX(TUE), 720);
    expect(onBeforeEventChange).toHaveBeenCalledTimes(1);

    // 保留中に 2 件目のドラッグを始める
    firePointerDown(screen.getByTestId(`event-${secondKey}`), columnCenterX(FRI), 630);
    movePointer(columnCenterX(FRI), 720);
    expect(sink.current?.calendar.state.dragPreview?.occurrenceKey).toBe(secondKey);

    // 1 件目の適用前フックが解決する（2 件目のドラッグは継続中）
    await act(async () => {
      resolveGate(true);
    });

    expect(sink.current?.calendar.api.getEvents()[0]).toMatchObject({ start: at(`${TUE}T11:30`) });
    expect(sink.current?.calendar.state.dragPreview?.occurrenceKey).toBe(secondKey);

    // 2 件目を離すと、そのプレビューは通常どおり消える
    await act(async () => {
      document.dispatchEvent(
        new MouseEvent('pointerup', { clientX: columnCenterX(FRI), clientY: 720, bubbles: true }),
      );
      resolveGate(true);
    });
    expect(sink.current?.calendar.state.dragPreview).toBeNull();
  });

  it('キーボード作成の適用前フックが保留中に始めたドラッグのプレビューは、作成の確定処理が完了しても消えない', async () => {
    let resolveGate: (allowed: boolean) => void = () => {};
    const onBeforeSelectRange = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          resolveGate = resolve;
        }),
    );
    const event: CalendarEvent = {
      id: 'ev-dragged',
      title: '会議',
      start: `${FRI}T10:00`,
      end: `${FRI}T11:00`,
    };
    const { sink } = renderHarness({ events: [event], callbacks: { onBeforeSelectRange } });
    const eventKey = `ev-dragged@${at(`${FRI}T10:00`).toISOString()}`;

    fireEvent.keyDown(screen.getByTestId(`day-${MON}`), { key: 'Enter' });
    expect(onBeforeSelectRange).toHaveBeenCalledTimes(1);

    firePointerDown(screen.getByTestId(`event-${eventKey}`), columnCenterX(FRI), 630);
    movePointer(columnCenterX(FRI), 720);
    expect(sink.current?.calendar.state.dragPreview?.occurrenceKey).toBe(eventKey);

    await act(async () => {
      resolveGate(true);
    });

    expect(sink.current?.calendar.api.getEvents()).toHaveLength(2);
    expect(sink.current?.calendar.state.dragPreview?.occurrenceKey).toBe(eventKey);
    releasePointer(columnCenterX(FRI), 720);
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

describe('useTimeGridDrag - 複数のポインタ（マルチタッチ）', () => {
  it('主ポインタでない pointerdown では作成ドラッグが始まらない', () => {
    const onSelectRange = vi.fn();
    const { sink } = renderHarness({ callbacks: { onSelectRange } });
    const dayEl = screen.getByTestId(`day-${THU}`);
    const x = columnCenterX(THU);
    const down = pointerEventOf('pointerdown', x, 300, SECOND_POINTER);

    fireEvent(dayEl, down);
    dispatchPointer('pointermove', x, 420, SECOND_POINTER);
    expect(sink.current?.calendar.state.dragPreview).toBeNull();
    dispatchPointer('pointerup', x, 420, SECOND_POINTER);

    expect(onSelectRange).not.toHaveBeenCalled();
    expect(sink.current?.calendar.api.getEvents()).toHaveLength(0);
    // 既定動作も抑止しない（ドラッグとして扱っていないため）
    expect(down.defaultPrevented).toBe(false);
  });

  it('初期化値を指定せずに合成した PointerEvent 相当（isPrimary: false・pointerType が空）の pointerdown ではドラッグが始まる', () => {
    const onSelectRange = vi.fn();
    const { sink } = renderHarness({ callbacks: { onSelectRange } });
    const x = columnCenterX(THU);
    /** 機器の種類を持たない合成イベント（`fireEvent.pointerDown` 等が作る既定値）を作る。 */
    const synthesized = (type: string, clientY: number): MouseEvent => {
      const event = new MouseEvent(type, {
        clientX: x,
        clientY,
        button: 0,
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(event, 'pointerId', { value: 0 });
      Object.defineProperty(event, 'isPrimary', { value: false });
      Object.defineProperty(event, 'pointerType', { value: '' });
      return event;
    };

    fireEvent(screen.getByTestId(`day-${THU}`), synthesized('pointerdown', 600));
    act(() => {
      document.dispatchEvent(synthesized('pointermove', 660));
    });
    expect(sink.current?.calendar.state.dragPreview?.range).toEqual({
      start: at(`${THU}T10:00`),
      end: at(`${THU}T11:00`),
    });
    act(() => {
      document.dispatchEvent(synthesized('pointerup', 660));
    });

    expect(onSelectRange).toHaveBeenCalledTimes(1);
  });

  it('主ポインタでない pointerdown では予定の移動もリサイズも始まらない', () => {
    const onEventChange = vi.fn();
    const event: CalendarEvent = {
      id: 'ev-second-finger',
      title: '会議',
      start: `${TUE}T10:00`,
      end: `${TUE}T11:00`,
    };
    const { sink } = renderHarness({ events: [event], callbacks: { onEventChange } });
    const key = `ev-second-finger@${at(`${TUE}T10:00`).toISOString()}`;
    const x = columnCenterX(TUE);

    fireEvent(
      screen.getByTestId(`event-${key}`),
      pointerEventOf('pointerdown', x, 630, SECOND_POINTER),
    );
    dispatchPointer('pointermove', x, 720, SECOND_POINTER);
    dispatchPointer('pointerup', x, 720, SECOND_POINTER);
    fireEvent(
      screen.getByTestId(`resize-${key}`),
      pointerEventOf('pointerdown', x, 660, SECOND_POINTER),
    );
    dispatchPointer('pointermove', x, 780, SECOND_POINTER);
    dispatchPointer('pointerup', x, 780, SECOND_POINTER);

    expect(onEventChange).not.toHaveBeenCalled();
    expect(sink.current?.calendar.api.getEvents()[0]).toMatchObject({
      start: `${TUE}T10:00`,
      end: `${TUE}T11:00`,
    });
  });

  it('移動ドラッグ中に 2 本目の指が空き領域に触れて離れても、ドラッグは続き、予定は作成されない', () => {
    const onEventChange = vi.fn();
    const event: CalendarEvent = {
      id: 'ev-held',
      title: '会議',
      start: `${TUE}T10:00`,
      end: `${TUE}T11:00`,
    };
    const { sink } = renderHarness({ events: [event], callbacks: { onEventChange } });
    const key = `ev-held@${at(`${TUE}T10:00`).toISOString()}`;
    const x = columnCenterX(TUE);

    fireEvent(
      screen.getByTestId(`event-${key}`),
      pointerEventOf('pointerdown', x, 630, FIRST_POINTER),
    );
    dispatchPointer('pointermove', x, 690, FIRST_POINTER); // +1 時間

    // 2 本目の指が木曜の空き領域に触れて、すぐ離れる
    fireEvent(
      screen.getByTestId(`day-${THU}`),
      pointerEventOf('pointerdown', columnCenterX(THU), 300, SECOND_POINTER),
    );
    dispatchPointer('pointerup', columnCenterX(THU), 300, SECOND_POINTER);

    expect(sink.current?.calendar.api.getEvents()).toHaveLength(1);
    expect(onEventChange).not.toHaveBeenCalled();
    expect(sink.current?.calendar.state.dragPreview?.occurrenceKey).toBe(key);

    // 1 本目の指を離すと、その位置で移動が確定する
    dispatchPointer('pointerup', x, 690, FIRST_POINTER);
    expect(onEventChange).toHaveBeenCalledTimes(1);
    expect(sink.current?.calendar.api.getEvents()[0]).toMatchObject({
      start: at(`${TUE}T11:00`),
      end: at(`${TUE}T12:00`),
    });
  });

  it('進行中のドラッグは、別のポインタの pointermove ではプレビューを変えない', () => {
    const { sink } = renderHarness();
    const x = columnCenterX(MON);

    fireEvent(
      screen.getByTestId(`day-${MON}`),
      pointerEventOf('pointerdown', x, 600, FIRST_POINTER),
    );
    dispatchPointer('pointermove', x, 660, FIRST_POINTER); // 10:00〜11:00
    dispatchPointer('pointermove', x, 900, SECOND_POINTER); // 別の指の移動

    expect(sink.current?.calendar.state.dragPreview?.range).toEqual({
      start: at(`${MON}T10:00`),
      end: at(`${MON}T11:00`),
    });
    dispatchPointer('pointerup', x, 660, FIRST_POINTER);
  });

  it('進行中のドラッグは、別のポインタの pointercancel ではキャンセルされない', () => {
    const onSelectRange = vi.fn();
    const { sink } = renderHarness({ callbacks: { onSelectRange } });
    const x = columnCenterX(MON);

    fireEvent(
      screen.getByTestId(`day-${MON}`),
      pointerEventOf('pointerdown', x, 600, FIRST_POINTER),
    );
    dispatchPointer('pointermove', x, 660, FIRST_POINTER);
    dispatchPointer('pointercancel', 0, 0, SECOND_POINTER);

    expect(sink.current?.calendar.state.dragPreview).not.toBeNull();
    dispatchPointer('pointerup', x, 660, FIRST_POINTER);
    expect(onSelectRange).toHaveBeenCalledTimes(1);
  });

  it('ドラッグを始めたポインタ自身の pointercancel ではキャンセルされる', () => {
    const onSelectRange = vi.fn();
    const { sink } = renderHarness({ callbacks: { onSelectRange } });
    const x = columnCenterX(MON);

    fireEvent(
      screen.getByTestId(`day-${MON}`),
      pointerEventOf('pointerdown', x, 600, FIRST_POINTER),
    );
    dispatchPointer('pointermove', x, 660, FIRST_POINTER);
    dispatchPointer('pointercancel', 0, 0, FIRST_POINTER);

    expect(sink.current?.calendar.state.dragPreview).toBeNull();
    dispatchPointer('pointerup', x, 660, FIRST_POINTER);
    expect(onSelectRange).not.toHaveBeenCalled();
  });

  it('ポインタ ID を持たないイベントは、進行中のドラッグのポインタのものとして扱う', () => {
    const onSelectRange = vi.fn();
    renderHarness({ callbacks: { onSelectRange } });
    const x = columnCenterX(MON);

    fireEvent(
      screen.getByTestId(`day-${MON}`),
      pointerEventOf('pointerdown', x, 600, FIRST_POINTER),
    );
    movePointer(x, 660);
    releasePointer(x, 660);

    expect(onSelectRange).toHaveBeenCalledWith({
      range: { start: at(`${MON}T10:00`), end: at(`${MON}T11:00`) },
      allDay: false,
    });
  });

  it('前のドラッグが終わらないまま届いた主ポインタの pointerdown は、新しいドラッグを始める', () => {
    const onSelectRange = vi.fn();
    const onEventChange = vi.fn();
    const event: CalendarEvent = {
      id: 'ev-stale',
      title: '会議',
      start: `${TUE}T10:00`,
      end: `${TUE}T11:00`,
    };
    const { sink } = renderHarness({
      events: [event],
      callbacks: { onSelectRange, onEventChange },
    });
    const key = `ev-stale@${at(`${TUE}T10:00`).toISOString()}`;
    const nextPointer: PointerIdentity = { pointerId: 5, isPrimary: true };

    // pointerup が届かないまま残ったドラッグ
    fireEvent(
      screen.getByTestId(`event-${key}`),
      pointerEventOf('pointerdown', columnCenterX(TUE), 630, FIRST_POINTER),
    );
    dispatchPointer('pointermove', columnCenterX(TUE), 720, FIRST_POINTER);

    const x = columnCenterX(THU);
    fireEvent(screen.getByTestId(`day-${THU}`), pointerEventOf('pointerdown', x, 600, nextPointer));
    dispatchPointer('pointermove', x, 660, nextPointer);
    expect(sink.current?.calendar.state.dragPreview).toMatchObject({
      kind: 'create',
      occurrenceKey: null,
    });
    dispatchPointer('pointerup', x, 660, nextPointer);

    expect(onSelectRange).toHaveBeenCalledWith({
      range: { start: at(`${THU}T10:00`), end: at(`${THU}T11:00`) },
      allDay: false,
    });
    expect(onEventChange).not.toHaveBeenCalled();
  });
});

describe('useTimeGridDrag - 書字方向が RTL の文書でのキーボード操作', () => {
  beforeEach(() => {
    document.documentElement.dir = 'rtl';
  });

  afterEach(() => {
    document.documentElement.removeAttribute('dir');
  });

  /** 火曜 10:00〜11:00 の予定を 1 件描画し、その要素を返す。 */
  function renderTuesdayEvent(): { sink: { current: Sink | null }; eventEl: HTMLElement } {
    const event: CalendarEvent = {
      id: 'ev-rtl',
      title: '会議',
      start: `${TUE}T10:00`,
      end: `${TUE}T11:00`,
    };
    const { sink } = renderHarness({ events: [event] });
    const eventEl = screen.getByTestId(`event-ev-rtl@${at(`${TUE}T10:00`).toISOString()}`);
    return { sink, eventEl };
  }

  it('← は翌日へ移動する（日列が右から左へ並ぶため、画面上の左隣は翌日）', async () => {
    const { sink, eventEl } = renderTuesdayEvent();

    await act(async () => {
      fireEvent.keyDown(eventEl, { key: 'ArrowLeft' });
    });

    expect(sink.current?.calendar.api.getEvents()[0]).toMatchObject({
      start: at(`${WED}T10:00`),
      end: at(`${WED}T11:00`),
    });
  });

  it('→ は前日へ移動する（画面上の右隣は前日）', async () => {
    const { sink, eventEl } = renderTuesdayEvent();

    await act(async () => {
      fireEvent.keyDown(eventEl, { key: 'ArrowRight' });
    });

    expect(sink.current?.calendar.api.getEvents()[0]).toMatchObject({
      start: at(`${MON}T10:00`),
      end: at(`${MON}T11:00`),
    });
  });

  it('↑ / ↓ の移動と Shift 併用のリサイズは書字方向に依存しない', async () => {
    const { sink, eventEl } = renderTuesdayEvent();

    await act(async () => {
      fireEvent.keyDown(eventEl, { key: 'ArrowDown' });
    });
    expect(sink.current?.calendar.api.getEvents()[0]).toMatchObject({
      start: at(`${TUE}T10:15`),
      end: at(`${TUE}T11:15`),
    });

    const moved = screen.getByTestId(`event-ev-rtl@${at(`${TUE}T10:15`).toISOString()}`);
    await act(async () => {
      fireEvent.keyDown(moved, { key: 'ArrowUp', shiftKey: true });
    });
    expect(sink.current?.calendar.api.getEvents()[0]).toMatchObject({
      start: at(`${TUE}T10:15`),
      end: at(`${TUE}T11:00`),
    });
  });
});

describe('useTimeGridDrag - ポインタを止めたままグリッドがスクロールした場合', () => {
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
   * スクロールコンテナ（`timegrid-body`）を高さ 600px の窓にし、日列の矩形がスクロール位置の
   * 分だけ上へずれるようにする（列の高さは 1440px = 1 分 1px のまま）。
   */
  function mockScrollableBody(): HTMLElement {
    const body = screen.getByTestId('timegrid-body');
    vi.spyOn(body, 'getBoundingClientRect').mockReturnValue(
      DOMRect.fromRect({ x: 0, y: 0, width: WEEK_KEYS.length * COLUMN_WIDTH, height: 600 }),
    );
    WEEK_KEYS.forEach((key, index) => {
      vi.spyOn(screen.getByTestId(`day-${key}`), 'getBoundingClientRect').mockImplementation(() =>
        DOMRect.fromRect({
          x: index * COLUMN_WIDTH,
          y: -body.scrollTop,
          width: COLUMN_WIDTH,
          height: COLUMN_HEIGHT,
        }),
      );
    });
    return body;
  }

  /** ホイールやトラックパッドによるスクロールを再現する（位置を変えて scroll イベントを発火する）。 */
  function scrollBodyTo(body: HTMLElement, scrollTop: number): void {
    act(() => {
      body.scrollTop = scrollTop;
      body.dispatchEvent(new Event('scroll'));
    });
  }

  it('オートスクロールでグリッドが動くと、プレビューはポインタ直下の時刻へ追従し、離した結果と一致する', () => {
    const frames = stubAnimationFrames();
    const onSelectRange = vi.fn();
    const { sink } = renderHarness({ callbacks: { onSelectRange } });
    const body = mockScrollableBody();
    const x = columnCenterX(WED);

    firePointerDown(screen.getByTestId(`day-${WED}`), x, 300); // 05:00
    movePointer(x, 596); // コンテナ下端（600）の手前で止める
    expect(sink.current?.calendar.state.dragPreview?.range).toEqual({
      start: at(`${WED}T05:00`),
      end: at(`${WED}T10:00`),
    });

    // ポインタは動かさず、オートスクロールだけが 9 フレーム進む（1 フレームあたり約 13.3px）
    for (let frame = 0; frame < 9; frame += 1) {
      frames.runFrame();
    }
    expect(body.scrollTop).toBeCloseTo(120);

    // ポインタ（y=596）の直下は 716 分 → 12:00 にスナップ
    const shown = sink.current?.calendar.state.dragPreview?.range;
    expect(shown).toEqual({ start: at(`${WED}T05:00`), end: at(`${WED}T12:00`) });

    releasePointer(x, 596);
    expect(onSelectRange).toHaveBeenCalledWith({ range: shown, allDay: false });
  });

  it('ドラッグ中にホイール等でグリッドがスクロールされると、最後のポインタ位置からプレビューを計算し直す', () => {
    const onSelectRange = vi.fn();
    const { sink } = renderHarness({ callbacks: { onSelectRange } });
    const body = mockScrollableBody();
    const x = columnCenterX(WED);

    firePointerDown(screen.getByTestId(`day-${WED}`), x, 300); // 05:00
    movePointer(x, 360); // 06:00（コンテナの端から離れているためオートスクロールはしない）
    scrollBodyTo(body, 120);

    const shown = sink.current?.calendar.state.dragPreview?.range;
    expect(shown).toEqual({ start: at(`${WED}T05:00`), end: at(`${WED}T08:00`) });

    releasePointer(x, 360);
    expect(onSelectRange).toHaveBeenCalledWith({ range: shown, allDay: false });
  });

  it('予定を押しただけでポインタを動かしていない間のスクロールでは、移動にならない', () => {
    const onEventChange = vi.fn();
    const event: CalendarEvent = {
      id: 'ev-pressed',
      title: '会議',
      start: `${WED}T05:00`,
      end: `${WED}T06:00`,
    };
    const { sink } = renderHarness({ events: [event], callbacks: { onEventChange } });
    const body = mockScrollableBody();
    const x = columnCenterX(WED);

    firePointerDown(
      screen.getByTestId(`event-ev-pressed@${at(`${WED}T05:00`).toISOString()}`),
      x,
      330,
    );
    scrollBodyTo(body, 120);

    expect(sink.current?.calendar.state.dragPreview).toBeNull();
    releasePointer(x, 330);
    expect(onEventChange).not.toHaveBeenCalled();
  });

  it('スナップ単位に満たないポインタの揺れしかない間のスクロールでは、移動にならない', () => {
    const onEventChange = vi.fn();
    const event: CalendarEvent = {
      id: 'ev-jitter',
      title: '会議',
      start: `${WED}T05:00`,
      end: `${WED}T06:00`,
    };
    const { sink } = renderHarness({ events: [event], callbacks: { onEventChange } });
    const body = mockScrollableBody();
    const x = columnCenterX(WED);

    firePointerDown(
      screen.getByTestId(`event-ev-jitter@${at(`${WED}T05:00`).toISOString()}`),
      x,
      330,
    );
    movePointer(x, 331); // 押した位置から 1px の揺れ（日時は変わらない）
    scrollBodyTo(body, 120);

    expect(sink.current?.calendar.state.dragPreview?.range).toEqual({
      start: at(`${WED}T05:00`),
      end: at(`${WED}T06:00`),
    });
    releasePointer(x, 331);
    expect(onEventChange).not.toHaveBeenCalled();
  });
});
