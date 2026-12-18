import { describe, expect, it } from 'vitest';
import type { EventOccurrence, PositionedOccurrence } from '../../core/types';
import {
  ariaLabelText,
  sameBusinessHourSlots,
  sameEventOccurrence,
  samePositionedOccurrence,
  samePreviewSegment,
  sameResource,
  sameSlots,
} from './resource-view-parts';

describe('resource-view-parts', () => {
  it('文字列ラベルはそのまま aria-label に使い、文字列でない ReactNode は undefined（属性省略）になる', () => {
    expect(ariaLabelText('会議室')).toBe('会議室');
    expect(ariaLabelText(123)).toBeUndefined();
  });

  it('リソースの表示フィールドを比較する', () => {
    expect(sameResource(null, null)).toBe(true);
    expect(sameResource(null, { id: 'a', title: 'A' })).toBe(false);
    expect(sameResource({ id: 'a', title: 'A' }, { id: 'a', title: 'A' })).toBe(true);
    expect(sameResource({ id: 'a', title: 'A' }, { id: 'a', title: 'B' })).toBe(false);
  });

  it('リソースの parentId・extendedProps の違いも等しくないと判定する', () => {
    const extendedProps = { floor: 3 };
    expect(
      sameResource(
        { id: 'a', title: 'A', parentId: 'p1', extendedProps },
        { id: 'a', title: 'A', parentId: 'p1', extendedProps },
      ),
    ).toBe(true);
    expect(
      sameResource(
        { id: 'a', title: 'A', parentId: 'p1' },
        { id: 'a', title: 'A', parentId: 'p2' },
      ),
    ).toBe(false);
    expect(
      sameResource(
        { id: 'a', title: 'A', extendedProps },
        { id: 'a', title: 'A', extendedProps: { floor: 5 } },
      ),
    ).toBe(false);
  });

  it('時間指定アイテム・終日アイテムは、イベントのどのフィールドが異なっても等しくないと判定する', () => {
    const start = new Date('2026-07-15T01:00:00Z');
    const end = new Date('2026-07-15T02:00:00Z');
    const base: EventOccurrence = {
      key: 'e1@2026-07-15T01:00:00.000Z',
      eventId: 'e1',
      event: { id: 'e1', title: '会議', start, end, location: '会議室A' },
      start,
      end,
      allDay: false,
      isRecurring: false,
      originalStart: start,
    };
    const relocated: EventOccurrence = {
      ...base,
      event: { ...base.event, location: '会議室B' },
    };
    const recurring: EventOccurrence = { ...base, isRecurring: true };
    const positioned = (occurrence: EventOccurrence): PositionedOccurrence => ({
      occurrence,
      startMinutes: 600,
      endMinutes: 660,
      left: 0,
      width: 1,
      continuesBefore: false,
      continuesAfter: false,
    });

    expect(sameEventOccurrence(base, { ...base, event: { ...base.event } })).toBe(true);
    expect(sameEventOccurrence(base, relocated)).toBe(false);
    expect(sameEventOccurrence(base, recurring)).toBe(false);

    expect(samePositionedOccurrence(positioned(base), positioned({ ...base }))).toBe(true);
    expect(samePositionedOccurrence(positioned(base), positioned(relocated))).toBe(false);
    expect(samePositionedOccurrence(positioned(base), positioned(recurring))).toBe(false);
    expect(samePositionedOccurrence(positioned(base), { ...positioned(base), left: 0.5 })).toBe(
      false,
    );
  });

  it('スロット・営業時間・プレビューを内容で比較する', () => {
    expect(sameSlots([{ minutes: 0, label: '00:00' }], [{ minutes: 0, label: '別' }])).toBe(true);
    expect(sameSlots([{ minutes: 0, label: '00:00' }], [])).toBe(false);
    expect(
      sameBusinessHourSlots(
        [{ minutes: 60, isBusinessHours: true }],
        [{ minutes: 60, isBusinessHours: true }],
      ),
    ).toBe(true);
    expect(
      sameBusinessHourSlots(
        [{ minutes: 60, isBusinessHours: true }],
        [{ minutes: 60, isBusinessHours: false }],
      ),
    ).toBe(false);
    expect(samePreviewSegment(null, null)).toBe(true);
    expect(samePreviewSegment(null, { kind: 'create', startMinutes: 0, endMinutes: 60 })).toBe(
      false,
    );
    expect(
      samePreviewSegment(
        { kind: 'move', startMinutes: 60, endMinutes: 120 },
        { kind: 'move', startMinutes: 60, endMinutes: 120 },
      ),
    ).toBe(true);
  });
});
