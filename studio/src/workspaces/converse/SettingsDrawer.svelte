<script lang="ts">
  import Drawer from './Drawer.svelte';
  import Slider from '../../components/Slider.svelte';
  import Switch from '../../components/Switch.svelte';
  import VoicePicker from '../../components/VoicePicker.svelte';
  import { prefs } from '../../lib/store/prefs.svelte';
  import { defaultVoice } from '../../lib/voices.svelte';

  /** Assistant settings (plan, Converse: Assistant → Settings drawer), bound to prefs.converse. */
  let { open = $bindable(false) }: { open?: boolean } = $props();

  const c = prefs.converse;
</script>

<Drawer bind:open title="Assistant settings">
  <div class="stack fields">
    <div class="field">
      <span class="label" aria-hidden="true">Assistant voice</span>
      <VoicePicker
        single
        label="Assistant voice"
        bind:refs={() => [c.voice ?? defaultVoice('harper')], (r) => (c.voice = r[0] ?? { kind: 'default' })}
      />
      <p class="hint">A registered voice starts speaking sooner.</p>
    </div>

    <div class="field">
      <label class="label" for="cv-style">Speaking style</label>
      <input id="cv-style" class="input" bind:value={c.style} placeholder="e.g. friendly and relaxed, short sentences" maxlength="4096" />
    </div>

    <div class="field">
      <label class="label" for="cv-max">Max reply length (tokens)</label>
      <input
        id="cv-max"
        class="input mono short"
        type="number"
        min="16"
        max="2048"
        step="1"
        bind:value={() => c.maxTokens, (v) => (c.maxTokens = Math.max(16, Math.min(2048, Math.round(Number(v) || 200))))}
      />
    </div>

    <Switch bind:checked={c.interrupt} label="Interrupt by speaking" />

    <div class="field">
      <Slider
        label="Sensitivity"
        min={0.3}
        max={0.9}
        step={0.05}
        defaultValue={0.5}
        defaultLabel="0.50"
        format={(v) => v.toFixed(2)}
        bind:value={() => c.sensitivity, (v) => (c.sensitivity = v ?? 0.5)}
      />
      <p class="hint">Lower hears quieter speech; higher ignores more noise.</p>
    </div>

    <Slider
      label="End-of-turn pause"
      min={300}
      max={1500}
      step={50}
      defaultValue={600}
      defaultLabel="600 ms"
      format={(v) => `${Math.round(v)} ms`}
      bind:value={() => c.redemptionMs, (v) => (c.redemptionMs = v ?? 600)}
    />

    <Switch bind:checked={prefs.saveConversationAudio} label="Save conversation audio" />
    <Switch bind:checked={c.textOnly} label="Text only (no voice)" />
  </div>
</Drawer>

<style>
  .fields {
    gap: var(--s5);
  }
  .short {
    width: 140px;
  }
</style>
