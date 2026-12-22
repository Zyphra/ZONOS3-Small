import { expect, test, type Page } from '@playwright/test';
import { FIXTURE, fakeRequests, resetFake } from './helpers';

test.beforeEach(async ({ request }) => {
  await resetFake(request);
});

async function openVoicePicker(page: Page) {
  await page.goto('/#/speak');
  const trigger = page.getByRole('button', { name: /^Voice: / }).first();
  await trigger.click();
  return trigger;
}

test('make a voice from an upload, find it in Speak, delete it', async ({ page, request }) => {
  await page.goto('/#/voices');
  await expect(page.getByRole('status', { name: /Server: Ready/ })).toBeVisible();
  await page.getByRole('button', { name: 'New voice' }).click();

  const dlg = page.getByRole('dialog', { name: 'New voice' });
  await dlg.getByRole('radio', { name: 'Upload' }).click();
  await dlg.locator('input[type=file]').setInputFiles(FIXTURE);
  await expect(dlg.getByText(/^Region 0:00–0:0\d/)).toBeVisible();

  // The transcript is filled by transcribing the region, without speaker tags.
  const transcript = dlg.getByLabel('Transcript of the clip');
  await expect(transcript).toHaveValue('Hello there, how are you? I am fine, thank you.');

  const name = dlg.getByLabel('Name');
  await name.fill('ana test');
  await expect(dlg.getByText('! Letters, numbers, _ and - only, up to 64 characters')).toBeVisible();
  await name.fill('default');
  await expect(dlg.getByText('! “default” is reserved')).toBeVisible();
  await name.fill('ana_test');
  await dlg.getByLabel('Description (optional)').fill('Ana, from the team sync');

  const create = dlg.getByRole('button', { name: 'Create voice' });
  await expect(create).toBeDisabled();
  await dlg.getByLabel('I have permission to clone this voice').check();
  await create.click();
  await expect(dlg).toBeHidden();
  await expect(page.getByText('Voice ana_test saved')).toBeVisible();

  const own = page.locator('li[data-voice="ana_test"]');
  await expect(own).toBeVisible();
  await expect(own).toContainText('Ana, from the team sync');

  const [made] = await fakeRequests(request, '/v1/audio/voices');
  expect(made.method).toBe('POST');
  expect(made.body.name).toBe('ana_test');
  expect(made.body.consent).toBe('yes');
  expect(made.body.ref_text).toBe('Hello there, how are you? I am fine, thank you.');
  expect(made.body.audio_sample).toMatchObject({ type: 'audio/wav' });

  // The new voice is offered by Speak's VoicePicker under "Your voices".
  await openVoicePicker(page);
  await expect(page.getByRole('option', { name: /ana_test/ })).toBeVisible();
  await page.keyboard.press('Escape');

  // Delete asks first, then removes it for everyone.
  await page.goto('/#/voices');
  await own.getByRole('button', { name: 'Delete ana_test' }).click();
  const confirm = page.getByRole('dialog', { name: 'Delete voice' });
  await expect(confirm).toContainText('Delete voice ana_test for everyone using this server?');
  await confirm.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(own).toBeHidden();
  await expect(page.getByText('No voices of your own yet. Make one from any clip.')).toBeVisible();
  const del = await fakeRequests(request, '/v1/audio/voices/ana_test');
  expect(del.map((r) => r.method)).toEqual(['DELETE']);
});

test('starter voices: cards, filters, default voice, preview and default cast', async ({ page, request }) => {
  await resetFake(request, ['harper', 'callum']);
  await page.goto('/#/voices');
  await page.reload();

  const harper = page.locator('li[data-voice="harper"]');
  const callum = page.locator('li[data-voice="callum"]');
  await expect(harper).toContainText('Harper');
  await expect(harper).toContainText('English · English · F · 30s');
  await expect(harper).toContainText('Warm American storyteller');
  await expect(callum).toContainText('Callum');
  await expect(callum.locator('.chip', { hasText: 'Roomy' })).toBeVisible();
  await expect(harper.locator('.chip')).toHaveCount(0);
  await expect(page.getByText("Starter voices aren't installed on this server.")).toBeHidden();

  await page.getByLabel('Language').selectOption({ label: 'English · English' });
  await expect(harper).toBeVisible();
  await expect(callum).toBeVisible();
  await page.getByRole('radio', { name: 'Female' }).click();
  await expect(harper).toBeVisible();
  await expect(callum).toBeHidden();
  await page.getByRole('radio', { name: 'All' }).click();
  await page.getByLabel('Search starter voices').fill('aussie');
  await expect(callum).toBeVisible();
  await expect(harper).toBeHidden();
  await page.getByLabel('Search starter voices').fill('');

  // Preview speaks the first sentence of the voice's reference transcript, in that voice.
  await harper.getByRole('button', { name: 'Preview Harper' }).click();
  await expect
    .poll(async () => (await fakeRequests(request, '/v1/audio/speech')).map((r) => r.body))
    .toContainEqual(expect.objectContaining({ voice: 'harper', input: 'Hello there.' }));

  // Speak's voice defaults to Harper once installed.
  await page.goto('/#/speak');
  await expect(page.getByRole('button', { name: 'Voice: Harper' }).first()).toBeVisible();

  // A new Dialogue doc is cast with Harper and Callum.
  await page.goto('/#/dialogue');
  await page.getByRole('button', { name: /^New/ }).first().click();
  await expect(page.getByRole('button', { name: 'Voice of Harper: Harper' }).first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Voice of Callum: Callum' }).first()).toBeVisible();
});
