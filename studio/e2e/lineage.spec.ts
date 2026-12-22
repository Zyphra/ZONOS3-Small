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

test('the Lineage view nests the translated clip and the translation note under their source', async ({ page }) => {
  await upload(page, 'hello');
  await page.getByRole('option', { name: /^hello, Upload/ }).getByRole('button', { name: 'Actions for hello' }).click();
  await page.getByRole('menuitem', { name: 'Speak translation in this voice…' }).click();
  await page.getByLabel('Language').selectOption('French');
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(page.getByRole('option', { name: /^hello · French, Speech/ })).toBeVisible();

  await page.getByRole('radio', { name: 'Lineage' }).click();
  // The root's list item: its own row links to "hello" (not the French child).
  const root = page.locator('xpath=//li[div/a[starts-with(normalize-space(.), "hello") and not(contains(., "French"))]]');
  await expect(root).toHaveCount(1);
  await expect(root.locator('a[href^="#/clip/"]', { hasText: 'hello · French' })).toBeVisible();
  await expect(root.locator('a[href^="#/listen/"]', { hasText: /\(French\) Hello there/ })).toBeVisible();
});
