/**
 * use-day-drag.ts のテスト。
 *
 * テストプロセスは vitest.config.ts により TZ=Asia/Tokyo で実行される。
 * `useCalendar`（React 層の他フック）は別エージェントが並行実装中のため、
 * ここでは `createCalendar` を `useSyncExternalStore` で購読する簡易ハーネスを
 * 用意し、`UseCalendarResult` を自前で構築してテストする。
 */
import { act, fireEvent, render } from '@testing-library/react';
import type { ReactElement, Ref } from 'react';
import { useSyncExternalStore } from 'react';
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from 'vitest';
import { createCalendar } from '../core/calendar';
import { dateFromKey, dateKeyInZone } from '../core/timezone';
import type { CalendarApi, EventOccurrence, EventSegment } from '../core/types';
import type { CalendarInteractionCallbacks, OperationRejection, UseCalendarResult } from './types';
import type { DayDragHandlers } from './use-day-drag';
import { useDayDrag } from './use-day-drag';

// jsdom はこの環境で document.elementFromPoint を実装していない（typeof が 'undefined'）。
// vi.spyOn は既存の関数にしかスパイできないため、既定実装（常に null＝領域外）を
// 一度だけ用意しておく（各テストでは vi.spyOn でこれを上書きし、既存の afterEach で復元される）。
if (typeof document.elementFromPoint !== 'function') {
  document.elementFromPoint = () => null;
}

const TOKYO = 'Asia/Tokyo';
const NOW = new Date('2026-07-15T01:00:00Z');

/** テスト全体で使う日セル（2026-07-06〜2026-07-14）の日付キー。 */
const DAY_KEYS = [
  '2026-07-06',
  '2026-07-07',
  '2026-07-08',
  '2026-07-09',
  '2026-07-10',
  '2026-07-11',
  '2026-07-12',
  '2026-07-13',
  '2026-07-14',
];

/** 各セルの幅（px）。日付キーの配列インデックス × CELL_WIDTH が左端になる。 */
const CELL_WIDTH = 100;

/** 指定インデックスのセル中心の clientX（clientY は固定で 25）。 */
function cellCenterX(index: number): number {
  return index * CELL_WIDTH + CELL_WIDTH / 2;
}

/** 指定した DOM 要素の `getBoundingClientRect` を固定のセル矩形にモックする。 */
function mockCellRect(element: HTMLElement, index: number): void {
  const left = index * CELL_WIDTH;
  vi.spyOn(element, 'getBoundingClientRect').mockReturnValue({
    left,
    right: left + CELL_WIDTH,
    top: 0,
    bottom: 50,
    width: CELL_WIDTH,
    height: 50,
    x: left,
    y: 0,
    toJSON: () => ({}),
  });
}

/**
 * テスト用の時間グリッド日列要素（`data-koyomi="timegrid-day"` /
 * `data-koyomi-date`）を作る。`document.elementFromPoint` のモック戻り値として使う。
 * DOM に接続しなくても `Element#closest` は自身の祖先チェーンだけを辿るため機能する。
 *
 * `rect` は 1px = 1 分に対応する矩形（`top` からの高さ 1440px で 24 時間分）で、
 * `dispatchPointerMove` の `clientY` をそのまま「日内の分」として扱えるようにする。
 */
function makeTimeGridDayElement(
  dateKey: string,
  rect: { top: number; height: number },
): HTMLElement {
  const element = document.createElement('div');
  element.setAttribute('data-koyomi', 'timegrid-day');
  element.setAttribute('data-koyomi-date', dateKey);
  vi.spyOn(element, 'getBoundingClientRect').mockReturnValue({
    left: 0,
    right: CELL_WIDTH,
    top: rect.top,
    bottom: rect.top + rect.height,
    width: CELL_WIDTH,
    height: rect.height,
    x: 0,
    y: rect.top,
    toJSON: () => ({}),
  });
  return element;
}

/** document に pointermove をディスパッチする（jsdom は PointerEvent 未実装のため MouseEvent で代用）。 */
function dispatchPointerMove(clientX: number, clientY = 25): void {
  document.dispatchEvent(new MouseEvent('pointermove', { clientX, clientY, bubbles: true }));
}

/** document に pointerup をディスパッチする。 */
function dispatchPointerUp(clientX: number, clientY = 25): void {
  document.dispatchEvent(new MouseEvent('pointerup', { clientX, clientY, bubbles: true }));
}

/** document に pointercancel をディスパッチする（jsdom は PointerEvent 未実装のため Event で代用）。 */
function dispatchPointerCancel(): void {
  document.dispatchEvent(new Event('pointercancel', { bubbles: true }));
}

/** document に Escape キーの keydown をディスパッチする。 */
function dispatchEscape(): void {
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
}

/** マイクロタスク・タスクキューを 1 巡フラッシュする（非同期の resolveRecurringScope 待ち用）。 */
function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/** テスト用カレンダーを作成する。 */
function makeCalendarApi(options: Parameters<typeof createCalendar>[0]): CalendarApi {
  return createCalendar(options);
}

/**
 * `Ref<HTMLElement>` を `Ref<HTMLDivElement>` として使うためのアダプタ。
 * `getDayCellProps` の `ref` は要素の型をコンポーネント非依存にするため
 * `HTMLElement` で宣言されているが、テストでは `<div>` に割り当てるために
 * コールバック形式であることを前提に橋渡しする（`RefObject` は渡さない）。
 */
function attachDivRef(ref: Ref<HTMLElement>): Ref<HTMLDivElement> {
  return (element: HTMLDivElement | null) => {
    if (typeof ref === 'function') {
      ref(element);
    }
  };
}

/** `useDayDrag` を呼び出し、セル・セグメントを描画するテスト用コンポーネント。 */
function TestGrid(props: {
  api: CalendarApi;
  segments?: readonly EventSegment[];
  callbacks?: CalendarInteractionCallbacks;
  resultRef: { current: DayDragHandlers | null };
  /** 各セグメントの左右端にリサイズハンドルを描画するか。 */
  renderResizeHandles?: boolean;
  /** A キーによる終日 → 時間指定変換の opt-in 設定（週/日ビュー相当の配線）。 */
  keyboardTimedConversion?: { rangeStartMinutes: number };
}): ReactElement {
  const state = useSyncExternalStore(props.api.subscribe, props.api.getState);
  const viewModel = props.api.getViewModel();
  const calendar: UseCalendarResult = { api: props.api, state, viewModel };
  const handlers = useDayDrag({
    calendar,
    ...(props.callbacks !== undefined ? { callbacks: props.callbacks } : {}),
    ...(props.keyboardTimedConversion !== undefined
      ? { keyboardTimedConversion: props.keyboardTimedConversion }
      : {}),
  });
  props.resultRef.current = handlers;

  return (
    <div>
      {DAY_KEYS.map((key) => {
        const cellProps = handlers.getDayCellProps({ date: dateFromKey(key, TOKYO), key });
        return (
          <div
            key={key}
            data-testid={`cell-${key}`}
            {...cellProps}
            ref={attachDivRef(cellProps.ref)}
          />
        );
      })}
      {(props.segments ?? []).map((segment) => {
        const segmentProps = handlers.getSegmentProps(segment);
        return (
          <div
            key={segment.occurrence.key}
            data-testid={`seg-${segment.occurrence.key}`}
            {...segmentProps}
          >
            {props.renderResizeHandles === true && (
              <>
                <div
                  data-testid={`resize-start-${segment.occurrence.key}`}
                  {...handlers.getSegmentResizeHandleProps(segment, 'start')}
                />
                <div
                  data-testid={`resize-end-${segment.occurrence.key}`}
                  {...handlers.getSegmentResizeHandleProps(segment, 'end')}
                />
              </>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** レンダー後、全セルの矩形をインデックス順に固定する。 */
function setupCellRects(container: HTMLElement): void {
  DAY_KEYS.forEach((key, index) => {
    const element = container.querySelector(`[data-testid="cell-${key}"]`);
    if (element instanceof HTMLElement) {
      mockCellRect(element, index);
    }
  });
}

/** `EventSegment` を組み立てる（レイアウト情報はテストでは意味を持たないダミー値）。 */
function makeSegment(occurrence: EventOccurrence): EventSegment {
  return {
    occurrence,
    startCol: 0,
    span: 1,
    lane: 0,
    continuesBefore: false,
    continuesAfter: false,
    hidden: false,
  };
}

/**
 * 更新後の `start`/`end` が、タイムゾーンに依存しない日付キー文字列として
 * 期待値と一致することを確認する。
 */
function expectDateKey(value: Date | string | undefined, expectedKey: string): void {
  expect(value).toBe(expectedKey);
}

const WIDE_RANGE = {
  start: dateFromKey('2026-07-01', TOKYO),
  end: dateFromKey('2026-08-01', TOKYO),
};

/**
 * キーボード削除後のフォーカス管理を検証するためのテスト用コンポーネント。
 * `TestGrid` と異なり `segments` を固定 props にせず `api.getOccurrences` から
 * 毎レンダー再計算する（削除後に DOM から要素が実際に消えることを検証するため）。
 * 本番の月ビュー（`month-view-parts.tsx`）と同じく、各セグメントはその開始日の
 * 日セルの子として描画し、ルート要素・日セルには本番相当の `data-koyomi` 属性
 * （`"month"` / `"month-day"`）を付与する。
 */
function FocusManagementTestGrid(props: {
  api: CalendarApi;
  callbacks?: CalendarInteractionCallbacks;
}): ReactElement {
  const state = useSyncExternalStore(props.api.subscribe, props.api.getState);
  const viewModel = props.api.getViewModel();
  const calendar: UseCalendarResult = { api: props.api, state, viewModel };
  const handlers = useDayDrag(
    props.callbacks === undefined ? { calendar } : { calendar, callbacks: props.callbacks },
  );

  const segmentsByDayKey = new Map<string, EventSegment[]>();
  for (const occurrence of props.api
    .getOccurrences(WIDE_RANGE)
    .slice()
    .sort((a, b) => a.start.getTime() - b.start.getTime())) {
    const dayKey = dateKeyInZone(occurrence.start, TOKYO);
    const list = segmentsByDayKey.get(dayKey) ?? [];
    list.push(makeSegment(occurrence));
    segmentsByDayKey.set(dayKey, list);
  }

  return (
    <div data-koyomi="month">
      {DAY_KEYS.map((key) => {
        const cellProps = handlers.getDayCellProps({ date: dateFromKey(key, TOKYO), key });
        return (
          <div
            key={key}
            data-testid={`cell-${key}`}
            data-koyomi="month-day"
            {...cellProps}
            ref={attachDivRef(cellProps.ref)}
          >
            {(segmentsByDayKey.get(key) ?? []).map((segment) => (
              <div
                key={segment.occurrence.key}
                data-testid={`seg-${segment.occurrence.key}`}
                {...handlers.getSegmentProps(segment)}
              />
            ))}
          </div>
        );
      })}
    </div>
  );
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('useDayDrag - セルのドラッグによる範囲選択', () => {
  it('7/10 セルから 7/12 セルへドラッグすると、7/10 0:00〜7/13 0:00 の範囲で onSelectRange が呼ばれる', () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const onSelectRange = vi.fn();
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid api={api} callbacks={{ onSelectRange }} resultRef={resultRef} />,
    );
    setupCellRects(container);

    const cell710 = container.querySelector('[data-testid="cell-2026-07-10"]');
    expect(cell710).toBeInstanceOf(HTMLElement);
    if (!(cell710 instanceof HTMLElement)) {
      throw new Error('セル要素が見つかりません');
    }

    act(() => {
      cell710.dispatchEvent(
        new MouseEvent('pointerdown', {
          clientX: cellCenterX(4),
          clientY: 25,
          button: 0,
          bubbles: true,
        }),
      );
    });
    act(() => {
      dispatchPointerMove(cellCenterX(6));
    });

    // ドラッグ中は previewRange / isDragging に反映される
    expect(resultRef.current?.isDragging).toBe(true);
    expect(resultRef.current?.previewRange?.start.getTime()).toBe(
      dateFromKey('2026-07-10', TOKYO).getTime(),
    );
    expect(resultRef.current?.previewRange?.end.getTime()).toBe(
      dateFromKey('2026-07-13', TOKYO).getTime(),
    );

    act(() => {
      dispatchPointerUp(cellCenterX(6));
    });

    expect(onSelectRange).toHaveBeenCalledTimes(1);
    const selection = onSelectRange.mock.calls[0]?.[0];
    expect(selection?.allDay).toBe(true);
    expect(selection?.range.start.getTime()).toBe(dateFromKey('2026-07-10', TOKYO).getTime());
    expect(selection?.range.end.getTime()).toBe(dateFromKey('2026-07-13', TOKYO).getTime());

    // ドラッグ終了後は previewRange / isDragging がリセットされる
    expect(resultRef.current?.isDragging).toBe(false);
    expect(resultRef.current?.previewRange).toBeNull();
  });

  it('最後の pointermove と異なる座標で pointerup した場合、pointerup の座標の日付で確定する', () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const onSelectRange = vi.fn();
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid api={api} callbacks={{ onSelectRange }} resultRef={resultRef} />,
    );
    setupCellRects(container);

    const cell710 = container.querySelector('[data-testid="cell-2026-07-10"]');
    if (!(cell710 instanceof HTMLElement)) {
      throw new Error('セル要素が見つかりません');
    }

    act(() => {
      cell710.dispatchEvent(
        new MouseEvent('pointerdown', {
          clientX: cellCenterX(4), // 7/10
          clientY: 25,
          button: 0,
          bubbles: true,
        }),
      );
    });
    act(() => {
      dispatchPointerMove(cellCenterX(6)); // 7/12 相当（プレビューはここまで進む）
    });
    expect(resultRef.current?.previewRange?.end.getTime()).toBe(
      dateFromKey('2026-07-13', TOKYO).getTime(),
    );

    // 直前の pointermove（7/12）とは異なる座標（7/14）で pointerup する。
    // pointermove の間引き・coalescing 等で最後の pointermove がこの位置を
    // 反映しない場合でも、pointerup 自身の座標で確定しなければならない。
    act(() => {
      dispatchPointerUp(cellCenterX(8));
    });

    expect(onSelectRange).toHaveBeenCalledTimes(1);
    const selection = onSelectRange.mock.calls[0]?.[0];
    expect(selection?.range.start.getTime()).toBe(dateFromKey('2026-07-10', TOKYO).getTime());
    expect(selection?.range.end.getTime()).toBe(dateFromKey('2026-07-15', TOKYO).getTime());
  });

  it('非左クリック（button !== 0）ではセル選択もセグメント移動も開始されない', () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const onSelectRange = vi.fn();
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid api={api} callbacks={{ onSelectRange }} resultRef={resultRef} />,
    );
    setupCellRects(container);

    const cell710 = container.querySelector('[data-testid="cell-2026-07-10"]');
    if (!(cell710 instanceof HTMLElement)) {
      throw new Error('セル要素が見つかりません');
    }

    act(() => {
      cell710.dispatchEvent(
        new MouseEvent('pointerdown', {
          clientX: cellCenterX(4),
          clientY: 25,
          button: 2,
          bubbles: true,
        }),
      );
    });
    act(() => {
      dispatchPointerMove(cellCenterX(6));
    });

    expect(resultRef.current?.isDragging).toBe(false);
    expect(resultRef.current?.previewRange).toBeNull();

    act(() => {
      dispatchPointerUp(cellCenterX(6));
    });
    expect(onSelectRange).not.toHaveBeenCalled();
  });

  it('反転ドラッグ（7/12 → 7/10）でも同じ範囲になる', () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const onSelectRange = vi.fn();
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid api={api} callbacks={{ onSelectRange }} resultRef={resultRef} />,
    );
    setupCellRects(container);

    const cell712 = container.querySelector('[data-testid="cell-2026-07-12"]');
    if (!(cell712 instanceof HTMLElement)) {
      throw new Error('セル要素が見つかりません');
    }

    act(() => {
      cell712.dispatchEvent(
        new MouseEvent('pointerdown', {
          clientX: cellCenterX(6),
          clientY: 25,
          button: 0,
          bubbles: true,
        }),
      );
    });
    act(() => {
      dispatchPointerMove(cellCenterX(4));
    });
    act(() => {
      dispatchPointerUp(cellCenterX(4));
    });

    expect(onSelectRange).toHaveBeenCalledTimes(1);
    const selection = onSelectRange.mock.calls[0]?.[0];
    expect(selection?.range.start.getTime()).toBe(dateFromKey('2026-07-10', TOKYO).getTime());
    expect(selection?.range.end.getTime()).toBe(dateFromKey('2026-07-13', TOKYO).getTime());
  });

  it('ドラッグせずクリックした場合は 1 日分の範囲になる', () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const onSelectRange = vi.fn();
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid api={api} callbacks={{ onSelectRange }} resultRef={resultRef} />,
    );
    setupCellRects(container);

    const cell709 = container.querySelector('[data-testid="cell-2026-07-09"]');
    if (!(cell709 instanceof HTMLElement)) {
      throw new Error('セル要素が見つかりません');
    }

    act(() => {
      cell709.dispatchEvent(
        new MouseEvent('pointerdown', {
          clientX: cellCenterX(3),
          clientY: 25,
          button: 0,
          bubbles: true,
        }),
      );
    });
    act(() => {
      dispatchPointerUp(cellCenterX(3));
    });

    expect(onSelectRange).toHaveBeenCalledTimes(1);
    const selection = onSelectRange.mock.calls[0]?.[0];
    expect(selection?.allDay).toBe(true);
    expect(selection?.range.start.getTime()).toBe(dateFromKey('2026-07-09', TOKYO).getTime());
    expect(selection?.range.end.getTime()).toBe(dateFromKey('2026-07-10', TOKYO).getTime());
  });

  it('コールバック省略時は allDay イベントが既定タイトルで即時作成される', () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(<TestGrid api={api} resultRef={resultRef} />);
    setupCellRects(container);

    const cell708 = container.querySelector('[data-testid="cell-2026-07-08"]');
    if (!(cell708 instanceof HTMLElement)) {
      throw new Error('セル要素が見つかりません');
    }

    act(() => {
      cell708.dispatchEvent(
        new MouseEvent('pointerdown', {
          clientX: cellCenterX(2),
          clientY: 25,
          button: 0,
          bubbles: true,
        }),
      );
    });
    act(() => {
      dispatchPointerUp(cellCenterX(2));
    });

    const events = api.getEvents();
    expect(events).toHaveLength(1);
    expect(events[0]?.title).toBe('(タイトルなし)');
    expect(events[0]?.allDay).toBe(true);
  });

  it('onSelectRange 省略時は onEventCreate が作成イベント・changes・selection 付きで呼ばれる', () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const onEventCreate = vi.fn();
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid api={api} callbacks={{ onEventCreate }} resultRef={resultRef} />,
    );
    setupCellRects(container);

    const cell708 = container.querySelector('[data-testid="cell-2026-07-08"]');
    if (!(cell708 instanceof HTMLElement)) {
      throw new Error('セル要素が見つかりません');
    }

    act(() => {
      cell708.dispatchEvent(
        new MouseEvent('pointerdown', {
          clientX: cellCenterX(2),
          clientY: 25,
          button: 0,
          bubbles: true,
        }),
      );
    });
    act(() => {
      dispatchPointerUp(cellCenterX(2));
    });

    const events = api.getEvents();
    expect(events).toHaveLength(1);
    expect(onEventCreate).toHaveBeenCalledWith({
      event: events[0],
      changes: [{ after: events[0], index: 0 }],
      selection: {
        range: { start: dateFromKey('2026-07-08', TOKYO), end: dateFromKey('2026-07-09', TOKYO) },
        allDay: true,
      },
    });
  });

  it('onSelectRange 指定時は onEventCreate が呼ばれない（既定即時作成自体が行われないため）', () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const onSelectRange = vi.fn();
    const onEventCreate = vi.fn();
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid api={api} callbacks={{ onSelectRange, onEventCreate }} resultRef={resultRef} />,
    );
    setupCellRects(container);

    const cell708 = container.querySelector('[data-testid="cell-2026-07-08"]');
    if (!(cell708 instanceof HTMLElement)) {
      throw new Error('セル要素が見つかりません');
    }

    act(() => {
      cell708.dispatchEvent(
        new MouseEvent('pointerdown', {
          clientX: cellCenterX(2),
          clientY: 25,
          button: 0,
          bubbles: true,
        }),
      );
    });
    act(() => {
      dispatchPointerUp(cellCenterX(2));
    });

    expect(onSelectRange).toHaveBeenCalledTimes(1);
    expect(onEventCreate).not.toHaveBeenCalled();
  });
});

describe('useDayDrag - セグメントのドラッグによる移動', () => {
  it('2 日間の終日イベントを +2 日ドラッグすると、期間を維持したまま開始・終了が 2 日ずれる', () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const created = api.createEvent({
      title: '出張',
      start: '2026-07-08',
      end: '2026-07-10',
      allDay: true,
    });
    const occurrence = api.getOccurrences(WIDE_RANGE).find((occ) => occ.eventId === created.id);
    if (occurrence === undefined) {
      throw new Error('オカレンスが見つかりません');
    }

    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid api={api} segments={[makeSegment(occurrence)]} resultRef={resultRef} />,
    );
    setupCellRects(container);

    const segment = container.querySelector(`[data-testid="seg-${occurrence.key}"]`);
    if (!(segment instanceof HTMLElement)) {
      throw new Error('セグメント要素が見つかりません');
    }

    act(() => {
      segment.dispatchEvent(
        new MouseEvent('pointerdown', {
          clientX: cellCenterX(2), // 7/8
          clientY: 25,
          button: 0,
          bubbles: true,
        }),
      );
    });
    act(() => {
      dispatchPointerMove(cellCenterX(4)); // 7/10（+2日）
    });
    act(() => {
      dispatchPointerUp(cellCenterX(4));
    });

    // 終日イベントの移動はタイムゾーンに依存しない日付キー文字列で書き込まれる
    const updated = api.getEvents().find((event) => event.id === created.id);
    expect(updated?.start).toBe('2026-07-10');
    expect(updated?.end).toBe('2026-07-12');
  });

  it('最後の pointermove と異なる座標で pointerup した場合、pointerup の座標の日付で確定する（セグメント移動）', () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const created = api.createEvent({
      title: '出張',
      start: '2026-07-08',
      end: '2026-07-10',
      allDay: true,
    });
    const occurrence = api.getOccurrences(WIDE_RANGE).find((occ) => occ.eventId === created.id);
    if (occurrence === undefined) {
      throw new Error('オカレンスが見つかりません');
    }

    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid api={api} segments={[makeSegment(occurrence)]} resultRef={resultRef} />,
    );
    setupCellRects(container);

    const segment = container.querySelector(`[data-testid="seg-${occurrence.key}"]`);
    if (!(segment instanceof HTMLElement)) {
      throw new Error('セグメント要素が見つかりません');
    }

    act(() => {
      segment.dispatchEvent(
        new MouseEvent('pointerdown', {
          clientX: cellCenterX(2), // 7/8
          clientY: 25,
          button: 0,
          bubbles: true,
        }),
      );
    });
    act(() => {
      dispatchPointerMove(cellCenterX(4)); // 7/10（+2日、プレビューはここまで進む）
    });
    // 直前の pointermove（+2日）とは異なる座標（+3日 = 7/11）で pointerup する
    act(() => {
      dispatchPointerUp(cellCenterX(5));
    });

    const updated = api.getEvents().find((event) => event.id === created.id);
    // 直前の pointermove（+2日 = 7/10）ではなく、pointerup 自身の座標（+3日 = 7/11）で確定する。
    // 終日イベントの移動はタイムゾーンに依存しない日付キー文字列で書き込まれる
    expect(updated?.start).toBe('2026-07-11');
    expect(updated?.end).toBe('2026-07-13');
  });

  it('timeZone を持つ終日イベントの移動も、表示タイムゾーン上の意図した日付に確定する', () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    // 外部同期などで timeZone が付いた終日イベント。終日の日付はタイムゾーンに依存しない
    const created = api.createEvent({
      title: '出張',
      start: '2026-07-08',
      end: '2026-07-10',
      allDay: true,
      timeZone: 'America/New_York',
    });
    const occurrence = api.getOccurrences(WIDE_RANGE).find((occ) => occ.eventId === created.id);
    if (occurrence === undefined) {
      throw new Error('オカレンスが見つかりません');
    }

    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid api={api} segments={[makeSegment(occurrence)]} resultRef={resultRef} />,
    );
    setupCellRects(container);

    const segment = container.querySelector(`[data-testid="seg-${occurrence.key}"]`);
    if (!(segment instanceof HTMLElement)) {
      throw new Error('セグメント要素が見つかりません');
    }

    act(() => {
      segment.dispatchEvent(
        new MouseEvent('pointerdown', {
          clientX: cellCenterX(2),
          clientY: 25,
          button: 0,
          bubbles: true,
        }),
      );
    });
    act(() => {
      dispatchPointerMove(cellCenterX(4)); // +2日
    });
    act(() => {
      dispatchPointerUp(cellCenterX(4));
    });

    // 表示 TZ（東京）の絶対時刻でパッチすると NY 解釈で 1 日ずれるため、日付キーで書き込む
    const updated = api.getEvents().find((event) => event.id === created.id);
    expect(updated?.start).toBe('2026-07-10');
    expect(updated?.end).toBe('2026-07-12');
    const moved = api.getOccurrences(WIDE_RANGE).find((occ) => occ.eventId === created.id);
    expect(moved?.start.getTime()).toBe(dateFromKey('2026-07-10', TOKYO).getTime());
  });

  it('時間指定イベント（span 1 セグメント）の日移動では現地時刻が維持される', () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const created = api.createEvent({
      title: 'MTG',
      start: '2026-07-08T09:00',
      end: '2026-07-08T10:30',
    });
    const occurrence = api.getOccurrences(WIDE_RANGE).find((occ) => occ.eventId === created.id);
    if (occurrence === undefined) {
      throw new Error('オカレンスが見つかりません');
    }

    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid api={api} segments={[makeSegment(occurrence)]} resultRef={resultRef} />,
    );
    setupCellRects(container);

    const segment = container.querySelector(`[data-testid="seg-${occurrence.key}"]`);
    if (!(segment instanceof HTMLElement)) {
      throw new Error('セグメント要素が見つかりません');
    }

    act(() => {
      segment.dispatchEvent(
        new MouseEvent('pointerdown', {
          clientX: cellCenterX(2), // 7/8
          clientY: 25,
          button: 0,
          bubbles: true,
        }),
      );
    });
    act(() => {
      dispatchPointerMove(cellCenterX(4)); // 7/10（+2日）
    });
    act(() => {
      dispatchPointerUp(cellCenterX(4));
    });

    const updated = api.getEvents().find((event) => event.id === created.id);
    const start = updated?.start;
    const end = updated?.end;
    if (!(start instanceof Date) || !(end instanceof Date)) {
      throw new Error('更新後の start/end が Date ではありません');
    }
    // 現地時刻（09:00 / 10:30）を維持したまま日付だけ 7/10 にずれる
    expect(start.getTime()).toBe(
      new Date(occurrence.start.getTime() + 2 * 24 * 60 * 60 * 1000).getTime(),
    );
    expect(end.getTime()).toBe(
      new Date(occurrence.end.getTime() + 2 * 24 * 60 * 60 * 1000).getTime(),
    );
  });

  it('繰り返しセグメントの移動では resolveRecurringScope が呼ばれ、解決したスコープで更新される', async () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const created = api.createEvent({
      title: '朝会',
      start: '2026-07-08T09:00',
      rrule: 'FREQ=DAILY;COUNT=5',
    });
    const occurrence = api
      .getOccurrences(WIDE_RANGE)
      .find(
        (occ) => occ.eventId === created.id && occ.originalStart.getTime() === occ.start.getTime(),
      );
    if (occurrence === undefined) {
      throw new Error('オカレンスが見つかりません');
    }
    expect(occurrence.isRecurring).toBe(true);

    const resolveRecurringScope = vi.fn().mockResolvedValue('this');
    const onEventChange = vi.fn();
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid
        api={api}
        segments={[makeSegment(occurrence)]}
        callbacks={{ resolveRecurringScope, onEventChange }}
        resultRef={resultRef}
      />,
    );
    setupCellRects(container);

    const segment = container.querySelector(`[data-testid="seg-${occurrence.key}"]`);
    if (!(segment instanceof HTMLElement)) {
      throw new Error('セグメント要素が見つかりません');
    }

    act(() => {
      segment.dispatchEvent(
        new MouseEvent('pointerdown', {
          clientX: cellCenterX(2), // 7/8
          clientY: 25,
          button: 0,
          bubbles: true,
        }),
      );
    });
    act(() => {
      dispatchPointerMove(cellCenterX(3)); // 7/9（+1日）
    });
    await act(async () => {
      dispatchPointerUp(cellCenterX(3));
      await flush();
    });

    expect(resolveRecurringScope).toHaveBeenCalledWith(occurrence, 'move');
    // scope: 'this' はオーバーライドイベントを新規作成する
    const overrides = api.getEvents().filter((event) => event.recurringEventId === created.id);
    expect(overrides).toHaveLength(1);
    expect(onEventChange).toHaveBeenCalledTimes(1);
    const change = onEventChange.mock.calls[0]?.[0];
    expect(change?.scope).toBe('this');
  });

  it('resolveRecurringScope が null を返すとキャンセルされ、イベントは変更されない', async () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const created = api.createEvent({
      title: '朝会',
      start: '2026-07-08T09:00',
      rrule: 'FREQ=DAILY;COUNT=5',
    });
    const occurrence = api
      .getOccurrences(WIDE_RANGE)
      .find(
        (occ) => occ.eventId === created.id && occ.originalStart.getTime() === occ.start.getTime(),
      );
    if (occurrence === undefined) {
      throw new Error('オカレンスが見つかりません');
    }

    const resolveRecurringScope = vi.fn().mockResolvedValue(null);
    const onEventChange = vi.fn();
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid
        api={api}
        segments={[makeSegment(occurrence)]}
        callbacks={{ resolveRecurringScope, onEventChange }}
        resultRef={resultRef}
      />,
    );
    setupCellRects(container);

    const segment = container.querySelector(`[data-testid="seg-${occurrence.key}"]`);
    if (!(segment instanceof HTMLElement)) {
      throw new Error('セグメント要素が見つかりません');
    }

    const eventsBefore = api.getEvents();

    act(() => {
      segment.dispatchEvent(
        new MouseEvent('pointerdown', {
          clientX: cellCenterX(2),
          clientY: 25,
          button: 0,
          bubbles: true,
        }),
      );
    });
    act(() => {
      dispatchPointerMove(cellCenterX(3));
    });
    await act(async () => {
      dispatchPointerUp(cellCenterX(3));
      await flush();
    });

    expect(resolveRecurringScope).toHaveBeenCalledTimes(1);
    expect(api.getEvents()).toEqual(eventsBefore);
    expect(onEventChange).not.toHaveBeenCalled();
  });
});

describe('useDayDrag - ドラッグプレビューの allDay フラグ', () => {
  it('時間指定・複数日にまたがるセグメントの移動中は、dragPreview.allDay が true になる（帯としての見た目のフラグであり occurrence.allDay とは独立）', () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const created = api.createEvent({
      title: '夜間出張',
      start: '2026-07-08T22:00',
      end: '2026-07-10T02:00',
    });
    const occurrence = api.getOccurrences(WIDE_RANGE).find((occ) => occ.eventId === created.id);
    if (occurrence === undefined) {
      throw new Error('オカレンスが見つかりません');
    }
    // 前提: 時間指定イベントなので occurrence.allDay は false
    expect(occurrence.allDay).toBe(false);

    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid api={api} segments={[makeSegment(occurrence)]} resultRef={resultRef} />,
    );
    setupCellRects(container);

    const segment = container.querySelector(`[data-testid="seg-${occurrence.key}"]`);
    if (!(segment instanceof HTMLElement)) {
      throw new Error('セグメント要素が見つかりません');
    }

    act(() => {
      segment.dispatchEvent(
        new MouseEvent('pointerdown', {
          clientX: cellCenterX(2), // 7/8
          clientY: 25,
          button: 0,
          bubbles: true,
        }),
      );
    });
    act(() => {
      dispatchPointerMove(cellCenterX(4)); // 7/10（+2日）
    });

    expect(api.getState().dragPreview?.allDay).toBe(true);

    act(() => {
      dispatchPointerUp(cellCenterX(4));
    });
  });
});

describe('useDayDrag - セグメントのクリックと onEventClick', () => {
  it('ドラッグせずクリックした場合は onEventClick が呼ばれる', () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const created = api.createEvent({
      title: '出張',
      start: '2026-07-08',
      end: '2026-07-10',
      allDay: true,
    });
    const occurrence = api.getOccurrences(WIDE_RANGE).find((occ) => occ.eventId === created.id);
    if (occurrence === undefined) {
      throw new Error('オカレンスが見つかりません');
    }

    const onEventClick = vi.fn();
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid
        api={api}
        segments={[makeSegment(occurrence)]}
        callbacks={{ onEventClick }}
        resultRef={resultRef}
      />,
    );
    setupCellRects(container);

    const segment = container.querySelector(`[data-testid="seg-${occurrence.key}"]`);
    if (!(segment instanceof HTMLElement)) {
      throw new Error('セグメント要素が見つかりません');
    }

    act(() => {
      segment.dispatchEvent(
        new MouseEvent('pointerdown', {
          clientX: cellCenterX(2),
          clientY: 25,
          button: 0,
          bubbles: true,
        }),
      );
    });
    act(() => {
      dispatchPointerUp(cellCenterX(2));
    });
    act(() => {
      segment.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    expect(onEventClick).toHaveBeenCalledTimes(1);
    expect(onEventClick.mock.calls[0]?.[0]).toBe(occurrence);
  });

  it('セグメントのドラッグ移動が確定した直後の click では onEventClick が発火しない（ブラウザの pointerup 後の自動 click を抑制）', () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const created = api.createEvent({
      title: '出張',
      start: '2026-07-08',
      end: '2026-07-10',
      allDay: true,
    });
    const occurrence = api.getOccurrences(WIDE_RANGE).find((occ) => occ.eventId === created.id);
    if (occurrence === undefined) {
      throw new Error('オカレンスが見つかりません');
    }

    const onEventClick = vi.fn();
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid
        api={api}
        segments={[makeSegment(occurrence)]}
        callbacks={{ onEventClick }}
        resultRef={resultRef}
      />,
    );
    setupCellRects(container);

    const segment = container.querySelector(`[data-testid="seg-${occurrence.key}"]`);
    if (!(segment instanceof HTMLElement)) {
      throw new Error('セグメント要素が見つかりません');
    }

    act(() => {
      segment.dispatchEvent(
        new MouseEvent('pointerdown', {
          clientX: cellCenterX(2), // 7/8
          clientY: 25,
          button: 0,
          bubbles: true,
        }),
      );
    });
    act(() => {
      dispatchPointerMove(cellCenterX(4)); // 7/10（+2日、実際に移動）
    });
    act(() => {
      dispatchPointerUp(cellCenterX(4));
    });
    // ブラウザは pointerup 直後に click を自動発火する（jsdom では手動で再現する）
    act(() => {
      segment.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    expect(onEventClick).not.toHaveBeenCalled();

    // 抑制は 1 回限り。次のクリックは通常どおり発火する
    act(() => {
      segment.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(onEventClick).toHaveBeenCalledTimes(1);
  });

  it('同じセル内での微小なポインタ移動（開始日と同じ日）はドラッグ移動として確定されず、続く click で onEventClick が呼ばれる', () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const created = api.createEvent({
      title: '出張',
      start: '2026-07-08',
      end: '2026-07-10',
      allDay: true,
    });
    const occurrence = api.getOccurrences(WIDE_RANGE).find((occ) => occ.eventId === created.id);
    if (occurrence === undefined) {
      throw new Error('オカレンスが見つかりません');
    }

    const onEventClick = vi.fn();
    const onEventChange = vi.fn();
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid
        api={api}
        segments={[makeSegment(occurrence)]}
        callbacks={{ onEventClick, onEventChange }}
        resultRef={resultRef}
      />,
    );
    setupCellRects(container);

    const segment = container.querySelector(`[data-testid="seg-${occurrence.key}"]`);
    if (!(segment instanceof HTMLElement)) {
      throw new Error('セグメント要素が見つかりません');
    }

    act(() => {
      segment.dispatchEvent(
        new MouseEvent('pointerdown', {
          clientX: cellCenterX(2), // 7/8 のセル中心
          clientY: 25,
          button: 0,
          bubbles: true,
        }),
      );
    });
    act(() => {
      // 同じセル（7/8）内での小さな揺れ。日は変わらない
      dispatchPointerMove(cellCenterX(2) + 5);
    });
    act(() => {
      dispatchPointerUp(cellCenterX(2) + 5);
    });
    act(() => {
      segment.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    // 開始日と同じ日にとどまっているため「移動」扱いにならず、イベント変更は起きない
    expect(onEventChange).not.toHaveBeenCalled();
    const updated = api.getEvents().find((event) => event.id === created.id);
    expect(updated?.start).toBe('2026-07-08');
    // クリックとして扱われ onEventClick が呼ばれる
    expect(onEventClick).toHaveBeenCalledTimes(1);
  });
});

describe('useDayDrag - 追加通知（onEventDoubleClick / onEventContextMenu / onEventHover / onEventHoverEnd）', () => {
  /** 通知系テスト用に、終日イベント 1 件のセグメントを描画するハーネスを作る。 */
  function renderNotifyHarness(callbacks: CalendarInteractionCallbacks): {
    segmentEl: HTMLElement;
    resultRef: { current: DayDragHandlers | null };
  } {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const created = api.createEvent({
      title: '出張',
      start: '2026-07-08',
      end: '2026-07-10',
      allDay: true,
    });
    const occurrence = api.getOccurrences(WIDE_RANGE).find((occ) => occ.eventId === created.id);
    if (occurrence === undefined) {
      throw new Error('オカレンスが見つかりません');
    }
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid
        api={api}
        segments={[makeSegment(occurrence)]}
        callbacks={callbacks}
        resultRef={resultRef}
      />,
    );
    setupCellRects(container);
    const segmentEl = container.querySelector(`[data-testid="seg-${occurrence.key}"]`);
    if (!(segmentEl instanceof HTMLElement)) {
      throw new Error('セグメント要素が見つかりません');
    }
    return { segmentEl, resultRef };
  }

  it('ダブルクリックで onEventDoubleClick がオカレンスと nativeEvent を受け取る', () => {
    const onEventDoubleClick = vi.fn();
    const { segmentEl } = renderNotifyHarness({ onEventDoubleClick });

    fireEvent.dblClick(segmentEl);

    expect(onEventDoubleClick).toHaveBeenCalledTimes(1);
    expect(onEventDoubleClick.mock.calls[0]?.[0]?.event.title).toBe('出張');
    expect(onEventDoubleClick.mock.calls[0]?.[1]).toBeInstanceOf(MouseEvent);
  });

  it('コンテキストメニュー操作で onEventContextMenu が呼ばれ、ライブラリは preventDefault しない', () => {
    const onEventContextMenu = vi.fn();
    const { segmentEl } = renderNotifyHarness({ onEventContextMenu });

    const contextMenuEvent = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    const preventDefaultSpy = vi.spyOn(contextMenuEvent, 'preventDefault');
    fireEvent(segmentEl, contextMenuEvent);

    expect(onEventContextMenu).toHaveBeenCalledTimes(1);
    expect(preventDefaultSpy).not.toHaveBeenCalled();
  });

  it('pointerover/pointerout（外部要素からの出入り）で onEventHover / onEventHoverEnd が呼ばれる', () => {
    const onEventHover = vi.fn();
    const onEventHoverEnd = vi.fn();
    const { segmentEl } = renderNotifyHarness({ onEventHover, onEventHoverEnd });
    const outside = document.createElement('div');
    document.body.appendChild(outside);

    fireEvent(segmentEl, new MouseEvent('pointerover', { bubbles: true, relatedTarget: outside }));
    expect(onEventHover).toHaveBeenCalledTimes(1);

    fireEvent(segmentEl, new MouseEvent('pointerout', { bubbles: true, relatedTarget: outside }));
    expect(onEventHoverEnd).toHaveBeenCalledTimes(1);
  });

  it('コールバック未指定時は getSegmentProps() のキー集合が従来と完全一致する（追加通知系のキーを含まない）', () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const created = api.createEvent({
      title: '出張',
      start: '2026-07-08',
      end: '2026-07-10',
      allDay: true,
    });
    const occurrence = api.getOccurrences(WIDE_RANGE).find((occ) => occ.eventId === created.id);
    if (occurrence === undefined) {
      throw new Error('オカレンスが見つかりません');
    }
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    render(<TestGrid api={api} segments={[makeSegment(occurrence)]} resultRef={resultRef} />);
    if (resultRef.current === null) {
      throw new Error('handlers が設定されていません');
    }
    const props = resultRef.current.getSegmentProps(makeSegment(occurrence));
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
     * 帯セグメントの props を組み立て、`replaceCallbacks` はコールバックを差し替えて
     * 再レンダーする。
     */
    function setup(initial: CalendarInteractionCallbacks): {
      buildProps: () => ReturnType<DayDragHandlers['getSegmentProps']>;
      replaceCallbacks: (next: CalendarInteractionCallbacks) => void;
    } {
      const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
      const created = api.createEvent({
        title: '出張',
        start: '2026-07-08',
        end: '2026-07-10',
        allDay: true,
      });
      const occurrence = api.getOccurrences(WIDE_RANGE).find((occ) => occ.eventId === created.id);
      if (occurrence === undefined) {
        throw new Error('オカレンスが見つかりません');
      }
      const segment = makeSegment(occurrence);
      const resultRef: { current: DayDragHandlers | null } = { current: null };
      const view = render(<TestGrid api={api} callbacks={initial} resultRef={resultRef} />);
      return {
        buildProps: () => {
          if (resultRef.current === null) {
            throw new Error('handlers が設定されていません');
          }
          return resultRef.current.getSegmentProps(segment);
        },
        replaceCallbacks: (next) => {
          view.rerender(<TestGrid api={api} callbacks={next} resultRef={resultRef} />);
        },
      };
    }

    /**
     * 組み立て済みの props をそのまま付けた要素を描画し、dblclick / contextmenu /
     * pointerenter / pointerleave を 1 回ずつ起こす。props を組み立て直さずに使い続ける
     * 要素（メモ化された予定要素）に相当する。
     */
    function fireAllNotificationsWith(props: ReturnType<DayDragHandlers['getSegmentProps']>): void {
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

describe('useDayDrag - editable: false / Escape / previewRange / アンマウント', () => {
  it('editable: false のイベントはドラッグを開始しない', () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const created = api.createEvent({
      title: '固定予定',
      start: '2026-07-08',
      end: '2026-07-10',
      allDay: true,
      editable: false,
    });
    const occurrence = api.getOccurrences(WIDE_RANGE).find((occ) => occ.eventId === created.id);
    if (occurrence === undefined) {
      throw new Error('オカレンスが見つかりません');
    }

    const onEventChange = vi.fn();
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid
        api={api}
        segments={[makeSegment(occurrence)]}
        callbacks={{ onEventChange }}
        resultRef={resultRef}
      />,
    );
    setupCellRects(container);

    const segment = container.querySelector(`[data-testid="seg-${occurrence.key}"]`);
    if (!(segment instanceof HTMLElement)) {
      throw new Error('セグメント要素が見つかりません');
    }

    act(() => {
      segment.dispatchEvent(
        new MouseEvent('pointerdown', {
          clientX: cellCenterX(2),
          clientY: 25,
          button: 0,
          bubbles: true,
        }),
      );
    });
    act(() => {
      dispatchPointerMove(cellCenterX(4));
    });

    expect(resultRef.current?.isDragging).toBe(false);
    expect(resultRef.current?.previewRange).toBeNull();

    act(() => {
      dispatchPointerUp(cellCenterX(4));
    });

    const updated = api.getEvents().find((event) => event.id === created.id);
    expect(updated?.start).toBe('2026-07-08');
    expect(onEventChange).not.toHaveBeenCalled();
  });

  it('ドラッグ中に Escape を押すとキャンセルされ、イベントは作成されない', () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const onSelectRange = vi.fn();
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid api={api} callbacks={{ onSelectRange }} resultRef={resultRef} />,
    );
    setupCellRects(container);

    const cell708 = container.querySelector('[data-testid="cell-2026-07-08"]');
    if (!(cell708 instanceof HTMLElement)) {
      throw new Error('セル要素が見つかりません');
    }

    act(() => {
      cell708.dispatchEvent(
        new MouseEvent('pointerdown', {
          clientX: cellCenterX(2),
          clientY: 25,
          button: 0,
          bubbles: true,
        }),
      );
    });
    act(() => {
      dispatchPointerMove(cellCenterX(4));
    });
    expect(resultRef.current?.isDragging).toBe(true);

    act(() => {
      dispatchEscape();
    });
    expect(resultRef.current?.isDragging).toBe(false);
    expect(resultRef.current?.previewRange).toBeNull();

    act(() => {
      dispatchPointerUp(cellCenterX(4));
    });

    expect(onSelectRange).not.toHaveBeenCalled();
    expect(api.getEvents()).toHaveLength(0);
  });

  it('previewRange と isDragging は、ドラッグ開始前・中・終了後で正しく変化する', () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(<TestGrid api={api} resultRef={resultRef} />);
    setupCellRects(container);

    expect(resultRef.current?.isDragging).toBe(false);
    expect(resultRef.current?.previewRange).toBeNull();

    const cell708 = container.querySelector('[data-testid="cell-2026-07-08"]');
    if (!(cell708 instanceof HTMLElement)) {
      throw new Error('セル要素が見つかりません');
    }

    act(() => {
      cell708.dispatchEvent(
        new MouseEvent('pointerdown', {
          clientX: cellCenterX(2),
          clientY: 25,
          button: 0,
          bubbles: true,
        }),
      );
    });
    act(() => {
      dispatchPointerMove(cellCenterX(2));
    });

    expect(resultRef.current?.isDragging).toBe(true);
    expect(resultRef.current?.previewRange?.start.getTime()).toBe(
      dateFromKey('2026-07-08', TOKYO).getTime(),
    );

    act(() => {
      dispatchPointerUp(cellCenterX(2));
    });

    expect(resultRef.current?.isDragging).toBe(false);
    expect(resultRef.current?.previewRange).toBeNull();
  });

  it('アンマウントするとドラッグ中の document リスナーが解除される', () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container, unmount } = render(<TestGrid api={api} resultRef={resultRef} />);
    setupCellRects(container);

    const cell708 = container.querySelector('[data-testid="cell-2026-07-08"]');
    if (!(cell708 instanceof HTMLElement)) {
      throw new Error('セル要素が見つかりません');
    }

    act(() => {
      cell708.dispatchEvent(
        new MouseEvent('pointerdown', {
          clientX: cellCenterX(2),
          clientY: 25,
          button: 0,
          bubbles: true,
        }),
      );
    });
    act(() => {
      dispatchPointerMove(cellCenterX(4));
    });

    act(() => {
      unmount();
    });

    // アンマウント後に pointerup が届いても、リスナーは解除済みのため何も起きない
    act(() => {
      dispatchPointerUp(cellCenterX(4));
    });

    expect(api.getEvents()).toHaveLength(0);
  });
});

describe('useDayDrag - beginDrag の自己回復', () => {
  it('前のセッションが finish/cancel を経ずに残っていても、新しいドラッグを開始できる', () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const onSelectRange = vi.fn();
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid api={api} callbacks={{ onSelectRange }} resultRef={resultRef} />,
    );
    setupCellRects(container);

    const cell708 = container.querySelector('[data-testid="cell-2026-07-08"]');
    const cell710 = container.querySelector('[data-testid="cell-2026-07-10"]');
    if (!(cell708 instanceof HTMLElement) || !(cell710 instanceof HTMLElement)) {
      throw new Error('セル要素が見つかりません');
    }

    // 1 つ目のドラッグを開始するが、pointerup/Escape/pointercancel を一切経由せず放置する
    act(() => {
      cell708.dispatchEvent(
        new MouseEvent('pointerdown', {
          clientX: cellCenterX(2),
          clientY: 25,
          button: 0,
          bubbles: true,
        }),
      );
    });
    // dragPreview は pointermove で初めて設定されるため、まず動かして「進行中」を確定させる
    act(() => {
      dispatchPointerMove(cellCenterX(2));
    });
    expect(resultRef.current?.isDragging).toBe(true);

    // 2 つ目のドラッグ開始（早期 return ガードだけだと、以前のセッションが残り無視されていた）
    act(() => {
      cell710.dispatchEvent(
        new MouseEvent('pointerdown', {
          clientX: cellCenterX(4),
          clientY: 25,
          button: 0,
          bubbles: true,
        }),
      );
    });
    act(() => {
      dispatchPointerMove(cellCenterX(4));
    });
    expect(resultRef.current?.isDragging).toBe(true);
    expect(resultRef.current?.previewRange?.start.getTime()).toBe(
      dateFromKey('2026-07-10', TOKYO).getTime(),
    );

    act(() => {
      dispatchPointerUp(cellCenterX(4));
    });

    // 新しいセッション（7/10 起点）のみが確定する
    expect(onSelectRange).toHaveBeenCalledTimes(1);
    const selection = onSelectRange.mock.calls[0]?.[0];
    expect(selection?.range.start.getTime()).toBe(dateFromKey('2026-07-10', TOKYO).getTime());
    expect(selection?.range.end.getTime()).toBe(dateFromKey('2026-07-11', TOKYO).getTime());
  });
});

describe('useDayDrag - pointercancel によるキャンセル', () => {
  it('ドラッグ中に pointercancel が発生するとキャンセルされ、イベントは変更されない', () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const created = api.createEvent({
      title: '出張',
      start: '2026-07-08',
      end: '2026-07-10',
      allDay: true,
    });
    const occurrence = api.getOccurrences(WIDE_RANGE).find((occ) => occ.eventId === created.id);
    if (occurrence === undefined) {
      throw new Error('オカレンスが見つかりません');
    }

    const onEventChange = vi.fn();
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid
        api={api}
        segments={[makeSegment(occurrence)]}
        callbacks={{ onEventChange }}
        resultRef={resultRef}
      />,
    );
    setupCellRects(container);

    const segment = container.querySelector(`[data-testid="seg-${occurrence.key}"]`);
    if (!(segment instanceof HTMLElement)) {
      throw new Error('セグメント要素が見つかりません');
    }

    act(() => {
      segment.dispatchEvent(
        new MouseEvent('pointerdown', {
          clientX: cellCenterX(2),
          clientY: 25,
          button: 0,
          bubbles: true,
        }),
      );
    });
    act(() => {
      dispatchPointerMove(cellCenterX(4));
    });
    expect(resultRef.current?.isDragging).toBe(true);

    act(() => {
      dispatchPointerCancel();
    });

    expect(resultRef.current?.isDragging).toBe(false);
    expect(resultRef.current?.previewRange).toBeNull();
    expect(onEventChange).not.toHaveBeenCalled();
    const updated = api.getEvents().find((event) => event.id === created.id);
    expect(updated?.start).toBe('2026-07-08');

    // キャンセル後に pointerup が届いても、リスナーは解除済みのため何も起きない
    act(() => {
      dispatchPointerUp(cellCenterX(4));
    });
    expect(onEventChange).not.toHaveBeenCalled();
  });
});

describe('useDayDrag - Escape キャンセル直後の click 抑制', () => {
  it('ドラッグ中に Escape でキャンセルした直後の click では onEventClick が発火しない', () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const created = api.createEvent({
      title: '出張',
      start: '2026-07-08',
      end: '2026-07-10',
      allDay: true,
    });
    const occurrence = api.getOccurrences(WIDE_RANGE).find((occ) => occ.eventId === created.id);
    if (occurrence === undefined) {
      throw new Error('オカレンスが見つかりません');
    }

    const onEventClick = vi.fn();
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid
        api={api}
        segments={[makeSegment(occurrence)]}
        callbacks={{ onEventClick }}
        resultRef={resultRef}
      />,
    );
    setupCellRects(container);

    const segment = container.querySelector(`[data-testid="seg-${occurrence.key}"]`);
    if (!(segment instanceof HTMLElement)) {
      throw new Error('セグメント要素が見つかりません');
    }

    act(() => {
      segment.dispatchEvent(
        new MouseEvent('pointerdown', {
          clientX: cellCenterX(2),
          clientY: 25,
          button: 0,
          bubbles: true,
        }),
      );
    });
    act(() => {
      dispatchPointerMove(cellCenterX(4));
    });
    act(() => {
      dispatchEscape();
    });
    // Escape 後、ブラウザが自動発火する click が届いても抑制される
    act(() => {
      segment.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    expect(onEventClick).not.toHaveBeenCalled();

    // 抑制は 1 回限り。次のクリックは通常どおり発火する
    act(() => {
      segment.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(onEventClick).toHaveBeenCalledTimes(1);
  });
});

describe('useDayDrag - 非同期コミットのエラー処理', () => {
  it('繰り返しオカレンスの移動確定で resolveRecurringScope が失敗した場合、onError に委譲される', async () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const created = api.createEvent({
      title: '朝会',
      start: '2026-07-08T09:00',
      rrule: 'FREQ=DAILY;COUNT=5',
    });
    const occurrence = api
      .getOccurrences(WIDE_RANGE)
      .find(
        (occ) => occ.eventId === created.id && occ.originalStart.getTime() === occ.start.getTime(),
      );
    if (occurrence === undefined) {
      throw new Error('オカレンスが見つかりません');
    }

    const boom = new Error('scope resolution failed');
    const resolveRecurringScope = vi.fn().mockRejectedValue(boom);
    const onError = vi.fn();
    const onEventChange = vi.fn();
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid
        api={api}
        segments={[makeSegment(occurrence)]}
        callbacks={{ resolveRecurringScope, onError, onEventChange }}
        resultRef={resultRef}
      />,
    );
    setupCellRects(container);

    const segment = container.querySelector(`[data-testid="seg-${occurrence.key}"]`);
    if (!(segment instanceof HTMLElement)) {
      throw new Error('セグメント要素が見つかりません');
    }

    act(() => {
      segment.dispatchEvent(
        new MouseEvent('pointerdown', {
          clientX: cellCenterX(2),
          clientY: 25,
          button: 0,
          bubbles: true,
        }),
      );
    });
    act(() => {
      dispatchPointerMove(cellCenterX(3));
    });
    await act(async () => {
      dispatchPointerUp(cellCenterX(3));
      await flush();
    });

    expect(onError).toHaveBeenCalledWith(boom);
    expect(onEventChange).not.toHaveBeenCalled();
    // ドラッグプレビューは確定処理の成否によらず残らない
    expect(api.getState().dragPreview).toBeNull();
  });

  it('onError が未指定の場合は console.error に既定動作として出力される', async () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const created = api.createEvent({
      title: '朝会',
      start: '2026-07-08T09:00',
      rrule: 'FREQ=DAILY;COUNT=5',
    });
    const occurrence = api
      .getOccurrences(WIDE_RANGE)
      .find(
        (occ) => occ.eventId === created.id && occ.originalStart.getTime() === occ.start.getTime(),
      );
    if (occurrence === undefined) {
      throw new Error('オカレンスが見つかりません');
    }

    const boom = new Error('scope resolution failed');
    const resolveRecurringScope = vi.fn().mockRejectedValue(boom);
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid
        api={api}
        segments={[makeSegment(occurrence)]}
        callbacks={{ resolveRecurringScope }}
        resultRef={resultRef}
      />,
    );
    setupCellRects(container);

    const segment = container.querySelector(`[data-testid="seg-${occurrence.key}"]`);
    if (!(segment instanceof HTMLElement)) {
      throw new Error('セグメント要素が見つかりません');
    }

    act(() => {
      segment.dispatchEvent(
        new MouseEvent('pointerdown', {
          clientX: cellCenterX(2),
          clientY: 25,
          button: 0,
          bubbles: true,
        }),
      );
    });
    act(() => {
      dispatchPointerMove(cellCenterX(3));
    });
    await act(async () => {
      dispatchPointerUp(cellCenterX(3));
      await flush();
    });

    expect(consoleErrorSpy).toHaveBeenCalledWith(boom);
  });
});

describe('useDayDrag - onEventDelete 通知', () => {
  it('単発イベントの削除確定後、scope: null で onEventDelete が呼ばれる', async () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const created = api.createEvent({
      title: '出張',
      start: '2026-07-08',
      end: '2026-07-10',
      allDay: true,
    });
    const occurrence = api.getOccurrences(WIDE_RANGE).find((occ) => occ.eventId === created.id);
    if (occurrence === undefined) {
      throw new Error('オカレンスが見つかりません');
    }

    const onEventDelete = vi.fn();
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid
        api={api}
        segments={[makeSegment(occurrence)]}
        callbacks={{ onEventDelete }}
        resultRef={resultRef}
      />,
    );

    const segment = container.querySelector(`[data-testid="seg-${occurrence.key}"]`);
    if (!(segment instanceof HTMLElement)) {
      throw new Error('セグメント要素が見つかりません');
    }

    await act(async () => {
      segment.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
      await flush();
    });

    expect(api.getEvents()).toHaveLength(0);
    expect(onEventDelete).toHaveBeenCalledTimes(1);
    expect(onEventDelete.mock.calls[0]?.[0]).toEqual({
      occurrence,
      scope: null,
      // 単発イベントの削除では、削除前のイベント（created）のみが before として
      // 1 件含まれる（after は持たない）
      changes: [{ before: created, index: 0 }],
    });
  });

  it('繰り返しオカレンスの削除確定後、解決したスコープで onEventDelete が呼ばれる', async () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const created = api.createEvent({
      title: '朝会',
      start: '2026-07-08T09:00',
      rrule: 'FREQ=DAILY;COUNT=5',
    });
    const occurrence = api
      .getOccurrences(WIDE_RANGE)
      .find(
        (occ) => occ.eventId === created.id && occ.originalStart.getTime() === occ.start.getTime(),
      );
    if (occurrence === undefined) {
      throw new Error('オカレンスが見つかりません');
    }

    const resolveRecurringScope = vi.fn().mockResolvedValue('all');
    const onEventDelete = vi.fn();
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid
        api={api}
        segments={[makeSegment(occurrence)]}
        callbacks={{ resolveRecurringScope, onEventDelete }}
        resultRef={resultRef}
      />,
    );

    const segment = container.querySelector(`[data-testid="seg-${occurrence.key}"]`);
    if (!(segment instanceof HTMLElement)) {
      throw new Error('セグメント要素が見つかりません');
    }

    await act(async () => {
      segment.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true }));
      await flush();
    });

    expect(onEventDelete).toHaveBeenCalledTimes(1);
    expect(onEventDelete.mock.calls[0]?.[0]).toEqual({
      occurrence,
      scope: 'all',
      // scope: 'all' はマスター（created）自体を削除する。オーバーライドは
      // 存在しないため、changes はマスターの before のみの 1 件になる
      changes: [{ before: created, index: 0 }],
    });
  });

  it('resolveRecurringScope が null を返すとキャンセルされ、onEventDelete は呼ばれない', async () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const created = api.createEvent({
      title: '朝会',
      start: '2026-07-08T09:00',
      rrule: 'FREQ=DAILY;COUNT=5',
    });
    const occurrence = api
      .getOccurrences(WIDE_RANGE)
      .find(
        (occ) => occ.eventId === created.id && occ.originalStart.getTime() === occ.start.getTime(),
      );
    if (occurrence === undefined) {
      throw new Error('オカレンスが見つかりません');
    }

    const resolveRecurringScope = vi.fn().mockResolvedValue(null);
    const onEventDelete = vi.fn();
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid
        api={api}
        segments={[makeSegment(occurrence)]}
        callbacks={{ resolveRecurringScope, onEventDelete }}
        resultRef={resultRef}
      />,
    );

    const segment = container.querySelector(`[data-testid="seg-${occurrence.key}"]`);
    if (!(segment instanceof HTMLElement)) {
      throw new Error('セグメント要素が見つかりません');
    }

    await act(async () => {
      segment.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
      await flush();
    });

    expect(onEventDelete).not.toHaveBeenCalled();
  });
});

describe('useDayDrag - キーボード削除後のフォーカス管理', () => {
  it('削除後、DOM 順で次の予定にフォーカスが移る', async () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    api.createEvent({ title: 'A', start: '2026-07-06', end: '2026-07-07', allDay: true });
    const eventB = api.createEvent({
      title: 'B',
      start: '2026-07-08',
      end: '2026-07-09',
      allDay: true,
    });
    api.createEvent({ title: 'C', start: '2026-07-10', end: '2026-07-11', allDay: true });

    const { container } = render(<FocusManagementTestGrid api={api} />);
    const occurrenceA = api.getOccurrences(WIDE_RANGE).find((occ) => occ.event.title === 'A');
    const occurrenceB = api.getOccurrences(WIDE_RANGE).find((occ) => occ.eventId === eventB.id);
    if (occurrenceA === undefined || occurrenceB === undefined) {
      throw new Error('オカレンスが見つかりません');
    }
    const segmentA = container.querySelector(`[data-testid="seg-${occurrenceA.key}"]`);
    if (!(segmentA instanceof HTMLElement)) {
      throw new Error('セグメント要素が見つかりません');
    }

    await act(async () => {
      segmentA.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
      await flush();
    });

    expect(api.getEvents()).toHaveLength(2);
    expect(document.activeElement?.getAttribute('data-koyomi-occurrence')).toBe(occurrenceB.key);
  });

  it('削除対象が DOM 順で最後の予定の場合、前の予定にフォーカスが移る', async () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const eventB = api.createEvent({
      title: 'B',
      start: '2026-07-08',
      end: '2026-07-09',
      allDay: true,
    });
    api.createEvent({ title: 'C', start: '2026-07-10', end: '2026-07-11', allDay: true });

    const { container } = render(<FocusManagementTestGrid api={api} />);
    const occurrenceB = api.getOccurrences(WIDE_RANGE).find((occ) => occ.eventId === eventB.id);
    const occurrenceC = api.getOccurrences(WIDE_RANGE).find((occ) => occ.event.title === 'C');
    if (occurrenceB === undefined || occurrenceC === undefined) {
      throw new Error('オカレンスが見つかりません');
    }
    const segmentC = container.querySelector(`[data-testid="seg-${occurrenceC.key}"]`);
    if (!(segmentC instanceof HTMLElement)) {
      throw new Error('セグメント要素が見つかりません');
    }

    await act(async () => {
      segmentC.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
      await flush();
    });

    expect(api.getEvents()).toHaveLength(1);
    expect(document.activeElement?.getAttribute('data-koyomi-occurrence')).toBe(occurrenceB.key);
  });

  it('削除後に予定が 1 件も残らない場合、削除位置に最も近い日セルにフォーカスが移る', async () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    api.createEvent({ title: 'A', start: '2026-07-08', end: '2026-07-09', allDay: true });

    const { container } = render(<FocusManagementTestGrid api={api} />);
    const occurrenceA = api.getOccurrences(WIDE_RANGE).find((occ) => occ.event.title === 'A');
    if (occurrenceA === undefined) {
      throw new Error('オカレンスが見つかりません');
    }
    const segmentA = container.querySelector(`[data-testid="seg-${occurrenceA.key}"]`);
    if (!(segmentA instanceof HTMLElement)) {
      throw new Error('セグメント要素が見つかりません');
    }

    await act(async () => {
      segmentA.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
      await flush();
    });

    expect(api.getEvents()).toHaveLength(0);
    expect(document.activeElement).toBe(container.querySelector('[data-testid="cell-2026-07-08"]'));
  });
});

describe('useDayDrag - 帯セグメントの左右端リサイズ', () => {
  it('右端ハンドルのドラッグで終了日だけが伸びる（開始日は変わらない）', () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const created = api.createEvent({
      title: '出張',
      start: '2026-07-08',
      end: '2026-07-10',
      allDay: true,
    });
    const occurrence = api.getOccurrences(WIDE_RANGE).find((occ) => occ.eventId === created.id);
    if (occurrence === undefined) {
      throw new Error('オカレンスが見つかりません');
    }

    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid
        api={api}
        segments={[makeSegment(occurrence)]}
        renderResizeHandles
        resultRef={resultRef}
      />,
    );
    setupCellRects(container);

    const handle = container.querySelector(`[data-testid="resize-end-${occurrence.key}"]`);
    if (!(handle instanceof HTMLElement)) {
      throw new Error('リサイズハンドルが見つかりません');
    }

    act(() => {
      handle.dispatchEvent(
        new MouseEvent('pointerdown', {
          clientX: cellCenterX(3), // 7/9（最終日）
          clientY: 25,
          button: 0,
          bubbles: true,
        }),
      );
    });
    act(() => {
      dispatchPointerMove(cellCenterX(5)); // 7/11（+2日）
    });
    // stopPropagation によりセグメント本体の 'move' セッションは開始されず、
    // ハンドル発の 'resize-end'（見た目上は 'resize'）のみが有効になっている
    expect(api.getState().dragPreview?.kind).toBe('resize');

    act(() => {
      dispatchPointerUp(cellCenterX(5));
    });

    const updated = api.getEvents().find((event) => event.id === created.id);
    expectDateKey(updated?.start, '2026-07-08');
    expectDateKey(updated?.end, '2026-07-12');
  });

  it('左端ハンドルのドラッグで開始日だけが変わる（終了日は変わらない）', () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const created = api.createEvent({
      title: '出張',
      start: '2026-07-08',
      end: '2026-07-10',
      allDay: true,
    });
    const occurrence = api.getOccurrences(WIDE_RANGE).find((occ) => occ.eventId === created.id);
    if (occurrence === undefined) {
      throw new Error('オカレンスが見つかりません');
    }

    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid
        api={api}
        segments={[makeSegment(occurrence)]}
        renderResizeHandles
        resultRef={resultRef}
      />,
    );
    setupCellRects(container);

    const handle = container.querySelector(`[data-testid="resize-start-${occurrence.key}"]`);
    if (!(handle instanceof HTMLElement)) {
      throw new Error('リサイズハンドルが見つかりません');
    }

    act(() => {
      handle.dispatchEvent(
        new MouseEvent('pointerdown', {
          clientX: cellCenterX(2), // 7/8
          clientY: 25,
          button: 0,
          bubbles: true,
        }),
      );
    });
    act(() => {
      dispatchPointerMove(cellCenterX(0)); // 7/6（-2日）
    });
    act(() => {
      dispatchPointerUp(cellCenterX(0));
    });

    const updated = api.getEvents().find((event) => event.id === created.id);
    expectDateKey(updated?.start, '2026-07-06');
    expectDateKey(updated?.end, '2026-07-10');
  });

  it('最低 1 日分の長さを下回らない（開始日より前まで縮めても 1 日分は残る）', () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const created = api.createEvent({
      title: '出張',
      start: '2026-07-08',
      end: '2026-07-10',
      allDay: true,
    });
    const occurrence = api.getOccurrences(WIDE_RANGE).find((occ) => occ.eventId === created.id);
    if (occurrence === undefined) {
      throw new Error('オカレンスが見つかりません');
    }

    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid
        api={api}
        segments={[makeSegment(occurrence)]}
        renderResizeHandles
        resultRef={resultRef}
      />,
    );
    setupCellRects(container);

    const handle = container.querySelector(`[data-testid="resize-end-${occurrence.key}"]`);
    if (!(handle instanceof HTMLElement)) {
      throw new Error('リサイズハンドルが見つかりません');
    }

    act(() => {
      handle.dispatchEvent(
        new MouseEvent('pointerdown', {
          clientX: cellCenterX(3), // 7/9（最終日）
          clientY: 25,
          button: 0,
          bubbles: true,
        }),
      );
    });
    act(() => {
      dispatchPointerMove(cellCenterX(0)); // 7/6（開始日より前まで縮めようとする）
    });
    act(() => {
      dispatchPointerUp(cellCenterX(0));
    });

    const updated = api.getEvents().find((event) => event.id === created.id);
    expectDateKey(updated?.start, '2026-07-08');
    expectDateKey(updated?.end, '2026-07-09');
  });

  it('editable: false のイベントはリサイズハンドルのドラッグを開始しない', () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const created = api.createEvent({
      title: '固定予定',
      start: '2026-07-08',
      end: '2026-07-10',
      allDay: true,
      editable: false,
    });
    const occurrence = api.getOccurrences(WIDE_RANGE).find((occ) => occ.eventId === created.id);
    if (occurrence === undefined) {
      throw new Error('オカレンスが見つかりません');
    }

    const onEventChange = vi.fn();
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid
        api={api}
        segments={[makeSegment(occurrence)]}
        renderResizeHandles
        callbacks={{ onEventChange }}
        resultRef={resultRef}
      />,
    );
    setupCellRects(container);

    const handle = container.querySelector(`[data-testid="resize-end-${occurrence.key}"]`);
    if (!(handle instanceof HTMLElement)) {
      throw new Error('リサイズハンドルが見つかりません');
    }

    act(() => {
      handle.dispatchEvent(
        new MouseEvent('pointerdown', {
          clientX: cellCenterX(3),
          clientY: 25,
          button: 0,
          bubbles: true,
        }),
      );
    });
    expect(resultRef.current?.isDragging).toBe(false);

    act(() => {
      dispatchPointerMove(cellCenterX(5));
    });
    act(() => {
      dispatchPointerUp(cellCenterX(5));
    });

    const updated = api.getEvents().find((event) => event.id === created.id);
    expect(updated?.end).toBe('2026-07-10');
    expect(onEventChange).not.toHaveBeenCalled();
  });
});

describe('useDayDrag - セグメントのキーボード操作（移動・リサイズ）', () => {
  it('ArrowRight でオカレンスが 1 日後ろに移動する', () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const created = api.createEvent({
      title: '出張',
      start: '2026-07-08',
      end: '2026-07-10',
      allDay: true,
    });
    const occurrence = api.getOccurrences(WIDE_RANGE).find((occ) => occ.eventId === created.id);
    if (occurrence === undefined) {
      throw new Error('オカレンスが見つかりません');
    }

    const onEventChange = vi.fn();
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid
        api={api}
        segments={[makeSegment(occurrence)]}
        callbacks={{ onEventChange }}
        resultRef={resultRef}
      />,
    );

    const segment = container.querySelector(`[data-testid="seg-${occurrence.key}"]`);
    if (!(segment instanceof HTMLElement)) {
      throw new Error('セグメント要素が見つかりません');
    }

    act(() => {
      segment.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    });

    const updated = api.getEvents().find((event) => event.id === created.id);
    expectDateKey(updated?.start, '2026-07-09');
    expectDateKey(updated?.end, '2026-07-11');
    expect(onEventChange).toHaveBeenCalledTimes(1);
  });

  it('ArrowLeft でオカレンスが 1 日前に移動する', () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const created = api.createEvent({
      title: '出張',
      start: '2026-07-08',
      end: '2026-07-10',
      allDay: true,
    });
    const occurrence = api.getOccurrences(WIDE_RANGE).find((occ) => occ.eventId === created.id);
    if (occurrence === undefined) {
      throw new Error('オカレンスが見つかりません');
    }

    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid api={api} segments={[makeSegment(occurrence)]} resultRef={resultRef} />,
    );

    const segment = container.querySelector(`[data-testid="seg-${occurrence.key}"]`);
    if (!(segment instanceof HTMLElement)) {
      throw new Error('セグメント要素が見つかりません');
    }

    act(() => {
      segment.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    });

    const updated = api.getEvents().find((event) => event.id === created.id);
    expectDateKey(updated?.start, '2026-07-07');
    expectDateKey(updated?.end, '2026-07-09');
  });

  it('ArrowDown でオカレンスが 7 日後ろに移動する（月グリッドの下移動に対応）', () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const created = api.createEvent({
      title: '出張',
      start: '2026-07-08',
      end: '2026-07-10',
      allDay: true,
    });
    const occurrence = api.getOccurrences(WIDE_RANGE).find((occ) => occ.eventId === created.id);
    if (occurrence === undefined) {
      throw new Error('オカレンスが見つかりません');
    }

    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid api={api} segments={[makeSegment(occurrence)]} resultRef={resultRef} />,
    );

    const segment = container.querySelector(`[data-testid="seg-${occurrence.key}"]`);
    if (!(segment instanceof HTMLElement)) {
      throw new Error('セグメント要素が見つかりません');
    }

    act(() => {
      segment.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    });

    const updated = api.getEvents().find((event) => event.id === created.id);
    expectDateKey(updated?.start, '2026-07-15');
    expectDateKey(updated?.end, '2026-07-17');
  });

  it('ArrowUp でオカレンスが 7 日前に移動する（月グリッドの上移動に対応）', () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const created = api.createEvent({
      title: '出張',
      start: '2026-07-08',
      end: '2026-07-10',
      allDay: true,
    });
    const occurrence = api.getOccurrences(WIDE_RANGE).find((occ) => occ.eventId === created.id);
    if (occurrence === undefined) {
      throw new Error('オカレンスが見つかりません');
    }

    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid api={api} segments={[makeSegment(occurrence)]} resultRef={resultRef} />,
    );

    const segment = container.querySelector(`[data-testid="seg-${occurrence.key}"]`);
    if (!(segment instanceof HTMLElement)) {
      throw new Error('セグメント要素が見つかりません');
    }

    act(() => {
      segment.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    });

    const updated = api.getEvents().find((event) => event.id === created.id);
    expectDateKey(updated?.start, '2026-07-01');
    expectDateKey(updated?.end, '2026-07-03');
  });

  it('Shift+ArrowRight で終了日だけが 1 日伸びる（開始日は変わらない）', () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const created = api.createEvent({
      title: '出張',
      start: '2026-07-08',
      end: '2026-07-10',
      allDay: true,
    });
    const occurrence = api.getOccurrences(WIDE_RANGE).find((occ) => occ.eventId === created.id);
    if (occurrence === undefined) {
      throw new Error('オカレンスが見つかりません');
    }

    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid api={api} segments={[makeSegment(occurrence)]} resultRef={resultRef} />,
    );

    const segment = container.querySelector(`[data-testid="seg-${occurrence.key}"]`);
    if (!(segment instanceof HTMLElement)) {
      throw new Error('セグメント要素が見つかりません');
    }

    act(() => {
      segment.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true }),
      );
    });

    const updated = api.getEvents().find((event) => event.id === created.id);
    expectDateKey(updated?.start, '2026-07-08');
    expectDateKey(updated?.end, '2026-07-11');
  });

  it('Shift+ArrowLeft で終了日だけが 1 日縮む', () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const created = api.createEvent({
      title: '出張',
      start: '2026-07-08',
      end: '2026-07-11',
      allDay: true,
    });
    const occurrence = api.getOccurrences(WIDE_RANGE).find((occ) => occ.eventId === created.id);
    if (occurrence === undefined) {
      throw new Error('オカレンスが見つかりません');
    }

    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid api={api} segments={[makeSegment(occurrence)]} resultRef={resultRef} />,
    );

    const segment = container.querySelector(`[data-testid="seg-${occurrence.key}"]`);
    if (!(segment instanceof HTMLElement)) {
      throw new Error('セグメント要素が見つかりません');
    }

    act(() => {
      segment.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowLeft', shiftKey: true, bubbles: true }),
      );
    });

    const updated = api.getEvents().find((event) => event.id === created.id);
    expectDateKey(updated?.start, '2026-07-08');
    expectDateKey(updated?.end, '2026-07-10');
  });

  it('Shift+ArrowLeft は最低 1 日分の長さを下回る場合は変更しない', () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const created = api.createEvent({
      title: '出張',
      start: '2026-07-08',
      end: '2026-07-09',
      allDay: true,
    });
    const occurrence = api.getOccurrences(WIDE_RANGE).find((occ) => occ.eventId === created.id);
    if (occurrence === undefined) {
      throw new Error('オカレンスが見つかりません');
    }

    const onEventChange = vi.fn();
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid
        api={api}
        segments={[makeSegment(occurrence)]}
        callbacks={{ onEventChange }}
        resultRef={resultRef}
      />,
    );

    const segment = container.querySelector(`[data-testid="seg-${occurrence.key}"]`);
    if (!(segment instanceof HTMLElement)) {
      throw new Error('セグメント要素が見つかりません');
    }

    act(() => {
      segment.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowLeft', shiftKey: true, bubbles: true }),
      );
    });

    const updated = api.getEvents().find((event) => event.id === created.id);
    expect(updated?.start).toBe('2026-07-08');
    expect(updated?.end).toBe('2026-07-09');
    expect(onEventChange).not.toHaveBeenCalled();
  });

  it('editable: false のオカレンスは矢印キー操作を無視する', () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const created = api.createEvent({
      title: '固定予定',
      start: '2026-07-08',
      end: '2026-07-10',
      allDay: true,
      editable: false,
    });
    const occurrence = api.getOccurrences(WIDE_RANGE).find((occ) => occ.eventId === created.id);
    if (occurrence === undefined) {
      throw new Error('オカレンスが見つかりません');
    }

    const onEventChange = vi.fn();
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid
        api={api}
        segments={[makeSegment(occurrence)]}
        callbacks={{ onEventChange }}
        resultRef={resultRef}
      />,
    );

    const segment = container.querySelector(`[data-testid="seg-${occurrence.key}"]`);
    if (!(segment instanceof HTMLElement)) {
      throw new Error('セグメント要素が見つかりません');
    }

    act(() => {
      segment.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    });
    act(() => {
      segment.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true }),
      );
    });

    const updated = api.getEvents().find((event) => event.id === created.id);
    expect(updated?.start).toBe('2026-07-08');
    expect(updated?.end).toBe('2026-07-10');
    expect(onEventChange).not.toHaveBeenCalled();
  });

  it('繰り返しオカレンスの ArrowRight 移動は resolveRecurringScope に action: "move" で問い合わせる', async () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const created = api.createEvent({
      title: '朝会',
      start: '2026-07-08T09:00',
      rrule: 'FREQ=DAILY;COUNT=5',
    });
    const occurrence = api
      .getOccurrences(WIDE_RANGE)
      .find(
        (occ) => occ.eventId === created.id && occ.originalStart.getTime() === occ.start.getTime(),
      );
    if (occurrence === undefined) {
      throw new Error('オカレンスが見つかりません');
    }

    const resolveRecurringScope = vi.fn().mockResolvedValue('this');
    const onEventChange = vi.fn();
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid
        api={api}
        segments={[makeSegment(occurrence)]}
        callbacks={{ resolveRecurringScope, onEventChange }}
        resultRef={resultRef}
      />,
    );

    const segment = container.querySelector(`[data-testid="seg-${occurrence.key}"]`);
    if (!(segment instanceof HTMLElement)) {
      throw new Error('セグメント要素が見つかりません');
    }

    await act(async () => {
      segment.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
      await flush();
    });

    expect(resolveRecurringScope).toHaveBeenCalledWith(occurrence, 'move');
    expect(onEventChange).toHaveBeenCalledTimes(1);
  });

  it('繰り返しオカレンスの Shift+ArrowRight リサイズは resolveRecurringScope に action: "resize" で問い合わせる', async () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const created = api.createEvent({
      title: '朝会',
      start: '2026-07-08T09:00',
      rrule: 'FREQ=DAILY;COUNT=5',
    });
    const occurrence = api
      .getOccurrences(WIDE_RANGE)
      .find(
        (occ) => occ.eventId === created.id && occ.originalStart.getTime() === occ.start.getTime(),
      );
    if (occurrence === undefined) {
      throw new Error('オカレンスが見つかりません');
    }

    const resolveRecurringScope = vi.fn().mockResolvedValue('this');
    const onEventChange = vi.fn();
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid
        api={api}
        segments={[makeSegment(occurrence)]}
        callbacks={{ resolveRecurringScope, onEventChange }}
        resultRef={resultRef}
      />,
    );

    const segment = container.querySelector(`[data-testid="seg-${occurrence.key}"]`);
    if (!(segment instanceof HTMLElement)) {
      throw new Error('セグメント要素が見つかりません');
    }

    await act(async () => {
      segment.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true }),
      );
      await flush();
    });

    expect(resolveRecurringScope).toHaveBeenCalledWith(occurrence, 'resize');
    expect(onEventChange).toHaveBeenCalledTimes(1);
  });
});

describe('useDayDrag - 日セルのキーボード作成', () => {
  it('Enter でその日 1 日分の範囲について onSelectRange が呼ばれる', () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const onSelectRange = vi.fn();
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid api={api} callbacks={{ onSelectRange }} resultRef={resultRef} />,
    );

    const cell709 = container.querySelector('[data-testid="cell-2026-07-09"]');
    if (!(cell709 instanceof HTMLElement)) {
      throw new Error('セル要素が見つかりません');
    }

    act(() => {
      cell709.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });

    expect(onSelectRange).toHaveBeenCalledTimes(1);
    const selection = onSelectRange.mock.calls[0]?.[0];
    expect(selection?.allDay).toBe(true);
    expect(selection?.range.start.getTime()).toBe(dateFromKey('2026-07-09', TOKYO).getTime());
    expect(selection?.range.end.getTime()).toBe(dateFromKey('2026-07-10', TOKYO).getTime());
  });

  it('Space キーでも同様に範囲選択される', () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const onSelectRange = vi.fn();
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid api={api} callbacks={{ onSelectRange }} resultRef={resultRef} />,
    );

    const cell708 = container.querySelector('[data-testid="cell-2026-07-08"]');
    if (!(cell708 instanceof HTMLElement)) {
      throw new Error('セル要素が見つかりません');
    }

    act(() => {
      cell708.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    });

    expect(onSelectRange).toHaveBeenCalledTimes(1);
    const selection = onSelectRange.mock.calls[0]?.[0];
    expect(selection?.range.start.getTime()).toBe(dateFromKey('2026-07-08', TOKYO).getTime());
    expect(selection?.range.end.getTime()).toBe(dateFromKey('2026-07-09', TOKYO).getTime());
  });

  it('コールバック省略時は Enter で allDay イベントが既定タイトルで即時作成される', () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(<TestGrid api={api} resultRef={resultRef} />);

    const cell708 = container.querySelector('[data-testid="cell-2026-07-08"]');
    if (!(cell708 instanceof HTMLElement)) {
      throw new Error('セル要素が見つかりません');
    }

    act(() => {
      cell708.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });

    const events = api.getEvents();
    expect(events).toHaveLength(1);
    expect(events[0]?.title).toBe('(タイトルなし)');
    expect(events[0]?.allDay).toBe(true);
  });
});

describe('useDayDrag - 時間グリッドへの変換ドラッグ', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('終日イベントを時間グリッドの日列上で離すと、スナップされた時刻＋defaultEventMinutes の時間指定イベント（allDay: false）に変換される', () => {
    const api = makeCalendarApi({
      timeZone: TOKYO,
      now: () => NOW,
      initialDate: NOW,
      snapMinutes: 15,
      defaultEventMinutes: 30,
    });
    const created = api.createEvent({
      title: '出張',
      start: '2026-07-08',
      end: '2026-07-10',
      allDay: true,
    });
    const occurrence = api.getOccurrences(WIDE_RANGE).find((occ) => occ.eventId === created.id);
    if (occurrence === undefined) {
      throw new Error('オカレンスが見つかりません');
    }

    const onEventChange = vi.fn();
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid
        api={api}
        segments={[makeSegment(occurrence)]}
        callbacks={{ onEventChange }}
        resultRef={resultRef}
      />,
    );
    setupCellRects(container);

    const segment = container.querySelector(`[data-testid="seg-${occurrence.key}"]`);
    if (!(segment instanceof HTMLElement)) {
      throw new Error('セグメント要素が見つかりません');
    }

    const timeGridDay = makeTimeGridDayElement('2026-07-11', { top: 0, height: 1440 });
    vi.spyOn(document, 'elementFromPoint').mockReturnValue(timeGridDay);

    act(() => {
      segment.dispatchEvent(
        new MouseEvent('pointerdown', {
          clientX: cellCenterX(2),
          clientY: 25,
          button: 0,
          bubbles: true,
        }),
      );
    });
    act(() => {
      dispatchPointerMove(cellCenterX(2), 600); // 10:00 相当（timegrid-day のモック矩形基準）
    });
    act(() => {
      dispatchPointerUp(cellCenterX(2), 600);
    });

    const updated = api.getEvents().find((event) => event.id === created.id);
    expect(updated?.allDay).toBe(false);
    const start = updated?.start;
    const end = updated?.end;
    if (!(start instanceof Date) || !(end instanceof Date)) {
      throw new Error('更新後の start/end が Date ではありません');
    }
    const expectedStart = dateFromKey('2026-07-11', TOKYO).getTime() + 10 * 60 * 60 * 1000;
    expect(start.getTime()).toBe(expectedStart);
    expect(end.getTime()).toBe(expectedStart + 30 * 60 * 1000);
    expect(onEventChange).toHaveBeenCalledWith({
      occurrence,
      newRange: { start, end },
      allDay: false,
      scope: null,
      // 単発イベントの変換では、変更前（created）・変更後（updated）の
      // before/after が 1 件のみ含まれる
      changes: [{ before: created, after: updated, index: 0 }],
    });
  });

  it('slotMinTime/slotMaxTime を指定すると、時間グリッド変換のドロップ先時刻も表示時間帯内にクランプされる', () => {
    const api = makeCalendarApi({
      timeZone: TOKYO,
      now: () => NOW,
      initialDate: NOW,
      snapMinutes: 15,
      defaultEventMinutes: 30,
      slotMinTime: '08:00',
      slotMaxTime: '20:00',
    });
    const created = api.createEvent({
      title: '出張',
      start: '2026-07-08',
      end: '2026-07-10',
      allDay: true,
    });
    const occurrence = api.getOccurrences(WIDE_RANGE).find((occ) => occ.eventId === created.id);
    if (occurrence === undefined) {
      throw new Error('オカレンスが見つかりません');
    }

    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid api={api} segments={[makeSegment(occurrence)]} resultRef={resultRef} />,
    );
    setupCellRects(container);

    const segment = container.querySelector(`[data-testid="seg-${occurrence.key}"]`);
    if (!(segment instanceof HTMLElement)) {
      throw new Error('セグメント要素が見つかりません');
    }

    const timeGridDay = makeTimeGridDayElement('2026-07-11', { top: 0, height: 1440 });
    vi.spyOn(document, 'elementFromPoint').mockReturnValue(timeGridDay);

    act(() => {
      segment.dispatchEvent(
        new MouseEvent('pointerdown', {
          clientX: cellCenterX(2),
          clientY: 25,
          button: 0,
          bubbles: true,
        }),
      );
    });
    act(() => {
      // clientY=1440（24:00 相当）は範囲外だが 19:45（表示時間帯の上限）にクランプされるはず
      dispatchPointerMove(cellCenterX(2), 1440);
    });
    act(() => {
      dispatchPointerUp(cellCenterX(2), 1440);
    });

    const updated = api.getEvents().find((event) => event.id === created.id);
    expect(updated?.allDay).toBe(false);
    const start = updated?.start;
    const end = updated?.end;
    if (!(start instanceof Date) || !(end instanceof Date)) {
      throw new Error('更新後の start/end が Date ではありません');
    }
    const expectedStart = dateFromKey('2026-07-11', TOKYO).getTime() + (19 * 60 + 45) * 60 * 1000;
    expect(start.getTime()).toBe(expectedStart);
    expect(end.getTime()).toBe(expectedStart + 30 * 60 * 1000);
  });

  it('時間グリッドへの変換ドラッグ中は dragPreview.allDay が false になり、previewRange は null を返す', () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const created = api.createEvent({
      title: '出張',
      start: '2026-07-08',
      end: '2026-07-10',
      allDay: true,
    });
    const occurrence = api.getOccurrences(WIDE_RANGE).find((occ) => occ.eventId === created.id);
    if (occurrence === undefined) {
      throw new Error('オカレンスが見つかりません');
    }

    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid api={api} segments={[makeSegment(occurrence)]} resultRef={resultRef} />,
    );
    setupCellRects(container);

    const segment = container.querySelector(`[data-testid="seg-${occurrence.key}"]`);
    if (!(segment instanceof HTMLElement)) {
      throw new Error('セグメント要素が見つかりません');
    }

    const timeGridDay = makeTimeGridDayElement('2026-07-09', { top: 0, height: 1440 });
    vi.spyOn(document, 'elementFromPoint').mockReturnValue(timeGridDay);

    act(() => {
      segment.dispatchEvent(
        new MouseEvent('pointerdown', {
          clientX: cellCenterX(2),
          clientY: 25,
          button: 0,
          bubbles: true,
        }),
      );
    });
    act(() => {
      dispatchPointerMove(cellCenterX(2), 540); // 9:00 相当
    });

    expect(api.getState().dragPreview?.allDay).toBe(false);
    expect(resultRef.current?.previewRange).toBeNull();

    act(() => {
      dispatchPointerUp(cellCenterX(2), 540);
    });
  });

  it('elementFromPoint が領域外（null）を返す場合は従来どおり日単位の移動として扱われる', () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const created = api.createEvent({
      title: '出張',
      start: '2026-07-08',
      end: '2026-07-10',
      allDay: true,
    });
    const occurrence = api.getOccurrences(WIDE_RANGE).find((occ) => occ.eventId === created.id);
    if (occurrence === undefined) {
      throw new Error('オカレンスが見つかりません');
    }

    const onEventChange = vi.fn();
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid
        api={api}
        segments={[makeSegment(occurrence)]}
        callbacks={{ onEventChange }}
        resultRef={resultRef}
      />,
    );
    setupCellRects(container);

    const segment = container.querySelector(`[data-testid="seg-${occurrence.key}"]`);
    if (!(segment instanceof HTMLElement)) {
      throw new Error('セグメント要素が見つかりません');
    }

    vi.spyOn(document, 'elementFromPoint').mockReturnValue(null);

    act(() => {
      segment.dispatchEvent(
        new MouseEvent('pointerdown', {
          clientX: cellCenterX(2),
          clientY: 25,
          button: 0,
          bubbles: true,
        }),
      );
    });
    act(() => {
      dispatchPointerMove(cellCenterX(4)); // 7/10（+2日、通常の日移動）
    });
    act(() => {
      dispatchPointerUp(cellCenterX(4));
    });

    const updated = api.getEvents().find((event) => event.id === created.id);
    expect(updated?.allDay).toBe(true);
    expectDateKey(updated?.start, '2026-07-10');
    expectDateKey(updated?.end, '2026-07-12');
    expect(onEventChange).toHaveBeenCalledWith(
      expect.objectContaining({ allDay: true, scope: null }),
    );
  });

  it('繰り返しオカレンスの時間グリッド変換では resolveRecurringScope が呼ばれ、解決したスコープで適用される', async () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const created = api.createEvent({
      title: '休暇',
      start: '2026-07-08',
      allDay: true,
      rrule: 'FREQ=DAILY;COUNT=5',
    });
    const occurrence = api
      .getOccurrences(WIDE_RANGE)
      .find(
        (occ) => occ.eventId === created.id && occ.originalStart.getTime() === occ.start.getTime(),
      );
    if (occurrence === undefined) {
      throw new Error('オカレンスが見つかりません');
    }

    const resolveRecurringScope = vi.fn().mockResolvedValue('this');
    const onEventChange = vi.fn();
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid
        api={api}
        segments={[makeSegment(occurrence)]}
        callbacks={{ resolveRecurringScope, onEventChange }}
        resultRef={resultRef}
      />,
    );
    setupCellRects(container);

    const segment = container.querySelector(`[data-testid="seg-${occurrence.key}"]`);
    if (!(segment instanceof HTMLElement)) {
      throw new Error('セグメント要素が見つかりません');
    }

    const timeGridDay = makeTimeGridDayElement('2026-07-09', { top: 0, height: 1440 });
    vi.spyOn(document, 'elementFromPoint').mockReturnValue(timeGridDay);

    act(() => {
      segment.dispatchEvent(
        new MouseEvent('pointerdown', {
          clientX: cellCenterX(2),
          clientY: 25,
          button: 0,
          bubbles: true,
        }),
      );
    });
    act(() => {
      dispatchPointerMove(cellCenterX(2), 540);
    });
    await act(async () => {
      dispatchPointerUp(cellCenterX(2), 540);
      await flush();
    });

    expect(resolveRecurringScope).toHaveBeenCalledWith(occurrence, 'move');
    const overrides = api.getEvents().filter((event) => event.recurringEventId === created.id);
    expect(overrides).toHaveLength(1);
    expect(overrides[0]?.allDay).toBe(false);
    expect(onEventChange).toHaveBeenCalledTimes(1);
    const change = onEventChange.mock.calls[0]?.[0];
    expect(change?.allDay).toBe(false);
    expect(change?.scope).toBe('this');
  });

  it('editable: false の終日オカレンスは時間グリッド上でもドラッグが開始されない（変換も起きない）', () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const created = api.createEvent({
      title: '固定予定',
      start: '2026-07-08',
      end: '2026-07-10',
      allDay: true,
      editable: false,
    });
    const occurrence = api.getOccurrences(WIDE_RANGE).find((occ) => occ.eventId === created.id);
    if (occurrence === undefined) {
      throw new Error('オカレンスが見つかりません');
    }

    const onEventChange = vi.fn();
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid
        api={api}
        segments={[makeSegment(occurrence)]}
        callbacks={{ onEventChange }}
        resultRef={resultRef}
      />,
    );
    setupCellRects(container);

    const segment = container.querySelector(`[data-testid="seg-${occurrence.key}"]`);
    if (!(segment instanceof HTMLElement)) {
      throw new Error('セグメント要素が見つかりません');
    }

    const timeGridDay = makeTimeGridDayElement('2026-07-09', { top: 0, height: 1440 });
    vi.spyOn(document, 'elementFromPoint').mockReturnValue(timeGridDay);

    act(() => {
      segment.dispatchEvent(
        new MouseEvent('pointerdown', {
          clientX: cellCenterX(2),
          clientY: 25,
          button: 0,
          bubbles: true,
        }),
      );
    });
    act(() => {
      dispatchPointerMove(cellCenterX(2), 540);
    });

    expect(resultRef.current?.isDragging).toBe(false);

    act(() => {
      dispatchPointerUp(cellCenterX(2), 540);
    });

    const updated = api.getEvents().find((event) => event.id === created.id);
    expect(updated?.allDay).toBe(true);
    expect(updated?.start).toBe('2026-07-08');
    expect(onEventChange).not.toHaveBeenCalled();
  });
});

describe('useDayDrag - A キーによる変換（終日 → 時間指定）', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** A キー変換テスト用のカレンダー・オカレンス・DOM を組み立てる共通セットアップ。 */
  function setupKeyConversion(options: {
    event: Parameters<CalendarApi['createEvent']>[0];
    callbacks?: CalendarInteractionCallbacks;
    keyboardTimedConversion?: { rangeStartMinutes: number };
    defaultEventMinutes?: number;
    eventOverlap?: boolean;
    extraEvents?: readonly Parameters<CalendarApi['createEvent']>[0][];
  }): { api: CalendarApi; occurrence: EventOccurrence; segment: HTMLElement } {
    const api = makeCalendarApi({
      timeZone: TOKYO,
      now: () => NOW,
      initialDate: NOW,
      ...(options.defaultEventMinutes !== undefined
        ? { defaultEventMinutes: options.defaultEventMinutes }
        : {}),
      ...(options.eventOverlap !== undefined ? { eventOverlap: options.eventOverlap } : {}),
    });
    for (const extra of options.extraEvents ?? []) {
      api.createEvent(extra);
    }
    const created = api.createEvent(options.event);
    const occurrence = api.getOccurrences(WIDE_RANGE).find((occ) => occ.eventId === created.id);
    if (occurrence === undefined) {
      throw new Error('オカレンスが見つかりません');
    }
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid
        api={api}
        segments={[makeSegment(occurrence)]}
        resultRef={resultRef}
        {...(options.callbacks !== undefined ? { callbacks: options.callbacks } : {})}
        {...(options.keyboardTimedConversion !== undefined
          ? { keyboardTimedConversion: options.keyboardTimedConversion }
          : {})}
      />,
    );
    const segment = container.querySelector(`[data-testid="seg-${occurrence.key}"]`);
    if (!(segment instanceof HTMLElement)) {
      throw new Error('セグメント要素が見つかりません');
    }
    return { api, occurrence, segment };
  }

  it('keyboardTimedConversion 指定時、終日の帯の A キーで開始日の rangeStartMinutes から defaultEventMinutes 分の時間指定イベントに変換される', () => {
    const onEventChange = vi.fn();
    const { api, occurrence, segment } = setupKeyConversion({
      event: { title: '出張', start: '2026-07-08', end: '2026-07-10', allDay: true },
      callbacks: { onEventChange },
      keyboardTimedConversion: { rangeStartMinutes: 480 }, // 08:00
      defaultEventMinutes: 30,
    });
    // 認識されたキーとして既定動作が抑制される（ビュー切替ショートカット等へ届かない）
    expect(fireEvent.keyDown(segment, { key: 'a' })).toBe(false);

    const updated = api.getEvents().find((event) => event.id === occurrence.eventId);
    expect(updated?.allDay).toBe(false);
    const start = updated?.start;
    const end = updated?.end;
    if (!(start instanceof Date) || !(end instanceof Date)) {
      throw new Error('更新後の start/end が Date ではありません');
    }
    const expectedStart = dateFromKey('2026-07-08', TOKYO).getTime() + 8 * 60 * 60 * 1000;
    expect(start.getTime()).toBe(expectedStart);
    expect(end.getTime()).toBe(expectedStart + 30 * 60 * 1000);
    expect(onEventChange).toHaveBeenCalledWith({
      occurrence,
      newRange: { start, end },
      allDay: false,
      scope: null,
      changes: [
        { before: expect.objectContaining({ id: occurrence.eventId }), after: updated, index: 0 },
      ],
    });
  });

  it('大文字の A（Shift 併用や CapsLock）でも変換される', () => {
    const { api, occurrence, segment } = setupKeyConversion({
      event: { title: '休暇', start: '2026-07-08', allDay: true },
      keyboardTimedConversion: { rangeStartMinutes: 0 },
      defaultEventMinutes: 60,
    });

    fireEvent.keyDown(segment, { key: 'A', shiftKey: true });

    const updated = api.getEvents().find((event) => event.id === occurrence.eventId);
    expect(updated?.allDay).toBe(false);
  });

  it('keyboardTimedConversion 未指定（月ビュー等）では A キーは何もせず、既定動作も抑制しない', () => {
    const onEventChange = vi.fn();
    const { api, occurrence, segment } = setupKeyConversion({
      event: { title: '出張', start: '2026-07-08', end: '2026-07-10', allDay: true },
      callbacks: { onEventChange },
    });

    // preventDefault されない（A キーは他のリスナー（ビュー切替ショートカット等）に委ねる）
    expect(fireEvent.keyDown(segment, { key: 'a' })).toBe(true);

    const updated = api.getEvents().find((event) => event.id === occurrence.eventId);
    expect(updated?.allDay).toBe(true);
    expect(updated?.start).toBe('2026-07-08');
    expect(onEventChange).not.toHaveBeenCalled();
  });

  it('終日でない帯（複数日にまたがる時間指定イベント）では A キーは何もせず、既定動作も抑制しない', () => {
    const onEventChange = vi.fn();
    const { api, occurrence, segment } = setupKeyConversion({
      event: { title: '長時間作業', start: '2026-07-08T22:00', end: '2026-07-10T02:00' },
      callbacks: { onEventChange },
      keyboardTimedConversion: { rangeStartMinutes: 0 },
    });

    expect(fireEvent.keyDown(segment, { key: 'a' })).toBe(true);

    const updated = api.getEvents().find((event) => event.id === occurrence.eventId);
    expect(updated?.start).toBe('2026-07-08T22:00');
    expect(onEventChange).not.toHaveBeenCalled();
  });

  it('editable: false の終日イベントは A キーでも変換されない（既定動作の抑制はされる）', () => {
    const onEventChange = vi.fn();
    const { api, occurrence, segment } = setupKeyConversion({
      event: { title: '固定予定', start: '2026-07-08', allDay: true, editable: false },
      callbacks: { onEventChange },
      keyboardTimedConversion: { rangeStartMinutes: 0 },
    });

    expect(fireEvent.keyDown(segment, { key: 'a' })).toBe(false);

    const updated = api.getEvents().find((event) => event.id === occurrence.eventId);
    expect(updated?.allDay).toBe(true);
    expect(onEventChange).not.toHaveBeenCalled();
  });

  it('繰り返しの終日イベントの A キー変換では resolveRecurringScope が action "move" で呼ばれ、this で当該オカレンスだけが変換される', async () => {
    const resolveRecurringScope = vi.fn().mockResolvedValue('this');
    const onEventChange = vi.fn();
    const { api, occurrence, segment } = setupKeyConversion({
      event: { title: '休暇', start: '2026-07-08', allDay: true, rrule: 'FREQ=DAILY;COUNT=5' },
      callbacks: { resolveRecurringScope, onEventChange },
      keyboardTimedConversion: { rangeStartMinutes: 540 }, // 09:00
      defaultEventMinutes: 30,
    });

    await act(async () => {
      fireEvent.keyDown(segment, { key: 'a' });
      await flush();
    });

    expect(resolveRecurringScope).toHaveBeenCalledWith(occurrence, 'move');
    const overrides = api.getEvents().filter((event) => event.recurringEventId !== undefined);
    expect(overrides).toHaveLength(1);
    expect(overrides[0]?.allDay).toBe(false);
    const change = onEventChange.mock.calls[0]?.[0];
    expect(change?.allDay).toBe(false);
    expect(change?.scope).toBe('this');
  });

  it('eventOverlap: false で変換後の時間帯が既存イベントと重なる場合は拒否され、onOperationRejected が action: "convert"・reason: "constraint" で呼ばれる', () => {
    const onOperationRejected = vi.fn();
    const onEventChange = vi.fn();
    const { api, occurrence, segment } = setupKeyConversion({
      event: { title: '出張', start: '2026-07-08', end: '2026-07-09', allDay: true },
      callbacks: { onOperationRejected, onEventChange },
      keyboardTimedConversion: { rangeStartMinutes: 600 }, // 10:00
      defaultEventMinutes: 60,
      eventOverlap: false,
      // 変換先（7/8 10:00〜11:00）と重なる既存の時間指定イベント
      extraEvents: [{ title: '既存', start: '2026-07-08T10:00', end: '2026-07-08T11:00' }],
    });

    fireEvent.keyDown(segment, { key: 'a' });

    expect(onOperationRejected).toHaveBeenCalledTimes(1);
    expect(onOperationRejected).toHaveBeenCalledWith({
      action: 'convert',
      reason: 'constraint',
      occurrence,
    });
    expect(onEventChange).not.toHaveBeenCalled();
    const updated = api.getEvents().find((event) => event.id === occurrence.eventId);
    expect(updated?.allDay).toBe(true);
  });

  it('onBeforeEventChange が false を返すと A キー変換は適用されず、onOperationRejected が action: "convert"・reason: "rejected" で呼ばれる', () => {
    const onBeforeEventChange = vi.fn().mockReturnValue(false);
    const onOperationRejected = vi.fn();
    const onEventChange = vi.fn();
    const { api, occurrence, segment } = setupKeyConversion({
      event: { title: '出張', start: '2026-07-08', end: '2026-07-10', allDay: true },
      callbacks: { onBeforeEventChange, onOperationRejected, onEventChange },
      keyboardTimedConversion: { rangeStartMinutes: 480 },
      defaultEventMinutes: 30,
    });

    fireEvent.keyDown(segment, { key: 'a' });

    expect(onBeforeEventChange).toHaveBeenCalledWith(
      expect.objectContaining({ occurrence, allDay: false, action: 'convert' }),
    );
    expect(onOperationRejected).toHaveBeenCalledWith({
      action: 'convert',
      reason: 'rejected',
      occurrence,
    });
    expect(onEventChange).not.toHaveBeenCalled();
    const updated = api.getEvents().find((event) => event.id === occurrence.eventId);
    expect(updated?.allDay).toBe(true);
  });
});

describe('useDayDrag - 適用前フック（onBeforeSelectRange / onBeforeEventChange / onBeforeEventDelete）', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('onBeforeSelectRange が false を返すと、セルドラッグによる作成は行われず onSelectRange も呼ばれない', () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const onBeforeSelectRange = vi.fn().mockReturnValue(false);
    const onSelectRange = vi.fn();
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid
        api={api}
        callbacks={{ onBeforeSelectRange, onSelectRange }}
        resultRef={resultRef}
      />,
    );
    setupCellRects(container);

    const cell = container.querySelector(`[data-testid="cell-2026-07-08"]`);
    if (!(cell instanceof HTMLElement)) {
      throw new Error('セル要素が見つかりません');
    }

    act(() => {
      cell.dispatchEvent(
        new MouseEvent('pointerdown', {
          clientX: cellCenterX(2),
          clientY: 25,
          button: 0,
          bubbles: true,
        }),
      );
    });
    act(() => {
      dispatchPointerUp(cellCenterX(2));
    });

    expect(onBeforeSelectRange).toHaveBeenCalledTimes(1);
    expect(onBeforeSelectRange.mock.calls[0]?.[0]).toEqual({
      range: { start: dateFromKey('2026-07-08', TOKYO), end: dateFromKey('2026-07-09', TOKYO) },
      allDay: true,
    });
    expect(onSelectRange).not.toHaveBeenCalled();
    expect(api.getEvents()).toHaveLength(0);
  });

  it('onBeforeSelectRange が Promise<false> を返す場合も、解決を待ってから作成が拒否される（省略時は既定の即時作成）', async () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const onBeforeSelectRange = vi.fn().mockResolvedValue(false);
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid api={api} callbacks={{ onBeforeSelectRange }} resultRef={resultRef} />,
    );
    setupCellRects(container);

    const cell = container.querySelector(`[data-testid="cell-2026-07-08"]`);
    if (!(cell instanceof HTMLElement)) {
      throw new Error('セル要素が見つかりません');
    }

    await act(async () => {
      cell.dispatchEvent(
        new MouseEvent('pointerdown', {
          clientX: cellCenterX(2),
          clientY: 25,
          button: 0,
          bubbles: true,
        }),
      );
      dispatchPointerUp(cellCenterX(2));
      await flush();
    });

    expect(api.getEvents()).toHaveLength(0);
  });

  it('onBeforeSelectRange が true を返す（または省略する）と従来どおり即時作成される', () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const onBeforeSelectRange = vi.fn().mockReturnValue(true);
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid api={api} callbacks={{ onBeforeSelectRange }} resultRef={resultRef} />,
    );
    setupCellRects(container);

    const cell = container.querySelector(`[data-testid="cell-2026-07-08"]`);
    if (!(cell instanceof HTMLElement)) {
      throw new Error('セル要素が見つかりません');
    }

    act(() => {
      cell.dispatchEvent(
        new MouseEvent('pointerdown', {
          clientX: cellCenterX(2),
          clientY: 25,
          button: 0,
          bubbles: true,
        }),
      );
    });
    act(() => {
      dispatchPointerUp(cellCenterX(2));
    });

    expect(api.getEvents()).toHaveLength(1);
  });

  it('onBeforeEventChange が false を返すと、セグメントの移動は適用されず onEventChange も呼ばれない', () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const created = api.createEvent({
      title: '出張',
      start: '2026-07-08',
      end: '2026-07-10',
      allDay: true,
    });
    const occurrence = api.getOccurrences(WIDE_RANGE).find((occ) => occ.eventId === created.id);
    if (occurrence === undefined) {
      throw new Error('オカレンスが見つかりません');
    }

    const onBeforeEventChange = vi.fn().mockReturnValue(false);
    const onEventChange = vi.fn();
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid
        api={api}
        segments={[makeSegment(occurrence)]}
        callbacks={{ onBeforeEventChange, onEventChange }}
        resultRef={resultRef}
      />,
    );
    setupCellRects(container);

    const segment = container.querySelector(`[data-testid="seg-${occurrence.key}"]`);
    if (!(segment instanceof HTMLElement)) {
      throw new Error('セグメント要素が見つかりません');
    }

    act(() => {
      segment.dispatchEvent(
        new MouseEvent('pointerdown', {
          clientX: cellCenterX(2),
          clientY: 25,
          button: 0,
          bubbles: true,
        }),
      );
    });
    act(() => {
      dispatchPointerMove(cellCenterX(4)); // 7/10（+2日）
    });
    act(() => {
      dispatchPointerUp(cellCenterX(4));
    });

    expect(onBeforeEventChange).toHaveBeenCalledTimes(1);
    expect(onBeforeEventChange.mock.calls[0]?.[0]).toEqual({
      occurrence,
      range: { start: dateFromKey('2026-07-10', TOKYO), end: dateFromKey('2026-07-12', TOKYO) },
      allDay: true,
      action: 'move',
    });
    expect(onEventChange).not.toHaveBeenCalled();
    const updated = api.getEvents().find((event) => event.id === created.id);
    expect(updated?.start).toBe('2026-07-08');
  });

  it('繰り返しセグメントの移動で onBeforeEventChange が Promise<false> を返すと、resolveRecurringScope は呼ばれず適用もされない', async () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const created = api.createEvent({
      title: '朝会',
      start: '2026-07-08T09:00',
      rrule: 'FREQ=DAILY;COUNT=5',
    });
    const occurrence = api
      .getOccurrences(WIDE_RANGE)
      .find(
        (occ) => occ.eventId === created.id && occ.originalStart.getTime() === occ.start.getTime(),
      );
    if (occurrence === undefined) {
      throw new Error('オカレンスが見つかりません');
    }

    const onBeforeEventChange = vi.fn().mockResolvedValue(false);
    const resolveRecurringScope = vi.fn().mockResolvedValue('this');
    const onEventChange = vi.fn();
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid
        api={api}
        segments={[makeSegment(occurrence)]}
        callbacks={{ onBeforeEventChange, resolveRecurringScope, onEventChange }}
        resultRef={resultRef}
      />,
    );
    setupCellRects(container);

    const segment = container.querySelector(`[data-testid="seg-${occurrence.key}"]`);
    if (!(segment instanceof HTMLElement)) {
      throw new Error('セグメント要素が見つかりません');
    }

    act(() => {
      segment.dispatchEvent(
        new MouseEvent('pointerdown', {
          clientX: cellCenterX(2),
          clientY: 25,
          button: 0,
          bubbles: true,
        }),
      );
    });
    act(() => {
      dispatchPointerMove(cellCenterX(3)); // 7/9（+1日）
    });
    await act(async () => {
      dispatchPointerUp(cellCenterX(3));
      await flush();
    });

    expect(resolveRecurringScope).not.toHaveBeenCalled();
    expect(onEventChange).not.toHaveBeenCalled();
    expect(api.getEvents()).toEqual([created]);
  });

  it('onBeforeEventChange が false を返すと、時間グリッドへの変換ドラッグ（action: "convert"）も適用されない', () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const created = api.createEvent({
      title: '出張',
      start: '2026-07-08',
      end: '2026-07-10',
      allDay: true,
    });
    const occurrence = api.getOccurrences(WIDE_RANGE).find((occ) => occ.eventId === created.id);
    if (occurrence === undefined) {
      throw new Error('オカレンスが見つかりません');
    }

    const onBeforeEventChange = vi.fn().mockReturnValue(false);
    const onEventChange = vi.fn();
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid
        api={api}
        segments={[makeSegment(occurrence)]}
        callbacks={{ onBeforeEventChange, onEventChange }}
        resultRef={resultRef}
      />,
    );
    setupCellRects(container);

    const segment = container.querySelector(`[data-testid="seg-${occurrence.key}"]`);
    if (!(segment instanceof HTMLElement)) {
      throw new Error('セグメント要素が見つかりません');
    }

    const timeGridDay = makeTimeGridDayElement('2026-07-11', { top: 0, height: 1440 });
    vi.spyOn(document, 'elementFromPoint').mockReturnValue(timeGridDay);

    act(() => {
      segment.dispatchEvent(
        new MouseEvent('pointerdown', {
          clientX: cellCenterX(2),
          clientY: 25,
          button: 0,
          bubbles: true,
        }),
      );
    });
    act(() => {
      dispatchPointerMove(cellCenterX(2), 600); // 10:00 相当
    });
    act(() => {
      dispatchPointerUp(cellCenterX(2), 600);
    });

    expect(onBeforeEventChange).toHaveBeenCalledWith(
      expect.objectContaining({ occurrence, allDay: false, action: 'convert' }),
    );
    expect(onEventChange).not.toHaveBeenCalled();
    const updated = api.getEvents().find((event) => event.id === created.id);
    expect(updated?.allDay).toBe(true);
  });

  it('onBeforeEventDelete が false を返すと、キーボード削除は適用されず onEventDelete も呼ばれない', async () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const created = api.createEvent({
      title: '出張',
      start: '2026-07-08',
      end: '2026-07-10',
      allDay: true,
    });
    const occurrence = api.getOccurrences(WIDE_RANGE).find((occ) => occ.eventId === created.id);
    if (occurrence === undefined) {
      throw new Error('オカレンスが見つかりません');
    }

    const onBeforeEventDelete = vi.fn().mockReturnValue(false);
    const onEventDelete = vi.fn();
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid
        api={api}
        segments={[makeSegment(occurrence)]}
        callbacks={{ onBeforeEventDelete, onEventDelete }}
        resultRef={resultRef}
      />,
    );

    const segment = container.querySelector(`[data-testid="seg-${occurrence.key}"]`);
    if (!(segment instanceof HTMLElement)) {
      throw new Error('セグメント要素が見つかりません');
    }

    await act(async () => {
      segment.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
      await flush();
    });

    expect(onBeforeEventDelete).toHaveBeenCalledWith(occurrence);
    expect(onEventDelete).not.toHaveBeenCalled();
    expect(api.getEvents()).toHaveLength(1);
  });

  it('繰り返しオカレンスの削除で onBeforeEventDelete が Promise<false> を返すと、resolveRecurringScope は呼ばれず削除もされない', async () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const created = api.createEvent({
      title: '朝会',
      start: '2026-07-08T09:00',
      rrule: 'FREQ=DAILY;COUNT=5',
    });
    const occurrence = api
      .getOccurrences(WIDE_RANGE)
      .find(
        (occ) => occ.eventId === created.id && occ.originalStart.getTime() === occ.start.getTime(),
      );
    if (occurrence === undefined) {
      throw new Error('オカレンスが見つかりません');
    }

    const onBeforeEventDelete = vi.fn().mockResolvedValue(false);
    const resolveRecurringScope = vi.fn().mockResolvedValue('all');
    const onEventDelete = vi.fn();
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid
        api={api}
        segments={[makeSegment(occurrence)]}
        callbacks={{ onBeforeEventDelete, resolveRecurringScope, onEventDelete }}
        resultRef={resultRef}
      />,
    );

    const segment = container.querySelector(`[data-testid="seg-${occurrence.key}"]`);
    if (!(segment instanceof HTMLElement)) {
      throw new Error('セグメント要素が見つかりません');
    }

    await act(async () => {
      segment.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true }));
      await flush();
    });

    expect(resolveRecurringScope).not.toHaveBeenCalled();
    expect(onEventDelete).not.toHaveBeenCalled();
    expect(api.getEvents()).toEqual([created]);
  });

  it('onBeforeEventChange が false を返すと、Shift+矢印キーによるリサイズ（action: "resize"）も適用されない', async () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const created = api.createEvent({
      title: '出張',
      start: '2026-07-08',
      end: '2026-07-10',
      allDay: true,
    });
    const occurrence = api.getOccurrences(WIDE_RANGE).find((occ) => occ.eventId === created.id);
    if (occurrence === undefined) {
      throw new Error('オカレンスが見つかりません');
    }

    const onBeforeEventChange = vi.fn().mockReturnValue(false);
    const onEventChange = vi.fn();
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid
        api={api}
        segments={[makeSegment(occurrence)]}
        callbacks={{ onBeforeEventChange, onEventChange }}
        resultRef={resultRef}
      />,
    );

    const segment = container.querySelector(`[data-testid="seg-${occurrence.key}"]`);
    if (!(segment instanceof HTMLElement)) {
      throw new Error('セグメント要素が見つかりません');
    }

    await act(async () => {
      segment.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true }),
      );
      await flush();
    });

    expect(onBeforeEventChange).toHaveBeenCalledWith(expect.objectContaining({ action: 'resize' }));
    expect(onEventChange).not.toHaveBeenCalled();
    const updated = api.getEvents().find((event) => event.id === created.id);
    expect(updated?.end).toBe('2026-07-10');
  });
});

describe('useDayDrag - 宣言的な重なり・配置制約', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('既定値（eventOverlap: true・eventConstraint 未指定）では previewInvalid が常に false のまま従来どおり移動できる', () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    api.createEvent({ title: '既存', start: '2026-07-10', end: '2026-07-12', allDay: true });
    const moving = api.createEvent({
      title: '移動対象',
      start: '2026-07-06',
      end: '2026-07-07',
      allDay: true,
    });
    const occurrence = api.getOccurrences(WIDE_RANGE).find((occ) => occ.eventId === moving.id);
    if (occurrence === undefined) {
      throw new Error('オカレンスが見つかりません');
    }

    const onEventChange = vi.fn();
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid
        api={api}
        segments={[makeSegment(occurrence)]}
        callbacks={{ onEventChange }}
        resultRef={resultRef}
      />,
    );
    setupCellRects(container);

    const segment = container.querySelector(`[data-testid="seg-${occurrence.key}"]`);
    if (!(segment instanceof HTMLElement)) {
      throw new Error('セグメント要素が見つかりません');
    }

    act(() => {
      segment.dispatchEvent(
        new MouseEvent('pointerdown', {
          clientX: cellCenterX(0),
          clientY: 25,
          button: 0,
          bubbles: true,
        }),
      );
    });
    act(() => {
      dispatchPointerMove(cellCenterX(4)); // 7/10 相当（既存イベントと重なる）
    });
    expect(resultRef.current?.previewInvalid).toBe(false);
    act(() => {
      dispatchPointerUp(cellCenterX(4));
    });

    expect(onEventChange).toHaveBeenCalledTimes(1);
    const updated = api.getEvents().find((event) => event.id === moving.id);
    expectDateKey(updated?.start, '2026-07-10');
  });

  it('eventOverlap: false では既存の終日イベントと重なる移動が拒否され、previewInvalid が true になる', () => {
    const api = makeCalendarApi({
      timeZone: TOKYO,
      now: () => NOW,
      initialDate: NOW,
      eventOverlap: false,
    });
    api.createEvent({ title: '既存', start: '2026-07-10', end: '2026-07-12', allDay: true });
    const moving = api.createEvent({
      title: '移動対象',
      start: '2026-07-06',
      end: '2026-07-07',
      allDay: true,
    });
    const occurrence = api.getOccurrences(WIDE_RANGE).find((occ) => occ.eventId === moving.id);
    if (occurrence === undefined) {
      throw new Error('オカレンスが見つかりません');
    }

    const onEventChange = vi.fn();
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid
        api={api}
        segments={[makeSegment(occurrence)]}
        callbacks={{ onEventChange }}
        resultRef={resultRef}
      />,
    );
    setupCellRects(container);

    const segment = container.querySelector(`[data-testid="seg-${occurrence.key}"]`);
    if (!(segment instanceof HTMLElement)) {
      throw new Error('セグメント要素が見つかりません');
    }

    act(() => {
      segment.dispatchEvent(
        new MouseEvent('pointerdown', {
          clientX: cellCenterX(0),
          clientY: 25,
          button: 0,
          bubbles: true,
        }),
      );
    });
    act(() => {
      dispatchPointerMove(cellCenterX(4)); // 7/10 相当（既存イベントと重なる）
    });
    expect(resultRef.current?.previewInvalid).toBe(true);
    act(() => {
      dispatchPointerUp(cellCenterX(4));
    });

    expect(onEventChange).not.toHaveBeenCalled();
    const updated = api.getEvents().find((event) => event.id === moving.id);
    expect(updated?.start).toBe('2026-07-06');
  });

  it('週ビューの終日行では、eventOverlap: false のもとで既存の時間指定イベントとの重なりも拒否される', () => {
    const api = makeCalendarApi({
      timeZone: TOKYO,
      now: () => NOW,
      initialDate: NOW,
      initialView: 'week',
      eventOverlap: false,
    });
    // 表示中の週（7/12〜7/18）内に時間指定イベント（終日行のブロッカー対象になるべき存在）
    api.createEvent({ title: '既存会議', start: '2026-07-12T10:00', end: '2026-07-12T11:00' });
    const moving = api.createEvent({
      title: '移動対象',
      start: '2026-07-06',
      end: '2026-07-07',
      allDay: true,
    });
    const occurrence = api.getOccurrences(WIDE_RANGE).find((occ) => occ.eventId === moving.id);
    if (occurrence === undefined) {
      throw new Error('オカレンスが見つかりません');
    }

    const onEventChange = vi.fn();
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid
        api={api}
        segments={[makeSegment(occurrence)]}
        callbacks={{ onEventChange }}
        resultRef={resultRef}
      />,
    );
    setupCellRects(container);

    const segment = container.querySelector(`[data-testid="seg-${occurrence.key}"]`);
    if (!(segment instanceof HTMLElement)) {
      throw new Error('セグメント要素が見つかりません');
    }

    act(() => {
      segment.dispatchEvent(
        new MouseEvent('pointerdown', {
          clientX: cellCenterX(0),
          clientY: 25,
          button: 0,
          bubbles: true,
        }),
      );
    });
    act(() => {
      dispatchPointerMove(cellCenterX(6)); // 7/12 相当（時間指定イベントと同じ日 = 絶対区間が重なる）
    });
    expect(resultRef.current?.previewInvalid).toBe(true);
    act(() => {
      dispatchPointerUp(cellCenterX(6));
    });

    expect(onEventChange).not.toHaveBeenCalled();
    const updated = api.getEvents().find((event) => event.id === moving.id);
    expect(updated?.start).toBe('2026-07-06');
  });

  it('週ビューの終日行では、slotMinTime/slotMaxTime の表示時間帯外にある時間指定イベントとの重なりも拒否される（ビューモデルに描画されない予定が対象）', () => {
    const api = makeCalendarApi({
      timeZone: TOKYO,
      now: () => NOW,
      initialDate: NOW,
      initialView: 'week',
      eventOverlap: false,
      slotMinTime: '08:00',
      slotMaxTime: '18:00',
    });
    // 表示時間帯（08:00〜18:00）外なので time-grid-view.ts の buildDayItems で
    // day.items から除外されるが、絶対時刻としては終日イベントの移動先（7/12）と重なる。
    api.createEvent({
      title: '既存夜イベント',
      start: '2026-07-12T20:00',
      end: '2026-07-12T21:00',
    });
    const moving = api.createEvent({
      title: '移動対象',
      start: '2026-07-06',
      end: '2026-07-07',
      allDay: true,
    });
    const occurrence = api.getOccurrences(WIDE_RANGE).find((occ) => occ.eventId === moving.id);
    if (occurrence === undefined) {
      throw new Error('オカレンスが見つかりません');
    }

    const onEventChange = vi.fn();
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid
        api={api}
        segments={[makeSegment(occurrence)]}
        callbacks={{ onEventChange }}
        resultRef={resultRef}
      />,
    );
    setupCellRects(container);

    const segment = container.querySelector(`[data-testid="seg-${occurrence.key}"]`);
    if (!(segment instanceof HTMLElement)) {
      throw new Error('セグメント要素が見つかりません');
    }

    act(() => {
      segment.dispatchEvent(
        new MouseEvent('pointerdown', {
          clientX: cellCenterX(0),
          clientY: 25,
          button: 0,
          bubbles: true,
        }),
      );
    });
    act(() => {
      dispatchPointerMove(cellCenterX(6)); // 7/12 相当（表示時間帯外の既存イベントと絶対時刻で重なる）
    });
    expect(resultRef.current?.previewInvalid).toBe(true);
    act(() => {
      dispatchPointerUp(cellCenterX(6));
    });

    expect(onEventChange).not.toHaveBeenCalled();
    const updated = api.getEvents().find((event) => event.id === moving.id);
    expect(updated?.start).toBe('2026-07-06');
  });

  it('動かす側のみ overlap: true でも、重ねられる側が既定（拒否）なら eventOverlap: false のもとで拒否される', () => {
    const api = makeCalendarApi({
      timeZone: TOKYO,
      now: () => NOW,
      initialDate: NOW,
      eventOverlap: false,
    });
    api.createEvent({ title: '既存', start: '2026-07-10', end: '2026-07-12', allDay: true });
    const moving = api.createEvent({
      title: '移動対象',
      start: '2026-07-06',
      end: '2026-07-07',
      allDay: true,
      overlap: true,
    });
    const occurrence = api.getOccurrences(WIDE_RANGE).find((occ) => occ.eventId === moving.id);
    if (occurrence === undefined) {
      throw new Error('オカレンスが見つかりません');
    }

    const onEventChange = vi.fn();
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid
        api={api}
        segments={[makeSegment(occurrence)]}
        callbacks={{ onEventChange }}
        resultRef={resultRef}
      />,
    );
    setupCellRects(container);

    const segment = container.querySelector(`[data-testid="seg-${occurrence.key}"]`);
    if (!(segment instanceof HTMLElement)) {
      throw new Error('セグメント要素が見つかりません');
    }

    act(() => {
      segment.dispatchEvent(
        new MouseEvent('pointerdown', {
          clientX: cellCenterX(0),
          clientY: 25,
          button: 0,
          bubbles: true,
        }),
      );
    });
    act(() => {
      dispatchPointerUp(cellCenterX(4));
    });

    expect(onEventChange).not.toHaveBeenCalled();
  });

  it('動かす側・重ねられる側の両方が overlap: true なら、eventOverlap: false でも重ねられる（双方向セマンティクス）', () => {
    const api = makeCalendarApi({
      timeZone: TOKYO,
      now: () => NOW,
      initialDate: NOW,
      eventOverlap: false,
    });
    api.createEvent({
      title: '既存',
      start: '2026-07-10',
      end: '2026-07-12',
      allDay: true,
      overlap: true,
    });
    const moving = api.createEvent({
      title: '移動対象',
      start: '2026-07-06',
      end: '2026-07-07',
      allDay: true,
      overlap: true,
    });
    const occurrence = api.getOccurrences(WIDE_RANGE).find((occ) => occ.eventId === moving.id);
    if (occurrence === undefined) {
      throw new Error('オカレンスが見つかりません');
    }

    const onEventChange = vi.fn();
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid
        api={api}
        segments={[makeSegment(occurrence)]}
        callbacks={{ onEventChange }}
        resultRef={resultRef}
      />,
    );
    setupCellRects(container);

    const segment = container.querySelector(`[data-testid="seg-${occurrence.key}"]`);
    if (!(segment instanceof HTMLElement)) {
      throw new Error('セグメント要素が見つかりません');
    }

    act(() => {
      segment.dispatchEvent(
        new MouseEvent('pointerdown', {
          clientX: cellCenterX(0),
          clientY: 25,
          button: 0,
          bubbles: true,
        }),
      );
    });
    act(() => {
      dispatchPointerMove(cellCenterX(4));
    });
    expect(resultRef.current?.previewInvalid).toBe(false);
    act(() => {
      dispatchPointerUp(cellCenterX(4));
    });

    expect(onEventChange).toHaveBeenCalledTimes(1);
    const updated = api.getEvents().find((event) => event.id === moving.id);
    expectDateKey(updated?.start, '2026-07-10');
  });

  it("eventConstraint: 'businessHours' は時間指定イベントの帯移動に適用され、営業時間外の曜日への移動は拒否される（allDay: false 扱い）", () => {
    const api = makeCalendarApi({
      timeZone: TOKYO,
      now: () => NOW,
      initialDate: NOW,
      eventConstraint: 'businessHours',
      businessHours: [{ daysOfWeek: [1, 2, 3, 4, 5], startTime: '09:00', endTime: '18:00' }],
    });
    const created = api.createEvent({
      title: 'MTG',
      start: '2026-07-08T09:00',
      end: '2026-07-08T10:00',
    });
    const occurrence = api.getOccurrences(WIDE_RANGE).find((occ) => occ.eventId === created.id);
    if (occurrence === undefined) {
      throw new Error('オカレンスが見つかりません');
    }

    const onEventChange = vi.fn();
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid
        api={api}
        segments={[makeSegment(occurrence)]}
        callbacks={{ onEventChange }}
        resultRef={resultRef}
      />,
    );
    setupCellRects(container);

    const segment = container.querySelector(`[data-testid="seg-${occurrence.key}"]`);
    if (!(segment instanceof HTMLElement)) {
      throw new Error('セグメント要素が見つかりません');
    }

    act(() => {
      segment.dispatchEvent(
        new MouseEvent('pointerdown', {
          clientX: cellCenterX(2),
          clientY: 25,
          button: 0,
          bubbles: true,
        }),
      );
    });
    act(() => {
      dispatchPointerMove(cellCenterX(5)); // 2026-07-11（土）へ。09:00〜10:00 の現地時刻は維持される
    });
    expect(resultRef.current?.previewInvalid).toBe(true);
    act(() => {
      dispatchPointerUp(cellCenterX(5));
    });

    expect(onEventChange).not.toHaveBeenCalled();
    expect(api.getEvents().find((event) => event.id === created.id)?.start).toBe(
      '2026-07-08T09:00',
    );
  });

  it("eventConstraint: 'businessHours' でも営業時間内の曜日への移動は許可される", () => {
    const api = makeCalendarApi({
      timeZone: TOKYO,
      now: () => NOW,
      initialDate: NOW,
      eventConstraint: 'businessHours',
      businessHours: [{ daysOfWeek: [1, 2, 3, 4, 5], startTime: '09:00', endTime: '18:00' }],
    });
    const created = api.createEvent({
      title: 'MTG',
      start: '2026-07-08T09:00',
      end: '2026-07-08T10:00',
    });
    const occurrence = api.getOccurrences(WIDE_RANGE).find((occ) => occ.eventId === created.id);
    if (occurrence === undefined) {
      throw new Error('オカレンスが見つかりません');
    }

    const onEventChange = vi.fn();
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid
        api={api}
        segments={[makeSegment(occurrence)]}
        callbacks={{ onEventChange }}
        resultRef={resultRef}
      />,
    );
    setupCellRects(container);

    const segment = container.querySelector(`[data-testid="seg-${occurrence.key}"]`);
    if (!(segment instanceof HTMLElement)) {
      throw new Error('セグメント要素が見つかりません');
    }

    act(() => {
      segment.dispatchEvent(
        new MouseEvent('pointerdown', {
          clientX: cellCenterX(2),
          clientY: 25,
          button: 0,
          bubbles: true,
        }),
      );
    });
    act(() => {
      dispatchPointerMove(cellCenterX(3)); // 2026-07-09（木）
    });
    expect(resultRef.current?.previewInvalid).toBe(false);
    act(() => {
      dispatchPointerUp(cellCenterX(3));
    });

    expect(onEventChange).toHaveBeenCalledTimes(1);
    const updated = api.getEvents().find((event) => event.id === created.id)?.start;
    expect(updated).toBeInstanceOf(Date);
    if (!(updated instanceof Date)) {
      throw new Error('Date ではありません');
    }
    // 現地時刻 09:00 を維持したまま 7/8 → 7/9 に日付だけ 1 日ずれる
    expect(updated.getTime()).toBe(occurrence.start.getTime() + 24 * 60 * 60 * 1000);
  });

  it('終日イベントには eventConstraint が適用されない（営業時間外の曜日でも移動できる）', () => {
    const api = makeCalendarApi({
      timeZone: TOKYO,
      now: () => NOW,
      initialDate: NOW,
      eventConstraint: 'businessHours',
      businessHours: [{ daysOfWeek: [1, 2, 3, 4, 5], startTime: '09:00', endTime: '18:00' }],
    });
    const created = api.createEvent({
      title: '出張',
      start: '2026-07-08',
      end: '2026-07-09',
      allDay: true,
    });
    const occurrence = api.getOccurrences(WIDE_RANGE).find((occ) => occ.eventId === created.id);
    if (occurrence === undefined) {
      throw new Error('オカレンスが見つかりません');
    }

    const onEventChange = vi.fn();
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid
        api={api}
        segments={[makeSegment(occurrence)]}
        callbacks={{ onEventChange }}
        resultRef={resultRef}
      />,
    );
    setupCellRects(container);

    const segment = container.querySelector(`[data-testid="seg-${occurrence.key}"]`);
    if (!(segment instanceof HTMLElement)) {
      throw new Error('セグメント要素が見つかりません');
    }

    act(() => {
      segment.dispatchEvent(
        new MouseEvent('pointerdown', {
          clientX: cellCenterX(2),
          clientY: 25,
          button: 0,
          bubbles: true,
        }),
      );
    });
    act(() => {
      dispatchPointerMove(cellCenterX(5)); // 2026-07-11（土）
    });
    expect(resultRef.current?.previewInvalid).toBe(false);
    act(() => {
      dispatchPointerUp(cellCenterX(5));
    });

    expect(onEventChange).toHaveBeenCalledTimes(1);
  });

  it('時間グリッドへの変換ドラッグでも、変換後の時間帯が既存イベントと重なる場合は拒否される（eventOverlap: false）', () => {
    const api = makeCalendarApi({
      timeZone: TOKYO,
      now: () => NOW,
      initialDate: NOW,
      snapMinutes: 15,
      defaultEventMinutes: 60,
      eventOverlap: false,
    });
    api.createEvent({ title: '既存会議', start: '2026-07-11T09:30', end: '2026-07-11T11:00' });
    const created = api.createEvent({
      title: '出張',
      start: '2026-07-08',
      end: '2026-07-10',
      allDay: true,
    });
    const occurrence = api.getOccurrences(WIDE_RANGE).find((occ) => occ.eventId === created.id);
    if (occurrence === undefined) {
      throw new Error('オカレンスが見つかりません');
    }

    const onEventChange = vi.fn();
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid
        api={api}
        segments={[makeSegment(occurrence)]}
        callbacks={{ onEventChange }}
        resultRef={resultRef}
      />,
    );
    setupCellRects(container);

    const segment = container.querySelector(`[data-testid="seg-${occurrence.key}"]`);
    if (!(segment instanceof HTMLElement)) {
      throw new Error('セグメント要素が見つかりません');
    }

    const timeGridDay = makeTimeGridDayElement('2026-07-11', { top: 0, height: 1440 });
    vi.spyOn(document, 'elementFromPoint').mockReturnValue(timeGridDay);

    act(() => {
      segment.dispatchEvent(
        new MouseEvent('pointerdown', {
          clientX: cellCenterX(2),
          clientY: 25,
          button: 0,
          bubbles: true,
        }),
      );
    });
    act(() => {
      dispatchPointerMove(cellCenterX(2), 600); // 10:00 相当（既存会議 09:30〜11:00 と重なる）
    });
    expect(resultRef.current?.isDragging).toBe(true);
    act(() => {
      dispatchPointerUp(cellCenterX(2), 600);
    });

    expect(onEventChange).not.toHaveBeenCalled();
    const updated = api.getEvents().find((event) => event.id === created.id);
    expect(updated?.allDay).toBe(true);
  });

  it('セルの空きドラッグによる新規作成も eventOverlap: false による拒否の対象になる', () => {
    const api = makeCalendarApi({
      timeZone: TOKYO,
      now: () => NOW,
      initialDate: NOW,
      eventOverlap: false,
    });
    api.createEvent({ title: '既存', start: '2026-07-10', end: '2026-07-11', allDay: true });

    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(<TestGrid api={api} resultRef={resultRef} />);
    setupCellRects(container);

    const cell710 = container.querySelector('[data-testid="cell-2026-07-10"]');
    if (!(cell710 instanceof HTMLElement)) {
      throw new Error('セル要素が見つかりません');
    }

    act(() => {
      cell710.dispatchEvent(
        new MouseEvent('pointerdown', {
          clientX: cellCenterX(4),
          clientY: 25,
          button: 0,
          bubbles: true,
        }),
      );
    });
    act(() => {
      dispatchPointerMove(cellCenterX(4)); // 同じセル内でも pointermove でプレビューが計算される
    });
    expect(resultRef.current?.previewInvalid).toBe(true);
    act(() => {
      dispatchPointerUp(cellCenterX(4));
    });

    // 既存の 1 件のみで、新規作成は行われない
    expect(api.getEvents()).toHaveLength(1);
  });

  it('矢印キーによる移動も eventOverlap: false による拒否の対象になる', () => {
    const api = makeCalendarApi({
      timeZone: TOKYO,
      now: () => NOW,
      initialDate: NOW,
      eventOverlap: false,
    });
    api.createEvent({ title: '既存', start: '2026-07-10', end: '2026-07-11', allDay: true });
    const created = api.createEvent({
      title: '移動対象',
      start: '2026-07-09',
      end: '2026-07-10',
      allDay: true,
    });
    const occurrence = api.getOccurrences(WIDE_RANGE).find((occ) => occ.eventId === created.id);
    if (occurrence === undefined) {
      throw new Error('オカレンスが見つかりません');
    }

    const onEventChange = vi.fn();
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid
        api={api}
        segments={[makeSegment(occurrence)]}
        callbacks={{ onEventChange }}
        resultRef={resultRef}
      />,
    );

    const segment = container.querySelector(`[data-testid="seg-${occurrence.key}"]`);
    if (!(segment instanceof HTMLElement)) {
      throw new Error('セグメント要素が見つかりません');
    }

    // ArrowRight で 7/9 → 7/10（既存イベントと重なる）
    act(() => {
      segment.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    });

    expect(onEventChange).not.toHaveBeenCalled();
    expect(api.getEvents().find((event) => event.id === created.id)?.start).toBe('2026-07-09');
  });
});

describe('useDayDrag - 拒否通知（onOperationRejected）', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('eventOverlap: false によるセグメント移動の拒否で、reason: "constraint" で呼ばれる', () => {
    const api = makeCalendarApi({
      timeZone: TOKYO,
      now: () => NOW,
      initialDate: NOW,
      eventOverlap: false,
    });
    api.createEvent({ title: '既存', start: '2026-07-10', end: '2026-07-12', allDay: true });
    const moving = api.createEvent({
      title: '移動対象',
      start: '2026-07-06',
      end: '2026-07-07',
      allDay: true,
    });
    const occurrence = api.getOccurrences(WIDE_RANGE).find((occ) => occ.eventId === moving.id);
    if (occurrence === undefined) {
      throw new Error('オカレンスが見つかりません');
    }

    const onOperationRejected = vi.fn();
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid
        api={api}
        segments={[makeSegment(occurrence)]}
        callbacks={{ onOperationRejected }}
        resultRef={resultRef}
      />,
    );
    setupCellRects(container);

    const segment = container.querySelector(`[data-testid="seg-${occurrence.key}"]`);
    if (!(segment instanceof HTMLElement)) {
      throw new Error('セグメント要素が見つかりません');
    }

    act(() => {
      segment.dispatchEvent(
        new MouseEvent('pointerdown', {
          clientX: cellCenterX(0),
          clientY: 25,
          button: 0,
          bubbles: true,
        }),
      );
    });
    act(() => {
      dispatchPointerMove(cellCenterX(4)); // 7/10 相当（既存イベントと重なる）
    });
    act(() => {
      dispatchPointerUp(cellCenterX(4));
    });

    const expected: OperationRejection = { action: 'move', reason: 'constraint', occurrence };
    expect(onOperationRejected).toHaveBeenCalledTimes(1);
    expect(onOperationRejected).toHaveBeenCalledWith(expected);
  });

  it('onBeforeEventChange が false を返すセグメント移動の拒否で、reason: "rejected" で呼ばれる', () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const created = api.createEvent({
      title: '出張',
      start: '2026-07-08',
      end: '2026-07-10',
      allDay: true,
    });
    const occurrence = api.getOccurrences(WIDE_RANGE).find((occ) => occ.eventId === created.id);
    if (occurrence === undefined) {
      throw new Error('オカレンスが見つかりません');
    }

    const onBeforeEventChange = vi.fn().mockReturnValue(false);
    const onOperationRejected = vi.fn();
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid
        api={api}
        segments={[makeSegment(occurrence)]}
        callbacks={{ onBeforeEventChange, onOperationRejected }}
        resultRef={resultRef}
      />,
    );
    setupCellRects(container);

    const segment = container.querySelector(`[data-testid="seg-${occurrence.key}"]`);
    if (!(segment instanceof HTMLElement)) {
      throw new Error('セグメント要素が見つかりません');
    }

    act(() => {
      segment.dispatchEvent(
        new MouseEvent('pointerdown', {
          clientX: cellCenterX(2),
          clientY: 25,
          button: 0,
          bubbles: true,
        }),
      );
    });
    act(() => {
      dispatchPointerMove(cellCenterX(4)); // 7/10（+2日）
    });
    act(() => {
      dispatchPointerUp(cellCenterX(4));
    });

    const expected: OperationRejection = { action: 'move', reason: 'rejected', occurrence };
    expect(onOperationRejected).toHaveBeenCalledTimes(1);
    expect(onOperationRejected).toHaveBeenCalledWith(expected);
  });

  it('eventOverlap: false によるセルの空きドラッグ作成の拒否で、reason: "constraint"・occurrence 省略で呼ばれる', () => {
    const api = makeCalendarApi({
      timeZone: TOKYO,
      now: () => NOW,
      initialDate: NOW,
      eventOverlap: false,
    });
    api.createEvent({ title: '既存', start: '2026-07-10', end: '2026-07-11', allDay: true });

    const onOperationRejected = vi.fn();
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid api={api} callbacks={{ onOperationRejected }} resultRef={resultRef} />,
    );
    setupCellRects(container);

    const cell710 = container.querySelector('[data-testid="cell-2026-07-10"]');
    if (!(cell710 instanceof HTMLElement)) {
      throw new Error('セル要素が見つかりません');
    }

    act(() => {
      cell710.dispatchEvent(
        new MouseEvent('pointerdown', {
          clientX: cellCenterX(4),
          clientY: 25,
          button: 0,
          bubbles: true,
        }),
      );
    });
    act(() => {
      dispatchPointerMove(cellCenterX(4));
    });
    act(() => {
      dispatchPointerUp(cellCenterX(4));
    });

    const expected: OperationRejection = { action: 'create', reason: 'constraint' };
    expect(onOperationRejected).toHaveBeenCalledTimes(1);
    expect(onOperationRejected).toHaveBeenCalledWith(expected);
  });

  it('onBeforeSelectRange が false を返すセルドラッグ作成の拒否で、reason: "rejected"・occurrence 省略で呼ばれる', () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const onBeforeSelectRange = vi.fn().mockReturnValue(false);
    const onOperationRejected = vi.fn();
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid
        api={api}
        callbacks={{ onBeforeSelectRange, onOperationRejected }}
        resultRef={resultRef}
      />,
    );
    setupCellRects(container);

    const cell = container.querySelector(`[data-testid="cell-2026-07-08"]`);
    if (!(cell instanceof HTMLElement)) {
      throw new Error('セル要素が見つかりません');
    }

    act(() => {
      cell.dispatchEvent(
        new MouseEvent('pointerdown', {
          clientX: cellCenterX(2),
          clientY: 25,
          button: 0,
          bubbles: true,
        }),
      );
    });
    act(() => {
      dispatchPointerUp(cellCenterX(2));
    });

    const expected: OperationRejection = { action: 'create', reason: 'rejected' };
    expect(onOperationRejected).toHaveBeenCalledTimes(1);
    expect(onOperationRejected).toHaveBeenCalledWith(expected);
  });

  it('eventOverlap: false による時間グリッドへの変換ドラッグの拒否で、action: "convert"・reason: "constraint" で呼ばれる', () => {
    const api = makeCalendarApi({
      timeZone: TOKYO,
      now: () => NOW,
      initialDate: NOW,
      snapMinutes: 15,
      defaultEventMinutes: 60,
      eventOverlap: false,
    });
    api.createEvent({ title: '既存会議', start: '2026-07-11T09:30', end: '2026-07-11T11:00' });
    const created = api.createEvent({
      title: '出張',
      start: '2026-07-08',
      end: '2026-07-10',
      allDay: true,
    });
    const occurrence = api.getOccurrences(WIDE_RANGE).find((occ) => occ.eventId === created.id);
    if (occurrence === undefined) {
      throw new Error('オカレンスが見つかりません');
    }

    const onOperationRejected = vi.fn();
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid
        api={api}
        segments={[makeSegment(occurrence)]}
        callbacks={{ onOperationRejected }}
        resultRef={resultRef}
      />,
    );
    setupCellRects(container);

    const segment = container.querySelector(`[data-testid="seg-${occurrence.key}"]`);
    if (!(segment instanceof HTMLElement)) {
      throw new Error('セグメント要素が見つかりません');
    }

    const timeGridDay = makeTimeGridDayElement('2026-07-11', { top: 0, height: 1440 });
    vi.spyOn(document, 'elementFromPoint').mockReturnValue(timeGridDay);

    act(() => {
      segment.dispatchEvent(
        new MouseEvent('pointerdown', {
          clientX: cellCenterX(2),
          clientY: 25,
          button: 0,
          bubbles: true,
        }),
      );
    });
    act(() => {
      dispatchPointerMove(cellCenterX(2), 600); // 10:00 相当（既存会議 09:30〜11:00 と重なる）
    });
    act(() => {
      dispatchPointerUp(cellCenterX(2), 600);
    });

    const expected: OperationRejection = { action: 'convert', reason: 'constraint', occurrence };
    expect(onOperationRejected).toHaveBeenCalledTimes(1);
    expect(onOperationRejected).toHaveBeenCalledWith(expected);
  });

  it('onBeforeEventChange が false を返す時間グリッドへの変換ドラッグの拒否で、action: "convert"・reason: "rejected" で呼ばれる', () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const created = api.createEvent({
      title: '出張',
      start: '2026-07-08',
      end: '2026-07-10',
      allDay: true,
    });
    const occurrence = api.getOccurrences(WIDE_RANGE).find((occ) => occ.eventId === created.id);
    if (occurrence === undefined) {
      throw new Error('オカレンスが見つかりません');
    }

    const onBeforeEventChange = vi.fn().mockReturnValue(false);
    const onOperationRejected = vi.fn();
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid
        api={api}
        segments={[makeSegment(occurrence)]}
        callbacks={{ onBeforeEventChange, onOperationRejected }}
        resultRef={resultRef}
      />,
    );
    setupCellRects(container);

    const segment = container.querySelector(`[data-testid="seg-${occurrence.key}"]`);
    if (!(segment instanceof HTMLElement)) {
      throw new Error('セグメント要素が見つかりません');
    }

    const timeGridDay = makeTimeGridDayElement('2026-07-11', { top: 0, height: 1440 });
    vi.spyOn(document, 'elementFromPoint').mockReturnValue(timeGridDay);

    act(() => {
      segment.dispatchEvent(
        new MouseEvent('pointerdown', {
          clientX: cellCenterX(2),
          clientY: 25,
          button: 0,
          bubbles: true,
        }),
      );
    });
    act(() => {
      dispatchPointerMove(cellCenterX(2), 600); // 10:00 相当
    });
    act(() => {
      dispatchPointerUp(cellCenterX(2), 600);
    });

    const expected: OperationRejection = { action: 'convert', reason: 'rejected', occurrence };
    expect(onOperationRejected).toHaveBeenCalledTimes(1);
    expect(onOperationRejected).toHaveBeenCalledWith(expected);
  });

  it('onBeforeEventDelete が false を返すキーボード削除の拒否で、action: "delete"・reason: "rejected" で呼ばれる', async () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const created = api.createEvent({
      title: '出張',
      start: '2026-07-08',
      end: '2026-07-10',
      allDay: true,
    });
    const occurrence = api.getOccurrences(WIDE_RANGE).find((occ) => occ.eventId === created.id);
    if (occurrence === undefined) {
      throw new Error('オカレンスが見つかりません');
    }

    const onBeforeEventDelete = vi.fn().mockReturnValue(false);
    const onOperationRejected = vi.fn();
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid
        api={api}
        segments={[makeSegment(occurrence)]}
        callbacks={{ onBeforeEventDelete, onOperationRejected }}
        resultRef={resultRef}
      />,
    );

    const segment = container.querySelector(`[data-testid="seg-${occurrence.key}"]`);
    if (!(segment instanceof HTMLElement)) {
      throw new Error('セグメント要素が見つかりません');
    }

    await act(async () => {
      segment.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
      await flush();
    });

    const expected: OperationRejection = { action: 'delete', reason: 'rejected', occurrence };
    expect(onOperationRejected).toHaveBeenCalledTimes(1);
    expect(onOperationRejected).toHaveBeenCalledWith(expected);
  });

  it('境界: 正常にセグメント移動が確定した場合は呼ばれない', () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const created = api.createEvent({
      title: '出張',
      start: '2026-07-08',
      end: '2026-07-10',
      allDay: true,
    });
    const occurrence = api.getOccurrences(WIDE_RANGE).find((occ) => occ.eventId === created.id);
    if (occurrence === undefined) {
      throw new Error('オカレンスが見つかりません');
    }

    const onOperationRejected = vi.fn();
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid
        api={api}
        segments={[makeSegment(occurrence)]}
        callbacks={{ onOperationRejected }}
        resultRef={resultRef}
      />,
    );
    setupCellRects(container);

    const segment = container.querySelector(`[data-testid="seg-${occurrence.key}"]`);
    if (!(segment instanceof HTMLElement)) {
      throw new Error('セグメント要素が見つかりません');
    }

    act(() => {
      segment.dispatchEvent(
        new MouseEvent('pointerdown', {
          clientX: cellCenterX(2),
          clientY: 25,
          button: 0,
          bubbles: true,
        }),
      );
    });
    act(() => {
      dispatchPointerMove(cellCenterX(4)); // 7/10（+2日）
    });
    act(() => {
      dispatchPointerUp(cellCenterX(4));
    });

    expectDateKey(api.getEvents().find((event) => event.id === created.id)?.start, '2026-07-10');
    expect(onOperationRejected).not.toHaveBeenCalled();
  });

  it('境界: editable: false のオカレンスへのキーボード削除試行（早期 return）では呼ばれない', async () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const created = api.createEvent({
      title: '出張',
      start: '2026-07-08',
      end: '2026-07-10',
      allDay: true,
      editable: false,
    });
    const occurrence = api.getOccurrences(WIDE_RANGE).find((occ) => occ.eventId === created.id);
    if (occurrence === undefined) {
      throw new Error('オカレンスが見つかりません');
    }

    const onOperationRejected = vi.fn();
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid
        api={api}
        segments={[makeSegment(occurrence)]}
        callbacks={{ onOperationRejected }}
        resultRef={resultRef}
      />,
    );

    const segment = container.querySelector(`[data-testid="seg-${occurrence.key}"]`);
    if (!(segment instanceof HTMLElement)) {
      throw new Error('セグメント要素が見つかりません');
    }

    await act(async () => {
      segment.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
      await flush();
    });

    expect(api.getEvents()).toHaveLength(1);
    expect(onOperationRejected).not.toHaveBeenCalled();
  });

  it('境界: 繰り返しセグメントの移動で resolveRecurringScope が null を返しキャンセルされた場合は呼ばれない', async () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const created = api.createEvent({
      title: '朝会',
      start: '2026-07-08T09:00',
      rrule: 'FREQ=DAILY;COUNT=5',
    });
    const occurrence = api
      .getOccurrences(WIDE_RANGE)
      .find(
        (occ) => occ.eventId === created.id && occ.originalStart.getTime() === occ.start.getTime(),
      );
    if (occurrence === undefined) {
      throw new Error('オカレンスが見つかりません');
    }

    const resolveRecurringScope = vi.fn().mockResolvedValue(null);
    const onOperationRejected = vi.fn();
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid
        api={api}
        segments={[makeSegment(occurrence)]}
        callbacks={{ resolveRecurringScope, onOperationRejected }}
        resultRef={resultRef}
      />,
    );
    setupCellRects(container);

    const segment = container.querySelector(`[data-testid="seg-${occurrence.key}"]`);
    if (!(segment instanceof HTMLElement)) {
      throw new Error('セグメント要素が見つかりません');
    }

    act(() => {
      segment.dispatchEvent(
        new MouseEvent('pointerdown', {
          clientX: cellCenterX(2),
          clientY: 25,
          button: 0,
          bubbles: true,
        }),
      );
    });
    act(() => {
      dispatchPointerMove(cellCenterX(3));
    });
    await act(async () => {
      dispatchPointerUp(cellCenterX(3));
      await flush();
    });

    expect(resolveRecurringScope).toHaveBeenCalledTimes(1);
    expect(onOperationRejected).not.toHaveBeenCalled();
  });
});

describe('useDayDrag - ドラッグ直後の click 抑制の有効範囲', () => {
  /** 要素へ主ボタンの pointerdown をディスパッチする。 */
  function pressPointer(element: HTMLElement, clientX: number): void {
    act(() => {
      element.dispatchEvent(
        new MouseEvent('pointerdown', { clientX, clientY: 25, button: 0, bubbles: true }),
      );
    });
  }

  /** 終日の予定 1 件（7/9）を帯として描画し、7/6 のセルと帯の要素を返す。 */
  function renderGridWithSegment(callbacks: CalendarInteractionCallbacks): {
    cell: HTMLElement;
    segment: HTMLElement;
  } {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const created = api.createEvent({
      title: '出張',
      start: '2026-07-09',
      end: '2026-07-10',
      allDay: true,
    });
    const occurrence = api.getOccurrences(WIDE_RANGE).find((occ) => occ.eventId === created.id);
    if (occurrence === undefined) {
      throw new Error('オカレンスが見つかりません');
    }
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid
        api={api}
        segments={[makeSegment(occurrence)]}
        callbacks={callbacks}
        resultRef={resultRef}
      />,
    );
    setupCellRects(container);
    const cell = container.querySelector('[data-testid="cell-2026-07-06"]');
    const segment = container.querySelector(`[data-testid="seg-${occurrence.key}"]`);
    if (!(cell instanceof HTMLElement) || !(segment instanceof HTMLElement)) {
      throw new Error('要素が見つかりません');
    }
    return { cell, segment };
  }

  /** 7/6 のセルで作成ドラッグを始め、Escape でキャンセルしてからボタンを離す。 */
  function cancelCreateDragWithEscape(cell: HTMLElement): void {
    pressPointer(cell, cellCenterX(0));
    act(() => {
      dispatchPointerMove(cellCenterX(1));
    });
    act(() => {
      dispatchEscape();
    });
    act(() => {
      dispatchPointerUp(cellCenterX(1));
    });
    // ボタンを離した位置は空きセルのため、ブラウザの click は帯には届かない
    fireEvent.click(cell);
  }

  it('セルの作成ドラッグを Escape でキャンセルした後、帯を押して離したときの click で onEventClick が呼ばれる', () => {
    const onEventClick = vi.fn();
    const onSelectRange = vi.fn();
    const { cell, segment } = renderGridWithSegment({ onEventClick, onSelectRange });
    cancelCreateDragWithEscape(cell);
    expect(onSelectRange).not.toHaveBeenCalled();

    pressPointer(segment, cellCenterX(3));
    act(() => {
      dispatchPointerUp(cellCenterX(3));
    });
    fireEvent.click(segment);

    expect(onEventClick).toHaveBeenCalledTimes(1);
  });

  it.each([['Enter'], [' ']])(
    'セルの作成ドラッグを Escape でキャンセルした後、帯の %j キーで onEventClick が呼ばれる',
    (key) => {
      const onEventClick = vi.fn();
      const { cell, segment } = renderGridWithSegment({ onEventClick, onSelectRange: vi.fn() });
      cancelCreateDragWithEscape(cell);

      fireEvent.keyDown(segment, { key });

      expect(onEventClick).toHaveBeenCalledTimes(1);
    },
  );
});

describe('useDayDrag - 動かしてから元の日へ戻して離した場合', () => {
  /** 要素へ主ボタンの pointerdown をディスパッチする。 */
  function pressPointer(element: HTMLElement, clientX: number): void {
    act(() => {
      element.dispatchEvent(
        new MouseEvent('pointerdown', { clientX, clientY: 25, button: 0, bubbles: true }),
      );
    });
  }

  it('繰り返しの帯では、適用前フック・スコープ解決・onEventChange のいずれも呼ばれず、イベントも変更されない', async () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const created = api.createEvent({
      title: '週次',
      start: '2026-07-08',
      end: '2026-07-09',
      allDay: true,
      rrule: 'FREQ=WEEKLY;COUNT=4',
    });
    const firstDay = dateFromKey('2026-07-08', TOKYO).getTime();
    const occurrence = api
      .getOccurrences(WIDE_RANGE)
      .find((occ) => occ.eventId === created.id && occ.start.getTime() === firstDay);
    if (occurrence === undefined) {
      throw new Error('オカレンスが見つかりません');
    }
    const eventsBefore = api.getEvents();
    const onEventChange = vi.fn();
    const onBeforeEventChange = vi.fn().mockReturnValue(true);
    const resolveRecurringScope = vi.fn().mockResolvedValue('this');
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid
        api={api}
        segments={[makeSegment(occurrence)]}
        callbacks={{ onEventChange, onBeforeEventChange, resolveRecurringScope }}
        resultRef={resultRef}
      />,
    );
    setupCellRects(container);
    const segment = container.querySelector(`[data-testid="seg-${occurrence.key}"]`);
    if (!(segment instanceof HTMLElement)) {
      throw new Error('セグメント要素が見つかりません');
    }

    pressPointer(segment, cellCenterX(2)); // 7/8
    act(() => {
      dispatchPointerMove(cellCenterX(4)); // 7/10 へ
    });
    act(() => {
      dispatchPointerMove(cellCenterX(2)); // 7/8 へ戻す
    });
    await act(async () => {
      dispatchPointerUp(cellCenterX(2));
      await flush();
    });

    expect(onBeforeEventChange).not.toHaveBeenCalled();
    expect(resolveRecurringScope).not.toHaveBeenCalled();
    expect(onEventChange).not.toHaveBeenCalled();
    expect(api.getEvents()).toEqual(eventsBefore);
  });

  it('単発の帯の移動では onEventChange が呼ばれず、直後に帯へ届く click でも onEventClick は呼ばれない', () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const created = api.createEvent({
      title: '出張',
      start: '2026-07-08',
      end: '2026-07-10',
      allDay: true,
    });
    const occurrence = api.getOccurrences(WIDE_RANGE).find((occ) => occ.eventId === created.id);
    if (occurrence === undefined) {
      throw new Error('オカレンスが見つかりません');
    }
    const eventsBefore = api.getEvents();
    const onEventChange = vi.fn();
    const onEventClick = vi.fn();
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid
        api={api}
        segments={[makeSegment(occurrence)]}
        callbacks={{ onEventChange, onEventClick }}
        resultRef={resultRef}
      />,
    );
    setupCellRects(container);
    const segment = container.querySelector(`[data-testid="seg-${occurrence.key}"]`);
    if (!(segment instanceof HTMLElement)) {
      throw new Error('セグメント要素が見つかりません');
    }

    pressPointer(segment, cellCenterX(2));
    act(() => {
      dispatchPointerMove(cellCenterX(5));
    });
    act(() => {
      dispatchPointerMove(cellCenterX(2));
    });
    act(() => {
      dispatchPointerUp(cellCenterX(2));
    });
    fireEvent.click(segment);

    expect(onEventChange).not.toHaveBeenCalled();
    expect(api.getEvents()).toEqual(eventsBefore);
    expect(onEventClick).not.toHaveBeenCalled();
  });

  it('右端のリサイズで元の終了日へ戻して離した場合も onEventChange は呼ばれない', () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const created = api.createEvent({
      title: '出張',
      start: '2026-07-08',
      end: '2026-07-10',
      allDay: true,
    });
    const occurrence = api.getOccurrences(WIDE_RANGE).find((occ) => occ.eventId === created.id);
    if (occurrence === undefined) {
      throw new Error('オカレンスが見つかりません');
    }
    const eventsBefore = api.getEvents();
    const onEventChange = vi.fn();
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid
        api={api}
        segments={[makeSegment(occurrence)]}
        callbacks={{ onEventChange }}
        resultRef={resultRef}
        renderResizeHandles
      />,
    );
    setupCellRects(container);
    const handle = container.querySelector(`[data-testid="resize-end-${occurrence.key}"]`);
    if (!(handle instanceof HTMLElement)) {
      throw new Error('リサイズハンドルが見つかりません');
    }

    pressPointer(handle, cellCenterX(3)); // 最終日 7/9
    act(() => {
      dispatchPointerMove(cellCenterX(5)); // 7/11 まで伸ばす
    });
    act(() => {
      dispatchPointerMove(cellCenterX(3)); // 7/9 へ戻す
    });
    act(() => {
      dispatchPointerUp(cellCenterX(3));
    });

    expect(onEventChange).not.toHaveBeenCalled();
    expect(api.getEvents()).toEqual(eventsBefore);
  });
});

describe('useDayDrag - ドラッグプレビューの後始末', () => {
  /** 要素へ主ボタンの pointerdown をディスパッチする。 */
  function pressPointer(element: HTMLElement, clientX: number): void {
    act(() => {
      element.dispatchEvent(
        new MouseEvent('pointerdown', { clientX, clientY: 25, button: 0, bubbles: true }),
      );
    });
  }

  /** 終日の予定を 2 件（7/8・7/12）作り、それぞれの帯を描画する。 */
  function renderTwoSegments(callbacks: CalendarInteractionCallbacks): {
    api: CalendarApi;
    firstSegment: HTMLElement;
    secondSegment: HTMLElement;
    secondKey: string;
  } {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const first = api.createEvent({
      title: '先に動かす予定',
      start: '2026-07-08',
      end: '2026-07-09',
      allDay: true,
    });
    const second = api.createEvent({
      title: '後から動かす予定',
      start: '2026-07-12',
      end: '2026-07-13',
      allDay: true,
    });
    const occurrences = api.getOccurrences(WIDE_RANGE);
    const firstOccurrence = occurrences.find((occ) => occ.eventId === first.id);
    const secondOccurrence = occurrences.find((occ) => occ.eventId === second.id);
    if (firstOccurrence === undefined || secondOccurrence === undefined) {
      throw new Error('オカレンスが見つかりません');
    }
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container } = render(
      <TestGrid
        api={api}
        segments={[makeSegment(firstOccurrence), makeSegment(secondOccurrence)]}
        callbacks={callbacks}
        resultRef={resultRef}
      />,
    );
    setupCellRects(container);
    const firstSegment = container.querySelector(`[data-testid="seg-${firstOccurrence.key}"]`);
    const secondSegment = container.querySelector(`[data-testid="seg-${secondOccurrence.key}"]`);
    if (!(firstSegment instanceof HTMLElement) || !(secondSegment instanceof HTMLElement)) {
      throw new Error('セグメント要素が見つかりません');
    }
    return { api, firstSegment, secondSegment, secondKey: secondOccurrence.key };
  }

  it('ドラッグ中にフックがアンマウントされると、ストアの dragPreview が消える', () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { container, unmount } = render(<TestGrid api={api} resultRef={resultRef} />);
    setupCellRects(container);
    const cell = container.querySelector('[data-testid="cell-2026-07-08"]');
    if (!(cell instanceof HTMLElement)) {
      throw new Error('セル要素が見つかりません');
    }

    pressPointer(cell, cellCenterX(2));
    act(() => {
      dispatchPointerMove(cellCenterX(4));
    });
    expect(api.getState().dragPreview).not.toBeNull();

    act(() => {
      unmount();
    });

    expect(api.getState().dragPreview).toBeNull();
  });

  it('ドラッグしていないフックのアンマウントでは、他の操作が設定した dragPreview を消さない', () => {
    const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
    const resultRef: { current: DayDragHandlers | null } = { current: null };
    const { unmount } = render(<TestGrid api={api} resultRef={resultRef} />);
    const preview = {
      kind: 'create',
      occurrenceKey: null,
      range: {
        start: dateFromKey('2026-07-08', TOKYO),
        end: dateFromKey('2026-07-09', TOKYO),
      },
      allDay: true,
    } as const;
    act(() => {
      api.setDragPreview(preview);
    });

    act(() => {
      unmount();
    });

    expect(api.getState().dragPreview).toEqual(preview);
  });

  it('非同期の適用前フックが保留中に始めた次のドラッグのプレビューは、先の確定処理が完了しても消えない', async () => {
    let resolveGate: (allowed: boolean) => void = () => {};
    const onBeforeEventChange = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          resolveGate = resolve;
        }),
    );
    const { api, firstSegment, secondSegment, secondKey } = renderTwoSegments({
      onBeforeEventChange,
    });

    // 1 件目（7/8）を 7/9 へ移動して離す（適用前フックの解決待ち）
    pressPointer(firstSegment, cellCenterX(2));
    act(() => {
      dispatchPointerMove(cellCenterX(3));
    });
    act(() => {
      dispatchPointerUp(cellCenterX(3));
    });
    expect(onBeforeEventChange).toHaveBeenCalledTimes(1);

    // 保留中に 2 件目（7/12）のドラッグを始める
    pressPointer(secondSegment, cellCenterX(6));
    act(() => {
      dispatchPointerMove(cellCenterX(7));
    });
    expect(api.getState().dragPreview?.occurrenceKey).toBe(secondKey);

    // 1 件目の適用前フックが解決する（2 件目のドラッグは継続中）
    await act(async () => {
      resolveGate(true);
      await flush();
    });

    expect(api.getEvents()[0]?.start).toBe('2026-07-09');
    expect(api.getState().dragPreview?.occurrenceKey).toBe(secondKey);
    act(() => {
      dispatchEscape();
    });
  });

  it('矢印キー移動の適用前フックが保留中に始めたドラッグのプレビューは、キー操作の確定処理が完了しても消えない', async () => {
    let resolveGate: (allowed: boolean) => void = () => {};
    const onBeforeEventChange = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          resolveGate = resolve;
        }),
    );
    const { api, firstSegment, secondSegment, secondKey } = renderTwoSegments({
      onBeforeEventChange,
    });

    fireEvent.keyDown(firstSegment, { key: 'ArrowRight' });
    expect(onBeforeEventChange).toHaveBeenCalledTimes(1);

    pressPointer(secondSegment, cellCenterX(6));
    act(() => {
      dispatchPointerMove(cellCenterX(7));
    });
    expect(api.getState().dragPreview?.occurrenceKey).toBe(secondKey);

    await act(async () => {
      resolveGate(true);
      await flush();
    });

    expect(api.getEvents()[0]?.start).toBe('2026-07-09');
    expect(api.getState().dragPreview?.occurrenceKey).toBe(secondKey);
    act(() => {
      dispatchEscape();
    });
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
 * ポインタイベントを作る。`pointer` を渡した場合は識別情報（`pointerId` / `isPrimary`）を
 * 持たせる。他のヘルパと同じく `MouseEvent` を土台にする（`PointerEvent` の実装有無に依存しない）。
 */
function pointerEventOf(type: string, clientX: number, pointer?: PointerIdentity): MouseEvent {
  const event = new MouseEvent(type, {
    clientX,
    clientY: 25,
    button: 0,
    bubbles: true,
    cancelable: true,
  });
  if (pointer !== undefined) {
    Object.defineProperty(event, 'pointerId', { value: pointer.pointerId });
    Object.defineProperty(event, 'isPrimary', { value: pointer.isPrimary });
    // 指（タッチ）のポインタとして作る。機器の種類が空のイベントは合成イベントとみなされる
    Object.defineProperty(event, 'pointerType', { value: 'touch' });
  }
  return event;
}

/** ポインタイベントを `target` へディスパッチする（同期）。 */
function dispatchTo(target: EventTarget, event: Event): void {
  act(() => {
    target.dispatchEvent(event);
  });
}

/**
 * 7/8〜7/9（2 日間）の終日の帯を 1 本持つグリッドを描画する（左右端のリサイズハンドル付き）。
 * セル矩形は {@link setupCellRects} の固定配置。
 */
function renderBand(
  options: { callbacks?: CalendarInteractionCallbacks; editable?: boolean } = {},
): {
  api: CalendarApi;
  container: HTMLElement;
  eventId: string;
  segment: HTMLElement;
  cell: (dayKey: string) => HTMLElement;
  handle: (edge: 'start' | 'end') => HTMLElement;
} {
  const api = makeCalendarApi({ timeZone: TOKYO, now: () => NOW, initialDate: NOW });
  const created = api.createEvent({
    title: '出張',
    start: '2026-07-08',
    end: '2026-07-10',
    allDay: true,
    ...(options.editable !== undefined ? { editable: options.editable } : {}),
  });
  const occurrence = api.getOccurrences(WIDE_RANGE).find((occ) => occ.eventId === created.id);
  if (occurrence === undefined) {
    throw new Error('オカレンスが見つかりません');
  }
  const resultRef: { current: DayDragHandlers | null } = { current: null };
  const { container } = render(
    <TestGrid
      api={api}
      segments={[makeSegment(occurrence)]}
      renderResizeHandles
      resultRef={resultRef}
      {...(options.callbacks !== undefined ? { callbacks: options.callbacks } : {})}
    />,
  );
  setupCellRects(container);
  const find = (testId: string): HTMLElement => {
    const element = container.querySelector(`[data-testid="${testId}"]`);
    if (!(element instanceof HTMLElement)) {
      throw new Error(`要素が見つかりません: ${testId}`);
    }
    return element;
  };
  return {
    api,
    container,
    eventId: created.id,
    segment: find(`seg-${occurrence.key}`),
    cell: (dayKey) => find(`cell-${dayKey}`),
    handle: (edge) => find(`resize-${edge}-${occurrence.key}`),
  };
}

describe('useDayDrag - 帯を押したときのフォーカス', () => {
  it('帯の pointerdown で、その帯にフォーカスが移る', () => {
    const { segment } = renderBand();

    dispatchTo(segment, pointerEventOf('pointerdown', cellCenterX(2)));

    expect(document.activeElement).toBe(segment);
    dispatchTo(document, pointerEventOf('pointerup', cellCenterX(2)));
  });

  it('フォーカスの移動でスクロールを起こさない（preventScroll を指定する）', () => {
    const { segment } = renderBand();
    const focus = vi.spyOn(segment, 'focus');

    dispatchTo(segment, pointerEventOf('pointerdown', cellCenterX(2)));

    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
    dispatchTo(document, pointerEventOf('pointerup', cellCenterX(2)));
  });

  it('帯の pointerdown の既定動作は抑止したままにする（帯の中のテキスト選択を始めさせない）', () => {
    const { segment } = renderBand();
    const down = pointerEventOf('pointerdown', cellCenterX(2));

    dispatchTo(segment, down);

    expect(down.defaultPrevented).toBe(true);
    dispatchTo(document, pointerEventOf('pointerup', cellCenterX(2)));
  });

  it('リサイズハンドルの pointerdown でも、ハンドルが属する帯にフォーカスが移る', () => {
    const { segment, handle } = renderBand();

    dispatchTo(handle('end'), pointerEventOf('pointerdown', cellCenterX(3)));

    expect(document.activeElement).toBe(segment);
    dispatchTo(document, pointerEventOf('pointerup', cellCenterX(3)));
  });

  it('editable: false の帯の pointerdown は既定動作を抑止しない（ブラウザ既定のフォーカス移動に任せる）', () => {
    const { segment } = renderBand({ editable: false });
    const down = pointerEventOf('pointerdown', cellCenterX(2));

    dispatchTo(segment, down);

    expect(down.defaultPrevented).toBe(false);
  });
});

describe('useDayDrag - ドラッグ中の帯の data-koyomi-dragging', () => {
  it('移動ドラッグ中の帯に付き、離すと外れる', () => {
    const { segment } = renderBand();

    dispatchTo(segment, pointerEventOf('pointerdown', cellCenterX(2)));
    dispatchTo(document, pointerEventOf('pointermove', cellCenterX(4)));
    expect(segment.getAttribute('data-koyomi-dragging')).toBe('true');

    dispatchTo(document, pointerEventOf('pointerup', cellCenterX(4)));
    expect(segment.hasAttribute('data-koyomi-dragging')).toBe(false);
  });

  it('終了側のリサイズドラッグ中の帯にも付き、離すと外れる', () => {
    const { segment, handle } = renderBand();

    dispatchTo(handle('end'), pointerEventOf('pointerdown', cellCenterX(3)));
    dispatchTo(document, pointerEventOf('pointermove', cellCenterX(5)));
    expect(segment.getAttribute('data-koyomi-dragging')).toBe('true');

    dispatchTo(document, pointerEventOf('pointerup', cellCenterX(5)));
    expect(segment.hasAttribute('data-koyomi-dragging')).toBe(false);
  });

  it('開始側のリサイズドラッグ中の帯にも付く', () => {
    const { segment, handle } = renderBand();

    dispatchTo(handle('start'), pointerEventOf('pointerdown', cellCenterX(2)));
    dispatchTo(document, pointerEventOf('pointermove', cellCenterX(1)));

    expect(segment.getAttribute('data-koyomi-dragging')).toBe('true');
    dispatchTo(document, pointerEventOf('pointerup', cellCenterX(1)));
  });

  it('セルの作成ドラッグ中は、既存の帯には付かない', () => {
    const { segment, cell } = renderBand();

    dispatchTo(cell('2026-07-12'), pointerEventOf('pointerdown', cellCenterX(6)));
    dispatchTo(document, pointerEventOf('pointermove', cellCenterX(7)));

    expect(segment.hasAttribute('data-koyomi-dragging')).toBe(false);
    dispatchTo(document, pointerEventOf('pointerup', cellCenterX(7)));
  });
});

describe('useDayDrag - 複数のポインタ（マルチタッチ）', () => {
  it('主ポインタでない pointerdown ではセルの範囲選択が始まらない', () => {
    const onSelectRange = vi.fn();
    const { api, cell } = renderBand({ callbacks: { onSelectRange } });
    const down = pointerEventOf('pointerdown', cellCenterX(6), SECOND_POINTER);

    dispatchTo(cell('2026-07-12'), down);
    dispatchTo(document, pointerEventOf('pointermove', cellCenterX(7), SECOND_POINTER));
    expect(api.getState().dragPreview).toBeNull();
    dispatchTo(document, pointerEventOf('pointerup', cellCenterX(7), SECOND_POINTER));

    expect(onSelectRange).not.toHaveBeenCalled();
    // 既定動作も抑止しない（ドラッグとして扱っていないため）
    expect(down.defaultPrevented).toBe(false);
  });

  it('主ポインタでない pointerdown では帯の移動もリサイズも始まらず、フォーカスも移さない', () => {
    const onEventChange = vi.fn();
    const { api, eventId, segment, handle } = renderBand({ callbacks: { onEventChange } });
    const down = pointerEventOf('pointerdown', cellCenterX(2), SECOND_POINTER);

    dispatchTo(segment, down);
    dispatchTo(document, pointerEventOf('pointermove', cellCenterX(4), SECOND_POINTER));
    dispatchTo(document, pointerEventOf('pointerup', cellCenterX(4), SECOND_POINTER));
    dispatchTo(handle('end'), pointerEventOf('pointerdown', cellCenterX(3), SECOND_POINTER));
    dispatchTo(document, pointerEventOf('pointermove', cellCenterX(5), SECOND_POINTER));
    dispatchTo(document, pointerEventOf('pointerup', cellCenterX(5), SECOND_POINTER));

    expect(onEventChange).not.toHaveBeenCalled();
    const unchanged = api.getEvents().find((event) => event.id === eventId);
    expectDateKey(unchanged?.start, '2026-07-08');
    expectDateKey(unchanged?.end, '2026-07-10');
    expect(down.defaultPrevented).toBe(false);
    expect(document.activeElement).not.toBe(segment);
  });

  it('帯の移動ドラッグ中に 2 本目の指が別のセルに触れて離れても、ドラッグは続き、範囲選択は起きない', () => {
    const onSelectRange = vi.fn();
    const onEventChange = vi.fn();
    const { api, eventId, segment, cell } = renderBand({
      callbacks: { onSelectRange, onEventChange },
    });

    dispatchTo(segment, pointerEventOf('pointerdown', cellCenterX(2), FIRST_POINTER));
    dispatchTo(document, pointerEventOf('pointermove', cellCenterX(3), FIRST_POINTER)); // +1 日

    // 2 本目の指が 7/13 のセルに触れて、すぐ離れる
    dispatchTo(cell('2026-07-13'), pointerEventOf('pointerdown', cellCenterX(7), SECOND_POINTER));
    dispatchTo(document, pointerEventOf('pointerup', cellCenterX(7), SECOND_POINTER));

    expect(onSelectRange).not.toHaveBeenCalled();
    expect(onEventChange).not.toHaveBeenCalled();
    expect(api.getState().dragPreview?.kind).toBe('move');

    // 1 本目の指を離すと、その位置で移動が確定する
    dispatchTo(document, pointerEventOf('pointerup', cellCenterX(3), FIRST_POINTER));
    expect(onEventChange).toHaveBeenCalledTimes(1);
    const moved = api.getEvents().find((event) => event.id === eventId);
    expectDateKey(moved?.start, '2026-07-09');
    expectDateKey(moved?.end, '2026-07-11');
  });

  it('進行中のドラッグは、別のポインタの pointermove / pointercancel を無視する', () => {
    const { api, segment } = renderBand();

    dispatchTo(segment, pointerEventOf('pointerdown', cellCenterX(2), FIRST_POINTER));
    dispatchTo(document, pointerEventOf('pointermove', cellCenterX(3), FIRST_POINTER)); // +1 日
    dispatchTo(document, pointerEventOf('pointermove', cellCenterX(7), SECOND_POINTER));
    dispatchTo(document, pointerEventOf('pointercancel', 0, SECOND_POINTER));

    expect(api.getState().dragPreview?.range).toEqual({
      start: dateFromKey('2026-07-09', TOKYO),
      end: dateFromKey('2026-07-11', TOKYO),
    });
    dispatchTo(document, pointerEventOf('pointerup', cellCenterX(3), FIRST_POINTER));
  });

  it('ポインタ ID を持たないイベントは、進行中のドラッグのポインタのものとして扱う', () => {
    const { api, eventId, segment } = renderBand();

    dispatchTo(segment, pointerEventOf('pointerdown', cellCenterX(2), FIRST_POINTER));
    dispatchTo(document, pointerEventOf('pointermove', cellCenterX(3)));
    dispatchTo(document, pointerEventOf('pointerup', cellCenterX(3)));

    const moved = api.getEvents().find((event) => event.id === eventId);
    expectDateKey(moved?.start, '2026-07-09');
    expectDateKey(moved?.end, '2026-07-11');
  });
});

describe('useDayDrag - 書字方向が RTL の文書でのキーボード操作', () => {
  beforeEach(() => {
    document.documentElement.dir = 'rtl';
  });

  afterEach(() => {
    document.documentElement.removeAttribute('dir');
  });

  /** 帯へキーを送り、送信後のイベントの開始日・終了日（日付キー）を返す。 */
  function pressOnBand(init: KeyboardEventInit): { start: unknown; end: unknown } {
    const { api, eventId, segment } = renderBand();
    dispatchTo(segment, new KeyboardEvent('keydown', { ...init, bubbles: true }));
    const event = api.getEvents().find((candidate) => candidate.id === eventId);
    return { start: event?.start, end: event?.end };
  }

  it('← は翌日へ移動する（日セルが右から左へ並ぶため、画面上の左隣は翌日）', () => {
    expect(pressOnBand({ key: 'ArrowLeft' })).toEqual({ start: '2026-07-09', end: '2026-07-11' });
  });

  it('→ は前日へ移動する（画面上の右隣は前日）', () => {
    expect(pressOnBand({ key: 'ArrowRight' })).toEqual({ start: '2026-07-07', end: '2026-07-09' });
  });

  it('Shift+← は終了日を 1 日延ばす（帯の終了端は画面上の左側）', () => {
    expect(pressOnBand({ key: 'ArrowLeft', shiftKey: true })).toEqual({
      start: '2026-07-08',
      end: '2026-07-11',
    });
  });

  it('Shift+→ は終了日を 1 日縮める', () => {
    expect(pressOnBand({ key: 'ArrowRight', shiftKey: true })).toEqual({
      start: '2026-07-08',
      end: '2026-07-09',
    });
  });

  it('↓ の 7 日後への移動は書字方向に依存しない', () => {
    expect(pressOnBand({ key: 'ArrowDown' })).toEqual({ start: '2026-07-15', end: '2026-07-17' });
  });

  it('↑ の 7 日前への移動は書字方向に依存しない', () => {
    expect(pressOnBand({ key: 'ArrowUp' })).toEqual({ start: '2026-07-01', end: '2026-07-03' });
  });
});

describe('useDayDrag - ポインタを止めたままセルがスクロールした場合', () => {
  /**
   * 全セルの矩形を、横方向のスクロール量 `offset.x` の分だけ左へずらして返すようにする
   * （ページやスクロールコンテナがスクロールして、止まっているポインタの直下のセルが変わる状況）。
   */
  function mockScrollableCells(container: HTMLElement): { x: number } {
    const offset = { x: 0 };
    DAY_KEYS.forEach((key, index) => {
      const element = container.querySelector(`[data-testid="cell-${key}"]`);
      if (!(element instanceof HTMLElement)) {
        throw new Error(`セルが見つかりません: ${key}`);
      }
      vi.spyOn(element, 'getBoundingClientRect').mockImplementation(() =>
        DOMRect.fromRect({ x: index * CELL_WIDTH - offset.x, y: 0, width: CELL_WIDTH, height: 50 }),
      );
    });
    return offset;
  }

  /** スクロールを再現する（セルをずらして scroll イベントを発火する）。 */
  function scrollCellsTo(offset: { x: number }, x: number): void {
    act(() => {
      offset.x = x;
      document.dispatchEvent(new Event('scroll'));
    });
  }

  it('帯の移動ドラッグ中にスクロールされると、最後のポインタ位置の直下の日からプレビューを計算し直す', () => {
    const { api, container, eventId, segment } = renderBand();
    const offset = mockScrollableCells(container);

    dispatchTo(segment, pointerEventOf('pointerdown', cellCenterX(2)));
    dispatchTo(document, pointerEventOf('pointermove', cellCenterX(3))); // +1 日
    scrollCellsTo(offset, 2 * CELL_WIDTH); // ポインタの直下はさらに 2 日先のセルになる

    expect(api.getState().dragPreview?.range).toEqual({
      start: dateFromKey('2026-07-11', TOKYO),
      end: dateFromKey('2026-07-13', TOKYO),
    });

    dispatchTo(document, pointerEventOf('pointerup', cellCenterX(3)));
    const moved = api.getEvents().find((event) => event.id === eventId);
    expectDateKey(moved?.start, '2026-07-11');
    expectDateKey(moved?.end, '2026-07-13');
  });

  it('セルの範囲選択中にスクロールされると、選択範囲のプレビューも計算し直す', () => {
    const onSelectRange = vi.fn();
    const { api, container, cell } = renderBand({ callbacks: { onSelectRange } });
    const offset = mockScrollableCells(container);

    dispatchTo(cell('2026-07-06'), pointerEventOf('pointerdown', cellCenterX(0)));
    dispatchTo(document, pointerEventOf('pointermove', cellCenterX(0)));
    scrollCellsTo(offset, 2 * CELL_WIDTH);

    const shown = api.getState().dragPreview?.range;
    expect(shown).toEqual({
      start: dateFromKey('2026-07-06', TOKYO),
      end: dateFromKey('2026-07-09', TOKYO),
    });

    dispatchTo(document, pointerEventOf('pointerup', cellCenterX(0)));
    expect(onSelectRange).toHaveBeenCalledWith({ range: shown, allDay: true });
  });

  it('帯を押しただけで別の日へ動かしていない間のスクロールでは、移動にならない', () => {
    const onEventChange = vi.fn();
    const { api, container, segment } = renderBand({ callbacks: { onEventChange } });
    const offset = mockScrollableCells(container);

    dispatchTo(segment, pointerEventOf('pointerdown', cellCenterX(2)));
    dispatchTo(document, pointerEventOf('pointermove', cellCenterX(2) + 1)); // 同じセル内の揺れ
    scrollCellsTo(offset, 2 * CELL_WIDTH);

    expect(api.getState().dragPreview?.range).toEqual({
      start: dateFromKey('2026-07-08', TOKYO),
      end: dateFromKey('2026-07-10', TOKYO),
    });
    dispatchTo(document, pointerEventOf('pointerup', cellCenterX(2) + 1));
    expect(onEventChange).not.toHaveBeenCalled();
  });
});
