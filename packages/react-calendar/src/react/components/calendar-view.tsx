/**
 * @packageDocumentation
 * `CalendarView` — 現在のビューに応じてビューコンポーネントを出し分けるスイッチ。
 */

import type { ReactElement, ReactNode } from 'react';
import type {
  EventOccurrence,
  EventSegment,
  ListDay,
  MonthDay,
  PositionedOccurrence,
  ResourceColumn,
  TimeGridDay,
  TimelineItem,
  TimelineRow,
  YearDay,
  YearMonth,
} from '../../core/types';
import { useCalendarContext } from '../context';
import type {
  EventContentContext,
  MonthOverflowButtonProps,
  MonthOverflowLabelContext,
  SlotRenderContext,
} from '../types';
import { ListView } from './list-view';
import { MonthView } from './month-view';
import { MultiMonthView } from './multi-month-view';
import { ResourceView } from './resource-view';
import { TimeGridView } from './time-grid-view';
import { TimelineView } from './timeline-view';
import type { ListVisibleRangeChangeInfo } from './virtual-list-view';
import { VirtualListView } from './virtual-list-view';
import type { ResourceVisibleRangeChangeInfo } from './virtual-resource-view';
import { VirtualResourceView } from './virtual-resource-view';
import type { TimelineVisibleRangeChangeInfo } from './virtual-timeline-view';
import { VirtualTimelineView } from './virtual-timeline-view';
import { YearView } from './year-view';

/**
 * `CalendarView` の props。各ビューのカスタム描画関数・仮想化設定を転送する。
 * 文言のカスタマイズは `CalendarProvider` の `messages` prop で行う
 * （各ビューが `useCalendarContext().messages` を直接参照するため、
 * `CalendarView` 経由の転送は不要）。ビュー横断のイベント内容も同様に
 * `CalendarProvider` の `renderEventContent` prop で一括定義でき、転送は不要
 * （ビュー個別の `render*Event` 系 prop が指定されたスロットではそちらが優先される）。
 *
 * 命名は転送先のビュー名を接頭辞に持つ（例: `renderListEvent` → `ListView`
 * の `renderEvent`）。これは複数のビューが同名の prop（例: 各ビューの
 * `renderDayHeader`）を持ちうるため、1 つの `CalendarViewProps` 内で
 * 衝突しないようにする命名規則。`render` / `on` で始まる prop は、その直後に
 * ビュー名を入れる（例: `onListVisibleRangeChange` → `VirtualListView` の
 * `onVisibleRangeChange`）。
 *
 * 仮想化版のビューだけが持つ prop（`listEstimateDayHeight` / `resourceColumnWidth` /
 * `timelineOverscan` / `on*VisibleRangeChange` など）は、対応する `virtualize*` が
 * `true` のときだけ転送され、それ以外では無視される。
 */
export interface CalendarViewProps {
  /** 月ビューのセグメントのカスタム描画。`MonthView` の `renderEvent` に転送する。 */
  renderMonthEvent?: (segment: EventSegment, ctx: EventContentContext) => ReactNode;
  /** 週/日ビューのイベントブロックのカスタム描画。`TimeGridView` の `renderEvent` に転送する。 */
  renderTimeGridEvent?: (item: PositionedOccurrence, ctx: EventContentContext) => ReactNode;
  /**
   * 週/日ビューの終日行の帯のカスタム描画。`TimeGridView` の `renderAllDayEvent` に転送する。
   * 省略時はタイトルのみ。
   */
  renderTimeGridAllDayEvent?: (segment: EventSegment, ctx: EventContentContext) => ReactNode;
  /**
   * 週/日ビューの初期スクロール位置（`'HH:mm'`）。`TimeGridView` の
   * `initialScrollTime` に転送する。ref は転送しない（`TimeGridView` を直接使うこと）。
   */
  timeGridInitialScrollTime?: string;
  /**
   * 週/日ビューの終日行の「+N 件」ボタン（`allDayMaxEvents` 指定時）のラベル内容の
   * カスタム描画。`TimeGridView` の `renderOverflowLabel` に転送する。
   */
  renderTimeGridOverflowLabel?: (day: TimeGridDay, ctx: MonthOverflowLabelContext) => ReactNode;
  /**
   * 週/日ビューの終日行の「+N 件」ボタンに追加する props。`TimeGridView` の
   * `overflowButtonProps` に転送する。`aria-haspopup` / `aria-expanded` など、
   * 自前のポップオーバー UI と連携する ARIA 属性を付与する用途に使う。
   */
  timeGridOverflowButtonProps?: (
    day: TimeGridDay,
    hiddenOccurrences: readonly EventOccurrence[],
  ) => MonthOverflowButtonProps;
  /** リストビューのイベント行のカスタム描画。`ListView` の `renderEvent` に転送する。 */
  renderListEvent?: (occurrence: EventOccurrence, ctx: EventContentContext) => ReactNode;
  /** リストビューの日付見出しのカスタム描画。`ListView` の `renderDayHeader` に転送する。 */
  renderListDayHeader?: (day: ListDay, ctx: SlotRenderContext) => ReactNode;
  /**
   * リストビューを仮想化する（`ListView` の代わりに `VirtualListView` を使う）。
   * 大量の予定・長期間表示での DOM 肥大を抑える。既定 `false`（全件描画の `ListView`）。
   * 有効時はスクロールコンテナに境界高を CSS で与えること
   * （`[data-koyomi="list"][data-koyomi-virtualized]`）。詳細は `VirtualListView` を参照。
   * リスト系のカスタム描画（`renderListEvent` 等）はそのまま転送される。
   */
  virtualizeList?: boolean;
  /** 仮想化時の日セクション推定高。`VirtualListView` の `estimateDayHeight` に転送する。 */
  listEstimateDayHeight?: number | ((day: ListDay, index: number) => number);
  /** 仮想化時の前後 overscan 日数。`VirtualListView` の `overscan` に転送する。 */
  listOverscan?: number;
  /**
   * 仮想化時の、イベント行 1 件分の推定高（px）。`VirtualListView` の
   * `estimateItemHeight` に転送する（予定の多い日のセクション内ウィンドウ描画に使う）。
   */
  listEstimateItemHeight?: number;
  /**
   * 仮想化時に、日セクション内のウィンドウ描画を適用するイベント件数の閾値。
   * `VirtualListView` の `sectionItemWindowThreshold` に転送する。
   */
  listSectionItemWindowThreshold?: number;
  /**
   * 仮想化時に、可視ウィンドウ（日の可視範囲）が変わったときに呼ばれるコールバック。
   * `VirtualListView` の `onVisibleRangeChange` に転送する。
   */
  onListVisibleRangeChange?: (info: ListVisibleRangeChangeInfo) => void;
  /** 月ビューの日セルのカスタム描画。`MonthView` の `renderDayCell` に転送する。 */
  renderMonthDayCell?: (day: MonthDay, ctx: SlotRenderContext) => ReactNode;
  /**
   * 月ビューの「+N 件」ボタンに追加する props。`MonthView` の `overflowButtonProps` に転送する。
   * `aria-haspopup` / `aria-expanded` など、自前のポップオーバー UI と連携する ARIA 属性を
   * 付与する用途に使う。
   */
  monthOverflowButtonProps?: (
    day: MonthDay,
    hiddenOccurrences: readonly EventOccurrence[],
  ) => MonthOverflowButtonProps;
  /**
   * 月ビューの「+N 件」ボタンのラベル内容のカスタム描画。`MonthView` の
   * `renderOverflowLabel` に転送する。
   */
  renderMonthOverflowLabel?: (day: MonthDay, ctx: MonthOverflowLabelContext) => ReactNode;
  /** 週/日ビューの日ヘッダーのカスタム描画。`TimeGridView` の `renderDayHeader` に転送する。 */
  renderTimeGridDayHeader?: (day: TimeGridDay, ctx: SlotRenderContext) => ReactNode;
  /** 年ビューの月見出しのカスタム描画。`YearView` の `renderMonthHeader` に転送する。 */
  renderYearMonthHeader?: (month: YearMonth, ctx: SlotRenderContext) => ReactNode;
  /** 年ビューの日セルのカスタム描画。`YearView` の `renderDayCell` に転送する。 */
  renderYearDayCell?: (day: YearDay, ctx: SlotRenderContext) => ReactNode;
  /** 複数月ビューのセグメントのカスタム描画。`MultiMonthView` の `renderEvent` に転送する。 */
  renderMultiMonthEvent?: (segment: EventSegment, ctx: EventContentContext) => ReactNode;
  /** 複数月ビューの日セルのカスタム描画。`MultiMonthView` の `renderDayCell` に転送する。 */
  renderMultiMonthDayCell?: (day: MonthDay, ctx: SlotRenderContext) => ReactNode;
  /**
   * 複数月ビューの「+N 件」ボタンに追加する props。`MultiMonthView` の
   * `overflowButtonProps` に転送する。
   */
  multiMonthOverflowButtonProps?: (
    day: MonthDay,
    hiddenOccurrences: readonly EventOccurrence[],
  ) => MonthOverflowButtonProps;
  /**
   * 複数月ビューの「+N 件」ボタンのラベル内容のカスタム描画。`MultiMonthView` の
   * `renderOverflowLabel` に転送する。
   */
  renderMultiMonthOverflowLabel?: (day: MonthDay, ctx: MonthOverflowLabelContext) => ReactNode;
  /**
   * リソースビューのイベントブロックのカスタム描画。`ResourceView` / `VirtualResourceView` の
   * `renderEvent` に転送する（時間指定のみ。終日は `renderResourceAllDayItem` を使う）。
   */
  renderResourceEvent?: (item: PositionedOccurrence, ctx: EventContentContext) => ReactNode;
  /**
   * リソースビューの終日アイテムのカスタム描画。`ResourceView` / `VirtualResourceView` の
   * `renderAllDayItem` に転送する。省略時はタイトルのみ。
   */
  renderResourceAllDayItem?: (occurrence: EventOccurrence, ctx: EventContentContext) => ReactNode;
  /**
   * リソースビューの列見出しのカスタム描画。`ResourceView` / `VirtualResourceView` の
   * `renderColumnHeader` に転送する。
   */
  renderResourceColumnHeader?: (column: ResourceColumn, ctx: SlotRenderContext) => ReactNode;
  /**
   * リソースビューの初期スクロール位置（`'HH:mm'`）。`ResourceView` /
   * `VirtualResourceView` の `initialScrollTime` に転送する。ref は転送しない
   * （`ResourceView` / `VirtualResourceView` を直接使うこと）。
   */
  resourceInitialScrollTime?: string;
  /**
   * リソースビューの終日行の「+N 件」ボタン（`allDayMaxEvents` 指定時）のラベル内容の
   * カスタム描画。`ResourceView` / `VirtualResourceView` の `renderOverflowLabel` に転送する。
   */
  renderResourceOverflowLabel?: (
    column: ResourceColumn,
    ctx: MonthOverflowLabelContext,
  ) => ReactNode;
  /**
   * リソースビューの終日行の「+N 件」ボタンに追加する props。`ResourceView` /
   * `VirtualResourceView` の `overflowButtonProps` に転送する。
   */
  resourceOverflowButtonProps?: (
    column: ResourceColumn,
    hiddenOccurrences: readonly EventOccurrence[],
  ) => MonthOverflowButtonProps;
  /**
   * リソースビューを仮想化する（`ResourceView` の代わりに `VirtualResourceView` を使う）。
   * 数百列規模のリソースでの DOM 肥大を抑える。既定 `false`（全件描画の `ResourceView`）。
   * 有効時はスクロールコンテナに境界幅を CSS で与えること
   * （`[data-koyomi="resource"][data-koyomi-virtualized]`）。詳細は `VirtualResourceView` を参照。
   * リソース系のカスタム描画（`renderResourceEvent` 等）はそのまま転送される。
   */
  virtualizeResource?: boolean;
  /** 仮想化時の列 1 本分の幅（px）。`VirtualResourceView` の `columnWidth` に転送する。 */
  resourceColumnWidth?: number;
  /** 仮想化時の前後 overscan 列数。`VirtualResourceView` の `overscan` に転送する。 */
  resourceOverscan?: number;
  /**
   * 仮想化時に、可視ウィンドウ（列の可視範囲）が変わったときに呼ばれるコールバック。
   * `VirtualResourceView` の `onVisibleRangeChange` に転送する。
   */
  onResourceVisibleRangeChange?: (info: ResourceVisibleRangeChangeInfo) => void;
  /** タイムラインの帯のカスタム描画。`TimelineView` の `renderEvent` に転送する。 */
  renderTimelineEvent?: (item: TimelineItem, ctx: EventContentContext) => ReactNode;
  /** タイムラインの行見出しのカスタム描画。`TimelineView` の `renderRowHeader` に転送する。 */
  renderTimelineRowHeader?: (row: TimelineRow, ctx: SlotRenderContext) => ReactNode;
  /**
   * タイムラインを仮想化する（`TimelineView` の代わりに `VirtualTimelineView` を使う）。
   * 数百行規模のリソースでの DOM 肥大を抑える。既定 `false`（全件描画の `TimelineView`）。
   * 有効時はスクロールコンテナに境界高を CSS で与えること（`[data-koyomi="timeline-body"]`）。
   * 詳細は `VirtualTimelineView` を参照。タイムライン系のカスタム描画
   * （`renderTimelineEvent` 等）はそのまま転送される。
   */
  virtualizeTimeline?: boolean;
  /**
   * 仮想化時の行 1 件分の推定高（px）。`VirtualTimelineView` の `estimateRowHeight` に
   * 転送する。
   */
  timelineEstimateRowHeight?: number | ((row: TimelineRow, index: number) => number);
  /** 仮想化時の前後 overscan 行数。`VirtualTimelineView` の `overscan` に転送する。 */
  timelineOverscan?: number;
  /**
   * 仮想化時の、時間軸（横方向）の前後 overscan 日数。`VirtualTimelineView` の
   * `overscanDays` に転送する。
   */
  timelineOverscanDays?: number;
  /**
   * 仮想化時に、可視ウィンドウ（行・日の可視範囲）が変わったときに呼ばれるコールバック。
   * `VirtualTimelineView` の `onVisibleRangeChange` に転送する。
   */
  onTimelineVisibleRangeChange?: (info: TimelineVisibleRangeChangeInfo) => void;
}

/**
 * 現在のビュー（`state.view`）に応じて、月・週/日・リスト・年・複数月・
 * リソース・タイムラインの各ビューコンポーネントを出し分ける。
 * `virtualizeList` / `virtualizeResource` / `virtualizeTimeline` を指定したビューでは、
 * 対応する仮想化版コンポーネントを描画する。
 *
 * `CalendarProvider` の配下で使用する。ルート要素には
 * `data-koyomi="root"` と `data-koyomi-view` が付き、デフォルトテーマの
 * 適用起点になる。
 *
 * @example
 * ```tsx
 * const calendar = useCalendar();
 * return (
 *   <CalendarProvider value={calendar} callbacks={{ onEventClick: openDetail }}>
 *     <Toolbar />
 *     <CalendarView />
 *   </CalendarProvider>
 * );
 * ```
 */
export function CalendarView(props: CalendarViewProps): ReactElement {
  const { state } = useCalendarContext();

  /** 現在のビューに対応するコンポーネントを返す。 */
  function view(): ReactElement | null {
    switch (state.view) {
      case 'month':
        return (
          <MonthView
            {...(props.renderMonthEvent ? { renderEvent: props.renderMonthEvent } : {})}
            {...(props.renderMonthDayCell ? { renderDayCell: props.renderMonthDayCell } : {})}
            {...(props.monthOverflowButtonProps
              ? { overflowButtonProps: props.monthOverflowButtonProps }
              : {})}
            {...(props.renderMonthOverflowLabel
              ? { renderOverflowLabel: props.renderMonthOverflowLabel }
              : {})}
          />
        );
      case 'week':
      case 'day':
        return (
          <TimeGridView
            {...(props.renderTimeGridEvent ? { renderEvent: props.renderTimeGridEvent } : {})}
            {...(props.renderTimeGridAllDayEvent
              ? { renderAllDayEvent: props.renderTimeGridAllDayEvent }
              : {})}
            {...(props.renderTimeGridDayHeader
              ? { renderDayHeader: props.renderTimeGridDayHeader }
              : {})}
            {...(props.timeGridInitialScrollTime !== undefined
              ? { initialScrollTime: props.timeGridInitialScrollTime }
              : {})}
            {...(props.renderTimeGridOverflowLabel
              ? { renderOverflowLabel: props.renderTimeGridOverflowLabel }
              : {})}
            {...(props.timeGridOverflowButtonProps
              ? { overflowButtonProps: props.timeGridOverflowButtonProps }
              : {})}
          />
        );
      case 'list': {
        // 共通のリスト系 props（ListView / VirtualListView で同じ）。
        const listProps = {
          ...(props.renderListEvent ? { renderEvent: props.renderListEvent } : {}),
          ...(props.renderListDayHeader ? { renderDayHeader: props.renderListDayHeader } : {}),
        };
        if (props.virtualizeList === true) {
          return (
            <VirtualListView
              {...listProps}
              {...(props.listEstimateDayHeight !== undefined
                ? { estimateDayHeight: props.listEstimateDayHeight }
                : {})}
              {...(props.listOverscan !== undefined ? { overscan: props.listOverscan } : {})}
              {...(props.listEstimateItemHeight !== undefined
                ? { estimateItemHeight: props.listEstimateItemHeight }
                : {})}
              {...(props.listSectionItemWindowThreshold !== undefined
                ? { sectionItemWindowThreshold: props.listSectionItemWindowThreshold }
                : {})}
              {...(props.onListVisibleRangeChange
                ? { onVisibleRangeChange: props.onListVisibleRangeChange }
                : {})}
            />
          );
        }
        return <ListView {...listProps} />;
      }
      case 'year':
        return (
          <YearView
            {...(props.renderYearMonthHeader
              ? { renderMonthHeader: props.renderYearMonthHeader }
              : {})}
            {...(props.renderYearDayCell ? { renderDayCell: props.renderYearDayCell } : {})}
          />
        );
      case 'multiMonth':
        return (
          <MultiMonthView
            {...(props.renderMultiMonthEvent ? { renderEvent: props.renderMultiMonthEvent } : {})}
            {...(props.renderMultiMonthDayCell
              ? { renderDayCell: props.renderMultiMonthDayCell }
              : {})}
            {...(props.multiMonthOverflowButtonProps
              ? { overflowButtonProps: props.multiMonthOverflowButtonProps }
              : {})}
            {...(props.renderMultiMonthOverflowLabel
              ? { renderOverflowLabel: props.renderMultiMonthOverflowLabel }
              : {})}
          />
        );
      case 'resource': {
        // 共通のリソース系 props（ResourceView / VirtualResourceView で同じ）。
        const resourceProps = {
          ...(props.renderResourceEvent ? { renderEvent: props.renderResourceEvent } : {}),
          ...(props.renderResourceAllDayItem
            ? { renderAllDayItem: props.renderResourceAllDayItem }
            : {}),
          ...(props.renderResourceColumnHeader
            ? { renderColumnHeader: props.renderResourceColumnHeader }
            : {}),
          ...(props.resourceInitialScrollTime !== undefined
            ? { initialScrollTime: props.resourceInitialScrollTime }
            : {}),
          ...(props.renderResourceOverflowLabel
            ? { renderOverflowLabel: props.renderResourceOverflowLabel }
            : {}),
          ...(props.resourceOverflowButtonProps
            ? { overflowButtonProps: props.resourceOverflowButtonProps }
            : {}),
        };
        if (props.virtualizeResource === true) {
          return (
            <VirtualResourceView
              {...resourceProps}
              {...(props.resourceColumnWidth !== undefined
                ? { columnWidth: props.resourceColumnWidth }
                : {})}
              {...(props.resourceOverscan !== undefined
                ? { overscan: props.resourceOverscan }
                : {})}
              {...(props.onResourceVisibleRangeChange
                ? { onVisibleRangeChange: props.onResourceVisibleRangeChange }
                : {})}
            />
          );
        }
        return <ResourceView {...resourceProps} />;
      }
      case 'timeline': {
        // 共通のタイムライン系 props（TimelineView / VirtualTimelineView で同じ）。
        const timelineProps = {
          ...(props.renderTimelineEvent ? { renderEvent: props.renderTimelineEvent } : {}),
          ...(props.renderTimelineRowHeader
            ? { renderRowHeader: props.renderTimelineRowHeader }
            : {}),
        };
        if (props.virtualizeTimeline === true) {
          return (
            <VirtualTimelineView
              {...timelineProps}
              {...(props.timelineEstimateRowHeight !== undefined
                ? { estimateRowHeight: props.timelineEstimateRowHeight }
                : {})}
              {...(props.timelineOverscan !== undefined
                ? { overscan: props.timelineOverscan }
                : {})}
              {...(props.timelineOverscanDays !== undefined
                ? { overscanDays: props.timelineOverscanDays }
                : {})}
              {...(props.onTimelineVisibleRangeChange
                ? { onVisibleRangeChange: props.onTimelineVisibleRangeChange }
                : {})}
            />
          );
        }
        return <TimelineView {...timelineProps} />;
      }
    }
  }

  return (
    <div data-koyomi="root" data-koyomi-view={state.view}>
      {view()}
    </div>
  );
}
