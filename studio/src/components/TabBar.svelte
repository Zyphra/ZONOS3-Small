<script lang="ts">
  import { Ellipsis, Library } from '@lucide/svelte';
  import { route } from '../app/router.svelte';
  import { NAV, routeDef } from '../app/routes';
  import MoreSheet from './MoreSheet.svelte';

  /** Phone bottom tab bar (56 px + safe area): Speak, Converse, Listen, Shelf, More (a sheet with the rest). */

  const TABS = NAV.filter((n) => ['speak', 'converse', 'listen'].includes(n.route));
  const MORE = ['dialogue', 'sound', 'text', 'voices', 'settings'];

  let moreOpen = $state(false);
  let moreBtn = $state<HTMLButtonElement>();

  const active = $derived(routeDef(route.name).nav ?? route.name);

  $effect(() => {
    void route.path;
    moreOpen = false;
  });
</script>

<nav class="tabbar" aria-label="Workspaces">
  {#each TABS as t (t.route)}
    <a class="tab hue-{t.hue}" href={`#${t.path}`} aria-current={active === t.route ? 'page' : undefined}>
      <span class="icon"><t.icon size={20} strokeWidth={1.75} /></span>
      <span class="lbl">{t.label}</span>
    </a>
  {/each}
  <a class="tab" href="#/shelf" aria-current={active === 'shelf' ? 'page' : undefined}>
    <span class="icon"><Library size={20} strokeWidth={1.75} /></span>
    <span class="lbl">Shelf</span>
  </a>
  <button
    type="button"
    class="tab"
    bind:this={moreBtn}
    aria-haspopup="dialog"
    aria-expanded={moreOpen}
    aria-current={MORE.includes(active) ? 'page' : undefined}
    onclick={() => (moreOpen = !moreOpen)}
  >
    <span class="icon"><Ellipsis size={20} strokeWidth={1.75} /></span>
    <span class="lbl">More</span>
  </button>
</nav>

<MoreSheet bind:open={moreOpen} returnFocus={moreBtn} />

<style>
  .tabbar {
    flex: none;
    display: grid;
    grid-template-columns: repeat(5, 1fr);
    height: calc(56px + env(safe-area-inset-bottom));
    padding-bottom: env(safe-area-inset-bottom);
    border-top: 1px solid var(--line);
    background: var(--bg-raised);
    position: relative;
    z-index: 47;
  }
  .tab {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 2px;
    min-height: 44px;
    border: 0;
    background: transparent;
    color: var(--text-2);
    text-decoration: none;
    font: inherit;
  }
  .icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 48px;
    height: 26px;
    border-radius: var(--r-pill);
  }
  .lbl {
    font-size: 11px;
    font-weight: 500;
  }
  .tab[aria-current='page'] {
    color: var(--text);
  }
  .tab[aria-current='page'] .lbl {
    font-weight: 600;
  }
  .tab[aria-current='page'] .icon {
    color: var(--hue, var(--text));
    background: color-mix(in srgb, var(--hue, var(--text-3)) 14%, transparent);
  }
</style>
