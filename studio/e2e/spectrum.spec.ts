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

test('clip detail draws a spectrogram when Spectrum is picked', async ({ page }) => {
  await upload(page, 'hello');
  await page.getByRole('option', { name: /^hello, Upload/ }).getByRole('button', { name: 'Actions for hello' }).click();
  await page.getByRole('menuitem', { name: 'Open', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'hello' })).toBeVisible();

  await page.getByRole('main').getByRole('radio', { name: 'Spectrum' }).click();
  const canvas = page.locator('canvas[data-view="spectrum"]');
  await expect(canvas).toBeVisible();
  await expect
    .poll(() =>
      canvas.evaluate((c: HTMLCanvasElement) => {
        const ctx = c.getContext('2d');
        if (!ctx || !c.width || !c.height) return 0;
        const data = ctx.getImageData(0, 0, c.width, c.height).data;
        let sum = 0;
        for (let i = 0; i < data.length; i += 4) sum += data[i] + data[i + 1] + data[i + 2];
        return sum;
      }),
    )
    .toBeGreaterThan(0);
});
