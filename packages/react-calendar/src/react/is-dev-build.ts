/**
 * @packageDocumentation
 * 開発ビルド判定。
 *
 * `process.env.NODE_ENV` をそのままの形で参照する。利用側のバンドラ（Vite・webpack・
 * esbuild 等）はこの式を文字列リテラルへ静的に置換するため、本番バンドルでは
 * `process` グローバルのないブラウザでも本番と判定でき、開発向けの警告は
 * 到達不能コードとして除去できる。
 *
 * 非公開モジュール（`index.ts` から re-export しない）。
 */

/**
 * 実行環境が提供しうる `process` グローバルのうち、このモジュールが読む部分の型。
 * バンドラなしのブラウザ実行では束縛自体が存在せず、参照すると `ReferenceError` になる。
 */
declare const process: { env: { NODE_ENV?: string } };

/**
 * 開発ビルドかどうかを返す。`process.env.NODE_ENV !== 'production'` なら開発扱い。
 *
 * `process` が存在しない・不正な形の環境（バンドラなしのブラウザ実行など）では
 * 参照時の例外を捕捉して `true`（開発扱い）を返す。
 *
 * @returns 開発ビルドなら `true`
 */
export function isDevBuild(): boolean {
  try {
    return process.env.NODE_ENV !== 'production';
  } catch {
    return true;
  }
}
