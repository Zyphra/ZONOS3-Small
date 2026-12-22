import { expect, test } from '@playwright/test';
import { fakeRequests, resetFake } from './helpers';

test.beforeEach(async ({ request }) => {
  await resetFake(request);
});

test('two takes with Heard as and Best of N land on the shelf', async ({ page, request }, info) => {
  await page.goto('/#/speak');
  await page.getByRole('textbox', { name: 'Script' }).fill('Hello there, how are you?');
  await page.getByRole('radiogroup', { name: 'Variations' }).getByRole('radio', { name: '2' }).click();
  await page.getByRole('switch', { name: 'Best of N' }).check();
  await page.getByRole('button', { name: /^Generate/ }).click();

  const takes = page.locator('article[data-take]');
  await expect(takes).toHaveCount(2);
  await expect(takes.locator('canvas')).toHaveCount(2);
  await expect(takes.getByText('WER 0.0%')).toHaveCount(2);
  await expect(page.getByRole('button', { name: /^Unstar take/ })).toHaveCount(1);
  await expect(page.getByText('Kept A: closest to the script (WER 0.0%)')).toBeVisible();

  if (info.project.name === 'phone') await page.goto('/#/shelf');
  await expect(page.getByRole('option', { name: /^Hello there, how are you\?, Speech/ })).toHaveCount(2);

  const speech = await fakeRequests(request, '/v1/audio/speech');
  expect(speech).toHaveLength(2);
  expect(new Set(speech.map((r) => r.body.seed)).size).toBe(2);
  for (const r of speech) {
    expect(r.body.response_format).toBe('pcm');
    expect(r.body.stream_format).toBe('sse');
  }
});
