<script lang="ts" module>
  /// The speeds the menu offers, fastest at the top (the ladder's own values, `speed.ts`).
  export const MENU_SPEEDS = [2, 1.5, 1.25, 1, 0.75, 0.5] as const;
</script>

<script lang="ts">
  import { menuEnds } from '$lib/menu-ends';
  /// The speed's menu: the main speeds over the speed on the control bar, the one in force marked.
  /// Up while the pointer is over the button or over it, as the volume's popup (`Controls.svelte`
  /// owns when); a click sets a speed and leaves it up. From the keyboard: the arrows walk the rows
  /// (the speed button hands them over), Enter or Space sets, Escape gives the focus back to the
  /// button and closes, Tab closes. The player's keys are not the menu's: they stop here.
  import { t } from '$lib/i18n.svelte';

  interface Props {
    value: number;
    closing: boolean;
    onpick: (speed: number) => void;
    /// Escape: back to the button.
    onescape: () => void;
    /// The focus left the menu (Tab, a click elsewhere).
    onfocusout: () => void;
  }

  let { value, closing, onpick, onescape, onfocusout }: Props = $props();

  let el = $state<HTMLDivElement | undefined>();

  const rows = () => [...(el?.querySelectorAll<HTMLButtonElement>('button') ?? [])];

  /// The row of the speed in force, or the nearest one.
  function nearest(): number {
    let best = 0;
    MENU_SPEEDS.forEach((s, i) => {
      if (Math.abs(s - value) < Math.abs(MENU_SPEEDS[best] - value)) best = i;
    });
    return best;
  }

  /// From the speed button: the focus into the menu, on the row in force moved by `dir`.
  export function enter(dir: 1 | -1 | 0) {
    const all = rows();
    const at = Math.min(all.length - 1, Math.max(0, nearest() + dir));
    all[at]?.focus();
  }

  function onkey(e: KeyboardEvent) {
    const all = rows();
    const now = all.indexOf(document.activeElement as HTMLButtonElement);
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (step) {
      e.preventDefault();
      all[now < 0 ? nearest() : Math.min(all.length - 1, Math.max(0, now + step))]?.focus();
    } else if (e.key === 'Home') {
      e.preventDefault();
      all[0]?.focus();
    } else if (e.key === 'End') {
      e.preventDefault();
      all[all.length - 1]?.focus();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      onescape();
    } else if (e.key === 'Tab') return;
    e.stopPropagation();
  }
</script>

<!-- The button's tooltip (the wheel steps, a click is 1×) is the menu's: on the button it stood over
     the menu's lowest rows, the moment the menu came up. -->
<div class="speedpop" class:closing role="presentation" data-tip={t('osc.speed_ctl')}>
  <div
    class="speedplate"
    use:menuEnds
    role="menu"
    tabindex="-1"
    aria-label={t('ctx.speed')}
    bind:this={el}
    onkeydown={onkey}
    onfocusout={(e) => {
      if (!el?.contains(e.relatedTarget as Node | null)) onfocusout();
    }}
  >
    {#each MENU_SPEEDS as s (s)}
      {@const on = Math.abs(s - value) < 0.005}
      <button
        class="speedrow"
        class:on
        role="menuitemradio"
        aria-checked={on}
        tabindex="-1"
        onclick={(e) => {
          e.stopPropagation();
          onpick(s);
        }}
      >
        <svg class="speedcheck" viewBox="0 0 16 16" aria-hidden="true">
          {#if on}<path d="M3.5 8.4 6.6 11.5 12.5 4.8" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />{/if}
        </svg>
        <span>{s}×</span>
      </button>
    {/each}
  </div>
</div>

<style>
  /* Over the speed's button, centred on it, and reaching down to it so that the pointer on its way
     up has no gap to fall through (the volume's popup does the same). */
  .speedpop {
    position: absolute;
    left: 50%;
    bottom: 100%;
    z-index: 5;
    padding-bottom: 6px;
    transform: translateX(-50%);
    cursor: default;
    animation: speedpop-in 0.17s ease;
  }

  .speedpop.closing {
    animation: speedpop-out 0.17s ease forwards;
    pointer-events: none;
  }

  @keyframes speedpop-in {
    from {
      opacity: 0;
      transform: translate(-50%, 8px);
    }
  }

  @keyframes speedpop-out {
    to {
      opacity: 0;
      transform: translate(-50%, 8px);
    }
  }

  /* The volume popup's card (Controls.svelte `.volplate`); the theme restyles both (Overrides.svelte). */
  .speedplate {
    display: flex;
    flex-direction: column;
    padding: 5px;
    border-radius: 10px;
    background: rgba(16, 16, 22, 0.94);
    border: 1px solid rgba(255, 255, 255, 0.08);
    box-shadow: 0 6px 20px rgba(0, 0, 0, 0.4);
  }

  .speedplate:focus-visible {
    outline: none;
  }

  .speedrow {
    display: flex;
    align-items: center;
    gap: 4px;
    height: 28px;
    padding: 0 12px 0 6px;
    border: none;
    border-radius: 6px;
    background: transparent;
    color: #e8e8ec;
    font-size: 13px;
    white-space: nowrap;
    cursor: pointer;
  }

  .speedrow:hover,
  .speedrow:focus-visible {
    background: rgba(255, 255, 255, 0.12);
    outline: none;
  }

  .speedrow.on {
    color: #ffffff;
    font-weight: 600;
  }

  .speedcheck {
    flex: none;
    width: 16px;
    height: 16px;
  }
</style>
