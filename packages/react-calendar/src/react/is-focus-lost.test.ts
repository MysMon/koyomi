/**
 * is-focus-lost.ts のテスト。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { isFocusLost } from './is-focus-lost';

describe('isFocusLost', () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  it('どの要素にもフォーカスがなければ true を返す', () => {
    expect(isFocusLost()).toBe(true);
  });

  it('要素がフォーカスを持っていれば false を返す', () => {
    const button = document.createElement('button');
    document.body.appendChild(button);
    button.focus();

    expect(isFocusLost()).toBe(false);
  });

  it('フォーカスを持っていた要素が取り除かれると true を返す', () => {
    const button = document.createElement('button');
    document.body.appendChild(button);
    button.focus();
    button.remove();

    expect(isFocusLost()).toBe(true);
  });
});
