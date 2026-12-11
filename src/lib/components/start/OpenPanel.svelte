<script lang="ts">
  /// The start screen's panel: the title, the hint and the ways in — a file, a
  /// link and, when it is switched on, the catalog — and under them a quieter
  /// row: watching together, the settings and supporting the project.
  import { openUrl } from '@tauri-apps/plugin-opener';
  import { locale, t } from '$lib/i18n.svelte';
  import { supportUrl } from '$lib/links';
  import { withKey } from '$lib/keys.svelte';

  import CatalogButton from './CatalogButton.svelte';
  import StartBadge from '../announce/StartBadge.svelte';
  import { openPost, startEntry } from '$lib/announce.svelte';

  interface Props {
    onOpenFile: () => void;
    onOpenLink: () => void;
    /// Null while the catalog is switched off — see StartScreen's props.
    onOpenCatalog: (() => void) | null;
    onOpenRoom: () => void;
    onOpenSettings: () => void;
  }

  let { onOpenFile, onOpenLink, onOpenCatalog, onOpenRoom, onOpenSettings }: Props = $props();

  const support = $derived(supportUrl(locale()));

  /// A link, because it goes somewhere — but a click on an anchor would
  /// navigate the web view itself, so it is handed to the system browser.
  function openSupport(e: MouseEvent) {
    e.preventDefault();
    void openUrl(support).catch(() => {});
  }

  /// The announcement over the name, from the list frozen when the start
  /// screen was entered — it does not change while it is looked at.
  const announced = $derived(startEntry());
</script>

<div class="panel">
  {#if announced}
    <StartBadge entry={announced} onopen={() => openPost(announced)} />
  {/if}
  <h1>Frame Player</h1>
  <p>{t('start.hint')}</p>
  <div class="start-actions">
    <button class="primary" onclick={onOpenFile}>{withKey(t('start.open'), 'open_file')}</button>
    <!-- Secondary on purpose: a local file is what the player is for, and
         a link is the other way in rather than an equal one. -->
    <button class="btn-outline" onclick={onOpenLink}>
      <!-- The chain drawn DIAGONALLY, which is not decoration: the flat
           horizontal version occupies 10 of the 24 units vertically, so
           at any box small enough to sit beside a 15px label it renders
           about 8px tall against the label's ~10.7px cap height and reads
           as undersized. The diagonal one nearly fills its box, so 14px
           of box gives ~11px of glyph — level with the words. -->
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <g fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
          <path d="M10 13.5a4.6 4.6 0 0 0 6.9.5l2.7-2.7a4.6 4.6 0 0 0-6.5-6.5L11.5 6.4"/>
          <path d="M14 10.5a4.6 4.6 0 0 0-6.9-.5l-2.7 2.7a4.6 4.6 0 0 0 6.5 6.5l1.6-1.6"/>
        </g>
      </svg>
      {t('start.link')}
    </button>
    <!-- The third way in, and deliberately the same weight as the link rather
         than a lesser one: all three answer "how do I get something playing",
         and only the first is the player's own reason to exist. Drawn only
         when the catalog is switched on, so the default install still has the
         two buttons it always had. -->
    {#if onOpenCatalog}
      <CatalogButton {onOpenCatalog} />
    {/if}
  </div>
  <!-- The quiet row: what is not a way in but is looked for from here. Plain
       words in the hint's grey, so the buttons above stay the only thing that
       asks to be pressed; the heart is the one colour in it. -->
  <div class="start-quiet">
    <button class="start-link" onclick={onOpenRoom}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5.7 8.5a3.3 3.3 0 1 0 6.6 0a3.3 3.3 0 1 0-6.6 0M2.8 19.5c.3-3.4 3-5.3 6.2-5.3s5.9 1.9 6.2 5.3M15.5 5.6a3.2 3.2 0 0 1 0 5.9M18 14.7c2 .7 3.2 2.4 3.4 4.8" /></svg>
      {t('sync.title')}
    </button>
    <button class="start-link" onclick={onOpenSettings}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10.08 4.85L10.5 2.52A9.6 9.6 0 0 1 13.5 2.52L13.92 4.85A7.4 7.4 0 0 1 15.7 5.59L17.64 4.23A9.6 9.6 0 0 1 19.77 6.36L18.41 8.3A7.4 7.4 0 0 1 19.15 10.08L21.48 10.5A9.6 9.6 0 0 1 21.48 13.5L19.15 13.92A7.4 7.4 0 0 1 18.41 15.7L19.77 17.64A9.6 9.6 0 0 1 17.64 19.77L15.7 18.41A7.4 7.4 0 0 1 13.92 19.15L13.5 21.48A9.6 9.6 0 0 1 10.5 21.48L10.08 19.15A7.4 7.4 0 0 1 8.3 18.41L6.36 19.77A9.6 9.6 0 0 1 4.23 17.64L5.59 15.7A7.4 7.4 0 0 1 4.85 13.92L2.52 13.5A9.6 9.6 0 0 1 2.52 10.5L4.85 10.08A7.4 7.4 0 0 1 5.59 8.3L4.23 6.36A9.6 9.6 0 0 1 6.36 4.23L8.3 5.59A7.4 7.4 0 0 1 10.08 4.85zM9 12a3 3 0 1 0 6 0a3 3 0 1 0-6 0" /></svg>
      {t('set.title')}
    </button>
    <a class="start-link" href={support} data-tip={t('start.support_tip')} aria-label={t('start.support_tip')} onclick={openSupport}>
      <svg class="heart" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20.7s-7.6-4.6-9.4-9.5C1.4 7.9 3.6 4.4 7.1 4.4c2 0 3.6 1.1 4.9 2.9 1.3-1.8 2.9-2.9 4.9-2.9 3.5 0 5.7 3.5 4.5 6.8-1.8 4.9-9.4 9.5-9.4 9.5z" /></svg>
      {t('start.support')}
    </a>
  </div>
</div>

<style>
  /* The ways in, side by side: the file picker is the primary action and the
     other two sit next to it as plain ones.
     Wrapping is not decoration — with the catalog on, three Russian labels are
     ~400px of buttons plus their gaps, against a window whose minimum width is
     480 and which the mini player takes well below the start screen's own
     comfortable size. Unwrapped, the third button leaves the panel. */
  .start-actions {
    display: flex;
    align-items: center;
    justify-content: center;
    flex-wrap: wrap;
    gap: 12px 16px;
  }

  .start-quiet {
    display: flex;
    align-items: center;
    justify-content: center;
    flex-wrap: wrap;
    gap: 6px 20px;
    margin-top: 18px;
  }

  /* `button.start-link` as well as the anchor: the global `button` reset has
     to be beaten for the padding and the background, and the two must look
     the same. */
  .start-link,
  button.start-link {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    min-height: 28px;
    padding: 0;
    border: none;
    background: none;
    color: #9a9aa5;
    font-size: 13.5px;
    text-decoration: none;
    cursor: pointer;
    transition: color 0.15s ease;
  }

  .start-link:hover,
  button.start-link:hover {
    color: #e8e8ec;
  }

  .start-link svg {
    width: 15px;
    height: 15px;
    flex: none;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.7;
    stroke-linecap: round;
    stroke-linejoin: round;
  }

  /* The one colour in the row, and the same red at rest and on hover. */
  .start-link svg.heart {
    fill: #f43f5e;
    stroke: none;
  }

  .panel h1 {
    font-size: 42px;
    font-weight: 600;
    letter-spacing: 0.06em;
    margin: 0 0 8px;
  }
</style>
