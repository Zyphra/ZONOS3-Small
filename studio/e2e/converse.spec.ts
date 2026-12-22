import { expect, test } from '@playwright/test';
import { fakeRequests, resetFake } from './helpers';

declare global {
  interface Window {
    /** Every text the Converse state label showed, in order (recorded in the page). */
    __states?: string[];
  }
}

test.beforeEach(async ({ request }) => {
  await resetFake(request);
});

test('hands-free: the fake mic speaks, the assistant answers aloud, then listens again', async ({ page, request }) => {
  await page.goto('/#/converse');

  // The fake mic loops its clip: with barge-in on, the next loop would interrupt the reply. Turn it off so the
  // reply plays to the end.
  await page.getByRole('button', { name: 'Settings' }).click();
  const drawer = page.getByRole('dialog', { name: 'Assistant settings' });
  await drawer.getByRole('switch', { name: 'Interrupt by speaking' }).uncheck();
  await drawer.getByRole('button', { name: 'Close' }).click();

  // Record every state label so the order Speaking → Listening can be checked after the fact.
  const label = page.getByTestId('converse-state');
  await expect(label).toHaveText('Paused');
  await label.evaluate((el) => {
    const seen: string[] = [el.textContent ?? ''];
    window.__states = seen;
    new MutationObserver(() => seen.push(el.textContent ?? '')).observe(el, { childList: true, characterData: true, subtree: true });
  });

  await page.getByRole('button', { name: 'Start listening' }).click();
  await expect(page.getByRole('button', { name: 'Stop listening' })).toBeVisible();

  const conversation = page.getByRole('list', { name: 'Conversation' });
  await expect(conversation.locator('.turn.user').first()).toBeVisible({ timeout: 20_000 });
  await expect(conversation.locator('.turn.assistant').first()).toContainText('You said: audio', { timeout: 20_000 });
  await expect(conversation.locator('.turn.user').first()).toContainText('You said:');

  const states = () => page.evaluate(() => window.__states ?? []);
  await expect
    .poll(async () => {
      const s = await states();
      const spoke = s.indexOf('Speaking');
      return spoke >= 0 && s.indexOf('Listening', spoke) > spoke;
    }, { timeout: 20_000 })
    .toBe(true);

  // The chat carried the spoken turn as audio; the reply went to the speech socket.
  const chats = await fakeRequests(request, '/v1/chat/completions');
  const first = chats[0].body as { messages: { role: string; content: { type: string }[] }[]; stream?: boolean };
  expect(first.stream).toBe(true);
  expect(first.messages.at(-1)?.content.some((p) => p.type === 'input_audio')).toBe(true);
  const ws = await fakeRequests(request, '/v1/audio/speech/stream');
  expect(ws[0].body.input).toBe('You said: audio');

  await page.getByRole('button', { name: 'Stop listening' }).click();
  await expect(label).toHaveText('Paused');
});
