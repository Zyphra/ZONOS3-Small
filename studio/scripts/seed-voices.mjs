#!/usr/bin/env node
// Registers the starter voices (studio/src/data/starter-voices.json) on an inference server, from the picked
// reference clips in picks.json. Each reference is transcribed by the server for its ref_text. Zero dependencies.
import { access, readFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const USAGE = `usage: node scripts/seed-voices.mjs --upstream <url> [--picks <picks.json>] [--roster <starter-voices.json>]
                                   [--api-key-file <path>] [--only <name,name>]
                                   [--replace] [--dry-run]
  --upstream          inference server base URL (or env ZONOS3_UPSTREAM)
  --api-key-file      file whose first non-empty, non-# line is the API key (or env ZONOS3_API_KEY)
  --only              register only these roster names
  --replace           delete and re-register voices that already exist on the server
  --dry-run           check picks and list what would be registered; send no changes`;
const DEFAULT_PICKS =
  '/mnt/mfs/datasets/tts/msr_utmos_zv3sub10/conversation_dashboard_43_gaps_20261204/picks.json';
const SPEAKER_TAG = /\[(?:backchannel:)?speaker[: ]\d{1,2}\]/g;
const AUDIO_TYPES = { '.flac': 'audio/flac', '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg' };

function usageError(message) {
  console.error(`${message}\n${USAGE}`);
  process.exit(2);
}

let args;
try {
  args = parseArgs({
    options: {
      upstream: { type: 'string' },
      picks: { type: 'string', default: DEFAULT_PICKS },
      roster: { type: 'string' },
      'api-key-file': { type: 'string' },
      only: { type: 'string' },
      replace: { type: 'boolean', default: false },
      'dry-run': { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h' },
    },
  }).values;
} catch (e) {
  usageError(e.message);
}
if (args.help) {
  console.log(USAGE);
  process.exit(0);
}
const upstreamRaw = args.upstream || process.env.ZONOS3_UPSTREAM;
if (!upstreamRaw) usageError('--upstream is required');
const base = upstreamRaw.replace(/\/+$/, '');
const dryRun = args['dry-run'];

async function readJsonFile(file, what) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch (e) {
    console.error(`cannot read ${what} ${file}: ${e.code ?? e.message}`);
    process.exit(1);
  }
}

async function readSecret(file, option) {
  let text;
  try {
    text = await readFile(file, 'utf8');
  } catch (e) {
    usageError(`cannot read ${option}: ${e.code ?? e.message}`);
  }
  const line = text.split(/\r?\n/).map((l) => l.trim()).find((l) => l && !l.startsWith('#'));
  if (!line) usageError(`${option} ${file} holds no key`);
  return line;
}

const apiKey = args['api-key-file']
  ? await readSecret(args['api-key-file'], '--api-key-file')
  : process.env.ZONOS3_API_KEY || null;
const auth = apiKey ? { authorization: `Bearer ${apiKey}` } : {};
const rosterPath = args.roster ?? fileURLToPath(new URL('../src/data/starter-voices.json', import.meta.url));
const roster = await readJsonFile(rosterPath, 'roster');
const picks = await readJsonFile(args.picks, 'picks');

let voices = roster.voices;
if (args.only) {
  const wanted = args.only.split(',').map((s) => s.trim()).filter(Boolean);
  const unknown = wanted.filter((n) => !voices.some((v) => v.name === n));
  if (unknown.length) usageError(`--only: not in the roster: ${unknown.join(', ')}`);
  voices = voices.filter((v) => wanted.includes(v.name));
}

class Failure extends Error {}

/** Calls the upstream; non-2xx becomes a Failure carrying the server's error.message. */
async function call(method, route, body) {
  let res;
  try {
    res = await fetch(base + route, { method, headers: auth, body });
  } catch (e) {
    throw new Failure(`network error: ${e.cause?.code ?? e.message}`);
  }
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    // not JSON
  }
  if (!res.ok) throw new Failure(json?.error?.message ?? `HTTP ${res.status}: ${text.slice(0, 200)}`);
  return json;
}

let existing;
try {
  const list = await call('GET', '/v1/audio/voices');
  existing = new Set(list.voices ?? []);
} catch (e) {
  console.error(`cannot list voices on ${base}: ${e.message}`);
  process.exit(1);
}

const counts = { registered: 0, skipped: 0, failed: 0, would: 0 };

for (const voice of voices) {
  const [lang, gender] = String(voice.pick).split('/');
  const pick = picks?.picks?.[lang]?.[gender];
  let status, refText = '';
  try {
    if (!pick) throw new Failure(`pick ${voice.pick} not in picks.json`);
    if (pick.id !== voice.pickId) throw new Failure(`picks.json changed for ${voice.pick}`);
    try {
      await access(pick.audio_path, constants.R_OK);
    } catch (e) {
      throw new Failure(`${e.code ?? e.message}: ${pick.audio_path}`);
    }
    if (existing.has(voice.name) && !args.replace) {
      status = 'exists, skipped';
    } else if (dryRun) {
      status = 'would register';
    } else {
      if (existing.has(voice.name)) await call('DELETE', `/v1/audio/voices/${encodeURIComponent(voice.name)}`);
      const filename = path.basename(pick.audio_path);
      const type = AUDIO_TYPES[path.extname(filename).toLowerCase()] ?? 'application/octet-stream';
      const audio = new Blob([await readFile(pick.audio_path)], { type });

      const asr = new FormData();
      asr.append('file', audio, filename);
      asr.append('speaker_labels', 'false');
      asr.append('response_format', 'json');
      const { text } = await call('POST', '/v1/audio/transcriptions', asr);
      refText = String(text ?? '').replace(SPEAKER_TAG, ' ').replace(/\s+/g, ' ').trim();

      const form = new FormData();
      form.append('name', voice.name);
      form.append('consent', 'yes');
      form.append('audio_sample', audio, filename);
      form.append('ref_text', refText);
      await call('POST', '/v1/audio/voices', form);
      status = 'registered';
    }
  } catch (e) {
    if (!(e instanceof Failure)) throw e;
    status = `failed: ${e.message}`;
  }
  if (status === 'registered') counts.registered++;
  else if (status === 'exists, skipped') counts.skipped++;
  else if (status === 'would register') counts.would++;
  else counts.failed++;
  const seconds = pick?.reference_seconds != null ? `${pick.reference_seconds}s` : '?s';
  console.log([voice.name, voice.pick, seconds, status, refText.slice(0, 60)].join('\t'));
}

const summary = `registered ${counts.registered} · skipped ${counts.skipped} · failed ${counts.failed}`;
console.log(dryRun ? `${summary} · would register ${counts.would}` : summary);
process.exit(counts.failed > 0 ? 1 : 0);
