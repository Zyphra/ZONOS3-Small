/**
 * The global keyboard map (Product design → Global behaviors → Keys). App.svelte installs one `keydown` listener on
 * window built by `createKeyHandler`.
 *
 * - `?` help sheet, `\` toggles the shelf, `g` then `s|d|c|l|o|t|v` goes to a workspace (NAV keys).
 * - ⌘K / Ctrl+K opens the command palette.
 * - ⌘↵ / Ctrl+Enter dispatches `window` event `zs:primary` (PRIMARY_EVENT). Each workspace listens for it while
 *   mounted and runs its primary action (Generate, Transcribe, Continue …):
 *   `$effect(() => { const f = () => generate(); window.addEventListener('zs:primary', f); return () => window.removeEventListener('zs:primary', f); })`.
 * - ⌘. / Ctrl+. stops every model request. Esc stops playback unless a popover, menu or dialog consumed it.
 * - Space plays or pauses the transport.
 * - Keys are ignored while focus is in a text field, except ⌘K, ⌘↵ and ⌘.; Space is also left to focused controls.
 * - Workspaces handle their own keys (Speak: 1–4 audition, S stars) and should skip events with `defaultPrevented`.
 */

export const PRIMARY_EVENT = 'zs:primary';

export interface KeyActions {
  help(): void;
  toggleShelf(): void;
  palette(): void;
  primary(): void;
  cancelAll(): void;
  stopPlayback(): void;
  togglePlay(): void;
  go(path: string): void;
}

/** Workspace jumps: `g` then one of these keys. */
export type GoKeys = { key: string; path: string }[];

const NON_TEXT_INPUTS: Record<string, true> = { button: true, checkbox: true, radio: true, range: true, reset: true, submit: true, color: true, file: true, image: true };

/** True when typing into `el` produces text (inputs, textareas, selects, contenteditable). */
export function isTextField(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return true;
  if (el instanceof HTMLInputElement) return !NON_TEXT_INPUTS[el.type];
  return el.isContentEditable;
}

const CONTROL_ROLES: Record<string, true> = { button: true, checkbox: true, radio: true, switch: true, menuitem: true, option: true, slider: true, tab: true, link: true, treeitem: true };

/** True when Space on `el` already means something (activating a button, checking a box…). */
function ownsSpace(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  if (isTextField(el)) return true;
  if (el instanceof HTMLButtonElement || el instanceof HTMLAnchorElement || el instanceof HTMLInputElement) return true;
  if (el.tagName === 'SUMMARY') return true;
  const role = el.getAttribute('role');
  return !!role && !!CONTROL_ROLES[role];
}

/** A native modal dialog is open (Esc belongs to it). */
function dialogOpen(): boolean {
  return typeof document !== 'undefined' && !!document.querySelector('dialog[open]');
}

/** Builds the window keydown handler. `goKeys` maps the second key of `g` chords to paths. */
export function createKeyHandler(actions: KeyActions, goKeys: GoKeys, chordMs = 1500): (e: KeyboardEvent) => void {
  let chordUntil = 0;
  return (e: KeyboardEvent) => {
    const mod = e.metaKey || e.ctrlKey;
    if (mod && !e.altKey) {
      const k = e.key.toLowerCase();
      if (k === 'k') {
        e.preventDefault();
        actions.palette();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        actions.primary();
      } else if (e.key === '.') {
        e.preventDefault();
        actions.cancelAll();
      }
      return;
    }
    if (e.defaultPrevented || e.altKey || e.repeat) return;
    if (e.key === 'Escape') {
      if (!dialogOpen()) actions.stopPlayback();
      return;
    }
    if (isTextField(e.target)) return;
    if (e.key === ' ') {
      if (ownsSpace(e.target) || dialogOpen()) return;
      e.preventDefault();
      actions.togglePlay();
      return;
    }
    if (dialogOpen()) return;
    const chord = Date.now() < chordUntil;
    chordUntil = 0;
    if (chord) {
      const hit = goKeys.find((g) => g.key === e.key.toLowerCase());
      if (hit) {
        e.preventDefault();
        actions.go(hit.path);
        return;
      }
    }
    if (e.key === '?') {
      e.preventDefault();
      actions.help();
    } else if (e.key === '\\') {
      e.preventDefault();
      actions.toggleShelf();
    } else if (e.key === 'g' && !e.shiftKey) {
      chordUntil = Date.now() + chordMs;
    }
  };
}
