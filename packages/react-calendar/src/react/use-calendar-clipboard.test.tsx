/**
 * @packageDocumentation
 * `useCalendarClipboard` のテスト。
 *
 * `calendar` は（`useCalendarHistory` のテストと同じ方針で）`createCalendar` を
 * 直接使った安定な `UseCalendarResult` 相当のオブジェクトを渡す（このフックは
 * `calendar.api` と `calendar.state` のみを使うため、`useCalendar` 経由の購読は不要）。
 *
 * キーボードショートカットのテストは、jsdom 上に `data-koyomi-occurrence` /
 * `data-koyomi-date` 属性を持つ要素を作り、そこから keydown を発火して検証する。
 */
import { act, fireEvent, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCalendar } from '../core/calendar';
import type { BusinessHoursRule, CalendarEvent, EventOccurrence } from '../core/types';
import type { RangeSelection, UseCalendarResult } from './types';
import { useCalendarClipboard } from './use-calendar-clipboard';

const TOKYO = 'Asia/Tokyo';
/** 基準日（東京 2026-07-01）。 */
const NOW = new Date('2026-07-01T00:00:00Z');

/** 東京 7/1 9:00〜10:00 の単発イベント。 */
function makeSingle(overrides: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    id: 'single-1',
    title: '打ち合わせ',
    start: new Date('2026-07-01T00:00:00Z'), // 東京 9:00
    end: new Date('2026-07-01T01:00:00Z'),
    color: '#ef4444',
    ...overrides,
  };
}

/** `makeCalendar` に渡せる宣言的制約関連のオプション（{@link CalendarOptions} の部分集合）。 */
interface CalendarConstraintOverrides {
  /** {@link CalendarOptions.eventOverlap}。 */
  eventOverlap?: boolean;
  /** {@link CalendarOptions.eventConstraint}。 */
  eventConstraint?: 'businessHours' | readonly BusinessHoursRule[];
  /** {@link CalendarOptions.businessHours}。 */
  businessHours?: readonly BusinessHoursRule[];
}

/** 固定タイムゾーン・固定基準日の `UseCalendarResult` 相当のオブジェクトを作るヘルパ。 */
function makeCalendar(
  events: readonly CalendarEvent[] = [],
  overrides: CalendarConstraintOverrides = {},
): UseCalendarResult {
  const api = createCalendar({
    timeZone: TOKYO,
    events,
    initialDate: NOW,
    now: () => NOW,
    defaultEventMinutes: 60,
    ...overrides,
  });
  return { api, state: api.getState(), viewModel: api.getViewModel() };
}

/** 表示範囲の先頭のオカレンスを取得する（見つからなければ失敗させる）。 */
function firstOccurrence(calendar: UseCalendarResult): EventOccurrence {
  const occurrence = calendar.api.getOccurrences(calendar.api.getVisibleRange())[0];
  if (occurrence === undefined) {
    throw new Error('テスト対象のオカレンスが見つかりません');
  }
  return occurrence;
}

/** `data-koyomi-occurrence` 属性を持つボタンを body に追加する。 */
function mountOccurrenceElement(occurrenceKey: string): HTMLButtonElement {
  const button = document.createElement('button');
  button.setAttribute('data-koyomi-occurrence', occurrenceKey);
  document.body.appendChild(button);
  return button;
}

/** `data-koyomi-date` 属性を持つセル相当の要素を body に追加する。 */
function mountDateCellElement(dateKey: string): HTMLDivElement {
  const cell = document.createElement('div');
  cell.setAttribute('data-koyomi', 'month-day');
  cell.setAttribute('data-koyomi-date', dateKey);
  cell.tabIndex = 0;
  document.body.appendChild(cell);
  return cell;
}

describe('useCalendarClipboard', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = '';
  });

  describe('copy / paste（手動 API）', () => {
    it('copy でクリップボードに積まれ hasClipboard が true になり、onCopy が呼ばれる', () => {
      const calendar = makeCalendar([makeSingle()]);
      const onCopy = vi.fn();
      const { result } = renderHook(() => useCalendarClipboard({ calendar, onCopy }));
      expect(result.current.hasClipboard).toBe(false);

      const occurrence = firstOccurrence(calendar);
      act(() => {
        result.current.copy(occurrence);
      });

      expect(result.current.hasClipboard).toBe(true);
      expect(onCopy).toHaveBeenCalledWith(occurrence);
    });

    it('paste（引数なし）はコピー元と同じ日時に新しい id で複製する', () => {
      const calendar = makeCalendar([makeSingle()]);
      const { result } = renderHook(() => useCalendarClipboard({ calendar }));

      let created: CalendarEvent | null | Promise<CalendarEvent | null> = null;
      act(() => {
        result.current.copy(firstOccurrence(calendar));
        created = result.current.paste();
      });

      const events = calendar.api.getEvents();
      expect(events).toHaveLength(2);
      expect(created).not.toBeNull();
      expect(created).toEqual(events[1]);
      const pasted = events[1];
      expect(pasted?.id).not.toBe('single-1');
      expect(pasted?.title).toBe('打ち合わせ');
      expect(pasted?.start).toEqual(new Date('2026-07-01T00:00:00Z'));
      expect(pasted?.end).toEqual(new Date('2026-07-01T01:00:00Z'));
    });

    it('paste(newStart) は貼り付け先の日時へ長さを維持して配置する', () => {
      const calendar = makeCalendar([makeSingle()]);
      const { result } = renderHook(() => useCalendarClipboard({ calendar }));

      act(() => {
        result.current.copy(firstOccurrence(calendar));
        result.current.paste(new Date('2026-07-05T03:00:00Z'));
      });

      const pasted = calendar.api.getEvents()[1];
      expect(pasted?.start).toEqual(new Date('2026-07-05T03:00:00Z'));
      expect(pasted?.end).toEqual(new Date('2026-07-05T04:00:00Z'));
    });

    it('繰り返しオカレンスのコピー → 貼り付けは当該オカレンスの単発化になる（rrule を引き継がない）', () => {
      const calendar = makeCalendar([makeSingle({ id: 'master-1', rrule: 'FREQ=DAILY;COUNT=10' })]);
      const { result } = renderHook(() => useCalendarClipboard({ calendar }));

      // 表示範囲 2 番目のオカレンス（7/2 9:00）をコピーする
      const occurrence = calendar.api.getOccurrences(calendar.api.getVisibleRange())[1];
      if (occurrence === undefined) {
        throw new Error('テスト対象のオカレンスが見つかりません');
      }
      act(() => {
        result.current.copy(occurrence);
        result.current.paste();
      });

      const pasted = calendar.api.getEvents()[1];
      expect(pasted?.rrule).toBeUndefined();
      expect(pasted?.recurringEventId).toBeUndefined();
      expect(pasted?.start).toEqual(new Date('2026-07-02T00:00:00Z'));
    });

    it('paste は history.push に after のみのエントリと挿入位置を渡し、onPaste を呼ぶ', () => {
      const calendar = makeCalendar([makeSingle()]);
      const push = vi.fn();
      const onPaste = vi.fn();
      const { result } = renderHook(() =>
        useCalendarClipboard({ calendar, history: { push }, onPaste }),
      );

      let created: CalendarEvent | null | Promise<CalendarEvent | null> = null;
      act(() => {
        result.current.copy(firstOccurrence(calendar));
        created = result.current.paste();
      });

      expect(push).toHaveBeenCalledWith([{ after: created, index: 1 }]);
      expect(onPaste).toHaveBeenCalledWith(created);
    });

    it('クリップボードが空のとき paste は null を返し、イベントを作成しない', () => {
      const calendar = makeCalendar([makeSingle()]);
      const { result } = renderHook(() => useCalendarClipboard({ calendar }));

      let created: CalendarEvent | null | Promise<CalendarEvent | null> = null;
      act(() => {
        created = result.current.paste();
      });

      expect(created).toBeNull();
      expect(calendar.api.getEvents()).toHaveLength(1);
    });

    describe('元のイベントが既に削除されているオカレンスの copy', () => {
      it('例外を投げず、クリップボードは空のままで onCopy も呼ばれない', () => {
        const calendar = makeCalendar([makeSingle()]);
        const occurrence = firstOccurrence(calendar);
        const onCopy = vi.fn();
        const { result } = renderHook(() => useCalendarClipboard({ calendar, onCopy }));
        act(() => {
          calendar.api.deleteEvent('single-1');
        });

        act(() => {
          result.current.copy(occurrence);
        });

        expect(result.current.hasClipboard).toBe(false);
        expect(onCopy).not.toHaveBeenCalled();
      });

      it('それまでにコピーしていた内容は残る', () => {
        const calendar = makeCalendar([
          makeSingle(),
          makeSingle({
            id: 'single-2',
            title: '面談',
            start: new Date('2026-07-02T00:00:00Z'),
            end: new Date('2026-07-02T01:00:00Z'),
          }),
        ]);
        const occurrences = calendar.api.getOccurrences(calendar.api.getVisibleRange());
        const kept = occurrences.find((candidate) => candidate.eventId === 'single-2');
        const deleted = occurrences.find((candidate) => candidate.eventId === 'single-1');
        if (kept === undefined || deleted === undefined) {
          throw new Error('オカレンスが見つかりません');
        }
        const { result } = renderHook(() => useCalendarClipboard({ calendar }));
        act(() => {
          result.current.copy(kept);
        });
        act(() => {
          calendar.api.deleteEvent('single-1');
        });

        act(() => {
          result.current.copy(deleted);
        });
        let created: CalendarEvent | null | Promise<CalendarEvent | null> = null;
        act(() => {
          created = result.current.paste();
        });

        expect(created).toEqual(expect.objectContaining({ title: '面談' }));
      });
    });

    it('clear でクリップボードが空になる', () => {
      const calendar = makeCalendar([makeSingle()]);
      const { result } = renderHook(() => useCalendarClipboard({ calendar }));

      act(() => {
        result.current.copy(firstOccurrence(calendar));
      });
      expect(result.current.hasClipboard).toBe(true);

      act(() => {
        result.current.clear();
      });
      expect(result.current.hasClipboard).toBe(false);
      let created: CalendarEvent | null | Promise<CalendarEvent | null> = null;
      act(() => {
        created = result.current.paste();
      });
      expect(created).toBeNull();
    });
  });

  describe('キーボードショートカット（Ctrl/Cmd+C / Ctrl/Cmd+V）', () => {
    it('keyboardShortcuts 省略（既定 false）のとき Ctrl+C を発火してもコピーされない', () => {
      const calendar = makeCalendar([makeSingle()]);
      const { result } = renderHook(() => useCalendarClipboard({ calendar }));
      const button = mountOccurrenceElement(firstOccurrence(calendar).key);

      fireEvent.keyDown(button, { key: 'c', ctrlKey: true });

      expect(result.current.hasClipboard).toBe(false);
    });

    it('keyboardShortcuts: true でフォーカス中のオカレンス要素からの Ctrl+C がコピーする', () => {
      const calendar = makeCalendar([makeSingle()]);
      const { result } = renderHook(() =>
        useCalendarClipboard({ calendar, keyboardShortcuts: true }),
      );
      const button = mountOccurrenceElement(firstOccurrence(calendar).key);

      fireEvent.keyDown(button, { key: 'c', ctrlKey: true });

      expect(result.current.hasClipboard).toBe(true);
    });

    it('Cmd（Meta）修飾キーでも同様にコピーされる（macOS 相当）', () => {
      const calendar = makeCalendar([makeSingle()]);
      const { result } = renderHook(() =>
        useCalendarClipboard({ calendar, keyboardShortcuts: true }),
      );
      const button = mountOccurrenceElement(firstOccurrence(calendar).key);

      fireEvent.keyDown(button, { key: 'c', metaKey: true });

      expect(result.current.hasClipboard).toBe(true);
    });

    it('オカレンス要素の外（body）での Ctrl+C は何もせず、preventDefault もしない（テキストコピーを妨げない）', () => {
      const calendar = makeCalendar([makeSingle()]);
      const { result } = renderHook(() =>
        useCalendarClipboard({ calendar, keyboardShortcuts: true }),
      );

      const notPrevented = fireEvent.keyDown(document.body, { key: 'c', ctrlKey: true });

      expect(result.current.hasClipboard).toBe(false);
      expect(notPrevented).toBe(true); // preventDefault されていない
    });

    it('Ctrl+V はフォーカス中の日付セル（data-koyomi-date）へ、コピー元の時刻を維持して貼り付ける', () => {
      const calendar = makeCalendar([makeSingle()]);
      const { result } = renderHook(() =>
        useCalendarClipboard({ calendar, keyboardShortcuts: true }),
      );
      act(() => {
        result.current.copy(firstOccurrence(calendar));
      });
      const cell = mountDateCellElement('2026-07-10');

      fireEvent.keyDown(cell, { key: 'v', ctrlKey: true });

      const pasted = calendar.api.getEvents()[1];
      // 東京 7/10 9:00〜10:00（コピー元の現地時刻を維持）
      expect(pasted?.start).toEqual(new Date('2026-07-10T00:00:00Z'));
      expect(pasted?.end).toEqual(new Date('2026-07-10T01:00:00Z'));
    });

    it('終日オカレンスのコピー → 日付セルへの Ctrl+V は終日のまま対象日に貼り付ける', () => {
      const calendar = makeCalendar([
        makeSingle({ id: 'allday-1', start: '2026-07-01', end: '2026-07-03', allDay: true }),
      ]);
      const { result } = renderHook(() =>
        useCalendarClipboard({ calendar, keyboardShortcuts: true }),
      );
      act(() => {
        result.current.copy(firstOccurrence(calendar));
      });
      const cell = mountDateCellElement('2026-07-10');

      fireEvent.keyDown(cell, { key: 'v', ctrlKey: true });

      const pasted = calendar.api.getEvents()[1];
      expect(pasted?.allDay).toBe(true);
      expect(pasted?.start).toBe('2026-07-10');
      expect(pasted?.end).toBe('2026-07-12'); // 2 暦日分を維持
    });

    it('カレンダー外（data-koyomi 属性の要素の外）での Ctrl+V は貼り付けない', () => {
      const calendar = makeCalendar([makeSingle()]);
      const { result } = renderHook(() =>
        useCalendarClipboard({ calendar, keyboardShortcuts: true }),
      );
      act(() => {
        result.current.copy(firstOccurrence(calendar));
      });

      fireEvent.keyDown(document.body, { key: 'v', ctrlKey: true });

      expect(calendar.api.getEvents()).toHaveLength(1);
    });

    it('カレンダー内でも日付セルが見つからない場合はコピー元と同じ日時に貼り付ける', () => {
      const calendar = makeCalendar([makeSingle()]);
      const { result } = renderHook(() =>
        useCalendarClipboard({ calendar, keyboardShortcuts: true }),
      );
      act(() => {
        result.current.copy(firstOccurrence(calendar));
      });
      // 日付キーを持たないカレンダー内要素（ツールバーのボタン等を想定）
      const element = document.createElement('button');
      element.setAttribute('data-koyomi', 'toolbar-button');
      document.body.appendChild(element);

      fireEvent.keyDown(element, { key: 'v', ctrlKey: true });

      const pasted = calendar.api.getEvents()[1];
      expect(pasted?.start).toEqual(new Date('2026-07-01T00:00:00Z'));
    });

    it('input 要素にフォーカスがある間は Ctrl+C / Ctrl+V が無視される', () => {
      const calendar = makeCalendar([makeSingle()]);
      const { result } = renderHook(() =>
        useCalendarClipboard({ calendar, keyboardShortcuts: true }),
      );
      act(() => {
        result.current.copy(firstOccurrence(calendar));
      });
      const input = document.createElement('input');
      document.body.appendChild(input);
      input.focus();

      fireEvent.keyDown(input, { key: 'v', ctrlKey: true });

      expect(calendar.api.getEvents()).toHaveLength(1);
    });

    it('Shadow DOM 内の input にフォーカスがある間は Ctrl+V が無視される（preventDefault もされない）', () => {
      const calendar = makeCalendar([makeSingle()]);
      const { result } = renderHook(() =>
        useCalendarClipboard({ calendar, keyboardShortcuts: true }),
      );
      act(() => {
        result.current.copy(firstOccurrence(calendar));
      });
      // カレンダーの DOM（data-koyomi 属性を持つ要素）の内側に置かれた Web Components 製の入力部品
      const host = document.createElement('div');
      host.setAttribute('data-koyomi', 'toolbar');
      document.body.appendChild(host);
      const input = document.createElement('input');
      host.attachShadow({ mode: 'open' }).appendChild(input);

      const notPrevented = fireEvent.keyDown(input, { key: 'v', ctrlKey: true, composed: true });

      expect(calendar.api.getEvents()).toHaveLength(1);
      expect(notPrevented).toBe(true);
    });

    it('Shadow DOM 内に描画されたオカレンス要素からの Ctrl+C でもコピーする', () => {
      const calendar = makeCalendar([makeSingle()]);
      const { result } = renderHook(() =>
        useCalendarClipboard({ calendar, keyboardShortcuts: true }),
      );
      const host = document.createElement('div');
      document.body.appendChild(host);
      const button = document.createElement('button');
      button.setAttribute('data-koyomi-occurrence', firstOccurrence(calendar).key);
      host.attachShadow({ mode: 'open' }).appendChild(button);

      fireEvent.keyDown(button, { key: 'c', ctrlKey: true, composed: true });

      expect(result.current.hasClipboard).toBe(true);
    });

    it('アンマウント時に keydown リスナーが解除される', () => {
      const calendar = makeCalendar([makeSingle()]);
      const { result, unmount } = renderHook(() =>
        useCalendarClipboard({ calendar, keyboardShortcuts: true }),
      );
      act(() => {
        result.current.copy(firstOccurrence(calendar));
      });
      const cell = mountDateCellElement('2026-07-10');

      unmount();
      fireEvent.keyDown(cell, { key: 'v', ctrlKey: true });

      expect(calendar.api.getEvents()).toHaveLength(1);
    });
  });

  describe('宣言的制約・適用前フックの通過（isDragCandidateValid / onBeforeSelectRange）', () => {
    it('eventOverlap: false のとき、既存オカレンスと重なる貼り付けは作成されず reason: "constraint" で onPasteRejected が呼ばれる', () => {
      const calendar = makeCalendar([makeSingle()], { eventOverlap: false });
      const onPasteRejected = vi.fn();
      const push = vi.fn();
      const onPaste = vi.fn();
      const { result } = renderHook(() =>
        useCalendarClipboard({ calendar, onPasteRejected, history: { push }, onPaste }),
      );
      act(() => {
        result.current.copy(firstOccurrence(calendar));
      });

      let created: CalendarEvent | null | Promise<CalendarEvent | null> = null;
      act(() => {
        // newStart 省略 → コピー元と同じ枠（既存オカレンスと完全に重なる）へ貼り付けようとする
        created = result.current.paste();
      });

      expect(created).toBeNull();
      expect(calendar.api.getEvents()).toHaveLength(1);
      expect(onPasteRejected).toHaveBeenCalledWith({
        reason: 'constraint',
        input: expect.objectContaining({ title: '打ち合わせ' }),
        start: new Date('2026-07-01T00:00:00Z'),
        allDay: false,
      });
      expect(push).not.toHaveBeenCalled();
      expect(onPaste).not.toHaveBeenCalled();
    });

    it('イベント個別の timeZone を持つオカレンスでも、eventOverlap: false で同じ枠への貼り付けが拒否される', () => {
      // NY の 10:00〜11:00（= 14:00Z〜15:00Z）。オフセットなし文字列の start / end は
      // イベント自身の timeZone（America/New_York）の現地時刻を表す。
      // 表示タイムゾーン（東京）で解釈すると 01:00Z〜02:00Z になり重なりを見逃す
      const calendar = makeCalendar(
        [
          makeSingle({
            start: '2026-07-15T10:00',
            end: '2026-07-15T11:00',
            timeZone: 'America/New_York',
          }),
        ],
        { eventOverlap: false },
      );
      const onPasteRejected = vi.fn();
      const { result } = renderHook(() => useCalendarClipboard({ calendar, onPasteRejected }));
      act(() => {
        result.current.copy(firstOccurrence(calendar));
      });

      let created: CalendarEvent | null | Promise<CalendarEvent | null> = null;
      act(() => {
        // newStart 省略 → コピー元と同じ枠（既存オカレンスと完全に重なる）へ貼り付けようとする
        created = result.current.paste();
      });

      expect(created).toBeNull();
      expect(calendar.api.getEvents()).toHaveLength(1);
      expect(onPasteRejected).toHaveBeenCalledWith(
        expect.objectContaining({ reason: 'constraint' }),
      );
    });

    describe('イベント個別の timeZone を持つ終日イベント（表示タイムゾーンは東京）', () => {
      // 終日のオカレンスは、イベントの timeZone に関わらず表示タイムゾーンの 0:00 から始まる
      // （7/10 の終日 = 東京 7/10 0:00〜7/11 0:00）
      const ALL_DAY_IN_NEW_YORK: CalendarEvent = {
        id: 'allday',
        title: '出張',
        start: '2026-07-10',
        allDay: true,
        timeZone: 'America/New_York',
      };
      /** 貼り付け先（東京 7/13 0:00）。 */
      const PASTE_TARGET = new Date('2026-07-12T15:00:00Z');

      /** `eventId` のオカレンスを取得する（見つからなければ失敗させる）。 */
      function occurrenceOf(calendar: UseCalendarResult, eventId: string): EventOccurrence {
        const occurrence = calendar.api
          .getOccurrences(calendar.api.getVisibleRange())
          .find((candidate) => candidate.eventId === eventId);
        if (occurrence === undefined) {
          throw new Error(`オカレンスが見つかりません: ${eventId}`);
        }
        return occurrence;
      }

      it('eventOverlap: false でも、貼り付け先の日と重ならない翌日の予定には阻まれない', () => {
        // 東京 7/14 5:00〜6:00（貼り付け先の 7/13 とは重ならない）
        const nextDay = makeSingle({
          id: 'next-day',
          start: new Date('2026-07-13T20:00:00Z'),
          end: new Date('2026-07-13T21:00:00Z'),
        });
        const calendar = makeCalendar([ALL_DAY_IN_NEW_YORK, nextDay], { eventOverlap: false });
        const onPasteRejected = vi.fn();
        const { result } = renderHook(() => useCalendarClipboard({ calendar, onPasteRejected }));
        act(() => {
          result.current.copy(occurrenceOf(calendar, 'allday'));
        });

        act(() => {
          result.current.paste(PASTE_TARGET);
        });

        expect(onPasteRejected).not.toHaveBeenCalled();
        expect(calendar.api.getEvents()).toHaveLength(3);
      });

      it('eventOverlap: false のとき、貼り付け先の日にある予定と重なる貼り付けは拒否される', () => {
        // 東京 7/13 5:00〜6:00（貼り付け先の 7/13 と重なる）
        const sameDay = makeSingle({
          id: 'same-day',
          start: new Date('2026-07-12T20:00:00Z'),
          end: new Date('2026-07-12T21:00:00Z'),
        });
        const calendar = makeCalendar([ALL_DAY_IN_NEW_YORK, sameDay], { eventOverlap: false });
        const onPasteRejected = vi.fn();
        const { result } = renderHook(() => useCalendarClipboard({ calendar, onPasteRejected }));
        act(() => {
          result.current.copy(occurrenceOf(calendar, 'allday'));
        });

        let created: CalendarEvent | null | Promise<CalendarEvent | null> = null;
        act(() => {
          created = result.current.paste(PASTE_TARGET);
        });

        expect(created).toBeNull();
        expect(calendar.api.getEvents()).toHaveLength(2);
        expect(onPasteRejected).toHaveBeenCalledWith(
          expect.objectContaining({ reason: 'constraint' }),
        );
      });

      it('onBeforeSelectRange には、作成されるオカレンスと同じ範囲が渡る', () => {
        const calendar = makeCalendar([ALL_DAY_IN_NEW_YORK]);
        const onBeforeSelectRange = vi.fn((_selection: RangeSelection) => true);
        const { result } = renderHook(() =>
          useCalendarClipboard({ calendar, callbacks: { onBeforeSelectRange } }),
        );
        act(() => {
          result.current.copy(occurrenceOf(calendar, 'allday'));
        });

        act(() => {
          result.current.paste(PASTE_TARGET);
        });

        const pasted = calendar.api.getEvents()[1];
        if (pasted === undefined) {
          throw new Error('貼り付けたイベントが見つかりません');
        }
        const pastedOccurrence = occurrenceOf(calendar, pasted.id);
        expect(pastedOccurrence.start).toEqual(PASTE_TARGET);
        expect(onBeforeSelectRange).toHaveBeenCalledTimes(1);
        expect(onBeforeSelectRange.mock.calls[0]?.[0].range).toEqual({
          start: pastedOccurrence.start,
          end: pastedOccurrence.end,
        });
      });

      it('拒否の通知の start は、終日オカレンスの開始（表示タイムゾーンの 0:00）になる', () => {
        const calendar = makeCalendar([ALL_DAY_IN_NEW_YORK], { eventOverlap: false });
        const onPasteRejected = vi.fn();
        const { result } = renderHook(() => useCalendarClipboard({ calendar, onPasteRejected }));
        act(() => {
          result.current.copy(occurrenceOf(calendar, 'allday'));
        });

        act(() => {
          // newStart 省略 → コピー元と同じ日（コピー元自身と重なる）へ貼り付けようとする
          result.current.paste();
        });

        expect(onPasteRejected).toHaveBeenCalledWith(
          expect.objectContaining({
            reason: 'constraint',
            start: new Date('2026-07-09T15:00:00Z'), // 東京 7/10 0:00
          }),
        );
      });

      it('絶対時刻（Date）の start を持つ終日イベントでも、日付はイベントの timeZone で読む', () => {
        // ニューヨーク 7/10 0:00（= 04:00Z）。ニューヨークの日付で 7/10 の終日 = 東京 7/10 0:00 開始
        const calendar = makeCalendar(
          [{ ...ALL_DAY_IN_NEW_YORK, start: new Date('2026-07-10T04:00:00Z') }],
          { eventOverlap: false },
        );
        const onPasteRejected = vi.fn();
        const { result } = renderHook(() => useCalendarClipboard({ calendar, onPasteRejected }));
        act(() => {
          result.current.copy(occurrenceOf(calendar, 'allday'));
        });

        act(() => {
          result.current.paste();
        });

        expect(onPasteRejected).toHaveBeenCalledWith(
          expect.objectContaining({ start: new Date('2026-07-09T15:00:00Z') }),
        );
      });
    });

    it('eventConstraint: "businessHours" のとき、営業時間外への貼り付けは作成されず reason: "constraint" で onPasteRejected が呼ばれる', () => {
      // 水曜日 9:00〜17:00 のみが営業時間（NOW の 7/1 は水曜日、貼り付け先の 7/2 は木曜日）
      const businessHours: BusinessHoursRule[] = [
        { daysOfWeek: [3], startTime: '09:00', endTime: '17:00' },
      ];
      const calendar = makeCalendar([makeSingle()], {
        eventConstraint: 'businessHours',
        businessHours,
      });
      const onPasteRejected = vi.fn();
      const { result } = renderHook(() => useCalendarClipboard({ calendar, onPasteRejected }));
      act(() => {
        result.current.copy(firstOccurrence(calendar));
      });

      let created: CalendarEvent | null | Promise<CalendarEvent | null> = null;
      act(() => {
        created = result.current.paste(new Date('2026-07-02T00:00:00Z')); // 木曜 9:00（営業時間外）
      });

      expect(created).toBeNull();
      expect(calendar.api.getEvents()).toHaveLength(1);
      expect(onPasteRejected).toHaveBeenCalledWith({
        reason: 'constraint',
        input: expect.objectContaining({ title: '打ち合わせ' }),
        start: new Date('2026-07-02T00:00:00Z'),
        allDay: false,
      });
    });

    it('onBeforeSelectRange が同期的に false を返すと貼り付けは作成されず、reason: "rejected" で onPasteRejected が呼ばれる', () => {
      const calendar = makeCalendar([makeSingle()]);
      const onBeforeSelectRange = vi.fn().mockReturnValue(false);
      const onPasteRejected = vi.fn();
      const push = vi.fn();
      const onPaste = vi.fn();
      const { result } = renderHook(() =>
        useCalendarClipboard({
          calendar,
          callbacks: { onBeforeSelectRange },
          onPasteRejected,
          history: { push },
          onPaste,
        }),
      );
      act(() => {
        result.current.copy(firstOccurrence(calendar));
      });

      let created: CalendarEvent | null | Promise<CalendarEvent | null> = null;
      act(() => {
        created = result.current.paste();
      });

      expect(created).toBeNull();
      expect(calendar.api.getEvents()).toHaveLength(1);
      expect(onBeforeSelectRange).toHaveBeenCalledWith({
        range: { start: new Date('2026-07-01T00:00:00Z'), end: new Date('2026-07-01T01:00:00Z') },
        allDay: false,
      });
      expect(onPasteRejected).toHaveBeenCalledWith({
        reason: 'rejected',
        input: expect.objectContaining({ title: '打ち合わせ' }),
        start: new Date('2026-07-01T00:00:00Z'),
        allDay: false,
      });
      expect(push).not.toHaveBeenCalled();
      expect(onPaste).not.toHaveBeenCalled();
    });

    it('onBeforeSelectRange が Promise<true> を返す場合、解決を待ってから作成され history/onPaste が呼ばれる', async () => {
      const calendar = makeCalendar([makeSingle()]);
      const onBeforeSelectRange = vi.fn().mockResolvedValue(true);
      const push = vi.fn();
      const onPaste = vi.fn();
      const { result } = renderHook(() =>
        useCalendarClipboard({
          calendar,
          callbacks: { onBeforeSelectRange },
          history: { push },
          onPaste,
        }),
      );
      act(() => {
        result.current.copy(firstOccurrence(calendar));
      });

      let pending: CalendarEvent | null | Promise<CalendarEvent | null> = null;
      act(() => {
        pending = result.current.paste();
      });
      expect(pending).toBeInstanceOf(Promise);

      let created: CalendarEvent | null = null;
      await act(async () => {
        created = await pending;
      });

      expect(created).not.toBeNull();
      expect(calendar.api.getEvents()).toHaveLength(2);
      expect(push).toHaveBeenCalledWith([{ after: created, index: 1 }]);
      expect(onPaste).toHaveBeenCalledWith(created);
    });

    it('Ctrl+V 経路でも eventOverlap: false による拒否が働き、イベントは作成されない', () => {
      const calendar = makeCalendar([makeSingle()], { eventOverlap: false });
      const onPasteRejected = vi.fn();
      const { result } = renderHook(() =>
        useCalendarClipboard({ calendar, keyboardShortcuts: true, onPasteRejected }),
      );
      act(() => {
        result.current.copy(firstOccurrence(calendar));
      });
      // 同じ日付セル（コピー元と同じ日）へ貼り付け、既存オカレンスと重ねる
      const cell = mountDateCellElement('2026-07-01');

      fireEvent.keyDown(cell, { key: 'v', ctrlKey: true });

      expect(calendar.api.getEvents()).toHaveLength(1);
      expect(onPasteRejected).toHaveBeenCalledWith(
        expect.objectContaining({ reason: 'constraint' }),
      );
    });

    describe('onBeforeSelectRange の Promise が失敗した場合', () => {
      const failure = new Error('サーバーエラー');

      /** 未処理の Promise の失敗を集める（テスト終了時に解除する）。 */
      function collectUnhandledRejections(): { reasons: unknown[]; dispose(): void } {
        const reasons: unknown[] = [];
        const listener = (reason: unknown): void => {
          reasons.push(reason);
        };
        process.on('unhandledRejection', listener);
        return {
          reasons,
          dispose: () => {
            process.off('unhandledRejection', listener);
          },
        };
      }

      /** マクロタスクを 1 回進める（未処理の失敗の検出を待つ）。 */
      function flushMacrotask(): Promise<void> {
        return new Promise((resolve) => {
          setTimeout(resolve, 0);
        });
      }

      it('Ctrl+V では callbacks.onError にエラーが渡り、イベントは作成されず、未処理の失敗にもならない', async () => {
        const calendar = makeCalendar([makeSingle()]);
        const onError = vi.fn();
        const onPaste = vi.fn();
        const unhandled = collectUnhandledRejections();
        try {
          const { result } = renderHook(() =>
            useCalendarClipboard({
              calendar,
              keyboardShortcuts: true,
              callbacks: { onBeforeSelectRange: () => Promise.reject(failure), onError },
              onPaste,
            }),
          );
          act(() => {
            result.current.copy(firstOccurrence(calendar));
          });
          const cell = mountDateCellElement('2026-07-10');

          fireEvent.keyDown(cell, { key: 'v', ctrlKey: true });
          await act(async () => {
            await flushMacrotask();
          });

          expect(onError).toHaveBeenCalledTimes(1);
          expect(onError).toHaveBeenCalledWith(failure);
          expect(calendar.api.getEvents()).toHaveLength(1);
          expect(onPaste).not.toHaveBeenCalled();
          expect(unhandled.reasons).toEqual([]);
        } finally {
          unhandled.dispose();
        }
      });

      it('Ctrl+V で callbacks.onError が未指定なら console.error に出力する', async () => {
        const calendar = makeCalendar([makeSingle()]);
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
        const unhandled = collectUnhandledRejections();
        try {
          const { result } = renderHook(() =>
            useCalendarClipboard({
              calendar,
              keyboardShortcuts: true,
              callbacks: { onBeforeSelectRange: () => Promise.reject(failure) },
            }),
          );
          act(() => {
            result.current.copy(firstOccurrence(calendar));
          });
          // 日付セルが特定できない位置（ツールバー等）からの貼り付けも同じ扱い
          const toolbar = document.createElement('div');
          toolbar.setAttribute('data-koyomi', 'toolbar');
          toolbar.tabIndex = 0;
          document.body.appendChild(toolbar);

          fireEvent.keyDown(toolbar, { key: 'v', ctrlKey: true });
          await act(async () => {
            await flushMacrotask();
          });

          expect(consoleError).toHaveBeenCalledWith(failure);
          expect(calendar.api.getEvents()).toHaveLength(1);
          expect(unhandled.reasons).toEqual([]);
        } finally {
          unhandled.dispose();
          consoleError.mockRestore();
        }
      });

      it('paste()（手動 API）では戻り値の Promise の失敗として呼び出し元へ伝わり、onError は呼ばれない', async () => {
        const calendar = makeCalendar([makeSingle()]);
        const onError = vi.fn();
        const { result } = renderHook(() =>
          useCalendarClipboard({
            calendar,
            callbacks: { onBeforeSelectRange: () => Promise.reject(failure), onError },
          }),
        );
        act(() => {
          result.current.copy(firstOccurrence(calendar));
        });

        let pending: CalendarEvent | null | Promise<CalendarEvent | null> = null;
        act(() => {
          pending = result.current.paste();
        });

        await expect(pending).rejects.toBe(failure);
        expect(onError).not.toHaveBeenCalled();
        expect(calendar.api.getEvents()).toHaveLength(1);
      });
    });
  });
});
