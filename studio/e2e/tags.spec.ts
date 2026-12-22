import { expect, test } from '@playwright/test';
import { fakeRequests, resetFake } from './helpers';

test.beforeEach(async ({ request }) => {
  await resetFake(request);
});

test('a pause from the [ menu renders as a pill and turns Pause marks on', async ({ page, request }) => {
  await page.goto('/#/speak');
  const script = page.getByRole('textbox', { name: 'Script' });
  await script.click();
  await script.pressSequentially('Wait ');
  await page.keyboard.type('[');
  await page.getByRole('listbox', { name: 'Insert a tag' }).getByRole('option', { name: /\[pause:0\.5\]/ }).click();
  await script.pressSequentially(' then go.');

  await expect(page.locator('.mirror .pill', { hasText: '[pause:0.5]' })).toBeVisible();
  await expect(page.getByRole('switch', { name: 'Pause marks' })).toBeChecked();
  await expect(page.getByText('Pause marks on: the model reads [pause] tags as timed gaps')).toBeVisible();

  await page.getByRole('button', { name: /^Generate/ }).click();
  await expect(page.locator('article[data-take]')).toHaveCount(1);
  const [speech] = await fakeRequests(request, '/v1/audio/speech');
  expect(speech.body.pauses).toBe(true);
  expect(String(speech.body.input)).toContain('[pause:0.5]');
});

test('a sound from the [ menu renders as a pill and is sent as written', async ({ page, request }) => {
  await page.goto('/#/speak');
  const script = page.getByRole('textbox', { name: 'Script' });
  await script.click();
  await script.pressSequentially("That's hilarious! ");
  await page.keyboard.type('[laugh');
  await expect(page.getByRole('listbox', { name: 'Insert a tag' }).getByRole('option')).toHaveText([/\[Laughter\]/]);
  await page.keyboard.press('Enter');
  await script.pressSequentially(' Okay.');

  await expect(page.locator('.mirror .pill.snd', { hasText: '[Laughter]' })).toBeVisible();
  await page.getByRole('button', { name: /^Generate/ }).click();
  await expect(page.locator('article[data-take]')).toHaveCount(1);
  const [speech] = await fakeRequests(request, '/v1/audio/speech');
  expect(String(speech.body.input)).toContain("That's hilarious! [Laughter] Okay.");
});
