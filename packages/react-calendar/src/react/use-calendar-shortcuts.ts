/**
 * @packageDocumentation
 * キーボードショートカット（Google カレンダー準拠）。
 *
 * - `M` / `W` / `D` / `A` — 月 / 週 / 日 / リスト表示に切り替え
 * - `Y` / `Q` / `R` / `L` — 年 / 複数月 / リソース / タイムライン表示に切り替え
 *   （いずれも `views` で有効化した場合のみ。既定は無効）
 * - `T` — 今日へ移動
 * - `J` / `N` — 次の期間、`K` / `P` — 前の期間
 * - `C` — 予定の作成（`onCreate` コールバック）
 *
 * 入力欄（input / textarea / select / contentEditable）にフォーカスがある間は無効。
 */

import { useEffect, useRef } from 'react';
import { shortcutForKey } from '../core/interaction';
import type { CalendarViewType } from '../core/types';
import type { UseCalendarResult } from './types';

/**
 * ビュー切替ショートカットの既定の対象ビュー。
 * 既存 4 ビューのみ（新ビューのキーは opt-in。`Toolbar` の `views` 既定と同じ方針）。
 */
const DEFAULT_SHORTCUT_VIEWS: readonly CalendarViewType[] = ['month', 'week', 'day', 'list'];

/**
 * `contenteditable` 属性を持つ要素かどうかを判定するセレクタ。
 * 値が `"false"` の場合は編集不可を表すため除外する
 * （`contenteditable=""` は仕様上 `"true"` と同義）。
 *
 * `contenteditable` は HTML の enumerated attribute であり値の大文字小文字を
 * 区別しないため、属性セレクタの `i` フラグ（大文字小文字を無視して比較する）
 * を付けて `"FALSE"` / `"False"` なども編集不可として正しく除外する。
 */
const CONTENT_EDITABLE_SELECTOR = '[contenteditable]:not([contenteditable="false" i])';

/**
 * キーボードイベントが実際に発生した要素（最も内側のターゲット）を返す。
 *
 * `document` のリスナーから見た `event.target` は、Shadow DOM の内側で発生した
 * イベントではホスト要素に置き換わる。`composedPath()` の先頭を使うことで、
 * Web Components 製の入力部品の内側の `input` や、Shadow DOM 内に描画された
 * カレンダーの要素を取得する（closed な shadow root の内側は取得できず、
 * ホスト要素が返る）。
 *
 * @param event - `document` で受け取ったキーボードイベント
 * @returns 最も内側のターゲット。取得できなければ `event.target`
 */
export function keyboardEventTarget(event: KeyboardEvent): EventTarget | null {
  const innermost = event.composedPath()[0];
  return innermost ?? event.target;
}

/**
 * キーボードショートカットを無視すべきイベントかどうかを判定する。
 *
 * - 最も内側のターゲットが `Element` でない場合（例: `document` 自体がターゲット）
 * - 最も内側のターゲットが `input` / `textarea` / `select` 要素
 * - ターゲットが `contentEditable` 要素の内側にある（Shadow DOM の境界をまたぐ祖先も含む）
 *
 * `useCalendarHistory` / `useCalendarClipboard` の keyboardShortcuts など、他の
 * キーボードショートカット系フックからも同じ判定を再利用できるよう export している。
 *
 * @param event - `document` で受け取ったキーボードイベント
 * @returns 無視すべきなら `true`
 */
export function isIgnoredKeyboardEvent(event: KeyboardEvent): boolean {
  const target = keyboardEventTarget(event);
  if (!(target instanceof Element)) {
    return true;
  }
  const tagName = target.tagName;
  if (tagName === 'INPUT' || tagName === 'TEXTAREA' || tagName === 'SELECT') {
    return true;
  }
  // `closest` は shadow root を越えないため、伝播経路上の要素を順に調べる
  return event
    .composedPath()
    .some((node) => node instanceof Element && node.matches(CONTENT_EDITABLE_SELECTOR));
}

/**
 * キーボードショートカットを有効にするフック。
 *
 * `document` に `keydown` リスナーを登録し、アンマウント時に解除する。
 *
 * @param params.calendar - `useCalendar` の戻り値
 * @param params.enabled - 一時的に無効化する場合は `false`。既定は `true`
 * @param params.onCreate - `C` キーが押されたときに呼ばれる（作成 UI の起点）。
 *   省略時は何もしない
 * @param params.views - ビュー切替キーを有効にするビューの一覧。
 *   既定は `['month', 'week', 'day', 'list']`。
 *   新ビューのキー（`Y` / `Q` / `R` / `L`）を使う場合はここに含める
 *   （`Toolbar` の `views` と同じ opt-in）
 *
 * @example
 * ```tsx
 * function App() {
 *   const calendar = useCalendar();
 *   useCalendarShortcuts({ calendar, onCreate: () => setCreateDialogOpen(true) });
 *   return <CalendarProvider value={calendar}><CalendarView /></CalendarProvider>;
 * }
 * ```
 */
export function useCalendarShortcuts(params: {
  calendar: UseCalendarResult;
  enabled?: boolean;
  onCreate?: () => void;
  views?: readonly CalendarViewType[];
}): void {
  const { calendar, enabled = true, onCreate, views } = params;
  const { api } = calendar;

  // onCreate / views はホスト側で毎レンダー新規参照になりがち（JSDoc の例もインライン
  // 関数）なため、ref 経由で最新値を参照し、エフェクトの依存には含めない
  // （use-calendar.ts の onEventsChangeRef と同じパターン）。これにより、これらの
  // 参照が変わるだけでは document の keydown リスナーが再登録されない。
  const onCreateRef = useRef(onCreate);
  onCreateRef.current = onCreate;
  const viewsRef = useRef(views);
  viewsRef.current = views;

  useEffect(() => {
    if (!enabled) {
      return undefined;
    }

    function handleKeyDown(event: KeyboardEvent): void {
      if (event.defaultPrevented || isIgnoredKeyboardEvent(event)) {
        return;
      }
      const shortcut = shortcutForKey(event.key, {
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        altKey: event.altKey,
      });
      if (shortcut === null) {
        return;
      }
      // 対象外ビューへの切替キーは「ショートカットなし」として扱う
      // （preventDefault もしない。既定では新ビューのキーが無効になる）
      if (
        shortcut.type === 'view' &&
        !(viewsRef.current ?? DEFAULT_SHORTCUT_VIEWS).includes(shortcut.view)
      ) {
        return;
      }
      event.preventDefault();
      switch (shortcut.type) {
        case 'view':
          api.setView(shortcut.view);
          break;
        case 'today':
          api.today();
          break;
        case 'next':
          api.next();
          break;
        case 'prev':
          api.prev();
          break;
        case 'create':
          onCreateRef.current?.();
          break;
      }
    }

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [api, enabled]);
}
