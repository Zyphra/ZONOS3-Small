/**
 * Library export/import as a zip: `zonos3-studio.json` = {version: 1, exported, clips, docs, kv} plus
 * `audio/<id>.<ext>` per clip.
 */
import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from 'fflate';
import { loadClips } from './clips.svelte';
import * as db from './db';
import type { ClipMeta, DocRecord } from './types';

const MANIFEST = 'zonos3-studio.json';

interface Manifest {
  version: 1;
  exported: string;
  clips: ClipMeta[];
  docs: DocRecord[];
  kv: db.KvRow[];
}

const EXT: Record<string, string> = {
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/wave': 'wav',
  'audio/webm': 'webm',
  'audio/ogg': 'ogg',
  'audio/mp4': 'm4a',
  'audio/mpeg': 'mp3',
  'audio/flac': 'flac',
  'audio/x-flac': 'flac',
  'audio/aac': 'aac',
};

const extOf = (mime: string) => EXT[mime.split(';')[0].trim().toLowerCase()] ?? 'bin';

/** The whole library, or only the clips `ids` (then without docs and kv). */
export async function exportLibrary(ids?: string[]): Promise<Blob> {
  const all = await db.listClips();
  const clips = ids ? all.filter((c) => ids.includes(c.id)) : all;
  const files: Zippable = {};
  for (const c of clips) {
    const blob = await db.getAudio(c.id);
    if (blob) files[`audio/${c.id}.${extOf(c.mime)}`] = [new Uint8Array(await blob.arrayBuffer()), { level: 0 }];
  }
  const manifest: Manifest = {
    version: 1,
    exported: new Date().toISOString(),
    clips,
    docs: ids ? [] : await db.listDocs(),
    kv: ids ? [] : await db.kvList(),
  };
  files[MANIFEST] = strToU8(JSON.stringify(manifest));
  return new Blob([zipSync(files)], { type: 'application/zip' });
}

/** Merges an exported library; clips, docs and kv keys that already exist are skipped. Reloads the shelf. */
export async function importLibrary(file: Blob): Promise<{ clips: number; docs: number; skipped: number }> {
  const entries = unzipSync(new Uint8Array(await file.arrayBuffer()));
  const raw = entries[MANIFEST];
  if (!raw) throw new Error('Not a Zonos3 Studio library: zonos3-studio.json is missing');
  const manifest = JSON.parse(strFromU8(raw)) as Partial<Manifest>;
  if (manifest.version !== 1) throw new Error('Unsupported library version');
  const audio = new Map<string, Uint8Array>();
  for (const [path, bytes] of Object.entries(entries)) {
    const m = /^audio\/([^/.]+)\.[^/]+$/.exec(path);
    if (m) audio.set(m[1], bytes);
  }
  let clips = 0;
  let docs = 0;
  let skipped = 0;
  for (const meta of manifest.clips ?? []) {
    const bytes = audio.get(meta.id);
    if (!bytes || (await db.getClip(meta.id))) {
      skipped++;
      continue;
    }
    await db.putClip(meta, new Blob([bytes as Uint8Array<ArrayBuffer>], { type: meta.mime }));
    clips++;
  }
  for (const doc of manifest.docs ?? []) {
    if (await db.getDoc(doc.id)) {
      skipped++;
      continue;
    }
    await db.putDoc(doc);
    docs++;
  }
  for (const row of manifest.kv ?? []) {
    if ((await db.kvGet(row.key)) === undefined) await db.kvSet(row.key, row.value);
  }
  await loadClips();
  return { clips, docs, skipped };
}
