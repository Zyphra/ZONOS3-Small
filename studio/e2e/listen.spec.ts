import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fakeRequests, FIXTURE, resetFake } from './helpers';

interface StoredDialogue {
  kind: string;
  data: { cast: { id: string; name: string }[]; lines: { castId: string; text: string }[] };
}

test.beforeEach(async ({ request }) => {
  await resetFake(request);
});

test('transcribe an upload, rename a speaker, re-speak as a dialogue', async ({ page, request }) => {
  await page.goto('/#/listen');
  await page.getByTestId('listen-file').setInputFiles({ name: 'hello.wav', mimeType: 'audio/wav', buffer: readFileSync(FIXTURE) });
  await expect(page.getByRole('button', { name: 'Change clip' })).toBeVisible();
  await expect(page).toHaveURL(/#\/listen\/[^/?]+$/);

  await page.getByRole('button', { name: 'Transcribe', exact: true }).click();
  const transcript = page.getByRole('tabpanel').locator('[data-material="text"]').first();
  await expect(transcript.getByRole('button', { name: 'Speaker 1' })).toBeVisible();
  await expect(transcript.getByRole('button', { name: 'Speaker 2' })).toBeVisible();
  await expect(transcript).toContainText('Hello there, how are you?');
  const [req] = await fakeRequests(request, '/v1/audio/transcriptions');
  expect(req.body.speaker_labels).toBe('true');

  await transcript.getByRole('button', { name: 'Speaker 1' }).click();
  await page.getByLabel('Name for speaker 1').fill('Ana');
  await page.getByLabel('Name for speaker 1').press('Enter');
  await expect(transcript.getByRole('button', { name: 'Ana' })).toBeVisible();
  await expect(transcript.getByRole('button', { name: 'Speaker 1' })).toHaveCount(0);

  await page.getByRole('group', { name: 'Transcript actions' }).getByRole('button', { name: 'Re-speak' }).click();
  await expect(page).toHaveURL(/#\/dialogue\/[^/?]+$/);
  const docId = decodeURIComponent(page.url().split('#/dialogue/')[1]);

  // The Dialogue workspace is built separately; the doc itself is checked in IndexedDB.
  const doc = await page.evaluate((id) => {
    const { promise, resolve, reject } = Promise.withResolvers<StoredDialogue | undefined>();
    const open = indexedDB.open('zonos3-studio');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const get = open.result.transaction('docs').objectStore('docs').get(id);
      get.onsuccess = () => resolve(get.result as StoredDialogue | undefined);
      get.onerror = () => reject(get.error);
    };
    return promise;
  }, docId);
  expect(doc?.kind).toBe('dialogue');
  expect(doc?.data.lines).toHaveLength(2);
  expect(doc?.data.cast.map((c) => c.name)).toEqual(['Ana', 'Speaker 2']);
  expect(doc?.data.lines.map((l) => l.text)).toEqual(['Hello there, how are you?', 'I am fine, thank you.']);
});
