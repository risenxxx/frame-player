<script lang="ts">
  /// The mpv-backed rows of one section, drawn from their `SETTINGS` entries
  /// in `MpvSettings` — the Video, Audio and Subtitles tabs each lay several
  /// of these out between the player's own settings.
  import { tick } from 'svelte';

  import SetField from '$lib/components/settings/SetField.svelte';
  import SettingRow from '$lib/components/settings/SettingRow.svelte';
  import ScrollFade from '$lib/components/ScrollFade.svelte';
  import { IS_MAC } from '$lib/platform';
  import { t } from '$lib/i18n.svelte';
  import { languageName, searchLanguages } from '$lib/languages';
  import type { MpvSettings, SettingDef } from '$lib/settings/mpv-settings.svelte';

  interface Props {
    mpv: MpvSettings;
    group: SettingDef['group'];
    /// A slider's drag turns the sheet see-through (`peek` on Dialog) so its
    /// effect on the picture can be judged; the tab that wants that passes
    /// this, and the row being dragged is marked `live`.
    onpeek?: (key: string, e: PointerEvent) => void;
    peeking?: string | null;
  }

  let { mpv, group, onpeek, peeking = null }: Props = $props();

  let langQueryEl = $state<HTMLInputElement | undefined>();

  /// What the row says under its name: for HDR output what an HDR file does
  /// with the choice on this display, once the host knows the display.
  function hintOf(s: SettingDef): string | undefined {
    const display = mpv.displayHdr;
    if (s.key !== 'target-colorspace-hint' || !display) return s.hint;
    if (!display.supported) return t('set.hdr_unsupported');
    if (mpv.settingsValues[s.key] === 'no') return t(IS_MAC ? 'set.hdr_sdr_mac' : 'set.hdr_sdr_win');
    if (!display.enabled) return t(IS_MAC ? 'set.hdr_off_mac' : 'set.hdr_off_win');
    return t(IS_MAC ? 'set.hdr_on_mac' : 'set.hdr_on_win');
  }

  /// A line equal to the default is the default: `target-colorspace-hint=auto`,
  /// which Auto wrote before it became the default, shows as Auto.
  function chosen(s: SettingDef, v: string | null): boolean {
    const saved = mpv.settingsValues[s.key];
    return saved === v || (v === null && saved === s.liveDefault);
  }

  async function openLangPicker(def: SettingDef) {
    mpv.langPickerFor = mpv.langPickerFor === def.key ? null : def.key;
    mpv.langQuery = '';
    if (!mpv.langPickerFor) return;
    await tick();
    langQueryEl?.focus();
  }
</script>

<!-- One mpv-backed setting, drawn from its `SETTINGS` entry. A snippet rather
     than a loop body because the tabs are now laid out in sections, and the
     player's own settings (SDR colour, the adjustments, leveling) sit between
     mpv's inside them. -->
{#each mpv.SETTINGS.filter((s) => s.group === group) as s (s.key)}
  {@render mpvSetting(s)}
{/each}

{#snippet mpvSetting(s: SettingDef)}
  {#snippet picker()}{@render langPicker(s)}{/snippet}
  <SettingRow
    id={s.id}
    hint={hintOf(s)}
    live={peeking === s.key}
    top={s.kind === 'devices'}
    below={s.kind === 'langs' && mpv.langPickerFor === s.key ? picker : undefined}
  >
    {#if s.kind === 'devices'}
      <div class="segmented vertical set-field">
        {#each mpv.audioDevices as device (device.name)}
          <!-- mpv's own list starts with `auto`, and that is also its
               default — mapped to null so choosing it CLEARS the
               mpv.conf line instead of pinning "auto" in writing, the
               same meaning "по умолчанию" has everywhere else here. -->
          {@const value = device.name === 'auto' ? null : device.name}
          <button
            class="segopt"
            class:sel={(mpv.settingsValues[s.key] ?? null) === value}
            onclick={() => mpv.setSetting(s, value)}
          >
            {device.description}
          </button>
        {/each}
      </div>
    {:else if s.kind === 'langs'}
      {@const codes = mpv.langsOf(s)}
      <!-- Chips in priority order, then the way to add one. The empty
           state says "авто" as a word rather than showing an empty
           strip, which reads as a control that failed to render. -->
      <div class="langs">
        {#if !codes.length}
          <span class="langs-auto">{t('vset.lang_auto')}</span>
        {/if}
        {#each codes as code, i (code)}
          <!-- Two buttons in a chip, never nested: a button inside a
               button is invalid and the inner one stops being clicked.
               The first chip is the preferred language and says so by
               being filled, which is also why clicking it does nothing
               — it is already what it would become. -->
          <span class="lang-chip" class:first={i === 0}>
            <button
              class="lang-name"
              data-tip={i === 0 ? t('vset.lang_primary') : t('vset.lang_promote')}
              disabled={i === 0}
              onclick={() => mpv.promoteLang(s, code)}
            >{languageName(code)}</button>
            <button
              class="lang-drop"
              aria-label={t('vset.lang_remove')}
              data-tip={t('vset.lang_remove')}
              onclick={() => mpv.removeLang(s, code)}
            >
              <svg viewBox="0 0 10 10" aria-hidden="true">
                <path stroke="currentColor" stroke-width="1.4" stroke-linecap="round" d="M1.2 1.2l7.6 7.6M8.8 1.2l-7.6 7.6" />
              </svg>
            </button>
          </span>
        {/each}
        <button
          class="lang-add"
          class:open={mpv.langPickerFor === s.key}
          data-tip={t('vset.lang_add')}
          aria-label={t('vset.lang_add')}
          onclick={() => void openLangPicker(s)}
        >
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M8 3.5v9M3.5 8h9" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
          </svg>
        </button>
      </div>
    {:else if s.kind === 'slider'}
      {@const value = mpv.sliderValue(s)}
      <div class="slider-row">
        <input
          type="range"
          class="set-slider"
          min={s.min}
          max={s.max}
          step={s.step}
          {value}
          style="--progress: {((value - s.min) / (s.max - s.min)) * 100}%"
          aria-label={s.label}
          oninput={(e) => mpv.setSlider(s, Number(e.currentTarget.value))}
          onchange={(e) => e.currentTarget.blur()}
          onpointerdown={(e) => onpeek?.(s.key, e)}
        />
        <span class="slider-value">{value.toFixed(s.decimals)}{s.suffix ?? ''}</span>
      </div>
    {:else if s.kind === 'text'}
      <!-- The shared field of the sheet. No `stopPropagation`: a key typed
           here already belongs to the field (`onKeydown` in input.svelte.ts),
           and Escape must still reach the player to close the sheet. -->
      <SetField
        value={mpv.settingsValues[s.key] ?? ''}
        placeholder={s.placeholder}
        label={s.label}
        onsave={(v) => mpv.setSetting(s, v.trim() || null)}
      />
    {:else}
      <div class="segmented">
        {#each s.options as o (o.label)}
          <button
            class="segopt"
            class:sel={chosen(s, o.v)}
            onclick={() => mpv.setSetting(s, o.v)}
          >
            {o.label}
          </button>
        {/each}
      </div>
    {/if}
  </SettingRow>
{/snippet}

{#snippet langPicker(s: SettingDef)}
      <!-- Sixty languages behind a search field, which is the whole
         shape of this control: the common case is two clicks and the
         long tail is one word of typing away, without either being
         in the other's way. -->
    <div class="lang-picker">
      <input
        class="lang-search"
        type="text"
        spellcheck="false"
        autocapitalize="off"
        autocorrect="off"
        placeholder={t('vset.lang_search')}
        bind:this={langQueryEl}
        bind:value={mpv.langQuery}
        onkeydown={(e) => {
          // Enter takes the first hit — with a filtered list of one,
          // reaching for the mouse is the whole cost of the feature.
          if (e.key === 'Enter') {
            e.preventDefault();
            const hit = searchLanguages(mpv.langQuery, mpv.langsOf(s))[0];
            if (hit) mpv.addLang(s, hit.code);
          }
          if (e.key === 'Escape') { e.preventDefault(); mpv.langPickerFor = null; }
          e.stopPropagation();
        }}
      />
      <div class="lang-list">
        {#each searchLanguages(mpv.langQuery, mpv.langsOf(s)) as lang (lang.code)}
          <button class="lang-option" onclick={() => mpv.addLang(s, lang.code)}>
            <span class="lang-option-name">{lang.name}</span>
            <span class="lang-option-code">{lang.code}</span>
          </button>
        {:else}
          <div class="folders-empty">{t('vset.lang_none')}</div>
        {/each}
        <ScrollFade />
      </div>
    </div>
{/snippet}

<style>
  .langs {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: flex-end;
    gap: 6px;
  }

  .langs-auto {
    padding: 4px 2px;
    color: var(--fg3);
    font-size: 13px;
  }

  /* The chip is the container and both controls sit inside it, because a button
     inside a button is invalid markup and the inner one stops receiving clicks.
     Its own background carries the state; neither child paints one. */
  .lang-chip {
    display: inline-flex;
    align-items: center;
    border-radius: calc(var(--r1) - 1px);
    background: var(--fill);
    transition: background 0.12s ease;
  }

  /* The language mpv reaches for first. */
  .lang-chip.first {
    background: rgba(var(--accent-rgb), 0.18);
  }

  .lang-name {
    padding: 5px 4px 5px 11px;
    border: none;
    background: transparent;
    color: var(--fg);
    font-size: 13px;
    cursor: pointer;
  }

  .lang-chip.first .lang-name {
    color: var(--accent-text);
  }

  /* The first chip is already what clicking it would make it, so it is inert —
     and says so by not changing under the pointer rather than by being dimmed,
     which would read as unavailable. */
  .lang-name:disabled {
    cursor: default;
  }

  .lang-drop {
    display: grid;
    place-items: center;
    width: 20px;
    height: 20px;
    margin-right: 4px;
    padding: 0;
    border: none;
    border-radius: 50%;
    background: transparent;
    /* Color, never opacity: this is a 1.4px stroke that is always on screen,
       and taking it off full opacity makes WKWebView re-rasterise and wobble it
       (the same finding as the torrent list's delete cross). */
    color: var(--fg3);
    cursor: pointer;
    transition: color 0.12s ease, background 0.12s ease;
  }

  .lang-chip .lang-drop:hover {
    background: var(--hover);
    color: var(--fg);
  }

  .lang-drop svg {
    width: 9px;
    height: 9px;
  }

  /* 26 outer, border included — and it always was, because a <button> is
     border-box in both engines' own stylesheets, reset or no reset. */
  .lang-add {
    display: grid;
    place-items: center;
    width: 26px;
    height: 26px;
    padding: 0;
    border: 1px dashed var(--line-hi);
    border-radius: calc(var(--r1) - 1px);
    background: transparent;
    color: var(--fg2);
    cursor: pointer;
    transition: border-color 0.12s ease, color 0.12s ease, background 0.12s ease;
  }

  .lang-add svg {
    width: 13px;
    height: 13px;
  }

  .lang-picker {
    border: 1px solid var(--line-hi);
    border-radius: var(--r1);
    background: var(--card);
    overflow: hidden;
  }

  .lang-search {
    display: block;
    width: 100%;
    padding: 8px 10px;
    border: none;
    border-bottom: 1px solid var(--line);
    background: transparent;
    color: var(--fg);
    font-size: 13px;
  }

  .lang-search:focus {
    outline: none;
  }

  .lang-list {
    max-height: 176px;
    overflow-y: auto;
    /* Part of scrolling vertically rather than an extra: setting one axis
       computes the other from `visible` to `auto`. */
    overflow-x: hidden;
  }

  /* `width: 100%` is the row filling the list rather than overhanging it by its
     own 20px of padding, and that held before the global reset as well: this is
     a <button>, and both engines' stylesheets already make one border-box. The
     reset changes nothing here — worth knowing before "fixing" a row that was
     never broken. */
  .lang-option {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 10px;
    width: 100%;
    padding: 6px 10px;
    border: none;
    background: transparent;
    color: var(--fg2);
    font-size: 13px;
    text-align: left;
    cursor: pointer;
  }

  .lang-option:hover {
    background: var(--hover);
    color: var(--fg);
  }

  .lang-option-name {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  /* The code is here for the person who knows their file is tagged `jpn` and
     cannot read 日本語 — the same reason the search matches on codes. */
  .lang-option-code {
    flex: none;
    color: var(--fg3);
    font-size: 12px;
  }

  .lang-add:hover,
  .lang-add.open {
    border-color: var(--accent-hi);
    background: rgba(var(--accent-hi-rgb), 0.1);
    color: var(--fg);
  }
</style>
