/**
 * IndexedDB `zonos3-studio` v1: `clips` (ClipMeta, index `created`), `audio` ({id, bytes, mime}), `docs` (DocRecord,
 * index `kind`) and `kv` ({key, value}). Audio is stored as bytes rather than a Blob, which every IndexedDB
 * implementation clones the same way.
 */
import { committed, openDb, request } from './idb';
import type { ClipMeta, DocKind, DocRecord } from './types';

const NAME = 'zonos3-studio';

interface AudioRow {
  id: string;
  bytes: ArrayBuffer;
  mime: string;
}

export interface KvRow {
  key: string;
  value: unknown;
}

let dbp: Promise<IDBDatabase> | null = null;

function db(): Promise<IDBDatabase> {
  dbp ??= openDb(NAME, 1, (d) => {
    d.createObjectStore('clips', { keyPath: 'id' }).createIndex('created', 'created');
    d.createObjectStore('audio', { keyPath: 'id' });
    d.createObjectStore('docs', { keyPath: 'id' }).createIndex('kind', 'kind');
    d.createObjectStore('kv', { keyPath: 'key' });
  }).catch((e: unknown) => {
    dbp = null;
    throw e;
  });
  return dbp;
}

/** Closes the connection; the next call reopens it (tests swap the IndexedDB factory in between). */
export async function closeDb(): Promise<void> {
  const p = dbp;
  dbp = null;
  if (p) (await p).close();
}

async function store(name: string, mode: IDBTransactionMode = 'readonly'): Promise<IDBObjectStore> {
  return (await db()).transaction(name, mode).objectStore(name);
}

// --- clips

export async function putClip(meta: ClipMeta, blob: Blob): Promise<void> {
  const bytes = await blob.arrayBuffer();
  const tx = (await db()).transaction(['clips', 'audio'], 'readwrite');
  tx.objectStore('clips').put(meta);
  tx.objectStore('audio').put({ id: meta.id, bytes, mime: blob.type || meta.mime } satisfies AudioRow);
  await committed(tx);
}

/** Writes clip metadata only (the audio is unchanged). */
export async function putClipMeta(meta: ClipMeta): Promise<void> {
  const s = await store('clips', 'readwrite');
  s.put(meta);
  await committed(s.transaction);
}

export async function getClip(id: string): Promise<ClipMeta | undefined> {
  return request<ClipMeta | undefined>((await store('clips')).get(id));
}

export async function getAudio(id: string): Promise<Blob | undefined> {
  const row = await request<AudioRow | undefined>((await store('audio')).get(id));
  return row && new Blob([row.bytes], { type: row.mime });
}

/** Every clip, newest first. */
export async function listClips(): Promise<ClipMeta[]> {
  const all = await request<ClipMeta[]>((await store('clips')).index('created').getAll());
  return all.reverse();
}

/** Read-modify-write of one clip's metadata in a single transaction; resolves to the new metadata. */
export async function updateClip(id: string, patch: Partial<Omit<ClipMeta, 'id'>>): Promise<ClipMeta | undefined> {
  const s = await store('clips', 'readwrite');
  const meta = await request<ClipMeta | undefined>(s.get(id));
  if (!meta) return undefined;
  const next = { ...meta, ...patch, id };
  s.put(next);
  await committed(s.transaction);
  return next;
}

export async function deleteClip(id: string): Promise<void> {
  const tx = (await db()).transaction(['clips', 'audio'], 'readwrite');
  tx.objectStore('clips').delete(id);
  tx.objectStore('audio').delete(id);
  await committed(tx);
}

// --- docs

export async function putDoc(doc: DocRecord): Promise<void> {
  const s = await store('docs', 'readwrite');
  s.put(doc);
  await committed(s.transaction);
}

export async function getDoc<T = unknown>(id: string): Promise<DocRecord<T> | undefined> {
  return request<DocRecord<T> | undefined>((await store('docs')).get(id));
}

/** Docs of one kind (every doc without `kind`), most recently updated first. */
export async function listDocs<T = unknown>(kind?: DocKind): Promise<DocRecord<T>[]> {
  const s = await store('docs');
  const all = await request<DocRecord<T>[]>(kind ? s.index('kind').getAll(kind) : s.getAll());
  return all.sort((a, b) => b.updated - a.updated);
}

export async function deleteDoc(id: string): Promise<void> {
  const s = await store('docs', 'readwrite');
  s.delete(id);
  await committed(s.transaction);
}

// --- kv

export async function kvGet<T>(key: string): Promise<T | undefined> {
  const row = await request<KvRow | undefined>((await store('kv')).get(key));
  return row?.value as T | undefined;
}

export async function kvSet(key: string, value: unknown): Promise<void> {
  const s = await store('kv', 'readwrite');
  s.put({ key, value } satisfies KvRow);
  await committed(s.transaction);
}

export async function kvDelete(key: string): Promise<void> {
  const s = await store('kv', 'readwrite');
  s.delete(key);
  await committed(s.transaction);
}

/** Every kv row, or those whose key starts with `prefix`. */
export async function kvList(prefix = ''): Promise<KvRow[]> {
  const s = await store('kv');
  const range = prefix ? IDBKeyRange.bound(prefix, prefix + '\uffff') : undefined;
  return request<KvRow[]>(s.getAll(range));
}

/** Deletes every clip, audio blob and doc (kv is kept: voice colors and recipes survive a library clear). */
export async function clearLibrary(): Promise<void> {
  const tx = (await db()).transaction(['clips', 'audio', 'docs'], 'readwrite');
  for (const name of ['clips', 'audio', 'docs']) tx.objectStore(name).clear();
  await committed(tx);
}
