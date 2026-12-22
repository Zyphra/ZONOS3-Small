// node --test test/seed-voices.test.mjs — scripts/seed-voices.mjs against test/fake-upstream.mjs.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const SCRIPT = here('../scripts/seed-voices.mjs');
const FAKE = here('./fake-upstream.mjs');
const HELLO = here('./fixtures/hello.wav');
const FAKE_TRANSCRIPT = 'Hello there, how are you? I am fine, thank you.';

let tmp, fake, base, picksPath, rosterPath;

const ids = { female: 'a'.repeat(64), male: 'b'.repeat(64) };
const roster = (maleId = ids.male) => ({
  languages: { en: { name: 'English', native: 'English' } },
  voices: [
    { name: 'harper', display: 'Harper', lang: 'en', gender: 'female', age: 33, blurb: 'b', tags: [], pick: 'en/female', pickId: ids.female },
    { name: 'callum', display: 'Callum', lang: 'en', gender: 'male', age: 30, blurb: 'b', tags: [], pick: 'en/male', pickId: maleId },
  ],
});

function seed(rosterFile) {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [SCRIPT, '--upstream', base, '--picks', picksPath, '--roster', rosterFile],
      { env: { ...process.env, ZONOS3_API_KEY: '', ZONOS3_UPSTREAM: '' } },
      (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout, stderr }),
    );
  });
}

const requests = async () => (await fetch(`${base}/__fake/requests`)).json();

before(async () => {
  tmp = await mkdtemp(path.join(tmpdir(), 'zs-seed-'));
  picksPath = path.join(tmp, 'picks.json');
  rosterPath = path.join(tmp, 'roster.json');
  const pick = (id) => ({ id, audio_path: HELLO, reference_seconds: 3, transcript: 'cut mid-sentence and' });
  await writeFile(picksPath, JSON.stringify({ picks: { en: { female: pick(ids.female), male: pick(ids.male) } } }));
  await writeFile(rosterPath, JSON.stringify(roster()));

  fake = spawn(process.execPath, [FAKE, '--port', '0'], { stdio: ['ignore', 'pipe', 'inherit'] });
  fake.stdout.setEncoding('utf8');
  const port = await new Promise((resolve, reject) => {
    let out = '';
    fake.stdout.on('data', (d) => {
      out += d;
      const m = /^listening (\d+)$/m.exec(out);
      if (m) resolve(Number(m[1]));
    });
    fake.once('exit', (code) => reject(new Error(`fake upstream exited ${code}`)));
  });
  base = `http://127.0.0.1:${port}`;
});

after(async () => {
  if (fake && fake.exitCode === null) {
    fake.kill('SIGTERM');
    await once(fake, 'exit');
  }
  await rm(tmp, { recursive: true, force: true });
});

test('first run registers both voices with consent and the stripped transcript as ref_text', async () => {
  const { code, stdout } = await seed(rosterPath);
  assert.equal(code, 0, stdout);
  const lines = stdout.trim().split('\n');
  assert.deepEqual(lines.slice(0, 2).map((l) => l.split('\t').slice(0, 4)), [
    ['harper', 'en/female', '3s', 'registered'],
    ['callum', 'en/male', '3s', 'registered'],
  ]);
  assert.equal(lines.at(-1), 'registered 2 · skipped 0 · failed 0');

  const reqs = await requests();
  const asr = reqs.filter((r) => r.route === '/v1/audio/transcriptions');
  assert.equal(asr.length, 2);
  assert.equal(asr[0].body.speaker_labels, 'false');
  const created = reqs.filter((r) => r.route === '/v1/audio/voices' && r.method === 'POST');
  assert.deepEqual(created.map((r) => r.body.name), ['harper', 'callum']);
  for (const r of created) {
    assert.equal(r.body.consent, 'yes');
    assert.equal(r.body.ref_text, FAKE_TRANSCRIPT);
    assert.ok(r.body.audio_sample.size > 0);
  }
  const listed = await (await fetch(`${base}/v1/audio/voices`)).json();
  assert.deepEqual(listed.voices, ['default', 'callum', 'harper']);
});

test('second run skips existing voices and makes no POST', async () => {
  await fetch(`${base}/__fake/reset`, { method: 'POST', body: JSON.stringify({ voices: ['harper', 'callum'] }) });
  const { code, stdout } = await seed(rosterPath);
  assert.equal(code, 0, stdout);
  const lines = stdout.trim().split('\n');
  assert.deepEqual(lines.slice(0, 2).map((l) => l.split('\t')[3]), ['exists, skipped', 'exists, skipped']);
  assert.equal(lines.at(-1), 'registered 0 · skipped 2 · failed 0');
  assert.deepEqual((await requests()).filter((r) => r.method === 'POST'), []);
});

test('a pickId mismatch fails that voice and exits 1', async () => {
  await fetch(`${base}/__fake/reset`, { method: 'POST' });
  const bad = path.join(tmp, 'roster-bad.json');
  await writeFile(bad, JSON.stringify(roster('c'.repeat(64))));
  const { code, stdout } = await seed(bad);
  assert.equal(code, 1);
  assert.match(stdout, /^callum\ten\/male\t3s\tfailed: picks\.json changed for en\/male/m);
  assert.match(stdout, /^harper\ten\/female\t3s\tregistered/m);
  assert.equal(stdout.trim().split('\n').at(-1), 'registered 1 · skipped 0 · failed 1');
});
