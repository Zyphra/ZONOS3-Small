import { expect, test, type Page } from '@playwright/test';
import { fakeRequests, resetFake } from './helpers';

interface StoredClip {
  id: string;
  name: string;
  kind: string;
  duration: number;
  sources: string[];
  notes: { kind: string; text: string }[];
}

/** Every clip meta in IndexedDB. */
function storedClips(page: Page): Promise<StoredClip[]> {
  return page.evaluate(() => {
    const { promise, resolve, reject } = Promise.withResolvers<StoredClip[]>();
    const open = indexedDB.open('zonos3-studio');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const req = open.result.transaction('clips').objectStore('clips').getAll();
      req.onsuccess = () => {
        open.result.close();
        resolve(req.result as StoredClip[]);
      };
      req.onerror = () => reject(req.error);
    };
    return promise;
  });
}

test.beforeEach(async ({ request }) => {
  await resetFake(request);
});

test('generate a sound with its caption check, then extend, keep and stitch it', async ({ page, request }) => {
  await page.goto('/#/sound');
  await expect(page.getByRole('status', { name: /Server: Ready/ })).toBeVisible();

  // Generate 4 s.
  await page.getByRole('textbox', { name: 'Prompt' }).fill('Rain on a tin roof');
  await page.getByRole('slider', { name: 'Length' }).fill('4');
  await page.getByRole('button', { name: /^Generate/ }).click();

  const card = page.getByRole('article', { name: 'Rain on a tin roof' });
  await expect(card).toContainText('Heard as');
  await expect(card).toContainText('Rain falling on a tin roof.');
  await expect(card).toContainText('Sound · 4.0 s');
  await expect(card.getByRole('group', { name: /Then… next steps/ })).toContainText('More like this');

  const gens = await fakeRequests(request, '/v1/audio/generations');
  expect(gens).toHaveLength(1);
  expect(gens[0].body).toMatchObject({
    prompt: 'Rain on a tin roof\nDuration: 4 s.',
    max_seconds: 7,
    response_format: 'pcm',
    stream_format: 'sse',
  });
  expect(typeof gens[0].body.seed).toBe('number');

  const sound = (await storedClips(page)).find((c) => c.kind === 'sound');
  expect(sound).toBeDefined();
  expect(sound?.notes.find((n) => n.kind === 'caption')?.text).toBe('Rain falling on a tin roof.');

  // Continue it: source = the generated sound, Extend +4 s, Keep, Stitch.
  await page.getByRole('radio', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Choose from shelf' }).click();
  await page.getByRole('dialog').getByRole('option', { name: /Rain on a tin roof/ }).click();
  await page.getByRole('slider', { name: 'Extend by' }).fill('4');
  await page.getByRole('button', { name: /^Extend \+4 s/ }).click();

  const ext = page.getByRole('article', { name: 'Extension 1 · pending' });
  await expect(ext).toContainText('Rain falling on a tin roof.');
  await ext.getByRole('button', { name: 'Keep' }).click();
  await expect(page.getByRole('article', { name: 'Extension 1 · kept' })).toBeVisible();

  const conts = await fakeRequests(request, '/v1/audio/continuations');
  expect(conts).toHaveLength(1);
  expect(conts[0].body).toMatchObject({ max_seconds: '4', response_format: 'pcm', stream_format: 'sse' });

  await page.getByRole('button', { name: /^Stitch: source \+ 1 kept/ }).click();
  await expect(page.getByRole('article', { name: /stitched$/ })).toBeVisible();

  const all = await storedClips(page);
  const stitch = all.find((c) => c.kind === 'stitch');
  const extension = all.find((c) => c.kind === 'continuation');
  expect(stitch).toBeDefined();
  expect(stitch?.duration).toBeGreaterThan(7.8);
  expect(stitch?.duration).toBeLessThan(8.2);
  expect(stitch?.sources).toEqual([sound?.id, extension?.id]);
});
