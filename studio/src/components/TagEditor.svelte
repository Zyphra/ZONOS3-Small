<script lang="ts">
  import { TriangleAlert } from '@lucide/svelte';
  import { PAUSE_EDGES, SOUND_TAGS, scanSoundTags, scanTags, tagMatches, type Tag } from '../lib/text/tags';

  /**
   * Script textarea with a mirrored highlight layer behind it: `[pause:x]`, `[speaker:k]` and the trained sound tags
   * (`[Laughter]`) render as pills, invalid tags get a wavy underline and a hint. Typing `[` opens the tag menu (pause
   * rows; speaker rows when there are several voices; sound rows). The textarea stays the accessible input; its own text
   * is transparent.
   */
  let {
    value = $bindable(''),
    voiceCount = 1,
    placeholder = '',
    rows = 6,
    autogrow = false,
    label,
    max = 4096,
    showCounter = true,
    onPauseInserted,
    id,
  }: {
    value?: string;
    voiceCount?: number;
    placeholder?: string;
    rows?: number;
    autogrow?: boolean;
    label: string;
    max?: number;
    showCounter?: boolean;
    onPauseInserted?: () => void;
    id?: string;
  } = $props();

  let ta = $state<HTMLTextAreaElement>();
  let mirror = $state<HTMLDivElement>();
  const uid = `te-${Math.random().toString(36).slice(2, 9)}`;

  function reason(t: Tag): string | null {
    if (t.kind === 'pause') return t.valid ? null : 'Below 0.35 s: read as plain text';
    if (!t.valid || t.value > Math.max(1, voiceCount)) return `No voice ${t.value}`;
    return null;
  }

  type Piece = { text: string; pill?: boolean; tag?: Tag; why?: string | null };
  const spans = $derived<{ start: number; end: number; tag?: Tag }[]>(
    [...scanTags(value).map((t) => ({ start: t.start, end: t.end, tag: t })), ...scanSoundTags(value)].sort((a, b) => a.start - b.start),
  );
  const pieces = $derived.by(() => {
    const out: Piece[] = [];
    let at = 0;
    for (const s of spans) {
      if (s.start > at) out.push({ text: value.slice(at, s.start) });
      out.push({ text: value.slice(s.start, s.end), pill: true, tag: s.tag, why: s.tag ? reason(s.tag) : null });
      at = s.end;
    }
    if (at < value.length) out.push({ text: value.slice(at) });
    return out;
  });
  const problems = $derived(pieces.filter((p) => p.why));

  // ── the [ menu ─────────────────────────────────────────────
  type Row = { label: string; kind: 'pause' | 'speaker' | 'sound' };
  const allRows = $derived<Row[]>([
    ...PAUSE_EDGES.map((e) => ({ label: `[pause:${e}]`, kind: 'pause' as const })),
    ...(voiceCount > 1 ? Array.from({ length: Math.min(16, voiceCount) }, (_, i) => ({ label: `[speaker:${i + 1}]`, kind: 'speaker' as const })) : []),
    ...SOUND_TAGS.map((s) => ({ label: `[${s}]`, kind: 'sound' as const })),
  ]);
  let menu = $state<{ start: number; x: number; y: number; index: number } | null>(null);
  const typed = $derived(menu && ta ? value.slice(menu.start, ta.selectionStart) : '');
  const rowsShown = $derived(menu ? allRows.filter((r) => tagMatches(r.label, typed.slice(1))) : []);
  // keep the highlighted row visible while the arrow keys move through a long menu
  $effect(() => {
    if (menu) document.getElementById(`${uid}-opt-${menu.index}`)?.scrollIntoView({ block: 'nearest' });
  });

  let tip = $state<{ text: string; x: number; y: number } | null>(null);

  function caretXY(index: number): { x: number; y: number } {
    if (!ta) return { x: 0, y: 0 };
    const cs = getComputedStyle(ta);
    const div = document.createElement('div');
    const props = [
      'boxSizing',
      'width',
      'paddingTop',
      'paddingRight',
      'paddingBottom',
      'paddingLeft',
      'borderTopWidth',
      'borderRightWidth',
      'borderBottomWidth',
      'borderLeftWidth',
      'borderStyle',
      'fontFamily',
      'fontSize',
      'fontWeight',
      'lineHeight',
      'letterSpacing',
      'tabSize',
      'fontFeatureSettings',
    ] as const;
    for (const p of props) div.style[p] = cs[p];
    Object.assign(div.style, { position: 'absolute', visibility: 'hidden', top: '0', left: '-9999px', whiteSpace: 'pre-wrap', overflowWrap: 'break-word', overflowY: 'scroll' });
    div.textContent = value.slice(0, index);
    const span = document.createElement('span');
    span.textContent = value.slice(index) || '.';
    div.appendChild(span);
    document.body.appendChild(div);
    const x = span.offsetLeft;
    const y = span.offsetTop;
    div.remove();
    const r = ta.getBoundingClientRect();
    const lh = parseFloat(cs.lineHeight) || 22;
    return { x: r.left + x - ta.scrollLeft, y: r.top + y - ta.scrollTop + lh };
  }

  function updateTip() {
    if (!ta) return;
    const c = ta.selectionStart;
    const hit = pieces.find((p) => p.why && p.tag && c > p.tag.start && c <= p.tag.end);
    if (!hit?.tag || document.activeElement !== ta) {
      tip = null;
      return;
    }
    const at = caretXY(hit.tag.start);
    tip = { text: hit.why ?? '', x: at.x, y: at.y };
  }

  function oninput(e: Event) {
    const ie = e as InputEvent;
    const pos = ta?.selectionStart ?? 0;
    if (ie.inputType === 'insertText' && ie.data === '[') {
      const at = caretXY(pos - 1);
      menu = { start: pos - 1, x: at.x, y: at.y + 4, index: 0 };
    } else if (menu && (pos <= menu.start || rowsShown.length === 0)) menu = null;
    else if (menu) menu.index = 0;
    updateTip();
  }

  function choose(r: Row) {
    if (!menu || !ta) return;
    const end = ta.selectionStart;
    const start = menu.start;
    value = value.slice(0, start) + r.label + value.slice(end);
    menu = null;
    const caret = start + r.label.length;
    queueMicrotask(() => {
      ta?.focus();
      ta?.setSelectionRange(caret, caret);
    });
    if (r.kind === 'pause') onPauseInserted?.();
  }

  function onkeydown(e: KeyboardEvent) {
    if (!menu) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const n = rowsShown.length;
      if (n) menu.index = (menu.index + (e.key === 'ArrowDown' ? 1 : n - 1)) % n;
    } else if (e.key === 'Enter' || e.key === 'Tab') {
      const r = rowsShown[menu.index];
      if (r) {
        e.preventDefault();
        choose(r);
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      menu = null;
    }
  }

  function onscroll() {
    if (mirror && ta) mirror.scrollTop = ta.scrollTop;
    menu = null;
  }

  /** Inserts `text` at the caret (or at the end when the editor is not focused), padding it with spaces. */
  export function insertAtCaret(text: string) {
    const focused = ta && document.activeElement === ta;
    const start = focused && ta ? ta.selectionStart : value.length;
    const end = focused && ta ? ta.selectionEnd : value.length;
    const before = value.slice(0, start);
    const after = value.slice(end);
    const lead = before && !/\s$/.test(before) ? ' ' : '';
    const trail = after && !/^\s/.test(after) ? ' ' : '';
    value = before + lead + text + trail + after;
    const caret = (before + lead + text).length;
    queueMicrotask(() => ta?.setSelectionRange(caret, caret));
  }

  export function focus() {
    ta?.focus();
  }
</script>

<div class="te" class:autogrow style:--rows={rows}>
  <div class="mirror" bind:this={mirror} aria-hidden="true">
    {#each pieces as p, i (i)}{#if p.pill}<span
          class="pill"
          class:spk={p.tag && p.tag.kind !== 'pause'}
          class:snd={!p.tag}
          class:bad={!!p.why}
          style:--hue={p.tag && p.tag.kind !== 'pause' ? `var(--spk-${((Math.max(1, p.tag.value) - 1) % 6) + 1})` : undefined}>{p.text}</span
        >{:else}{p.text}{/if}{/each}{'\n '}
  </div>
  <textarea
    bind:this={ta}
    bind:value
    id={id ?? uid}
    aria-label={label}
    aria-invalid={problems.length > 0}
    aria-controls={menu ? `${uid}-menu` : undefined}
    aria-activedescendant={menu ? `${uid}-opt-${menu.index}` : undefined}
    {placeholder}
    spellcheck="true"
    {oninput}
    {onkeydown}
    {onscroll}
    onclick={updateTip}
    onkeyup={updateTip}
    onblur={() => {
      tip = null;
      window.setTimeout(() => (menu = null), 150);
    }}
  ></textarea>
</div>

{#if showCounter || problems.length}
  <div class="under">
    <span class="hint warn">
      {#if problems.length}
        <TriangleAlert size={12} strokeWidth={2} />
        {problems[0].text}: {problems[0].why}{problems.length > 1 ? ` (+${problems.length - 1} more)` : ''}
      {/if}
    </span>
    {#if showCounter}<span class="mono small count" class:over={value.length > max}>{value.length} / {max}</span>{/if}
  </div>
{/if}

{#if menu && rowsShown.length}
  <div class="tag-menu pop" id={`${uid}-menu`} role="listbox" aria-label="Insert a tag" style:left={`${menu.x}px`} style:top={`${menu.y}px`}>
    {#each rowsShown as r, i (r.label)}
      <div
        id={`${uid}-opt-${i}`}
        role="option"
        tabindex="-1"
        aria-selected={i === menu.index}
        class="opt"
        class:active={i === menu.index}
        onpointerdown={(e) => {
          e.preventDefault();
          choose(r);
        }}
      >
        <span class="mono">{r.label}</span>
        <span class="faint small"
          >{r.kind === 'pause' ? `${r.label.slice(7, -1)} s gap` : r.kind === 'speaker' ? `voice ${r.label.slice(9, -1)}` : 'sound'}</span
        >
      </div>
    {/each}
  </div>
{/if}

{#if tip}
  <div class="tag-tip" role="tooltip" style:left={`${tip.x}px`} style:top={`${tip.y - 52}px`}>{tip.text}</div>
{/if}

<style>
  .te {
    position: relative;
    height: calc(var(--rows) * 1.6em + 26px);
    font-size: var(--fs-14);
  }
  .te.autogrow {
    height: auto;
  }
  .mirror,
  textarea {
    margin: 0;
    padding: var(--s3);
    border: 1px solid transparent;
    border-radius: var(--r-sm);
    font: inherit;
    font-family: var(--font);
    line-height: 1.6;
    letter-spacing: normal;
    white-space: pre-wrap;
    overflow-wrap: break-word;
    word-break: normal;
    tab-size: 4;
  }
  .mirror {
    position: absolute;
    inset: 0;
    overflow-y: scroll;
    scrollbar-color: transparent transparent;
    color: var(--text);
    pointer-events: none;
  }
  .autogrow .mirror {
    position: relative;
    min-height: calc(var(--rows) * 1.6em + 26px);
    overflow: hidden;
  }
  textarea {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    resize: none;
    overflow-y: scroll;
    background: transparent;
    color: transparent;
    caret-color: var(--text);
    border-color: var(--line-strong);
    z-index: 1;
  }
  .autogrow textarea {
    overflow: hidden;
  }
  textarea::placeholder {
    color: var(--text-3);
  }
  textarea::selection {
    background: color-mix(in srgb, var(--brand) 35%, transparent);
    color: transparent;
  }
  .te {
    background: var(--surface);
    border-radius: var(--r-sm);
  }
  .pill {
    border-radius: 4px;
    background: var(--surface-2);
    color: var(--text-2);
    box-shadow: 0 0 0 1px var(--line-strong);
  }
  .pill.spk {
    color: var(--hue);
    background: color-mix(in srgb, var(--hue) 14%, transparent);
    box-shadow: 0 0 0 1px color-mix(in srgb, var(--hue) 45%, transparent);
  }
  .pill.snd {
    color: var(--sound);
    background: color-mix(in srgb, var(--sound) 12%, transparent);
    box-shadow: 0 0 0 1px color-mix(in srgb, var(--sound) 40%, transparent);
  }
  .pill.bad {
    text-decoration: underline wavy var(--warn);
    text-underline-offset: 3px;
  }
  .under {
    display: flex;
    justify-content: space-between;
    gap: var(--s2);
    margin-top: var(--s1);
    min-height: 18px;
  }
  .under .hint {
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }
  .count {
    color: var(--text-3);
  }
  .count.over {
    color: var(--bad);
  }
  .tag-menu {
    position: fixed;
    z-index: 70;
    min-width: 200px;
    max-height: 300px;
    overflow: auto;
    padding: var(--s1);
  }
  .opt {
    display: flex;
    justify-content: space-between;
    gap: var(--s3);
    padding: 4px var(--s3);
    border-radius: var(--r-xs);
    cursor: pointer;
  }
  .opt.active,
  .opt:hover {
    background: var(--surface-2);
  }
  .tag-tip {
    position: fixed;
    z-index: 70;
    padding: 4px 8px;
    border-radius: var(--r-xs);
    background: var(--inv);
    color: var(--inv-text);
    font-size: var(--fs-12);
    pointer-events: none;
  }
  @media (max-width: 759px) {
    .te {
      font-size: var(--fs-16);
    }
  }
</style>
