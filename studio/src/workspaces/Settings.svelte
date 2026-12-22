<script lang="ts">
  import { Download, Trash2, Upload } from '@lucide/svelte';
  import Modal from '../components/Modal.svelte';
  import Segmented from '../components/Segmented.svelte';
  import StatusPill from '../components/StatusPill.svelte';
  import Switch from '../components/Switch.svelte';
  import WorkspaceHeader from '../components/WorkspaceHeader.svelte';
  import { server } from '../lib/api/health.svelte';
  import { download } from '../lib/audio/files';
  import { reportError } from '../lib/errors';
  import { clearClips, loadClips } from '../lib/store/clips.svelte';
  import { prefs, setTheme, type Theme } from '../lib/store/prefs.svelte';
  import { exportLibrary, importLibrary } from '../lib/store/zip';
  import { toast } from '../lib/toasts.svelte';

  /** #/settings: appearance, behavior, storage on this device (persist, export, import, clear), and the server. */

  const THEMES: { value: Theme; label: string }[] = [
    { value: 'system', label: 'System' },
    { value: 'dark', label: 'Dark' },
    { value: 'light', label: 'Light' },
  ];

  let usage = $state<{ used: number; quota: number } | null>(null);
  let persisted = $state(false);
  let busy = $state<'export' | 'import' | 'clear' | null>(null);
  let confirmClear = $state(false);
  let fileInput = $state<HTMLInputElement>();

  const storage = typeof navigator !== 'undefined' ? navigator.storage : undefined;

  function size(bytes: number): string {
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let v = bytes;
    let i = 0;
    while (v >= 1000 && i < units.length - 1) {
      v /= 1000;
      i++;
    }
    return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
  }

  async function refreshStorage() {
    try {
      const est = await storage?.estimate?.();
      usage = est ? { used: est.usage ?? 0, quota: est.quota ?? 0 } : null;
      persisted = (await storage?.persisted?.()) ?? false;
    } catch {
      usage = null;
    }
  }

  $effect(() => {
    void refreshStorage();
  });

  async function setPersist(on: boolean) {
    if (!on) return;
    try {
      persisted = (await storage?.persist?.()) ?? false;
    } catch {
      persisted = false;
    }
    if (!persisted) toast('The browser declined for now: it decides from how often you use this site.', { kind: 'info' });
  }

  async function exportAll() {
    busy = 'export';
    try {
      download(await exportLibrary(), 'zonos3-studio.zip', 'application/zip');
    } catch (err) {
      reportError(err);
    } finally {
      busy = null;
    }
  }

  async function onImport(e: Event) {
    const input = e.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    busy = 'import';
    try {
      const r = await importLibrary(file);
      await loadClips();
      toast(`Imported ${r.clips} clips, ${r.docs} documents (${r.skipped} skipped)`, { kind: 'ok' });
      void refreshStorage();
    } catch (err) {
      reportError(err);
    } finally {
      busy = null;
    }
  }

  async function clearAll() {
    confirmClear = false;
    busy = 'clear';
    try {
      await clearClips();
      await loadClips();
      toast('Library cleared', { kind: 'ok' });
      void refreshStorage();
    } catch (err) {
      reportError(err);
    } finally {
      busy = null;
    }
  }
</script>

<WorkspaceHeader title="Settings" description="Theme, behavior, storage on this device, and the server this studio talks to." />

<div class="settings">
  <section aria-labelledby="set-appearance">
    <h2 id="set-appearance">Appearance</h2>
    <div class="line">
      <span class="key" id="set-theme">Theme</span>
      <Segmented options={THEMES} value={prefs.theme} label="Theme" onchange={setTheme} />
    </div>
  </section>

  <section aria-labelledby="set-behavior">
    <h2 id="set-behavior">Behavior</h2>
    <div class="stack">
      <Switch bind:checked={prefs.autoplay} label="Autoplay new results" />
      <Switch bind:checked={prefs.checkTakes} label="Check takes by transcribing them" />
      <Switch bind:checked={prefs.saveConversationAudio} label="Save conversation audio" />
    </div>
  </section>

  <section aria-labelledby="set-storage">
    <h2 id="set-storage">Storage</h2>
    <div class="stack">
      {#if usage}
        <div class="usage">
          <p id="set-usage">Using <span class="mono">{size(usage.used)}</span> of <span class="mono">{size(usage.quota)}</span> available to this site</p>
          <progress max={Math.max(usage.quota, 1)} value={usage.used} aria-labelledby="set-usage"></progress>
        </div>
      {:else}
        <p class="muted">This browser doesn't report storage use.</p>
      {/if}
      <Switch
        checked={persisted}
        label="Keep data on this device (ask the browser not to evict it)"
        disabled={persisted || !storage?.persist}
        title={persisted ? 'The browser keeps this site’s data until you clear it' : undefined}
        onchange={setPersist}
      />
      <div class="row buttons">
        <button type="button" class="btn" disabled={busy !== null} onclick={exportAll}><Download size={18} strokeWidth={1.75} />Export library (zip)</button>
        <button type="button" class="btn" disabled={busy !== null} onclick={() => fileInput?.click()}><Upload size={18} strokeWidth={1.75} />Import (zip)</button>
        <button type="button" class="btn btn-danger" disabled={busy !== null} onclick={() => (confirmClear = true)}><Trash2 size={18} strokeWidth={1.75} />Clear library…</button>
      </div>
      <input
        bind:this={fileInput}
        class="sr-only"
        type="file"
        accept=".zip,application/zip"
        tabindex="-1"
        aria-label="Library zip to import"
        onchange={onImport}
      />
    </div>
  </section>

  <section aria-labelledby="set-server">
    <h2 id="set-server">Server</h2>
    <dl>
      <dt>Upstream</dt>
      <dd class="mono">{server.upstream ?? 'Unknown'}</dd>
      <dt>Model</dt>
      <dd class="mono">{server.model ?? 'Unknown'}</dd>
      <dt>Status</dt>
      <dd><StatusPill /></dd>
    </dl>
  </section>
</div>

<Modal bind:open={confirmClear} title="Clear library" width={440}>
  <p>Delete every clip and document on this device? Voices on the server, voice colors and saved recipes stay. Export the library first to keep a copy.</p>
  {#snippet footer()}
    <button type="button" class="btn btn-ghost" onclick={() => (confirmClear = false)}>Cancel</button>
    <button type="button" class="btn btn-danger" onclick={clearAll}>Clear library</button>
  {/snippet}
</Modal>

<style>
  .settings {
    display: flex;
    flex-direction: column;
    gap: var(--s6);
    max-width: 640px;
  }
  section {
    display: flex;
    flex-direction: column;
    gap: var(--s4);
  }
  h2 {
    padding-bottom: var(--s2);
    border-bottom: 1px solid var(--line);
  }
  .line {
    display: flex;
    align-items: center;
    gap: var(--s4);
    flex-wrap: wrap;
  }
  .key {
    min-width: 180px;
  }
  .usage {
    display: flex;
    flex-direction: column;
    gap: var(--s2);
  }
  .usage p {
    margin: 0;
  }
  progress {
    width: 100%;
    height: 6px;
    appearance: none;
    border: none;
    border-radius: var(--r-pill);
    background: var(--surface-2);
    overflow: hidden;
  }
  progress::-webkit-progress-bar {
    background: var(--surface-2);
  }
  progress::-webkit-progress-value {
    background: var(--text-2);
  }
  progress::-moz-progress-bar {
    background: var(--text-2);
  }
  .buttons {
    gap: var(--s2);
  }
  dl {
    display: grid;
    grid-template-columns: 180px minmax(0, 1fr);
    gap: var(--s3) var(--s4);
    margin: 0;
    align-items: center;
  }
  dt {
    font-size: var(--fs-13);
    color: var(--text-3);
  }
  dd {
    margin: 0;
    overflow-wrap: anywhere;
  }
  @media (max-width: 759px) {
    dl {
      grid-template-columns: 96px minmax(0, 1fr);
    }
    .key {
      min-width: 0;
    }
  }
</style>
