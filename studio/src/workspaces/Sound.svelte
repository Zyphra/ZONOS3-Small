<script lang="ts">
  import { untrack } from 'svelte';
  import { PRIMARY_EVENT } from '../app/keys';
  import { route } from '../app/router.svelte';
  import Segmented from '../components/Segmented.svelte';
  import WorkspaceHeader from '../components/WorkspaceHeader.svelte';
  import { server } from '../lib/api/health.svelte';
  import { handoff } from '../lib/handoff.svelte';
  import ContinuePanel from './sound/ContinuePanel.svelte';
  import GeneratePanel from './sound/GeneratePanel.svelte';
  import { applyIntent, chainBusy, extend, gen, generate, setSource, ui, type Tab } from './sound/state.svelte';

  const ready = $derived(server.status === 'ready');

  // Cross-workspace prefill (Sound like this, Use as sound prompt, Remix).
  $effect(() => {
    const h = handoff.sound;
    if (!h) return;
    untrack(() => applyIntent(h));
    handoff.sound = null;
  });

  // `#/sound?source=<clipId>` opens Continue with that source.
  $effect(() => {
    const source = route.name === 'sound' ? route.query.source : undefined;
    if (!source) return;
    untrack(() => {
      ui.tab = 'continue';
      setSource(source);
    });
  });

  // ⌘↵: Generate or Extend, by tab.
  $effect(() => {
    const onPrimary = (e: Event) => {
      if (e.defaultPrevented || !ready) return;
      if (ui.tab === 'generate') {
        if (!gen.prompt.trim()) return;
        e.preventDefault();
        void generate();
      } else if (!chainBusy()) {
        e.preventDefault();
        void extend();
      }
    };
    window.addEventListener(PRIMARY_EVENT, onPrimary);
    return () => window.removeEventListener(PRIMARY_EVENT, onPrimary);
  });

  const TABS: { value: Tab; label: string }[] = [
    { value: 'generate', label: 'Generate' },
    { value: 'continue', label: 'Continue' },
  ];
</script>

<WorkspaceHeader title="Sound" description="Generate sound from a description, or continue any clip." />

<div class="sound hue-sound">
  <Segmented options={TABS} value={ui.tab} label="Sound mode" onchange={(t) => (ui.tab = t)} />
  {#if ui.tab === 'generate'}
    <GeneratePanel {ready} />
  {:else}
    <ContinuePanel {ready} />
  {/if}
</div>

<style>
  .sound {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: var(--s5);
  }
  .sound > :global(:first-child) {
    align-self: flex-start;
  }
</style>
