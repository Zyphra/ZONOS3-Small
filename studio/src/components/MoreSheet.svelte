<script lang="ts">
  import { ChevronRight, Settings } from '@lucide/svelte';
  import { tick } from 'svelte';
  import { route } from '../app/router.svelte';
  import { NAV, routeDef } from '../app/routes';

  /** Phone "More" bottom sheet: Dialogue, Sound, Text, Voices, Settings. The tab bar stays visible below it. */
  let { open = $bindable(false), returnFocus }: { open?: boolean; returnFocus?: HTMLElement | null } = $props();

  const ITEMS = NAV.filter((n) => ['dialogue', 'sound', 'text', 'voices'].includes(n.route));
  const active = $derived(routeDef(route.name).nav ?? route.name);

  let sheet = $state<HTMLDivElement>();

  function close(refocus = true) {
    open = false;
    if (refocus) returnFocus?.focus();
  }

  $effect(() => {
    if (!open) return;
    void tick().then(() => sheet?.querySelector<HTMLElement>('a')?.focus());
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      close();
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  });
</script>

{#if open}
  <button type="button" class="scrim" aria-label="Close More" tabindex="-1" onclick={() => close()}></button>
  <div class="sheet pop" role="dialog" aria-label="More" bind:this={sheet}>
    <span class="grip" aria-hidden="true"></span>
    <h2>More</h2>
    <ul>
      {#each ITEMS as item (item.route)}
        <li>
          <a href={`#${item.path}`} class="hue-{item.hue}" aria-current={active === item.route ? 'page' : undefined} onclick={() => close(false)}>
            <span class="icon"><item.icon size={18} strokeWidth={1.75} /></span>
            <span class="grow">{item.label}</span>
            <ChevronRight size={16} strokeWidth={1.75} />
          </a>
        </li>
      {/each}
      <li>
        <a href="#/settings" aria-current={active === 'settings' ? 'page' : undefined} onclick={() => close(false)}>
          <span class="icon"><Settings size={18} strokeWidth={1.75} /></span>
          <span class="grow">Settings</span>
          <ChevronRight size={16} strokeWidth={1.75} />
        </a>
      </li>
    </ul>
  </div>
{/if}

<style>
  .scrim {
    position: fixed;
    inset: 0;
    bottom: calc(56px + env(safe-area-inset-bottom));
    z-index: 45;
    border: 0;
    padding: 0;
    background: var(--backdrop);
    cursor: default;
  }
  .sheet {
    position: fixed;
    left: 0;
    right: 0;
    bottom: calc(56px + env(safe-area-inset-bottom));
    z-index: 46;
    padding: var(--s2) var(--s4) var(--s3);
    border-radius: var(--r-lg) var(--r-lg) 0 0;
    border-bottom: 0;
    animation: enter var(--t) var(--ease) both;
  }
  .grip {
    display: block;
    width: 40px;
    height: 4px;
    margin: 0 auto var(--s3);
    border-radius: var(--r-pill);
    background: var(--line-strong);
  }
  h2 {
    margin-bottom: var(--s2);
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  li + li {
    border-top: 1px solid var(--line);
  }
  a {
    display: flex;
    align-items: center;
    gap: var(--s3);
    min-height: 56px;
    color: var(--text);
    text-decoration: none;
  }
  a[aria-current='page'] {
    font-weight: 500;
  }
  .icon {
    display: inline-flex;
    color: var(--hue, var(--text-2));
  }
</style>
