/**
 * resource-view.tsx のテスト。
 *
 * `useCalendar` + `CalendarProvider` で実際のカレンダーエンジンを組み立て、
 * `ResourceView` が生成する DOM を `data-koyomi="..."` 属性で検証する。
 * テストプロセスは vitest.config.ts により TZ=Asia/Tokyo で実行される。
 */
import { act, fireEvent, render } from '@testing-library/react';
import type { ReactElement } from 'react';
import { createRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  BusinessHoursRule,
  CalendarEvent,
  CalendarResource,
  CalendarViewType,
  EventOccurrence,
  PositionedOccurrence,
  ResourceColumn,
  TimeZoneId,
} from '../../core/types';
import { CalendarProvider } from '../context';
import type { MessageCatalogOverrides } from '../locales/types';
import type {
  CalendarInteractionCallbacks,
  EventContentContext,
  EventContentRenderer,
  SlotRenderContext,
  UseCalendarResult,
} from '../types';
import { useCalendar } from '../use-calendar';
import type { ResourceViewHandle, ResourceViewProps } from './resource-view';
import { ResourceView } from './resource-view';

/** 表示タイムゾーン。 */
const TOKYO = 'Asia/Tokyo';
/** テスト用の固定「現在時刻」。Asia/Tokyo で 2026-07-15（水） 10:00。 */
const NOW = new Date('2026-07-15T01:00:00Z');
/** events 未指定時に毎レンダー同じ参照を渡し、useCalendar の開発時警告を避ける。 */
const EMPTY_EVENTS: readonly CalendarEvent[] = [];
/** resources 未指定時に毎レンダー同じ参照を渡す。 */
const EMPTY_RESOURCES: readonly CalendarResource[] = [];

/** テスト用ハーネスの props。 */
interface HarnessProps {
  /** 初期ビュー。既定は 'resource'。 */
  initialView?: CalendarViewType;
  /** 初期表示日（既定は NOW = 今日）。 */
  initialDate?: Date;
  /** 初期イベント。 */
  events?: readonly CalendarEvent[];
  /** リソース一覧。 */
  resources?: readonly CalendarResource[];
  /** 未割り当てレーンの生成規則。 */
  unassignedLane?: 'auto' | 'always';
  /** 営業時間の指定（{@link CalendarOptions.businessHours}）。 */
  businessHours?: readonly BusinessHoursRule[];
  /** 表示時間帯の開始（{@link CalendarOptions.slotMinTime}）。 */
  slotMinTime?: string;
  /** 表示時間帯の終了（{@link CalendarOptions.slotMaxTime}）。 */
  slotMaxTime?: string;
  /** リソースビューの表示日数（{@link CalendarOptions.resourceViewDays}）。 */
  resourceViewDays?: number;
  /** 終日行に表示する最大イベント数（{@link CalendarOptions.allDayMaxEvents}）。 */
  allDayMaxEvents?: number;
  /** 時間軸に並べる追加のタイムゾーン（{@link CalendarOptions.timeAxisZones}）。 */
  timeAxisZones?: readonly TimeZoneId[];
  /** インタラクションコールバック（`CalendarProvider` の `callbacks` prop）。 */
  callbacks?: CalendarInteractionCallbacks;
  /** `ResourceView` へそのまま渡す追加 props。 */
  viewProps?: ResourceViewProps;
  /** `CalendarProvider` の `messages` prop。 */
  messages?: MessageCatalogOverrides;
  /** `CalendarProvider` の `renderEventContent` prop（ビュー横断のイベント内容レンダラー）。 */
  renderEventContent?: EventContentRenderer;
  /** `useCalendar` の戻り値を外部から観測するための入れ物。 */
  sink?: { current: UseCalendarResult | null };
}

/** `ResourceView` を `CalendarProvider` 配下で描画するテスト用ハーネス。 */
function Harness(props: HarnessProps): ReactElement {
  const calendar = useCalendar({
    timeZone: TOKYO,
    now: () => NOW,
    initialDate: props.initialDate ?? NOW,
    initialView: props.initialView ?? 'resource',
    events: props.events ?? EMPTY_EVENTS,
    resources: props.resources ?? EMPTY_RESOURCES,
    unassignedLane: props.unassignedLane ?? 'auto',
    ...(props.businessHours !== undefined ? { businessHours: props.businessHours } : {}),
    ...(props.slotMinTime !== undefined ? { slotMinTime: props.slotMinTime } : {}),
    ...(props.slotMaxTime !== undefined ? { slotMaxTime: props.slotMaxTime } : {}),
    ...(props.resourceViewDays !== undefined ? { resourceViewDays: props.resourceViewDays } : {}),
    ...(props.allDayMaxEvents !== undefined ? { allDayMaxEvents: props.allDayMaxEvents } : {}),
    ...(props.timeAxisZones !== undefined ? { timeAxisZones: props.timeAxisZones } : {}),
  });
  if (props.sink) {
    props.sink.current = calendar;
  }
  return (
    <CalendarProvider
      value={calendar}
      {...(props.callbacks !== undefined ? { callbacks: props.callbacks } : {})}
      {...(props.messages !== undefined ? { messages: props.messages } : {})}
      {...(props.renderEventContent !== undefined
        ? { renderEventContent: props.renderEventContent }
        : {})}
    >
      <ResourceView {...(props.viewProps ?? {})} />
    </CalendarProvider>
  );
}

/** 2 リソース分の固定フィクスチャ。 */
const ROOM_A: CalendarResource = { id: 'room-a', title: '会議室A', color: '#ff0000' };
const ROOM_B: CalendarResource = { id: 'room-b', title: '会議室B' };

describe('ResourceView - viewModel ガード', () => {
  it('viewModel.type が resource 以外のときは何も描画しない', () => {
    const { container } = render(<Harness initialView="month" resources={[ROOM_A]} />);
    expect(container.querySelector('[data-koyomi="resource"]')).toBeNull();
    expect(container).toBeEmptyDOMElement();
  });

  it('viewModel.type が resource のときは data-koyomi="resource" のルートを描画する', () => {
    const { container } = render(<Harness resources={[ROOM_A]} />);
    expect(container.querySelector('[data-koyomi="resource"]')).not.toBeNull();
  });
});

describe('ResourceView - DOM 構造', () => {
  it('列見出し・終日セル・時間グリッド列がリソース数 + 未割り当て分だけ描画され、列数が data-koyomi-columns に反映される', () => {
    const events: CalendarEvent[] = [
      // resourceId 未指定 → 未割り当て列に合流し、'auto' の未割り当て列を生成させる
      {
        id: 'unassigned-1',
        title: '未割当予定',
        start: '2026-07-15T09:00',
        end: '2026-07-15T10:00',
      },
    ];
    const { container } = render(
      <Harness resources={[ROOM_A, ROOM_B]} events={events} unassignedLane="auto" />,
    );
    const root = container.querySelector('[data-koyomi="resource"]');
    expect(root).toHaveAttribute('data-koyomi-columns', '3');
    expect(container.querySelectorAll('[data-koyomi="resource-header-cell"]')).toHaveLength(3);
    expect(container.querySelectorAll('[data-koyomi="resource-allday-cell"]')).toHaveLength(3);
    expect(container.querySelectorAll('[data-koyomi="resource-column"]')).toHaveLength(3);
  });

  it('resource-header-cell にリソース列は data-koyomi-resource-id が付き、未割り当て列には付かない', () => {
    const { container } = render(<Harness resources={[ROOM_A]} unassignedLane="always" />);
    const headers = Array.from(container.querySelectorAll('[data-koyomi="resource-header-cell"]'));
    expect(headers).toHaveLength(2);
    expect(headers[0]).toHaveAttribute('data-koyomi-resource-id', 'room-a');
    expect(headers[1]).not.toHaveAttribute('data-koyomi-resource-id');
  });

  it('unassignedLane が auto かつ未割り当てオカレンスが無ければ未割り当て列を生成しない', () => {
    const { container } = render(<Harness resources={[ROOM_A]} unassignedLane="auto" />);
    expect(container.querySelectorAll('[data-koyomi="resource-header-cell"]')).toHaveLength(1);
  });
});

describe('ResourceView - 未割り当て列のラベル', () => {
  it('既定では「未割り当て」を表示する', () => {
    const { container } = render(<Harness resources={[ROOM_A]} unassignedLane="always" />);
    const headers = container.querySelectorAll('[data-koyomi="resource-header-cell"]');
    const unassignedHeader = headers[headers.length - 1];
    expect(unassignedHeader?.textContent).toBe('未割り当て');
  });

  it('messages.resource.unassigned でラベルを差し替えられる', () => {
    const { container } = render(
      <Harness
        resources={[ROOM_A]}
        unassignedLane="always"
        messages={{ resource: { unassigned: '担当未定' } }}
      />,
    );
    const headers = container.querySelectorAll('[data-koyomi="resource-header-cell"]');
    const unassignedHeader = headers[headers.length - 1];
    expect(unassignedHeader?.textContent).toBe('担当未定');
  });
});

describe('ResourceView - 空状態', () => {
  it('列が 1 つもないとき data-koyomi="resource-empty" と既定メッセージを描画する', () => {
    const { container } = render(<Harness resources={[]} unassignedLane="auto" />);
    expect(container.querySelector('[data-koyomi="resource-column"]')).toBeNull();
    const empty = container.querySelector('[data-koyomi="resource-empty"]');
    expect(empty).not.toBeNull();
    expect(empty?.textContent).toBe('リソースがありません');
  });

  it('messages.resource.empty でメッセージを差し替えられる', () => {
    const { container } = render(
      <Harness
        resources={[]}
        unassignedLane="auto"
        messages={{ resource: { empty: '会議室がありません' } }}
      />,
    );
    const empty = container.querySelector('[data-koyomi="resource-empty"]');
    expect(empty?.textContent).toBe('会議室がありません');
  });

  it('列が1つもないとき resource-grid / resource-body を生成せず、ルート直下は resource-empty のみになる', () => {
    const { container } = render(<Harness resources={[]} events={[]} />);
    const root = container.querySelector('[data-koyomi="resource"]');
    expect(root?.querySelector('[data-koyomi="resource-grid"]')).toBeNull();
    expect(root?.querySelector('[data-koyomi="resource-body"]')).toBeNull();
    expect(root?.children).toHaveLength(1);
    expect(root?.firstElementChild).toHaveAttribute('data-koyomi', 'resource-empty');
  });

  it('列が1つもないとき、ルートの data-koyomi-columns 属性自体が付かない（"0" にもならない）', () => {
    const { container } = render(<Harness resources={[]} events={[]} />);
    const root = container.querySelector('[data-koyomi="resource"]');
    expect(root).not.toHaveAttribute('data-koyomi-columns');
  });
});

describe('ResourceView - イベントブロック', () => {
  it('timegrid-event として描画され、aria-label にリソース名が含まれる', () => {
    const events: CalendarEvent[] = [
      {
        id: 'e1',
        title: '定例会議',
        start: '2026-07-15T10:00',
        end: '2026-07-15T11:00',
        resourceId: 'room-a',
      },
    ];
    const { container } = render(<Harness resources={[ROOM_A]} events={events} />);
    const eventEl = container.querySelector('[data-koyomi="timegrid-event"]');
    expect(eventEl).not.toBeNull();
    expect(eventEl?.getAttribute('aria-label')).toBe('定例会議、7月15日 10:00〜11:00、会議室A');
    // 既定内容は週/日ビューの時間指定ブロックと同じ時刻範囲形式
    expect(eventEl?.textContent).toContain('10:00〜11:00');
    expect(eventEl?.textContent).toContain('定例会議');
  });

  it('messages.common.eventAriaLabel をオーバーライドすると、resourceLabel を含む parts ごとカスタマイズできる（区切りの混在が起きない）', () => {
    const events: CalendarEvent[] = [
      {
        id: 'e1',
        title: '定例会議',
        start: '2026-07-15T10:00',
        end: '2026-07-15T11:00',
        resourceId: 'room-a',
      },
    ];
    const eventAriaLabel = (
      occurrence: import('../../core/types').EventOccurrence,
      parts: { rangeLabel: string; resourceLabel?: string },
    ): string => {
      expect(occurrence.eventId).toBe('e1');
      expect(parts.rangeLabel).toBe('7月15日 10:00〜11:00');
      expect(parts.resourceLabel).toBe('会議室A');
      return `カスタム:${parts.rangeLabel}:${parts.resourceLabel}`;
    };
    const { container } = render(
      <Harness resources={[ROOM_A]} events={events} messages={{ common: { eventAriaLabel } }} />,
    );
    const eventEl = container.querySelector('[data-koyomi="timegrid-event"]');
    expect(eventEl?.getAttribute('aria-label')).toBe('カスタム:7月15日 10:00〜11:00:会議室A');
  });

  it('参照先のない resourceId のイベントは未割り当て列に入り、aria-label にリソース名を付けない', () => {
    const events: CalendarEvent[] = [
      {
        id: 'orphan',
        title: '孤立予定',
        start: '2026-07-15T10:00',
        end: '2026-07-15T11:00',
        resourceId: 'ghost-room',
      },
    ];
    const { container } = render(<Harness resources={[ROOM_A]} events={events} />);
    const eventEl = container.querySelector('[data-koyomi="timegrid-event"]');
    expect(eventEl).not.toBeNull();
    expect(eventEl?.getAttribute('aria-label')).toBe('孤立予定、7月15日 10:00〜11:00');
    const unassignedColumn = container.querySelector(
      '[data-koyomi="resource-column"][data-koyomi-resource="unassigned"]',
    );
    expect(unassignedColumn?.contains(eventEl)).toBe(true);
  });

  it('表示日の前から続くイベントには data-continues-before のみ、後まで続くイベントには data-continues-after のみが付き、収まるイベントにはどちらも付かない', () => {
    // ResourceView は 1 日固定ビューのため、週/日ビューの「日境界をまたぐイベント」と
    // 同じ規則で、表示日の前後にまたがるイベントに continues 属性が付く
    // （timegrid-event は週/日ビューと部位名を共有する）。
    const events: CalendarEvent[] = [
      {
        id: 'contained',
        title: '基準予定',
        start: '2026-07-15T09:00',
        end: '2026-07-15T10:00',
        resourceId: 'room-a',
      },
      {
        id: 'cross-start',
        title: '開始またぎ予定',
        start: '2026-07-14T22:00',
        end: '2026-07-15T02:00',
        resourceId: 'room-a',
      },
      {
        id: 'cross-end',
        title: '終了またぎ予定',
        start: '2026-07-15T22:00',
        end: '2026-07-16T02:00',
        resourceId: 'room-b',
      },
    ];
    const { container } = render(<Harness resources={[ROOM_A, ROOM_B]} events={events} />);

    const findByTitle = (title: string): Element => {
      const found = Array.from(container.querySelectorAll('[data-koyomi="timegrid-event"]')).find(
        (candidate) => candidate.textContent?.includes(title) ?? false,
      );
      if (found === undefined) {
        throw new Error(`イベント「${title}」の timegrid-event が見つかりません`);
      }
      return found;
    };

    const contained = findByTitle('基準予定');
    expect(contained).not.toHaveAttribute('data-continues-before');
    expect(contained).not.toHaveAttribute('data-continues-after');

    const crossStart = findByTitle('開始またぎ予定');
    expect(crossStart).toHaveAttribute('data-continues-before', 'true');
    expect(crossStart).not.toHaveAttribute('data-continues-after');

    const crossEnd = findByTitle('終了またぎ予定');
    expect(crossEnd).toHaveAttribute('data-continues-after', 'true');
    expect(crossEnd).not.toHaveAttribute('data-continues-before');
  });

  it('editable: false のイベントには上下端どちらのリサイズハンドルも描画されない', () => {
    const events: CalendarEvent[] = [
      {
        id: 'editable',
        title: '編集可予定',
        start: '2026-07-15T09:00',
        end: '2026-07-15T10:00',
        resourceId: 'room-a',
      },
      {
        id: 'locked',
        title: '編集不可予定',
        start: '2026-07-15T11:00',
        end: '2026-07-15T12:00',
        resourceId: 'room-a',
        editable: false,
      },
    ];
    const { container } = render(<Harness resources={[ROOM_A]} events={events} />);

    const eventElements = Array.from(container.querySelectorAll('[data-koyomi="timegrid-event"]'));
    const editableEvent = eventElements.find((el) => el.textContent?.includes('編集可予定'));
    const lockedEvent = eventElements.find((el) => el.textContent?.includes('編集不可予定'));

    expect(editableEvent?.querySelectorAll('[data-koyomi="timegrid-resize"]')).toHaveLength(2);
    expect(lockedEvent?.querySelectorAll('[data-koyomi="timegrid-resize"]')).toHaveLength(0);
  });
});

describe('ResourceView - カスタム描画 props', () => {
  it('renderEvent でイベントブロックの内容を差し替えられる（ctx から既定内容とパーツを参照できる）', () => {
    const events: CalendarEvent[] = [
      {
        id: 'e1',
        title: '定例会議',
        start: '2026-07-15T10:00',
        end: '2026-07-15T11:00',
        resourceId: 'room-a',
      },
    ];
    const renderEvent = (_item: PositionedOccurrence, ctx: EventContentContext): ReactElement => (
      <span data-koyomi="custom-event">
        {ctx.slot}|{ctx.parts.timeText}|{ctx.defaultContent}
      </span>
    );
    const { container } = render(
      <Harness resources={[ROOM_A]} events={events} viewProps={{ renderEvent }} />,
    );
    const custom = container.querySelector('[data-koyomi="custom-event"]');
    expect(custom).not.toBeNull();
    expect(custom?.textContent).toBe('timegrid-event|10:00〜11:00|10:00〜11:00 定例会議');
  });

  it('renderColumnHeader で列見出しの内容を差し替えられ、ctx.defaultContent には既定の内容が渡る', () => {
    const renderColumnHeader = (column: ResourceColumn, ctx: SlotRenderContext): ReactElement => (
      <div data-koyomi="custom-header">
        CUSTOM:{column.key}:{ctx.defaultContent}
      </div>
    );
    const { container } = render(
      <Harness resources={[ROOM_A]} viewProps={{ renderColumnHeader }} />,
    );
    const custom = container.querySelector('[data-koyomi="custom-header"]');
    expect(custom).not.toBeNull();
    expect(custom?.textContent).toBe('CUSTOM:r:room-a:会議室A');
  });

  it('CalendarProvider の renderEventContent が時間指定ブロックと終日アイテムの両方に適用され、slot で判別できる', () => {
    const events: CalendarEvent[] = [
      {
        id: 'e1',
        title: '定例会議',
        start: '2026-07-15T10:00',
        end: '2026-07-15T11:00',
        resourceId: 'room-a',
      },
      {
        id: 'ad1',
        title: '休暇',
        start: '2026-07-15',
        end: '2026-07-16',
        allDay: true,
        resourceId: 'room-a',
      },
    ];
    const { container } = render(
      <Harness
        resources={[ROOM_A]}
        events={events}
        renderEventContent={(occurrence, ctx) => (
          <span>
            {ctx.slot}:{occurrence.event.title}
          </span>
        )}
      />,
    );
    expect(container.querySelector('[data-koyomi="timegrid-event-content"]')?.textContent).toBe(
      'timegrid-event:定例会議',
    );
    expect(container.querySelector('[data-koyomi="allday-event"]')?.textContent).toBe(
      'allday-event:休暇',
    );
  });
});

describe('ResourceView - リソースの階層グルーピング（parentId・折りたたみ）', () => {
  /** 「拠点 > フロア > 会議室」の階層フィクスチャ。 */
  const SITE: CalendarResource = { id: 'site', title: '本社' };
  const FLOOR_1: CalendarResource = { id: 'floor-1', title: '1F', parentId: 'site' };
  const ROOM_X: CalendarResource = { id: 'room-x', title: '会議室X', parentId: 'floor-1' };
  const ROOM_Y: CalendarResource = { id: 'room-y', title: '会議室Y', parentId: 'floor-1' };
  const TREE = [SITE, FLOOR_1, ROOM_X, ROOM_Y];

  it('parentId 未使用時はグループ見出し行もトグルボタンも描画されない（既存挙動の回帰確認）', () => {
    const { container } = render(<Harness resources={[ROOM_A, ROOM_B]} />);
    expect(container.querySelector('[data-koyomi="resource-group-header-row"]')).toBeNull();
    expect(container.querySelector('[data-koyomi="resource-column-toggle"]')).toBeNull();
  });

  it('親リソースのグループ見出し行が深さごとに描画され、role="row"・aria-colspan 付きの columnheader になる', () => {
    const { container } = render(<Harness resources={TREE} />);
    const rows = container.querySelectorAll('[data-koyomi="resource-group-header-row"]');
    expect(rows).toHaveLength(2);
    expect(rows[0]?.getAttribute('role')).toBe('row');

    // 深さ 0 の行: site が自身 + 子孫の 4 列を覆う
    const level0Cells = rows[0]?.querySelectorAll('[data-koyomi="resource-group-header-cell"]');
    expect(level0Cells).toHaveLength(1);
    expect(level0Cells?.[0]?.textContent).toBe('本社');
    expect(level0Cells?.[0]?.getAttribute('role')).toBe('columnheader');
    expect(level0Cells?.[0]?.getAttribute('aria-colspan')).toBe('4');
    expect(level0Cells?.[0]?.getAttribute('data-koyomi-resource-id')).toBe('site');

    // 深さ 1 の行: site の列を覆うスペーサー + floor-1 のグループ（3 列）
    const level1Row = rows[1];
    const gap = level1Row?.querySelector('[data-koyomi="resource-group-header-gap"]');
    expect(gap).not.toBeNull();
    expect(gap?.getAttribute('role')).toBe('columnheader');
    expect(gap?.getAttribute('aria-colspan')).toBe('1');
    const level1Cell = level1Row?.querySelector('[data-koyomi="resource-group-header-cell"]');
    expect(level1Cell?.textContent).toBe('1F');
    expect(level1Cell?.getAttribute('aria-colspan')).toBe('3');
  });

  it('子を持つリソースの列見出しに aria-expanded 付きのトグルボタンが描画され、子を持たない列にはない', () => {
    const { container } = render(<Harness resources={TREE} />);
    const headerCells = container.querySelectorAll('[data-koyomi="resource-header-cell"]');
    expect(headerCells).toHaveLength(4);
    const toggles = container.querySelectorAll('[data-koyomi="resource-column-toggle"]');
    expect(toggles).toHaveLength(2); // site と floor-1
    expect(toggles[0]?.getAttribute('aria-expanded')).toBe('true');
    expect(toggles[0]?.getAttribute('aria-label')).toBe('本社 を折りたたむ');
  });

  it('トグルボタンのクリックで子孫の列が隠れ、再クリックで戻る', () => {
    const { container } = render(<Harness resources={TREE} />);
    const columnKeys = () =>
      Array.from(container.querySelectorAll('[data-koyomi="resource-column"]')).map((element) =>
        element.getAttribute('data-koyomi-resource'),
      );
    expect(columnKeys()).toEqual(['r:site', 'r:floor-1', 'r:room-x', 'r:room-y']);

    const floorToggle = container.querySelector(
      '[data-koyomi="resource-header-cell"][data-koyomi-resource-id="floor-1"] [data-koyomi="resource-column-toggle"]',
    );
    if (floorToggle === null) {
      throw new Error('floor-1 のトグルボタンが見つかりません');
    }
    act(() => {
      (floorToggle as HTMLElement).click();
    });
    expect(columnKeys()).toEqual(['r:site', 'r:floor-1']);
    const collapsedToggle = container.querySelector(
      '[data-koyomi="resource-header-cell"][data-koyomi-resource-id="floor-1"] [data-koyomi="resource-column-toggle"]',
    );
    expect(collapsedToggle?.getAttribute('aria-expanded')).toBe('false');
    expect(collapsedToggle?.getAttribute('aria-label')).toBe('1F を展開する');

    act(() => {
      (collapsedToggle as HTMLElement).click();
    });
    expect(columnKeys()).toEqual(['r:site', 'r:floor-1', 'r:room-x', 'r:room-y']);
  });

  it('列見出しに data-koyomi-depth が付く', () => {
    const { container } = render(<Harness resources={TREE} />);
    const depths = Array.from(
      container.querySelectorAll('[data-koyomi="resource-header-cell"]'),
    ).map((element) => element.getAttribute('data-koyomi-depth'));
    expect(depths).toEqual(['0', '1', '2', '2']);
  });

  it('複数日表示ではトグルボタンがリソースの先頭日の列見出しにのみ描画される', () => {
    const { container } = render(<Harness resources={[SITE, FLOOR_1]} resourceViewDays={2} />);
    // site×2 日 + floor-1×2 日 = 4 見出しのうち、トグルは site の 1 日目のみ
    // （floor-1 は子を持たないため対象外）
    const headerCells = container.querySelectorAll('[data-koyomi="resource-header-cell"]');
    expect(headerCells).toHaveLength(4);
    const toggles = container.querySelectorAll('[data-koyomi="resource-column-toggle"]');
    expect(toggles).toHaveLength(1);
    expect(headerCells[0]?.contains(toggles[0] ?? null)).toBe(true);
  });
});

describe('ResourceView - 現在時刻線', () => {
  it('表示日が今日のときのみ now-indicator が描画される', () => {
    const { container: todayContainer } = render(
      <Harness resources={[ROOM_A]} initialDate={NOW} />,
    );
    const todayColumn = todayContainer.querySelector('[data-koyomi="resource-column"]');
    const indicator = todayColumn?.querySelector('[data-koyomi="now-indicator"]');
    expect(indicator).not.toBeNull();
    expect(indicator).toHaveAttribute('aria-hidden', 'true');

    const { container: otherContainer } = render(
      <Harness resources={[ROOM_A]} initialDate={new Date('2026-07-10T01:00:00Z')} />,
    );
    const otherColumn = otherContainer.querySelector('[data-koyomi="resource-column"]');
    expect(otherColumn?.querySelector('[data-koyomi="now-indicator"]')).toBeNull();
  });
});

describe('ResourceView - リソース color の反映', () => {
  it('列見出しに --koyomi-event-color として反映される', () => {
    const { container } = render(<Harness resources={[ROOM_A, ROOM_B]} />);
    const headers = container.querySelectorAll('[data-koyomi="resource-header-cell"]');
    const headerA = headers[0];
    const headerB = headers[1];
    expect(headerA?.getAttribute('style')).toContain('--koyomi-event-color: #ff0000');
    expect(headerB?.getAttribute('style') ?? '').not.toContain('--koyomi-event-color');
  });

  it('イベント自身に color が無い場合はリソースの color がイベントブロックにも反映される', () => {
    const events: CalendarEvent[] = [
      {
        id: 'e1',
        title: '定例会議',
        start: '2026-07-15T10:00',
        end: '2026-07-15T11:00',
        resourceId: 'room-a',
      },
      {
        id: 'e2',
        title: '色指定あり',
        start: '2026-07-15T13:00',
        end: '2026-07-15T14:00',
        resourceId: 'room-a',
        color: '#00ff00',
      },
    ];
    const { container } = render(<Harness resources={[ROOM_A]} events={events} />);
    const eventEls = Array.from(container.querySelectorAll('[data-koyomi="timegrid-event"]'));
    const withoutOwnColor = eventEls.find((el) => el.textContent?.includes('定例会議'));
    const withOwnColor = eventEls.find((el) => el.textContent?.includes('色指定あり'));
    expect(withoutOwnColor?.getAttribute('style')).toContain('--koyomi-event-color: #ff0000');
    // イベント自身の color が優先される
    expect(withOwnColor?.getAttribute('style')).toContain('--koyomi-event-color: #00ff00');
  });
});

describe('ResourceView - 終日アイテム', () => {
  it('allday-event として終日行に表示され、タイトルと aria-label が付く', () => {
    const events: CalendarEvent[] = [
      {
        id: 'ad1',
        title: '休暇',
        start: '2026-07-15',
        end: '2026-07-16',
        allDay: true,
        resourceId: 'room-a',
      },
    ];
    const { container } = render(<Harness resources={[ROOM_A]} events={events} />);
    const alldayEvent = container.querySelector('[data-koyomi="allday-event"]');
    expect(alldayEvent).not.toBeNull();
    expect(alldayEvent?.textContent).toBe('休暇');
    expect(alldayEvent?.getAttribute('aria-label')).toBe('休暇、7月15日、会議室A');
  });

  it('messages.common.eventAriaLabel は終日アイテムの区切り記号適用済み日付ラベルを rangeLabel、リソース名を resourceLabel として受け取る', () => {
    const events: CalendarEvent[] = [
      {
        id: 'ad1',
        title: '休暇',
        start: '2026-07-15',
        end: '2026-07-16',
        allDay: true,
        resourceId: 'room-a',
      },
    ];
    const eventAriaLabel = (
      _occurrence: import('../../core/types').EventOccurrence,
      parts: { rangeLabel: string; resourceLabel?: string },
    ): string => `カスタム:${parts.rangeLabel}:${parts.resourceLabel}`;
    const { container } = render(
      <Harness resources={[ROOM_A]} events={events} messages={{ common: { eventAriaLabel } }} />,
    );
    const alldayEvent = container.querySelector('[data-koyomi="allday-event"]');
    expect(alldayEvent?.getAttribute('aria-label')).toBe('カスタム:7月15日:会議室A');
  });

  it('renderAllDayItem で終日アイテムの内容をカスタマイズできる（renderEvent は影響しない）', () => {
    const events: CalendarEvent[] = [
      {
        id: 'ad1',
        title: '休暇',
        start: '2026-07-15',
        end: '2026-07-16',
        allDay: true,
        resourceId: 'room-a',
      },
    ];
    const { container } = render(
      <Harness
        resources={[ROOM_A]}
        events={events}
        viewProps={{
          renderEvent: () => <span data-testid="timed">時間指定用</span>,
          renderAllDayItem: (occurrence) => (
            <span data-testid="custom-allday">{occurrence.event.title}★</span>
          ),
        }}
      />,
    );
    const alldayEvent = container.querySelector('[data-koyomi="allday-event"]');
    expect(alldayEvent?.querySelector('[data-testid="custom-allday"]')?.textContent).toBe('休暇★');
    expect(alldayEvent?.querySelector('[data-testid="timed"]')).toBeNull();
  });

  it('renderAllDayItem 省略時は既定どおりタイトルのみが表示される', () => {
    const events: CalendarEvent[] = [
      {
        id: 'ad1',
        title: '休暇',
        start: '2026-07-15',
        end: '2026-07-16',
        allDay: true,
        resourceId: 'room-a',
      },
    ];
    const { container } = render(<Harness resources={[ROOM_A]} events={events} />);
    const alldayEvent = container.querySelector('[data-koyomi="allday-event"]');
    expect(alldayEvent?.textContent).toBe('休暇');
  });
});

describe('ResourceView - Codex レビュー回帰（終日アイテム）', () => {
  /** 同じ列に終日アイテムを 2 件持つフィクスチャ。 */
  const TWO_ALLDAY_EVENTS: readonly CalendarEvent[] = [
    {
      id: 'ad-1',
      title: '終日1',
      start: '2026-07-15',
      end: '2026-07-16',
      allDay: true,
      resourceId: 'room-a',
    },
    {
      id: 'ad-2',
      title: '終日2',
      start: '2026-07-15',
      end: '2026-07-16',
      allDay: true,
      resourceId: 'room-a',
    },
  ];

  it('同じ列の複数の終日アイテムはレーン（配列順）の top で縦積みされる', () => {
    const { container } = render(<Harness resources={[ROOM_A]} events={TWO_ALLDAY_EVENTS} />);
    const items = container.querySelectorAll('[data-koyomi="allday-event"]');
    expect(items).toHaveLength(2);
    const tops = Array.from(items).map((item) =>
      item instanceof HTMLElement ? item.style.top : '',
    );
    expect(tops[0]).toBe('calc(0 * var(--koyomi-lane-height, 24px))');
    expect(tops[1]).toBe('calc(1 * var(--koyomi-lane-height, 24px))');
  });

  it('終日セルはレーン数分の minHeight を確保する（2 レーン未満は 2 レーン分）', () => {
    const { container } = render(<Harness resources={[ROOM_A]} events={TWO_ALLDAY_EVENTS} />);
    const cell = container.querySelector('[data-koyomi="resource-allday-cell"]');
    expect(cell instanceof HTMLElement ? cell.style.minHeight : '').toBe(
      'calc(2 * var(--koyomi-lane-height, 24px))',
    );
  });

  it('終日アイテムのクリックは親セルへ伝播せず、新しいイベントを作成しない', () => {
    const { container } = render(
      <Harness resources={[ROOM_A]} events={[TWO_ALLDAY_EVENTS[0] as CalendarEvent]} />,
    );
    const item = container.querySelector('[data-koyomi="allday-event"]');
    expect(item).not.toBeNull();
    if (!(item instanceof HTMLElement)) {
      throw new Error('終日アイテムが見つかりません');
    }
    // クリックが resource-allday-cell の作成ハンドラへ伝播すると予定が 2 件になる
    item.click();
    const items = container.querySelectorAll('[data-koyomi="allday-event"]');
    expect(items).toHaveLength(1);
  });
});

describe('ResourceView - Codex 再レビュー回帰', () => {
  it('終日アイテムはセル幅いっぱいに広がる（insetInlineStart 0% / width 100%）', () => {
    const { container } = render(
      <Harness
        resources={[ROOM_A]}
        events={[
          {
            id: 'ad-w',
            title: '終日',
            start: '2026-07-15',
            end: '2026-07-16',
            allDay: true,
            resourceId: 'room-a',
          },
        ]}
      />,
    );
    const item = container.querySelector('[data-koyomi="allday-event"]');
    expect(item instanceof HTMLElement ? item.style.width : '').toBe('100%');
    expect(item instanceof HTMLElement ? item.style.insetInlineStart : '').toBe('0%');
  });
});

describe('ResourceView - ドラッグプレビュー', () => {
  it('setDragPreview 後、対象列にのみ timegrid-preview が data-kind・top・height 付きで出現する', () => {
    const sink: { current: UseCalendarResult | null } = { current: null };
    const { container } = render(<Harness resources={[ROOM_A, ROOM_B]} sink={sink} />);

    expect(container.querySelector('[data-koyomi="timegrid-preview"]')).toBeNull();

    act(() => {
      sink.current?.api.setDragPreview({
        kind: 'resize',
        occurrenceKey: 'e1@2026-07-15T01:00:00.000Z',
        range: {
          start: new Date('2026-07-15T01:00:00Z'), // 10:00 JST
          end: new Date('2026-07-15T03:00:00Z'), // 12:00 JST
        },
        allDay: false,
        resourceId: 'room-a',
      });
    });

    const columns = container.querySelectorAll('[data-koyomi="resource-column"]');
    const preview = columns[0]?.querySelector('[data-koyomi="timegrid-preview"]');
    expect(preview).not.toBeNull();
    expect(preview).toHaveAttribute('data-kind', 'resize');
    // ドラッグプレビューは装飾要素なので読み上げ対象から外す
    expect(preview).toHaveAttribute('aria-hidden', 'true');
    const style = (preview as HTMLElement).style;
    // 10:00 = 600分 → 600/1440*100 ≈ 41.66...%、12:00 = 720分 → 高さ 120/1440*100 ≈ 8.33...%
    expect(style.top).toContain('41.66');
    expect(style.height).toContain('8.33');

    // 対象外の列（room-b）にはプレビューが出ない
    expect(columns[1]?.querySelector('[data-koyomi="timegrid-preview"]')).toBeNull();
  });

  it('setDragPreview（allDay: true）後、対象列の終日セルにのみ data-koyomi-preview-target が付く', () => {
    const sink: { current: UseCalendarResult | null } = { current: null };
    const { container } = render(<Harness resources={[ROOM_A, ROOM_B]} sink={sink} />);

    act(() => {
      sink.current?.api.setDragPreview({
        kind: 'move',
        occurrenceKey: 'ad1@2026-07-15T00:00:00.000Z',
        range: {
          start: new Date('2026-07-14T15:00:00Z'), // 2026-07-15 0:00 JST
          end: new Date('2026-07-15T15:00:00Z'), // 2026-07-16 0:00 JST
        },
        allDay: true,
        resourceId: 'room-b',
      });
    });

    const allDayCells = container.querySelectorAll('[data-koyomi="resource-allday-cell"]');
    expect(allDayCells[0]).not.toHaveAttribute('data-koyomi-preview-target');
    expect(allDayCells[1]).toHaveAttribute('data-koyomi-preview-target', 'true');
  });

  it('dragPreview.invalid: true のとき timegrid-preview に data-koyomi-invalid="true" が付与される', () => {
    const sink: { current: UseCalendarResult | null } = { current: null };
    const { container } = render(<Harness resources={[ROOM_A]} sink={sink} />);

    act(() => {
      sink.current?.api.setDragPreview({
        kind: 'move',
        occurrenceKey: 'e1@2026-07-15T01:00:00.000Z',
        range: {
          start: new Date('2026-07-15T01:00:00Z'),
          end: new Date('2026-07-15T03:00:00Z'),
        },
        allDay: false,
        resourceId: 'room-a',
        invalid: true,
      });
    });

    const preview = container.querySelector('[data-koyomi="timegrid-preview"]');
    expect(preview).toHaveAttribute('data-koyomi-invalid', 'true');
  });

  it('dragPreview.invalid 省略時は timegrid-preview に data-koyomi-invalid 属性が付かない', () => {
    const sink: { current: UseCalendarResult | null } = { current: null };
    const { container } = render(<Harness resources={[ROOM_A]} sink={sink} />);

    act(() => {
      sink.current?.api.setDragPreview({
        kind: 'move',
        occurrenceKey: 'e1@2026-07-15T01:00:00.000Z',
        range: {
          start: new Date('2026-07-15T01:00:00Z'),
          end: new Date('2026-07-15T03:00:00Z'),
        },
        allDay: false,
        resourceId: 'room-a',
      });
    });

    const preview = container.querySelector('[data-koyomi="timegrid-preview"]');
    expect(preview).not.toBeNull();
    expect(preview).not.toHaveAttribute('data-koyomi-invalid');
  });

  it('終日プレビュー対象列（data-koyomi-preview-target）にも dragPreview.invalid が data-koyomi-invalid として反映される', () => {
    const sink: { current: UseCalendarResult | null } = { current: null };
    const { container } = render(<Harness resources={[ROOM_A, ROOM_B]} sink={sink} />);

    act(() => {
      sink.current?.api.setDragPreview({
        kind: 'move',
        occurrenceKey: 'ad1@2026-07-15T00:00:00.000Z',
        range: {
          start: new Date('2026-07-14T15:00:00Z'),
          end: new Date('2026-07-15T15:00:00Z'),
        },
        allDay: true,
        resourceId: 'room-b',
        invalid: true,
      });
    });

    const allDayCells = container.querySelectorAll('[data-koyomi="resource-allday-cell"]');
    expect(allDayCells[0]).not.toHaveAttribute('data-koyomi-invalid');
    expect(allDayCells[1]).toHaveAttribute('data-koyomi-invalid', 'true');
  });
});

describe('ResourceView - ARIA', () => {
  it('列見出し行・終日行は role="grid" の中で row/columnheader/gridcell を構成する', () => {
    const { container } = render(<Harness resources={[ROOM_A, ROOM_B]} />);

    // 列見出し行・終日行だけをまとめた専用ラッパー（resource-grid）に role="grid" が付く
    expect(container.querySelector('[data-koyomi="resource"]')).not.toHaveAttribute('role');
    expect(container.querySelector('[data-koyomi="resource-grid"]')).toHaveAttribute(
      'role',
      'grid',
    );
    expect(container.querySelector('[data-koyomi="resource-header"]')).toHaveAttribute(
      'role',
      'row',
    );
    // unassignedLane: 'auto' かつ未割り当てイベントが無いため 2 列（会議室A・会議室B）
    expect(
      container.querySelectorAll('[data-koyomi="resource-header-cell"][role="columnheader"]'),
    ).toHaveLength(2);
    expect(container.querySelector('[data-koyomi="allday-row"]')).toHaveAttribute('role', 'row');
    expect(
      container.querySelectorAll('[data-koyomi="resource-allday-cell"][role="gridcell"]'),
    ).toHaveLength(2);

    // row → columnheader/gridcell の間に挟まるレイアウト用ラッパーは role="presentation" で
    // 所有関係を透過させる（required owned elements 違反を避ける）
    expect(container.querySelector('[data-koyomi="resource-headers"]')).toHaveAttribute(
      'role',
      'presentation',
    );
    expect(container.querySelector('[data-koyomi="resource-allday-cells"]')).toHaveAttribute(
      'role',
      'presentation',
    );

    // 本文（時間軸 + リソース列）は連続的な時間位置決めで離散セルに対応しないため grid 化せず、
    // role="grid" の owned elements（row/rowgroup）違反を避けるため resource-grid の
    // 外側（兄弟要素）に置かれる。role は付かない
    expect(container.querySelector('[data-koyomi="resource-body"]')).not.toHaveAttribute('role');
  });

  it('role="grid" の要素は本文の予定ボタンを子孫に含まない（WAI-ARIA grid パターンの owned elements 違反を避ける）', () => {
    const events: CalendarEvent[] = [
      {
        id: 'e1',
        title: '会議',
        start: '2026-07-15T10:00',
        end: '2026-07-15T11:00',
        resourceId: 'room-a',
      },
    ];
    const { container } = render(<Harness resources={[ROOM_A, ROOM_B]} events={events} />);

    const grid = container.querySelector('[role="grid"]');
    expect(grid).not.toBeNull();
    // role="grid" の直接・間接の子孫として row/rowgroup 以外の要素（予定ボタン）が
    // 現れてはいけない（role="presentation" は自身の役割を消すだけで、内部の
    // <button> はアクセシビリティツリー上 grid の子孫として露出してしまうため）
    expect(grid?.querySelector('[data-koyomi="timegrid-event"]')).toBeNull();
    // 本文コンテナ自体も role="grid" の外側（子孫ではない）に置く
    expect(grid?.querySelector('[data-koyomi="resource-body"]')).toBeNull();
  });

  it('終日セルの aria-label はリソース名（未割り当て列は「未割り当て」）になる', () => {
    const events: CalendarEvent[] = [
      // resourceId 未指定 → 未割り当て列を生成させる
      {
        id: 'unassigned-1',
        title: '未割当予定',
        start: '2026-07-15T09:00',
        end: '2026-07-15T10:00',
      },
    ];
    const { container } = render(<Harness resources={[ROOM_A, ROOM_B]} events={events} />);
    const cells = container.querySelectorAll('[data-koyomi="resource-allday-cell"]');
    expect(cells[0]).toHaveAttribute('aria-label', '会議室A');
    expect(cells[1]).toHaveAttribute('aria-label', '会議室B');
    expect(cells[2]).toHaveAttribute('aria-label', '未割り当て');
  });

  it('messages.resource.unassigned でカスタムラベルを渡すと、未割り当て列の終日セルの aria-label にも同じラベルが反映される（columnheader と一致する）', () => {
    const events: CalendarEvent[] = [
      // resourceId 未指定 → 未割り当て列を生成させる
      {
        id: 'unassigned-1',
        title: '未割当予定',
        start: '2026-07-15T09:00',
        end: '2026-07-15T10:00',
      },
    ];
    const { container } = render(
      <Harness
        resources={[ROOM_A]}
        events={events}
        messages={{ resource: { unassigned: '担当未定' } }}
      />,
    );
    const headers = container.querySelectorAll('[data-koyomi="resource-header-cell"]');
    const cells = container.querySelectorAll('[data-koyomi="resource-allday-cell"]');
    // columnheader の表示内容（既存挙動）と gridcell の aria-label（今回の修正対象）が一致する
    expect(headers[headers.length - 1]?.textContent).toBe('担当未定');
    expect(cells[cells.length - 1]).toHaveAttribute('aria-label', '担当未定');
  });

  it('messages.resource.unassigned に文字列でない ReactNode を渡した場合、未割り当て列の終日セルの aria-label 属性自体が付かない', () => {
    const events: CalendarEvent[] = [
      {
        id: 'unassigned-1',
        title: '未割当予定',
        start: '2026-07-15T09:00',
        end: '2026-07-15T10:00',
      },
    ];
    const { container } = render(
      <Harness
        resources={[ROOM_A]}
        events={events}
        messages={{ resource: { unassigned: <span>担当未定</span> } }}
      />,
    );
    const cells = container.querySelectorAll('[data-koyomi="resource-allday-cell"]');
    expect(cells[cells.length - 1]).not.toHaveAttribute('aria-label');
  });
});

describe('ResourceView - businessHours（営業時間）', () => {
  it('省略時（既定 []）は data-koyomi-business-hours 属性が付かない', () => {
    const { container } = render(<Harness resources={[ROOM_A]} />);
    expect(container.querySelectorAll('[data-koyomi-business-hours]')).toHaveLength(0);
  });

  it('指定した時間帯のスロットにのみ data-koyomi-business-hours 属性が付き、全列共通になる（2026-07-15 は水曜）', () => {
    const businessHours: BusinessHoursRule[] = [
      { daysOfWeek: [1, 2, 3, 4, 5], startTime: '09:00', endTime: '17:00' },
    ];
    const { container } = render(
      <Harness resources={[ROOM_A, ROOM_B]} businessHours={businessHours} />,
    );
    const columns = container.querySelectorAll('[data-koyomi="resource-column"]');
    expect(columns).toHaveLength(2);
    for (const column of columns) {
      const slots = column.querySelectorAll('[data-koyomi="timegrid-slot"]');
      // slotMinutes 既定 60 分: インデックス 9 = 9:00、17 = 17:00
      expect(slots[9]).toHaveAttribute('data-koyomi-business-hours', 'true');
      expect(slots[17]).not.toHaveAttribute('data-koyomi-business-hours');
      expect(slots[8]).not.toHaveAttribute('data-koyomi-business-hours');
    }
  });
});

describe('ResourceView - 複数タイムゾーン軸（timeAxisZones）', () => {
  it('timeAxisZones 未指定時は時間軸の列が 1 つだけ描画される（互換維持）', () => {
    const { container } = render(<Harness resources={[ROOM_A]} />);
    expect(container.querySelectorAll('[data-koyomi="time-axis"]')).toHaveLength(1);
    // ヘッダー行 + 終日行の 2 箇所にガター列が 1 つずつ
    expect(container.querySelectorAll('[data-koyomi="timegrid-axis-gutter"]')).toHaveLength(2);
  });

  it('timeAxisZones を指定すると追加の時間軸列が描画され、data-koyomi-timezone で識別できる', () => {
    const { container } = render(
      <Harness resources={[ROOM_A]} timeAxisZones={['America/New_York']} />,
    );
    const axes = container.querySelectorAll('[data-koyomi="time-axis"]');
    expect(axes).toHaveLength(2);
    expect(axes[0]).toHaveAttribute('data-koyomi-timezone', TOKYO);
    expect(axes[1]).toHaveAttribute('data-koyomi-timezone', 'America/New_York');
    // ヘッダー・終日行のガター列も軸数ぶん描画される
    expect(container.querySelectorAll('[data-koyomi="timegrid-axis-gutter"]')).toHaveLength(4);

    const nyAxisLabels = axes[1]?.querySelectorAll('[data-koyomi="time-slot-label"]');
    expect(nyAxisLabels?.length).toBeGreaterThan(0);
  });

  it('ヘッダーのガター列に各軸のタイムゾーンラベル（GMT オフセット）が表示され、終日行のガターには出ない', () => {
    const { container } = render(
      <Harness resources={[ROOM_A]} timeAxisZones={['America/New_York']} />,
    );
    const header = container.querySelector('[data-koyomi="resource-header"]');
    const labels = header?.querySelectorAll('[data-koyomi="time-axis-label"]');
    expect(labels).toHaveLength(2);
    expect(labels?.[0]?.textContent).toBe('GMT+9');
    // NOW（2026-07-15）は夏時間中のため NY は GMT-4
    expect(labels?.[1]?.textContent).toBe('GMT-4');
    expect(labels?.[0]).toHaveAttribute('aria-hidden', 'true');

    const alldayRow = container.querySelector('[data-koyomi="allday-row"]');
    expect(alldayRow?.querySelector('[data-koyomi="time-axis-label"]')).toBeNull();
  });

  it('列グループ見出し行（parentId）のガター列も軸数ぶん描画され、列見出し行と幅が揃う', () => {
    const SITE: CalendarResource = { id: 'site', title: '本社' };
    const ROOM_X: CalendarResource = { id: 'room-x', title: '会議室X', parentId: 'site' };
    const { container } = render(
      <Harness resources={[SITE, ROOM_X]} timeAxisZones={['America/New_York']} />,
    );
    const groupRow = container.querySelector('[data-koyomi="resource-group-header-row"]');
    expect(groupRow?.querySelectorAll('[data-koyomi="timegrid-axis-gutter"]')).toHaveLength(2);
  });
});

describe('ResourceView - 表示時間帯制限（slotMinTime/slotMaxTime）', () => {
  it('省略時は既定 00:00/24:00 として、スロット数・イベントの top/height %・--koyomi-timegrid-hours が従来どおりになる（回帰ペア）', () => {
    const events: CalendarEvent[] = [
      {
        id: 'e1',
        title: '会議',
        start: '2026-07-15T10:00',
        end: '2026-07-15T11:00',
        resourceId: 'room-a',
      },
    ];
    const { container } = render(<Harness resources={[ROOM_A]} events={events} />);
    const column = container.querySelector('[data-koyomi="resource-column"]');
    expect(column?.querySelectorAll('[data-koyomi="timegrid-slot"]')).toHaveLength(24);

    const eventEl = container.querySelector('[data-koyomi="timegrid-event"]') as HTMLElement;
    expect(eventEl.style.top).toBe(`${(600 / 1440) * 100}%`);
    expect(eventEl.style.height).toBe(`${(60 / 1440) * 100}%`);

    const root = container.querySelector('[data-koyomi="resource"]') as HTMLElement;
    expect(root.style.getPropertyValue('--koyomi-timegrid-hours')).toBe('24');
  });

  it('slotMinTime/slotMaxTime を指定すると、スロット数・イベントの top/height %・--koyomi-timegrid-hours が表示時間帯基準になる', () => {
    const events: CalendarEvent[] = [
      {
        id: 'e1',
        title: '会議',
        start: '2026-07-15T10:00',
        end: '2026-07-15T11:00',
        resourceId: 'room-a',
      },
    ];
    const { container } = render(
      <Harness resources={[ROOM_A]} events={events} slotMinTime="08:00" slotMaxTime="20:00" />,
    );
    const column = container.querySelector('[data-koyomi="resource-column"]');
    expect(column?.querySelectorAll('[data-koyomi="timegrid-slot"]')).toHaveLength(12);

    const eventEl = container.querySelector('[data-koyomi="timegrid-event"]') as HTMLElement;
    expect(eventEl.style.top).toBe(`${((600 - 480) / (1200 - 480)) * 100}%`);
    expect(eventEl.style.height).toBe(`${(60 / (1200 - 480)) * 100}%`);

    const root = container.querySelector('[data-koyomi="resource"]') as HTMLElement;
    expect(root.style.getPropertyValue('--koyomi-timegrid-hours')).toBe('12');
  });

  it('表示時間帯の外側にしか存在しないオカレンスは timegrid-event として描画されない', () => {
    const events: CalendarEvent[] = [
      {
        id: 'early',
        title: '早朝',
        start: '2026-07-15T05:00',
        end: '2026-07-15T06:00',
        resourceId: 'room-a',
      },
    ];
    const { container } = render(
      <Harness resources={[ROOM_A]} events={events} slotMinTime="08:00" slotMaxTime="20:00" />,
    );
    expect(container.querySelector('[data-koyomi="timegrid-event"]')).toBeNull();
  });

  it('now が表示時間帯の外側にあると now-indicator が描画されない', () => {
    const { container } = render(
      // NOW は 2026-07-15 10:00（東京）。表示時間帯を 08:00〜09:00 にして範囲外にする
      <Harness resources={[ROOM_A]} slotMinTime="08:00" slotMaxTime="09:00" />,
    );
    expect(container.querySelector('[data-koyomi="now-indicator"]')).toBeNull();
  });
});

describe('ResourceView - 複数日表示（resourceViewDays）', () => {
  it('resourceViewDays: 2 で列見出し・終日セル・本文列がリソース×日の直積で描画される', () => {
    const { container } = render(
      <Harness resources={[ROOM_A, ROOM_B]} resourceViewDays={2} unassignedLane="always" />,
    );
    // (2 リソース + 未割り当て) × 2 日 = 6 列
    const root = container.querySelector('[data-koyomi="resource"]');
    expect(root).toHaveAttribute('data-koyomi-columns', '6');
    expect(container.querySelectorAll('[data-koyomi="resource-header-cell"]')).toHaveLength(6);
    expect(container.querySelectorAll('[data-koyomi="resource-allday-cell"]')).toHaveLength(6);
    expect(container.querySelectorAll('[data-koyomi="resource-column"]')).toHaveLength(6);
  });

  it('複数日表示では列見出しの既定内容が「リソース名 + 日ラベル」になり、data-koyomi-date が付く', () => {
    const { container } = render(<Harness resources={[ROOM_A]} resourceViewDays={2} />);
    const headers = Array.from(container.querySelectorAll('[data-koyomi="resource-header-cell"]'));
    // NOW = 2026-07-15（水）が先頭日
    expect(headers[0]?.textContent).toBe('会議室A 15 (水)');
    expect(headers[1]?.textContent).toBe('会議室A 16 (木)');
    expect(headers[0]).toHaveAttribute('data-koyomi-date', '2026-07-15');
    expect(headers[1]).toHaveAttribute('data-koyomi-date', '2026-07-16');
  });

  it('単日表示（既定）では列見出しの既定内容がリソース名のみのまま変わらない（回帰ペア）', () => {
    const { container } = render(<Harness resources={[ROOM_A]} />);
    const header = container.querySelector('[data-koyomi="resource-header-cell"]');
    expect(header?.textContent).toBe('会議室A');
    expect(header).toHaveAttribute('data-koyomi-date', '2026-07-15');
  });

  it('複数日表示では未割り当て列の見出しにも日ラベルが付く', () => {
    const { container } = render(
      <Harness resources={[ROOM_A]} resourceViewDays={2} unassignedLane="always" />,
    );
    const headers = Array.from(container.querySelectorAll('[data-koyomi="resource-header-cell"]'));
    expect(headers[2]?.textContent).toBe('未割り当て 15 (水)');
    expect(headers[3]?.textContent).toBe('未割り当て 16 (木)');
  });

  it('renderColumnHeader の ctx.defaultContent は複数日表示でも既定の内容（リソース名 + 日ラベル）を受け取る', () => {
    const renderColumnHeader = (column: ResourceColumn, ctx: SlotRenderContext): ReactElement => (
      <div data-koyomi="custom-header">
        {column.dayKey}|{ctx.defaultContent}
      </div>
    );
    const { container } = render(
      <Harness resources={[ROOM_A]} resourceViewDays={2} viewProps={{ renderColumnHeader }} />,
    );
    const custom = container.querySelectorAll('[data-koyomi="custom-header"]');
    expect(custom[0]?.textContent).toBe('2026-07-15|会議室A 15 (水)');
    expect(custom[1]?.textContent).toBe('2026-07-16|会議室A 16 (木)');
  });

  it('複数日表示では終日セルの aria-label にも日ラベルが付く', () => {
    const { container } = render(<Harness resources={[ROOM_A]} resourceViewDays={2} />);
    const cells = container.querySelectorAll('[data-koyomi="resource-allday-cell"]');
    expect(cells[0]).toHaveAttribute('aria-label', '会議室A 15 (水)');
    expect(cells[1]).toHaveAttribute('aria-label', '会議室A 16 (木)');
  });

  it('単日表示では終日セルの aria-label がリソース名のみのまま変わらない（回帰ペア）', () => {
    const { container } = render(<Harness resources={[ROOM_A]} />);
    const cell = container.querySelector('[data-koyomi="resource-allday-cell"]');
    expect(cell).toHaveAttribute('aria-label', '会議室A');
  });

  it('now-indicator は今日の列にだけ描画される', () => {
    // 表示範囲を 7/14〜7/15 にする（NOW = 7/15 が 2 日目）
    const { container } = render(
      <Harness
        resources={[ROOM_A]}
        resourceViewDays={2}
        initialDate={new Date('2026-07-14T01:00:00Z')}
      />,
    );
    const columns = container.querySelectorAll('[data-koyomi="resource-column"]');
    expect(columns[0]?.querySelector('[data-koyomi="now-indicator"]')).toBeNull();
    expect(columns[1]?.querySelector('[data-koyomi="now-indicator"]')).not.toBeNull();
    expect(columns[0]).not.toHaveAttribute('data-today');
    expect(columns[1]).toHaveAttribute('data-today', 'true');
  });

  it('data-koyomi-business-hours は列ごとの日の曜日基準で付与される', () => {
    // NOW = 2026-07-15（水）。水曜だけ営業にする → 1 日目の列のみハイライト
    const businessHours: BusinessHoursRule[] = [
      { daysOfWeek: [3], startTime: '09:00', endTime: '17:00' },
    ];
    const { container } = render(
      <Harness resources={[ROOM_A]} resourceViewDays={2} businessHours={businessHours} />,
    );
    const columns = container.querySelectorAll('[data-koyomi="resource-column"]');
    const wednesdaySlots = columns[0]?.querySelectorAll('[data-koyomi-business-hours]') ?? [];
    const thursdaySlots = columns[1]?.querySelectorAll('[data-koyomi-business-hours]') ?? [];
    expect(wednesdaySlots.length).toBeGreaterThan(0);
    expect(thursdaySlots).toHaveLength(0);
  });

  it('イベントは属する日の列にのみ描画される', () => {
    const events: CalendarEvent[] = [
      {
        id: 'day1',
        title: '1日目の会議',
        start: '2026-07-15T10:00',
        end: '2026-07-15T11:00',
        resourceId: 'room-a',
      },
      {
        id: 'day2',
        title: '2日目の会議',
        start: '2026-07-16T10:00',
        end: '2026-07-16T11:00',
        resourceId: 'room-a',
      },
    ];
    const { container } = render(
      <Harness resources={[ROOM_A]} resourceViewDays={2} events={events} />,
    );
    const columns = container.querySelectorAll('[data-koyomi="resource-column"]');
    expect(columns[0]?.querySelector('[data-koyomi="timegrid-event"]')?.textContent).toContain(
      '1日目の会議',
    );
    expect(columns[1]?.querySelector('[data-koyomi="timegrid-event"]')?.textContent).toContain(
      '2日目の会議',
    );
  });
});

describe('ResourceView - 初期スクロール位置（initialScrollTime）・命令的スクロール（scrollToTime）', () => {
  /** jsdom は scrollHeight を常に 0 として扱うため、テスト内で固定値へ差し替える。 */
  let scrollHeightDescriptor: PropertyDescriptor | undefined;

  beforeEach(() => {
    scrollHeightDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollHeight');
    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
      configurable: true,
      get: () => 2000,
    });
  });

  afterEach(() => {
    if (scrollHeightDescriptor !== undefined) {
      Object.defineProperty(HTMLElement.prototype, 'scrollHeight', scrollHeightDescriptor);
    }
  });

  /**
   * 縦横のスクロールはルート（[data-koyomi="resource"]）が一括で担う（見出し行は
   * sticky）。initialScrollTime / scrollToTime はルートの scrollTop を変更しなければ
   * 実ブラウザで無効になる。
   */
  function getScroller(container: HTMLElement): HTMLElement {
    const root = container.querySelector('[data-koyomi="resource"]');
    if (!(root instanceof HTMLElement)) {
      throw new Error('resource ルートが見つかりません');
    }
    return root;
  }

  it('initialScrollTime 省略時はマウント時に scrollTop が変化しない（回帰ペア）', () => {
    const { container } = render(<Harness resources={[ROOM_A]} />);
    expect(getScroller(container).scrollTop).toBe(0);
  });

  it('initialScrollTime 指定時、グリッドが表示された時点で 1 回だけ scrollTop が設定される', () => {
    const { container } = render(
      <Harness resources={[ROOM_A]} viewProps={{ initialScrollTime: '09:00' }} />,
    );
    expect(getScroller(container).scrollTop).toBe((540 / 1440) * 2000);
  });

  it('ref.current.scrollToTime(time) で任意のタイミングにスクロールできる', () => {
    const handleRef = createRef<ResourceViewHandle>();
    const { container } = render(<Harness resources={[ROOM_A]} viewProps={{ ref: handleRef }} />);
    const body = getScroller(container);
    expect(body.scrollTop).toBe(0);

    act(() => {
      handleRef.current?.scrollToTime('12:00');
    });
    expect(body.scrollTop).toBe((720 / 1440) * 2000);
  });

  it('表示時間帯制限（slotMinTime/slotMaxTime）を指定していても initialScrollTime/scrollToTime は機能する（独立性の確認）', () => {
    const handleRef = createRef<ResourceViewHandle>();
    const { container } = render(
      <Harness
        resources={[ROOM_A]}
        slotMinTime="08:00"
        slotMaxTime="20:00"
        viewProps={{ initialScrollTime: '10:00', ref: handleRef }}
      />,
    );
    const body = getScroller(container);
    expect(body.scrollTop).toBe(((600 - 480) / (1200 - 480)) * 2000);

    act(() => {
      handleRef.current?.scrollToTime('14:00');
    });
    expect(body.scrollTop).toBe(((840 - 480) / (1200 - 480)) * 2000);
  });

  it('アンマウント後に再マウントすると initialScrollTime が再適用される', () => {
    const { container, unmount } = render(
      <Harness resources={[ROOM_A]} viewProps={{ initialScrollTime: '09:00' }} />,
    );
    const body = getScroller(container);
    expect(body.scrollTop).toBe((540 / 1440) * 2000);
    body.scrollTop = 999;
    unmount();

    const { container: remounted } = render(
      <Harness resources={[ROOM_A]} viewProps={{ initialScrollTime: '09:00' }} />,
    );
    expect(getScroller(remounted).scrollTop).toBe((540 / 1440) * 2000);
  });

  it('リソースが後から読み込まれた場合、グリッドが表示された時点で initialScrollTime が適用される', () => {
    const sink: { current: UseCalendarResult | null } = { current: null };
    const { container } = render(
      <Harness sink={sink} viewProps={{ initialScrollTime: '09:00' }} />,
    );
    // リソースが 0 件の間は空状態のみで、グリッド（スクロール対象）は描画されない
    expect(container.querySelector('[data-koyomi="resource-empty"]')).not.toBeNull();
    expect(getScroller(container).scrollTop).toBe(0);

    act(() => {
      sink.current?.api.setResources([ROOM_A]);
    });
    expect(container.querySelector('[data-koyomi="resource-empty"]')).toBeNull();
    expect(getScroller(container).scrollTop).toBe((540 / 1440) * 2000);
  });

  it('別のビューの間もマウントされ続けている場合、リソースビューへ切り替えた時点で initialScrollTime が適用される', () => {
    const sink: { current: UseCalendarResult | null } = { current: null };
    const { container } = render(
      <Harness
        initialView="month"
        resources={[ROOM_A]}
        sink={sink}
        viewProps={{ initialScrollTime: '09:00' }}
      />,
    );
    expect(container.querySelector('[data-koyomi="resource"]')).toBeNull();

    act(() => {
      sink.current?.api.setView('resource');
    });
    expect(getScroller(container).scrollTop).toBe((540 / 1440) * 2000);
  });

  it('グリッドが表示されたままの更新（日付移動・リソースの入れ替え）では initialScrollTime を適用し直さない', () => {
    const sink: { current: UseCalendarResult | null } = { current: null };
    const { container } = render(
      <Harness resources={[ROOM_A]} sink={sink} viewProps={{ initialScrollTime: '09:00' }} />,
    );
    const scroller = getScroller(container);
    scroller.scrollTop = 999; // 利用者がスクロールした位置

    act(() => {
      sink.current?.api.next();
    });
    act(() => {
      sink.current?.api.setResources([{ id: 'other', title: '別の部屋' }]);
    });
    expect(getScroller(container)).toBe(scroller);
    expect(scroller.scrollTop).toBe(999);
  });
});

describe('ResourceView - リソース列のアクセシブルネーム', () => {
  it('本文のリソース列（resource-column）に role="group" とリソース名の aria-label が付き、未割り当て列は「未割り当て」になる', () => {
    const { container } = render(<Harness resources={[ROOM_A]} unassignedLane="always" />);
    const columns = container.querySelectorAll('[data-koyomi="resource-column"]');
    expect(columns[0]).toHaveAttribute('role', 'group');
    expect(columns[0]).toHaveAttribute('aria-label', '会議室A');
    expect(columns[1]).toHaveAttribute('aria-label', '未割り当て');
  });
});

describe('ResourceView - 終日行のあふれ（allDayMaxEvents）', () => {
  /** 2026-07-15 を覆う単日の終日イベント（room-a 割当）を `count` 件生成する。 */
  function alldayEvents(count: number): CalendarEvent[] {
    return Array.from({ length: count }, (_, index) => ({
      id: `allday-${index}`,
      title: `終日 ${index}`,
      start: '2026-07-15',
      end: '2026-07-16',
      allDay: true,
      resourceId: 'room-a',
    }));
  }

  it('上限を超過した終日アイテムは描画されず、あふれのある列に「+N 件」ボタンが表示される', () => {
    const { container, getByRole } = render(
      <Harness resources={[ROOM_A]} events={alldayEvents(3)} allDayMaxEvents={2} />,
    );
    expect(container.querySelectorAll('[data-koyomi="allday-event"]')).toHaveLength(2);

    const overflowButtons = container.querySelectorAll('[data-koyomi="allday-overflow"]');
    expect(overflowButtons).toHaveLength(1);
    expect(overflowButtons[0]?.textContent).toBe('+1 件');
    // アクセシブルネームはラベル（「+N 件」）から決まる
    expect(getByRole('button', { name: '+1 件' })).toBe(overflowButtons[0]);
  });

  it('既定（allDayMaxEvents 未指定）では全件が描画され、あふれボタンも高さの変化もない（対検証）', () => {
    const { container } = render(<Harness resources={[ROOM_A]} events={alldayEvents(5)} />);
    expect(container.querySelectorAll('[data-koyomi="allday-event"]')).toHaveLength(5);
    expect(container.querySelector('[data-koyomi="allday-overflow"]')).toBeNull();
    const cell = container.querySelector('[data-koyomi="resource-allday-cell"]');
    expect(cell).toHaveStyle({ minHeight: 'calc(5 * var(--koyomi-lane-height, 24px))' });
  });

  it('終日セルの高さ（minHeight）は表示アイテム数＋あふれボタン行に追従する', () => {
    const { container } = render(
      <Harness resources={[ROOM_A]} events={alldayEvents(4)} allDayMaxEvents={2} />,
    );
    const cell = container.querySelector('[data-koyomi="resource-allday-cell"]');
    // 表示アイテム 2 件 + あふれボタン行 1 本
    expect(cell).toHaveStyle({ minHeight: 'calc(3 * var(--koyomi-lane-height, 24px))' });
  });

  it('クリックで onAllDayOverflowClick が対象列付きで呼ばれる', () => {
    const onAllDayOverflowClick = vi.fn();
    const { container } = render(
      <Harness
        resources={[ROOM_A]}
        events={alldayEvents(3)}
        allDayMaxEvents={2}
        callbacks={{ onAllDayOverflowClick }}
      />,
    );
    const overflowButton = container.querySelector('[data-koyomi="allday-overflow"]');
    if (!(overflowButton instanceof HTMLElement)) {
      throw new Error('overflow button not found');
    }
    fireEvent.click(overflowButton);
    expect(onAllDayOverflowClick).toHaveBeenCalledTimes(1);
    const [info, hiddenOccurrences, details] = onAllDayOverflowClick.mock.calls[0] ?? [];
    expect(info).toMatchObject({ dayKey: '2026-07-15', view: 'resource' });
    expect(info.column?.key).toBe('r:room-a');
    expect(hiddenOccurrences).toHaveLength(1);
    expect(hiddenOccurrences[0]?.eventId).toBe('allday-2');
    expect(details.visibleOccurrences).toHaveLength(2);
  });

  it('renderOverflowLabel と overflowButtonProps がボタンに反映される', () => {
    const { container } = render(
      <Harness
        resources={[ROOM_A]}
        events={alldayEvents(3)}
        allDayMaxEvents={2}
        viewProps={{
          renderOverflowLabel: (column, ctx) => (
            <span data-testid="custom-allday-overflow">
              {column.dayKey}:他{ctx.hiddenOccurrences.length}件
            </span>
          ),
          overflowButtonProps: () => ({ 'aria-haspopup': 'dialog', 'aria-expanded': false }),
        }}
      />,
    );
    const overflowButton = container.querySelector('[data-koyomi="allday-overflow"]');
    expect(overflowButton).toHaveAttribute('aria-haspopup', 'dialog');
    expect(overflowButton).toHaveAttribute('aria-expanded', 'false');
    expect(
      overflowButton?.querySelector('[data-testid="custom-allday-overflow"]')?.textContent,
    ).toBe('2026-07-15:他1件');
  });
});

/** `renderEvent` で場所（`event.location`）だけを描画するレンダラー（参照を固定する）。 */
function renderTimedLocation(item: PositionedOccurrence): ReactElement {
  return <span data-testid="loc">{item.occurrence.event.location}</span>;
}

/** `renderAllDayItem` で場所（`event.location`）だけを描画するレンダラー（参照を固定する）。 */
function renderAllDayLocation(occurrence: EventOccurrence): ReactElement {
  return <span data-testid="allday-loc">{occurrence.event.location}</span>;
}

/** `renderColumnHeader` でリソースの `extendedProps.floor` と列内の時間指定イベント件数を描画する。 */
function renderHeaderWithDetails(column: ResourceColumn): ReactElement {
  const { floor } = column.resource?.extendedProps ?? {};
  return (
    <span data-testid="header-details">
      {String(floor)}階:{column.items.length}件
    </span>
  );
}

describe('ResourceView - イベント・リソース更新の反映', () => {
  const rooms: readonly CalendarResource[] = [
    { id: 'r1', title: '会議室1' },
    { id: 'r2', title: '会議室2' },
    { id: 'r3', title: '会議室3' },
    { id: 'r4', title: '会議室4' },
  ];
  const events: readonly CalendarEvent[] = [
    {
      id: 'e1',
      title: '会議',
      start: '2026-07-15T10:00',
      end: '2026-07-15T11:00',
      location: '会議室A',
      resourceId: 'r1',
    },
  ];

  it('表示位置に関係しないフィールド（location）だけを更新しても renderEvent の内容が更新される', () => {
    const sink: { current: UseCalendarResult | null } = { current: null };
    const { container } = render(
      <Harness
        resources={rooms}
        events={events}
        sink={sink}
        viewProps={{ renderEvent: renderTimedLocation }}
      />,
    );
    expect(container.querySelector('[data-testid="loc"]')?.textContent).toBe('会議室A');
    act(() => {
      sink.current?.api.updateEvent('e1', { location: '会議室B' });
    });
    expect(container.querySelector('[data-testid="loc"]')?.textContent).toBe('会議室B');
  });

  it('終日アイテムも、location だけの更新で renderAllDayItem の内容が更新される', () => {
    const sink: { current: UseCalendarResult | null } = { current: null };
    const allDayEvents: readonly CalendarEvent[] = [
      {
        id: 'a1',
        title: '出張',
        start: '2026-07-15',
        allDay: true,
        location: '大阪',
        resourceId: 'r1',
      },
    ];
    const { container } = render(
      <Harness
        resources={rooms}
        events={allDayEvents}
        sink={sink}
        viewProps={{ renderAllDayItem: renderAllDayLocation }}
      />,
    );
    expect(container.querySelector('[data-testid="allday-loc"]')?.textContent).toBe('大阪');
    act(() => {
      sink.current?.api.updateEvent('a1', { location: '福岡' });
    });
    expect(container.querySelector('[data-testid="allday-loc"]')?.textContent).toBe('福岡');
  });

  it('extendedProps だけを更新した後のクリックでは、onEventClick に更新後のイベントが渡る', () => {
    const sink: { current: UseCalendarResult | null } = { current: null };
    const onEventClick = vi.fn<(occurrence: EventOccurrence) => void>();
    const { container } = render(
      <Harness resources={rooms} events={events} sink={sink} callbacks={{ onEventClick }} />,
    );
    act(() => {
      sink.current?.api.updateEvent('e1', { extendedProps: { status: 'done' } });
    });
    const eventEl = container.querySelector('[data-koyomi="timegrid-event"]');
    expect(eventEl).not.toBeNull();
    if (eventEl !== null) {
      fireEvent.click(eventEl);
    }
    expect(onEventClick).toHaveBeenCalledTimes(1);
    expect(onEventClick.mock.calls[0]?.[0].event.extendedProps).toEqual({ status: 'done' });
  });

  it('resourceIds を更新した後のキーボード列移動は、更新後の resourceIds を基準に担当リソースを置き換える', () => {
    const sink: { current: UseCalendarResult | null } = { current: null };
    const multiResourceEvents: readonly CalendarEvent[] = [
      {
        id: 'e1',
        title: '会議',
        start: '2026-07-15T10:00',
        end: '2026-07-15T11:00',
        resourceIds: ['r1', 'r3'],
      },
    ];
    const { container } = render(
      <Harness resources={rooms} events={multiResourceEvents} sink={sink} />,
    );
    act(() => {
      sink.current?.api.updateEvent('e1', { resourceIds: ['r1', 'r4'] });
    });
    const eventEl = container.querySelector(
      '[data-koyomi="resource-column"][data-koyomi-resource="r:r1"] [data-koyomi-occurrence]',
    );
    expect(eventEl).not.toBeNull();
    act(() => {
      if (eventEl !== null) {
        fireEvent.keyDown(eventEl, { key: 'ArrowRight' });
      }
    });
    const updated = sink.current?.state.events.find((event) => event.id === 'e1');
    expect(updated?.resourceIds).toEqual(['r2', 'r4']);
  });

  it('リソースの extendedProps だけを更新しても renderColumnHeader の内容が更新される', () => {
    const sink: { current: UseCalendarResult | null } = { current: null };
    const { container } = render(
      <Harness
        resources={[{ id: 'r1', title: '会議室1', extendedProps: { floor: 3 } }]}
        events={events}
        sink={sink}
        viewProps={{ renderColumnHeader: renderHeaderWithDetails }}
      />,
    );
    expect(container.querySelector('[data-testid="header-details"]')?.textContent).toBe('3階:1件');
    act(() => {
      sink.current?.api.setResources([{ id: 'r1', title: '会議室1', extendedProps: { floor: 5 } }]);
    });
    expect(container.querySelector('[data-testid="header-details"]')?.textContent).toBe('5階:1件');
  });
});
