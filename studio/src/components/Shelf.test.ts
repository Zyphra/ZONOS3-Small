import { fireEvent, render, screen, within } from '@testing-library/svelte';
import { tick } from 'svelte';
import { afterEach, describe, expect, test } from 'vitest';
import { clips } from '../lib/store/clips.svelte';
import { prefs } from '../lib/store/prefs.svelte';
import type { ClipKind, ClipMeta, Note } from '../lib/store/types';
import { clipMatches, relTime } from './ClipCard.svelte';
import { fuzzyScore } from './CommandPalette.svelte';
import Shelf from './Shelf.svelte';

const NOW = Date.now();
const HOUR = 3_600_000;

function clip(id: string, kind: ClipKind, name: string, ageH: number, extra: Partial<ClipMeta> = {}): ClipMeta {
  return {
    id,
    name,
    kind,
    created: NOW - ageH * HOUR,
    duration: 2,
    sampleRate: 44100,
    mime: 'audio/wav',
    peaks: [0.1, 0.5, 0.2],
    provenance: { route: '/v1/audio/speech', params: {} },
    sources: [],
    notes: [],
    speakerNames: {},
    ...extra,
  };
}

const note = (kind: Note['kind'], text: string): Note => ({ id: `n-${kind}`, kind, text, params: {}, created: NOW });

function install() {
  clips.list = [
    clip('fr', 'speech', 'Okay, here’s the plan… · French', 0.1, { sources: ['plan'], provenance: { route: '/v1/audio/speech', params: { input: 'D’accord, voici le plan' } } }),
    clip('plan', 'speech', 'Okay, here’s the plan…', 0.2, { notes: [note('translation', 'D’accord, voici le plan : on part à sept heures.')] }),
    clip('rain', 'sound', 'Rain on a tin roof', 0.3),
    clip('sync', 'upload', 'Team sync', 1, { notes: [note('transcript', '[speaker:1]Hi everyone, thanks for joining.')] }),
    clip('hello', 'recording', 'Hello, can you hear me?', 50),
    clip('old-kid', 'continuation', 'Hello… continued', 49, { sources: ['hello'] }),
  ];
  clips.loaded = true;
}

afterEach(() => {
  clips.list = [];
  clips.loaded = false;
  prefs.shelfView = 'recent';
});

const names = () => screen.getAllByRole('option').map((o) => o.getAttribute('aria-label')?.split(',')[0]);

describe('shelf helpers', () => {
  test('fuzzyScore matches in-order characters and prefers prefixes', () => {
    expect(fuzzyScore('tgl', 'Toggle theme')).not.toBeNull();
    expect(fuzzyScore('xyz', 'Toggle theme')).toBeNull();
    expect(fuzzyScore('spe', 'Speak')!).toBeGreaterThan(fuzzyScore('spe', 'Upload speech')!);
  });

  test('relTime', () => {
    expect(relTime(NOW - 10_000, NOW)).toBe('just now');
    expect(relTime(NOW - 2 * 60_000, NOW)).toBe('2 min ago');
    expect(relTime(NOW - HOUR, NOW)).toBe('1 h ago');
    expect(relTime(NOW - 30 * HOUR, NOW)).toBe('yesterday');
  });

  test('search covers the name, transcript notes and the prompt', () => {
    install();
    const [fr, , , sync] = clips.list;
    expect(clipMatches(fr, 'voici')).toBe(true);
    expect(clipMatches(sync, 'thanks for')).toBe(true);
    expect(clipMatches(sync, 'roof')).toBe(false);
  });
});

describe('Shelf', () => {
  test('filter chips and search narrow the Recent list', async () => {
    install();
    render(Shelf, { onclose: () => {} });
    expect(names()).toHaveLength(6);
    await fireEvent.click(screen.getByRole('button', { name: 'Sounds' }));
    expect(names()).toEqual(['Rain on a tin roof', 'Hello… continued']);
    await fireEvent.click(screen.getByRole('button', { name: 'All' }));
    await fireEvent.input(screen.getByRole('searchbox', { name: 'Search the shelf' }), { target: { value: 'thanks' } });
    expect(names()).toEqual(['Team sync']);
  });

  test('Ctrl and Shift clicks select several clips and offer Export zip and Delete', async () => {
    install();
    render(Shelf, {});
    const opts = screen.getAllByRole('option');
    await fireEvent.click(opts[0]);
    expect(screen.queryByRole('toolbar', { name: 'Selected clips' })).toBeNull();
    await fireEvent.click(opts[2], { shiftKey: true });
    const bar = screen.getByRole('toolbar', { name: 'Selected clips' });
    expect(bar.textContent).toContain('3 selected');
    await fireEvent.click(opts[1], { ctrlKey: true });
    expect(bar.textContent).toContain('2 selected');
    expect(within(bar).getByRole('button', { name: /Export zip/ })).toBeTruthy();
    expect(within(bar).getByRole('button', { name: /Delete/ })).toBeTruthy();
  });

  test('lists over 200 clips are windowed', () => {
    clips.list = Array.from({ length: 250 }, (_, i) => clip(`c${i}`, 'speech', `Clip ${i}`, i / 100));
    clips.loaded = true;
    render(Shelf, {});
    const n = screen.getAllByRole('option').length;
    expect(n).toBeGreaterThan(0);
    expect(n).toBeLessThan(50);
    const list = screen.getByRole('listbox', { name: 'Clips, newest first' });
    expect(parseFloat(list.style.paddingBottom)).toBeGreaterThan(0);
  });

  test('Lineage nests derived clips and notes; old roots start collapsed', async () => {
    install();
    prefs.shelfView = 'lineage';
    render(Shelf, {});
    await tick();
    const plan = screen.getByRole('link', { name: /^Okay, here’s the plan…\s+2\.0 s$/ });
    const branch = plan.closest('li')!;
    expect(within(branch).getByRole('link', { name: /Okay, here’s the plan… · French/ })).toBeTruthy();
    const noteRow = within(branch).getByRole('link', { name: /translation · D’accord/ });
    expect(noteRow.getAttribute('href')).toBe('#/listen/plan?tab=translate');
    expect(screen.getByRole('button', { name: 'Expand Hello, can you hear me?' }).getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('link', { name: /Hello… continued/ })).toBeNull();
    await fireEvent.input(screen.getByRole('searchbox', { name: 'Search the shelf' }), { target: { value: 'continued' } });
    expect(screen.getByRole('link', { name: /Hello… continued/ })).toBeTruthy();
    expect(screen.queryByRole('link', { name: /Rain on a tin roof/ })).toBeNull();
  });
});
