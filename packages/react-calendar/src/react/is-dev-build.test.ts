// @vitest-environment node
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { transform } from 'esbuild';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isDevBuild } from './is-dev-build';

/**
 * ブラウザ向けバンドルでの `isDevBuild()` の結果を求める。
 *
 * バンドラと同じく `process.env.NODE_ENV` を文字列リテラルへ静的に置換したうえで、
 * `process` グローバルのない実行環境（ブラウザ相当）で評価する。
 */
async function isDevBuildInBrowserBundle(nodeEnv: string): Promise<unknown> {
  const here = dirname(fileURLToPath(import.meta.url));
  const source = readFileSync(join(here, 'is-dev-build.ts'), 'utf8');
  const { code } = await transform(source, {
    loader: 'ts',
    format: 'cjs',
    define: { 'process.env.NODE_ENV': JSON.stringify(nodeEnv) },
  });
  const moduleObject: { exports: { isDevBuild?: unknown } } = { exports: {} };
  vm.runInNewContext(code, { module: moduleObject, exports: moduleObject.exports });
  const exported = moduleObject.exports.isDevBuild;
  return typeof exported === 'function' ? exported() : undefined;
}

describe('isDevBuild', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('NODE_ENV=production の場合だけ false を返す', () => {
    vi.stubGlobal('process', { env: { NODE_ENV: 'production' } });
    expect(isDevBuild()).toBe(false);
    vi.stubGlobal('process', { env: { NODE_ENV: 'development' } });
    expect(isDevBuild()).toBe(true);
  });

  it('process が存在しない、または不正な形なら安全側の true を返す', () => {
    vi.stubGlobal('process', undefined);
    expect(isDevBuild()).toBe(true);
    vi.stubGlobal('process', { env: null });
    expect(isDevBuild()).toBe(true);
  });

  it('NODE_ENV が production に静的置換されたブラウザ向けバンドル（process グローバルなし）では false を返す', async () => {
    expect(await isDevBuildInBrowserBundle('production')).toBe(false);
  });

  it('NODE_ENV が development に静的置換されたブラウザ向けバンドルでは true を返す', async () => {
    expect(await isDevBuildInBrowserBundle('development')).toBe(true);
  });
});
