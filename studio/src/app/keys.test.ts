import { afterEach, describe, expect, test, vi } from 'vitest';
import { createKeyHandler, type KeyActions } from './keys';

function setup() {
  const calls: string[] = [];
  const actions: KeyActions = {
    help: () => calls.push('help'),
    toggleShelf: () => calls.push('shelf'),
    palette: () => calls.push('palette'),
    primary: () => calls.push('primary'),
    cancelAll: () => calls.push('cancel'),
    stopPlayback: () => calls.push('stop'),
    togglePlay: () => calls.push('play'),
    go: (p) => calls.push(`go ${p}`),
  };
  const handler = createKeyHandler(actions, [
    { key: 's', path: '/speak' },
    { key: 'o', path: '/sound' },
  ]);
  window.addEventListener('keydown', handler);
  const press = (target: HTMLElement, key: string, init: KeyboardEventInit = {}) => {
    const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
    target.dispatchEvent(e);
    return e;
  };
  return { calls, press, dispose: () => window.removeEventListener('keydown', handler) };
}

afterEach(() => {
  document.body.innerHTML = '';
  vi.useRealTimers();
});

describe('global keys', () => {
  test('g then a key navigates; single keys open help and toggle the shelf', () => {
    const { calls, press, dispose } = setup();
    press(document.body, 'g');
    press(document.body, 'o');
    press(document.body, 's');
    press(document.body, '?');
    press(document.body, '\\');
    expect(calls).toEqual(['go /sound', 'help', 'shelf']);
    dispose();
  });

  test('the g chord expires', () => {
    vi.useFakeTimers();
    const { calls, press, dispose } = setup();
    press(document.body, 'g');
    vi.advanceTimersByTime(2000);
    press(document.body, 's');
    expect(calls).toEqual([]);
    dispose();
  });

  test('text fields swallow plain keys but not ⌘K, ⌘↵ and ⌘.', () => {
    const { calls, press, dispose } = setup();
    const ta = document.body.appendChild(document.createElement('textarea'));
    press(ta, '?');
    press(ta, ' ');
    press(ta, 'g');
    press(ta, 's');
    const k = press(ta, 'k', { ctrlKey: true });
    press(ta, 'Enter', { metaKey: true });
    press(ta, '.', { ctrlKey: true });
    expect(calls).toEqual(['palette', 'primary', 'cancel']);
    expect(k.defaultPrevented).toBe(true);
    dispose();
  });

  test('Space toggles playback unless a control owns it; Esc yields to open dialogs and handlers', () => {
    const { calls, press, dispose } = setup();
    press(document.body, ' ');
    const btn = document.body.appendChild(document.createElement('button'));
    press(btn, ' ');
    press(document.body, 'Escape');
    const dlg = document.body.appendChild(document.createElement('dialog'));
    dlg.setAttribute('open', '');
    press(document.body, 'Escape');
    dlg.remove();
    const consumed = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    consumed.preventDefault();
    document.body.dispatchEvent(consumed);
    expect(calls).toEqual(['play', 'stop']);
    dispose();
  });
});
