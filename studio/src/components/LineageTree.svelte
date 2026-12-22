<script lang="ts" module>
  import type { NoteKind } from '../lib/store/types';

  /** The Listen tab that shows a note of this kind. */
  export const NOTE_TAB: Record<NoteKind, 'transcribe' | 'translate' | 'describe' | 'ask' | 'notes'> = {
    transcript: 'transcribe',
    heard: 'transcribe',
    translation: 'translate',
    caption: 'describe',
    answer: 'ask',
    summary: 'notes',
    actions: 'notes',
  };
</script>

<script lang="ts">
  import { Captions, ChevronRight, Ear, FileText, Languages, ListTodo, MessageCircleQuestion, ScrollText } from '@lucide/svelte';
  import type { Component } from 'svelte';
  import { formatDuration, KIND_HUE, KIND_ICON, KIND_LABEL } from '../lib/clip-kinds';
  import { lineageTree, type LineageNode } from '../lib/lineage';
  import { dragMaterial, focused } from '../lib/material.svelte';
  import { clips } from '../lib/store/clips.svelte';
  import type { ClipMeta, Note } from '../lib/store/types';
  import { clipMatches } from './ClipCard.svelte';

  /**
   * The shelf's Lineage view: roots (no source) with the clips made from them nested below (16 px per level), each
   * clip's notes first as compact rows. Roots from the last 24 h start expanded; search keeps the matching clips and
   * their ancestors, expanded.
   */
  let { query = '', now }: { query?: string; now: number } = $props();

  const DAY = 86_400_000;
  const NOTE_ICON: Record<NoteKind, Component<{ size?: number; strokeWidth?: number }>> = {
    transcript: FileText,
    translation: Languages,
    caption: Captions,
    answer: MessageCircleQuestion,
    summary: ScrollText,
    actions: ListTodo,
    heard: Ear,
  };

  /** Explicit expand/collapse choices (by clip id); everything else follows the defaults. */
  let toggled = $state<Record<string, boolean>>({});

  const q = $derived(query.trim().toLowerCase());
  const tree = $derived(lineageTree(clips.list));

  /** With a query: the ids kept (matches and their ancestors). */
  const kept = $derived.by(() => {
    if (!q) return null;
    const out = new Set<string>();
    const walk = (n: LineageNode): boolean => {
      let any = clipMatches(n.clip, q);
      for (const k of n.children) if (walk(k)) any = true;
      if (any) out.add(n.clip.id);
      return any;
    };
    for (const n of tree) walk(n);
    return out;
  });

  const roots = $derived(kept ? tree.filter((n) => kept.has(n.clip.id)) : tree);
  const recent = $derived(roots.filter((n) => now - n.clip.created < DAY));
  const earlier = $derived(roots.filter((n) => now - n.clip.created >= DAY));

  function count(n: LineageNode): number {
    return n.children.reduce((s, k) => s + 1 + count(k), 0);
  }

  function expanded(n: LineageNode, depth: number): boolean {
    if (kept) return true;
    return toggled[n.clip.id] ?? (depth > 0 || now - n.clip.created < DAY);
  }

  function notesOf(c: ClipMeta): Note[] {
    const list = [...c.notes].sort((a, b) => a.created - b.created);
    return q ? list.filter((n) => n.text.toLowerCase().includes(q)) : list;
  }

  function oneLine(text: string): string {
    const t = text.replace(/\[[^\]]*\]/g, ' ').replace(/\s+/g, ' ').trim();
    return t.length > 60 ? `${t.slice(0, 60)}…` : t;
  }

  function focusClip(c: ClipMeta) {
    focused.material = { kind: 'clip', clipId: c.id };
    focused.label = c.name;
  }
</script>

{#snippet branch(n: LineageNode, depth: number)}
  {@const c = n.clip}
  {@const kids = kept ? n.children.filter((k) => kept.has(k.clip.id)) : n.children}
  {@const notes = notesOf(c)}
  {@const open = expanded(n, depth)}
  {@const Icon = KIND_ICON[c.kind]}
  <li>
    <div class="row" style:padding-left={`${depth * 16}px`}>
      {#if kids.length || notes.length}
        <button
          type="button"
          class="tog"
          class:open
          aria-expanded={open}
          aria-label={`${open ? 'Collapse' : 'Expand'} ${c.name}`}
          onclick={() => (toggled[c.id] = !open)}><ChevronRight size={14} strokeWidth={2} /></button
        >
      {:else}
        <span class="tog-space"></span>
      {/if}
      <a
        class="clip"
        href={`#/clip/${c.id}`}
        draggable="true"
        style:--hue={KIND_HUE[c.kind]}
        ondragstart={(e) => dragMaterial(e, { kind: 'clip', clipId: c.id })}
        onfocus={() => focusClip(c)}
      >
        <span class="icon" title={KIND_LABEL[c.kind]}><Icon size={16} strokeWidth={1.75} /></span>
        <span class="name">{c.name}</span>
        {#if !open && n.children.length}
          <span class="small faint">{count(n)} derived</span>
        {:else}
          <span class="mono small faint">{formatDuration(c.duration)}</span>
        {/if}
      </a>
    </div>
    {#if open && (notes.length || kids.length)}
      <ul>
        {#each notes as note (note.id)}
          {@const NIcon = NOTE_ICON[note.kind]}
          <li>
            <a
              class="note"
              href={`#/listen/${c.id}?tab=${NOTE_TAB[note.kind]}`}
              style:padding-left={`${(depth + 1) * 16 + 24}px`}
              draggable="true"
              ondragstart={(e) => dragMaterial(e, { kind: 'text', text: note.text, source: { clipId: c.id, noteId: note.id } })}
            >
              <span class="icon note-icon"><NIcon size={14} strokeWidth={1.75} /></span>
              <span class="name small"><span class="muted">{note.kind}</span> · {oneLine(note.text)}</span>
            </a>
          </li>
        {/each}
        {#each kids as k (k.clip.id)}
          {@render branch(k, depth + 1)}
        {/each}
      </ul>
    {/if}
  </li>
{/snippet}

<div class="lineage">
  {#if kept && roots.length === 0}
    <p class="faint small empty">No clips match “{query.trim()}”.</p>
  {/if}
  {#if recent.length}
    <h3 class="group">Today</h3>
    <ul class="tree">
      {#each recent as n (n.clip.id)}{@render branch(n, 0)}{/each}
    </ul>
  {/if}
  {#if earlier.length}
    <h3 class="group">Earlier</h3>
    <ul class="tree">
      {#each earlier as n (n.clip.id)}{@render branch(n, 0)}{/each}
    </ul>
  {/if}
</div>

<style>
  .lineage {
    display: flex;
    flex-direction: column;
    gap: var(--s1);
  }
  .group {
    font-size: var(--fs-13);
    font-weight: 500;
    letter-spacing: 0;
    color: var(--text-2);
    margin: var(--s2) 0 var(--s1);
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .row {
    display: flex;
    align-items: center;
    gap: 2px;
  }
  .tog,
  .tog-space {
    flex: none;
    width: 22px;
    height: 28px;
  }
  .tog {
    display: inline-grid;
    place-items: center;
    padding: 0;
    border: 0;
    border-radius: var(--r-xs);
    background: transparent;
    color: var(--text-3);
  }
  .tog:hover {
    color: var(--text);
    background: var(--surface-2);
  }
  .tog :global(svg) {
    transition: transform var(--t-fast) var(--ease);
  }
  .tog.open :global(svg) {
    transform: rotate(90deg);
  }
  .clip,
  .note {
    display: flex;
    align-items: center;
    gap: var(--s2);
    min-width: 0;
    min-height: 30px;
    padding: 0 var(--s2);
    border-radius: var(--r-xs);
    text-decoration: none;
    color: var(--text);
  }
  .clip {
    flex: 1;
  }
  .clip:hover,
  .note:hover {
    background: var(--surface-2);
  }
  .icon {
    display: inline-flex;
    flex: none;
    color: var(--hue);
  }
  .note-icon {
    color: var(--listen);
  }
  .name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .note .name {
    color: var(--text-2);
  }
  .empty {
    padding: var(--s3) 0;
  }
</style>
