import { expect, test } from '@playwright/test';
import { resetFake } from './helpers';

interface StoredDialogue {
  kind: string;
  data: { cast: { id: string; name: string }[]; lines: { castId: string; text: string }[]; gapMs: number };
}

test.beforeEach(async ({ request }) => {
  await resetFake(request);
});

test('Edit by sentence makes a one-speaker Dialogue with a line per sentence', async ({ page }) => {
  await page.goto('/#/speak');
  const edit = page.getByRole('button', { name: 'Edit by sentence' });
  await page.getByRole('textbox', { name: 'Script' }).fill('One fish.');
  await expect(edit).toBeDisabled();
  await page.getByRole('textbox', { name: 'Script' }).fill('One fish. Two fish. Red fish.');
  await edit.click();
  await expect(page).toHaveURL(/#\/dialogue\/[^/?]+$/);
  const docId = decodeURIComponent(page.url().split('#/dialogue/')[1]);

  const doc = await page.evaluate((id) => {
    const { promise, resolve, reject } = Promise.withResolvers<StoredDialogue | undefined>();
    const open = indexedDB.open('zonos3-studio');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const get = open.result.transaction('docs').objectStore('docs').get(id);
      get.onsuccess = () => resolve(get.result as StoredDialogue | undefined);
      get.onerror = () => reject(get.error);
    };
    return promise;
  }, docId);
  expect(doc?.kind).toBe('dialogue');
  expect(doc?.data.cast).toHaveLength(1);
  expect(doc?.data.lines.map((l) => l.text)).toEqual(['One fish.', 'Two fish.', 'Red fish.']);
  expect(doc?.data.gapMs).toBe(150);
});
