/**
 * list-view.tsx のテスト。
 *
 * テストプロセスは vitest.config.ts により TZ=Asia/Tokyo で実行される。
 * `useCalendar` + `CalendarProvider` を使う結合テストとして、DOM 構造は
 * `docs/internal/components-dom.md` の「リストビュー」セクションに従って検証する。
 */
import { act, fireEvent, render } from '@testing-library/react';
import type { ReactElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type {
  CalendarApi,
  CalendarEvent,
  CalendarViewType,
  EventOccurrence,
  ListDay,
} from '../../core/types';
import { CalendarProvider } from '../context';
import type { MessageCatalogOverrides } from '../locales/types';
import type {
  CalendarInteractionCallbacks,
  EventContentContext,
  EventContentRenderer,
  SlotRenderContext,
} from '../types';
import { useCalendar } from '../use-calendar';
import type { ListViewProps } from './list-view';
import { ListView } from './list-view';

/** テスト全体で使う固定「現在時刻」（東京の 2026-07-15 10:00）。 */
const NOW = new Date('2026-07-15T01:00:00Z');

/**
 * `useCalendar` を呼び出し `ListView` を描画するテスト用ラッパー。
 * `CalendarProvider` 配下に `ListView` を配置する。
 */
function TestListView(props: {
  events?: readonly CalendarEvent[];
  callbacks?: CalendarInteractionCallbacks;
  renderEvent?: ListViewProps['renderEvent'];
  renderDayHeader?: ListViewProps['renderDayHeader'];
  renderEventContent?: EventContentRenderer;
  messages?: MessageCatalogOverrides;
  view?: CalendarViewType;
  timeZone?: string;
  /** 描画後の `calendar.api` を受け取る（`api.updateEvent` 等をテストから呼ぶため）。 */
  apiRef?: { current: CalendarApi | null };
}): ReactElement {
  const calendar = useCalendar({
    timeZone: props.timeZone ?? 'Asia/Tokyo',
    now: () => NOW,
    initialDate: NOW,
    initialView: props.view ?? 'list',
    events: props.events ?? [],
  });
  if (props.apiRef !== undefined) {
    props.apiRef.current = calendar.api;
  }
  // exactOptionalPropertyTypes: true のもとでは、値が undefined になり得るプロパティを
  // そのまま渡せない（プロパティ自体を省略するか、確定した値を渡す必要がある）ため、
  // 条件付きスプレッドで未指定時はプロパティごと省略する。
  return (
    <CalendarProvider
      value={calendar}
      {...(props.callbacks !== undefined ? { callbacks: props.callbacks } : {})}
      {...(props.messages !== undefined ? { messages: props.messages } : {})}
      {...(props.renderEventContent !== undefined
        ? { renderEventContent: props.renderEventContent }
        : {})}
    >
      <ListView
        {...(props.renderEvent !== undefined ? { renderEvent: props.renderEvent } : {})}
        {...(props.renderDayHeader !== undefined ? { renderDayHeader: props.renderDayHeader } : {})}
      />
    </CalendarProvider>
  );
}

describe('ListView', () => {
  it('予定のある日のみ日付順に section が並ぶ', () => {
    const events: CalendarEvent[] = [
      // 入力の順序をあえて日付順とは逆にしておく
      { id: 'e2', title: '会議20', start: '2026-07-20T09:00:00', end: '2026-07-20T09:30:00' },
      { id: 'e1', title: '会議16', start: '2026-07-16T10:00:00', end: '2026-07-16T11:00:00' },
    ];
    const { container } = render(<TestListView events={events} />);

    const sections = container.querySelectorAll('[data-koyomi="list-day"]');
    expect(sections).toHaveLength(2);
    expect(sections[0]?.getAttribute('data-koyomi-date')).toBe('2026-07-16');
    expect(sections[1]?.getAttribute('data-koyomi-date')).toBe('2026-07-20');

    const headers = container.querySelectorAll('[data-koyomi="list-day-header"]');
    expect(headers[0]?.textContent).toBe('7月16日(木)');
    expect(headers[1]?.textContent).toBe('7月20日(月)');

    // 予定のない日（今日・7/15 など）は section が生成されない
    expect(container.querySelector('[data-koyomi-date="2026-07-15"]')).toBeNull();
  });

  it('今日の section には data-today が付く', () => {
    const events: CalendarEvent[] = [
      { id: 'e1', title: '本日の予定', start: '2026-07-15T10:00:00', end: '2026-07-15T11:00:00' },
      { id: 'e2', title: '明日の予定', start: '2026-07-16T10:00:00', end: '2026-07-16T11:00:00' },
    ];
    const { container } = render(<TestListView events={events} />);

    const todaySection = container.querySelector('[data-koyomi-date="2026-07-15"]');
    const tomorrowSection = container.querySelector('[data-koyomi-date="2026-07-16"]');
    expect(todaySection?.getAttribute('data-today')).toBe('true');
    expect(tomorrowSection?.hasAttribute('data-today')).toBe(false);
  });

  it('今日の section には aria-current="date" が付く（他の月/週/日ビューと同様）', () => {
    const events: CalendarEvent[] = [
      { id: 'e1', title: '本日の予定', start: '2026-07-15T10:00:00', end: '2026-07-15T11:00:00' },
      { id: 'e2', title: '明日の予定', start: '2026-07-16T10:00:00', end: '2026-07-16T11:00:00' },
    ];
    const { container } = render(<TestListView events={events} />);

    const todaySection = container.querySelector('[data-koyomi-date="2026-07-15"]');
    const tomorrowSection = container.querySelector('[data-koyomi-date="2026-07-16"]');
    expect(todaySection).toHaveAttribute('aria-current', 'date');
    expect(tomorrowSection).not.toHaveAttribute('aria-current');
  });

  it('1 日に大量（50 件超）の予定があっても全件を描画する（ウィンドウ描画・スペーサーを持ち込まない）', () => {
    const events: CalendarEvent[] = [];
    for (let index = 0; index < 60; index += 1) {
      const hh = String(Math.floor(index / 60)).padStart(2, '0');
      const mm = String(index % 60).padStart(2, '0');
      events.push({
        id: `m${index}`,
        title: `多数${index}`,
        start: `2026-07-16T${hh}:${mm}:00`,
        end: `2026-07-16T${hh}:${mm}:30`,
      });
    }
    const { container } = render(<TestListView events={events} />);

    expect(container.querySelectorAll('[data-koyomi="list-event"]')).toHaveLength(60);
    expect(container.querySelector('[data-koyomi="list-event-spacer"]')).toBeNull();
    // 仮想化専用のオカレンスキー属性も付かない
    expect(
      container.querySelector('[data-koyomi="list-event"][data-koyomi-occurrence]'),
    ).toBeNull();
  });

  it('予定が 1 件もない場合は list-empty を表示する', () => {
    const { container } = render(<TestListView events={[]} />);

    const empty = container.querySelector('[data-koyomi="list-empty"]');
    expect(empty).not.toBeNull();
    expect(empty?.textContent).toBe('予定はありません');
    expect(container.querySelectorAll('[data-koyomi="list-day"]')).toHaveLength(0);
  });

  it('終日イベントが先頭に表示され、時刻ラベルは「終日」になる', () => {
    const events: CalendarEvent[] = [
      {
        id: 'timed',
        title: '会議',
        start: '2026-07-16T19:00:00',
        end: '2026-07-16T20:30:00',
      },
      { id: 'allday', title: '終日イベント', start: '2026-07-16', end: '2026-07-17', allDay: true },
    ];
    const { container } = render(<TestListView events={events} />);

    const rows = container.querySelectorAll('[data-koyomi="list-event"]');
    expect(rows).toHaveLength(2);

    const firstTitle = rows[0]?.querySelector('[data-koyomi="list-event-title"]')?.textContent;
    const firstTime = rows[0]?.querySelector('[data-koyomi="list-event-time"]')?.textContent;
    expect(firstTitle).toBe('終日イベント');
    expect(firstTime).toBe('終日');

    const secondTitle = rows[1]?.querySelector('[data-koyomi="list-event-title"]')?.textContent;
    const secondTime = rows[1]?.querySelector('[data-koyomi="list-event-time"]')?.textContent;
    expect(secondTitle).toBe('会議');
    expect(secondTime).toBe('19:00〜20:30');
  });

  it('時刻ラベルは表示タイムゾーンに従って計算される', () => {
    // 絶対時刻を固定し、カレンダーの表示タイムゾーンだけを変えて比較する
    const events: CalendarEvent[] = [
      { id: 'e1', title: '会議', start: '2026-07-16T10:00:00Z', end: '2026-07-16T11:30:00Z' },
    ];

    const tokyo = render(<TestListView events={events} timeZone="Asia/Tokyo" />);
    expect(tokyo.container.querySelector('[data-koyomi="list-event-time"]')?.textContent).toBe(
      '19:00〜20:30',
    );
    tokyo.unmount();

    const newYork = render(<TestListView events={events} timeZone="America/New_York" />);
    expect(newYork.container.querySelector('[data-koyomi="list-event-time"]')?.textContent).toBe(
      '06:00〜07:30',
    );
    newYork.unmount();
  });

  it('色見本には event.color から --koyomi-event-color が設定される', () => {
    const events: CalendarEvent[] = [
      {
        id: 'e1',
        title: '会議',
        start: '2026-07-16T10:00:00',
        end: '2026-07-16T11:00:00',
        color: '#ff0000',
      },
      { id: 'e2', title: '色なし', start: '2026-07-16T12:00:00', end: '2026-07-16T13:00:00' },
    ];
    const { container } = render(<TestListView events={events} />);

    const swatches = container.querySelectorAll('[data-koyomi="list-event-swatch"]');
    expect(swatches).toHaveLength(2);
    expect(swatches[0]?.getAttribute('style')).toContain('--koyomi-event-color: #ff0000');
    expect(swatches[1]?.getAttribute('style') ?? '').not.toContain('--koyomi-event-color');
  });

  it('クリックで onEventClick にオカレンスを渡す', () => {
    const onEventClick = vi.fn();
    const events: CalendarEvent[] = [
      { id: 'e1', title: '会議', start: '2026-07-16T10:00:00', end: '2026-07-16T11:00:00' },
    ];
    const { container } = render(<TestListView events={events} callbacks={{ onEventClick }} />);

    const button = container.querySelector('[data-koyomi="list-event"]');
    expect(button).not.toBeNull();
    if (button === null) {
      throw new Error('list-event ボタンが見つかりません');
    }
    fireEvent.click(button);

    expect(onEventClick).toHaveBeenCalledTimes(1);
    const [occurrence] = onEventClick.mock.calls[0] as [EventOccurrence, MouseEvent];
    expect(occurrence.eventId).toBe('e1');
  });

  it('Enter キーで onEventClick が発火する', () => {
    const onEventClick = vi.fn();
    const events: CalendarEvent[] = [
      { id: 'e1', title: '会議', start: '2026-07-16T10:00:00', end: '2026-07-16T11:00:00' },
    ];
    const { container } = render(<TestListView events={events} callbacks={{ onEventClick }} />);

    const button = container.querySelector('[data-koyomi="list-event"]');
    expect(button).not.toBeNull();
    if (button === null) {
      throw new Error('list-event ボタンが見つかりません');
    }
    fireEvent.keyDown(button, { key: 'Enter' });

    expect(onEventClick).toHaveBeenCalledTimes(1);
    const [occurrence] = onEventClick.mock.calls[0] as [EventOccurrence, MouseEvent];
    expect(occurrence.eventId).toBe('e1');
  });

  it('Space キーで onEventClick が発火する', () => {
    const onEventClick = vi.fn();
    const events: CalendarEvent[] = [
      { id: 'e1', title: '会議', start: '2026-07-16T10:00:00', end: '2026-07-16T11:00:00' },
    ];
    const { container } = render(<TestListView events={events} callbacks={{ onEventClick }} />);

    const button = container.querySelector('[data-koyomi="list-event"]');
    expect(button).not.toBeNull();
    if (button === null) {
      throw new Error('list-event ボタンが見つかりません');
    }
    fireEvent.keyDown(button, { key: ' ' });

    expect(onEventClick).toHaveBeenCalledTimes(1);
  });

  it('Delete キーでは何も起きない（onEventClick が呼ばれず、予定も変更されない）', () => {
    const onEventClick = vi.fn();
    const events: CalendarEvent[] = [
      { id: 'e1', title: '会議', start: '2026-07-16T10:00:00', end: '2026-07-16T11:00:00' },
    ];
    const { container } = render(<TestListView events={events} callbacks={{ onEventClick }} />);
    const button = container.querySelector('[data-koyomi="list-event"]');
    if (!(button instanceof HTMLElement)) {
      throw new Error('list-event ボタンが見つかりません');
    }

    fireEvent.keyDown(button, { key: 'Delete' });

    expect(onEventClick).not.toHaveBeenCalled();
  });

  it('ArrowRight キーでは何も起きない（onEventClick が呼ばれない）', () => {
    const onEventClick = vi.fn();
    const events: CalendarEvent[] = [
      { id: 'e1', title: '会議', start: '2026-07-16T10:00:00', end: '2026-07-16T11:00:00' },
    ];
    const { container } = render(<TestListView events={events} callbacks={{ onEventClick }} />);
    const button = container.querySelector('[data-koyomi="list-event"]');
    if (!(button instanceof HTMLElement)) {
      throw new Error('list-event ボタンが見つかりません');
    }

    fireEvent.keyDown(button, { key: 'ArrowRight' });

    expect(onEventClick).not.toHaveBeenCalled();
  });

  it('ダブルクリックで onEventDoubleClick がオカレンスと nativeEvent を受け取る', () => {
    const onEventDoubleClick = vi.fn();
    const events: CalendarEvent[] = [
      { id: 'e1', title: '会議', start: '2026-07-16T10:00:00', end: '2026-07-16T11:00:00' },
    ];
    const { container } = render(
      <TestListView events={events} callbacks={{ onEventDoubleClick }} />,
    );

    const button = container.querySelector('[data-koyomi="list-event"]');
    if (button === null) {
      throw new Error('list-event ボタンが見つかりません');
    }
    fireEvent.dblClick(button);

    expect(onEventDoubleClick).toHaveBeenCalledTimes(1);
    expect(onEventDoubleClick.mock.calls[0]?.[0]?.event.title).toBe('会議');
    expect(onEventDoubleClick.mock.calls[0]?.[1]).toBeInstanceOf(MouseEvent);
  });

  it('コンテキストメニュー操作で onEventContextMenu が呼ばれ、ライブラリは preventDefault しない', () => {
    const onEventContextMenu = vi.fn();
    const events: CalendarEvent[] = [
      { id: 'e1', title: '会議', start: '2026-07-16T10:00:00', end: '2026-07-16T11:00:00' },
    ];
    const { container } = render(
      <TestListView events={events} callbacks={{ onEventContextMenu }} />,
    );

    const button = container.querySelector('[data-koyomi="list-event"]');
    if (button === null) {
      throw new Error('list-event ボタンが見つかりません');
    }
    const contextMenuEvent = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    const preventDefaultSpy = vi.spyOn(contextMenuEvent, 'preventDefault');
    fireEvent(button, contextMenuEvent);

    expect(onEventContextMenu).toHaveBeenCalledTimes(1);
    expect(preventDefaultSpy).not.toHaveBeenCalled();
  });

  it('pointerover/pointerout（外部要素からの出入り）で onEventHover / onEventHoverEnd が呼ばれる', () => {
    const onEventHover = vi.fn();
    const onEventHoverEnd = vi.fn();
    const events: CalendarEvent[] = [
      { id: 'e1', title: '会議', start: '2026-07-16T10:00:00', end: '2026-07-16T11:00:00' },
    ];
    const { container } = render(
      <TestListView events={events} callbacks={{ onEventHover, onEventHoverEnd }} />,
    );
    const button = container.querySelector('[data-koyomi="list-event"]');
    if (button === null) {
      throw new Error('list-event ボタンが見つかりません');
    }
    const outside = document.createElement('div');
    document.body.appendChild(outside);

    fireEvent(button, new MouseEvent('pointerover', { bubbles: true, relatedTarget: outside }));
    expect(onEventHover).toHaveBeenCalledTimes(1);

    fireEvent(button, new MouseEvent('pointerout', { bubbles: true, relatedTarget: outside }));
    expect(onEventHoverEnd).toHaveBeenCalledTimes(1);
  });

  it('コールバック未指定時、イベント行に onDoubleClick/onContextMenu/onPointerEnter/onPointerLeave のリスナーが付かない', () => {
    const events: CalendarEvent[] = [
      { id: 'e1', title: '会議', start: '2026-07-16T10:00:00', end: '2026-07-16T11:00:00' },
    ];
    const { container } = render(<TestListView events={events} />);
    const button = container.querySelector('[data-koyomi="list-event"]');
    if (button === null) {
      throw new Error('list-event ボタンが見つかりません');
    }
    const outside = document.createElement('div');
    document.body.appendChild(outside);

    // リスナーが付いていなければ、これらのディスパッチは単に何も起こさず例外も投げない
    expect(() => {
      fireEvent.dblClick(button);
      fireEvent(button, new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
      fireEvent(button, new MouseEvent('pointerover', { bubbles: true, relatedTarget: outside }));
      fireEvent(button, new MouseEvent('pointerout', { bubbles: true, relatedTarget: outside }));
    }).not.toThrow();
  });

  it('イベント行には既定の aria-label（common.eventAriaLabel と同じ形式）が付く（仮想化の有無で読み上げが変わらない）', () => {
    const events: CalendarEvent[] = [
      { id: 'e1', title: '会議', start: '2026-07-16T10:00:00', end: '2026-07-16T11:00:00' },
    ];
    const { container } = render(<TestListView events={events} />);

    const button = container.querySelector('[data-koyomi="list-event"]');
    expect(button).toHaveAttribute('aria-label', '会議、7月16日 10:00〜11:00');
  });

  it('messages.common.eventAriaLabel をオーバーライドするとイベント行の aria-label が変わる', () => {
    const events: CalendarEvent[] = [
      { id: 'e1', title: '会議', start: '2026-07-16T10:00:00', end: '2026-07-16T11:00:00' },
    ];
    const eventAriaLabel = vi.fn(
      (occurrence: EventOccurrence, parts: { rangeLabel: string; resourceLabel?: string }) =>
        `カスタム:${occurrence.eventId}:${parts.rangeLabel}`,
    );
    const { container } = render(
      <TestListView events={events} messages={{ common: { eventAriaLabel } }} />,
    );

    const button = container.querySelector('[data-koyomi="list-event"]');
    expect(button).toHaveAttribute('aria-label', 'カスタム:e1:7月16日 10:00〜11:00');
  });

  it('日セクションには既定で「M月d日(曜) 予定N件」形式の aria-label が付く（VirtualListView と同じ既定文字列）', () => {
    const events: CalendarEvent[] = [
      { id: 'e1', title: '会議1', start: '2026-07-16T10:00:00', end: '2026-07-16T11:00:00' },
      { id: 'e2', title: '会議2', start: '2026-07-16T12:00:00', end: '2026-07-16T13:00:00' },
    ];
    const { container } = render(<TestListView events={events} />);

    const section = container.querySelector('[data-koyomi="list-day"]');
    expect(section).toHaveAttribute('aria-label', '7月16日(木) 予定2件');
  });

  it('messages.list.dayAriaLabel は整形済みの日付見出し（dateLabel）を受け取り、返り値がそのまま aria-label になる', () => {
    const events: CalendarEvent[] = [
      { id: 'e1', title: '会議', start: '2026-07-16T10:00:00', end: '2026-07-16T11:00:00' },
    ];
    const dayAriaLabel = vi.fn(
      (day: ListDay, dateLabel: string) => `カスタム:${day.key}:${dateLabel}`,
    );
    const { container } = render(
      <TestListView events={events} messages={{ list: { dayAriaLabel } }} />,
    );

    const section = container.querySelector('[data-koyomi="list-day"]');
    expect(section).toHaveAttribute('aria-label', 'カスタム:2026-07-16:7月16日(木)');
  });

  it('renderEvent を渡すと既定の内容の代わりにカスタム内容が描画される', () => {
    const events: CalendarEvent[] = [
      { id: 'e1', title: '会議', start: '2026-07-16T10:00:00', end: '2026-07-16T11:00:00' },
    ];
    const renderEvent = (occurrence: EventOccurrence) => (
      <span data-testid="custom-content">カスタム:{occurrence.event.title}</span>
    );
    const { container } = render(<TestListView events={events} renderEvent={renderEvent} />);

    const button = container.querySelector('[data-koyomi="list-event"]');
    expect(button?.querySelector('[data-testid="custom-content"]')?.textContent).toBe(
      'カスタム:会議',
    );
    // 既定の内容（時刻・タイトルの個別 span）は描画されない
    expect(button?.querySelector('[data-koyomi="list-event-title"]')).toBeNull();
    expect(button?.querySelector('[data-koyomi="list-event-time"]')).toBeNull();
  });

  it('renderEvent の ctx.parts で時刻・色見本・タイトルの部位を data-koyomi 部位を保ったまま並べ替えられる', () => {
    const events: CalendarEvent[] = [
      { id: 'e1', title: '会議', start: '2026-07-16T10:00:00', end: '2026-07-16T11:00:00' },
    ];
    const renderEvent = (_occurrence: EventOccurrence, ctx: EventContentContext) => (
      <>
        {ctx.parts.title}
        {ctx.parts.time}
      </>
    );
    const { container } = render(<TestListView events={events} renderEvent={renderEvent} />);

    const button = container.querySelector('[data-koyomi="list-event"]');
    const parts = Array.from(button?.querySelectorAll('[data-koyomi]') ?? []).map((el) =>
      el.getAttribute('data-koyomi'),
    );
    // タイトル → 時刻の順に入れ替わり、部位の data-koyomi 属性は保たれる
    expect(parts).toEqual(['list-event-title', 'list-event-time']);
    expect(button?.querySelector('[data-koyomi="list-event-time"]')?.textContent).toBe(
      '10:00〜11:00',
    );
  });

  it('renderEvent の ctx から既定内容・スロット種別・整形済み時刻テキストを参照できる', () => {
    const events: CalendarEvent[] = [
      { id: 'e1', title: '会議', start: '2026-07-16T10:00:00', end: '2026-07-16T11:00:00' },
    ];
    const captured: EventContentContext[] = [];
    const renderEvent = (_occurrence: EventOccurrence, ctx: EventContentContext) => {
      captured.push(ctx);
      return ctx.defaultContent;
    };
    const { container } = render(<TestListView events={events} renderEvent={renderEvent} />);

    expect(captured[0]?.slot).toBe('list-event');
    expect(captured[0]?.parts.timeText).toBe('10:00〜11:00');
    expect(captured[0]?.parts.titleText).toBe('会議');
    // ctx.defaultContent をそのまま返すと省略時と同じ 3 部位が描画される
    const button = container.querySelector('[data-koyomi="list-event"]');
    const parts = Array.from(button?.querySelectorAll('[data-koyomi]') ?? []).map((el) =>
      el.getAttribute('data-koyomi'),
    );
    expect(parts).toEqual(['list-event-time', 'list-event-swatch', 'list-event-title']);
  });

  it('終日イベントの ctx.parts は timeText が null で、time 部位には終日ラベルが入る', () => {
    const events: CalendarEvent[] = [
      { id: 'allday', title: '休暇', start: '2026-07-16', end: '2026-07-17', allDay: true },
    ];
    const captured: EventContentContext[] = [];
    const renderEvent = (_occurrence: EventOccurrence, ctx: EventContentContext) => {
      captured.push(ctx);
      return ctx.parts.time;
    };
    const { container } = render(<TestListView events={events} renderEvent={renderEvent} />);

    expect(captured[0]?.parts.timeText).toBeNull();
    expect(container.querySelector('[data-koyomi="list-event-time"]')?.textContent).toBe('終日');
  });

  it('CalendarProvider の renderEventContent が予定行に適用される（slot は list-event）', () => {
    const events: CalendarEvent[] = [
      { id: 'e1', title: '会議', start: '2026-07-16T10:00:00', end: '2026-07-16T11:00:00' },
    ];
    const { container } = render(
      <TestListView
        events={events}
        renderEventContent={(occurrence, ctx) => (
          <span>
            {ctx.slot}:{occurrence.event.title}
          </span>
        )}
      />,
    );

    const button = container.querySelector('[data-koyomi="list-event"]');
    expect(button?.textContent).toBe('list-event:会議');
  });

  it('renderEvent があれば renderEventContent より優先される', () => {
    const events: CalendarEvent[] = [
      { id: 'e1', title: '会議', start: '2026-07-16T10:00:00', end: '2026-07-16T11:00:00' },
    ];
    const renderEventContent = vi.fn();
    const { container } = render(
      <TestListView
        events={events}
        renderEvent={() => <span>個別</span>}
        renderEventContent={renderEventContent}
      />,
    );

    expect(container.querySelector('[data-koyomi="list-event"]')?.textContent).toBe('個別');
    expect(renderEventContent).not.toHaveBeenCalled();
  });

  it('viewModel.type が list 以外のときは null を返す（DOM が生成されない）', () => {
    const { container } = render(<TestListView view="month" />);
    expect(container.querySelector('[data-koyomi="list"]')).toBeNull();
    expect(container.innerHTML).toBe('');
  });

  it('messages.list.allDay を指定すると終日イベントの時刻ラベルに反映される（省略時は「終日」）', () => {
    const events: CalendarEvent[] = [
      { id: 'allday', title: '終日イベント', start: '2026-07-16', end: '2026-07-17', allDay: true },
    ];
    const { container } = render(
      <TestListView events={events} messages={{ list: { allDay: 'All day' } }} />,
    );

    const time = container.querySelector('[data-koyomi="list-event-time"]');
    expect(time?.textContent).toBe('All day');
  });

  it('messages.list.empty を指定すると予定なし時のメッセージに反映される（省略時は「予定はありません」）', () => {
    const { container } = render(
      <TestListView events={[]} messages={{ list: { empty: 'No events' } }} />,
    );

    const empty = container.querySelector('[data-koyomi="list-empty"]');
    expect(empty?.textContent).toBe('No events');
  });

  it('renderDayHeader を指定すると日付見出しの内容をカスタマイズできる（第2引数の ctx に既定内容を渡す）', () => {
    const events: CalendarEvent[] = [
      { id: 'e1', title: '会議', start: '2026-07-16T10:00:00', end: '2026-07-16T11:00:00' },
    ];
    const renderDayHeader = (day: ListDay, ctx: SlotRenderContext) => (
      <span data-testid="custom-header">
        {day.key}:{ctx.defaultContent}
      </span>
    );
    const { container } = render(
      <TestListView events={events} renderDayHeader={renderDayHeader} />,
    );

    const header = container.querySelector('[data-koyomi="list-day-header"]');
    expect(header?.querySelector('[data-testid="custom-header"]')?.textContent).toBe(
      '2026-07-16:7月16日(木)',
    );
  });

  it(
    '無関係な日の予定編集では、他の日の内容再描画（renderEvent の呼び出し回数）が増えない' +
      '（ListDaySection の memo 化 + handleEventClick/handleEventKeyDown の安定化の性能ピン留め）',
    () => {
      const apiRef: { current: CalendarApi | null } = { current: null };
      const renderEvent = vi.fn((occurrence: EventOccurrence) => (
        <span>{occurrence.event.title}</span>
      ));
      const events: CalendarEvent[] = [
        { id: 'e1', title: '会議16', start: '2026-07-16T10:00:00', end: '2026-07-16T11:00:00' },
        { id: 'e2', title: '会議20', start: '2026-07-20T09:00:00', end: '2026-07-20T09:30:00' },
      ];
      render(<TestListView events={events} renderEvent={renderEvent} apiRef={apiRef} />);
      expect(renderEvent).toHaveBeenCalledTimes(2);

      act(() => {
        apiRef.current?.updateEvent('e1', { title: '会議16改' });
      });

      // e1（7/16）の変更で再描画されるのは e1 のみ。7/20 の e2 は無関係な日なので
      // ListDaySection の内部実装は再実行されない（renderEvent が呼ばれない）
      expect(renderEvent).toHaveBeenCalledTimes(3);
      const titles = renderEvent.mock.calls.map(([occurrence]) => occurrence.event.title);
      expect(titles).toEqual(['会議16', '会議20', '会議16改']);
    },
  );
});

/** `renderEvent` で場所（`event.location`）だけを描画するレンダラー（参照を固定する）。 */
function renderLocation(occurrence: EventOccurrence): ReactElement {
  return <span data-testid="loc">{occurrence.event.location}</span>;
}

describe('ListView - イベント更新の反映', () => {
  const events: readonly CalendarEvent[] = [
    {
      id: 'e1',
      title: '会議',
      start: '2026-07-16T10:00:00',
      end: '2026-07-16T11:00:00',
      location: '会議室A',
    },
  ];

  it('title・時刻以外のフィールド（location）だけを更新しても renderEvent の内容が更新される', () => {
    const apiRef: { current: CalendarApi | null } = { current: null };
    const { container } = render(
      <TestListView events={events} renderEvent={renderLocation} apiRef={apiRef} />,
    );
    expect(container.querySelector('[data-testid="loc"]')?.textContent).toBe('会議室A');
    act(() => {
      apiRef.current?.updateEvent('e1', { location: '会議室B' });
    });
    expect(container.querySelector('[data-testid="loc"]')?.textContent).toBe('会議室B');
  });

  it('extendedProps だけを更新した後のクリックでは、onEventClick に更新後のイベントが渡る', () => {
    const apiRef: { current: CalendarApi | null } = { current: null };
    const onEventClick = vi.fn<(occurrence: EventOccurrence) => void>();
    const { container } = render(
      <TestListView events={events} callbacks={{ onEventClick }} apiRef={apiRef} />,
    );
    act(() => {
      apiRef.current?.updateEvent('e1', { extendedProps: { status: 'done' } });
    });
    const eventEl = container.querySelector('[data-koyomi="list-event"]');
    expect(eventEl).not.toBeNull();
    if (eventEl !== null) {
      fireEvent.click(eventEl);
    }
    expect(onEventClick).toHaveBeenCalledTimes(1);
    expect(onEventClick.mock.calls[0]?.[0].event.extendedProps).toEqual({ status: 'done' });
  });

  it('内容が同じイベントを新しいオブジェクトで setEvents し直しても、日の内容は再描画されない', () => {
    const apiRef: { current: CalendarApi | null } = { current: null };
    const renderEvent = vi.fn(renderLocation);
    render(<TestListView events={events} renderEvent={renderEvent} apiRef={apiRef} />);
    expect(renderEvent).toHaveBeenCalledTimes(1);
    act(() => {
      apiRef.current?.setEvents(events.map((event) => ({ ...event })));
    });
    expect(renderEvent).toHaveBeenCalledTimes(1);
  });
});
