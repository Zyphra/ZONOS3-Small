<script lang="ts" module>
  /**
   * Fuzzy match: every query character appears in order in `text` (case-insensitive). Higher is better; null when
   * it doesn't match. Consecutive runs and word starts score more, earlier matches beat later ones.
   */
  export function fuzzyScore(query: string, text: string): number | null {
    const q = query.trim().toLowerCase();
    if (!q) return 0;
    const t = text.toLowerCase();
    let score = 0;
    let at = 0;
    let prev = -2;
    for (const ch of q) {
      if (ch === ' ') continue;
      const i = t.indexOf(ch, at);
      if (i < 0) return null;
      score += 1;
      if (i === prev + 1) score += 3;
      if (i === 0 || /[\s\-_·.(]/.test(t[i - 1])) score += 2;
      score -= Math.min(i - at, 10) * 0.1;
      prev = i;
      at = i + 1;
    }
    if (t.startsWith(q)) score += 5;
    else if (t.includes(q)) score += 3;
    return score;
  }
</script>

<script lang="ts">
  import { Search } from '@lucide/svelte';
  import { tick } from 'svelte';
  import { go } from '../app/nav';
  import { NAV } from '../app/routes';
  import { download } from '../lib/audio/files';
  import { formatDuration, KIND_LABEL } from '../lib/clip-kinds';
  import { reportError } from '../lib/errors';
  import { INSTRUMENTS, instrumentsFor, invoke } from '../lib/instruments';
  import { focused, type Material } from '../lib/material.svelte';
  import { media } from '../lib/media.svelte';
  import { invokeRecipe, listRecipes, type Recipe } from '../lib/recipes';
  import { clips, getClipMeta } from '../lib/store/clips.svelte';
  import { prefs, resolvedTheme, setTheme } from '../lib/store/prefs.svelte';
  import { exportLibrary } from '../lib/store/zip';

  /**
   * ⌘K: the focused material's instruments (focused clip, or the current text selection), recipes for a clip, go to
   * a workspace, actions, and clip-name search. Fuzzy filter; arrows + Enter run, Esc closes.
   */
  let { open = $bindable(false) }: { open?: boolean } = $props();

  interface Entry {
    id: string;
    label: string;
    hint?: string;
    run: () => void;
  }
  interface Section {
    id: string;
    title: string;
    entries: Entry[];
  }

  let dlg = $state<HTMLDialogElement>();
  let input = $state<HTMLInputElement>();
  let query = $state('');
  let active = $state(0);
  let material = $state<Material | null>(null);
  let materialTitle = $state('');
  let recipes = $state<Recipe[]>([]);

  /** Text selected inside a `[data-material="text"]` container (a textarea's selection included). */
  function selectionMaterial(): Material | null {
    const source = (box: HTMLElement) => {
      const { clipId, noteId, docId } = box.dataset;
      return clipId || noteId || docId ? { clipId, noteId, docId } : undefined;
    };
    const el = document.activeElement;
    if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) {
      const box = el.closest<HTMLElement>('[data-material="text"]');
      const a = el.selectionStart ?? 0;
      const b = el.selectionEnd ?? 0;
      const text = el.value.slice(a, b).trim();
      if (box && text) return { kind: 'text', text, source: source(box) };
    }
    const sel = document.getSelection();
    const text = sel?.toString().trim();
    const node = sel?.anchorNode;
    if (!text || !node) return null;
    const box = (node instanceof Element ? node : node.parentElement)?.closest<HTMLElement>('[data-material="text"]');
    return box ? { kind: 'text', text, source: source(box) } : null;
  }

  function prepare() {
    query = '';
    active = 0;
    recipes = [];
    const sel = selectionMaterial();
    const f = focused.material;
    const clip = f?.kind === 'clip' ? getClipMeta(f.clipId) : undefined;
    if (sel && sel.kind === 'text') {
      material = sel;
      materialTitle = `“${sel.text.length > 40 ? `${sel.text.slice(0, 40)}…` : sel.text}” (selected text)`;
    } else if (f?.kind === 'clip' && clip) {
      material = f;
      materialTitle = `${clip.name} (focused clip)`;
      listRecipes()
        .then((list) => (recipes = list.filter((r) => INSTRUMENTS.find((i) => i.id === r.steps[0]?.instrument)?.accepts === 'clip')))
        .catch((e) => reportError(e));
    } else if (f?.kind === 'text') {
      material = f;
      materialTitle = focused.label || 'Text';
    } else {
      material = null;
      materialTitle = '';
    }
  }

  $effect(() => {
    if (!dlg) return;
    if (open && !dlg.open) {
      prepare();
      dlg.showModal();
      void tick().then(() => input?.focus());
    }
    if (!open && dlg.open) dlg.close();
  });

  function close() {
    open = false;
  }

  /** Closes the palette first, so what runs can anchor popovers and move focus freely. */
  function run(e: Entry) {
    close();
    e.run();
  }

  function exportAll() {
    exportLibrary()
      .then((blob) => download(blob, 'zonos3-studio.zip', 'application/zip'))
      .catch((err) => reportError(err));
  }

  const base = $derived.by((): Section[] => {
    const out: Section[] = [];
    const m = material;
    if (m) {
      const list = instrumentsFor(m.kind, m).map((i) => ({ id: `inst-${i.id}`, label: i.label, run: () => void invoke(i.id, m, null) }));
      if (list.length) out.push({ id: 'material', title: materialTitle, entries: list });
      if (m.kind === 'clip' && recipes.length) {
        out.push({
          id: 'recipes',
          title: 'Recipes',
          entries: recipes.map((r) => ({ id: `recipe-${r.id}`, label: r.label, run: () => void invokeRecipe(r, m.clipId, null) })),
        });
      }
    }
    out.push({
      id: 'go',
      title: 'Go to',
      entries: [
        ...NAV.map((n) => ({ id: `go-${n.route}`, label: n.label, hint: `g ${n.key}`, run: () => go(n.path) })),
        { id: 'go-settings', label: 'Settings', run: () => go('/settings') },
      ],
    });
    out.push({
      id: 'actions',
      title: 'Actions',
      entries: [
        { id: 'act-record', label: 'New recording', run: () => go('/listen?record=1') },
        { id: 'act-upload', label: 'Upload audio', run: () => go('/listen?upload=1') },
        { id: 'act-theme', label: 'Toggle theme', run: () => setTheme(resolvedTheme() === 'dark' ? 'light' : 'dark') },
        {
          id: 'act-shelf',
          label: 'Toggle shelf',
          hint: '\\',
          run: () => (media.phone ? go('/shelf') : (prefs.shelfOpen = !prefs.shelfOpen)),
        },
        { id: 'act-export', label: 'Export library', run: exportAll },
      ],
    });
    return out;
  });

  /** With a query: entries scored by fuzzyScore; weak matches (under half the best score) drop, and the section
   * with the best match comes first. */
  const sections = $derived.by((): Section[] => {
    if (!query.trim()) return base;
    const clipEntries: Entry[] = clips.list.map((c) => ({
      id: `clip-${c.id}`,
      label: c.name,
      hint: `${KIND_LABEL[c.kind]} · ${formatDuration(c.duration)}`,
      run: () => go(`/clip/${c.id}`),
    }));
    const scored = [...base, { id: 'clips', title: 'Clips', entries: clipEntries }].map((s) => ({
      ...s,
      ranked: s.entries
        .map((e) => ({ e, score: fuzzyScore(query, e.label) }))
        .filter((x): x is { e: Entry; score: number } => x.score !== null)
        .sort((a, b) => b.score - a.score),
    }));
    const best = Math.max(0, ...scored.flatMap((s) => s.ranked.map((x) => x.score)));
    return scored
      .map((s) => ({ ...s, ranked: s.ranked.filter((x) => x.score >= best / 2).slice(0, 20) }))
      .filter((s) => s.ranked.length)
      .sort((a, b) => b.ranked[0].score - a.ranked[0].score)
      .map(({ id, title, ranked }) => ({ id, title, entries: ranked.map((x) => x.e) }));
  });

  const flat = $derived(sections.flatMap((s) => s.entries));

  $effect(() => {
    void query;
    active = 0;
  });

  $effect(() => {
    const id = flat[active]?.id;
    if (id && open) void tick().then(() => document.getElementById(`pal-${id}`)?.scrollIntoView({ block: 'nearest' }));
  });

  function onkeydown(e: KeyboardEvent) {
    const n = flat.length;
    if (e.key === 'ArrowDown' && n) {
      e.preventDefault();
      active = (active + 1) % n;
    } else if (e.key === 'ArrowUp' && n) {
      e.preventDefault();
      active = (active - 1 + n) % n;
    } else if (e.key === 'Home' && n && !query) {
      e.preventDefault();
      active = 0;
    } else if (e.key === 'End' && n && !query) {
      e.preventDefault();
      active = n - 1;
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const entry = flat[active];
      if (entry) run(entry);
    }
  }

  const mod = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘K' : 'Ctrl K';
</script>

<dialog
  bind:this={dlg}
  class="palette pop"
  aria-label="Command palette"
  onclose={() => open && close()}
  onclick={(e) => e.target === dlg && close()}
>
  {#if open}
    <div class="search">
      <Search size={18} strokeWidth={1.75} />
      <input
        bind:this={input}
        bind:value={query}
        class="q"
        type="text"
        role="combobox"
        aria-label="Type a command or search clips"
        aria-expanded="true"
        aria-controls="pal-list"
        aria-autocomplete="list"
        aria-activedescendant={flat[active] ? `pal-${flat[active].id}` : undefined}
        placeholder="Type a command or search clips"
        autocomplete="off"
        spellcheck="false"
        {onkeydown}
      />
      <span class="kbd">{mod}</span>
    </div>
    <div class="list" id="pal-list" role="listbox" aria-label="Commands">
      {#each sections as s (s.id)}
        <div role="group" aria-labelledby={`pal-h-${s.id}`}>
          <div class="head" id={`pal-h-${s.id}`}>{s.title}</div>
          {#each s.entries as e (e.id)}
            {@const i = flat.indexOf(e)}
            <div
              class="opt"
              class:active={i === active}
              id={`pal-${e.id}`}
              role="option"
              tabindex="-1"
              aria-selected={i === active}
              onmousemove={() => (active = i)}
              onclick={() => run(e)}
              onkeydown={(ev) => ev.key === 'Enter' && run(e)}
            >
              <span class="lbl">{e.label}</span>
              {#if e.hint}<span class="hint mono">{e.hint}</span>{/if}
            </div>
          {/each}
        </div>
      {:else}
        <p class="faint small none">Nothing matches “{query.trim()}”.</p>
      {/each}
    </div>
  {/if}
</dialog>

<style>
  .palette {
    width: calc(100vw - 32px);
    max-width: 600px;
    max-height: min(720px, calc(100dvh - 120px));
    margin: 60px auto auto;
    padding: 0;
    color: var(--text);
    overflow: hidden;
  }
  .palette[open] {
    display: flex;
    flex-direction: column;
    animation: enter var(--t) var(--ease) both;
  }
  .palette::backdrop {
    background: var(--backdrop);
  }
  .search {
    display: flex;
    align-items: center;
    gap: var(--s2);
    margin: var(--s3);
    padding: 0 var(--s3);
    border: 1px solid var(--line-strong);
    border-radius: var(--r-sm);
    background: var(--surface);
    color: var(--text-3);
  }
  .q {
    flex: 1;
    min-width: 0;
    height: 42px;
    border: 0;
    background: transparent;
    font-size: var(--fs-16);
    color: var(--text);
    outline: none;
  }
  .q::placeholder {
    color: var(--text-3);
  }
  .list {
    overflow: auto;
    padding: 0 var(--s2) var(--s2);
  }
  .head {
    padding: var(--s2) var(--s3) var(--s1);
    font-size: var(--fs-12);
    font-weight: 500;
    color: var(--text-3);
  }
  .opt {
    display: flex;
    align-items: center;
    gap: var(--s2);
    min-height: 32px;
    padding: 0 var(--s3);
    border-radius: var(--r-xs);
    cursor: pointer;
  }
  .opt.active {
    background: var(--surface-2);
  }
  .lbl {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .hint {
    font-size: 11px;
    color: var(--text-3);
  }
  .none {
    padding: var(--s3);
  }
  @media (max-width: 759px) {
    .palette {
      margin-top: var(--s4);
      max-height: calc(100dvh - 32px);
    }
  }
</style>
