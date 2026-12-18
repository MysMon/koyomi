/**
 * @packageDocumentation
 * フォーカスがどの要素にもない状態かの判定。
 *
 * フォーカスを持っていた要素が DOM から取り除かれると、ブラウザはフォーカスを `body` へ戻す。
 * 要素の作り直しで失われたフォーカスを復元する処理（予定を動かした後の
 * `createMovedOccurrenceFocusController`、仮想化ビューの pinned への切り替え）は、
 * この状態のときだけ復元し、利用者が別の要素へ移したフォーカスを奪わないようにする。
 *
 * 非公開モジュール（`index.ts` から re-export しない）。
 */

/**
 * フォーカスがどの要素にもない状態（`document.activeElement` が `body` または `null`）かを返す。
 *
 * @returns フォーカスがどの要素にもなければ `true`
 * @example
 * ```ts
 * if (isFocusLost()) {
 *   element.focus({ preventScroll: true });
 * }
 * ```
 */
export function isFocusLost(): boolean {
  const active = document.activeElement;
  return active === null || active === document.body;
}
