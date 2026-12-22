/** Toast queue rendered by components/Toasts.svelte (bottom-center, at most 3 visible). */

export interface ToastAction {
  label: string;
  run: () => void;
}

export interface Toast {
  id: number;
  text: string;
  kind: 'info' | 'ok' | 'bad';
  action?: ToastAction;
}

export const MAX_TOASTS = 3;

export const toasts = $state<{ list: Toast[] }>({ list: [] });

let nextId = 1;
const timers = new Map<number, number>();

/**
 * Shows a toast and returns its id. It closes after `timeoutMs` (default 5 s, 8 s with an action; 0 keeps it open).
 * When more than MAX_TOASTS are open the oldest goes.
 */
export function toast(text: string, opts: { kind?: Toast['kind']; action?: ToastAction; timeoutMs?: number } = {}): number {
  const id = nextId++;
  toasts.list.push({ id, text, kind: opts.kind ?? 'info', action: opts.action });
  while (toasts.list.length > MAX_TOASTS) dismiss(toasts.list[0].id);
  const ms = opts.timeoutMs ?? (opts.action ? 8000 : 5000);
  if (ms > 0) timers.set(id, window.setTimeout(() => dismiss(id), ms));
  return id;
}

export function dismiss(id: number) {
  clearTimeout(timers.get(id));
  timers.delete(id);
  const i = toasts.list.findIndex((x) => x.id === id);
  if (i >= 0) toasts.list.splice(i, 1);
}
