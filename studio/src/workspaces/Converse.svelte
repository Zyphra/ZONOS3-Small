<script lang="ts">
  import { untrack } from 'svelte';
  import { History, Mic, MicOff, Settings2 } from '@lucide/svelte';
  import WorkspaceHeader from '../components/WorkspaceHeader.svelte';
  import Segmented from '../components/Segmented.svelte';
  import Tooltip from '../components/Tooltip.svelte';
  import ModeSwitch from './converse/ModeSwitch.svelte';
  import Orb from './converse/Orb.svelte';
  import Transcript from './converse/Transcript.svelte';
  import Composer from './converse/Composer.svelte';
  import SettingsDrawer from './converse/SettingsDrawer.svelte';
  import ConversationsDrawer from './converse/ConversationsDrawer.svelte';
  import { isTextField, PRIMARY_EVENT } from '../app/keys';
  import { server, statusLabel } from '../lib/api/health.svelte';
  import { MicError, type MicErrorKind } from '../lib/audio/mic';
  import { reportError } from '../lib/errors';
  import { Assistant, STATE_LABEL, type Turn } from '../lib/flows/assistant.svelte';
  import { media } from '../lib/media.svelte';
  import { createDoc, useDoc } from '../lib/store/docs.svelte';
  import { prefs, type ConverseMode } from '../lib/store/prefs.svelte';

  interface ConversationData {
    turns: Turn[];
  }

  const NEW_TITLE = 'New conversation';
  const MODES: { value: ConverseMode; label: string }[] = [
    { value: 'hands-free', label: 'Hands-free' },
    { value: 'hold', label: 'Hold to talk' },
    { value: 'type', label: 'Type' },
  ];

  const assistant = new Assistant();
  const handle = useDoc<ConversationData>('conversation', null, () => ({ title: NEW_TITLE, data: { turns: [] } }));
  let loadedId = $state<string | null>(null);
  let settingsOpen = $state(false);
  let historyOpen = $state(false);
  let composer = $state<ReturnType<typeof Composer>>();

  // ------------------------------------------------------------------ the conversation doc

  $effect(() => {
    const doc = handle.doc;
    if (!doc || doc.id === loadedId) return;
    untrack(() => {
      assistant.load($state.snapshot(doc.data.turns) as Turn[]);
      loadedId = doc.id;
    });
  });

  $effect(() => {
    const turns = $state.snapshot(assistant.turns) as Turn[];
    untrack(() => {
      const doc = handle.doc;
      if (!doc || doc.id !== loadedId) return;
      doc.data.turns = turns;
      if (doc.title === NEW_TITLE) {
        const first = turns.find((t) => t.role === 'user' && (t.text || t.heard));
        const text = (first?.text || first?.heard || '').trim();
        if (text) doc.title = text.length > 40 ? `${text.slice(0, 40).trimEnd()}…` : text;
      }
    });
  });

  async function newConversation() {
    const id = await createDoc<ConversationData>('conversation', NEW_TITLE, { turns: [] });
    await handle.open(id);
  }

  $effect(() => () => {
    assistant.destroy();
    void handle.destroy();
  });

  // ------------------------------------------------------------------ mic and modes

  let micBlocked = $state<MicErrorKind | null>(typeof window !== 'undefined' && !window.isSecureContext ? 'insecure' : null);

  $effect(() => {
    if (micBlocked || !navigator.permissions?.query) return;
    navigator.permissions
      .query({ name: 'microphone' as PermissionName })
      .then((p) => {
        if (p.state === 'denied') micBlocked = 'denied';
      })
      .catch(() => {});
  });

  const mode = $derived<ConverseMode>(micBlocked ? 'type' : prefs.converse.mode);
  const notReady = $derived(server.status !== 'ready');
  const reason = $derived(notReady ? statusLabel() : '');
  const capturing = $derived(assistant.running && (mode === 'hands-free' || assistant.holding));

  // Switching modes closes the mic: hands-free and hold to talk open it differently.
  let lastMode: ConverseMode | null = null;
  $effect(() => {
    const m = mode;
    untrack(() => {
      if (lastMode !== null && lastMode !== m && assistant.running) assistant.stop();
      lastMode = m;
    });
  });

  $effect(() => {
    void prefs.converse.sensitivity;
    void prefs.converse.redemptionMs;
    untrack(() => assistant.applyVadSettings());
  });

  function micFailed(e: unknown) {
    if (e instanceof MicError) micBlocked = e.kind;
    else reportError(e);
  }

  async function toggleListening() {
    if (assistant.running) return assistant.stop();
    if (notReady) return;
    Assistant.headphonesHint();
    try {
      await assistant.start();
    } catch (e) {
      micFailed(e);
    }
  }

  function holdStart(e?: PointerEvent) {
    if (notReady) return;
    if (e) (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    assistant.holdStart().catch(micFailed);
  }

  function holdEnd() {
    assistant.holdEnd().catch((e: unknown) => reportError(e));
  }

  // Hold to talk: Space anywhere outside a text field (captured before the global Space = play/pause).
  $effect(() => {
    if (mode !== 'hold') return;
    const down = (e: KeyboardEvent) => {
      if (e.key !== ' ' || isTextField(e.target) || e.metaKey || e.ctrlKey || e.altKey || document.querySelector('dialog[open]')) return;
      e.preventDefault();
      if (!e.repeat) holdStart();
    };
    const up = (e: KeyboardEvent) => {
      if (e.key !== ' ' || !assistant.holding) return;
      e.preventDefault();
      holdEnd();
    };
    window.addEventListener('keydown', down, true);
    window.addEventListener('keyup', up, true);
    return () => {
      window.removeEventListener('keydown', down, true);
      window.removeEventListener('keyup', up, true);
    };
  });

  function send(text: string, clipIds: string[]) {
    if (notReady) return;
    assistant.sendText(text, clipIds);
  }

  // ⌘↵: send what is composed, else start or stop listening.
  $effect(() => {
    const f = () => {
      if (composer?.send()) return;
      if (mode === 'hands-free') void toggleListening();
    };
    window.addEventListener(PRIMARY_EVENT, f);
    return () => window.removeEventListener(PRIMARY_EVENT, f);
  });

  const hint = $derived.by(() => {
    if (mode === 'type') return 'Type below; the reply is spoken.';
    if (mode === 'hold') return assistant.holding ? 'Release to send' : 'Hold Space, or press and hold the mic';
    if (!assistant.running) return 'Start listening, then just talk';
    return prefs.converse.interrupt ? 'Speak any time to interrupt' : 'Speak when the assistant is done';
  });

  const banner = $derived(
    micBlocked === 'insecure'
      ? 'Microphone unavailable: open the studio on localhost (SSH port-forward) or https.'
      : micBlocked
        ? 'Microphone unavailable: allow it in the browser’s site settings (or connect one), then reload. Typing still works.'
        : '',
  );
</script>

<WorkspaceHeader title="Converse" description="Talk with the model hands-free. Interrupt it any time.">
  {#snippet actions()}
    <ModeSwitch current="assistant" />
  {/snippet}
</WorkspaceHeader>

{#if banner}
  <p class="banner" role="status"><MicOff size={18} strokeWidth={1.75} /> {banner}</p>
{/if}

<div class="converse hue-live">
  <section class="stage" aria-label="Voice">
    {#if media.phone && assistant.turns.length}
      <div class="recent">
        <Transcript turns={assistant.turns.slice(-2)} compact live={assistant.state === 'thinking' || assistant.state === 'speaking'} />
      </div>
    {/if}
    <Orb phase={assistant.state} stream={assistant.stream} />
    <p class="state" data-state={assistant.state} data-testid="converse-state">{STATE_LABEL[assistant.state]}</p>
    <p class="sr-only" aria-live="polite">{STATE_LABEL[assistant.state]}</p>
    <Segmented
      options={MODES.map((m) => ({ ...m, disabled: !!micBlocked && m.value !== 'type' }))}
      bind:value={() => mode, (v) => v && (prefs.converse.mode = v)}
      label="Input mode"
    />
    {#if mode !== 'type'}
      <Tooltip text={assistant.running ? '' : reason}>
        {#if mode === 'hands-free'}
          <button
            type="button"
            class="mic"
            class:capturing
            aria-pressed={assistant.running}
            aria-label={assistant.running ? 'Stop listening' : 'Start listening'}
            disabled={assistant.starting || (!assistant.running && notReady)}
            onclick={toggleListening}
          >
            {#if assistant.running}<Mic size={24} strokeWidth={1.75} />{:else}<MicOff size={24} strokeWidth={1.75} />{/if}
            <span class="mic-label">{assistant.running ? 'Stop' : 'Start'}</span>
          </button>
        {:else}
          <button
            type="button"
            class="mic"
            class:capturing
            aria-pressed={assistant.holding}
            aria-label="Hold to talk"
            disabled={notReady}
            onpointerdown={holdStart}
            onpointerup={holdEnd}
            onpointercancel={holdEnd}
          >
            <Mic size={24} strokeWidth={1.75} />
            <span class="mic-label">Hold</span>
          </button>
        {/if}
      </Tooltip>
    {/if}
    <p class="hint">{hint}</p>
    {#if media.phone}
      <div class="compose">{@render compose()}</div>
      {#if assistant.turns.length}
        <details class="whole">
          <summary>Whole conversation</summary>
          <Transcript turns={assistant.turns} />
        </details>
      {/if}
    {/if}
  </section>

  <section class="talk" aria-label="Conversation">
    <div class="talk-head">
      <h2 class="title">{handle.doc?.title ?? NEW_TITLE}</h2>
      <button type="button" class="btn sm" onclick={() => (historyOpen = true)}><History size={16} strokeWidth={1.75} /> Conversations</button>
      <button type="button" class="btn sm" onclick={() => (settingsOpen = true)}><Settings2 size={16} strokeWidth={1.75} /> Settings</button>
    </div>
    {#if !media.phone}
      <Transcript turns={assistant.turns} live={assistant.state === 'thinking' || assistant.state === 'speaking'} />
      <div class="compose">{@render compose()}</div>
    {/if}
  </section>
</div>

{#snippet compose()}
  <Composer bind:this={composer} disabledReason={reason} placeholder={media.phone ? 'Type a message' : undefined} onsend={send} />
{/snippet}

<SettingsDrawer bind:open={settingsOpen} />
<ConversationsDrawer bind:open={historyOpen} currentId={handle.doc?.id ?? null} onopen={(id) => void handle.open(id)} onnew={() => void newConversation()} />

<style>
  .banner {
    display: flex;
    align-items: center;
    gap: var(--s2);
    margin: 0 0 var(--s4);
    padding: var(--s3) var(--s4);
    border: 1px solid var(--line-strong);
    border-radius: var(--r-md);
    background: var(--surface);
    color: var(--text-2);
  }
  .converse {
    display: grid;
    grid-template-columns: 340px minmax(0, 1fr);
    gap: var(--s6);
    height: max(520px, calc(100dvh - var(--transport-h) - 180px));
  }
  .stage {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: var(--s4);
    min-height: 0;
  }
  .state {
    margin: 0;
    font-size: var(--fs-28);
    font-weight: 300;
    letter-spacing: -0.02em;
  }
  .mic {
    display: inline-flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 2px;
    width: 64px;
    height: 64px;
    border-radius: var(--r-pill);
    border: 1px solid var(--line-strong);
    background: var(--surface);
    color: var(--text);
    touch-action: none;
    user-select: none;
    transition:
      background var(--t-fast) var(--ease),
      border-color var(--t-fast) var(--ease);
  }
  .mic:hover:not(:disabled) {
    background: var(--surface-2);
  }
  .mic:disabled {
    opacity: 0.5;
  }
  /* The one place besides the record dot where orange marks live capture. */
  .mic.capturing {
    border-color: var(--brand);
    color: var(--brand);
  }
  .mic-label {
    font-size: var(--fs-12);
    font-weight: 500;
  }
  .hint {
    margin: 0;
    color: var(--text-2);
    font-size: var(--fs-13);
    text-align: center;
  }
  .talk {
    display: flex;
    flex-direction: column;
    gap: var(--s4);
    min-height: 0;
  }
  .talk > :global(.turns) {
    flex: 1;
  }
  .talk-head {
    display: flex;
    align-items: center;
    gap: var(--s2);
    padding-bottom: var(--s3);
    border-bottom: 1px solid var(--line);
  }
  .title {
    flex: 1;
    min-width: 0;
    font-size: var(--fs-16);
    font-weight: 500;
    letter-spacing: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .compose {
    margin-top: auto;
  }
  .recent {
    align-self: stretch;
  }
  .whole summary {
    cursor: pointer;
    color: var(--text-2);
    padding: var(--s2) 0;
  }
  @media (max-width: 1023px) {
    .converse {
      grid-template-columns: minmax(0, 1fr);
      height: auto;
    }
    .talk > :global(.turns) {
      max-height: 60vh;
    }
  }
  @media (max-width: 759px) {
    .converse {
      gap: var(--s4);
    }
    .mic {
      width: 72px;
      height: 72px;
    }
    .talk {
      order: -1;
    }
    .talk-head {
      border-bottom: 0;
      padding-bottom: 0;
    }
    .talk-head .title {
      display: none;
    }
    .stage .compose,
    .whole {
      align-self: stretch;
    }
  }
</style>
