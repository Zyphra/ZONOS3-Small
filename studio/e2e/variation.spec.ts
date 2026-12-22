import { expect, test } from '@playwright/test';
import { fakeRequests, resetFake } from './helpers';

test.beforeEach(async ({ request }) => {
  await resetFake(request);
});

test('Steady sends T 0.6 / p 0.6, Balanced sends neither', async ({ page, request }) => {
  await page.goto('/#/speak');
  await page.getByRole('textbox', { name: 'Script' }).fill('Steady as she goes.');
  const variation = page.getByRole('radiogroup', { name: 'Variation', exact: true });

  await variation.getByRole('radio', { name: 'Steady' }).click();
  await page.getByRole('button', { name: /^Generate/ }).click();
  await expect(page.locator('article[data-take]')).toHaveCount(1);

  await variation.getByRole('radio', { name: 'Balanced' }).click();
  await page.getByRole('button', { name: /^Generate/ }).click();
  await expect(page.locator('article[data-take]')).toHaveCount(2);

  const [steady, balanced] = await fakeRequests(request, '/v1/audio/speech');
  expect(steady.body.temperature).toBe(0.6);
  expect(steady.body.top_p).toBe(0.6);
  expect(balanced.body).not.toHaveProperty('temperature');
  expect(balanced.body).not.toHaveProperty('top_p');
});
