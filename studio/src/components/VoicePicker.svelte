<script lang="ts" module>
  import { LANGUAGES, type VoiceEntry } from '../lib/voices.svelte';

  export interface StarterGroup {
    lang: string;
    voices: VoiceEntry[];
  }

  function norm(s: string): string {
    return s.normalize('NFKC').toLocaleLowerCase();
  }

  /** True when a voice matches a search: display name, server name, or its language's English or native name. */
  export function voiceMatches(v: VoiceEntry, query: string): boolean {
    const q = norm(query.trim());
    if (!q) return true;
    const lang = v.lang ? LANGUAGES[v.lang] : undefined;
    return [v.display, v.name, lang?.name, lang?.native].some((s) => !!s && norm(s).includes(q));
  }

  /**
   * The picker's sections: your voices (newest first) and starter voices grouped by language, groups ordered by
   * English language name with `preferLanguage` (a roster code) first; voices keep roster order within a group.
   */
  export function voiceGroups(list: VoiceEntry[], query: string, preferLanguage?: string): { own: VoiceEntry[]; starters: StarterGroup[] } {
    const hits = list.filter((v) => voiceMatches(v, query));
    const own = hits.filter((v) => !v.starter).sort((a, b) => b.created - a.created);
    const byLang = new Map<string, VoiceEntry[]>();
    for (const v of hits) {
      if (!v.starter || !v.lang) continue;
      const g = byLang.get(v.lang);
      if (g) g.push(v);
      else byLang.set(v.lang, [v]);
    }
    const name = (code: string) => LANGUAGES[code]?.name ?? code;
    const starters = [...byLang.entries()]
      .map(([lang, voices]) => ({ lang, voices }))
      .sort((a, b) => {
        if (a.lang === preferLanguage) return -1;
        if (b.lang === preferLanguage) return 1;
        return name(a.lang).localeCompare(name(b.lang), 'en');
      });
    return { own, starters };
  }

  /** How often each clip was picked as a voice this session (the second time offers to register it). */
  const clipUses = new Map<string, number>();
</script>

<script lang="ts">
  import { ArrowDown, ArrowUp, AudioLines, Check, ChevronDown, Plus, TriangleAlert, X } from '@lucide/svelte';
  import { tick } from 'svelte';
  import { voiceLabel, type VoiceRef } from '../lib/api/voice-ref';
  import { openNewVoice } from '../lib/handoff.svelte';
  import { droptarget, type Material } from '../lib/material.svelte';
  import { getClipMeta } from '../lib/store/clips.svelte';
  import { toast } from '../lib/toasts.svelte';
  import { findVoice, languageLabel, voices } from '../lib/voices.svelte';
  import ClipChooser from './ClipChooser.svelte';
  import Popover from './Popover.svelte';
  import Tooltip from './Tooltip.svelte';
  import VoicePreviewButton from './VoicePreviewButton.svelte';

  /**
   * Chooses the voice(s) for a request: Default, a registered voice (yours or a starter voice), a shelf clip (with an
   * optional region) or, unless `single`, an ordered list of several. Also a drop target for clips ("Use as voice").
   */
  let {
    refs = $bindable([{ kind: 'default' }]),
    single = false,
    preferLanguage,
    label = 'Voice',
    onchange,
  }: { refs?: VoiceRef[]; single?: boolean; preferLanguage?: string; label?: string; onchange?: (refs: VoiceRef[]) => void } = $props();

  const TAG_TEXT = {
    roomy: { label: 'Roomy', tip: 'Recorded in a lively room: takes carry some room sound' },
    read: { label: 'Read style', tip: 'Learned from read or prepared speech: less conversational' },
  } as const;

  type Opt = { id: string; kind: 'default' } | { id: string; kind: 'voice'; entry: VoiceEntry } | { id: string; kind: 'clip' } | { id: string; kind: 'several' };

  const uid = Math.random().toString(36).slice(2, 9);
  let trigger = $state<HTMLButtonElement>();
  let input = $state<HTMLInputElement>();
  let listbox = $state<HTMLDivElement>();
  let open = $state(false);
  let view = $state<'list' | 'several'>('list');
  /** In the list view, picking appends to the several-speakers list instead of replacing the voice. */
  let adding = $state(false);
  let query = $state('');
  let active = $state(0);
  let choosing = $state(false);

  const real = $derived(refs.filter((r) => r.kind !== 'default'));
  const multi = $derived(!single && real.length > 1);
  const hasVoices = $derived(voices.list.length > 0);
  const groups = $derived(hasVoices ? voiceGroups(voices.list, query, preferLanguage) : { own: [], starters: [] });

  function special(text: string): boolean {
    const q = norm(query.trim());
    return !q || norm(text).includes(q);
  }

  const showDefault = $derived(!adding && special('Default'));
  const showClip = $derived(special('Clip'));
  const showSeveral = $derived(!single && !adding && hasVoices && special('Several speakers'));

  const options = $derived.by(() => {
    const out: Opt[] = [];
    if (showDefault) out.push({ id: 'default', kind: 'default' });
    for (const v of groups.own) out.push({ id: `v-${v.name}`, kind: 'voice', entry: v });
    for (const g of groups.starters) for (const v of g.voices) out.push({ id: `v-${v.name}`, kind: 'voice', entry: v });
    if (showClip) out.push({ id: 'clip', kind: 'clip' });
    if (showSeveral) out.push({ id: 'several', kind: 'several' });
    return out;
  });
  const indexOf = $derived(new Map(options.map((o, i) => [o.id, i])));
  const activeId = $derived(options[active]?.id);
  const current = $derived(real.length === 1 && !multi ? real[0] : real.length === 0 ? refs[0] : null);
  const clipRef = $derived(!multi && current?.kind === 'clip' ? current : null);

  function optDomId(id: string): string {
    return `vp-${uid}-${id}`;
  }

  function isSelected(o: Opt): boolean {
    if (multi || adding) return false;
    if (o.kind === 'default') return real.length === 0;
    if (o.kind === 'voice') return current?.kind === 'registered' && current.name === o.entry.name;
    if (o.kind === 'clip') return current?.kind === 'clip';
    return false;
  }

  function hueOf(ref: VoiceRef): number | null {
    if (ref.kind !== 'registered') return null;
    return findVoice(ref.name)?.hue ?? null;
  }

  function langGender(v: Pick<VoiceEntry, 'lang' | 'gender'>): string {
    if (!v.lang) return '';
    return v.gender ? `${v.lang.toUpperCase()} · ${v.gender === 'female' ? 'F' : 'M'}` : v.lang.toUpperCase();
  }

  function commit(next: VoiceRef[]) {
    refs = next.length ? next : [{ kind: 'default' }];
    onchange?.(refs);
  }

  function noteClipUse(clipId: string, region?: { start?: number; end?: number }) {
    const n = (clipUses.get(clipId) ?? 0) + 1;
    clipUses.set(clipId, n);
    if (n !== 2) return;
    const name = getClipMeta(clipId)?.name ?? 'this clip';
    const r = region?.start != null && region?.end != null ? { start: region.start, end: region.end } : undefined;
    toast(`Register ${name} as a voice for faster starts`, {
      action: { label: 'Register', run: () => openNewVoice({ clipId, region: r }) },
      timeoutMs: 10000,
    });
  }

  function useRef(ref: VoiceRef) {
    if (ref.kind === 'clip') noteClipUse(ref.clipId, ref);
    if (adding) {
      commit([...real, ref]);
      adding = false;
      openPopover('several');
      return;
    }
    commit([ref]);
  }

  function choose(o: Opt) {
    if (o.kind === 'default') {
      commit([{ kind: 'default' }]);
      close();
    } else if (o.kind === 'voice') {
      const wasAdding = adding;
      useRef({ kind: 'registered', name: o.entry.name });
      if (!wasAdding) close();
    } else if (o.kind === 'clip') {
      open = false;
      choosing = true;
    } else if (real.length < 2) {
      // Start the list with the current voice (if any) and ask for the next one.
      adding = true;
      openPopover('list');
    } else openPopover('several');
  }

  function onClipPicked(clipId: string) {
    const wasAdding = adding;
    useRef({ kind: 'clip', clipId });
    // Reopen so the region can be set; when adding, useRef already reopened the several-speakers list.
    if (!wasAdding) openPopover('list');
  }

  function onDrop(m: Material) {
    if (m.kind !== 'clip') return;
    adding = false;
    useRef({ kind: 'clip', clipId: m.clipId, start: m.region?.start, end: m.region?.end });
  }

  function openPopover(next: 'list' | 'several' = multi ? 'several' : 'list') {
    query = '';
    view = next;
    open = true;
    tick().then(() => {
      const sel = options.findIndex(isSelected);
      active = sel >= 0 ? sel : 0;
      if (view === 'list') {
        input?.focus();
        scrollActive();
      }
    });
  }

  function close() {
    open = false;
    adding = false;
    trigger?.focus();
  }

  function onPopClose() {
    adding = false;
  }

  function scrollActive() {
    const id = options[active]?.id;
    if (id) listbox?.querySelector(`#${CSS.escape(optDomId(id))}`)?.scrollIntoView({ block: 'nearest' });
  }

  function move(to: number) {
    if (!options.length) return;
    active = Math.max(0, Math.min(options.length - 1, to));
    tick().then(scrollActive);
  }

  function onSearchKey(e: KeyboardEvent) {
    if (e.key === 'ArrowDown') move(active + 1);
    else if (e.key === 'ArrowUp') move(active - 1);
    else if (e.key === 'Home' && !query) move(0);
    else if (e.key === 'End' && !query) move(options.length - 1);
    else if (e.key === 'Enter' && options[active]) choose(options[active]);
    else return;
    e.preventDefault();
  }

  function onQuery() {
    // Typing jumps to the first voice that matches (Default and Clip… stay reachable with the arrows).
    const first = options.findIndex((o) => o.kind === 'voice');
    active = query.trim() && first >= 0 ? first : 0;
  }

  function setRegion(which: 'start' | 'end', e: Event) {
    if (!clipRef) return;
    const raw = (e.currentTarget as HTMLInputElement).value;
    const n = Number(raw);
    const v = raw === '' || !Number.isFinite(n) ? undefined : Math.max(0, n);
    commit([{ ...clipRef, [which]: v }]);
  }

  function moveRef(i: number, d: -1 | 1) {
    const next = [...real];
    const j = i + d;
    if (j < 0 || j >= next.length) return;
    [next[i], next[j]] = [next[j], next[i]];
    commit(next);
  }

  function removeRef(i: number) {
    commit(real.filter((_, k) => k !== i));
  }

  function addSpeaker() {
    adding = true;
    openPopover('list');
  }

  function toggle() {
    if (open) {
      close();
      return;
    }
    adding = false;
    openPopover();
  }
</script>

{#snippet dot(hue: number | null)}
  <span class="dot" style:--hue={hue == null ? undefined : `var(--spk-${(hue % 6) + 1})`} aria-hidden="true"></span>
{/snippet}

{#snippet refLine(ref: VoiceRef)}
  {#if ref.kind === 'clip'}
    <AudioLines size={14} strokeWidth={1.75} aria-hidden="true" />
  {:else}
    {@render dot(hueOf(ref))}
  {/if}
  <span class="ref-name">{voiceLabel(ref)}</span>
  {#if ref.kind === 'registered'}
    {@const e = findVoice(ref.name)}
    {#if e?.lang}<span class="mono faint small">{langGender(e)}</span>{/if}
  {:else if ref.kind === 'clip' && (ref.start != null || ref.end != null)}
    <span class="mono faint small">{(ref.start ?? 0).toFixed(1)}–{ref.end != null ? ref.end.toFixed(1) : '…'} s</span>
  {/if}
{/snippet}

{#snippet option(o: Opt, main: import('svelte').Snippet, extra?: import('svelte').Snippet)}
  {@const i = indexOf.get(o.id) ?? -1}
  {@const sel = isSelected(o)}
  <div class="row" class:active={i === active}>
    <div
      id={optDomId(o.id)}
      role="option"
      tabindex="-1"
      aria-selected={sel}
      class="opt"
      onclick={() => choose(o)}
      onkeydown={(e) => e.key === 'Enter' && choose(o)}
      onpointermove={() => (active = i)}
    >
      {@render main()}
      {#if sel}<Check size={16} strokeWidth={1.75} aria-hidden="true" class="check" />{/if}
    </div>
    {#if extra}{@render extra()}{/if}
  </div>
{/snippet}

{#snippet voiceRow(v: VoiceEntry)}
  {@const o = { id: `v-${v.name}`, kind: 'voice' as const, entry: v }}
  {#snippet main()}
    {@render dot(v.hue)}
    <span class="name">{v.display}</span>
    {#if v.lang}<span class="mono faint small">{langGender(v)}</span>{/if}
    {#if !v.starter && v.description}<span class="faint small desc">{v.description}</span>{/if}
    {#each v.tags as t (t)}
      <Tooltip text={TAG_TEXT[t].tip}><span class="chip tag">{TAG_TEXT[t].label}</span></Tooltip>
    {/each}
  {/snippet}
  {#snippet extra()}
    <VoicePreviewButton voice={v} tabindex={activeId === o.id ? 0 : -1} />
  {/snippet}
  {@render option(o, main, extra)}
{/snippet}

<div class="voice-picker" use:droptarget={{ label: 'Use as voice', accepts: ['clip'], onDrop }}>
  <button
    bind:this={trigger}
    type="button"
    class="trigger"
    aria-haspopup="dialog"
    aria-expanded={open}
    aria-label={`${label}: ${multi ? `${real.length} speakers, ${real.map(voiceLabel).join(', ')}` : voiceLabel(current ?? { kind: 'default' })}`}
    onclick={toggle}
  >
    {#if multi}
      <span class="dots">{#each real as r, k (k)}{@render dot(hueOf(r))}{/each}</span>
      <span class="ref-name">{real.length} speakers</span>
      <span class="faint small ellipsis">{real.map(voiceLabel).join(', ')}</span>
    {:else}
      {@render refLine(current ?? { kind: 'default' })}
    {/if}
    <ChevronDown size={16} strokeWidth={1.75} class="chev" />
  </button>
</div>

<Popover bind:open anchor={trigger} width={380} label={`Choose ${label.toLocaleLowerCase()}`} onclose={onPopClose}>
  {#if view === 'several'}
    <div class="several">
      <div class="head">Several speakers</div>
      {#if real.length}
        <ol class="refs">
          {#each real as r, i (i)}
            <li>
              <span class="mono faint small">{i + 1}</span>
              {@render refLine(r)}
              <span class="grow"></span>
              <button type="button" class="icon-btn sm" aria-label={`Move ${voiceLabel(r)} up`} disabled={i === 0} onclick={() => moveRef(i, -1)}>
                <ArrowUp size={14} strokeWidth={1.75} />
              </button>
              <button
                type="button"
                class="icon-btn sm"
                aria-label={`Move ${voiceLabel(r)} down`}
                disabled={i === real.length - 1}
                onclick={() => moveRef(i, 1)}
              >
                <ArrowDown size={14} strokeWidth={1.75} />
              </button>
              <button type="button" class="icon-btn sm" aria-label={`Remove ${voiceLabel(r)}`} onclick={() => removeRef(i)}>
                <X size={14} strokeWidth={1.75} />
              </button>
            </li>
          {/each}
        </ol>
      {:else}
        <p class="faint small">No speakers yet.</p>
      {/if}
      <button type="button" class="btn sm add" onclick={addSpeaker}><Plus size={16} strokeWidth={1.75} />Add speaker</button>
      <p class="hint warn warning">
        <TriangleAlert size={14} strokeWidth={1.75} aria-hidden="true" />
        <span>
          One request with several voices often puts lines in the wrong voice. Dialogue renders one line per request and keeps
          voices right. <a href="#/dialogue" onclick={() => (open = false)}>Open Dialogue</a>
        </span>
      </p>
      <div class="foot">
        <button type="button" class="btn sm" onclick={close}>Done</button>
      </div>
    </div>
  {:else}
    <div class="list-view">
      {#if adding}<div class="head">Add a speaker</div>{/if}
      <input
        bind:this={input}
        class="input"
        type="search"
        placeholder="Search by name or language"
        aria-label="Search voices by name or language"
        role="combobox"
        aria-expanded="true"
        aria-controls={`vp-${uid}`}
        aria-autocomplete="list"
        aria-activedescendant={activeId ? optDomId(activeId) : undefined}
        bind:value={query}
        oninput={onQuery}
        onkeydown={onSearchKey}
      />
      <div bind:this={listbox} id={`vp-${uid}`} role="listbox" aria-label="Voices" class="listbox">
        {#if showDefault}
          {#snippet main()}
            <span class="name">Default</span><span class="faint small desc">the model’s own voice, no reference</span>
          {/snippet}
          {@render option({ id: 'default', kind: 'default' }, main)}
        {/if}
        {#if groups.own.length}
          <div role="group" aria-labelledby={`vp-${uid}-own`}>
            <div id={`vp-${uid}-own`} class="head">Your voices</div>
            {#each groups.own as v (v.name)}{@render voiceRow(v)}{/each}
          </div>
        {/if}
        {#if groups.starters.length}
          <div class="head">Starter voices</div>
          {#each groups.starters as g (g.lang)}
            <div role="group" aria-labelledby={`vp-${uid}-lang-${g.lang}`} data-lang={g.lang}>
              <div id={`vp-${uid}-lang-${g.lang}`} class="sub">{languageLabel(g.lang)}</div>
              {#each g.voices as v (v.name)}{@render voiceRow(v)}{/each}
            </div>
          {/each}
        {/if}
        {#if (showDefault || groups.own.length || groups.starters.length) && (showClip || showSeveral)}<hr />{/if}
        {#if showClip}
          {#snippet main()}
            <span class="name">Clip…</span><span class="faint small desc">choose or drop a shelf clip</span>
          {/snippet}
          {@render option({ id: 'clip', kind: 'clip' }, main)}
        {/if}
        {#if showSeveral}
          {#snippet main()}
            <span class="name">Several speakers…</span><span class="faint small desc">an ordered list of voices</span>
          {/snippet}
          {@render option({ id: 'several', kind: 'several' }, main)}
        {/if}
        {#if !options.length}<p class="faint small none">No voice matches.</p>{/if}
      </div>
      {#if clipRef && !adding}
        {@const m = getClipMeta(clipRef.clipId)}
        <div class="region">
          <span class="small">Clip · <strong>{m?.name ?? 'missing clip'}</strong></span>
          <div class="region-row">
            <label class="small" for={`vp-${uid}-start`}>From</label>
            <input
              id={`vp-${uid}-start`}
              class="input mono"
              type="number"
              min="0"
              step="0.1"
              placeholder="0"
              value={clipRef.start ?? ''}
              onchange={(e) => setRegion('start', e)}
            />
            <label class="small" for={`vp-${uid}-end`}>to</label>
            <input
              id={`vp-${uid}-end`}
              class="input mono"
              type="number"
              min="0"
              step="0.1"
              placeholder={m ? String(Math.min(m.duration, 30).toFixed(1)) : '30'}
              value={clipRef.end ?? ''}
              onchange={(e) => setRegion('end', e)}
            />
            <span class="small faint">s</span>
          </div>
          <span class="hint">Empty: the first 30 s of the clip.</span>
        </div>
      {/if}
    </div>
  {/if}
</Popover>

<ClipChooser bind:open={choosing} title="Use a clip as the voice" onpick={onClipPicked} />

<style>
  .voice-picker {
    display: inline-flex;
    min-width: 0;
    max-width: 100%;
  }
  .trigger {
    display: inline-flex;
    align-items: center;
    gap: var(--s2);
    height: 36px;
    min-width: 180px;
    max-width: 100%;
    padding: 0 var(--s3);
    border: 1px solid var(--line-strong);
    border-radius: var(--r-sm);
    background: var(--surface);
    color: var(--text);
    font-size: var(--fs-14);
    text-align: left;
  }
  .trigger :global(.chev) {
    margin-left: auto;
    color: var(--text-3);
    flex: none;
  }
  .ref-name {
    font-weight: 500;
    white-space: nowrap;
  }
  .ellipsis {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    min-width: 0;
  }
  .dots {
    display: inline-flex;
    gap: 2px;
  }
  .list-view,
  .several {
    display: flex;
    flex-direction: column;
    gap: var(--s2);
    padding: var(--s2);
  }
  .listbox {
    display: flex;
    flex-direction: column;
    max-height: min(420px, 55dvh);
    overflow: auto;
  }
  .head {
    padding: var(--s2) var(--s2) var(--s1);
    font-size: var(--fs-12);
    font-weight: 500;
    color: var(--text-2);
  }
  .sub {
    padding: var(--s1) var(--s3) 2px;
    font-size: var(--fs-12);
    color: var(--text-3);
  }
  .row {
    display: flex;
    align-items: center;
    gap: var(--s1);
    border-radius: var(--r-xs);
    padding-right: var(--s1);
  }
  .row.active {
    background: var(--surface-2);
  }
  .opt {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: var(--s2);
    flex: 1;
    min-width: 0;
    min-height: 36px;
    padding: var(--s1) var(--s2);
    cursor: pointer;
  }
  .opt :global(.check) {
    margin-left: auto;
  }
  .name {
    font-weight: 500;
  }
  .desc {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    min-width: 0;
  }
  .tag {
    height: 22px;
    padding: 0 var(--s2);
    font-size: var(--fs-12);
  }
  hr {
    width: 100%;
    border: 0;
    border-top: 1px solid var(--line);
    margin: var(--s1) 0;
  }
  .none {
    padding: var(--s2);
    margin: 0;
  }
  .region {
    display: flex;
    flex-direction: column;
    gap: var(--s1);
    padding: var(--s2);
    border-top: 1px solid var(--line);
  }
  .region-row {
    display: flex;
    align-items: center;
    gap: var(--s2);
  }
  .region-row .input {
    width: 88px;
  }
  .refs {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: var(--s1);
  }
  .refs li {
    display: flex;
    align-items: center;
    gap: var(--s2);
    min-height: 36px;
  }
  .grow {
    flex: 1;
  }
  .add {
    align-self: flex-start;
  }
  .warning {
    display: flex;
    gap: var(--s2);
    align-items: flex-start;
    margin: 0;
  }
  .warning a {
    color: inherit;
    text-decoration: underline;
  }
  .foot {
    display: flex;
    justify-content: flex-end;
  }
  @media (max-width: 759px) {
    .opt,
    .refs li {
      min-height: 44px;
    }
  }
</style>
