import { fireEvent, render, screen, within } from '@testing-library/svelte';
import { tick } from 'svelte';
import { afterEach, expect, test } from 'vitest';
import type { VoiceRef } from '../lib/api/voice-ref';
import { mergeVoices, voices } from '../lib/voices.svelte';
import VoicePicker from './VoicePicker.svelte';

const server = (name: string, created = 1000) => ({ name, created_at: created, duration_s: 20, ref_text: 'Hello there.' });

function install() {
  voices.list = mergeVoices(
    ['harper', 'callum', 'margaux', 'bastien', 'lena', 'kenji', 'ana_test', 'old_mine'].map((n, i) => server(n, n === 'ana_test' ? 50 : i)),
    {},
  );
  voices.loaded = true;
}

afterEach(() => {
  voices.list = [];
  voices.loaded = false;
});

async function openPicker(props: { refs?: VoiceRef[]; preferLanguage?: string; single?: boolean } = {}) {
  render(VoicePicker, props);
  await fireEvent.click(screen.getByRole('button', { name: /^Voice:/ }));
  await tick();
  return screen.getByRole('listbox', { name: 'Voices' });
}

const groupLangs = (lb: HTMLElement) => [...lb.querySelectorAll<HTMLElement>('[data-lang]')].map((g) => g.dataset.lang);
const optionNames = (lb: HTMLElement) => within(lb).getAllByRole('option').map((o) => o.querySelector('.name')?.textContent);

test('starter groups are ordered by English language name, with preferLanguage first', async () => {
  install();
  const lb = await openPicker({ preferLanguage: 'fr' });
  expect(groupLangs(lb)).toEqual(['fr', 'en', 'de', 'ja']);
  // Your voices (newest first) come before the starters; Default first, Clip… and Several speakers… last.
  expect(optionNames(lb)).toEqual([
    'Default',
    'ana_test',
    'old_mine',
    'Margaux',
    'Bastien',
    'Callum',
    'Harper',
    'Lena',
    'Kenji',
    'Clip…',
    'Several speakers…',
  ]);
});

test('without preferLanguage the groups are alphabetical by English name', async () => {
  install();
  const lb = await openPicker();
  expect(groupLangs(lb)).toEqual(['en', 'fr', 'de', 'ja']);
});

test('search matches a native language name', async () => {
  install();
  const lb = await openPicker();
  await fireEvent.input(screen.getByRole('combobox', { name: /Search voices/ }), { target: { value: 'Français' } });
  expect(optionNames(lb)).toEqual(['Margaux', 'Bastien']);
  await fireEvent.input(screen.getByRole('combobox', { name: /Search voices/ }), { target: { value: '日本語' } });
  expect(optionNames(lb)).toEqual(['Kenji']);
});

test('arrow keys and Enter pick a voice; the trigger shows it with its language and gender', async () => {
  install();
  const lb = await openPicker({ single: true });
  const search = screen.getByRole('combobox', { name: /Search voices/ });
  await fireEvent.input(search, { target: { value: 'english' } });
  expect(optionNames(lb)).toEqual(['Callum', 'Harper']);
  await fireEvent.keyDown(search, { key: 'ArrowDown' });
  await fireEvent.keyDown(search, { key: 'Enter' });
  await tick();
  const trigger = screen.getByRole('button', { name: 'Voice: Harper' });
  expect(trigger.textContent).toContain('EN · F');
});

test('with no voices on the server only Default and Clip… are offered', async () => {
  const lb = await openPicker();
  expect(optionNames(lb)).toEqual(['Default', 'Clip…']);
});
