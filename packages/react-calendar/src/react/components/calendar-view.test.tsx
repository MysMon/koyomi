/**
 * `CalendarView` のテスト。ビューに応じた出し分けとルート要素の属性を検証する。
 */

import { act, fireEvent, render } from '@testing-library/react';
import { type ReactElement, useState } from 'react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  CalendarApi,
  CalendarEvent,
  CalendarResource,
  CalendarViewType,
} from '../../core/types';
import { CalendarProvider } from '../context';
import { overflowPopoverButtonProps } from '../overflow-popover-props';
import type { CalendarInteractionCallbacks, EventContentRenderer } from '../types';
import { useCalendar } from '../use-calendar';
import type { CalendarViewProps } from './calendar-view';
import { CalendarView } from './calendar-view';

/** テスト用の固定「現在時刻」。東京の 2026-07-15 10:00。 */
const NOW = new Date('2026-07-15T01:00:00Z');

/** `renderView` の既定イベント（2026-07-15 の会議 1 件）。 */
const DEFAULT_EVENTS: readonly CalendarEvent[] = [
  { id: 'e1', title: '会議', start: '2026-07-15T10:00', end: '2026-07-15T11:00' },
];

/** `renderView` の既定リソース（リソース未指定時は空配列で固定参照を渡す）。 */
const EMPTY_RESOURCES: readonly CalendarResource[] = [];

/** イベントなしで描画するテスト用（毎レンダー同じ参照を渡す）。 */
const NO_EVENTS: readonly CalendarEvent[] = [];

/** `renderView` の追加設定。 */
interface RenderViewExtra {
  /** 描画後の `calendar.api` を受け取る（`api.setResources` 等をテストから呼ぶため）。 */
  apiRef?: { current: CalendarApi | null };
  /** 終日行に表示する最大件数（{@link CalendarOptions.allDayMaxEvents}）。 */
  allDayMaxEvents?: number;
  /** タイムラインビューの表示日数（{@link CalendarOptions.timelineDays}）。 */
  timelineDays?: number;
}

/** `CalendarView` を指定ビューで描画するテスト用ラッパ。 */
function renderView(
  initialView: CalendarViewType,
  props?: CalendarViewProps,
  events?: readonly CalendarEvent[],
  resources?: readonly CalendarResource[],
  extra?: RenderViewExtra,
) {
  function Harness(): ReactElement {
    const calendar = useCalendar({
      timeZone: 'Asia/Tokyo',
      now: () => NOW,
      initialDate: NOW,
      initialView,
      events: events ?? DEFAULT_EVENTS,
      resources: resources ?? EMPTY_RESOURCES,
      ...(extra?.allDayMaxEvents !== undefined ? { allDayMaxEvents: extra.allDayMaxEvents } : {}),
      ...(extra?.timelineDays !== undefined ? { timelineDays: extra.timelineDays } : {}),
    });
    if (extra?.apiRef !== undefined) {
      extra.apiRef.current = calendar.api;
    }
    return (
      <CalendarProvider value={calendar}>
        <CalendarView {...(props ?? {})} />
      </CalendarProvider>
    );
  }
  return render(<Harness />);
}

describe('CalendarView', () => {
  it('ルート要素に data-koyomi="root" と data-koyomi-view が付く', () => {
    const { container } = renderView('month');
    const root = container.querySelector('[data-koyomi="root"]');
    expect(root).not.toBeNull();
    expect(root?.getAttribute('data-koyomi-view')).toBe('month');
  });

  it.each([
    ['month', 'month'],
    ['week', 'timegrid'],
    ['day', 'timegrid'],
    ['list', 'list'],
    ['year', 'year'],
    ['multiMonth', 'multimonth'],
    ['resource', 'resource'],
    ['timeline', 'timeline'],
  ] as const)('ビュー %s では data-koyomi="%s" のビューが描画される', (view, expected) => {
    const { container } = renderView(view);
    expect(container.querySelector(`[data-koyomi="${expected}"]`)).not.toBeNull();
    expect(container.querySelector('[data-koyomi="root"]')?.getAttribute('data-koyomi-view')).toBe(
      view,
    );
  });

  describe('render prop / ラベル props の転送', () => {
    it('renderMonthEvent が MonthView へ転送される', () => {
      const { container } = renderView('month', {
        renderMonthEvent: (segment) => (
          <span data-testid="custom-month">{segment.occurrence.event.title}カスタム</span>
        ),
      });

      const event = container.querySelector('[data-koyomi="month-event"]');
      expect(event?.querySelector('[data-testid="custom-month"]')?.textContent).toBe(
        '会議カスタム',
      );
    });

    it('renderMonthOverflowLabel が MonthView の renderOverflowLabel へ転送される', () => {
      const events: CalendarEvent[] = [
        { id: 'e1', title: 'A', start: '2026-07-08T09:00', end: '2026-07-08T09:30' },
        { id: 'e2', title: 'B', start: '2026-07-08T10:00', end: '2026-07-08T10:30' },
        { id: 'e3', title: 'C', start: '2026-07-08T11:00', end: '2026-07-08T11:30' },
        { id: 'e4', title: 'D', start: '2026-07-08T12:00', end: '2026-07-08T12:30' },
        { id: 'e5', title: 'E', start: '2026-07-08T13:00', end: '2026-07-08T13:30' },
      ];
      const { container } = renderView(
        'month',
        {
          renderMonthOverflowLabel: (_day, ctx) => (
            <span data-testid="custom-overflow">残り{ctx.hiddenOccurrences.length}件</span>
          ),
        },
        events,
      );
      const overflowButton = container.querySelector('[data-koyomi="month-overflow"]');
      expect(overflowButton?.querySelector('[data-testid="custom-overflow"]')?.textContent).toBe(
        '残り1件',
      );
    });

    it('renderMultiMonthOverflowLabel が MultiMonthView の renderOverflowLabel へ転送される', () => {
      const events: CalendarEvent[] = [
        { id: 'e1', title: 'A', start: '2026-07-08T09:00', end: '2026-07-08T09:30' },
        { id: 'e2', title: 'B', start: '2026-07-08T10:00', end: '2026-07-08T10:30' },
        { id: 'e3', title: 'C', start: '2026-07-08T11:00', end: '2026-07-08T11:30' },
        { id: 'e4', title: 'D', start: '2026-07-08T12:00', end: '2026-07-08T12:30' },
        { id: 'e5', title: 'E', start: '2026-07-08T13:00', end: '2026-07-08T13:30' },
      ];
      const { container } = renderView(
        'multiMonth',
        {
          renderMultiMonthOverflowLabel: (_day, ctx) => (
            <span data-testid="custom-overflow">残り{ctx.hiddenOccurrences.length}件</span>
          ),
        },
        events,
      );
      const overflowButton = container.querySelector('[data-koyomi="month-overflow"]');
      expect(overflowButton?.querySelector('[data-testid="custom-overflow"]')?.textContent).toBe(
        '残り1件',
      );
    });

    it('renderTimeGridEvent が TimeGridView へ転送される', () => {
      const { container } = renderView('week', {
        renderTimeGridEvent: (item) => (
          <span data-testid="custom-timegrid">{item.occurrence.event.title}カスタム</span>
        ),
      });

      const event = container.querySelector('[data-koyomi="timegrid-event"]');
      expect(event?.querySelector('[data-testid="custom-timegrid"]')?.textContent).toBe(
        '会議カスタム',
      );
    });

    it('renderTimeGridAllDayEvent が TimeGridView の renderAllDayEvent へ転送される', () => {
      const events: CalendarEvent[] = [
        { id: 'ad1', title: '休暇', start: '2026-07-14', end: '2026-07-15', allDay: true },
      ];
      const { container } = renderView(
        'week',
        {
          renderTimeGridAllDayEvent: (segment) => (
            <span data-testid="custom-allday">{segment.occurrence.event.title}カスタム</span>
          ),
        },
        events,
      );

      const segment = container.querySelector('[data-koyomi="allday-event"]');
      expect(segment?.querySelector('[data-testid="custom-allday"]')?.textContent).toBe(
        '休暇カスタム',
      );
    });

    describe('timeGridInitialScrollTime（TimeGridView への initialScrollTime 転送）', () => {
      /** jsdom は scrollHeight を常に 0 として扱うため、テスト内で固定値へ差し替える。 */
      let scrollHeightDescriptor: PropertyDescriptor | undefined;

      beforeEach(() => {
        scrollHeightDescriptor = Object.getOwnPropertyDescriptor(
          HTMLElement.prototype,
          'scrollHeight',
        );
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

      it('timeGridInitialScrollTime が TimeGridView の initialScrollTime へ転送される', () => {
        const { container } = renderView('week', { timeGridInitialScrollTime: '09:00' });
        const body = container.querySelector('[data-koyomi="timegrid-body"]');
        expect(body).not.toBeNull();
        expect((body as HTMLElement).scrollTop).toBe((540 / 1440) * 2000);
      });

      it('省略時は scrollTop が変化しない（回帰ペア）', () => {
        const { container } = renderView('week');
        const body = container.querySelector('[data-koyomi="timegrid-body"]');
        expect((body as HTMLElement).scrollTop).toBe(0);
      });
    });

    it('renderListEvent が ListView へ転送される', () => {
      const { container } = renderView('list', {
        renderListEvent: (occurrence) => (
          <span data-testid="custom-list">{occurrence.event.title}カスタム</span>
        ),
      });

      const event = container.querySelector('[data-koyomi="list-event"]');
      expect(event?.querySelector('[data-testid="custom-list"]')?.textContent).toBe('会議カスタム');
    });

    it('renderListDayHeader が ListView の renderDayHeader へ転送される', () => {
      const { container } = renderView('list', {
        renderListDayHeader: (day, ctx) => (
          <span data-testid="custom-header">
            {day.key}:{ctx.defaultContent}
          </span>
        ),
      });

      const header = container.querySelector('[data-koyomi="list-day-header"]');
      expect(header?.querySelector('[data-testid="custom-header"]')?.textContent).toBe(
        '2026-07-15:7月15日(水)',
      );
    });

    it('既定では list は ListView（非仮想化）で描画される', () => {
      const { container } = renderView('list');
      expect(container.querySelector('[data-koyomi="list"]')).not.toBeNull();
      expect(container.querySelector('[data-koyomi-virtualized]')).toBeNull();
    });

    it('virtualizeList=true で VirtualListView（仮想化）に切り替わりリスト props も転送される', () => {
      const { container } = renderView('list', {
        virtualizeList: true,
        renderListEvent: (occurrence) => <span data-testid="v">{occurrence.event.title}</span>,
      });
      expect(container.querySelector('[data-koyomi-virtualized="true"]')).not.toBeNull();
      // list 系 props（renderListEvent）が VirtualListView へ転送される
      expect(container.querySelector('[data-testid="v"]')?.textContent).toBe('会議');
    });

    it('renderMonthDayCell が MonthView の renderDayCell へ転送される', () => {
      const { container } = renderView('month', {
        renderMonthDayCell: (day, ctx) => (
          <span data-testid={`custom-cell-${day.key}`}>{ctx.defaultContent}★</span>
        ),
      });

      const cell = container.querySelector('[data-testid="custom-cell-2026-07-15"]');
      expect(cell).not.toBeNull();
      expect(cell?.textContent).toContain('★');
    });

    it('monthOverflowButtonProps が MonthView の overflowButtonProps へ転送される', () => {
      const events: CalendarEvent[] = Array.from({ length: 6 }, (_, index) => ({
        id: `ov-${index}`,
        title: `予定${index}`,
        start: '2026-07-15T10:00',
        end: '2026-07-15T11:00',
      }));
      const { container } = renderView(
        'month',
        { monthOverflowButtonProps: () => ({ 'aria-haspopup': 'true', 'aria-expanded': false }) },
        events,
      );

      const overflow = container.querySelector('[data-koyomi="month-overflow"]');
      expect(overflow).toHaveAttribute('aria-haspopup', 'true');
      expect(overflow).toHaveAttribute('aria-expanded', 'false');
    });

    it('renderTimeGridDayHeader が TimeGridView の renderDayHeader へ転送される', () => {
      const { container } = renderView('week', {
        renderTimeGridDayHeader: (day, ctx) => (
          <span data-testid={`custom-day-header-${day.key}`}>{ctx.defaultContent}◎</span>
        ),
      });

      const header = container.querySelector('[data-testid="custom-day-header-2026-07-15"]');
      expect(header).not.toBeNull();
      expect(header?.textContent).toContain('◎');
    });

    it('renderYearMonthHeader が YearView へ転送される', () => {
      const { container } = renderView('year', {
        renderYearMonthHeader: (month, ctx) => (
          <div data-testid={`custom-year-header-${month.key}`}>{ctx.defaultContent}★</div>
        ),
      });

      const header = container.querySelector('[data-testid="custom-year-header-2026-07"]');
      expect(header).not.toBeNull();
      expect(header?.textContent).toContain('★');
    });

    it('renderYearDayCell が YearView へ転送される', () => {
      const { container } = renderView('year', {
        renderYearDayCell: (day, ctx) => (
          <span data-testid={`custom-year-day-${day.key}`}>{ctx.defaultContent}☆</span>
        ),
      });

      const cell = container.querySelector('[data-testid="custom-year-day-2026-07-15"]');
      expect(cell).not.toBeNull();
      expect(cell?.textContent).toContain('☆');
    });

    it('renderMultiMonthEvent が MultiMonthView へ転送される', () => {
      const { container } = renderView('multiMonth', {
        renderMultiMonthEvent: (segment) => (
          <span data-testid="custom-multimonth">{segment.occurrence.event.title}カスタム</span>
        ),
      });

      const event = container.querySelector('[data-koyomi="month-event"]');
      expect(event?.querySelector('[data-testid="custom-multimonth"]')?.textContent).toBe(
        '会議カスタム',
      );
    });

    it('multiMonthOverflowButtonProps が MultiMonthView の overflowButtonProps へ転送される', () => {
      const events: CalendarEvent[] = Array.from({ length: 6 }, (_, index) => ({
        id: `mm-ov-${index}`,
        title: `予定${index}`,
        start: '2026-07-15T10:00',
        end: '2026-07-15T11:00',
      }));
      const { container } = renderView(
        'multiMonth',
        {
          multiMonthOverflowButtonProps: () => ({
            'aria-haspopup': 'true',
            'aria-expanded': false,
          }),
        },
        events,
      );

      const overflow = container.querySelector('[data-koyomi="month-overflow"]');
      expect(overflow).toHaveAttribute('aria-haspopup', 'true');
      expect(overflow).toHaveAttribute('aria-expanded', 'false');
    });

    it('renderResourceEvent が ResourceView へ転送される', () => {
      const events: CalendarEvent[] = [
        {
          id: 'e1',
          title: '会議',
          start: '2026-07-15T10:00',
          end: '2026-07-15T11:00',
          resourceId: 'room-a',
        },
      ];
      const resources: CalendarResource[] = [{ id: 'room-a', title: '会議室A' }];
      const { container } = renderView(
        'resource',
        {
          renderResourceEvent: (item) => (
            <span data-testid="custom-resource">{item.occurrence.event.title}カスタム</span>
          ),
        },
        events,
        resources,
      );

      const event = container.querySelector('[data-koyomi="timegrid-event"]');
      expect(event?.querySelector('[data-testid="custom-resource"]')?.textContent).toBe(
        '会議カスタム',
      );
    });

    it('renderResourceAllDayItem が ResourceView の renderAllDayItem へ転送される', () => {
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
      const resources: CalendarResource[] = [{ id: 'room-a', title: '会議室A' }];
      const { container } = renderView(
        'resource',
        {
          renderResourceAllDayItem: (occurrence) => (
            <span data-testid="custom-resource-allday">{occurrence.event.title}カスタム</span>
          ),
        },
        events,
        resources,
      );

      const alldayEvent = container.querySelector('[data-koyomi="allday-event"]');
      expect(
        alldayEvent?.querySelector('[data-testid="custom-resource-allday"]')?.textContent,
      ).toBe('休暇カスタム');
    });

    describe('resourceInitialScrollTime（ResourceView への initialScrollTime 転送）', () => {
      /** jsdom は scrollHeight を常に 0 として扱うため、テスト内で固定値へ差し替える。 */
      let scrollHeightDescriptor: PropertyDescriptor | undefined;

      beforeEach(() => {
        scrollHeightDescriptor = Object.getOwnPropertyDescriptor(
          HTMLElement.prototype,
          'scrollHeight',
        );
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

      it('resourceInitialScrollTime が ResourceView の initialScrollTime へ転送される', () => {
        const resources: CalendarResource[] = [{ id: 'room-a', title: '会議室A' }];
        const { container } = renderView(
          'resource',
          { resourceInitialScrollTime: '09:00' },
          DEFAULT_EVENTS,
          resources,
        );
        // 縦スクロールはルート（[data-koyomi="resource"]）が担う（見出し行は sticky）
        const scroller = container.querySelector('[data-koyomi="resource"]');
        expect(scroller).not.toBeNull();
        expect((scroller as HTMLElement).scrollTop).toBe((540 / 1440) * 2000);
      });

      it('省略時は scrollTop が変化しない（回帰ペア）', () => {
        const resources: CalendarResource[] = [{ id: 'room-a', title: '会議室A' }];
        const { container } = renderView('resource', {}, DEFAULT_EVENTS, resources);
        const scroller = container.querySelector('[data-koyomi="resource"]');
        expect((scroller as HTMLElement).scrollTop).toBe(0);
      });

      it.each([
        ['ResourceView', false],
        ['VirtualResourceView', true],
      ] as const)(
        '%s: リソースが後から読み込まれた場合、グリッドが表示された時点で resourceInitialScrollTime が適用される',
        (_name, virtualizeResource) => {
          const apiRef: { current: CalendarApi | null } = { current: null };
          const { container } = renderView(
            'resource',
            { resourceInitialScrollTime: '09:00', virtualizeResource },
            NO_EVENTS,
            EMPTY_RESOURCES,
            { apiRef },
          );
          expect(container.querySelector('[data-koyomi="resource-empty"]')).not.toBeNull();

          act(() => {
            apiRef.current?.setResources([{ id: 'room-a', title: '会議室A' }]);
          });
          const scroller = container.querySelector('[data-koyomi="resource"]');
          expect(scroller).not.toBeNull();
          expect((scroller as HTMLElement).scrollTop).toBe((540 / 1440) * 2000);
        },
      );
    });

    it('既定では resource は ResourceView（非仮想化）で描画される', () => {
      const resources: CalendarResource[] = [{ id: 'room-a', title: '会議室A' }];
      const { container } = renderView('resource', {}, DEFAULT_EVENTS, resources);
      expect(container.querySelector('[data-koyomi="resource"]')).not.toBeNull();
      expect(container.querySelector('[data-koyomi-virtualized]')).toBeNull();
    });

    it('virtualizeResource=true で VirtualResourceView（仮想化）に切り替わりリソース系 props も転送される', () => {
      const events: CalendarEvent[] = [
        {
          id: 'e1',
          title: '会議',
          start: '2026-07-15T10:00',
          end: '2026-07-15T11:00',
          resourceId: 'room-a',
        },
      ];
      const resources: CalendarResource[] = [{ id: 'room-a', title: '会議室A' }];
      const { container } = renderView(
        'resource',
        {
          virtualizeResource: true,
          renderResourceEvent: (item) => <span data-testid="v">{item.occurrence.event.title}</span>,
        },
        events,
        resources,
      );
      expect(container.querySelector('[data-koyomi-virtualized="true"]')).not.toBeNull();
      // resource 系 props（renderResourceEvent）が VirtualResourceView へ転送される
      expect(container.querySelector('[data-testid="v"]')?.textContent).toBe('会議');
    });

    it('renderTimelineEvent が TimelineView へ転送される', () => {
      const events: CalendarEvent[] = [
        {
          id: 'e1',
          title: '会議',
          start: '2026-07-15T10:00',
          end: '2026-07-15T11:00',
          resourceId: 'room-a',
        },
      ];
      const resources: CalendarResource[] = [{ id: 'room-a', title: '会議室A' }];
      const { container } = renderView(
        'timeline',
        {
          renderTimelineEvent: (item) => (
            <span data-testid="custom-timeline">{item.occurrence.event.title}カスタム</span>
          ),
        },
        events,
        resources,
      );

      const event = container.querySelector('[data-koyomi="timeline-item"]');
      expect(event?.querySelector('[data-testid="custom-timeline"]')?.textContent).toBe(
        '会議カスタム',
      );
    });

    it('既定では timeline は TimelineView（非仮想化）で描画される', () => {
      const resources: CalendarResource[] = [{ id: 'room-a', title: '会議室A' }];
      const { container } = renderView('timeline', {}, DEFAULT_EVENTS, resources);
      expect(container.querySelector('[data-koyomi="timeline"]')).not.toBeNull();
      expect(container.querySelector('[data-koyomi-virtualized]')).toBeNull();
    });

    it('virtualizeTimeline=true で VirtualTimelineView（仮想化）に切り替わりタイムライン系 props も転送される', () => {
      const events: CalendarEvent[] = [
        {
          id: 'e1',
          title: '会議',
          start: '2026-07-15T10:00',
          end: '2026-07-15T11:00',
          resourceId: 'room-a',
        },
      ];
      const resources: CalendarResource[] = [{ id: 'room-a', title: '会議室A' }];
      const { container } = renderView(
        'timeline',
        {
          virtualizeTimeline: true,
          renderTimelineEvent: (item) => <span data-testid="v">{item.occurrence.event.title}</span>,
        },
        events,
        resources,
      );
      expect(container.querySelector('[data-koyomi-virtualized="true"]')).not.toBeNull();
      // timeline 系 props（renderTimelineEvent）が VirtualTimelineView へ転送される
      expect(container.querySelector('[data-testid="v"]')?.textContent).toBe('会議');
    });
  });

  describe('終日行の「+N 件」の転送（週/日・リソース）', () => {
    /** 2026-07-15 に終日イベントを 3 件作る（`allDayMaxEvents: 2` で 1 件があふれる）。 */
    function allDayEvents(resourceId?: string): CalendarEvent[] {
      return ['a', 'b', 'c'].map((id) => ({
        id,
        title: `終日${id}`,
        start: '2026-07-15',
        allDay: true,
        ...(resourceId !== undefined ? { resourceId } : {}),
      }));
    }
    const rooms: readonly CalendarResource[] = [{ id: 'room-a', title: '会議室A' }];

    it('renderTimeGridOverflowLabel が TimeGridView の renderOverflowLabel へ転送される', () => {
      const { container } = renderView(
        'week',
        {
          renderTimeGridOverflowLabel: (day, ctx) => (
            <span data-testid="overflow-label">
              {day.key}:他{ctx.hiddenOccurrences.length}件
            </span>
          ),
        },
        allDayEvents(),
        EMPTY_RESOURCES,
        { allDayMaxEvents: 2 },
      );
      const button = container.querySelector('[data-koyomi="allday-overflow"]');
      expect(button?.querySelector('[data-testid="overflow-label"]')?.textContent).toBe(
        '2026-07-15:他1件',
      );
    });

    it('timeGridOverflowButtonProps が TimeGridView の overflowButtonProps へ転送される', () => {
      const { container } = renderView(
        'week',
        {
          timeGridOverflowButtonProps: (day, hiddenOccurrences) =>
            overflowPopoverButtonProps({
              open: true,
              popoverId: `popover-${day.key}-${hiddenOccurrences.length}`,
            }),
        },
        allDayEvents(),
        EMPTY_RESOURCES,
        { allDayMaxEvents: 2 },
      );
      const button = container.querySelector('[data-koyomi="allday-overflow"]');
      expect(button).toHaveAttribute('aria-haspopup', 'dialog');
      expect(button).toHaveAttribute('aria-expanded', 'true');
      expect(button).toHaveAttribute('aria-controls', 'popover-2026-07-15-1');
    });

    it.each([
      ['ResourceView', false],
      ['VirtualResourceView', true],
    ] as const)(
      'renderResourceOverflowLabel が %s の renderOverflowLabel へ転送される',
      (_name, virtualizeResource) => {
        const { container } = renderView(
          'resource',
          {
            virtualizeResource,
            renderResourceOverflowLabel: (column, ctx) => (
              <span data-testid="overflow-label">
                {column.resource?.title}:他{ctx.hiddenOccurrences.length}件
              </span>
            ),
          },
          allDayEvents('room-a'),
          rooms,
          { allDayMaxEvents: 2 },
        );
        const button = container.querySelector('[data-koyomi="allday-overflow"]');
        expect(button?.querySelector('[data-testid="overflow-label"]')?.textContent).toBe(
          '会議室A:他1件',
        );
      },
    );

    it.each([
      ['ResourceView', false],
      ['VirtualResourceView', true],
    ] as const)(
      'resourceOverflowButtonProps が %s の overflowButtonProps へ転送される',
      (_name, virtualizeResource) => {
        const { container } = renderView(
          'resource',
          {
            virtualizeResource,
            resourceOverflowButtonProps: (column, hiddenOccurrences) =>
              overflowPopoverButtonProps({
                open: true,
                popoverId: `popover-${column.resource?.id}-${hiddenOccurrences.length}`,
              }),
          },
          allDayEvents('room-a'),
          rooms,
          { allDayMaxEvents: 2 },
        );
        const button = container.querySelector('[data-koyomi="allday-overflow"]');
        expect(button).toHaveAttribute('aria-haspopup', 'dialog');
        expect(button).toHaveAttribute('aria-expanded', 'true');
        expect(button).toHaveAttribute('aria-controls', 'popover-room-a-1');
      },
    );
  });

  describe('仮想化ビュー専用の props の転送', () => {
    /** jsdom は ResizeObserver を持たないため、何もしない実装を入れる（実測は行われない）。 */
    class NoopResizeObserver {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
    const originalResizeObserver = globalThis.ResizeObserver;
    beforeAll(() => {
      globalThis.ResizeObserver = NoopResizeObserver as unknown as typeof ResizeObserver;
    });
    afterAll(() => {
      globalThis.ResizeObserver = originalResizeObserver;
    });
    beforeEach(() => {
      // 境界サイズが無い間の「仮想化が効いていない」開発警告は、このテストの関心外
      vi.spyOn(console, 'warn').mockImplementation(() => {});
    });
    afterEach(() => {
      vi.restoreAllMocks();
    });

    /** スクロールコンテナに境界サイズを定義し、scroll を発火して可視範囲を同期させる。 */
    async function setViewport(
      container: HTMLElement,
      selector: string,
      size: { clientWidth?: number; clientHeight?: number },
    ): Promise<void> {
      const scroller = container.querySelector(selector);
      if (!(scroller instanceof HTMLElement)) {
        throw new Error(`スクロールコンテナ ${selector} が見つかりません`);
      }
      if (size.clientWidth !== undefined) {
        Object.defineProperty(scroller, 'clientWidth', {
          configurable: true,
          value: size.clientWidth,
        });
      }
      if (size.clientHeight !== undefined) {
        Object.defineProperty(scroller, 'clientHeight', {
          configurable: true,
          value: size.clientHeight,
        });
      }
      await act(async () => {
        scroller.dispatchEvent(new Event('scroll'));
        await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
      });
    }

    /** N 件のリソースを作る。 */
    function makeResources(count: number): CalendarResource[] {
      return Array.from({ length: count }, (_, i) => ({ id: `r${i}`, title: `リソース${i}` }));
    }

    /** 2026-07-16 の 1 日に `count` 件の予定を作る（1 分刻み）。 */
    function makeSingleDayEvents(count: number): CalendarEvent[] {
      return Array.from({ length: count }, (_, index) => {
        const hh = String(Math.floor(index / 60)).padStart(2, '0');
        const mm = String(index % 60).padStart(2, '0');
        return {
          id: `m${index}`,
          title: `多数${index}`,
          start: `2026-07-16T${hh}:${mm}:00`,
          end: `2026-07-16T${hh}:${mm}:30`,
        };
      });
    }

    describe('VirtualListView（virtualizeList）', () => {
      /** 境界高 100px を与えたときに描画されるイベント行数を返す。 */
      async function renderedItemCount(
        props: CalendarViewProps,
        eventCount: number,
      ): Promise<{ count: number; windowed: boolean }> {
        const { container, unmount } = renderView(
          'list',
          { virtualizeList: true, listEstimateDayHeight: 50, ...props },
          makeSingleDayEvents(eventCount),
        );
        await setViewport(container, '[data-koyomi="list"]', { clientHeight: 100 });
        const result = {
          count: container.querySelectorAll('[data-koyomi="list-event"]').length,
          windowed: container.querySelector('[data-koyomi="list-event-spacer"]') !== null,
        };
        unmount();
        return result;
      }

      it('listSectionItemWindowThreshold が sectionItemWindowThreshold へ転送される', async () => {
        // 12 件の日は既定の閾値（50 件）では全件描画、閾値 10 ではウィンドウ描画になる
        const byDefault = await renderedItemCount({ listEstimateItemHeight: 20 }, 12);
        expect(byDefault).toEqual({ count: 12, windowed: false });

        const lowered = await renderedItemCount(
          { listEstimateItemHeight: 20, listSectionItemWindowThreshold: 10 },
          12,
        );
        expect(lowered.windowed).toBe(true);
        expect(lowered.count).toBeLessThan(12);
      });

      it('listEstimateItemHeight が estimateItemHeight へ転送される', async () => {
        // 推定高が小さいほど、同じ境界高に入るイベント行が多くなる
        const small = await renderedItemCount({ listEstimateItemHeight: 5 }, 60);
        const large = await renderedItemCount({ listEstimateItemHeight: 50 }, 60);
        expect(small.windowed).toBe(true);
        expect(large.windowed).toBe(true);
        expect(small.count).toBeGreaterThan(large.count);
      });

      it('onListVisibleRangeChange が onVisibleRangeChange へ転送される', async () => {
        const onListVisibleRangeChange =
          vi.fn<NonNullable<CalendarViewProps['onListVisibleRangeChange']>>();
        const { container } = renderView(
          'list',
          { virtualizeList: true, onListVisibleRangeChange },
          makeSingleDayEvents(3),
        );
        await setViewport(container, '[data-koyomi="list"]', { clientHeight: 100 });
        expect(onListVisibleRangeChange).toHaveBeenCalled();
        expect(onListVisibleRangeChange.mock.calls.at(-1)?.[0].days.startKey).toBe('2026-07-16');
      });
    });

    describe('VirtualResourceView（virtualizeResource）', () => {
      it('resourceColumnWidth が columnWidth へ転送される', () => {
        const { container } = renderView(
          'resource',
          { virtualizeResource: true, resourceColumnWidth: 200 },
          NO_EVENTS,
          makeResources(3),
        );
        const headerCell = container.querySelector('[data-koyomi="resource-header-cell"]');
        expect((headerCell as HTMLElement).style.minWidth).toBe('200px');
      });

      it('resourceOverscan が overscan へ転送される', async () => {
        /** 境界幅 320px（既定の列幅 160px で 2 列分）を与えたときに描画される列数を返す。 */
        async function renderedColumnCount(props: CalendarViewProps): Promise<number> {
          const { container, unmount } = renderView(
            'resource',
            { virtualizeResource: true, ...props },
            NO_EVENTS,
            makeResources(50),
          );
          await setViewport(container, '[data-koyomi="resource"]', { clientWidth: 320 });
          const count = container.querySelectorAll('[data-koyomi="resource-column"]').length;
          unmount();
          return count;
        }
        // 可視 2 列 + 既定の overscan 3 列 = 5 列。overscan 0 なら可視の 2 列だけ
        expect(await renderedColumnCount({})).toBe(5);
        expect(await renderedColumnCount({ resourceOverscan: 0 })).toBe(2);
      });

      it('onResourceVisibleRangeChange が onVisibleRangeChange へ転送される', async () => {
        const onResourceVisibleRangeChange =
          vi.fn<NonNullable<CalendarViewProps['onResourceVisibleRangeChange']>>();
        const { container } = renderView(
          'resource',
          { virtualizeResource: true, onResourceVisibleRangeChange },
          NO_EVENTS,
          makeResources(50),
        );
        await setViewport(container, '[data-koyomi="resource"]', { clientWidth: 320 });
        expect(onResourceVisibleRangeChange).toHaveBeenCalled();
        expect(onResourceVisibleRangeChange.mock.calls.at(-1)?.[0].columns).toEqual({
          startIndex: 0,
          endIndex: 1,
          startKey: 'r:r0',
          endKey: 'r:r1',
        });
      });
    });

    describe('VirtualTimelineView（virtualizeTimeline）', () => {
      /** 境界高 112px（既定の行高 28px で 4 行分）を与えたときに描画される行数を返す。 */
      async function renderedRowCount(props: CalendarViewProps): Promise<number> {
        const { container, unmount } = renderView(
          'timeline',
          { virtualizeTimeline: true, ...props },
          NO_EVENTS,
          makeResources(200),
        );
        await setViewport(container, '[data-koyomi="timeline-body"]', { clientHeight: 112 });
        const count = container.querySelectorAll('[data-koyomi="timeline-row-group"]').length;
        unmount();
        return count;
      }

      it('timelineOverscan が overscan へ転送される', async () => {
        // 可視 4 行 + 既定の overscan 3 行 = 7 行。overscan 0 なら可視の 4 行だけ
        expect(await renderedRowCount({})).toBe(7);
        expect(await renderedRowCount({ timelineOverscan: 0 })).toBe(4);
      });

      it('timelineEstimateRowHeight が estimateRowHeight へ転送される', async () => {
        // 推定行高 56px なら、同じ境界高（112px）に入るのは 2 行（+ overscan 0）
        expect(await renderedRowCount({ timelineOverscan: 0, timelineEstimateRowHeight: 56 })).toBe(
          2,
        );
      });

      it('timelineOverscanDays が overscanDays へ転送される', async () => {
        const originalRect = HTMLElement.prototype.getBoundingClientRect;
        // 時間軸トラックの実測幅を 3600px（5 日 × 720px）にする
        // biome-ignore lint/suspicious/noExplicitAny: DOMRect 相当を簡易に用意するためのテスト専用モック
        HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement): any {
          const width = this.getAttribute('data-koyomi') === 'timeline-axis' ? 3600 : 0;
          return { width, height: 0, top: 0, left: 0, right: width, bottom: 0, x: 0, y: 0 };
        };
        try {
          /** 境界幅 720px（1 日分）を与えたときに描画される日ヘッダー数を返す。 */
          async function renderedDayCount(props: CalendarViewProps): Promise<number> {
            const { container, unmount } = renderView(
              'timeline',
              { virtualizeTimeline: true, ...props },
              NO_EVENTS,
              makeResources(2),
              { timelineDays: 5 },
            );
            await setViewport(container, '[data-koyomi="timeline-body"]', { clientWidth: 720 });
            const count = container.querySelectorAll('[data-koyomi="timeline-day-header"]').length;
            unmount();
            return count;
          }
          // 可視 1 日 + 既定の overscan 1 日 = 2 日。overscan 0 なら可視の 1 日だけ
          expect(await renderedDayCount({})).toBe(2);
          expect(await renderedDayCount({ timelineOverscanDays: 0 })).toBe(1);
        } finally {
          HTMLElement.prototype.getBoundingClientRect = originalRect;
        }
      });

      it('onTimelineVisibleRangeChange が onVisibleRangeChange へ転送される', async () => {
        const onTimelineVisibleRangeChange =
          vi.fn<NonNullable<CalendarViewProps['onTimelineVisibleRangeChange']>>();
        const { container } = renderView(
          'timeline',
          { virtualizeTimeline: true, onTimelineVisibleRangeChange },
          NO_EVENTS,
          makeResources(200),
        );
        await setViewport(container, '[data-koyomi="timeline-body"]', { clientHeight: 112 });
        expect(onTimelineVisibleRangeChange).toHaveBeenCalled();
        expect(onTimelineVisibleRangeChange.mock.calls.at(-1)?.[0].rows).toEqual({
          startIndex: 0,
          endIndex: 3,
          startKey: 'r:r0',
          endKey: 'r:r3',
        });
      });
    });

    it('仮想化していないビューでは、仮想化ビュー専用の props を指定しても表示は変わらない', () => {
      const { container } = renderView(
        'resource',
        { resourceColumnWidth: 200, resourceOverscan: 0 },
        NO_EVENTS,
        makeResources(3),
      );
      expect(container.querySelector('[data-koyomi-virtualized]')).toBeNull();
      expect(container.querySelectorAll('[data-koyomi="resource-column"]')).toHaveLength(3);
    });
  });

  describe('CalendarProvider.renderEventContent（ビュー横断のイベント内容レンダラー）', () => {
    /** 中央定義 1 箇所: 既定内容の後ろに場所を添える（docs のレシピと同じ形）。 */
    const withLocation: EventContentRenderer = (occurrence, ctx) => (
      <>
        {ctx.defaultContent}
        <span data-testid="loc">＠{occurrence.event.location}</span>
      </>
    );

    /** 場所付きイベント（リソース/タイムラインでも表示されるよう resourceId を持つ）。 */
    const EVENTS: readonly CalendarEvent[] = [
      {
        id: 'e1',
        title: '会議',
        start: '2026-07-15T10:00',
        end: '2026-07-15T11:00',
        location: '会議室A',
        resourceId: 'room-a',
      },
    ];
    const RESOURCES: readonly CalendarResource[] = [{ id: 'room-a', title: '会議室A' }];

    /** `renderEventContent` 付きで `CalendarView` を描画する。 */
    function renderWithCentral(
      initialView: CalendarViewType,
      events: readonly CalendarEvent[] = EVENTS,
    ) {
      function Harness(): ReactElement {
        const calendar = useCalendar({
          timeZone: 'Asia/Tokyo',
          now: () => NOW,
          initialDate: NOW,
          initialView,
          events,
          resources: RESOURCES,
        });
        return (
          <CalendarProvider value={calendar} renderEventContent={withLocation}>
            <CalendarView />
          </CalendarProvider>
        );
      }
      return render(<Harness />);
    }

    it.each([
      ['month', 'month-event', '10:00 会議＠会議室A'],
      ['week', 'timegrid-event', '10:00〜11:00 会議＠会議室A'],
      ['list', 'list-event', '10:00〜11:00会議＠会議室A'],
      ['multiMonth', 'month-event', '10:00 会議＠会議室A'],
      ['resource', 'timegrid-event', '10:00〜11:00 会議＠会議室A'],
      ['timeline', 'timeline-item', '会議＠会議室A'],
    ] as const)(
      '中央定義 1 箇所が %s ビューのイベント内容に適用され、既定の時刻表示も保たれる',
      (view, part, expected) => {
        const { container } = renderWithCentral(view);
        const eventEl = container.querySelector(`[data-koyomi="${part}"]`);
        expect(eventEl?.querySelector('[data-testid="loc"]')?.textContent).toBe('＠会議室A');
        expect(eventEl?.textContent).toBe(expected);
      },
    );

    it.each([
      ['month', 'month'],
      ['week', 'week'],
      ['day', 'day'],
      ['list', 'list'],
      ['multiMonth', 'multiMonth'],
      ['resource', 'resource'],
      ['timeline', 'timeline'],
    ] as const)(
      '%s ビューでは ctx.view に %s が渡り、スロットが同じでもビューを判別できる',
      (view, expected) => {
        const seenViews = new Set<string>();
        function Harness(): ReactElement {
          const calendar = useCalendar({
            timeZone: 'Asia/Tokyo',
            now: () => NOW,
            initialDate: NOW,
            initialView: view,
            events: EVENTS,
            resources: RESOURCES,
          });
          return (
            <CalendarProvider
              value={calendar}
              renderEventContent={(_occurrence, ctx) => {
                seenViews.add(ctx.view);
                return ctx.defaultContent;
              }}
            >
              <CalendarView />
            </CalendarProvider>
          );
        }
        render(<Harness />);
        expect(Array.from(seenViews)).toEqual([expected]);
      },
    );

    it('renderEventContent を使っても aria-label とリサイズハンドル（ドラッグ配線）は保たれる', () => {
      const { container: monthContainer } = renderWithCentral('month');
      const monthEvent = monthContainer.querySelector('[data-koyomi="month-event"]');
      expect(monthEvent).toHaveAttribute('aria-label', '会議、7月15日 10:00〜11:00');
      expect(monthEvent?.querySelectorAll('[data-koyomi="month-event-resize"]')).toHaveLength(2);

      const { container: weekContainer } = renderWithCentral('week');
      const weekEvent = weekContainer.querySelector('[data-koyomi="timegrid-event"]');
      expect(weekEvent).toHaveAttribute('aria-label', '会議、7月15日 10:00〜11:00');
      expect(weekEvent?.querySelectorAll('[data-koyomi="timegrid-resize"]')).toHaveLength(2);
    });

    it('renderEventContent を使っても、リスト行・リソースのブロック・タイムラインの帯で境界（ボタン要素・aria-label・リサイズハンドル）は保たれる', () => {
      const { container: listContainer } = renderWithCentral('list');
      const listEvent = listContainer.querySelector('[data-koyomi="list-event"]');
      expect(listEvent?.tagName).toBe('BUTTON');
      expect(listEvent).toHaveAttribute('aria-label', '会議、7月15日 10:00〜11:00');

      const { container: resourceContainer } = renderWithCentral('resource');
      const resourceEvent = resourceContainer.querySelector('[data-koyomi="timegrid-event"]');
      expect(resourceEvent?.tagName).toBe('BUTTON');
      expect(resourceEvent).toHaveAttribute('aria-label', '会議、7月15日 10:00〜11:00、会議室A');
      expect(resourceEvent?.querySelectorAll('[data-koyomi="timegrid-resize"]')).toHaveLength(2);

      const { container: timelineContainer } = renderWithCentral('timeline');
      const timelineItem = timelineContainer.querySelector('[data-koyomi="timeline-item"]');
      expect(timelineItem?.tagName).toBe('BUTTON');
      expect(timelineItem).toHaveAttribute('aria-label', '会議、7月15日 10:00〜11:00、会議室A');
      expect(timelineItem?.querySelectorAll('[data-koyomi="timeline-resize"]')).toHaveLength(2);
    });

    it('renderEventContent を使っても、終日帯（allday-event）の aria-label とリサイズハンドルは保たれる', () => {
      const allDayEvents: readonly CalendarEvent[] = [
        {
          id: 'ad1',
          title: '休暇',
          start: '2026-07-14',
          end: '2026-07-16',
          allDay: true,
          location: '軽井沢',
          resourceId: 'room-a',
        },
      ];
      const { container } = renderWithCentral('week', allDayEvents);
      const alldayEvent = container.querySelector('[data-koyomi="allday-event"]');
      expect(alldayEvent?.tagName).toBe('BUTTON');
      // 中央定義（＠場所）が終日帯にも適用されている
      expect(alldayEvent?.querySelector('[data-testid="loc"]')?.textContent).toBe('＠軽井沢');
      expect(alldayEvent).toHaveAttribute('aria-label', '休暇、7月14日〜7月15日');
      expect(alldayEvent?.querySelectorAll('[data-koyomi="allday-resize"]')).toHaveLength(2);
    });
  });
});

describe('CalendarView - マウント後に追加通知コールバックの指定を変えた場合', () => {
  /** 予定 1 件（リソース r1 に割り当て）と、指定を切り替えるボタンを持つテスト用ラッパ。 */
  const EVENTS: readonly CalendarEvent[] = [
    {
      id: 'e1',
      title: '会議',
      start: '2026-07-15T10:00',
      end: '2026-07-15T11:00',
      resourceId: 'r1',
    },
  ];
  const RESOURCES: readonly CalendarResource[] = [{ id: 'r1', title: 'R1' }];

  /** 検証するビュー（`CalendarView` の props で仮想化版にも切り替える）。 */
  const VIEW_CASES: readonly (readonly [string, CalendarViewType, CalendarViewProps])[] = [
    ['month', 'month', {}],
    ['multiMonth', 'multiMonth', {}],
    ['week', 'week', {}],
    ['day', 'day', {}],
    ['list', 'list', {}],
    ['resource', 'resource', {}],
    ['resource（仮想化）', 'resource', { virtualizeResource: true }],
    ['timeline', 'timeline', {}],
    ['timeline（仮想化）', 'timeline', { virtualizeTimeline: true }],
  ];

  /**
   * `callbacks` を「切り替え」ボタンで `initial` から `next` へ差し替えるラッパを描画する。
   * 予定データ・ビューは変えないため、メモ化された予定要素は再レンダーされない。
   */
  function renderWithSwitchableCallbacks(
    view: CalendarViewType,
    viewProps: CalendarViewProps,
    initial: CalendarInteractionCallbacks,
    next: CalendarInteractionCallbacks,
    events: readonly CalendarEvent[] = EVENTS,
  ) {
    function Harness(): ReactElement {
      const [switched, setSwitched] = useState(false);
      const calendar = useCalendar({
        timeZone: 'Asia/Tokyo',
        now: () => NOW,
        initialDate: NOW,
        initialView: view,
        events,
        resources: RESOURCES,
      });
      return (
        <>
          <button type="button" data-testid="switch" onClick={() => setSwitched(true)}>
            切り替え
          </button>
          <CalendarProvider value={calendar} callbacks={switched ? next : initial}>
            <CalendarView {...viewProps} />
          </CalendarProvider>
        </>
      );
    }
    const utils = render(<Harness />);
    const eventElement = (): Element => {
      const element =
        utils.container.querySelector('[data-koyomi-occurrence]') ??
        utils.container.querySelector('[data-koyomi="list-event"]');
      if (element === null) {
        throw new Error('予定要素が見つかりません');
      }
      return element;
    };
    return { ...utils, eventElement };
  }

  it.each(VIEW_CASES)(
    '%s: 後から指定した onEventDoubleClick / onEventContextMenu / onEventHover が呼ばれる',
    (_label, view, viewProps) => {
      const onEventDoubleClick = vi.fn();
      const onEventContextMenu = vi.fn();
      const onEventHover = vi.fn();
      const { eventElement, getByTestId } = renderWithSwitchableCallbacks(
        view,
        viewProps,
        {},
        { onEventDoubleClick, onEventContextMenu, onEventHover },
      );

      fireEvent.click(getByTestId('switch'));
      fireEvent.doubleClick(eventElement());
      fireEvent.contextMenu(eventElement());
      fireEvent.pointerEnter(eventElement());

      expect(onEventDoubleClick).toHaveBeenCalledTimes(1);
      expect(onEventContextMenu).toHaveBeenCalledTimes(1);
      expect(onEventHover).toHaveBeenCalledTimes(1);
    },
  );

  it.each(VIEW_CASES)(
    '%s: 後から外した onEventDoubleClick は呼ばれない',
    (_label, view, viewProps) => {
      const onEventDoubleClick = vi.fn();
      const { eventElement, getByTestId } = renderWithSwitchableCallbacks(
        view,
        viewProps,
        { onEventDoubleClick },
        {},
      );

      fireEvent.click(getByTestId('switch'));
      fireEvent.doubleClick(eventElement());

      expect(onEventDoubleClick).not.toHaveBeenCalled();
    },
  );

  it.each(VIEW_CASES)(
    '%s: 差し替えた onEventDoubleClick は差し替え後の関数だけが呼ばれる',
    (_label, view, viewProps) => {
      const before = vi.fn();
      const after = vi.fn();
      const { eventElement, getByTestId } = renderWithSwitchableCallbacks(
        view,
        viewProps,
        { onEventDoubleClick: before },
        { onEventDoubleClick: after },
      );

      fireEvent.click(getByTestId('switch'));
      fireEvent.doubleClick(eventElement());

      expect(before).not.toHaveBeenCalled();
      expect(after).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    ['week', 'week', {}],
    ['resource', 'resource', {}],
    ['resource（仮想化）', 'resource', { virtualizeResource: true }],
  ] satisfies readonly (readonly [string, CalendarViewType, CalendarViewProps])[])(
    '%s の終日行の予定でも、後から指定した onEventDoubleClick が呼ばれる',
    (_label, view, viewProps) => {
      const onEventDoubleClick = vi.fn();
      const allDayEvents: readonly CalendarEvent[] = [
        { id: 'ad1', title: '休暇', start: '2026-07-15', allDay: true, resourceId: 'r1' },
      ];
      const { eventElement, getByTestId } = renderWithSwitchableCallbacks(
        view,
        viewProps,
        {},
        { onEventDoubleClick },
        allDayEvents,
      );

      fireEvent.click(getByTestId('switch'));
      fireEvent.doubleClick(eventElement());

      expect(onEventDoubleClick).toHaveBeenCalledTimes(1);
    },
  );
});
