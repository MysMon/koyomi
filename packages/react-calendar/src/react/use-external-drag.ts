/**
 * @packageDocumentation
 * カレンダー外部の DOM 要素からのドラッグ受け入れ（FullCalendar の
 * `Draggable` 相当）。
 *
 * 外部要素（サイドバーの予定テンプレートなど）に `pointerdown` を起点とする
 * ドラッグセッションを開始し、カレンダー上のドロップ先を日時・（リソース/
 * タイムラインビューでは）リソースへ解決する。プレビュー表示は既存の仕組み
 * （`api.setDragPreview` / 各ビューの内部ドラッグフックが読む
 * `state.dragPreview`）をそのまま再利用する（リストビューはドロップ先の
 * 解決のみでハイライト表示はない）。カレンダー本体の DOM
 * （`data-koyomi-*` 属性）を `document.elementFromPoint` でヒットテストする
 * ため、対応ビューが実際に描画されている必要がある。ヒットテストの候補は
 * {@link UseExternalDragParams.containerRef} が指す要素の内側に限定する。
 * これにより、同じビュー種別のカレンダーがページ上に複数存在していても、
 * ドラッグ元とは別のカレンダーの DOM 上へのドロップを誤って受理しない。
 *
 * イベントの作成自体はこのフックの責務ではない（ヘッドレス原則）。
 * ドロップが確定すると {@link UseExternalDragParams.onExternalDrop} を呼ぶだけで、
 * `calendar.api.createEvent` を呼ぶかどうかはアプリ側に委ねる。
 *
 * 月ビューのイベント帯・終日行のイベントなど、セルの「上に重ねて」描画される
 * オーバーレイ要素はセル自体の兄弟要素であり祖先ではないため、ポインタ直下の
 * 最前面要素だけを見る `closest()` では既存イベントの上にドロップされたときに
 * セルへたどり着けない。これを避けるため、重なり順で複数要素を返す
 * `document.elementsFromPoint`（手前から奥へ）を使い、セルに到達するまで候補を
 * 順に見る（{@link resolveExternalDrop} 参照）。
 *
 * 対応ビュー: 月・週/日（時間グリッド本体＋終日行）・リスト（日セクション）・
 * 複数月（日セル）・リソース・タイムライン。年ビューは対象外
 * （ドロップ先が解決できず常にキャンセル扱いになる）。
 *
 * Escape キー・`pointercancel`、およびドロップ先が解決できなかった場合は
 * 既存のドラッグ系フックと同じ流儀でコールバックを発火させずに中断する。
 *
 * タイムラインビューの横位置は画面上の見た目どおりに時刻へ対応させる（書字方向が RTL の
 * ときは行の右端が表示範囲の開始）。ドラッグ中にカレンダーがスクロールした場合は、
 * ポインタが止まっていても最後のポインタ位置からドロップ先を解決し直す。主ポインタでない
 * `pointerdown`（マルチタッチの 2 本目以降の指）ではドラッグを始めず、進行中のドラッグは
 * 自分を始めたポインタのイベントだけを受け取る。
 */

import type { PointerEvent as ReactPointerEvent, RefObject } from 'react';
import { useEffect, useRef, useState } from 'react';
import { isDragCandidateValid, resolveConstraintRules } from '../core/constraints';
import { timeAtGridPosition, timeAtTimelineOffset } from '../core/interaction';
import { addDaysInZone, addMinutesInZone, dateFromKey } from '../core/timezone';
import type { DateRange, TimeZoneId } from '../core/types';
import { resourceIdFromLaneKey } from '../core/views/lane-key';
import {
  attachDragSessionListeners,
  collectOverlapBlockersInRange,
  createDragPreviewWriter,
  createOverlapBlockerCache,
  isNonPrimaryPointer,
  pointerIdOf,
  slotTimeRangeMinutes,
} from './drag-common';
import type { UseCalendarResult } from './types';
import { isRtl } from './use-grid-navigation';

/** 1 日の分（24:00 = 1440 分）。 */
const MINUTES_PER_DAY = 1440;

/**
 * ドロップ確定・プレビュー更新時に渡す情報。
 *
 * @typeParam TPayload - {@link useExternalDrag} の呼び出し側が
 *   `getDraggableProps` に渡す任意のペイロードの型
 */
export interface ExternalDropInfo<TPayload> {
  /** ドロップ位置から解決された日時範囲（`end` は排他的）。 */
  range: DateRange;
  /** 終日枠（月ビューのセル・終日行）へのドロップかどうか。 */
  allDay: boolean;
  /**
   * ドロップ先レーンのリソース ID。リソース/タイムラインビューへの
   * ドロップ時のみ設定される（`null` は未割り当てレーン）。
   * それ以外のビューでは省略される。
   */
  resourceId?: string | null;
  /** {@link useExternalDrag} の `getDraggableProps` に渡した任意のペイロード。 */
  payload: TPayload;
}

/**
 * {@link useExternalDrag} のパラメータ。
 *
 * @typeParam TPayload - ドラッグ対象ごとに紐づける任意のペイロードの型
 */
export interface UseExternalDragParams<TPayload> {
  /** `useCalendar` の戻り値。 */
  calendar: UseCalendarResult;
  /**
   * このカレンダーインスタンスが描画される DOM のルート要素（`CalendarProvider`
   * を囲む `div` など）への ref。ドロップ先のヒットテスト（{@link resolveExternalDrop}）
   * は、この要素の内側にある `data-koyomi-*` 要素のみを候補にする。
   *
   * ページ上に同じビュー種別のカレンダーが複数存在する場合、これを指定しないと
   * ドラッグ元とは別のカレンダーの DOM 上へのドロップを誤って受理してしまう
   * （`document.elementsFromPoint` はカレンダーの区別なくヒットするため）。
   * `current` が `null` の間（マウント前など）はヒットテストを行わずキャンセル
   * 扱いにする。
   */
  containerRef: RefObject<HTMLElement | null>;
  /**
   * カレンダー上へのドロップが確定したときに呼ばれる。
   * イベントの作成自体はここで行わず、呼び出し側（アプリ）に委ねる。
   */
  onExternalDrop: (info: ExternalDropInfo<TPayload>) => void;
  /**
   * `onExternalDrop` が例外を投げた場合に呼ばれる。
   * 省略時は `console.error` に出力する。
   */
  onError?: (error: unknown) => void;
}

/** 外部要素（ドラッグ元）に付与する props。 */
export interface ExternalDraggableProps {
  /** ドラッグを開始する（主ボタン以外と、主ポインタでない指は無視する）。 */
  onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
}

/** {@link useExternalDrag} が返すハンドラ集。 */
export interface ExternalDragHandlers<TPayload> {
  /**
   * 外部要素に付与する props を返す。
   * @param payload - ドロップ確定時に {@link ExternalDropInfo.payload} として渡す任意のデータ
   */
  getDraggableProps(payload: TPayload): ExternalDraggableProps;
  /** 外部ドラッグが進行中か。 */
  isDragging: boolean;
}

/** ドロップ先の解決結果（内部用）。 */
interface ExternalDropResolution {
  /** 解決された日時範囲。 */
  range: DateRange;
  /** 終日としての解決か。 */
  allDay: boolean;
  /**
   * 解決されたリソース ID。リソース/タイムラインビューでの解決時のみ設定する
   * （`resourceId` キー自体を持たない場合は既存ビューとして扱う）。
   */
  resourceId?: string | null;
}

// 列/行キー（ResourceColumn.key / TimelineRow.key）のデコードは、エンコーダと
// 対で管理される core/views/lane-key.ts の resourceIdFromLaneKey を使う
// （リテラルの直書き再実装は形式変更時に静かに壊れるため禁止）

/**
 * タイムラインの行要素の書字方向が RTL かを返す関数。算出スタイルの読み取りは
 * pointermove のたびに行うには重いため、呼び出し側（ドラッグセッション）が 1 回だけ
 * 読んだ結果を返すものを渡す。
 */
type TimelineRowDirectionReader = (row: Element) => boolean;

/** 矩形内での座標の割合（0〜1）を求める。矩形のサイズが 0 以下なら 0（0 除算防止）。 */
function fractionAlong(start: number, size: number, pointer: number): number {
  if (size <= 0) {
    return 0;
  }
  return (pointer - start) / size;
}

/**
 * ポインタ位置（`clientX`/`clientY`）の直下にある要素を、描画上の重なり順
 * （手前 → 奥）で列挙する。
 *
 * `document.elementsFromPoint` が使える環境ではそれをそのまま使う。使えない
 * 環境（旧ブラウザ等）では `document.elementFromPoint` の単一要素にフォール
 * バックする。カレンダー本体は月ビューのイベント帯・終日行のイベントなど、
 * セルの「上に重ねて」描画される要素（セルの兄弟要素）を持つため、直下の
 * 最前面要素 1 つだけでは目的のセルへ `closest()` でたどり着けないことがある。
 * 重なり順で複数候補を見ることで、それらの背後にあるセル自体にも到達できる
 * ようにする。
 *
 * @param clientX - ビューポート基準の X 座標
 * @param clientY - ビューポート基準の Y 座標
 * @returns 手前から奥への要素の配列（該当なしは空配列）
 */
function elementsAtPoint(clientX: number, clientY: number): readonly Element[] {
  if (typeof document.elementsFromPoint === 'function') {
    return document.elementsFromPoint(clientX, clientY);
  }
  if (typeof document.elementFromPoint === 'function') {
    const element = document.elementFromPoint(clientX, clientY);
    return element === null ? [] : [element];
  }
  return [];
}

/**
 * 候補要素（手前から奥の順）から `selector` にマッチするセルを解決する。
 *
 * まず「候補自身がセルにマッチするもの」を優先する。イベントの帯は DOM 上は
 * 開始日の gridcell の子として描画される（ARIA 上の所有関係の要請）ため、
 * 最前面要素（帯）から `closest()` で辿ると、ポインタが帯の何日目にあっても
 * 常に開始日のセルへ解決してしまう。`elementsFromPoint` の列挙にはポインタ
 * 直下のセル自身も含まれるので、自身マッチを優先すれば正しい日へ解決できる。
 *
 * どの候補も自身はマッチしない場合のみ、祖先を辿るフォールバックを行う
 * （セル内の日番号ボタン等だけがヒットする構成や、単一要素の
 * `elementFromPoint` しか使えない環境向け。この場合は候補がセルの子孫で
 * あることが前提なので `closest()` で正しいセルに到達できる）。
 *
 * @param elements - {@link elementsAtPoint} が返す候補（手前から奥の順）
 * @param selector - 探すセルの CSS セレクタ（`data-koyomi` 属性セレクタ）
 * @returns 解決された `HTMLElement`。どの候補からも解決できなければ `null`
 */
function closestAmong(elements: readonly Element[], selector: string): HTMLElement | null {
  for (const element of elements) {
    if (element instanceof HTMLElement && element.matches(selector)) {
      return element;
    }
  }
  for (const element of elements) {
    const match = element.closest(selector);
    if (match instanceof HTMLElement) {
      return match;
    }
  }
  return null;
}

/**
 * 日単位のセル/セクション要素から終日 1 日分の範囲を解決する共通処理。
 * `selector` にマッチし `data-koyomi-date` を持つ要素が見つからなければ `null`。
 */
function resolveDayDrop(
  elements: readonly Element[],
  selector: string,
  timeZone: TimeZoneId,
): ExternalDropResolution | null {
  const cell = closestAmong(elements, selector);
  if (cell === null) {
    return null;
  }
  const dateKey = cell.getAttribute('data-koyomi-date');
  if (dateKey === null) {
    return null;
  }
  const start = dateFromKey(dateKey, timeZone);
  return { range: { start, end: addDaysInZone(start, 1, timeZone) }, allDay: true };
}

/**
 * 月ビュー・複数月ビューでの解決（日セル → 終日 1 日分の範囲）。
 * 対象セルが見つからなければ `null`。複数月ビューの日セルは月ビューと同じ
 * `month-day`（`data-koyomi-date` 付き）のため共通で解決できる（複数月ビューの
 * 前後月の日付は `data-koyomi-date` を持たないため解決対象にならない）。
 */
function resolveMonthDrop(
  elements: readonly Element[],
  timeZone: TimeZoneId,
): ExternalDropResolution | null {
  return resolveDayDrop(elements, '[data-koyomi="month-day"]', timeZone);
}

/**
 * リストビューでの解決（日セクション → 終日 1 日分の範囲）。
 * リストビューは予定がある日だけを日セクション（`list-day`）として描画するため、
 * ドロップを受け付けるのもその日セクションの上に限られる（予定のない日の領域では
 * ドロップ先が解決できずキャンセル扱いになる）。
 */
function resolveListDrop(
  elements: readonly Element[],
  timeZone: TimeZoneId,
): ExternalDropResolution | null {
  return resolveDayDrop(elements, '[data-koyomi="list-day"]', timeZone);
}

/**
 * 列内の縦位置を時刻へ変換するドロップ先解決（週/日ビュー・リソースビュー）に共通の文脈。
 * `rangeStartMinutes` / `rangeEndMinutes` は表示時間帯（`slotMinTime` / `slotMaxTime`）で、
 * 列の高さ全体をこの範囲に対応づける（内部ドラッグのポインタ操作と同じ対応）。
 */
interface GridDropContext {
  timeZone: TimeZoneId;
  snap: number;
  defaultEventMinutes: number;
  rangeStartMinutes: number;
  rangeEndMinutes: number;
}

/**
 * 週/日ビュー（時間グリッド）での解決。
 * 終日行のセル（`allday-cell`）なら終日 1 日分の範囲、時間グリッドの日列
 * （`timegrid-day`）ならポインタの縦位置から算出した時間指定の範囲を返す。
 * 縦位置は表示時間帯（`slotMinTime`〜`slotMaxTime`）に対応づけ、開始時刻は
 * その範囲内のスナップ位置にクランプする。どちらにも該当しなければ `null`。
 */
function resolveTimeGridDrop(
  elements: readonly Element[],
  clientY: number,
  context: GridDropContext,
): ExternalDropResolution | null {
  const { timeZone, snap, defaultEventMinutes, rangeStartMinutes, rangeEndMinutes } = context;
  const alldayCell = closestAmong(elements, '[data-koyomi="allday-cell"]');
  if (alldayCell !== null) {
    const dateKey = alldayCell.getAttribute('data-koyomi-date');
    if (dateKey === null) {
      return null;
    }
    const start = dateFromKey(dateKey, timeZone);
    return { range: { start, end: addDaysInZone(start, 1, timeZone) }, allDay: true };
  }
  const dayColumn = closestAmong(elements, '[data-koyomi="timegrid-day"]');
  if (dayColumn === null) {
    return null;
  }
  const dateKey = dayColumn.getAttribute('data-koyomi-date');
  if (dateKey === null) {
    return null;
  }
  const day = dateFromKey(dateKey, timeZone);
  const rect = dayColumn.getBoundingClientRect();
  const start = timeAtGridPosition({
    day,
    fractionY: fractionAlong(rect.top, rect.height, clientY),
    timeZone,
    snap,
    rangeStartMinutes,
    rangeEndMinutes,
  });
  return {
    range: { start, end: addMinutesInZone(start, defaultEventMinutes, timeZone) },
    allDay: false,
  };
}

/**
 * リソースビューでの解決。
 * 終日行のセル（`resource-allday-cell`）なら終日 1 日分の範囲＋リソース ID、
 * 列（`resource-column`）ならポインタの縦位置から算出した時間指定の範囲＋
 * リソース ID を返す（縦位置と時刻の対応は {@link resolveTimeGridDrop} と同じく
 * 表示時間帯に従う）。どちらにも該当しなければ `null`。
 *
 * 対象の日は要素の `data-koyomi-date`（列の日付キー。複数日表示で列ごとに異なる）
 * から求め、属性が無い場合は表示範囲の先頭日（`context.day`）にフォールバックする。
 */
function resolveResourceDrop(
  elements: readonly Element[],
  clientY: number,
  context: GridDropContext & { day: Date },
): ExternalDropResolution | null {
  const { timeZone, snap, defaultEventMinutes, rangeStartMinutes, rangeEndMinutes, day } = context;
  /** 要素の `data-koyomi-date` から列の日を求める（無ければ先頭日）。 */
  function columnDay(element: Element): Date {
    const dateKey = element.getAttribute('data-koyomi-date');
    return dateKey === null ? day : dateFromKey(dateKey, timeZone);
  }
  const alldayCell = closestAmong(elements, '[data-koyomi="resource-allday-cell"]');
  if (alldayCell !== null) {
    const resourceId = resourceIdFromLaneKey(alldayCell.getAttribute('data-koyomi-resource'));
    const cellDay = columnDay(alldayCell);
    return {
      range: { start: cellDay, end: addDaysInZone(cellDay, 1, timeZone) },
      allDay: true,
      resourceId,
    };
  }
  const column = closestAmong(elements, '[data-koyomi="resource-column"]');
  if (column === null) {
    return null;
  }
  const resourceId = resourceIdFromLaneKey(column.getAttribute('data-koyomi-resource'));
  const rect = column.getBoundingClientRect();
  const start = timeAtGridPosition({
    day: columnDay(column),
    fractionY: fractionAlong(rect.top, rect.height, clientY),
    timeZone,
    snap,
    rangeStartMinutes,
    rangeEndMinutes,
  });
  return {
    range: { start, end: addMinutesInZone(start, defaultEventMinutes, timeZone) },
    allDay: false,
    resourceId,
  };
}

/**
 * タイムラインビューでの解決。
 * 行（`timeline-row`）ならポインタの横位置（表示分）から算出した時間指定の
 * 範囲＋リソース ID を返す。行が見つからない・表示日が 1 日もなければ `null`。
 * タイムラインには月/週日ビューのような別枠の終日領域がないため、常に
 * 時間指定（`allDay: false`）として解決する。
 *
 * 横位置は画面上の見た目どおりに対応させる。行の書字方向が RTL のときは時間軸が右から左へ
 * 進む（表示範囲の開始が行の右端）ため、右端からの距離を使う。
 */
function resolveTimelineDrop(
  elements: readonly Element[],
  clientX: number,
  context: {
    timeZone: TimeZoneId;
    snap: number;
    defaultEventMinutes: number;
    days: readonly Date[];
    isRowRtl: TimelineRowDirectionReader;
  },
): ExternalDropResolution | null {
  const { timeZone, snap, defaultEventMinutes, days, isRowRtl } = context;
  if (days.length === 0) {
    return null;
  }
  const row = closestAmong(elements, '[data-koyomi="timeline-row"]');
  if (row === null) {
    return null;
  }
  const resourceId = resourceIdFromLaneKey(row.getAttribute('data-koyomi-resource'));
  const rect = row.getBoundingClientRect();
  const fraction = isRowRtl(row)
    ? fractionAlong(0, rect.width, rect.right - clientX)
    : fractionAlong(rect.left, rect.width, clientX);
  const displayMinutes = fraction * days.length * MINUTES_PER_DAY;
  const start = timeAtTimelineOffset({ days, displayMinutes, timeZone, snap });
  return {
    range: { start, end: addMinutesInZone(start, defaultEventMinutes, timeZone) },
    allDay: false,
    resourceId,
  };
}

/**
 * ポインタ位置の直下の要素（{@link elementsAtPoint}）のうち、`container` の
 * 内側にあるものだけを、重なり順（手前から奥）を保ったまま返す。
 *
 * `document.elementsFromPoint` はカレンダーの区別なくページ全体の要素を返す
 * ため、ページ上に同じビュー種別のカレンダーが複数存在する場合、フィルタなしでは
 * 別カレンダーの `data-koyomi-*` 要素にヒットしてしまう。`container`（そのカレンダー
 * インスタンスの DOM ルート）の子孫でない要素をここで除外することで、以降の
 * `closestAmong` によるセレクタ探索が他カレンダーの要素まで `closest()` で
 * 遡ってしまうことも防ぐ。
 *
 * @param elements - {@link elementsAtPoint} が返す候補（手前から奥の順）
 * @param container - ヒットテストの対象とするカレンダーインスタンスの DOM ルート
 * @returns `container` 自身または `container` の子孫のみに絞った要素列（順序は維持）
 */
function elementsWithinContainer(
  elements: readonly Element[],
  container: HTMLElement,
): readonly Element[] {
  return elements.filter((element) => container.contains(element));
}

/**
 * ポインタ位置の直下の要素（{@link elementsAtPoint}）から、現在のビューに
 * 応じたドロップ先（日時範囲・終日か・リソース ID）を解決する。
 * `document.elementFromPoint` / `elementsFromPoint` のいずれも使えない環境、
 * 対応ビューでない場合（年ビュー等）、`container` の内側に
 * 対応する要素が見つからない場合は `null`。
 *
 * @param container - ヒットテストの対象を限定するカレンダーインスタンスの DOM
 *   ルート（{@link UseExternalDragParams.containerRef} の `current`）。これの
 *   子孫でない要素（他カレンダーの DOM 等）はヒットテストの候補から除外する
 * @param isTimelineRowRtl - タイムラインの行の書字方向が RTL かを返す関数
 *   （タイムラインビューでの解決でのみ使う）
 */
function resolveExternalDrop(
  clientX: number,
  clientY: number,
  calendar: UseCalendarResult,
  container: HTMLElement,
  isTimelineRowRtl: TimelineRowDirectionReader,
): ExternalDropResolution | null {
  const elements = elementsWithinContainer(elementsAtPoint(clientX, clientY), container);
  if (elements.length === 0) {
    return null;
  }
  const { state, viewModel } = calendar;
  const { timeZone, options } = state;
  const context = {
    timeZone,
    snap: options.snapMinutes,
    defaultEventMinutes: options.defaultEventMinutes,
  };
  const gridContext: GridDropContext = { ...context, ...slotTimeRangeMinutes(options) };
  switch (viewModel.type) {
    case 'month':
    case 'multiMonth':
      return resolveMonthDrop(elements, timeZone);
    case 'list':
      return resolveListDrop(elements, timeZone);
    case 'timeGrid':
      return resolveTimeGridDrop(elements, clientY, gridContext);
    case 'resource':
      return resolveResourceDrop(elements, clientY, { ...gridContext, day: viewModel.date });
    case 'timeline':
      return resolveTimelineDrop(elements, clientX, {
        ...context,
        days: viewModel.days.map((day) => day.date),
        isRowRtl: isTimelineRowRtl,
      });
    default:
      return null;
  }
}

/**
 * カレンダー外部の DOM 要素からのドラッグを受け入れるフック。
 *
 * `getDraggableProps(payload)` が返す props を外部要素（サイドバーの予定
 * テンプレートなど）にスプレッドすると、その要素からの `pointerdown` で
 * ドラッグセッションが始まる。ドラッグ中はポインタ直下のカレンダー要素から
 * ドロップ先を解決し、既存のプレビュー機構（`api.setDragPreview`）でカレンダー
 * 上にハイライト表示する（リストビューはドロップ先の解決のみで、ハイライト
 * 表示はない）。`pointerup` でドロップ先が解決できれば
 * `onExternalDrop` を呼ぶ（`payload` はドロップ確定時にそのまま渡される）。
 *
 * Escape キー・`pointercancel`、およびドロップ先が解決できなかった場合は
 * `onExternalDrop` を呼ばずに中断する（他のドラッグ系フックと同じ流儀）。
 *
 * @param params.calendar - `useCalendar` の戻り値
 * @param params.containerRef - このカレンダーインスタンスの DOM ルートへの ref。
 *   ドロップ先のヒットテストをこの要素の内側に限定する（他カレンダーへの誤ヒット防止）
 * @param params.onExternalDrop - ドロップ確定時に呼ばれるコールバック
 * @param params.onError - `onExternalDrop` が例外を投げた場合のハンドラ（省略時は console.error）
 * @example
 * ```tsx
 * const calendar = useCalendar({ initialView: 'week' });
 * const containerRef = useRef<HTMLDivElement>(null);
 * const externalDrag = useExternalDrag({
 *   calendar,
 *   containerRef,
 *   onExternalDrop: ({ range, allDay, payload }) => {
 *     calendar.api.createEvent({ title: payload.title, start: range.start, end: range.end, allDay });
 *   },
 * });
 * return (
 *   <div>
 *     <div {...externalDrag.getDraggableProps({ title: '外部の予定' })}>外部の予定</div>
 *     <div ref={containerRef}>
 *       <CalendarProvider value={calendar}><TimeGridView /></CalendarProvider>
 *     </div>
 *   </div>
 * );
 * ```
 */
export function useExternalDrag<TPayload>(
  params: UseExternalDragParams<TPayload>,
): ExternalDragHandlers<TPayload> {
  const paramsRef = useRef(params);
  paramsRef.current = params;

  /**
   * 進行中のドラッグセッションの後始末関数（非ドラッグ中は `null`）。document リスナーを
   * 解除し、そのセッションが設定したプレビューを消す。
   */
  const cleanupRef = useRef<(() => void) | null>(null);
  /** {@link collectOverlapBlockersInRange} の展開結果キャッシュ（本フック内で使い回す）。 */
  const overlapCacheRef = useRef(createOverlapBlockerCache());
  const [isDragging, setIsDragging] = useState(false);

  // アンマウント時に進行中のセッションがあれば document リスナーを確実に解除し、その
  // セッションのプレビューをストアに残さない（ストアはこのフックより長く生きるため、
  // 残すとカレンダー上にハイライトが表示されたままになる）。
  useEffect(() => {
    return () => {
      cleanupRef.current?.();
      cleanupRef.current = null;
    };
  }, []);

  /** 例外を `onError`（なければ console.error）へ報告する。 */
  function reportError(error: unknown): void {
    const onError = paramsRef.current.onError;
    if (onError) {
      onError(error);
      return;
    }
    // biome-ignore lint/suspicious/noConsole: onError 未指定時の既定動作
    console.error(error);
  }

  /**
   * ドロップ先の解決結果が宣言的制約に違反していないかを判定する。
   * 外部ドラッグ・新規作成にはイベント個別のオーバーライドが存在しないため、
   * `options.eventOverlap` / `options.eventConstraint` のみを使う（`excludeKey` も常に `null`）。
   */
  function isResolutionValid(resolution: ExternalDropResolution): boolean {
    const { state, api } = paramsRef.current.calendar;
    const blockers = collectOverlapBlockersInRange(
      api,
      overlapCacheRef.current,
      resolution.range,
      state.options.eventOverlap,
      resolution.resourceId !== undefined
        ? { resources: state.resources, laneId: resolution.resourceId }
        : undefined,
    );
    return isDragCandidateValid({
      range: resolution.range,
      allDay: resolution.allDay,
      excludeKey: null,
      moverBlocksOverlap: state.options.eventOverlap === false,
      blockers,
      constraintRules: resolveConstraintRules(
        state.options.eventConstraint,
        state.options.businessHours,
      ),
      timeZone: state.timeZone,
    });
  }

  /**
   * ドラッグセッションを開始する。document に pointermove / pointerup /
   * pointercancel / keydown（Escape）/ scroll のリスナーを登録し、pointermove ごとに
   * ドロップ先を再解決してプレビューを更新、pointerup で確定、Escape または
   * pointercancel でキャンセルする（{@link resolveExternalDrop} 参照）。ドラッグ中の
   * スクロールでは、最後のポインタ位置からドロップ先を解決し直す。
   *
   * @param pointerId - セッションを始めた `pointerdown` の `pointerId`（{@link pointerIdOf}）。
   *   以降は同じポインタのイベントだけを受け取る
   */
  function startSession(payload: TPayload, pointerId: number | undefined): void {
    // 前のセッションが残っていれば（通常発生しないが）先に後始末する。
    cleanupRef.current?.();
    /** このセッション専用のプレビューの書き込み口（設定も解除もこれを経由する）。 */
    const preview = createDragPreviewWriter(paramsRef.current.calendar.api);

    /** ドラッグを中断してプレビューを破棄する（コミットしない）。Escape / pointercancel 共通の経路。 */
    const cancelSession = (): void => {
      detachListeners();
      cleanupRef.current = null;
      setIsDragging(false);
      preview.clear();
    };

    /**
     * タイムラインの行の書字方向（RTL か）。セッション中に最初に行を解決した時点で
     * 1 回だけ読み、以降の pointermove では読み直さない。
     */
    let timelineRtl: boolean | null = null;
    const isTimelineRowRtl = (row: Element): boolean => {
      timelineRtl ??= isRtl(row);
      return timelineRtl;
    };

    /**
     * `containerRef.current` を読み、設定されていれば {@link resolveExternalDrop} で
     * ドロップ先を解決する。`current` が `null`（マウント前などで DOM ルートが
     * まだ取得できない）の間はヒットテストを行わず、常に解決不可（`null`）として
     * 扱う。
     */
    const resolveAt = (clientX: number, clientY: number): ExternalDropResolution | null => {
      const container = paramsRef.current.containerRef.current;
      if (container === null) {
        return null;
      }
      return resolveExternalDrop(
        clientX,
        clientY,
        paramsRef.current.calendar,
        container,
        isTimelineRowRtl,
      );
    };

    /** 直近の pointermove の座標。押しただけでポインタを動かしていない間は `null`。 */
    let lastPointer: { clientX: number; clientY: number } | null = null;

    /** ポインタ位置（画面座標）のドロップ先を解決し、プレビューを更新する。 */
    const applyPointer = (clientX: number, clientY: number): void => {
      const resolution = resolveAt(clientX, clientY);
      if (resolution === null) {
        // ドロップ先が解決できない位置（対応ビュー外・カレンダー外など）では
        // プレビューを表示しない。
        preview.clear();
        return;
      }
      const invalid = !isResolutionValid(resolution);
      preview.set({
        kind: 'create',
        occurrenceKey: null,
        range: resolution.range,
        allDay: resolution.allDay,
        ...(resolution.resourceId !== undefined ? { resourceId: resolution.resourceId } : {}),
        ...(invalid ? { invalid: true } : {}),
      });
    };

    // jsdom は PointerEvent 未実装のことがあるため、MouseEvent 互換の型で受け取る。
    const handlePointerMove = (nativeEvent: MouseEvent): void => {
      lastPointer = { clientX: nativeEvent.clientX, clientY: nativeEvent.clientY };
      applyPointer(nativeEvent.clientX, nativeEvent.clientY);
    };

    /**
     * ドラッグ中のスクロール（ホイール・トラックパッド・ページのスクロール）。スクロール後は
     * 同じ画面位置が別のドロップ先を指すため、最後のポインタ位置から解決し直す（解決し
     * 直さないと、離した位置から求める確定結果と表示中のプレビューが食い違う）。
     */
    const handleScroll = (): void => {
      if (lastPointer !== null) {
        applyPointer(lastPointer.clientX, lastPointer.clientY);
      }
    };

    const handlePointerUp = (nativeEvent: MouseEvent): void => {
      detachListeners();
      cleanupRef.current = null;
      setIsDragging(false);
      try {
        const resolution = resolveAt(nativeEvent.clientX, nativeEvent.clientY);
        // 宣言的制約に違反する場合は既存の「ドロップ先が解決できなかった場合」と同じ
        // 流儀でサイレントに中断する（onExternalDrop は呼ばない）。
        if (resolution !== null && isResolutionValid(resolution)) {
          paramsRef.current.onExternalDrop({
            range: resolution.range,
            allDay: resolution.allDay,
            ...(resolution.resourceId !== undefined ? { resourceId: resolution.resourceId } : {}),
            payload,
          });
        }
      } catch (error) {
        reportError(error);
      } finally {
        preview.clear();
      }
    };

    const handlePointerCancel = (): void => {
      cancelSession();
    };

    const handleKeyDown = (nativeEvent: KeyboardEvent): void => {
      if (nativeEvent.key !== 'Escape') {
        return;
      }
      cancelSession();
    };

    const detachListeners = attachDragSessionListeners(
      {
        pointermove: handlePointerMove,
        pointerup: handlePointerUp,
        pointercancel: handlePointerCancel,
        keydown: handleKeyDown,
        scroll: handleScroll,
      },
      pointerId,
    );

    cleanupRef.current = () => {
      detachListeners();
      preview.clear();
    };
    setIsDragging(true);
  }

  function getDraggableProps(payload: TPayload): ExternalDraggableProps {
    return {
      onPointerDown: (event: ReactPointerEvent<HTMLElement>) => {
        if (event.button !== 0 || isNonPrimaryPointer(event.nativeEvent)) {
          return;
        }
        event.preventDefault();
        startSession(payload, pointerIdOf(event.nativeEvent));
      },
    };
  }

  return { getDraggableProps, isDragging };
}
