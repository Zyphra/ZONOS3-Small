import { expect, test } from '@playwright/test';
import { resetFake } from './helpers';

test.beforeEach(async ({ request }) => {
  await resetFake(request);
});

test('boots ready, and Voices offers the seed command when no starter voice is installed', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('status', { name: /Server: Ready/ })).toBeVisible();

  await page.goto('/#/voices');
  await expect(page.getByText("Starter voices aren't installed on this server.")).toBeVisible();
  const cmd = page.locator('.not-installed code');
  await expect(cmd).toContainText('node studio/scripts/seed-voices.mjs');
  await expect(cmd).toContainText('--upstream http://127.0.0.1:');
  await expect(page.getByText('No voices of your own yet. Make one from any clip.')).toBeVisible();
});
