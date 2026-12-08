<script lang="ts">
  /// Settings → TV: the cache casting keeps for files a television cannot play
  /// as they are, and the conversions allowed without asking (`convert-memory.ts`).
  import { castCacheSize, castClearCache } from '$host/cast';

  import SettingRow from '$lib/components/settings/SettingRow.svelte';
  import { t } from '$lib/i18n.svelte';
  import {
    castCacheCapGb,
    codecName,
    forgetConversions,
    loadAllowances,
    setCastCacheCapGb,
    sizeLabel,
    type ConvertAllowance,
  } from '$lib/cast.svelte';
  import { showOsd } from '$lib/osd.svelte';
  import { fmtSize } from '$lib/units';

  interface Props {
    /// The cache's size on disk, as last read. The dialog's rather than this
    /// tab's, so a second visit shows the last answer while it asks again.
    castCacheBytes: number | null;
  }

  let { castCacheBytes = $bindable() }: Props = $props();

  // ---- The TV (casting) tab ----
  let castCapVal = $state(castCacheCapGb());
  const CAST_CAP_CHOICES = [0, 5, 20, 50];


  function setCastCapHere(gb: number) {
    castCapVal = gb;
    setCastCacheCapGb(gb);
  }

  async function refreshCastCacheSize() {
    castCacheBytes = await castCacheSize().catch(() => null);
  }

  // This tab is mounted only while it is showing, so mounting is the visit.
  $effect(() => {
    void refreshCastCacheSize();
  });

  // ---- Conversions allowed without asking ----
  let allowed = $state<ConvertAllowance[]>(loadAllowances());

  function allowedLine(entry: ConvertAllowance): string {
    const device = entry.name || entry.model;
    const codec = codecName(entry.codec);
    const size = sizeLabel(entry.size);
    return entry.container
      ? t('cast.convert_allowed_row_in', { device, codec, container: entry.container.toUpperCase(), size })
      : t('cast.convert_allowed_row', { device, codec, size });
  }

  function forgetAllowedHere() {
    forgetConversions();
    allowed = loadAllowances();
    showOsd(t('cast.convert_allowed_forgotten'));
  }

  async function clearCastCacheHere() {
    const freed = await castClearCache().catch(() => 0);
    showOsd(t('cast.cache_cleared', { size: fmtSize(freed) }));
    void refreshCastCacheSize();
  }
</script>

<div class="set-group">{t('sec.cast')}</div>
<div class="set-panel">
  <SettingRow id="cast.set_cache" hint={t('cast.cache_hint')}>
    {#snippet more()}
      {#if castCacheBytes !== null}
        <div class="setting-hint">{t('cast.cache_size', { size: fmtSize(castCacheBytes) })}</div>
      {/if}
    {/snippet}
    {#snippet below()}
      <div class="cache-foot">
        <button class="btn-danger" onclick={() => void clearCastCacheHere()}>
          {t('cast.cache_clear')}
        </button>
      </div>
    {/snippet}
    <div class="segmented">
      {#each CAST_CAP_CHOICES as cap (cap)}
        <button
          class="segopt"
          class:sel={castCapVal === cap}
          onclick={() => setCastCapHere(cap)}
        >
          {cap === 0 ? t('cast.cache_none') : t('cast.cap_gb', { n: cap })}
        </button>
      {/each}
    </div>
  </SettingRow>
  <SettingRow id="cast.set_convert_allowed" hint={t('cast.convert_allowed_hint')}>
    {#snippet more()}
      {#if allowed.length === 0}
        <div class="setting-hint">{t('cast.convert_allowed_none')}</div>
      {:else}
        {#each allowed as entry, i (i)}
          <div class="setting-hint">{allowedLine(entry)}</div>
        {/each}
      {/if}
    {/snippet}
    {#snippet below()}
      <div class="cache-foot">
        <button class="btn-danger" disabled={allowed.length === 0} onclick={forgetAllowedHere}>
          {t('cast.convert_allowed_forget')}
        </button>
      </div>
    {/snippet}
  </SettingRow>
</div>

<style>
  .cache-foot {
    display: flex;
  }
</style>
