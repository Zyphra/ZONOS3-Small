<script lang="ts">
  import { tick } from 'svelte';
  import { go } from '../app/nav';
  import { PRIMARY_EVENT } from '../app/keys';
  import { route } from '../app/router.svelte';
  import WorkspaceHeader from '../components/WorkspaceHeader.svelte';
  import { server } from '../lib/api/health.svelte';
  import { getClipMeta } from '../lib/store/clips.svelte';
  import { prefs } from '../lib/store/prefs.svelte';
  import type { Region } from '../lib/store/types';
  import AskTab from './listen/AskTab.svelte';
  import DescribeTab from './listen/DescribeTab.svelte';
  import { isTab, TABS, type ListenTab } from './listen/format';
  import InputCard from './listen/InputCard.svelte';
  import NotesTab from './listen/NotesTab.svelte';
  import { listen, runDescribe, runNotes, runTranscribe, runTranslate, sendDraft } from './listen/state.svelte';
  import TranscribeTab from './listen/TranscribeTab.svelte';
  import TranslateTab from './listen/TranslateTab.svelte';

  const clipId = $derived(route.params.clipId ?? listen.clipId);
  const meta = $derived(clipId ? getClipMeta(clipId) : undefined);
  let tab = $state<ListenTab>(isTab(route.query.tab) ? route.query.tab : 'transcribe');
  let input = $state<InputCard>();
  const tabEls: Record<string, HTMLButtonElement> = {};

  $effect(() => {
    if (route.params.clipId) listen.clipId = route.params.clipId;
  });

  $effect(() => {
    const q = route.query.tab;
    if (isTab(q)) tab = q;
  });

  // The command palette's "New recording" and "Upload audio".
  $effect(() => {
    const { record, upload } = route.query;
    if (record !== '1' && upload !== '1') return;
    void tick().then(() => {
      if (record === '1') void input?.startRecording();
      else input?.openUpload();
    });
  });

  /** The region of the current clip (kept per clip for the session). */
  const region = $derived<Region | null>(clipId ? (listen.regions[clipId] ?? null) : null);
  function setRegion(r: Region | null) {
    if (clipId) listen.regions[clipId] = r ? { start: r.start, end: r.end } : null;
  }

  function pick(id: string) {
    listen.clipId = id;
    go(`/listen/${id}${tab !== 'transcribe' ? `?tab=${tab}` : ''}`);
  }

  function selectTab(t: ListenTab, focus = false) {
    tab = t;
    if (focus) tabEls[t]?.focus();
  }

  function onTabKey(e: KeyboardEvent) {
    const i = TABS.findIndex((t) => t.id === tab);
    const next = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: TABS.length - 1 }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    selectTab(TABS[(next + TABS.length) % TABS.length].id, true);
  }

  /** ⌘↵: the current tab's action. */
  function primary() {
    if (!meta || server.status !== 'ready') return;
    const id = meta.id;
    if (tab === 'transcribe') void runTranscribe(id);
    else if (tab === 'translate') void runTranslate(id, prefs.lastLanguage);
    else if (tab === 'describe') void runDescribe(id);
    else if (tab === 'ask') void sendDraft(id);
    else void runNotes(id);
  }

  $effect(() => {
    const f = (e: Event) => {
      if (!e.defaultPrevented) primary();
    };
    window.addEventListener(PRIMARY_EVENT, f);
    return () => window.removeEventListener(PRIMARY_EVENT, f);
  });
</script>

<WorkspaceHeader title="Listen" description="Transcribe, translate, describe, or ask about any recording." />

<div class="listen stack">
  <InputCard bind:this={input} {clipId} bind:region={() => region, setRegion} onpick={pick} />

  {#if meta}
    <div class="tabs" role="tablist" aria-label="Listen tasks" tabindex="-1" onkeydown={onTabKey}>
      {#each TABS as t (t.id)}
        <button
          bind:this={tabEls[t.id]}
          type="button"
          role="tab"
          id={`listen-tab-${t.id}`}
          aria-selected={tab === t.id}
          aria-controls="listen-panel"
          tabindex={tab === t.id ? 0 : -1}
          onclick={() => selectTab(t.id)}>{t.label}</button
        >
      {/each}
    </div>
    <div class="panel-body" role="tabpanel" id="listen-panel" aria-labelledby={`listen-tab-${tab}`}>
      {#key meta.id}
        {#if tab === 'transcribe'}
          <TranscribeTab {meta} {region} onTranslate={() => selectTab('translate', true)} />
        {:else if tab === 'translate'}
          <TranslateTab {meta} />
        {:else if tab === 'describe'}
          <DescribeTab {meta} />
        {:else if tab === 'ask'}
          <AskTab {meta} />
        {:else}
          <NotesTab {meta} />
        {/if}
      {/key}
    </div>
  {/if}
</div>

<style>
  .listen {
    gap: var(--s5);
  }
  .tabs {
    display: flex;
    gap: var(--s5);
    border-bottom: 1px solid var(--line);
    overflow-x: auto;
    scrollbar-width: none;
  }
  .tabs:focus {
    outline: none;
  }
  [role='tab'] {
    flex: none;
    min-height: 40px;
    padding: 0 2px;
    border: 0;
    border-bottom: 2px solid transparent;
    margin-bottom: -1px;
    background: none;
    color: var(--text-2);
    font: inherit;
    font-size: var(--fs-16);
    font-weight: 400;
    cursor: pointer;
  }
  [role='tab'][aria-selected='true'] {
    color: var(--text);
    font-weight: 500;
    border-bottom-color: var(--listen);
  }
  [role='tab']:hover {
    color: var(--text);
  }
  @media (max-width: 759px) {
    .tabs {
      gap: var(--s4);
    }
    [role='tab'] {
      min-height: 44px;
    }
  }
</style>
