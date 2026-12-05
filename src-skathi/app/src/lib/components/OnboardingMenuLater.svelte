<script lang="ts">
  /// A right click while onboarding is up: the context menu is not there yet (the player behind the
  /// panel is a picture of itself), and a menu of one disabled line, in the menus' own plate, says
  /// when it will be. In the page, at the pointer (`pointAxis`), gone at a press anywhere else, a key
  /// of Escape (which then closes nothing else), the window's blur or a resize.
  import { onMount, tick } from 'svelte';
  import { pointAxis } from '$lib/floating';
  import { t } from '$lib/i18n.svelte';

  let { at, onclose }: { at: { x: number; y: number }; onclose: () => void } = $props();

  let el = $state<HTMLDivElement | undefined>();
  /// Rendered hidden, measured, shown.
  let place = $state<{ x: number; y: number } | null>(null);

  $effect(() => {
    const { x, y } = at;
    void tick().then(() => {
      if (!el) return;
      place = {
        x: pointAxis(x, el.offsetWidth, window.innerWidth).pos,
        y: pointAxis(y, el.offsetHeight, window.innerHeight).pos,
      };
    });
  });

  onMount(() => {
    const away = (e: Event) => {
      if (!el?.contains(e.target as Node | null)) onclose();
    };
    const onkey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      onclose();
    };
    window.addEventListener('pointerdown', away, true);
    window.addEventListener('keydown', onkey, true);
    window.addEventListener('resize', onclose);
    window.addEventListener('blur', onclose);
    return () => {
      window.removeEventListener('pointerdown', away, true);
      window.removeEventListener('keydown', onkey, true);
      window.removeEventListener('resize', onclose);
      window.removeEventListener('blur', onclose);
    };
  });
</script>

<div
  class="onb-later"
  role="menu"
  tabindex="-1"
  aria-label={t('onb.menu_later')}
  bind:this={el}
  style="left: {place?.x ?? 0}px; top: {place?.y ?? 0}px; visibility: {place ? 'visible' : 'hidden'}"
  oncontextmenu={(e) => e.preventDefault()}
>
  <button class="menu-item" role="menuitem" disabled aria-disabled="true">{t('onb.menu_later')}</button>
</div>

<style>
  .onb-later {
    position: fixed;
    z-index: 90;
    max-width: calc(var(--win-w) - 16px);
    padding: 5px;
    border: 1px solid var(--plate-line);
    border-radius: var(--r2);
    background: var(--plate);
    backdrop-filter: var(--plate-blur);
    box-shadow: var(--shade);
  }

  .onb-later .menu-item {
    white-space: nowrap;
  }
</style>
