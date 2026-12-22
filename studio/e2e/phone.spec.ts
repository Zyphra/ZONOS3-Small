import { expect, test } from '@playwright/test';
import { resetFake } from './helpers';

test.beforeEach(async ({ request }) => {
  await resetFake(request);
});

test('the phone tab bar shows, and More → Sound navigates', async ({ page }) => {
  await page.goto('/');
  const tabs = page.getByRole('navigation', { name: 'Workspaces' });
  await expect(tabs).toBeVisible();
  for (const name of ['Speak', 'Converse', 'Listen', 'Shelf', 'More']) await expect(tabs.getByText(name, { exact: true })).toBeVisible();

  await tabs.getByRole('button', { name: 'More' }).click();
  const sheet = page.getByRole('dialog', { name: 'More' });
  await expect(sheet).toBeVisible();
  await sheet.getByRole('link', { name: 'Sound' }).click();

  await expect(page).toHaveURL(/#\/sound$/);
  await expect(sheet).toBeHidden();
  await expect(tabs.getByRole('button', { name: 'More' })).toHaveAttribute('aria-current', 'page');
});
