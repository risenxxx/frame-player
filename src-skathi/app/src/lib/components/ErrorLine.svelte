<script lang="ts">
  /// An error a viewer may need to pass on (an issue, a forum post): its text is
  /// selectable, unlike the rest of the interface, and a button at its end puts
  /// it on the clipboard. The button turns into a check for a moment instead of
  /// an OSD line, which a dialog would cover.
  import Glyph from '$lib/components/start/Glyph.svelte';
  import { t } from '$lib/i18n.svelte';

  let { text }: { text: string } = $props();

  let copied = $state(false);
  let timer: ReturnType<typeof setTimeout> | undefined;

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      copied = true;
      clearTimeout(timer);
      timer = setTimeout(() => (copied = false), 1500);
    } catch (e) {
      console.warn('clipboard write failed:', e);
    }
  }
</script>

<div class="error-line">
  <span class="link-error error-text" data-selectable>{text}</span>
  <button
    class="iconbtn sm error-copy"
    data-tip={t(copied ? 'error.copied' : 'error.copy')}
    aria-label={t('error.copy')}
    onclick={copy}
  >
    <Glyph name={copied ? 'check' : 'copy'} size={14} />
  </button>
</div>

<style>
  .error-line {
    display: flex;
    align-items: flex-start;
    gap: 6px;
    margin-top: 2px;
  }

  .error-text {
    flex: 1;
    min-width: 0;
    margin-top: 0;
    padding-top: 5px;
    overflow-wrap: anywhere;
    cursor: text;
    user-select: text;
    -webkit-user-select: text;
  }

  .error-copy {
    color: var(--fg3);
  }
</style>
