<script lang="ts">
  import { Paperclip, Play } from '@lucide/svelte';
  import { formatDuration } from '../../lib/clip-kinds';
  import { latencyLine, type Turn } from '../../lib/flows/assistant.svelte';
  import { playClip } from '../../lib/audio/transport.svelte';
  import { getClipMeta } from '../../lib/store/clips.svelte';

  /**
   * The conversation as turns: the user's (what they typed, or "You said …" once transcribed) and the assistant's
   * (text, "Interrupted", the latency line). Turns with a saved clip get a play button. Turn text is text material.
   */
  let { turns, live = false, compact = false }: { turns: Turn[]; live?: boolean; compact?: boolean } = $props();

  let list = $state<HTMLOListElement>();

  $effect(() => {
    const last = turns.at(-1);
    void last?.text;
    void last?.heard;
    void turns.length;
    if (list) list.scrollTop = list.scrollHeight;
  });

  const userText = (t: Turn) => (t.spoken ? (t.heard ? `You said: ${t.heard}` : t.hearing ? 'You said …' : '') : t.text);
</script>

<ol class="turns" class:compact bind:this={list} aria-label="Conversation">
  {#each turns as t, i (t.id)}
    {#if t.role === 'user'}
      <li class="turn user enter">
        <div class="head">
          {#if t.clipId}
            <button type="button" class="icon-btn sm" aria-label="Play your turn" onclick={() => playClip(t.clipId!)}>
              <Play size={14} strokeWidth={1.75} />
            </button>
          {/if}
          <span class="who">You{#if t.duration}<span class="mono"> · {formatDuration(t.duration)}</span>{/if}</span>
        </div>
        {#if userText(t)}
          <p class="text" data-material="text" data-clip-id={t.clipId}>{userText(t)}</p>
        {/if}
        {#if t.spoken && t.text}
          <p class="text" data-material="text">{t.text}</p>
        {/if}
        {#each t.attachments ?? [] as id (id)}
          <span class="chip"><Paperclip size={14} strokeWidth={1.75} /> {getClipMeta(id)?.name ?? 'Attached clip'}</span>
        {/each}
      </li>
    {:else}
      <li class="turn assistant enter">
        <div class="head">
          {#if t.clipId}
            <button type="button" class="icon-btn sm" aria-label="Play the assistant's turn" onclick={() => playClip(t.clipId!)}>
              <Play size={14} strokeWidth={1.75} />
            </button>
          {/if}
          <span class="who">Assistant</span>
          {#if t.interrupted}<span class="badge plain">Interrupted</span>{/if}
          {#if t.failed}<span class="badge bad">No reply</span>{/if}
        </div>
        {#if t.text || t.interrupted}
          <p class="text" data-material="text" data-clip-id={t.clipId}>
            {t.text}{#if t.interrupted}{' …'}{/if}{#if live && i === turns.length - 1 && !t.interrupted && !t.failed}<span
                class="caret"
                aria-hidden="true"
              ></span>{/if}
          </p>
        {:else if live && i === turns.length - 1 && !t.failed}
          <p class="text faint">…</p>
        {/if}
        {#if !compact && latencyLine(t)}
          <p class="latency mono small muted">{latencyLine(t)}</p>
        {/if}
      </li>
    {/if}
  {:else}
    <li class="empty muted">Say something, or type below. The conversation shows here.</li>
  {/each}
</ol>

<style>
  .turns {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: var(--s4);
    overflow: auto;
    min-height: 0;
  }
  .turn {
    display: flex;
    flex-direction: column;
    gap: var(--s1);
    max-width: 92%;
  }
  .user {
    align-self: flex-end;
    padding: var(--s2) var(--s3);
    border-radius: var(--r-md);
    background: var(--surface-2);
    max-width: 80%;
  }
  .head {
    display: flex;
    align-items: center;
    gap: var(--s2);
  }
  .who {
    font-size: var(--fs-13);
    font-weight: 500;
  }
  .text {
    margin: 0;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .latency {
    margin: 0;
  }
  .caret {
    display: inline-block;
    width: 2px;
    height: 1em;
    margin-left: 2px;
    vertical-align: text-bottom;
    background: var(--text);
    animation: blink 1s steps(1) infinite;
  }
  @keyframes blink {
    50% {
      opacity: 0;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .caret {
      animation: none;
    }
  }
  .empty {
    padding: var(--s4) 0;
  }
  .compact {
    gap: var(--s2);
  }
  .compact .text {
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .compact .user {
    background: transparent;
    padding: 0;
    align-self: flex-start;
    max-width: 100%;
  }
</style>
