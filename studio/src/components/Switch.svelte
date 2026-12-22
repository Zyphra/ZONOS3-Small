<script lang="ts">
  let {
    checked = $bindable(false),
    label,
    disabled = false,
    title,
    onchange,
  }: { checked?: boolean; label: string; disabled?: boolean; title?: string; onchange?: (v: boolean) => void } = $props();
</script>

<label class="switch" {title}>
  <input type="checkbox" role="switch" bind:checked {disabled} onchange={() => onchange?.(checked)} />
  <span>{label}</span>
</label>
