/**
 * Material: every result is a clip (optionally a region of it) or a piece of text, and moves between surfaces by
 * drag and drop (`application/x-zonos-material`), the clip menu, the selection toolbar and the palette.
 */
import type { Region } from './store/types';

export type Material =
  | { kind: 'clip'; clipId: string; region?: Region }
  | { kind: 'text'; text: string; source?: { clipId?: string; noteId?: string; docId?: string } };

export const MATERIAL_MIME = 'application/x-zonos-material';

/** The material being dragged right now (drop targets light up while it is set). */
export const drag = $state<{ material: Material | null }>({ material: null });

/** The material the command palette offers instruments for: focused clip card, take, clip detail or selection. */
export const focused = $state<{ material: Material | null; label: string }>({ material: null, label: '' });

const listeners = new Set<() => void>();

function setDragging(m: Material | null) {
  drag.material = m;
  for (const f of listeners) f();
}

/** dragstart handler for a material source. */
export function dragMaterial(e: DragEvent, m: Material) {
  if (!e.dataTransfer) return;
  e.dataTransfer.setData(MATERIAL_MIME, JSON.stringify(m));
  if (m.kind === 'text') e.dataTransfer.setData('text/plain', m.text);
  e.dataTransfer.effectAllowed = 'copy';
  setDragging(m);
}

/** The material carried by a drop: the material MIME first, then plain text (a native text-selection drag). */
export function readDrop(e: DragEvent): Material | null {
  const dt = e.dataTransfer;
  if (!dt) return null;
  const raw = dt.getData(MATERIAL_MIME);
  if (raw) {
    try {
      return JSON.parse(raw) as Material;
    } catch {
      return null;
    }
  }
  const text = dt.getData('text/plain');
  return text ? { kind: 'text', text } : null;
}

if (typeof document !== 'undefined') {
  // A native text-selection drag carries no material MIME: treat its text as text material.
  document.addEventListener('dragstart', (e) => {
    if (drag.material) return;
    const text = e.dataTransfer?.getData('text/plain');
    if (text) setDragging({ kind: 'text', text });
  });
  document.addEventListener('dragend', () => setDragging(null));
  document.addEventListener('drop', () => setDragging(null));
}

export interface DropTargetParams {
  /** Effect label shown while a compatible material is dragged ("Use as voice"). */
  label: string;
  accepts: ('clip' | 'text')[];
  onDrop: (m: Material) => void;
  disabled?: boolean;
}

/** Svelte action: marks `node` as a drop target per the drop matrix. */
export function droptarget(node: HTMLElement, params: DropTargetParams) {
  let p = params;
  const accepted = () => !p.disabled && !!drag.material && p.accepts.includes(drag.material.kind);
  const refresh = () => {
    const active = !!drag.material && !p.disabled;
    node.classList.toggle('drop-ok', active && accepted());
    node.classList.toggle('drop-dim', active && !accepted());
    if (!active || !accepted()) node.classList.remove('drop-over');
    if (active && accepted()) node.dataset.dropLabel = p.label;
    else delete node.dataset.dropLabel;
  };
  const over = (e: DragEvent) => {
    if (!accepted()) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    node.classList.add('drop-over');
  };
  const leave = (e: DragEvent) => {
    if (!node.contains(e.relatedTarget as Node | null)) node.classList.remove('drop-over');
  };
  const drop = (e: DragEvent) => {
    if (!accepted()) return;
    const m = readDrop(e);
    e.preventDefault();
    e.stopPropagation();
    setDragging(null);
    if (m && p.accepts.includes(m.kind)) p.onDrop(m);
  };
  listeners.add(refresh);
  node.addEventListener('dragover', over);
  node.addEventListener('dragenter', over);
  node.addEventListener('dragleave', leave);
  node.addEventListener('drop', drop);
  refresh();
  return {
    update(next: DropTargetParams) {
      p = next;
      refresh();
    },
    destroy() {
      listeners.delete(refresh);
      node.removeEventListener('dragover', over);
      node.removeEventListener('dragenter', over);
      node.removeEventListener('dragleave', leave);
      node.removeEventListener('drop', drop);
    },
  };
}
