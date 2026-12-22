<script lang="ts">
  import { go } from '../app/nav';
  import { playClip } from '../lib/audio/transport.svelte';
  import { exportWav } from '../lib/audio/mix';
  import { slug } from '../lib/audio/files';
  import { reportError } from '../lib/errors';
  import { instrumentsFor, invoke, type InstrumentId } from '../lib/instruments';
  import { clipPcm, getClipMeta, rename, softDelete } from '../lib/store/clips.svelte';
  import type { Region } from '../lib/store/types';
  import Menu from './Menu.svelte';
  import Modal from './Modal.svelte';
  import RecipeMenu from './RecipeMenu.svelte';

  /**
   * The clip ⋯ menu: Play, Download WAV, Rename, Open; the clip instruments in registry order (on `region` when
   * given); Recipes ▸; Delete (with Undo). Instrument asks and results anchor at `anchor`.
   */
  let {
    clipId,
    anchor,
    open = $bindable(false),
    region,
  }: { clipId: string; anchor: HTMLElement | null | undefined; open?: boolean; region?: Region } = $props();

  const meta = $derived(getClipMeta(clipId));
  const instruments = instrumentsFor('clip');
  let renaming = $state(false);
  let name = $state('');
  const nameId = `rename-${Math.random().toString(36).slice(2, 9)}`;

  function close() {
    open = false;
  }

  function run(id: InstrumentId) {
    close();
    void invoke(id, { kind: 'clip', clipId, region }, anchor ?? null);
  }

  async function downloadWav() {
    close();
    try {
      const { pcm, sr } = await clipPcm(clipId);
      exportWav(pcm, sr, slug(meta?.name ?? 'clip'));
    } catch (err) {
      reportError(err);
    }
  }

  function startRename() {
    close();
    name = meta?.name ?? '';
    renaming = true;
  }

  async function saveName(e: SubmitEvent) {
    e.preventDefault();
    renaming = false;
    await rename(clipId, name);
  }
</script>

<Menu bind:open {anchor} label={`Actions for ${meta?.name ?? 'clip'}`} width={280}>
  {#if meta}<div class="head">{meta.name}{region ? ` · ${region.start.toFixed(1)}–${region.end.toFixed(1)} s` : ''}</div>{/if}
  <button type="button" role="menuitem" class="item" onclick={() => (close(), void playClip(clipId, region?.start ?? 0))}>Play</button>
  <button type="button" role="menuitem" class="item" onclick={downloadWav}>Download WAV</button>
  <button type="button" role="menuitem" class="item" onclick={startRename}>Rename</button>
  <button type="button" role="menuitem" class="item" onclick={() => (close(), go(`/clip/${clipId}`))}>Open</button>
  <hr />
  {#each instruments as inst (inst.id)}
    <button type="button" role="menuitem" class="item" onclick={() => run(inst.id)}>
      <span class="icon" style:color={inst.hue}><inst.icon size={16} strokeWidth={1.75} /></span>
      {inst.label}
    </button>
  {/each}
  <hr />
  <RecipeMenu {clipId} {anchor} onpick={close} />
  <hr />
  <button type="button" role="menuitem" class="item danger" onclick={() => (close(), softDelete(clipId))}>Delete</button>
</Menu>

<Modal bind:open={renaming} title="Rename clip" width={420}>
  <form id={`${nameId}-form`} class="field" onsubmit={saveName}>
    <label class="label" for={nameId}>Name</label>
    <input id={nameId} class="input" bind:value={name} maxlength="120" />
  </form>
  {#snippet footer()}
    <button type="button" class="btn btn-ghost" onclick={() => (renaming = false)}>Cancel</button>
    <button type="submit" class="btn" form={`${nameId}-form`}>Rename</button>
  {/snippet}
</Modal>

<style>
  .icon {
    display: inline-flex;
  }
  .danger {
    color: var(--bad) !important;
  }
</style>
