import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fakeRequests, FIXTURE, resetFake } from './helpers';

const DELIVERY_QUESTION = "Describe the speaker's voice and delivery: age, gender, pace, emotion.";

/** Uploads the fixture through Listen's input card as `<name>.wav`; resolves once its shelf card shows. */
async function upload(page: Page, name: string) {
  await page.goto('/#/listen');
  await page.getByTestId('listen-file').setInputFiles({ name: `${name}.wav`, mimeType: 'audio/wav', buffer: readFileSync(FIXTURE) });
  await expect(page.getByRole('option', { name: new RegExp(`^${name}, Upload`) })).toBeVisible();
}

test.beforeEach(async ({ request }) => {
  await resetFake(request);
});

test('(a, b) Transcribe from the shelf menu, then Speak a selection of the transcript', async ({ page, request }) => {
  await upload(page, 'hello');
  await page.getByRole('option', { name: /^hello, Upload/ }).getByRole('button', { name: 'Actions for hello' }).click();
  await page.getByRole('menuitem', { name: 'Transcribe', exact: true }).click();

  const card = page.locator('section.result');
  await expect(card).toContainText('Hello there, how are you?');
  const then = card.getByRole('group', { name: /^Then… next steps/ });
  await expect(then.getByRole('button')).toHaveText(['Re-speak', 'Speak in voice…', 'Send to Dialogue', 'Copy']);

  await card.locator('[data-material="text"]').first().evaluate((root) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const at = n.textContent?.indexOf('Hello there') ?? -1;
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(n, at);
      range.setEnd(n, at + 'Hello there'.length);
      const sel = document.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
      return;
    }
    throw new Error('no "Hello there" text node');
  });
  await page.getByRole('toolbar', { name: 'Selected text' }).getByRole('button', { name: 'Speak', exact: true }).click();
  await expect.poll(async () => (await fakeRequests(request, '/v1/audio/speech')).map((r) => r.body.input)).toContain('Hello there');
});

test('(c) a clip dropped on the script is transcribed into it with pause marks', async ({ page, request }) => {
  await upload(page, 'hello');
  await page.goto('/#/speak');
  const script = page.getByRole('textbox', { name: 'Script' });
  await page.getByRole('option', { name: /^hello, Upload/ }).dragTo(script);
  await expect(script).toHaveValue('Hello there, how are you? I am fine, thank you.');
  const [t] = await fakeRequests(request, '/v1/audio/transcriptions');
  expect(String(t.body.pauses)).toBe('true');
  expect(String(t.body.speaker_labels)).toBe('false');
});

test('(d) a clip dropped on the instructions matches its delivery', async ({ page, request }) => {
  await upload(page, 'hello');
  await page.goto('/#/speak');
  const instructions = page.getByRole('textbox', { name: 'Instructions' });
  await page.getByRole('option', { name: /^hello, Upload/ }).dragTo(instructions);
  await expect(instructions).toHaveValue(`You said: ${DELIVERY_QUESTION}`);
  await expect(page.getByText('from hello')).toBeVisible();
  const chats = await fakeRequests(request, '/v1/chat/completions');
  expect(JSON.stringify(chats.map((c) => c.body))).toContain(DELIVERY_QUESTION);
});
