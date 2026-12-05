<script lang="ts">
  /// The frame-stepper's canvas. The sidecar StepEngine is off by default
  /// (`USE_STEP_ENGINE`), so this is normally an empty, invisible layer.
  import { formatTimeMs } from '$lib/format';
  import { t } from '$lib/i18n.svelte';
  import Parts from './Parts.svelte';

  interface Props {
    visible: boolean;
    pts: number;
    canvas: HTMLCanvasElement | null;
  }

  let { visible, pts, canvas = $bindable() }: Props = $props();
</script>

<div class="stepwrap" class:visible>
  <canvas bind:this={canvas}></canvas>
  <div class="stepbadge"><Parts line={[t('step.badge'), formatTimeMs(pts)]} /></div>
</div>

<style>
  .stepwrap {
    position: absolute;
    inset: 0;
    display: none;
    place-items: center;
    background: #000;
    pointer-events: none;
  }

  .stepwrap.visible {
    display: grid;
  }

  .stepwrap canvas {
    max-width: 100%;
    max-height: 100%;
  }

  .stepbadge {
    position: absolute;
    /* 30px over the control bar's top edge (bars.svelte.ts). */
    bottom: calc(var(--bar-reach, 98px) + 30px);
    left: 16px;
    background: var(--plate);
    border: 1px solid var(--plate-line);
    border-radius: var(--r1);
    color: var(--fg);
    font-size: 12px;
    padding: 5px 10px;
  }
</style>
