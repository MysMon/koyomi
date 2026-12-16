/**
 * @packageDocumentation
 * `useVirtualizer` — 縦・横方向ウィンドウイング（仮想化）のヘッドレスなプリミティブ。
 *
 * コア（{@link computeWindow} / {@link startForKey}）の純粋計算に、スクロール位置の購読・
 * ビューポート寸法とアイテム寸法の実測（ResizeObserver）・スクロールアンカリングといった
 * DOM 副作用を結び付ける。ビューには依存しないため、リストビューの縦方向（日セクション）に
 * 限らず、リソースビューの横方向（列）・タイムラインビューの縦方向（行）にも適用できる
 * （`axis` オプションで軸を選ぶ）。スタイルや DOM 構造は一切持たず、描画すべきアイテムと
 * 寸法だけを返す。
 *
 * 寸法（高さ/幅）はライブラリが所有しない。スクロールコンテナの寸法は利用者の CSS が決め、
 * 本フックはその寸法を ResizeObserver で実測して窓計算に用いる（境界寸法が無ければ全件が
 * 可視となり、実質的に仮想化なしの全件描画へ無害に縮退する）。
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  computeWindow,
  startForKey,
  type VirtualItem,
  type WindowResult,
} from '../core/virtualization';

/**
 * {@link useVirtualizer} のオプション。
 */
export interface UseVirtualizerOptions {
  /** アイテム総数。 */
  count: number;
  /** インデックス → 安定キー。測定キャッシュ・フォーカス保持の基準になる。 */
  getItemKey: (index: number) => string;
  /** インデックス → 推定高（px）。実測が入るまでの暫定値。 */
  estimateSize: (index: number) => number;
  /**
   * スクロールコンテナの要素を返す関数。未マウント時は `null` を返してよい。
   * 参照は毎レンダー変わってよい（内部で最新の関数を参照する）。
   */
  getScrollElement: () => HTMLElement | null;
  /** 前後 overscan 件数。既定 3。 */
  overscan?: number;
  /** 窓外でも描画へ含めたいキー（フォーカス保持アイテム等。通常 0〜1 件）。 */
  pinnedKeys?: ReadonlySet<string>;
  /** アイテム高（幅）を ResizeObserver で実測するか。`false` なら推定固定。既定 `true`。 */
  measure?: boolean;
  /**
   * 仮想化を有効にするか。`false` の間は全件を返す（SSR・初回クライアント render では
   * `false` にし、マウント後に `true` へ切り替えることで hydration 不一致を避ける）。
   */
  enabled: boolean;
  /**
   * ウィンドウイングする軸。`'vertical'`（既定）はスクロールコンテナの `scrollTop` /
   * `clientHeight` を、`'horizontal'` は `scrollLeft` / `clientWidth` を用いる
   * （リソースビューのように列を横方向に並べる場合に使う）。
   */
  axis?: 'vertical' | 'horizontal';
  /**
   * 可視ビューポートの先頭から差し引く余白（px）。既定 0。
   *
   * スクロールコンテナ内に、ウィンドウイング対象のアイテム列より前に
   * 固定表示の見出し（`position: sticky` の行見出し・列見出しガター等）が同居する場合、
   * その見出しは常にビューポートの先頭を占有し続けるため、実際にアイテムを表示できる
   * 領域は `ビューポート寸法 - viewportPadding` になる。この値を渡すと、窓計算・
   * `scrollToIndex` の両方でその分を差し引いた実効ビューポートを使う
   * （見出し自体の位置決めはコンポーネント側が別途行う。本フックはスクロール位置の
   * 座標系そのものはずらさない＝アイテムの `start` は見出しを含まないアイテム列内の
   * 相対位置のままなので、見出し分のオフセットは呼び出し側が描画時に加味する）。
   */
  viewportPadding?: number;
}

/**
 * {@link useVirtualizer} の戻り値。
 */
export interface Virtualizer {
  /** 通常フローに並べる連続窓（overscan 込み）。 */
  virtualItems: readonly VirtualItem[];
  /** 絶対配置で保持する窓外の pinned アイテム（通常 0〜1 件）。 */
  pinnedItems: readonly VirtualItem[];
  /** 窓の先頭より上の総高（上スペーサの高さ、px）。 */
  beforeSize: number;
  /** 窓の末尾より下の総高（下スペーサの高さ、px）。 */
  afterSize: number;
  /** 全アイテムの合計高（px）。 */
  totalSize: number;
  /**
   * 可視範囲の先頭インデックス（overscan を含まない、実際に見えている範囲）。
   * `count === 0` のときは `-1`。可視範囲の変更通知（遅延読込など）の基準に使う。
   */
  startIndex: number;
  /** 可視範囲の末尾インデックス（両端含む、overscan を含まない）。`count === 0` のときは `-1`。 */
  endIndex: number;
  /** アイテム DOM を実測登録する ref コールバックを、キーごとに返す。 */
  measureElement: (key: string) => (element: HTMLElement | null) => void;
  /** 指定インデックスを可視域へスクロールする。 */
  scrollToIndex: (index: number, options?: { align?: 'auto' | 'start' | 'center' }) => void;
}

/** スクロールコンテナから読み取る寸法。 */
interface ScrollMetrics {
  scrollOffset: number;
  viewportSize: number;
}

/** `measure=false`（推定固定）時に実測マップの代わりに使う空マップ。 */
const EMPTY_MEASURED: ReadonlyMap<string, number> = new Map();

/** ResizeObserver のエントリから軸方向の寸法（px、縦なら高さ・横なら幅）を取り出す。 */
function sizeFromEntry(entry: ResizeObserverEntry, axis: 'vertical' | 'horizontal'): number {
  const borderBox = entry.borderBoxSize;
  if (borderBox !== undefined && borderBox.length > 0) {
    const first = borderBox[0];
    if (first !== undefined) {
      return axis === 'horizontal' ? first.inlineSize : first.blockSize;
    }
  }
  return axis === 'horizontal' ? entry.contentRect.width : entry.contentRect.height;
}

/** スクロール要素から軸方向の「現在サイズ（offsetWidth/offsetHeight）」を取り出す。 */
function offsetSizeOf(element: HTMLElement, axis: 'vertical' | 'horizontal'): number {
  return axis === 'horizontal' ? element.offsetWidth : element.offsetHeight;
}

/**
 * 要素の書字方向が RTL かどうかを判定する。
 *
 * CSSOM View の標準挙動では、RTL の水平スクロールは開始位置が `scrollLeft = 0` で、
 * 奥（より多くの内容がある方向）へ進むほど**負**の値になる。ウィンドウイング計算は
 * 「開始からの論理オフセット（常に 0 以上）」を前提にするため、読み書きの両方で
 * 符号を変換する（{@link readScrollMetrics} / {@link writeScrollOffset}）。
 */
function isRtl(element: HTMLElement): boolean {
  return getComputedStyle(element).direction === 'rtl';
}

/** スクロール要素から軸方向のスクロール位置（論理オフセット）を読み取る。 */
function readScrollOffset(element: HTMLElement, axis: 'vertical' | 'horizontal'): number {
  if (axis === 'horizontal') {
    const raw = element.scrollLeft;
    return isRtl(element) ? -raw : raw;
  }
  return element.scrollTop;
}

/** スクロール要素から軸方向の { スクロール位置（論理オフセット）, ビューポート寸法 } を読み取る。 */
function readScrollMetrics(element: HTMLElement, axis: 'vertical' | 'horizontal'): ScrollMetrics {
  return {
    scrollOffset: readScrollOffset(element, axis),
    viewportSize: axis === 'horizontal' ? element.clientWidth : element.clientHeight,
  };
}

/** スクロール要素の軸方向のスクロール位置を、論理オフセットから書き換える。 */
function writeScrollOffset(
  element: HTMLElement,
  axis: 'vertical' | 'horizontal',
  value: number,
): void {
  if (axis === 'horizontal') {
    element.scrollLeft = isRtl(element) ? -value : value;
  } else {
    element.scrollTop = value;
  }
}

/**
 * 縦方向の仮想化を提供するフック。
 *
 * @param options - {@link UseVirtualizerOptions}
 * @returns 描画すべきアイテム・スペーサ高・スクロール操作を含む {@link Virtualizer}
 *
 * @example
 * ```tsx
 * const scrollRef = useRef<HTMLDivElement>(null);
 * const [enabled, setEnabled] = useState(false);
 * useLayoutEffect(() => setEnabled(true), []);
 * const v = useVirtualizer({
 *   count: days.length,
 *   getItemKey: (i) => days[i].key,
 *   estimateSize: () => 64,
 *   getScrollElement: () => scrollRef.current,
 *   enabled,
 * });
 * ```
 */
export function useVirtualizer(options: UseVirtualizerOptions): Virtualizer {
  const {
    count,
    getItemKey,
    estimateSize,
    getScrollElement,
    overscan,
    pinnedKeys,
    measure = true,
    enabled,
    axis = 'vertical',
    viewportPadding = 0,
  } = options;

  // getScrollElement は毎レンダー変わり得るため、購読の再登録を避けて ref に保持する。
  const getScrollElementRef = useRef(getScrollElement);
  getScrollElementRef.current = getScrollElement;

  // 現在のスクロール要素を state で追跡する。`getScrollElement` の戻り値が変わったとき
  // （null→要素、A→B の差し替え）に購読 effect を貼り直せるようにする。
  const [scrollElement, setScrollElement] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const next = getScrollElementRef.current();
    setScrollElement((prev) => (prev === next ? prev : next));
  });

  const [metrics, setMetrics] = useState<ScrollMetrics>({ scrollOffset: 0, viewportSize: 0 });
  // 実測済み高（キー → px）。値の変化は measureVersion の更新で描画へ反映する。
  const measuredRef = useRef<Map<string, number>>(new Map());
  const [measureVersion, setMeasureVersion] = useState(0);

  // アイテム実測用の単一 ResizeObserver と、要素 ⇔ キーの相互マップ。
  const itemObserverRef = useRef<ResizeObserver | null>(null);
  const elementByKeyRef = useRef<Map<string, HTMLElement>>(new Map());
  const keyByElementRef = useRef<Map<Element, string>>(new Map());
  // 実測の有効・無効はレンダーごとに変わり得るため ref に保持し、コールバックが
  // 生成時の値を閉じ込めて古くならない（stale closure しない）ようにする。
  const measureEnabled = measure && enabled;
  const measureEnabledRef = useRef(measureEnabled);
  measureEnabledRef.current = measureEnabled;
  // axis はレンダーごとに変わり得る前提はないが、他の * Ref と同じ流儀で stale closure を避ける。
  const axisRef = useRef(axis);
  axisRef.current = axis;

  // スクロールアンカリング（実測の反映時にスクロール位置を補正する。下の layout effect）用の状態。
  // - preMeasureSizesRef: 描画へ未反映の実測が入る直前の実測マップ（＝実寸が変わる前のレイアウト）。
  //   未反映の実測が無い間は null。
  // - observedElementRef / observedOffsetRef: 把握済みのスクロール位置と、それを読んだスクロール要素
  //   （scroll イベント・自身の書き込み・下記の取り込みで更新）。実測が無効の間は把握しない（null）。
  // - absorbedShiftRef: 未反映の実測がある間に scroll イベントを伴わずに動いたスクロール位置の累計。
  //   ブラウザのスクロールアンカリングが実寸の変化に合わせて先に行った調整とみなす。
  const preMeasureSizesRef = useRef<Map<string, number> | null>(null);
  const observedElementRef = useRef<HTMLElement | null>(null);
  const observedOffsetRef = useRef(0);
  const absorbedShiftRef = useRef(0);

  // いまのスクロール位置を把握済みにし、前回の把握から動いた分を返す。前回と別の要素（または
  // 未把握）なら比べる位置が無いため 0 を返し、前の要素で取り込んだ分も捨てる。
  const observeOffset = useCallback((element: HTMLElement): number => {
    const offset = readScrollOffset(element, axisRef.current);
    const sameElement = observedElementRef.current === element;
    const moved = sameElement ? offset - observedOffsetRef.current : 0;
    if (!sameElement) {
      absorbedShiftRef.current = 0;
    }
    observedElementRef.current = element;
    observedOffsetRef.current = offset;
    return moved;
  }, []);

  // 把握済みの位置から scroll イベントを伴わずに動いた分を取り込む。ブラウザの調整は実寸が
  // 変わったレイアウトの確定時に入り、その scroll イベントは次のフレームまで届かないため、
  // 実測の記録時・ResizeObserver の通知時・実測の反映時に読めば利用者のスクロールと区別できる。
  const absorbUnobservedShift = useCallback((): void => {
    const element = getScrollElementRef.current();
    if (element !== null) {
      absorbedShiftRef.current += observeOffset(element);
    }
  }, [observeOffset]);

  // 実測値を記録する（値が変わったときだけ true）。1 回の反映につき最初の変化の直前に、
  // 実寸が変わる前のレイアウトとして実測マップを複製しておく。
  const recordMeasurement = useCallback((key: string, size: number): boolean => {
    if (!(size > 0) || measuredRef.current.get(key) === size) {
      return false;
    }
    preMeasureSizesRef.current ??= new Map(measuredRef.current);
    measuredRef.current.set(key, size);
    return true;
  }, []);

  // 実測の rAF バッチ用フラグ（同一フレーム内の複数変化を 1 回の再描画にまとめる）。
  const flushFrameRef = useRef<number | null>(null);
  const scheduleMeasureFlush = useCallback(() => {
    absorbUnobservedShift();
    if (flushFrameRef.current !== null) {
      return;
    }
    flushFrameRef.current = requestAnimationFrame(() => {
      flushFrameRef.current = null;
      setMeasureVersion((version) => version + 1);
    });
  }, [absorbUnobservedShift]);

  const ensureItemObserver = useCallback((): ResizeObserver | null => {
    if (!measureEnabledRef.current || typeof ResizeObserver === 'undefined') {
      return null;
    }
    if (itemObserverRef.current === null) {
      itemObserverRef.current = new ResizeObserver((entries) => {
        // measure=false に切り替わった後の遅延コールバックでは測定を更新しない。
        if (!measureEnabledRef.current) {
          return;
        }
        let changed = false;
        for (const entry of entries) {
          const key = keyByElementRef.current.get(entry.target);
          if (key === undefined) {
            continue;
          }
          if (recordMeasurement(key, sizeFromEntry(entry, axisRef.current))) {
            changed = true;
          }
        }
        if (changed) {
          scheduleMeasureFlush();
        } else if (preMeasureSizesRef.current !== null) {
          // 寸法が変わらない通知でも、未反映の実測がある間はブラウザの調整を取り込む
          // （調整の scroll イベントが実測の反映より先に届いても取りこぼさないため）。
          absorbUnobservedShift();
        }
      });
    }
    return itemObserverRef.current;
  }, [recordMeasurement, scheduleMeasureFlush, absorbUnobservedShift]);

  // 1 つの要素を実測登録／即時測定する（`measureElement` の実体）。
  const observeElement = useCallback(
    (key: string, element: HTMLElement | null): void => {
      const observer = ensureItemObserver();
      const previous = elementByKeyRef.current.get(key);
      if (previous !== undefined && previous !== element) {
        observer?.unobserve(previous);
        keyByElementRef.current.delete(previous);
        elementByKeyRef.current.delete(key);
      }
      if (element === null) {
        return;
      }
      elementByKeyRef.current.set(key, element);
      keyByElementRef.current.set(element, key);
      if (observer === null) {
        // measure=false（実測無効）のときは推定固定にするため測定しない。
        return;
      }
      observer.observe(element);
      // ResizeObserver の初回コールバックを待たずに一度だけ即時測定する。
      if (recordMeasurement(key, offsetSizeOf(element, axisRef.current))) {
        scheduleMeasureFlush();
      }
    },
    [ensureItemObserver, recordMeasurement, scheduleMeasureFlush],
  );

  // キーごとの ref コールバックをキャッシュし、参照を安定させる（毎レンダーの
  // ref 付け替えによる observe/unobserve のやり直しを防ぐ）。中身は最新の
  // observeElement へ委譲するため、enabled の切替後も正しく動作する。
  const refCallbackCacheRef = useRef<Map<string, (element: HTMLElement | null) => void>>(new Map());
  const observeElementRef = useRef(observeElement);
  observeElementRef.current = observeElement;
  const measureElement = useCallback((key: string): ((element: HTMLElement | null) => void) => {
    const cache = refCallbackCacheRef.current;
    const cached = cache.get(key);
    if (cached !== undefined) {
      return cached;
    }
    const callback = (element: HTMLElement | null): void => {
      observeElementRef.current(key, element);
    };
    cache.set(key, callback);
    return callback;
  }, []);

  // 実測の有効・無効に追従する。
  // - 有効化時: 既にマウント済み（enabled=false の間に ref 登録済み）の要素をまとめて
  //   observe し直し、即時測定する。
  // - 無効化時: オブザーバを破棄して測定更新を完全に止める（推定固定に戻す）。無効の間は
  //   スクロール位置を把握しないため、アンカリング用の状態も破棄する。
  useEffect(() => {
    if (!measureEnabled) {
      itemObserverRef.current?.disconnect();
      itemObserverRef.current = null;
      preMeasureSizesRef.current = null;
      observedElementRef.current = null;
      absorbedShiftRef.current = 0;
      return;
    }
    const observer = ensureItemObserver();
    if (observer === null) {
      return;
    }
    let changed = false;
    for (const [key, element] of elementByKeyRef.current) {
      observer.observe(element);
      if (recordMeasurement(key, offsetSizeOf(element, axisRef.current))) {
        changed = true;
      }
    }
    if (changed) {
      scheduleMeasureFlush();
    }
  }, [measureEnabled, ensureItemObserver, recordMeasurement, scheduleMeasureFlush]);

  // count / getItemKey が変わったとき（表示範囲の移動など）、現在のキー集合に含まれない
  // 過去のエントリを各キャッシュ（実測値・ref コールバック・要素マップ）から削除する。
  // これがないと長期間レンジを移動し続ける長寿命画面でメモリが単調増加する。
  useEffect(() => {
    const currentKeys = new Set<string>();
    for (let index = 0; index < count; index += 1) {
      currentKeys.add(getItemKey(index));
    }
    for (const key of [...measuredRef.current.keys()]) {
      if (!currentKeys.has(key)) {
        measuredRef.current.delete(key);
      }
    }
    for (const key of [...refCallbackCacheRef.current.keys()]) {
      if (!currentKeys.has(key)) {
        refCallbackCacheRef.current.delete(key);
      }
    }
    for (const [key, element] of [...elementByKeyRef.current]) {
      if (!currentKeys.has(key)) {
        itemObserverRef.current?.unobserve(element);
        elementByKeyRef.current.delete(key);
        keyByElementRef.current.delete(element);
      }
    }
  }, [count, getItemKey]);

  // アンマウント時にオブザーバと保留フレームを片付ける。
  useEffect(() => {
    return () => {
      itemObserverRef.current?.disconnect();
      itemObserverRef.current = null;
      elementByKeyRef.current.clear();
      keyByElementRef.current.clear();
      refCallbackCacheRef.current.clear();
      if (flushFrameRef.current !== null) {
        cancelAnimationFrame(flushFrameRef.current);
        flushFrameRef.current = null;
      }
    };
  }, []);

  // スクロール位置の購読（rAF スロットル）＋初期同期。
  useEffect(() => {
    if (!enabled || scrollElement === null) {
      return;
    }
    const element = scrollElement;
    const sync = (): void => {
      setMetrics(readScrollMetrics(element, axis));
    };
    // scroll イベントで届いた位置は（スロットルせず）その場で把握済みにする。実測を使う場合のみ必要。
    const observe = (): void => {
      if (measureEnabledRef.current) {
        observeOffset(element);
      }
    };
    let frame: number | null = null;
    const onScroll = (): void => {
      observe();
      if (frame !== null) {
        return;
      }
      frame = requestAnimationFrame(() => {
        frame = null;
        sync();
      });
    };
    element.addEventListener('scroll', onScroll, { passive: true });
    observe();
    sync();
    return () => {
      element.removeEventListener('scroll', onScroll);
      if (frame !== null) {
        cancelAnimationFrame(frame);
      }
    };
  }, [enabled, scrollElement, axis, observeOffset]);

  // ビューポート寸法の追跡（ResizeObserver）。
  useEffect(() => {
    if (!enabled || scrollElement === null || typeof ResizeObserver === 'undefined') {
      return;
    }
    const element = scrollElement;
    const observer = new ResizeObserver(() => {
      setMetrics(readScrollMetrics(element, axis));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [enabled, scrollElement, axis]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: measureVersion は measuredRef.current（ref）の変化を再計算へ反映するための意図的なトリガー
  const result: WindowResult = useMemo(() => {
    // measure=false（推定固定）のときは実測マップを使わず推定高だけで計算する。
    const measured = measure ? measuredRef.current : EMPTY_MEASURED;
    if (!enabled) {
      // 全件を返す（viewportSize を無限大にすると全アイテムが可視窓に入る）。
      return computeWindow({
        count,
        getKey: getItemKey,
        estimateSize,
        measured,
        scrollOffset: 0,
        viewportSize: Number.POSITIVE_INFINITY,
        overscan: 0,
      });
    }
    return computeWindow({
      count,
      getKey: getItemKey,
      estimateSize,
      measured,
      scrollOffset: metrics.scrollOffset,
      // viewportPadding 分（同居する固定見出し等が常時占有する領域）を差し引いた
      // 実効ビューポートを使う（0 未満にはクランプする）。
      viewportSize: Math.max(0, metrics.viewportSize - viewportPadding),
      ...(overscan !== undefined ? { overscan } : {}),
      ...(pinnedKeys !== undefined ? { pinnedKeys } : {}),
    });
    // measureVersion は measuredRef.current の変化を描画へ反映するためのトリガー。
  }, [
    enabled,
    measure,
    count,
    getItemKey,
    estimateSize,
    metrics.scrollOffset,
    metrics.viewportSize,
    viewportPadding,
    overscan,
    pinnedKeys,
    measureVersion,
  ]);

  // スクロール位置を書き換え、書き換え後の位置を把握済みにする（自身の書き込みをブラウザの調整と
  // 取り違えないため。端でのクランプを反映するよう、書き込んだ値ではなく読み直した値を記録する）。
  // 書き込む位置は最新の実測から求めたものなので、未反映の実測に対する補正はここで不要になる。
  const scrollToOffset = useCallback(
    (element: HTMLElement, value: number): void => {
      writeScrollOffset(element, axisRef.current, value);
      preMeasureSizesRef.current = null;
      absorbedShiftRef.current = 0;
      if (measureEnabledRef.current) {
        observeOffset(element);
      }
    },
    [observeOffset],
  );

  // 実測反映（measureVersion 変化）時のみ、実寸の変化でビューポート先頭のアイテムが動かないよう
  // スクロール位置を補正する（count/getItemKey/estimateSize は補正計算に読むが、スクロール毎の
  // 再実行を避けるため依存は measureVersion/enabled に絞る）。
  //
  // 基準は描画時点の同期済みスクロール位置ではなく、補正する時点の実際のスクロール位置に置く。
  // 実測から反映までの間に利用者がスクロールしていても、その位置を巻き戻さずにズレ分だけを加える。
  // biome-ignore lint/correctness/useExhaustiveDependencies: 上記コメントの意図的な依存絞り込み（実測反映時だけ補正を実行する）
  useLayoutEffect(() => {
    const preMeasureSizes = preMeasureSizesRef.current;
    if (!enabled || preMeasureSizes === null) {
      return;
    }
    preMeasureSizesRef.current = null;
    absorbUnobservedShift();
    const absorbed = absorbedShiftRef.current;
    absorbedShiftRef.current = 0;
    const element = getScrollElementRef.current();
    if (element === null) {
      return;
    }
    // 直前の取り込みで読んだ、補正する時点の実際のスクロール位置。
    const offset = observedOffsetRef.current;
    // アンカー: 実寸が変わる前のレイアウトで、いまのビューポート先頭にあたるアイテム。
    // ブラウザが実寸の変化に合わせて動かした分（absorbed）は、変化前の位置へ戻して探す。
    const layout = { count, getKey: getItemKey, estimateSize };
    const anchor = computeWindow({
      ...layout,
      measured: preMeasureSizes,
      scrollOffset: offset - absorbed,
      viewportSize: 0,
      overscan: 0,
    }).items[0];
    if (anchor === undefined) {
      return;
    }
    const newStart = startForKey(
      { ...layout, measured: measure ? measuredRef.current : EMPTY_MEASURED },
      anchor.key,
    );
    if (newStart === null) {
      return;
    }
    // アンカーのズレのうち、ブラウザが調整済みの分は重ねて動かさない。調整済みとして差し引くのは
    // 0〜ズレ分の範囲に限る（ズレと無関係なスクロール位置の変化を打ち消さないため）。
    const shift = newStart - anchor.start;
    const adjusted = Math.min(Math.max(absorbed, Math.min(0, shift)), Math.max(0, shift));
    const correction = shift - adjusted;
    if (Math.abs(correction) >= 1) {
      scrollToOffset(element, offset + correction);
    }
    // measureVersion のみを依存にし、実測反映時だけ補正する（スクロール毎には走らせない）。
  }, [measureVersion, enabled]);

  const scrollToIndex = useCallback(
    (index: number, scrollOptions?: { align?: 'auto' | 'start' | 'center' }): void => {
      const element = getScrollElementRef.current();
      if (element === null || index < 0 || index >= count) {
        return;
      }
      // measure=false（推定固定）のときは実測マップを使わない。
      const measured = measure ? measuredRef.current : EMPTY_MEASURED;
      const targetStart = startForKey(
        { count, getKey: getItemKey, estimateSize, measured },
        getItemKey(index),
      );
      if (targetStart === null) {
        return;
      }
      const align = scrollOptions?.align ?? 'auto';
      // viewportPadding（固定見出し等が常時占有する領域）を差し引いた実効ビューポートを使う。
      const viewport = Math.max(
        0,
        (axis === 'horizontal' ? element.clientWidth : element.clientHeight) - viewportPadding,
      );
      const itemSize = measured.get(getItemKey(index)) ?? estimateSize(index);
      if (align === 'start') {
        scrollToOffset(element, targetStart);
        return;
      }
      if (align === 'center') {
        scrollToOffset(element, targetStart - Math.max(0, (viewport - itemSize) / 2));
        return;
      }
      // auto: 可視域の外にあるときだけ、最小限スクロールして収める。
      const current = readScrollOffset(element, axis);
      if (targetStart < current) {
        scrollToOffset(element, targetStart);
      } else if (targetStart + itemSize > current + viewport) {
        scrollToOffset(element, targetStart + itemSize - viewport);
      }
    },
    [count, getItemKey, estimateSize, measure, axis, viewportPadding, scrollToOffset],
  );

  return {
    virtualItems: result.items,
    pinnedItems: result.pinnedItems,
    beforeSize: result.beforeSize,
    afterSize: result.afterSize,
    totalSize: result.totalSize,
    startIndex: result.startIndex,
    endIndex: result.endIndex,
    measureElement,
    scrollToIndex,
  };
}
