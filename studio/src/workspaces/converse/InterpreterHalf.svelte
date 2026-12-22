<script lang="ts">
  import { Mic, Square } from '@lucide/svelte';
  import LanguageSelect from '../../components/LanguageSelect.svelte';
  import Segmented from '../../components/Segmented.svelte';
  import Tooltip from '../../components/Tooltip.svelte';
  import VoicePicker from '../../components/VoicePicker.svelte';
  import type { HalfSettings, Side, Utterance, VoiceMode } from '../../lib/flows/interpreter.svelte';
  import { rosterCode } from '../../lib/languages';
  import { media } from '../../lib/media.svelte';

  /**
   * One person's half: their language, the voice their words are spoken in on the other side, their messages (what
   * they said, in their language, and the other person's words translated), and the talk button.
   */
  let {
    side,
    half,
    otherLanguage,
    utterances,
    capturing,
    starting,
    playing,
    disabledReason,
    ontap,
  }: {
    side: Side;
    half: HalfSettings;
    otherLanguage: string;
    utterances: Utterance[];
    capturing: boolean;
    starting: boolean;
    playing: boolean;
    disabledReason: string;
    ontap: () => void;
  } = $props();

  // The phone layout (P3) is narrower: "Voice ▾" instead of "Registered", and no field labels.
  const MODES = $derived<{ value: VoiceMode; label: string }[]>([
    { value: 'mine', label: 'My voice' },
    { value: 'registered', label: media.phone ? 'Voice' : 'Registered' },
    { value: 'default', label: 'Default' },
  ]);

  let list = $state<HTMLOListElement>();
  $effect(() => {
    void utterances.length;
    void utterances.at(-1)?.translation;
    if (list) list.scrollTop = list.scrollHeight;
  });

  const who = $derived(side === 0 ? 'top' : 'bottom');
</script>

<section class="half" aria-label={`${half.language} speaker (${who})`}>
  <div class="controls">
    <div class="lang">
      <LanguageSelect bind:value={half.language} label="Language" showLabel={!media.phone} />
    </div>
    <div class="field">
      {#if !media.phone}<span class="label" aria-hidden="true">Voice</span>{/if}
      <Segmented options={MODES} bind:value={half.voiceMode} label={`Voice (${who})`} />
    </div>
  </div>
  {#if half.voiceMode === 'registered'}
    <VoicePicker
      single
      label={`Registered voice (${who})`}
      preferLanguage={rosterCode(otherLanguage)}
      bind:refs={() => [half.voice], (r) => (half.voice = r[0] ?? { kind: 'default' })}
    />
  {/if}

  <ol class="messages" bind:this={list} aria-label={`Messages in ${half.language}`}>
    {#each utterances as u (u.id)}
      {#if u.side === side}
        <li class="msg said">
          <span class="who">You said</span>
          {#if u.transcript}
            <p data-material="text" data-clip-id={u.clipId}>{u.transcript}</p>
          {:else}
            <p class="faint">{u.transcript === null ? 'Not transcribed' : 'transcribing…'}</p>
          {/if}
        </li>
      {:else}
        <li class="msg translated" class:pending={u.translation === undefined}>
          <span class="who">Translated</span>
          {#if u.translation}
            <p data-material="text">{u.translation}</p>
          {:else}
            <p class="faint">{u.translation === null ? 'Translation failed' : 'translating…'}</p>
          {/if}
        </li>
      {/if}
    {/each}
  </ol>

  <div class="talk">
    <Tooltip text={disabledReason}>
      <button
        type="button"
        class="talk-btn"
        class:capturing
        aria-pressed={capturing}
        disabled={!!disabledReason || starting}
        onclick={ontap}
      >
        {#if playing}
          <Square size={22} strokeWidth={1.75} /><span>Stop</span>
        {:else}
          <Mic size={22} strokeWidth={1.75} /><span>{capturing ? 'Listening' : media.phone ? 'Talk' : 'Tap to talk'}</span>
        {/if}
      </button>
    </Tooltip>
    <p class="hint">{capturing ? 'Tap again or pause to finish' : 'Tapping either button stops playback'}</p>
  </div>
</section>

<style>
  .half {
    display: flex;
    flex-direction: column;
    gap: var(--s3);
    min-height: 0;
    padding: var(--s4);
    border: 1px solid var(--line);
    border-radius: var(--r-lg);
    background: var(--surface);
  }
  :global([data-theme='light']) .half {
    box-shadow: var(--shadow-1);
  }
  .controls {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    gap: var(--s3);
  }
  .lang {
    min-width: 160px;
  }
  .messages {
    flex: 1;
    min-height: 120px;
    overflow: auto;
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: var(--s2);
  }
  .msg {
    max-width: 85%;
    padding: var(--s2) var(--s3);
    border-radius: var(--r-md);
  }
  .msg p {
    margin: 2px 0 0;
    overflow-wrap: anywhere;
  }
  .said {
    align-self: flex-end;
    background: var(--surface-2);
  }
  .translated {
    align-self: flex-start;
    border: 1px solid var(--line-strong);
  }
  .translated.pending {
    border-style: dashed;
  }
  .who {
    font-size: var(--fs-12);
    font-weight: 500;
    color: var(--text-2);
  }
  .talk {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--s2);
  }
  .talk-btn {
    display: inline-flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: var(--s1);
    width: 96px;
    height: 96px;
    border-radius: var(--r-pill);
    border: 1px solid var(--line-strong);
    background: var(--surface-2);
    color: var(--text);
    font-weight: 500;
    font-size: var(--fs-13);
  }
  .talk-btn:hover:not(:disabled) {
    border-color: var(--text-2);
  }
  .talk-btn:disabled {
    opacity: 0.5;
  }
  .talk-btn.capturing {
    border-color: var(--brand);
    color: var(--brand);
  }
  .hint {
    margin: 0;
    color: var(--text-2);
    font-size: var(--fs-12);
  }
  @media (max-width: 759px) {
    .half {
      padding: var(--s3);
      gap: var(--s2);
    }
    .controls {
      gap: var(--s2);
    }
    .lang {
      min-width: 0;
      width: 130px;
    }
    .messages {
      min-height: 48px;
    }
    .talk-btn {
      width: 72px;
      height: 72px;
    }
  }
</style>
