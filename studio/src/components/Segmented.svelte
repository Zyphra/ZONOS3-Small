<script lang="ts" module>
  export interface SegOption<V> {
    value: V;
    label: string;
    disabled?: boolean;
    title?: string;
  }
</script>

<script lang="ts" generics="T extends string | number">
  let {
    options,
    value = $bindable(),
    label,
    disabled = false,
    onchange,
  }: {
    options: SegOption<T>[];
    /** `null` selects nothing (e.g. the Variation preset in its "Custom" state). */
    value: T | null;
    label: string;
    disabled?: boolean;
    onchange?: (v: T) => void;
  } = $props();

  let root: HTMLDivElement;

  function pick(v: T) {
    value = v;
    onchange?.(v);
  }

  function onkeydown(e: KeyboardEvent) {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const enabled = options.filter((o) => !o.disabled);
    const i = enabled.findIndex((o) => o.value === value);
    const next = enabled[(i + (e.key === 'ArrowRight' ? 1 : enabled.length - 1)) % enabled.length];
    if (!next || disabled) return;
    e.preventDefault();
    pick(next.value);
    root.querySelector<HTMLButtonElement>(`[data-i="${options.indexOf(next)}"]`)?.focus();
  }
</script>

<div class="seg" role="radiogroup" aria-label={label} bind:this={root} {onkeydown} tabindex="-1">
  {#each options as o, i (o.value)}
    <button
      type="button"
      role="radio"
      data-i={i}
      aria-checked={value === o.value}
      tabindex={value === o.value || (value === null && i === 0) ? 0 : -1}
      disabled={disabled || o.disabled}
      title={o.title}
      onclick={() => pick(o.value)}>{o.label}</button
    >
  {/each}
</div>
