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

test('Made by shows the translate-voice chain and runs it on another clip', async ({ page, request }) => {
  await upload(page, 'hello');
  await upload(page, 'second');

  await page.getByRole('option', { name: /^hello, Upload/ }).getByRole('button', { name: 'Actions for hello' }).click();
  await page.getByRole('menuitem', { name: 'Speak translation in this voice…' }).click();
  await page.getByLabel('Language').selectOption('French');
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  const made = page.getByRole('option', { name: /^hello · French, Speech/ });
  await expect(made).toBeVisible();

  await made.getByRole('button', { name: 'Actions for hello · French' }).click();
  await page.getByRole('menuitem', { name: 'Open', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'hello · French' })).toBeVisible();

  const madeBy = page.getByRole('region', { name: 'Made by' });
  await expect(madeBy.getByText('Translate · French')).toBeVisible();
  await expect(madeBy.getByText(/^Speak in voice/)).toBeVisible();
  await expect(madeBy.getByText('this clip')).toBeVisible();

  await madeBy.getByRole('button', { name: 'Run this on another clip…' }).click();
  await page.getByRole('dialog', { name: 'Run this on another clip' }).getByRole('option', { name: /second/ }).click();

  await expect(page.getByRole('option', { name: /^second · French, Speech/ })).toBeVisible();
  const translations = await fakeRequests(request, '/v1/audio/translations');
  expect(translations).toHaveLength(2);
  expect(translations[1].body.language).toBe('French');
  const speech = await fakeRequests(request, '/v1/audio/speech');
  expect(speech).toHaveLength(2);
  expect(String(speech[1].body.ref_audio)).toMatch(/^data:audio\/wav;base64,/);
});
