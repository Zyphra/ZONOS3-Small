import { expect, test } from '@playwright/test';
import { fakeRequests, resetFake } from './helpers';

test.beforeEach(async ({ request }) => {
  await resetFake(request);
});

test('Continue streams a highlighted continuation; Read aloud makes a speech clip', async ({ page, request }) => {
  await page.goto('/#/text');
  await expect(page.getByText(/Ready/).first()).toBeVisible();

  const doc = page.getByRole('textbox', { name: 'Document' });
  await doc.fill('The lighthouse keeper had not seen a ship in eleven years, until');
  await page.getByRole('button', { name: /^Continue/ }).click();

  await expect(doc).toHaveValue('The lighthouse keeper had not seen a ship in eleven years, until and the story went on.');
  await expect(page.locator('mark.cont')).toHaveText(' and the story went on.');

  const completions = await fakeRequests(request, '/v1/completions');
  expect(completions).toHaveLength(1);
  expect(completions[0].body).toMatchObject({
    prompt: 'The lighthouse keeper had not seen a ship in eleven years, until',
    max_tokens: 200,
    temperature: 0.8,
    top_p: 0.95,
    repetition_penalty: 1.3,
    stream: true,
  });

  // Undo removes the continuation; a second Continue brings it back and Accept keeps it with a Then… strip.
  await page.getByRole('button', { name: 'Undo continuation' }).click();
  await expect(doc).toHaveValue('The lighthouse keeper had not seen a ship in eleven years, until');
  await page.keyboard.press('Control+Enter');
  await expect(page.locator('mark.cont')).toHaveText(' and the story went on.');
  await page.getByRole('button', { name: 'Accept' }).click();
  await expect(page.locator('mark.cont')).toHaveCount(0);
  const then = page.getByRole('group', { name: /Then… next steps for the accepted continuation/ });
  await expect(then.getByRole('button')).toHaveText(['Speak in voice…', 'Send to Dialogue', 'Open in Speak']);

  // Read aloud the whole document.
  await page.getByRole('button', { name: 'Read aloud' }).click();
  await page.getByRole('dialog', { name: 'Read aloud' }).getByRole('button', { name: 'Read', exact: true }).click();
  const shelf = page.getByRole('complementary', { name: 'Clip shelf' });
  await expect(shelf.locator('[data-clip-id]').filter({ hasText: 'The lighthouse keeper' })).toHaveCount(1);
  await expect(page.getByRole('region', { name: 'Read aloud result' })).toBeVisible();

  const speech = await fakeRequests(request, '/v1/audio/speech');
  expect(speech).toHaveLength(1);
  expect(speech[0].body.input).toBe('The lighthouse keeper had not seen a ship in eleven years, until and the story went on.');
  expect(speech[0].body).toMatchObject({ response_format: 'pcm', stream_format: 'sse' });
});
