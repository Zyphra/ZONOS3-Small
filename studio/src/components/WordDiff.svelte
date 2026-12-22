<script lang="ts">
  import type { AlignOp } from '../lib/text/wer';

  /**
   * "Heard as" diff: a substitution shows the heard word above the struck script word, a missing word is struck,
   * an inserted heard word is italic. CER alignments render without spaces.
   */
  let { ops, unit = 'WER' }: { ops: AlignOp[]; unit?: 'WER' | 'CER' } = $props();
  const sep = $derived(unit === 'CER' ? '' : ' ');
</script>

<span class="diff" class:cer={unit === 'CER'}>
  {#each ops as o, i (i)}
    {#if o.op === 'ok'}<span class="ok">{o.hyp}</span>{:else if o.op === 'sub'}<span class="sub"
        ><span class="heard">{o.hyp}</span><s class="said" aria-label={`said ${o.ref}, heard ${o.hyp}`}>{o.ref}</s></span
      >{:else if o.op === 'del'}<s class="del" aria-label={`missing ${o.ref}`}>{o.ref}</s>{:else}<em class="ins" aria-label={`extra ${o.hyp}`}
        >{o.hyp}</em
      >{/if}{i < ops.length - 1 ? sep : ''}
  {/each}
</span>

<style>
  .diff {
    line-height: 2.1;
    font-size: var(--fs-13);
    color: var(--text-2);
  }
  .sub {
    position: relative;
    display: inline-block;
  }
  .heard {
    position: absolute;
    left: 0;
    bottom: 1.15em;
    font-size: 11px;
    line-height: 1;
    color: var(--warn);
    font-weight: 500;
    white-space: nowrap;
  }
  .said {
    color: var(--text-3);
  }
  .del {
    color: var(--bad);
  }
  .ins {
    color: var(--warn);
  }
</style>
