<script lang="ts">
  import { Monitor, Moon, Settings, Sun } from '@lucide/svelte';
  import { route } from '../app/router.svelte';
  import { NAV, routeDef } from '../app/routes';
  import { prefs, setTheme, type Theme } from '../lib/store/prefs.svelte';
  import Activity from './Activity.svelte';
  import Logo from './Logo.svelte';
  import StatusPill from './StatusPill.svelte';

  /** Desktop/tablet nav rail: mark, workspaces (active = hue pill + brand bar), Activity, theme, Settings, status. */

  const NEXT_THEME: Record<Theme, Theme> = { system: 'dark', dark: 'light', light: 'system' };
  const THEME_LABEL: Record<Theme, string> = { system: 'System', dark: 'Dark', light: 'Light' };

  const active = $derived(routeDef(route.name).nav);
</script>

<nav class="rail" aria-label="Workspaces">
  <a class="brand" href="#/speak" aria-label="Zonos3 Studio: Speak">
    <Logo width={28} />
    <span>Zonos3</span>
  </a>
  <ul class="items">
    {#each NAV as item (item.route)}
      <li>
        <a
          class="item hue-{item.hue}"
          href={`#${item.path}`}
          aria-current={active === item.route ? 'page' : undefined}
          title={`${item.label} (g ${item.key})`}
        >
          <span class="icon"><item.icon size={18} strokeWidth={1.75} /></span>
          <span class="nav-label">{item.label}</span>
        </a>
      </li>
    {/each}
  </ul>
  <div class="bottom">
    <Activity />
    <button
      type="button"
      class="item"
      aria-label={`Theme: ${THEME_LABEL[prefs.theme]}. Switch to ${THEME_LABEL[NEXT_THEME[prefs.theme]]}`}
      title={`Theme: ${THEME_LABEL[prefs.theme]}`}
      onclick={() => setTheme(NEXT_THEME[prefs.theme])}
    >
      <span class="icon">
        {#if prefs.theme === 'system'}<Monitor size={18} strokeWidth={1.75} />{:else if prefs.theme === 'dark'}<Moon size={18} strokeWidth={1.75} />{:else}<Sun
            size={18}
            strokeWidth={1.75}
          />{/if}
      </span>
      <span class="nav-label">Theme</span>
    </button>
    <a class="item" href="#/settings" aria-current={route.name === 'settings' ? 'page' : undefined}>
      <span class="icon"><Settings size={18} strokeWidth={1.75} /></span>
      <span class="nav-label">Settings</span>
    </a>
    <div class="status"><StatusPill compact /></div>
  </div>
</nav>

<style>
  .rail {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: var(--s2);
    width: var(--rail-w);
    height: 100%;
    min-height: 0;
    overflow-y: auto;
    padding: var(--s3) 6px;
    border-right: 1px solid var(--line);
    background: var(--bg-raised);
  }
  .brand {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 4px;
    padding: var(--s1) 0 var(--s2);
    text-decoration: none;
    border-radius: var(--r-sm);
  }
  .brand span {
    font-size: var(--fs-12);
    font-weight: 500;
    color: var(--text);
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .item {
    position: relative;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 2px;
    width: 100%;
    padding: 7px 0 6px;
    border: 0;
    border-radius: var(--r-sm);
    background: transparent;
    color: var(--text-2);
    text-decoration: none;
  }
  .item:hover {
    color: var(--text);
    background: var(--surface-2);
  }
  .icon {
    display: inline-flex;
  }
  .nav-label {
    font-size: 11px;
    font-weight: 500;
    line-height: 1.2;
  }
  .item[aria-current='page'] {
    color: var(--text);
    background: color-mix(in srgb, var(--hue, var(--text-3)) 14%, transparent);
  }
  .item[aria-current='page'] .icon {
    color: var(--hue, var(--text));
  }
  .item[aria-current='page']::before {
    content: '';
    position: absolute;
    left: -6px;
    top: 8px;
    bottom: 8px;
    width: 3px;
    border-radius: 0 3px 3px 0;
    background: var(--brand);
  }
  .bottom {
    margin-top: auto;
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: 2px;
  }
  @media (min-width: 760px) and (max-width: 1023px) {
    .rail :global(.nav-label) {
      display: none;
    }
  }
  .status {
    display: flex;
    justify-content: center;
    padding: var(--s2) 0 var(--s1);
  }
</style>
