import { expect, test } from '@playwright/test';
import { fakeRequests, resetFake } from './helpers';

test.beforeEach(async ({ request }) => {
  await resetFake(request);
});

test('a director note makes three nested takes, the last one Wildcard', async ({ page, request }) => {
  await page.goto('/#/speak');
  await page.getByRole('textbox', { name: 'Script' }).fill('We leave at seven.');
  await page.getByRole('button', { name: /^Generate/ }).click();
  await expect(page.locator('article[data-take]')).toHaveCount(1);

  await page.getByRole('group', { name: "Director's notes for take A" }).getByRole('button', { name: 'Slower' }).click();
  const branch = page.getByRole('region', { name: 'Note "Slower" from take A' });
  await expect(branch.locator('article[data-take]')).toHaveCount(3);
  await expect(branch.locator('article[data-take="C"]')).toContainText('C · Wildcard');

  const noted = (await fakeRequests(request, '/v1/audio/speech')).filter((r) => String(r.body.instructions ?? '').endsWith('Speak more slowly.'));
  expect(noted).toHaveLength(3);
  const plain = noted.filter((r) => !('temperature' in r.body));
  const wild = noted.filter((r) => r.body.temperature === 1 && r.body.top_p === 0.9);
  expect(plain).toHaveLength(2);
  expect(wild).toHaveLength(1);
});
