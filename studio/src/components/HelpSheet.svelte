<script lang="ts">
  import Modal from './Modal.svelte';

  let { open = $bindable(false) }: { open?: boolean } = $props();

  const mod = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl';
  const KEYS: [string, string][] = [
    [`${mod} K`, 'Command palette'],
    [`${mod} ↵`, 'Run the workspace’s primary action'],
    [`${mod} .`, 'Stop all model requests'],
    ['Space', 'Play or pause'],
    ['Esc', 'Stop playback, close a menu'],
    ['\\', 'Show or hide the shelf'],
    ['g then s d c l o t v', 'Go to Speak, Dialogue, Converse, Listen, Sound, Text, Voices'],
    ['1–4', 'Audition take A–D (Speak)'],
    ['S', 'Star the auditioned take (Speak)'],
    ['?', 'This sheet'],
  ];
</script>

<Modal bind:open title="Keyboard" width={520}>
  <dl>
    {#each KEYS as [k, what] (k)}
      <dt><span class="kbd">{k}</span></dt>
      <dd>{what}</dd>
    {/each}
  </dl>
</Modal>

<style>
  dl {
    display: grid;
    grid-template-columns: max-content 1fr;
    gap: var(--s2) var(--s4);
    margin: 0;
  }
  dt {
    margin: 0;
  }
  dd {
    margin: 0;
    color: var(--text-2);
  }
</style>
