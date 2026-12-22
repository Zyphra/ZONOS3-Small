<script lang="ts">
  import { Plus, Search } from '@lucide/svelte';
  import { untrack } from 'svelte';
  import { PRIMARY_EVENT } from '../app/keys';
  import { route } from '../app/router.svelte';
  import Modal from '../components/Modal.svelte';
  import NewVoiceDialog from '../components/NewVoiceDialog.svelte';
  import Segmented from '../components/Segmented.svelte';
  import Tooltip from '../components/Tooltip.svelte';
  import WorkspaceHeader from '../components/WorkspaceHeader.svelte';
  import { server, statusLabel } from '../lib/api/health.svelte';
  import { reportError } from '../lib/errors';
  import { handoff, type VoicesIntent } from '../lib/handoff.svelte';
  import { droptarget, type Material } from '../lib/material.svelte';
  import { media } from '../lib/media.svelte';
  import { toast } from '../lib/toasts.svelte';
  import { languageLabel, removeVoice, voices, type VoiceEntry } from '../lib/voices.svelte';
  import { filterStarters, starterLanguages, type Gender } from './voices/logic';
  import NotInstalled from './voices/NotInstalled.svelte';
  import OwnVoiceRow from './voices/OwnVoiceRow.svelte';
  import StarterCard from './voices/StarterCard.svelte';

  let dialog = $state<NewVoiceDialog>();
  let lang = $state('');
  let gender = $state<Gender>('all');
  let query = $state('');
  let confirming = $state<VoiceEntry | null>(null);
  let confirmOpen = $state(false);
  let deleting = $state(false);

  const ready = $derived(server.status === 'ready');
  const own = $derived(voices.list.filter((v) => !v.starter));
  const anyStarter = $derived(voices.list.some((v) => v.starter));
  const languages = $derived(starterLanguages(voices.list));
  const starters = $derived(filterStarters(voices.list, { lang, gender, query }));

  function newVoice(intent?: VoicesIntent) {
    dialog?.show(intent);
  }

  // Prefill from a handoff (Make voice…, Save as voice) or `#/voices?new=<clipId>`; the query is then dropped so
  // Back does not reopen the dialog.
  $effect(() => {
    const intent = handoff.voices;
    const fromQuery = route.query.new;
    if (!dialog || (!intent && !fromQuery)) return;
    untrack(() => {
      if (intent) {
        handoff.voices = null;
        newVoice(intent);
      } else if (fromQuery && dialog?.openClip() !== fromQuery) newVoice({ clipId: fromQuery });
      if (fromQuery) history.replaceState(history.state, '', '#/voices');
    });
  });

  $effect(() => {
    const f = () => newVoice();
    window.addEventListener(PRIMARY_EVENT, f);
    return () => window.removeEventListener(PRIMARY_EVENT, f);
  });

  function onDrop(m: Material) {
    if (m.kind === 'clip') newVoice({ clipId: m.clipId, region: m.region });
  }

  function askDelete(v: VoiceEntry) {
    confirming = v;
    confirmOpen = true;
  }

  async function confirmDelete() {
    const v = confirming;
    if (!v) return;
    deleting = true;
    try {
      await removeVoice(v.name);
      confirmOpen = false;
      toast(`Voice ${v.name} deleted`);
    } catch (err) {
      reportError(err, () => void confirmDelete());
    } finally {
      deleting = false;
    }
  }
</script>

<div class="voices" use:droptarget={{ label: 'Make a voice', accepts: ['clip'], onDrop }}>
  <WorkspaceHeader title="Voices" description="Voices saved on the server. 5–30 s of clean speech makes a good voice.">
    {#snippet actions()}
      <Tooltip text={ready ? '' : statusLabel()}>
        <button type="button" class="btn btn-primary" disabled={!ready} onclick={() => newVoice()}>
          <Plus size={18} strokeWidth={1.75} />
          New voice
        </button>
      </Tooltip>
    {/snippet}
  </WorkspaceHeader>

  <section aria-labelledby="vo-own">
    <h2 id="vo-own">Your voices</h2>
    {#if own.length}
      <ul class="own">
        {#each own as v (v.name)}
          <OwnVoiceRow voice={v} ondelete={askDelete} />
        {/each}
      </ul>
    {:else if voices.loaded}
      <p class="muted empty">No voices of your own yet. Make one from any clip.</p>
    {/if}
    {#if !media.phone}
      <p class="drop-hint small muted">Drop a clip here to make a voice</p>
    {/if}
  </section>

  <section aria-labelledby="vo-starter">
    <h2 id="vo-starter">Starter voices</h2>
    {#if !voices.loaded}
      <p class="muted">Loading voices…</p>
    {:else if !anyStarter}
      <NotInstalled />
    {:else}
      <div class="filters">
        <select class="select lang" bind:value={lang} aria-label="Language">
          <option value="">All languages</option>
          {#each languages as code (code)}
            <option value={code}>{languageLabel(code)}</option>
          {/each}
        </select>
        <Segmented
          options={[
            { value: 'all', label: 'All' },
            { value: 'female', label: 'Female' },
            { value: 'male', label: 'Male' },
          ]}
          bind:value={gender}
          label="Gender"
        />
        <label class="search">
          <Search size={16} strokeWidth={1.75} aria-hidden="true" />
          <input class="input" type="search" bind:value={query} placeholder="Search starter voices" aria-label="Search starter voices" />
        </label>
      </div>
      {#if starters.length}
        <ul class="grid">
          {#each starters as v (v.name)}
            <StarterCard voice={v} />
          {/each}
        </ul>
      {:else}
        <p class="muted empty">No starter voices match these filters.</p>
      {/if}
    {/if}
  </section>
</div>

<NewVoiceDialog bind:this={dialog} />

<Modal bind:open={confirmOpen} title="Delete voice" width={440}>
  <p class="confirm">Delete voice <strong>{confirming?.name}</strong> for everyone using this server?</p>
  {#snippet footer()}
    <button type="button" class="btn" onclick={() => (confirmOpen = false)}>Cancel</button>
    <button type="button" class="btn btn-danger" disabled={deleting} onclick={confirmDelete}>{deleting ? 'Deleting…' : 'Delete'}</button>
  {/snippet}
</Modal>

<style>
  .voices {
    display: flex;
    flex-direction: column;
    gap: var(--s6);
  }
  section {
    display: flex;
    flex-direction: column;
    gap: var(--s3);
  }
  h2 {
    margin: 0;
    font-size: var(--fs-20);
  }
  ul {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .own {
    display: flex;
    flex-direction: column;
    gap: var(--s2);
  }
  .empty {
    margin: 0;
  }
  .drop-hint {
    margin: 0;
    padding: var(--s3);
    border: 1px dashed var(--line-strong);
    border-radius: var(--r-md);
    text-align: center;
  }
  .filters {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--s3);
  }
  .lang {
    width: 240px;
  }
  .search {
    position: relative;
    display: flex;
    align-items: center;
    margin-left: auto;
    width: 240px;
    color: var(--text-3);
  }
  .search :global(svg) {
    position: absolute;
    left: 12px;
    pointer-events: none;
  }
  .search input {
    width: 100%;
    padding-left: 34px;
  }
  .grid {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: var(--s3);
  }
  .confirm {
    margin: 0;
  }
  @media (max-width: 1099px) {
    .grid {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
  }
  @media (max-width: 759px) {
    .voices {
      gap: var(--s5);
    }
    .grid {
      grid-template-columns: minmax(0, 1fr);
    }
    .lang,
    .search {
      width: 100%;
      margin-left: 0;
    }
  }
</style>
