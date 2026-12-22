<script lang="ts">
  import type { Snippet } from 'svelte';
  import { tick } from 'svelte';
  import Popover from './Popover.svelte';

  /** A Popover with role=menu: children render `<button role="menuitem">` rows; arrows move, the first gets focus. */
  let {
    open = $bindable(false),
    anchor,
    placement = 'bottom-end',
    label,
    width,
    onclose,
    children,
  }: {
    open?: boolean;
    anchor: HTMLElement | null | undefined;
    placement?: 'bottom-start' | 'bottom-end' | 'right-start' | 'left-start' | 'top-start';
    label: string;
    width?: number;
    onclose?: () => void;
    children: Snippet;
  } = $props();

  let box = $state<HTMLDivElement>();

  const items = () => Array.from(box?.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)') ?? []);

  $effect(() => {
    if (open) tick().then(() => items()[0]?.focus());
  });

  function onkeydown(e: KeyboardEvent) {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') return;
    const list = items();
    if (!list.length) return;
    e.preventDefault();
    const i = list.indexOf(document.activeElement as HTMLElement);
    let n = 0;
    if (e.key === 'ArrowDown') n = (i + 1) % list.length;
    if (e.key === 'ArrowUp') n = (i - 1 + list.length) % list.length;
    if (e.key === 'End') n = list.length - 1;
    list[n].focus();
  }
</script>

<Popover bind:open {anchor} {placement} {width} {label} role="menu" {onclose}>
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="menu" bind:this={box} {onkeydown}>
    {@render children()}
  </div>
</Popover>
