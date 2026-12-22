import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { FIXTURE, resetFake } from './helpers';

/** Uploads the fixture through Listen's input card as `<name>.wav`; resolves once its shelf card shows. */
async function upload(page: Page, name: string) {
  await page.goto('/#/listen');
  await page.getByTestId('listen-file').setInputFiles({ name: `${name}.wav`, mimeType: 'audio/wav', buffer: readFileSync(FIXTURE) });
  await expect(page.getByRole('option', { name: new RegExp(`^${name}, Upload`) })).toBeVisible();
}

test.beforeEach(async ({ request }) => {
  await resetFake(request);
});

test('clips survive a reload, and a library zip round-trips through clear and import', async ({ page }) => {
  await upload(page, 'hello');
  await upload(page, 'second');
  const hello = page.getByRole('option', { name: /^hello, Upload/ });
  const second = page.getByRole('option', { name: /^second, Upload/ });

  await page.reload();
  await expect(hello).toBeVisible();
  await expect(second).toBeVisible();

  await page.goto('/#/settings');
  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export library (zip)' }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toBe('zonos3-studio.zip');
  const zipPath = await download.path();

  await page.getByRole('button', { name: 'Clear library…' }).click();
  await page.getByRole('dialog', { name: 'Clear library' }).getByRole('button', { name: 'Clear library' }).click();
  await expect(page.getByText('Library cleared')).toBeVisible();
  await expect(hello).toHaveCount(0);
  await expect(second).toHaveCount(0);

  await page.getByLabel('Library zip to import').setInputFiles(zipPath);
  await expect(page.getByText(/Imported 2 clips, \d+ documents \(0 skipped\)/)).toBeVisible();
  await expect(hello).toBeVisible();
  await expect(second).toBeVisible();

  // The audio came back too: the clip plays from its restored bytes.
  await page.reload();
  await hello.getByRole('button', { name: 'Play hello' }).click();
  await expect(page.getByRole('button', { name: 'Pause hello' })).toBeVisible();
});
