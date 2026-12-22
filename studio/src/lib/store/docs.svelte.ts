/**
 * Workspace documents (Speak, Dialogue, conversations, Text, Interpreter) in IndexedDB. `useDoc` gives a component a
 * reactive doc that saves itself 500 ms after its last change.
 */
import { newId } from './clips.svelte';
import * as db from './db';
import type { DocKind, DocRecord } from './types';

export { deleteDoc, getDoc, listDocs } from './db';

const AUTOSAVE_MS = 500;

/** Stores a new doc and resolves to its id. */
export async function createDoc<T>(kind: DocKind, title: string, data: T): Promise<string> {
  const id = newId();
  await db.putDoc({ id, kind, title, updated: Date.now(), data });
  return id;
}

/** A reactive doc with debounced autosave. Mutate `doc.title` / `doc.data` freely; call `destroy()` when done. */
export class DocHandle<T> {
  doc = $state<DocRecord<T> | null>(null);
  loaded = $state(false);

  private timer = 0;
  private saved = '';
  private load = 0;
  private readonly stopEffect: () => void;

  constructor(
    readonly kind: DocKind,
    id?: string | null,
    private readonly init?: () => { title: string; data: T },
  ) {
    this.stopEffect = $effect.root(() => {
      $effect(() => {
        const doc = this.doc;
        if (!doc) return;
        const json = JSON.stringify({ t: doc.title, d: doc.data });
        if (json === this.saved) return;
        clearTimeout(this.timer);
        this.timer = setTimeout(() => void this.flush(), AUTOSAVE_MS);
      });
    });
    void this.open(id);
  }

  /**
   * Switches to doc `id` (saving the current one first). Without an id it opens the most recently updated doc of
   * this kind, creating one from `init` when there is none; `doc` stays null if neither exists.
   */
  async open(id?: string | null): Promise<void> {
    const load = ++this.load;
    await this.flush();
    this.loaded = false;
    let doc: DocRecord<T> | undefined;
    if (id) doc = await db.getDoc<T>(id);
    else {
      doc = (await db.listDocs<T>(this.kind))[0];
      if (!doc && this.init) {
        const { title, data } = this.init();
        doc = { id: newId(), kind: this.kind, title, updated: Date.now(), data };
        await db.putDoc(doc);
      }
    }
    if (load !== this.load) return;
    this.saved = doc ? JSON.stringify({ t: doc.title, d: doc.data }) : '';
    this.doc = doc ?? null;
    this.loaded = true;
  }

  /** Saves a pending change now. */
  async flush(): Promise<void> {
    clearTimeout(this.timer);
    const doc = this.doc;
    if (!doc) return;
    const snap = $state.snapshot(doc) as DocRecord<T>;
    const json = JSON.stringify({ t: snap.title, d: snap.data });
    if (json === this.saved) return;
    this.saved = json;
    const updated = Date.now();
    doc.updated = updated;
    await db.putDoc({ ...snap, updated });
  }

  /** Saves any pending change and stops tracking. */
  destroy(): Promise<void> {
    this.stopEffect();
    return this.flush();
  }
}

export function useDoc<T>(kind: DocKind, id?: string | null, init?: () => { title: string; data: T }): DocHandle<T> {
  return new DocHandle<T>(kind, id, init);
}
