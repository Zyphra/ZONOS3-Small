<script lang="ts">
  /**
   * Labelled range input. `value` null means "not set" (the thumb rests on `defaultValue`, shown as a tick with its
   * label); moving it sets the value, Reset clears it again.
   */
  let {
    value = $bindable(),
    label,
    min,
    max,
    step = 0.01,
    defaultValue,
    defaultLabel,
    format = (v: number) => String(v),
    disabled = false,
    onchange,
  }: {
    value: number | null;
    label: string;
    min: number;
    max: number;
    step?: number;
    defaultValue?: number;
    defaultLabel?: string;
    format?: (v: number) => string;
    disabled?: boolean;
    onchange?: (v: number | null) => void;
  } = $props();

  const id = `sl-${Math.random().toString(36).slice(2, 9)}`;
  const shown = $derived(value ?? defaultValue ?? min);
  const tickPct = $derived(defaultValue == null ? null : ((defaultValue - min) / (max - min)) * 100);

  function oninput(e: Event) {
    value = Number((e.currentTarget as HTMLInputElement).value);
    onchange?.(value);
  }
  function reset() {
    value = null;
    onchange?.(null);
  }
</script>

<div class="slider-field">
  <div class="top">
    <label class="label" for={id}>{label}</label>
    <span class="val mono">{format(shown)}</span>
  </div>
  <div class="track">
    <input {id} class="slider" type="range" {min} {max} {step} value={shown} {disabled} {oninput} />
    {#if tickPct != null}
      <span class="tick" style:left={`calc(${tickPct}% )`} aria-hidden="true"></span>
    {/if}
  </div>
  {#if defaultValue != null}
    <div class="bottom">
      <span class="faint small">{defaultLabel ?? `server default ${format(defaultValue)}`}</span>
      {#if value != null}
        <button type="button" class="btn btn-ghost sm" onclick={reset}>Reset</button>
      {/if}
    </div>
  {/if}
</div>

<style>
  .slider-field {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  .top,
  .bottom {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--s2);
    min-height: 20px;
  }
  .val {
    font-size: var(--fs-12);
    color: var(--text);
  }
  .track {
    position: relative;
  }
  .tick {
    position: absolute;
    top: 3px;
    width: 1px;
    height: 14px;
    background: var(--text-3);
    pointer-events: none;
    transform: translateX(-0.5px);
  }
  .bottom .btn {
    height: 22px;
    padding: 0 var(--s2);
    font-size: var(--fs-12);
  }
</style>
