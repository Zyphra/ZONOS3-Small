<script lang="ts">
  import { MicOff } from '@lucide/svelte';
  import WorkspaceHeader from '../components/WorkspaceHeader.svelte';
  import Switch from '../components/Switch.svelte';
  import ModeSwitch from './converse/ModeSwitch.svelte';
  import InterpreterHalf from './converse/InterpreterHalf.svelte';
  import { server, statusLabel } from '../lib/api/health.svelte';
  import { MicError, type MicErrorKind } from '../lib/audio/mic';
  import { reportError } from '../lib/errors';
  import { InterpreterSession, newInterpreterData, type InterpreterData, type Side } from '../lib/flows/interpreter.svelte';
  import { media } from '../lib/media.svelte';
  import { useDoc } from '../lib/store/docs.svelte';
  import { prefs } from '../lib/store/prefs.svelte';
  import { PRIMARY_EVENT } from '../app/keys';

  const handle = useDoc<InterpreterData>('interpreter', null, () => ({ title: 'Interpreter', data: newInterpreterData() }));
  const session = new InterpreterSession(() => handle.doc?.data ?? null);

  $effect(() => () => {
    session.destroy();
    void handle.destroy();
  });

  let micBlocked = $state<MicErrorKind | null>(typeof window !== 'undefined' && !window.isSecureContext ? 'insecure' : null);

  const faceToFace = $derived(prefs.interpreter.faceToFace ?? media.phone);
  const reason = $derived(server.status !== 'ready' ? statusLabel() : micBlocked ? 'Microphone unavailable' : '');

  async function tap(side: Side) {
    try {
      await session.tap(side);
    } catch (e) {
      if (e instanceof MicError) micBlocked = e.kind;
      else reportError(e);
    }
  }

  // ⌘↵ finishes the utterance being captured.
  $effect(() => {
    const f = () => {
      if (session.capturing !== null) void session.finish();
    };
    window.addEventListener(PRIMARY_EVENT, f);
    return () => window.removeEventListener(PRIMARY_EVENT, f);
  });
</script>

<div class="interp">
  <WorkspaceHeader title="Converse" description="Two people, two languages, each heard in their own voice.">
    {#snippet actions()}
      <ModeSwitch current="interpreter" />
    {/snippet}
  </WorkspaceHeader>

  {#if micBlocked}
    <p class="banner" role="status">
      <MicOff size={18} strokeWidth={1.75} />
      {micBlocked === 'insecure'
        ? 'Microphone unavailable: open the studio on localhost (SSH port-forward) or https.'
        : 'Microphone unavailable: allow it in the browser’s site settings (or connect one), then reload.'}
    </p>
  {/if}

  <div class="bar">
    <Switch checked={faceToFace} label="Face to face" onchange={(v) => (prefs.interpreter.faceToFace = v)} />
  </div>

  {#if handle.doc}
    {@const data = handle.doc.data}
    <div class="halves" class:face={faceToFace}>
      {#each [0, 1] as const as side (side)}
        <div class="slot" class:rotated={faceToFace && side === 0}>
          <InterpreterHalf
            {side}
            half={data.halves[side]}
            otherLanguage={data.halves[side === 0 ? 1 : 0].language}
            utterances={data.utterances}
            capturing={session.capturing === side}
            starting={session.starting === side}
            playing={session.playing}
            disabledReason={reason}
            ontap={() => tap(side)}
          />
        </div>
      {/each}
    </div>
  {/if}
</div>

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
  .bar {
    margin-bottom: var(--s4);
  }
  .halves {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    gap: var(--s5);
    height: max(480px, calc(100dvh - var(--transport-h) - 230px));
  }
  .halves.face {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: minmax(0, 1fr) minmax(0, 1fr);
    gap: var(--s3);
    height: max(640px, calc(100dvh - var(--transport-h) - 230px));
  }
  .slot {
    display: flex;
    flex-direction: column;
    min-height: 0;
  }
  .slot > :global(.half) {
    flex: 1;
  }
  .rotated {
    transform: rotate(180deg);
  }
  @media (max-width: 759px) {
    /* P3: the face-to-face halves fill the screen; the phone header already names the workspace. */
    .interp :global(.ws-head p) {
      display: none;
    }
    .bar {
      margin-bottom: var(--s3);
    }
    .halves.face {
      gap: var(--s2);
      height: max(540px, calc(100dvh - 330px));
    }
    .halves:not(.face) {
      grid-template-columns: minmax(0, 1fr);
      height: auto;
    }
  }
</style>
