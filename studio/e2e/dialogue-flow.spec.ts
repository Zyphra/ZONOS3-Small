import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fakeRequests, FIXTURE, resetFake } from './helpers';

test.beforeEach(async ({ request }) => {
  await resetFake(request);
});

test('flow mode renders in order with the earlier line as history; Export WAV downloads', async ({ page, request }) => {
  // One uploaded clip serves as the voice of both cast members.
  await page.goto('/#/listen');
  await page.getByTestId('listen-file').setInputFiles({ name: 'hello.wav', mimeType: 'audio/wav', buffer: readFileSync(FIXTURE) });
  await expect(page).toHaveURL(/#\/listen\/[^/?]+$/);

  await page.goto('/#/dialogue');
  const members = page.getByTestId('cast-member');
  await expect(members).toHaveCount(2);
  for (const i of [0, 1]) {
    await members.nth(i).getByRole('button', { name: /^Voice of / }).click();
    await page.getByRole('option', { name: /^Clip…/ }).click();
    await page.getByRole('listbox', { name: 'Shelf clips' }).getByRole('option').first().click();
    await page.keyboard.press('Escape');
    await expect(members.nth(i).getByRole('button', { name: /^Voice of / })).not.toHaveAccessibleName(/Default$/);
  }

  await page.getByRole('button', { name: 'Add line' }).click();
  await page.getByRole('button', { name: 'Add line' }).click();
  await page.getByLabel('Line 1 text').fill('Okay, here is the plan.');
  await page.getByLabel('Line 2 text').fill('Seven? On a Saturday?');

  await page.getByRole('switch', { name: /^Flow \(experimental\)/ }).check();
  await page.getByRole('button', { name: /^Render all/ }).click();
  await expect(page.getByRole('group', { name: 'Takes of line 2' })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole('group', { name: 'Takes of line 1' })).toBeVisible();

  const speech = await fakeRequests(request, '/v1/audio/speech');
  expect(speech).toHaveLength(2);
  const [first, second] = speech.map((r) => r.body as { input: string; ref_audio?: string; references?: unknown[]; history?: { speaker: number; text: string; audio?: string }[] });
  expect(first.input).toBe('[speaker:1]Okay, here is the plan.');
  expect(first.history ?? []).toHaveLength(0);
  expect(first.ref_audio?.startsWith('data:audio/wav;base64,')).toBe(true);
  expect(first.references).toHaveLength(1);
  expect(second.input.startsWith('[speaker:2]')).toBe(true);
  expect(second.history).toHaveLength(1);
  expect(second.history?.[0].speaker).toBe(1);
  expect(second.history?.[0].text).toBe('Okay, here is the plan.');
  expect(second.history?.[0].audio?.startsWith('data:audio/wav;base64,')).toBe(true);

  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export WAV' }).click();
  expect((await download).suggestedFilename()).toMatch(/\.wav$/);
});
