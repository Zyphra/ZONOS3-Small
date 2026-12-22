/**
 * Against a real inference server (project `real`, E2E_UPSTREAM=http://host:8000): one pass over the main
 * capabilities. Model output varies, so assertions are about shape (non-empty text, audio length, error rate bound).
 */
import { expect, test, type Page } from '@playwright/test';

interface StoredClip {
  id: string;
  name: string;
  kind: string;
  duration: number;
  provenance: { role?: string };
  notes: { kind: string; text: string; params: Record<string, unknown> }[];
}

function storedClips(page: Page): Promise<StoredClip[]> {
  return page.evaluate(() => {
    const { promise, resolve, reject } = Promise.withResolvers<StoredClip[]>();
    const open = indexedDB.open('zonos3-studio');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const req = open.result.transaction('clips').objectStore('clips').getAll();
      req.onsuccess = () => {
        open.result.close();
        resolve(req.result as StoredClip[]);
      };
      req.onerror = () => reject(req.error);
    };
    return promise;
  });
}

test('real server: speak, listen, sound, text, voices, converse', async ({ page, request }) => {
  test.setTimeout(300_000);
  const voiceName = `e2e_${Date.now()}`;
  try {
    await page.goto('/#/speak');
    await expect(page.getByRole('status', { name: /Server: Ready/ })).toBeVisible({ timeout: 30_000 });

    let takeId = '';
    await test.step('Speak: a take of the pangram, heard back within 20% WER', async () => {
      await page.getByRole('textbox', { name: 'Script' }).fill('The quick brown fox jumps over the lazy dog.');
      await page.getByRole('button', { name: /^Generate/ }).click();
      const take = page.locator('article[data-take]').first();
      const badge = take.locator('.badge').filter({ hasText: /WER\s+[\d.]+%/ });
      await expect(badge).toBeVisible({ timeout: 60_000 });
      const wer = Number((await badge.textContent())?.match(/([\d.]+)%/)?.[1]);
      expect(wer).toBeLessThanOrEqual(20);
      const speech = (await storedClips(page)).filter((c) => c.kind === 'speech');
      expect(speech).toHaveLength(1);
      expect(speech[0].duration).toBeGreaterThan(1);
      takeId = speech[0].id;
    });

    await test.step('Listen: transcribe the take', async () => {
      await page.goto(`/#/listen/${takeId}?tab=transcribe`);
      await page.getByRole('button', { name: 'Transcribe', exact: true }).click();
      const transcript = page.getByRole('tabpanel').locator('[data-material="text"]').first();
      await expect(transcript).toContainText(/\w{3,}/, { timeout: 60_000 });
    });

    await test.step('Sound: 4 s with a caption', async () => {
      await page.goto('/#/sound');
      await page.getByRole('textbox', { name: 'Prompt' }).fill('Heavy rain on a tin roof, distant thunder');
      await page.getByRole('slider', { name: 'Length' }).fill('4');
      await page.getByRole('button', { name: /^Generate/ }).click();
      await expect
        .poll(async () => (await storedClips(page)).find((c) => c.kind === 'sound')?.notes.find((n) => n.kind === 'caption')?.text ?? '', {
          timeout: 90_000,
        })
        .toMatch(/\w/);
    });

    await test.step('Text: Continue adds text', async () => {
      await page.goto('/#/text');
      const doc = page.getByRole('textbox', { name: 'Document' });
      const prompt = 'The lighthouse keeper had not seen a ship in eleven years, until';
      await doc.fill(prompt);
      await page.getByRole('button', { name: /^Continue/ }).click();
      await expect.poll(async () => (await doc.inputValue()).length, { timeout: 60_000 }).toBeGreaterThan(prompt.length + 5);
    });

    await test.step('Voices: make a voice from the take, then it is listed', async () => {
      await page.goto(`/#/voices?new=${takeId}`);
      const dlg = page.getByRole('dialog', { name: 'New voice' });
      await expect(dlg).toBeVisible();
      await dlg.getByLabel('Name').fill(voiceName);
      await expect(dlg.getByLabel('Transcript of the clip')).not.toHaveValue('', { timeout: 60_000 });
      await dlg.getByLabel('I have permission to clone this voice').check();
      await dlg.getByRole('button', { name: 'Create voice' }).click();
      await expect(page.locator(`li[data-voice="${voiceName}"]`)).toBeVisible({ timeout: 60_000 });
    });

    await test.step('Converse: the fake mic is answered in text and voice', async () => {
      await page.goto('/#/converse');
      await page.getByRole('button', { name: 'Settings' }).click();
      const drawer = page.getByRole('dialog', { name: 'Assistant settings' });
      await drawer.getByRole('switch', { name: 'Interrupt by speaking' }).uncheck();
      await drawer.getByRole('button', { name: 'Close' }).click();
      await page.getByRole('button', { name: 'Start listening' }).click();
      const conversation = page.getByRole('list', { name: 'Conversation' });
      await expect(conversation.locator('.turn.assistant').first()).toContainText(/\w{2,}/, { timeout: 60_000 });
      await expect
        .poll(async () => (await storedClips(page)).filter((c) => c.kind === 'turn' && c.provenance.role === 'assistant' && c.duration > 0).length, {
          timeout: 60_000,
        })
        .toBeGreaterThan(0);
      await page.getByRole('button', { name: 'Stop listening' }).click();
    });
  } finally {
    await request.delete(`/v1/audio/voices/${voiceName}`).catch(() => undefined);
  }
});
