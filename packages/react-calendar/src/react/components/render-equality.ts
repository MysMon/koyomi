/**
 * @packageDocumentation
 * `memo` 比較関数が共有する「描画・操作から見て同じか」の判定。
 *
 * イベントボタン・列・行の各コンポーネントは、オカレンスやリソースを
 * レンダラー（`renderEvent` / `renderEventContent` / `renderColumnHeader` など）と
 * 操作ハンドラ（クリック・ドラッグ・キーボード移動）の両方へそのまま渡す。
 * そのため「再レンダーを省略してよい」のは、それらが読み取れる内容が
 * 何ひとつ変わっていないときだけである。各ビューの比較関数はこのモジュールの
 * 判定を使い、比較するフィールドを個別に列挙しない（フィールドの追加漏れで
 * 更新前の内容が残ることを防ぐ）。
 *
 * 非公開モジュール（`index.ts` から re-export しない）。
 */

import type { CalendarEvent, CalendarResource, EventOccurrence } from '../../core/types';

/**
 * 配列の要素 1 つ分が等しいかどうかを比較する。
 * `Date` 同士は時刻で、それ以外は `Object.is` で比べる。
 */
function sameElement(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) {
    return true;
  }
  return a instanceof Date && b instanceof Date && a.getTime() === b.getTime();
}

/**
 * フィールド 1 つ分の値が等しいかどうかを比較する。
 *
 * - `Date` 同士は時刻で比べる
 * - 配列同士（`exdates` / `rdates` / `resourceIds` など）は要素ごとに比べる
 * - それ以外（プリミティブ、`extendedProps` などのオブジェクト）は `Object.is`
 *   で比べる。オブジェクトの中身までは辿らない
 */
function sameFieldValue(a: unknown, b: unknown): boolean {
  if (sameElement(a, b)) {
    return true;
  }
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
    return false;
  }
  for (let index = 0; index < a.length; index += 1) {
    const left: unknown = a[index];
    const right: unknown = b[index];
    if (!sameElement(left, right)) {
      return false;
    }
  }
  return true;
}

/**
 * 2 つのオブジェクトの自身の列挙可能なフィールドすべてが等しいかどうかを比較する
 * （値の比較は {@link sameFieldValue}）。型定義にないフィールドも対象にする。
 * 値が `undefined` のフィールドと、フィールド自体がない状態は区別しない。
 */
function sameOwnFields(a: object, b: object): boolean {
  for (const key of Object.keys(a)) {
    const left: unknown = Reflect.get(a, key);
    const right: unknown = Reflect.get(b, key);
    if (!sameFieldValue(left, right)) {
      return false;
    }
  }
  for (const key of Object.keys(b)) {
    if (Object.hasOwn(a, key)) {
      continue;
    }
    const right: unknown = Reflect.get(b, key);
    if (right !== undefined) {
      return false;
    }
  }
  return true;
}

/**
 * 2 つのイベントが、描画・操作から見て同じ内容かどうかを判定する。
 *
 * 同じ参照なら即座に `true` を返す（イベントストアは変更のないイベントの参照を
 * 保つため、通常はここで判定が終わる）。参照が異なる場合は全フィールドを浅く比較する。
 * `Date` は時刻で、配列（`exdates` / `rdates` / `resourceIds` など）は要素ごとに、
 * `extendedProps` などのオブジェクトは参照で比べる。これにより、内容が同じイベントを
 * 再取得のたびに新しいオブジェクトで渡すアプリでも、不要な再レンダーが起きない。
 *
 * @param a - 比較するイベント
 * @param b - 比較するイベント
 * @returns 全フィールドが等しければ `true`
 * @example
 * ```ts
 * const event = { id: 'e1', title: '会議', start: '2026-07-15T10:00' };
 * sameEventForRender(event, { ...event }); // true
 * sameEventForRender(event, { ...event, location: '会議室A' }); // false
 * ```
 */
export function sameEventForRender(a: CalendarEvent, b: CalendarEvent): boolean {
  return a === b || sameOwnFields(a, b);
}

/**
 * 2 つのオカレンスが、描画・操作から見て同じ内容かどうかを判定する。
 *
 * オカレンス自身のフィールド（`key` / `eventId` / `start` / `end` / `allDay` /
 * `isRecurring` / `originalStart`）と、元イベントの全フィールド
 * （{@link sameEventForRender}）を比べる。表示に使うフィールドだけでなく、
 * レンダラーやコールバックの引数として読み取れるフィールド（`location` /
 * `extendedProps` / `resourceIds` / `rrule` など）の違いも「異なる」と判定する。
 *
 * @param a - 比較するオカレンス
 * @param b - 比較するオカレンス
 * @returns 内容が等しければ `true`
 * @example
 * ```ts
 * const Button = memo(ButtonImpl, (prev, next) =>
 *   sameOccurrenceForRender(prev.occurrence, next.occurrence),
 * );
 * ```
 */
export function sameOccurrenceForRender(a: EventOccurrence, b: EventOccurrence): boolean {
  if (a === b) {
    return true;
  }
  return (
    a.key === b.key &&
    a.eventId === b.eventId &&
    a.allDay === b.allDay &&
    a.isRecurring === b.isRecurring &&
    a.start.getTime() === b.start.getTime() &&
    a.end.getTime() === b.end.getTime() &&
    a.originalStart.getTime() === b.originalStart.getTime() &&
    sameEventForRender(a.event, b.event)
  );
}

/**
 * オカレンスの配列が、描画・操作から見て同じ内容かどうかを判定する
 * （要素数と、各要素の {@link sameOccurrenceForRender}）。
 *
 * @param a - 比較する配列
 * @param b - 比較する配列
 * @returns 要素数が同じで、同じ位置の要素がすべて等しければ `true`
 * @example
 * ```ts
 * sameOccurrencesForRender(prev.column.allDayItems, next.column.allDayItems);
 * ```
 */
export function sameOccurrencesForRender(
  a: readonly EventOccurrence[],
  b: readonly EventOccurrence[],
): boolean {
  if (a === b) {
    return true;
  }
  if (a.length !== b.length) {
    return false;
  }
  return a.every((item, index) => {
    const other = b[index];
    return other !== undefined && sameOccurrenceForRender(item, other);
  });
}

/**
 * 2 つのリソース（未割り当ては `null`）が、描画・操作から見て同じ内容かどうかを判定する。
 *
 * 同じ参照（`null` 同士を含む）なら即座に `true` を返し、参照が異なる場合は
 * 全フィールド（`id` / `title` / `color` / `parentId` / `extendedProps` など）を
 * 浅く比較する。`extendedProps` は参照で比べる。
 *
 * @param a - 比較するリソース（未割り当ては `null`）
 * @param b - 比較するリソース（未割り当ては `null`）
 * @returns 内容が等しければ `true`
 * @example
 * ```ts
 * sameResourceForRender({ id: 'a', title: 'A' }, { id: 'a', title: 'A' }); // true
 * sameResourceForRender({ id: 'a', title: 'A' }, null); // false
 * ```
 */
export function sameResourceForRender(
  a: CalendarResource | null,
  b: CalendarResource | null,
): boolean {
  if (a === b) {
    return true;
  }
  if (a === null || b === null) {
    return false;
  }
  return sameOwnFields(a, b);
}
