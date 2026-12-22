import { expect, test } from '@playwright/test';
import { fakeRequests, resetFake } from './helpers';

test.beforeEach(async ({ request }) => {
  await resetFake(request);
});

test('Pace × Energy renders nine cells on one seed; Adopt takes the cell instructions', async ({ page, request }) => {
  await page.goto('/#/speak');
  await page.getByRole('textbox', { name: 'Script' }).fill('We leave at seven.');
  await page.getByRole('textbox', { name: 'Instructions' }).fill('A narrator.');
  await page.getByRole('button', { name: 'Delivery grid' }).click();
  await page.getByLabel('Dimension A').selectOption('Pace');
  await page.getByLabel('Dimension B (optional)').selectOption('Energy');
  await page.getByRole('button', { name: 'Render grid' }).click();

  const grid = page.getByRole('table', { name: 'Delivery grid: Pace × Energy' });
  await expect(grid.getByRole('button', { name: /^Audition / })).toHaveCount(9);
  await expect(grid.locator('button.aud:not([disabled])')).toHaveCount(9);

  const speech = await fakeRequests(request, '/v1/audio/speech');
  expect(speech).toHaveLength(9);
  expect(new Set(speech.map((r) => r.body.seed)).size).toBe(1);
  const instructions = speech.map((r) => r.body.instructions);
  expect(instructions).toContain('A narrator. Slow pace. Excited, high energy.');
  expect(instructions).toContain('A narrator.');

  const cell = grid.getByRole('group', { name: 'slow · excited' });
  await expect(cell.getByRole('button', { name: 'Adopt' })).toBeVisible();
  await cell.hover();
  await cell.getByRole('button', { name: 'Adopt' }).click();
  await expect(page.getByRole('textbox', { name: 'Instructions' })).toHaveValue('A narrator. Slow pace. Excited, high energy.');
  await expect(cell.getByText('Adopted')).toBeVisible();
});
