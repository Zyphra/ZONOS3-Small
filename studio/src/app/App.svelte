<script lang="ts">
  import ResultCards from '../components/ResultCards.svelte';
  import CommandPalette from '../components/CommandPalette.svelte';
  import HelpSheet from '../components/HelpSheet.svelte';
  import Logo from '../components/Logo.svelte';
  import NavRail from '../components/NavRail.svelte';
  import SelectionToolbar from '../components/SelectionToolbar.svelte';
  import Shelf from '../components/Shelf.svelte';
  import StatusPill from '../components/StatusPill.svelte';
  import TabBar from '../components/TabBar.svelte';
  import Toasts from '../components/Toasts.svelte';
  import Transport from '../components/Transport.svelte';
  import { server, startHealthPolling } from '../lib/api/health.svelte';
  import { resumeOnGesture } from '../lib/audio/context';
  import { stop, toggle } from '../lib/audio/transport.svelte';
  import { reportError } from '../lib/errors';
  import { cancelAll } from '../lib/jobs.svelte';
  import { media } from '../lib/media.svelte';
  import { loadClips } from '../lib/store/clips.svelte';
  import { prefs } from '../lib/store/prefs.svelte';
  import { refreshVoices, voices } from '../lib/voices.svelte';
  import { createKeyHandler, PRIMARY_EVENT } from './keys';
  import { go } from './nav';
  import { route, startRouter } from './router.svelte';
  import { NAV, routeDef } from './routes';

  startHealthPolling();
  loadClips().catch((e) => reportError(e));
  // The server may still be loading: voices are fetched again once it reports ready.
  refreshVoices().catch(() => {});
  startRouter();
  resumeOnGesture();

  let helpOpen = $state(false);
  let paletteOpen = $state(false);

  const def = $derived(routeDef(route.name));
  const View = $derived(def.component);

  /** ≥1280 px: the shelf is a column; narrower (and tablet) it is an overlay drawer. */
  const wideQ = typeof matchMedia === 'function' ? matchMedia('(min-width: 1280px)') : null;
  let wide = $state(wideQ?.matches ?? true);
  $effect(() => {
    if (!wideQ) return;
    const on = (e: MediaQueryListEvent) => (wide = e.matches);
    wideQ.addEventListener('change', on);
    return () => wideQ.removeEventListener('change', on);
  });

  const shelfShown = $derived(prefs.shelfOpen && !media.phone);

  const TITLES: Record<string, string> = { shelf: 'Shelf', settings: 'Settings', clip: 'Clip', interpreter: 'Interpreter' };
  const phoneTitle = $derived(TITLES[route.name] ?? NAV.find((n) => n.route === def.nav)?.label ?? 'Zonos3');

  $effect(() => {
    if (server.status === 'ready' && !voices.loaded) refreshVoices().catch((e) => reportError(e));
  });

  function toggleShelf() {
    if (media.phone) go(route.name === 'shelf' ? '/speak' : '/shelf');
    else prefs.shelfOpen = !prefs.shelfOpen;
  }

  const onkeydown = createKeyHandler(
    {
      help: () => (helpOpen = true),
      toggleShelf,
      palette: () => (paletteOpen = !paletteOpen),
      primary: () => window.dispatchEvent(new CustomEvent(PRIMARY_EVENT)),
      cancelAll,
      stopPlayback: stop,
      togglePlay: toggle,
      go,
    },
    NAV.map((n) => ({ key: n.key, path: n.path })),
  );
</script>

<svelte:window {onkeydown} />

<a class="skip sr-only" href="#main" onclick={(e) => (e.preventDefault(), document.getElementById('main')?.focus())}>Skip to content</a>

<div class="shell" class:shelf-open={shelfShown}>
  {#if media.phone}
    <header class="phone-head">
      <Logo width={22} />
      <span class="title">{phoneTitle}</span>
      <span class="grow"></span>
      <span class="phone-status"><StatusPill compact /></span>
    </header>
  {:else}
    <NavRail />
  {/if}

  <div class="main-col">
    <main class="main" id="main" tabindex="-1">
      <div class="content"><View /></div>
    </main>
    <Transport />
  </div>

  {#if shelfShown}
    {#if !wide}
      <button type="button" class="scrim" aria-label="Close shelf" tabindex="-1" onclick={() => (prefs.shelfOpen = false)}></button>
    {/if}
    <aside class="shelf-aside" aria-label="Clip shelf">
      <Shelf onclose={() => (prefs.shelfOpen = false)} />
    </aside>
  {/if}

  {#if media.phone}
    <TabBar />
  {/if}
</div>

<Toasts />
<HelpSheet bind:open={helpOpen} />
<CommandPalette bind:open={paletteOpen} />
<ResultCards />
<SelectionToolbar />

<style>
  .main:focus {
    outline: none;
  }
  .skip:focus {
    position: fixed;
    top: var(--s2);
    left: var(--s2);
    z-index: 100;
    width: auto;
    height: auto;
    margin: 0;
    padding: var(--s2) var(--s3);
    clip: auto;
    background: var(--inv);
    color: var(--inv-text);
    border-radius: var(--r-sm);
  }
  .scrim {
    position: fixed;
    inset: 0;
    z-index: 39;
    border: 0;
    padding: 0;
    background: var(--backdrop);
    cursor: default;
  }
  .phone-status :global(.status.compact) {
    flex-direction: row;
    gap: var(--s1);
  }
</style>
