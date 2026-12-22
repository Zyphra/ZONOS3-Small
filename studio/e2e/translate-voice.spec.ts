import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fakeRequests, FIXTURE, resetFake } from './helpers';

/** Uploads the fixture through Listen's input card as `<name>.wav`; resolves once its shelf card shows. */
async function upload(page: Page, name: string) {
  await page.goto('/#/listen');
  await page.getByTestId('listen-file').setInputFiles({ name: `${name}.wav`, mimeType: 'audio/wav', buffer: readFileSync(FIXTURE) });
  await expect(page.getByRole('option', { name: new RegExp(`^${name}, Upload`) })).toBeVisible();
}

test.beforeEach(async ({ request }) => {
  await resetFake(request);
});

test('the shelf menu speaks a translation in the clip’s own voice', async ({ page, request }) => {
  await upload(page, 'hello');
  await page.getByRole('option', { name: /^hello, Upload/ }).getByRole('button', { name: 'Actions for hello' }).click();
  await page.getByRole('menuitem', { name: 'Speak translation in this voice…' }).click();
  await page.getByLabel('Language').selectOption('French');
  await page.getByRole('button', { name: 'Run', exact: true }).click();

  await expect(page.getByRole('option', { name: /^hello · French, Speech/ })).toBeVisible();
  const translations = await fakeRequests(request, '/v1/audio/translations');
  expect(translations.at(-1)?.body.language).toBe('French');
  const speech = await fakeRequests(request, '/v1/audio/speech');
  expect(speech).toHaveLength(1);
  expect(String(speech[0].body.ref_audio)).toMatch(/^data:audio\/wav;base64,/);
  expect(String(speech[0].body.input)).toMatch(/^\(French\) /);
});
