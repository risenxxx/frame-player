<script lang="ts">
  /// The app's mark as the icon draws it (`icons/icon-macos.svg`): amber corners on a gradient and a
  /// pale cream triangle. Never the accent: the mark is the app's, wherever it stands (the title bar,
  /// About, the news badge). The size is the caller's (`class`).
  ///
  /// `bright` (the title bar's mark): also the mark in two flat colours, each path a `currentColor`
  /// mask, shown instead while what stands over an HDR picture is brighter than SDR white
  /// (`html[data-hdr-text]`, shell/hdr-text.svelte.ts). A gradient or a colour of the SVG's own is
  /// clipped at SDR white by Skathi; only `currentColor` takes a colour above it.
  let { class: cls = '', bright = false }: { class?: string; bright?: boolean } = $props();
  const uid = $props.id();
  const id = `mark-${uid}`;
  const CORNERS =
    'M3.2 7.6V5.9c0-1.5 1.2-2.7 2.7-2.7h1.7M16.4 3.2h1.7c1.5 0 2.7 1.2 2.7 2.7v1.7M20.8 16.4v1.7c0 1.5-1.2 2.7-2.7 2.7h-1.7M7.6 20.8H5.9c-1.5 0-2.7-1.2-2.7-2.7v-1.7';
  const TRIANGLE = 'M10 9v6l5.4-3z';
</script>

<svg class="app-mark {cls}" class:has-bright={bright} viewBox="0 0 24 24" aria-hidden="true">
  <defs>
    <linearGradient {id} gradientUnits="userSpaceOnUse" x1="3" y1="2" x2="20" y2="22">
      <stop offset="0" stop-color="#ffc46b" />
      <stop offset="0.5" stop-color="#f0843a" />
      <stop offset="1" stop-color="#d9501f" />
    </linearGradient>
  </defs>
  <path fill="none" stroke="url(#{id})" stroke-width="2.4" stroke-linecap="round" d={CORNERS} />
  <path fill="#fff2dc" stroke="#fff2dc" stroke-width="1.6" stroke-linejoin="round" d={TRIANGLE} />
</svg>
{#if bright}
  <span class="app-mark-bright {cls}" aria-hidden="true">
    <svg class="edge" viewBox="0 0 24 24"><path fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" d={CORNERS} /></svg>
    <svg class="tri" viewBox="0 0 24 24"><path fill="currentColor" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" d={TRIANGLE} /></svg>
  </span>
{/if}

<style>
  .app-mark-bright {
    display: none;
    position: relative;
    filter: none;
  }

  .app-mark-bright svg {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
  }

  .app-mark-bright .edge {
    color: var(--hdr-mark-edge, #f0843a);
  }

  .app-mark-bright .tri {
    color: var(--hdr-mark, #fff2dc);
  }

  @media (dynamic-range: high) {
    :global(html[data-hdr-text]) .app-mark-bright {
      display: block;
    }

    :global(html[data-hdr-text]) .app-mark.has-bright {
      display: none;
    }
  }
</style>
