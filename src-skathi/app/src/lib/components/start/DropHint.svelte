<script lang="ts">
  /// Over the whole window while files are dragged above it. It takes no
  /// pointer events: the drag belongs to what is under it (`$host/file-drop`).
  import { t } from '$lib/i18n.svelte';
  import Glyph from './Glyph.svelte';
</script>

<div class="drop">
  <div class="drop-frame">
    <span class="drop-mark"><Glyph name="play" size={32} /></span>
    <span class="drop-title">{t('start.drop_title')}</span>
    <span class="drop-text">{t('start.drop_text')}</span>
  </div>
</div>

<style>
  .drop {
    position: fixed;
    inset: 0;
    z-index: 60;
    padding: 20px;
    background: rgba(10, 10, 13, 0.88);
    pointer-events: none;
  }

  .drop-frame {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    width: 100%;
    height: 100%;
    border: 2px dashed var(--accent-hi);
    border-radius: var(--r3);
    text-align: center;
  }

  .drop-mark {
    display: grid;
    place-items: center;
    width: 72px;
    height: 72px;
    margin-bottom: 18px;
    border-radius: 50%;
    background: var(--accent);
    color: var(--on-accent);
  }

  .drop-title {
    color: var(--fg);
    font-size: 26px;
    line-height: 34px;
    font-weight: 600;
  }

  .drop-text {
    margin-top: 10px;
    color: var(--fg2);
    font-size: 14px;
    line-height: 20px;
  }
</style>
