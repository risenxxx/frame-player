<script lang="ts" module>
  /// The settings' glyph: a gear of eight teeth (radii 9.6 and 7.4) and its hub, outlined.
  export const GEAR = 'M10.08 4.85L10.5 2.52A9.6 9.6 0 0 1 13.5 2.52L13.92 4.85A7.4 7.4 0 0 1 15.7 5.59L17.64 4.23A9.6 9.6 0 0 1 19.77 6.36L18.41 8.3A7.4 7.4 0 0 1 19.15 10.08L21.48 10.5A9.6 9.6 0 0 1 21.48 13.5L19.15 13.92A7.4 7.4 0 0 1 18.41 15.7L19.77 17.64A9.6 9.6 0 0 1 17.64 19.77L15.7 18.41A7.4 7.4 0 0 1 13.92 19.15L13.5 21.48A9.6 9.6 0 0 1 10.5 21.48L10.08 19.15A7.4 7.4 0 0 1 8.3 18.41L6.36 19.77A9.6 9.6 0 0 1 4.23 17.64L5.59 15.7A7.4 7.4 0 0 1 4.85 13.92L2.52 13.5A9.6 9.6 0 0 1 2.52 10.5L4.85 10.08A7.4 7.4 0 0 1 5.59 8.3L4.23 6.36A9.6 9.6 0 0 1 6.36 4.23L8.3 5.59A7.4 7.4 0 0 1 10.08 4.85zM9 12a3 3 0 1 0 6 0a3 3 0 1 0-6 0';
  /// The page's line icons (the start screen, the room, the dialogs and the menus), all on one 24-unit box with one stroke.
  const PATHS = {
    folder: 'M3 7.2V18a1.5 1.5 0 0 0 1.5 1.5h15A1.5 1.5 0 0 0 21 18V8.7a1.5 1.5 0 0 0-1.5-1.5h-7.8L9.5 4.6h-5A1.5 1.5 0 0 0 3 6.1z',
    file: 'M6 3.5h8l4 4v13H6zM14 3.5v4h4',
    magnet: 'M5 4h4v8a3 3 0 0 0 6 0V4h4v8a7 7 0 0 1-14 0zM5 7.5h4M15 7.5h4',
    link: 'M10 13.5a4.6 4.6 0 0 0 6.9.5l2.7-2.7a4.6 4.6 0 0 0-6.5-6.5l-1.6 1.6M14 10.5a4.6 4.6 0 0 0-6.9-.5l-2.7 2.7a4.6 4.6 0 0 0 6.5 6.5l1.6-1.6',
    grid: 'M4 4h6.5v6.5H4zM13.5 4H20v6.5h-6.5zM4 13.5h6.5V20H4zM13.5 13.5H20V20h-6.5z',
    people: 'M5.7 8.5a3.3 3.3 0 1 0 6.6 0a3.3 3.3 0 1 0-6.6 0M2.8 19.5c.3-3.4 3-5.3 6.2-5.3s5.9 1.9 6.2 5.3M15.5 5.6a3.2 3.2 0 0 1 0 5.9M18 14.7c2 .7 3.2 2.4 3.4 4.8',
    // Eight teeth round a hub (beta.67's eight strokes read as a sun). The settings' menu draws it too.
    gear: GEAR,
    search: 'M4.5 11a6.5 6.5 0 1 0 13 0a6.5 6.5 0 1 0-13 0M16 16l4.5 4.5',
    mouse: 'M12 3a6 6 0 0 0-6 6v6a6 6 0 0 0 12 0V9a6 6 0 0 0-6-6zM12 3v7M12 10h6M15 5.5v2',
    cross: 'M6 6l12 12M18 6L6 18',
    pin: 'M9 3.5h6l-.8 6 3.3 3.5H6.5l3.3-3.5zM12 13v7.5',
    list: 'M8 6h12M8 12h12M8 18h12M4 6h.1M4 12h.1M4 18h.1',
    back: 'M15 5l-7 7 7 7',
    next: 'M9 5l7 7-7 7',
    plus: 'M12 5v14M5 12h14',
    trash: 'M4 6.5h16M9 6.5V4h6v2.5M6 6.5l1 13.5h10l1-13.5',
    hidden: 'M4 4l16 16M9.5 5.8c.8-.2 1.6-.3 2.5-.3 6 0 9.5 6.5 9.5 6.5s-1.2 2.2-3.3 4M6.3 7.7C3.8 9.4 2.5 12 2.5 12S6 18.5 12 18.5c1.3 0 2.5-.3 3.6-.8',
    disk: 'M4 6h16v12H4zM4 13.5h16M17 16h.1',
    frame: 'M4 8V5.5A1.5 1.5 0 0 1 5.5 4H8M16 4h2.5A1.5 1.5 0 0 1 20 5.5V8M20 16v2.5a1.5 1.5 0 0 1-1.5 1.5H16M8 20H5.5A1.5 1.5 0 0 1 4 18.5V16M9 12a3 3 0 1 0 6 0a3 3 0 1 0-6 0',
    shape: 'M7 2.5V17h14.5M2.5 7H17v14.5',
    colour: 'M12 3.5a8.5 8.5 0 1 0 0 17zM12 3.5a8.5 8.5 0 0 1 0 17',
    full: 'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5',
    mini: 'M3.5 5h17v14h-17zM12 12.5h6v4.5h-6z',
    window: 'M3.5 5h17v14h-17zM3.5 9h17',
    external: 'M14 4h6v6M20 4l-9 9M18 14v5.5H4.5V6H10',
    audio: 'M4 9.5v5h3.5L12 18.5v-13L7.5 9.5zM15.5 9.2a4 4 0 0 1 0 5.6M18 6.8a7.5 7.5 0 0 1 0 10.4',
    subs: 'M3.5 5.5h17v13h-17zM7 11h4M13.5 11H17M7 14.8h6M15.5 14.8H17',
    tv: 'M3.5 5h17v11.5h-17zM8.5 20h7',
    repeat: 'M17 3l3.5 3.5L17 10M20 6.5H7A3.5 3.5 0 0 0 3.5 10v1M7 21l-3.5-3.5L7 14M4 17.5h13a3.5 3.5 0 0 0 3.5-3.5v-1',
    film: 'M3.5 4.5h17v15h-17zM8 4.5v15M16 4.5v15M3.5 9.5H8M3.5 14.5H8M16 9.5h4.5M16 14.5h4.5',
    keys: 'M3 6.5h18v11H3zM7 10.2h.1M11 10.2h.1M15 10.2h.1M8 14h8',
    copy: 'M9 9h11v11H9zM15 9V4H4v11h5',
    clock: 'M3.5 12a8.5 8.5 0 1 0 17 0a8.5 8.5 0 1 0-17 0M12 7v5l3.2 2',
    warn: 'M12 4L2.8 19.5h18.4zM12 10v4.5M12 17.2v.1',
    refresh: 'M19.5 12a7.5 7.5 0 1 1-2.3-5.4M19.5 4.2v4.2h-4.2',
    info: 'M3.5 12a8.5 8.5 0 1 0 17 0a8.5 8.5 0 1 0-17 0M12 11v5M12 7.8v.1',
    check: 'M4.5 12.5l5 5 10-11',
    play: '',
    heart: '',
    dots: '',
  } as const;
  export type GlyphName = keyof typeof PATHS;
</script>

<script lang="ts">
  let { name, size = 16 }: { name: GlyphName; size?: number } = $props();
</script>

<svg class="glyph" data-glyph={name} width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
  {#if name === 'play'}
    <path d="M7.5 4.5v15l12-7.5z" fill="currentColor" />
  {:else if name === 'heart'}
    <!-- Filled, and red by its own rule: the one colour in the home screen's quiet row. -->
    <path d="M12 20.7s-7.6-4.6-9.4-9.5C1.4 7.9 3.6 4.4 7.1 4.4c2 0 3.6 1.1 4.9 2.9 1.3-1.8 2.9-2.9 4.9-2.9 3.5 0 5.7 3.5 4.5 6.8-1.8 4.9-9.4 9.5-9.4 9.5z" fill="#f43f5e" />
  {:else if name === 'dots'}
    <path d="M3.2 12a1.8 1.8 0 1 0 3.6 0a1.8 1.8 0 1 0-3.6 0M10.2 12a1.8 1.8 0 1 0 3.6 0a1.8 1.8 0 1 0-3.6 0M17.2 12a1.8 1.8 0 1 0 3.6 0a1.8 1.8 0 1 0-3.6 0" fill="currentColor" />
  {:else}
    <path
      d={PATHS[name]}
      fill="none"
      stroke="currentColor"
      stroke-width="1.8"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
  {/if}
</svg>

<style>
  .glyph {
    display: block;
    flex: none;
  }
</style>
