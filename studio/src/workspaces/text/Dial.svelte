<script lang="ts">
  /**
   * Compact labelled range for the Text dials. `value` null means "not sent" (shown as "off", thumb at `rest`).
   * Moving it calls `onchange` with the new value.
   */
  let {
    value,
    label,
    min,
    max,
    step,
    rest = min,
    format = (v: number) => String(v),
    onchange,
  }: {
    value: number | null;
    label: string;
    min: number;
    max: number;
    step: number;
    rest?: number;
    format?: (v: number) => string;
    onchange: (v: number) => void;
  } = $props();

  const id = `dial-${Math.random().toString(36).slice(2, 9)}`;
  const shown = $derived(value == null ? 'off' : format(value));
</script>

<div class="dial">
  <div class="top">
    <label class="label" for={id}>{label}</label>
    <span class="mono val">{shown}</span>
  </div>
  <input
    {id}
    class="slider"
    type="range"
    {min}
    {max}
    {step}
    value={value ?? rest}
    aria-valuetext={value == null ? 'not sent' : shown}
    oninput={(e) => onchange(Number(e.currentTarget.value))}
  />
</div>

<style>
  .dial {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 120px;
    flex: 1 1 120px;
    max-width: 180px;
  }
  .top {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    gap: var(--s2);
  }
  .label {
    font-size: var(--fs-12);
  }
  .val {
    font-size: var(--fs-12);
    color: var(--text-2);
  }
  .slider {
    width: 100%;
  }
  @media (max-width: 759px) {
    .dial {
      max-width: none;
      flex-basis: 140px;
    }
  }
</style>
