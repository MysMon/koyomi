import { defineConfig, type Options } from 'tsup';

/** tsup へ渡す esbuild プラグインの型。 */
type EsbuildPlugin = NonNullable<Options['esbuildPlugins']>[number];

/** 差し替え用モジュールを置く esbuild の名前空間。 */
const STUB_NAMESPACE = 'koyomi-rrule-stub';

/**
 * rrule の内部モジュールのうち、差し替える対象。
 * キーは「import する側のファイル名 → import 指定子」、値は差し替え後のソース。
 */
const RRULE_STUBS: Record<string, Record<string, string>> = {
  // RRule クラスの toText / fromText / parseText / isFullyConvertibleToText が使う
  // 自然言語変換（英語の文言・パーサーを含む）
  'rrule.js': {
    './nlp/index': `
      const unsupported = () => {
        throw new Error('rrule の自然言語変換（toText / fromText）は @koyomi-cal/react に含まれていません');
      };
      export {
        unsupported as fromText,
        unsupported as parseText,
        unsupported as toText,
        unsupported as isFullyConvertible,
      };
    `,
  },
  // 公開エントリが再エクスポートするだけの RRuleSet / rrulestr
  'index.js': {
    './rruleset': 'export const RRuleSet = undefined;',
    './rrulestr': 'export const rrulestr = undefined;',
  },
};

/**
 * バンドルする rrule から、このライブラリが呼ばない部分を取り除く。
 *
 * rrule は ES5 のクラス（副作用のない宣言と判定できない形）で書かれているため、
 * 使っていなくてもバンドルに残る。このライブラリが使うのは `RRule`（展開・文字列の
 * 解釈と生成）と `Frequency` だけで、ルールの説明文は中央メッセージカタログ
 * （`describeRecurrenceRule`）が作る。自然言語変換と `RRuleSet` / `rrulestr` を
 * 空実装に差し替えて、利用側のバンドルに載らないようにする。
 *
 * ソースがこれらの API を使い始めた場合は `pnpm bundle:check` が検出する
 * （テストは差し替え前の rrule で動くため、テストでは気づけない）。
 */
const stripUnusedRruleModules: EsbuildPlugin = {
  name: 'strip-unused-rrule-modules',
  setup(build) {
    build.onResolve({ filter: /^\.\/(nlp\/index|rruleset|rrulestr)$/ }, (args) => {
      const importer = args.importer.replaceAll('\\', '/');
      if (!importer.includes('/rrule/dist/esm/')) {
        return undefined;
      }
      const stubs = RRULE_STUBS[importer.slice(importer.lastIndexOf('/') + 1)];
      return stubs?.[args.path] === undefined
        ? undefined
        : { path: `${importer}:${args.path}`, namespace: STUB_NAMESPACE, sideEffects: false };
    });
    build.onLoad({ filter: /.*/, namespace: STUB_NAMESPACE }, (args) => {
      const separator = args.path.lastIndexOf(':');
      const importer = args.path.slice(0, separator);
      const specifier = args.path.slice(separator + 1);
      const contents = RRULE_STUBS[importer.slice(importer.lastIndexOf('/') + 1)]?.[specifier];
      return contents === undefined ? undefined : { contents, loader: 'js' };
    });
  },
};

export default defineConfig({
  // すべてのソースファイルをエントリにして 1 ソース = 1 出力のモジュール構造を保つ。
  // 単一ファイルへ平坦化すると利用側バンドラの tree-shaking 粒度が粗くなり、
  // 未使用ビューのコードがバンドルに残るため（実測は docs/performance.md）。
  entry: ['src/**/*.ts', 'src/**/*.tsx', '!src/**/*.test.*', 'src/theme/default.css'],
  format: ['esm'],
  dts: {
    // 型定義は公開エントリ（. / ./core）のみ生成する
    entry: { index: 'src/index.ts', core: 'src/core.ts' },
  },
  sourcemap: true,
  clean: true,
  splitting: true,
  external: ['react', 'react-dom'],
  // rrule は CJS-only（UMD バンドル）のため、外部依存のままだと素の Node ESM から
  // `import { RRule } from 'rrule'` の named export 解決に失敗し、パッケージ全体が
  // 読み込み時に落ちる。dist にバンドルして Node 単体でも動くようにする。
  noExternal: ['rrule'],
  esbuildPlugins: [stripUnusedRruleModules],
});
