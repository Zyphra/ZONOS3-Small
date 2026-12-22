<script lang="ts">
  import Shelf from '../components/Shelf.svelte';

  /** #/shelf (phone): the clip shelf full screen; a long press on a card opens its menu. */
</script>

<h1 class="sr-only">Shelf</h1>
<div class="page">
  <Shelf full />
</div>

<style>
  .page {
    display: flex;
    flex-direction: column;
    min-height: 0;
  }
</style>
