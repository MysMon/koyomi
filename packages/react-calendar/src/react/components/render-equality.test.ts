/**
 * render-equality.ts のテスト。
 *
 * `memo` 比較関数が共有する「描画・操作から見て同じか」の判定を単体で検証する。
 * 各ビューでの振る舞い（イベント更新後の再描画・コールバック引数）は各ビューのテストで検証する。
 */
import { describe, expect, it } from 'vitest';
import type { CalendarEvent, CalendarResource, EventOccurrence } from '../../core/types';
import {
  sameEventForRender,
  sameOccurrenceForRender,
  sameOccurrencesForRender,
  sameResourceForRender,
} from './render-equality';

/** 全フィールドを埋めたイベントを毎回新しいオブジェクトで作る（`extendedProps` だけは共有参照）。 */
const SHARED_EXTENDED_PROPS: Record<string, unknown> = { status: 'draft' };

function makeEvent(overrides: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    id: 'e1',
    title: '会議',
    start: new Date('2026-07-15T01:00:00Z'),
    end: new Date('2026-07-15T02:00:00Z'),
    allDay: false,
    timeZone: 'Asia/Tokyo',
    rrule: 'FREQ=DAILY;COUNT=3',
    exdates: [new Date('2026-07-16T01:00:00Z')],
    rdates: ['2026-07-20T10:00'],
    color: '#ff0000',
    resourceId: 'r1',
    resourceIds: ['r1', 'r3'],
    location: '会議室A',
    description: '定例',
    editable: true,
    overlap: true,
    constraint: 'businessHours',
    extendedProps: SHARED_EXTENDED_PROPS,
    ...overrides,
  };
}

function makeOccurrence(
  overrides: Partial<EventOccurrence> = {},
  event: CalendarEvent = makeEvent(),
): EventOccurrence {
  return {
    key: 'e1@2026-07-15T01:00:00.000Z',
    eventId: 'e1',
    event,
    start: new Date('2026-07-15T01:00:00Z'),
    end: new Date('2026-07-15T02:00:00Z'),
    allDay: false,
    isRecurring: true,
    originalStart: new Date('2026-07-15T01:00:00Z'),
    ...overrides,
  };
}

describe('sameEventForRender', () => {
  it('同じ参照のイベントは等しい', () => {
    const event = makeEvent();
    expect(sameEventForRender(event, event)).toBe(true);
  });

  it('別オブジェクトでも全フィールドの内容が等しければ等しい（Date は時刻、配列は要素ごとに比べる）', () => {
    expect(sameEventForRender(makeEvent(), makeEvent())).toBe(true);
  });

  const differingFields: readonly (readonly [string, Partial<CalendarEvent>])[] = [
    ['id', { id: 'e2' }],
    ['title', { title: '面談' }],
    ['start', { start: new Date('2026-07-15T03:00:00Z') }],
    ['end', { end: new Date('2026-07-15T04:00:00Z') }],
    ['allDay', { allDay: true }],
    ['timeZone', { timeZone: 'America/New_York' }],
    ['rrule', { rrule: 'FREQ=WEEKLY' }],
    ['exdates（要素の時刻）', { exdates: [new Date('2026-07-17T01:00:00Z')] }],
    ['exdates（要素数）', { exdates: [] }],
    ['rdates', { rdates: ['2026-07-21T10:00'] }],
    ['recurringEventId', { recurringEventId: 'series' }],
    ['originalStart', { originalStart: new Date('2026-07-15T01:00:00Z') }],
    ['color', { color: '#00ff00' }],
    ['resourceId', { resourceId: 'r2' }],
    ['resourceIds（要素）', { resourceIds: ['r1', 'r4'] }],
    ['resourceIds（要素数）', { resourceIds: ['r1'] }],
    ['location', { location: '会議室B' }],
    ['description', { description: '臨時' }],
    ['editable', { editable: false }],
    ['overlap', { overlap: false }],
    ['constraint', { constraint: [{ daysOfWeek: [1], startTime: '09:00', endTime: '18:00' }] }],
    ['extendedProps', { extendedProps: { status: 'done' } }],
  ];

  it.each(differingFields)('%s だけが異なるイベントは等しくない', (_name, patch) => {
    expect(sameEventForRender(makeEvent(), makeEvent(patch))).toBe(false);
    expect(sameEventForRender(makeEvent(patch), makeEvent())).toBe(false);
  });

  it('extendedProps は参照で比べる（内容が同じでも別オブジェクトなら等しくない）', () => {
    const a = makeEvent({ extendedProps: { status: 'draft' } });
    const b = makeEvent({ extendedProps: { status: 'draft' } });
    expect(sameEventForRender(a, b)).toBe(false);
  });

  it('片方にだけフィールドがあるイベントは等しくない', () => {
    const base: CalendarEvent = { id: 'e1', title: '会議', start: '2026-07-15T10:00' };
    const withLocation: CalendarEvent = { ...base, location: '会議室A' };
    expect(sameEventForRender(base, withLocation)).toBe(false);
    expect(sameEventForRender(withLocation, base)).toBe(false);
  });

  it('型定義にない追加フィールドの違いも等しくないと判定する', () => {
    const base: CalendarEvent = { id: 'e1', title: '会議', start: '2026-07-15T10:00' };
    const a = { ...base, attendees: 3 };
    const b = { ...base, attendees: 4 };
    expect(sameEventForRender(a, b)).toBe(false);
    expect(sameEventForRender(a, { ...a })).toBe(true);
  });

  it('Date と文字列のように表現が異なる値は、同じ時刻を指していても等しくない', () => {
    const a = makeEvent({ start: '2026-07-15T10:00' });
    const b = makeEvent({ start: new Date('2026-07-15T01:00:00Z') });
    expect(sameEventForRender(a, b)).toBe(false);
  });
});

describe('sameOccurrenceForRender', () => {
  it('同じ参照のオカレンスは等しい', () => {
    const occurrence = makeOccurrence();
    expect(sameOccurrenceForRender(occurrence, occurrence)).toBe(true);
  });

  it('イベントが同じ参照で、オカレンス自身のフィールドも等しければ等しい', () => {
    const event = makeEvent();
    expect(sameOccurrenceForRender(makeOccurrence({}, event), makeOccurrence({}, event))).toBe(
      true,
    );
  });

  it('イベントが別オブジェクトでも内容が等しければ等しい', () => {
    expect(sameOccurrenceForRender(makeOccurrence(), makeOccurrence())).toBe(true);
  });

  it('イベントのフィールドが 1 つでも異なれば等しくない', () => {
    const a = makeOccurrence({}, makeEvent());
    const b = makeOccurrence({}, makeEvent({ location: '会議室B' }));
    expect(sameOccurrenceForRender(a, b)).toBe(false);
  });

  const differingFields: readonly (readonly [string, Partial<EventOccurrence>])[] = [
    ['key', { key: 'e1@2026-07-16T01:00:00.000Z' }],
    ['eventId', { eventId: 'e2' }],
    ['start', { start: new Date('2026-07-15T01:30:00Z') }],
    ['end', { end: new Date('2026-07-15T02:30:00Z') }],
    ['allDay', { allDay: true }],
    ['isRecurring', { isRecurring: false }],
    ['originalStart', { originalStart: new Date('2026-07-14T01:00:00Z') }],
  ];

  it.each(differingFields)(
    'イベントが同じ参照でも %s だけが異なるオカレンスは等しくない',
    (_name, patch) => {
      const event = makeEvent();
      expect(sameOccurrenceForRender(makeOccurrence({}, event), makeOccurrence(patch, event))).toBe(
        false,
      );
    },
  );
});

describe('sameOccurrencesForRender', () => {
  it('同じ参照の配列は等しい', () => {
    const list = [makeOccurrence()];
    expect(sameOccurrencesForRender(list, list)).toBe(true);
  });

  it('要素数が同じで各要素が等しければ等しい', () => {
    expect(sameOccurrencesForRender([makeOccurrence()], [makeOccurrence()])).toBe(true);
  });

  it('要素数が異なる配列は等しくない', () => {
    expect(sameOccurrencesForRender([makeOccurrence()], [])).toBe(false);
  });

  it('いずれかの要素が等しくない配列は等しくない', () => {
    const a = [makeOccurrence()];
    const b = [makeOccurrence({}, makeEvent({ title: '面談' }))];
    expect(sameOccurrencesForRender(a, b)).toBe(false);
  });
});

describe('sameResourceForRender', () => {
  const extendedProps: Record<string, unknown> = { floor: 3 };

  function makeResource(overrides: Partial<CalendarResource> = {}): CalendarResource {
    return {
      id: 'room-a',
      title: '会議室A',
      color: '#ff0000',
      parentId: 'building',
      extendedProps,
      ...overrides,
    };
  }

  it('同じ参照のリソースは等しい（null 同士も等しい）', () => {
    const resource = makeResource();
    expect(sameResourceForRender(resource, resource)).toBe(true);
    expect(sameResourceForRender(null, null)).toBe(true);
  });

  it('別オブジェクトでも全フィールドの内容が等しければ等しい', () => {
    expect(sameResourceForRender(makeResource(), makeResource())).toBe(true);
  });

  it('片方だけが null（未割り当て）なら等しくない', () => {
    expect(sameResourceForRender(makeResource(), null)).toBe(false);
    expect(sameResourceForRender(null, makeResource())).toBe(false);
  });

  const differingFields: readonly (readonly [string, Partial<CalendarResource>])[] = [
    ['id', { id: 'room-b' }],
    ['title', { title: '会議室B' }],
    ['color', { color: '#00ff00' }],
    ['parentId', { parentId: 'annex' }],
    ['extendedProps', { extendedProps: { floor: 3 } }],
  ];

  it.each(differingFields)('%s だけが異なるリソースは等しくない', (_name, patch) => {
    expect(sameResourceForRender(makeResource(), makeResource(patch))).toBe(false);
  });

  it('片方にだけフィールドがあるリソースは等しくない', () => {
    const base: CalendarResource = { id: 'room-a', title: '会議室A' };
    expect(sameResourceForRender(base, { ...base, parentId: 'building' })).toBe(false);
    expect(sameResourceForRender({ ...base, parentId: 'building' }, base)).toBe(false);
  });
});
