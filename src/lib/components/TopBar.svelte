<script lang="ts">
  /// The title bar: window buttons, the centered video title, the update button,
  /// and the torrent readout that hangs below it.
  ///
  /// Two of its states used to be written as `.player.mini .topbar` and
  /// `.player.no-video .topbar::before` — an ancestor on the page's own root.
  /// Svelte scopes a selector to the component that wrote it, so neither could
  /// have reached this element from there; they arrive as props and are written
  /// on the bar itself.
  import type { Snippet } from 'svelte';
  import { BAR_TITLE_GAP, chrome } from '$lib/chrome.svelte';
  import { t } from '$lib/i18n.svelte';
  import { withKey } from '$lib/keys.svelte';
  import { faded } from '$lib/faded.svelte';
  import { IS_MAC } from '$lib/platform';
  import { notesTip, parseReleaseNotes } from '$lib/release-notes';
  import { player } from '$lib/player.svelte';
  import { backToStart } from '$lib/start-screen.svelte';
  import { sync } from '$lib/sync/apply.svelte';
  import { formatCode } from '$lib/sync/protocol';
  import { wire, type RoomEvent } from '$lib/sync/wire.svelte';
  import type { TorrentStatus } from '$lib/torrent.svelte';
  import type { Waiting } from '$lib/updater.svelte';
  import { openPost, titlebarEntry } from '$lib/announce.svelte';
  import { foldAnnouncement } from '$lib/announce/fit';
  import TitlebarButton from '$lib/components/announce/TitlebarButton.svelte';

  interface Props {
    idle: boolean;
    mini: boolean;
    /// No file open, so the scrim has nothing to darken.
    noVideo: boolean;
    fullscreen: boolean;
    /// How much room the centered title may take before it would run into the
    /// window buttons — measured by the page, which owns both ends.
    barSide: number;
    barTitleText: string;
    titleSlide: string;
    brandEl: HTMLElement | null;
    chromeEl: HTMLElement | null;
    /// `body` is the release's notes from `latest.json`, shown as the button's
    /// tooltip; absent for a release published before they existed.
    updateAvail: Waiting | null;
    updatePct: number | null;
    torrentChip: TorrentStatus | null;
    torrentLabel: string | null;
    onTitlebarMouseDown: (e: MouseEvent) => void;
    onInstallUpdate: () => void;
    onMinimize: () => void;
    onClose: () => void;
    onToggleFullscreen: () => void;
    onExitFullscreen: () => void;
    onBarHover: (over: boolean) => void;
    /// Raise the room panel. The chip is the only thing that names the room, so
    /// it is also where you press to see who is in it.
    onOpenRoom: () => void;
    /// Hold the chrome up while the pointer is on the chip — the same thing the
    /// bar itself reports, and needed for the same reason now that this is a
    /// control: a button that fades out under a resting cursor cannot be
    /// pressed.
    onChipHover: (over: boolean) => void;
  }

  let {
    idle,
    mini,
    noVideo,
    fullscreen,
    barSide,
    barTitleText,
    titleSlide,
    brandEl = $bindable(),
    chromeEl = $bindable(),
    updateAvail,
    updatePct,
    torrentChip,
    torrentLabel,
    onTitlebarMouseDown,
    onInstallUpdate,
    onMinimize,
    onClose,
    onToggleFullscreen,
    onExitFullscreen,
    onBarHover,
    onOpenRoom,
    onChipHover,
  }: Props = $props();

  /// What the waiting release changed, on hover: the summary and the headlines
  /// (see release-notes.ts). No notes, no tip — the label already says which
  /// version it is.
  const updateTip = $derived.by(() => {
    if (!updateAvail) return undefined;
    const notes = parseReleaseNotes(updateAvail.body);
    if (!notes) return undefined;
    return notesTip(t('bar.update_notes', { version: updateAvail.version }), notes, (n) => t('bar.update_more', { n }));
  });

  // ---- the announcement ----

  /// The entry the title bar announces, if any (announce.svelte.ts decides,
  /// from the feed and from what the player is doing).
  const annEntry = $derived(titlebarEntry());
  let annFull = $state(0);
  let annDrawn = $state(0);
  let titleEl = $state<HTMLElement | null>(null);
  let titleWidth = $state(0);
  let winWidth = $state(0);
  let brandWidth = $state(0);
  let chromeWidth = $state(0);

  /// The title's own width, unclipped, and the clusters around it — measured
  /// rather than estimated, because a translation or an update button changes
  /// all of them. See announce/fit.ts for the rule.
  $effect(() => {
    const els = [titleEl, brandEl, chromeEl].filter((e): e is HTMLElement => !!e);
    const measure = () => {
      titleWidth = barTitleText ? (titleEl?.scrollWidth ?? 0) : 0;
      brandWidth = brandEl?.getBoundingClientRect().width ?? 0;
      chromeWidth = chromeEl?.getBoundingClientRect().width ?? 0;
      winWidth = window.innerWidth;
    };
    void barTitleText;
    measure();
    const ro = new ResizeObserver(measure);
    for (const el of els) ro.observe(el);
    window.addEventListener('resize', measure);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', measure);
    };
  });

  const annFolded = $derived(
    !!annEntry &&
      foldAnnouncement({
        window: winWidth,
        brand: brandWidth,
        chrome: chromeWidth,
        drawn: annDrawn,
        full: annFull,
        title: titleWidth,
        gap: BAR_TITLE_GAP,
      }),
  );

  // ---- the room indicator ----

  /// How long an arrival or a departure stays on the chip before it goes back
  /// to the roster. Long enough to read at a glance while a film is playing,
  /// short enough not to hide who is in the room.
  const EVENT_MS = 4500;
  /// Names shown before the rest become "+N". Four fits the chip's width at the
  /// lengths people actually type; the panel lists everybody.
  const ROSTER_MAX = 4;

  let shownEvent = $state<RoomEvent | null>(null);

  $effect(() => {
    const next = wire.event;
    if (!next) return;
    shownEvent = next;
    const timer = setTimeout(() => {
      // Only if it is still the one being shown: a second arrival replaces it,
      // and clearing then would take the newer notification away early.
      if (shownEvent === next) shownEvent = null;
    }, EVENT_MS);
    return () => clearTimeout(timer);
  });

  const roster = $derived(wire.members.slice(0, ROSTER_MAX));

  /// The chip stays up through the idle fade for anything the viewer needs to
  /// see without touching the keyboard — which is precisely when a room goes
  /// quiet, somebody leaves, or a torrent runs dry.
  const alert = $derived(
    wire.reconnecting || wire.waiting.length > 0 || sync.opening || sync.failed || shownEvent !== null,
  );

  /// Off the page once faded, not only transparent — `faded` says why.
  const barGone = faded(() => idle);
  const torGone = faded(() => idle && !player.stalled);
  const roomGone = faded(() => idle && !alert);

  function eventText(e: RoomEvent): string {
    const name = e.name || t('sync.anon');
    if (e.kind === 'joined') return t('sync.ev_joined', { name });
    if (e.kind === 'left') return t('sync.ev_left', { name });
    if (e.kind === 'away') return t('sync.ev_away', { name });
    if (e.kind === 'late') return t('sync.ev_late', { name });
    // A new host, said whichever way it happened — and to the one who got it,
    // in the second person: the room's rules are theirs from now on.
    if (e.left !== undefined) {
      const left = e.left || t('sync.anon');
      return e.me ? t('sync.ev_host_left_you', { left }) : t('sync.ev_host_left', { left, name });
    }
    return e.me ? t('sync.ev_host_you') : t('sync.ev_host', { name });
  }
</script>

{#snippet brandMark()}
  <!-- With a file open the mark is the way home: the start screen was reachable
       only from the context menu and the File menu. Without one it stays inert,
       so pressing it keeps dragging the window as the rest of the bar does. -->
  {#if player.hasFile}
    <button
      class="home"
      data-tip={withKey(t('ctx.back_to_start'), 'back_to_start')}
      aria-label={t('ctx.back_to_start')}
      onclick={() => void backToStart()}
    >{@render brandGlyphs()}</button>
  {:else}
    {@render brandGlyphs()}
  {/if}
{/snippet}

{#snippet brandGlyphs()}
  <svg class="logo" viewBox="0 0 24 24"><path fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" d="M3.2 7.6V5.9c0-1.5 1.2-2.7 2.7-2.7h1.7M16.4 3.2h1.7c1.5 0 2.7 1.2 2.7 2.7v1.7M20.8 16.4v1.7c0 1.5-1.2 2.7-2.7 2.7h-1.7M7.6 20.8H5.9c-1.5 0-2.7-1.2-2.7-2.7v-1.7"/><path fill="#e8e8ec" stroke="#e8e8ec" stroke-width="1.6" stroke-linejoin="round" d="M10 9v6l5.4-3z"/></svg>
  <span class="appname">Frame Player</span>
{/snippet}

<div
  class="topbar"
  bind:offsetHeight={chrome.topBarPx}
  class:hidden={idle}
  class:gone={barGone.on}
  class:mini
  class:no-video={noVideo}
  style="--bar-side: {barSide}px"
  data-tauri-drag-region={IS_MAC || undefined}
  role="presentation"
  onmousedown={onTitlebarMouseDown}
  onmouseenter={() => (onBarHover(true))}
  onmouseleave={() => (onBarHover(false))}
  onclick={(e) => e.stopPropagation()}
  ondblclick={(e) => e.stopPropagation()}
>
  {#if !IS_MAC}
    <div class="brand" bind:this={brandEl}>{@render brandMark()}</div>
  {/if}
  <div class="titlecenter">
    <span
      class="title"
      bind:this={titleEl}
      class:slide-out-next={titleSlide === 'out-next'}
      class:slide-out-prev={titleSlide === 'out-prev'}
      class:slide-prep-next={titleSlide === 'prep-next'}
      class:slide-prep-prev={titleSlide === 'prep-prev'}>{barTitleText}</span>
  </div>
  <div class="chrome" bind:this={chromeEl}>
  {#if annEntry}
    <TitlebarButton
      entry={annEntry}
      folded={annFolded}
      bind:fullWidth={annFull}
      bind:drawnWidth={annDrawn}
      onopen={() => openPost(annEntry)}
    />
  {/if}
  {#if updateAvail}
    <button
      class="updbtn"
      data-tip={updatePct === null ? updateTip : undefined}
      data-tip-below
      class:progressing={updatePct !== null}
      style="--pct: {updatePct ?? 0}%"
      onclick={onInstallUpdate}
      disabled={updatePct !== null}
    >
      {updatePct === null
        ? t('bar.update', { version: updateAvail.version })
        : t('bar.downloading', { percent: updatePct })}
    </button>
  {/if}
  <!-- macOS: minimize/close/fullscreen are the system traffic lights on the
       left, and fullscreen is left with the OSC button (bottom right), Esc or
       F — there are no title-bar buttons of our own there at all. -->
  {#if !IS_MAC}
    <div class="winbtns">
      <button class="winbtn" data-tip={t('bar.minimize')} aria-label={t('bar.minimize')} onclick={onMinimize}>
        <svg viewBox="0 0 10 10"><path stroke="currentColor" d="M0 5h10"/></svg>
      </button>
      {#if fullscreen}
        <button class="winbtn fsx" data-tip={t('bar.fullscreen_exit_esc')} aria-label={t('bar.fullscreen_exit_esc')} onclick={() => onExitFullscreen()}>
          <svg viewBox="0 0 24 24"><path fill="currentColor" d="M5 16h3v3h2v-5H5v2zm3-8H5v2h5V5H8v3zm6 11h2v-3h3v-2h-5v5zm2-11V5h-2v5h5V8h-3z"/></svg>
        </button>
      {:else}
        <button class="winbtn fsx" data-tip={withKey(t('bar.fullscreen'), 'fullscreen')} aria-label={t('bar.fullscreen')} onclick={() => onToggleFullscreen()}>
          <svg viewBox="0 0 24 24"><path fill="currentColor" d="M7 14H5v5h5v-2H7v-3zm-2-4h2V7h3V5H5v5zm12 7h-3v2h5v-5h-2v3zM14 5v2h3v3h2V5h-5z"/></svg>
        </button>
      {/if}
      <button class="winbtn close" data-tip={t('bar.close')} aria-label={t('bar.close')} onclick={onClose}>
        <svg viewBox="0 0 10 10"><path stroke="currentColor" d="M0 0l10 10M10 0L0 10"/></svg>
      </button>
    </div>
  {/if}
  {#if IS_MAC}
    <div class="brand brand-right">{@render brandMark()}</div>
  {/if}
  </div>
</div>

<!-- Live torrent readout, and it closes a real gap rather than decorating:
     `opening` is cleared on `file-loaded`, so a torrent that runs out of
     pieces *mid-playback* used to freeze the picture with nothing on screen
     to say why. Deliberately OUTSIDE `.topbar` — like the skip button and for
     the same reason, it has to survive the UI going idle, which is exactly
     when a stall happens. It follows the chrome the rest of the time, so the
     picture stays clean while the swarm is keeping up.

     Top-right, because top-left is where `.osd` appears — the popup for every
     volume change and seek — and it would cover this outright. -->
{#if torrentChip}
  <div
    class="torchip afloat"
    class:hidden={idle && !player.stalled}
    class:gone={torGone.on}
    class:waiting={player.stalled}
  >
    <div class="torchip-line">
      <svg class="torchip-icon" viewBox="0 0 16 16" aria-hidden="true">
        <path
          d="M8 2.5v8m0 0L4.8 7.3M8 10.5l3.2-3.2M3 13.5h10"
          fill="none"
          stroke="currentColor"
          stroke-width="1.6"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
      </svg>
      <!-- The same sentence the loading overlay uses, not a second copy of
           the logic: it already separates "no peers at all" from "connecting"
           from a rate, and those distinctions are worth exactly as much here.
           Stalling outranks it, because that is what the viewer is looking
           at the chip to find out. -->
      <span>{player.stalled ? t('load.stalled') : (torrentLabel ?? '')}</span>
    </div>
    {#if torrentChip.file_size > 0}
      <div class="torchip-bar">
        <span style="width: {(torrentChip.file_done / torrentChip.file_size) * 100}%"></span>
      </div>
    {/if}
  </div>
{/if}

<!-- Watching together, and the one thing about it that must survive the UI
     going idle: whether the room is waiting for somebody. That is exactly when
     it happens — a torrent runs out of pieces while nobody is touching the
     keyboard — and it is the difference between "the film stopped" and "the
     film is waiting for Anna". Outside `.topbar` for the same reason the
     torrent readout and the skip button are.

     Stacked below the torrent chip rather than beside it: both are top-right
     (top-left is where `.osd` appears, and it would cover either outright), and
     when a torrent is feeding a shared room both are legitimately up. -->
<!-- `present`, not `on`: while the connection is being re-established the
     room is still the viewer's, and the chip says so rather than vanishing. -->
{#if wire.present}
  <!-- A control, unlike the torrent readout beside it, and that is a deliberate
       exception to the rule those two share. The rule is that a *readout* over
       the video must not eat clicks — the top bar's gradient taught it once, and
       what it looks like is the player ignoring you. A button is the opposite
       case: this is the only thing on screen that names the room, so it is also
       the obvious thing to press to see who is in it.

       What the rule still costs is the faded state. While idle this is at zero
       opacity and would otherwise be an invisible button swallowing a click on
       the picture, so `pointer-events` goes with the opacity. -->
  <button
    class="roomchip afloat"
    class:below={!!torrentChip}
    class:hidden={idle && !alert}
    class:gone={roomGone.on}
    class:waiting={alert}
    data-tip={t('sync.chip_tip')}
    aria-label={t('sync.chip_tip')}
    onclick={onOpenRoom}
    onmouseenter={() => onChipHover(true)}
    onmouseleave={() => onChipHover(false)}
  >
    <div class="roomchip-line">
      <svg class="roomchip-icon" viewBox="0 0 16 16" aria-hidden="true">
        <path
          d="M6 7.2a2 2 0 1 0 0-4 2 2 0 0 0 0 4Zm5.2.6a1.6 1.6 0 1 0 0-3.2 1.6 1.6 0 0 0 0 3.2ZM1.8 13c0-2.1 1.9-3.4 4.2-3.4S10.2 10.9 10.2 13m1.2-3.2c1.7.2 3 1.2 3 2.9"
          fill="none"
          stroke="currentColor"
          stroke-width="1.4"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
      </svg>
      <span class="roomchip-code">{formatCode(wire.room)}</span>
    </div>

    <!-- One line under the code, and what it says is whichever of three things
         matters most right now: something the room is waiting for, something
         that just happened to its membership, or — the ordinary case — who is
         here. They are ranked rather than stacked, because a chip that grows a
         line reflows the corner of the picture. -->
    <div class="roomchip-line roomchip-second">
      {#if wire.reconnecting}
        <span>{t('sync.reconnecting')}</span>
      {:else if sync.failed}
        <span>{t('sync.open_failed')}</span>
      {:else if sync.opening}
        <span>{t('sync.opening')}</span>
      {:else if sync.holdingUp}
        <span>{t('sync.waiting_you')}</span>
      {:else if wire.waiting.length === 1}
        <span>{t('sync.waiting_one', { name: wire.waitingFor[0]?.name || t('sync.anon') })}</span>
      {:else if wire.waiting.length > 1}
        <span>{t('sync.waiting_many', { count: wire.waiting.length })}</span>
      {:else if shownEvent}
        <span class="roomchip-event">{eventText(shownEvent)}</span>
      {:else}
        <!-- The roster. A dot per member: whether they are ready to be played
             to — and dimmed for somebody whose connection dropped and who is
             on their way back (`away`). -->
        {#each roster as member (member.id)}
          <span class="roomchip-who" class:me={member.id === wire.me}>
            <i class="roomchip-dot" class:loading={!member.ready} class:away={member.away}></i>
            {member.id === wire.me ? t('sync.you') : member.name || t('sync.anon')}
          </span>
        {/each}
        {#if wire.members.length > roster.length}
          <span class="roomchip-who">{t('sync.more', { count: wire.members.length - roster.length })}</span>
        {/if}
      {/if}
    </div>
  </button>
{/if}

<style>
  .topbar {
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    /* Three layers: brand on the left, video title centered, window buttons in
       the corner. The height is exactly the 48px of content, and that is the
       HIT AREA: the gradient tail lives in ::before, which catches no events.
       The bar used to occupy all 76px and swallowed clicks in the bottom 28px
       (nothing but a faint shadow there) — to the user that looked like
       clicking the video and the player ignoring it. The children
       (.brand/.titlecenter/.chrome) are absolutely positioned within 48px
       anyway, so they do not depend on the bar's height. */
    height: 48px;
    /* `--chrome-fade` is the page's, set while the window moves under the
       bars: there they have to be gone before the next frame, not in a
       quarter of a second. */
    transition: opacity var(--chrome-fade, 0.25s) ease;
  }

  .topbar::before {
    content: '';
    position: absolute;
    left: 0;
    right: 0;
    top: 0;
    height: 76px;
    background: linear-gradient(to bottom, rgba(0, 0, 0, 0.6), transparent);
    pointer-events: none;
  }

  .brand {
    position: absolute;
    top: 0;
    left: 18px;
    height: 48px;
    display: flex;
    align-items: center;
    gap: 8px;
    pointer-events: none;
  }

  /* macOS: the window buttons are the system ones on the left, so the brand
     moves to the right corner and flips: caption first, then the mark. */
  .brand.brand-right {
    position: static;
    height: auto;
    flex-direction: row-reverse;
    padding-right: 18px;
  }

  /* Only the mark and the name take the pointer; the rest of `.brand` lets a
     press through to the bar, which drags the window. */
  .brand .home {
    display: flex;
    flex-direction: inherit;
    align-items: center;
    gap: 8px;
    padding: 0;
    border: 0;
    background: none;
    color: inherit;
    pointer-events: auto;
  }

  .brand .home:hover .appname {
    color: #fff;
  }

  .brand .logo {
    width: 18px;
    height: 18px;
    color: #818cf8;
    filter: var(--ui-shadow-drop);
  }

  .brand .appname {
    /* The same color as the video title: the muted #b9b9c3 read as
       semi-transparent and disappeared on a bright frame. */
    color: #e8e8ec;
    font-size: 13px;
    font-weight: 500;
    letter-spacing: 0.02em;
    text-shadow: var(--ui-shadow);
    /* One word as far as layout goes. Its box is shrink-to-fit (`.chrome` is
       absolute with only `right`), and a width measured against the wrong font
       is kept after the right one arrives — see +layout.ts. */
    white-space: nowrap;
  }

  .titlecenter {
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    height: 48px;
    display: flex;
    align-items: center;
    justify-content: center;
    pointer-events: none;
  }

  .topbar.hidden {
    opacity: 0;
    pointer-events: none;
  }

  /* Faded out and taken off the page: a transparent layer is still painted,
     and the title and the chips under it change while it is. See `faded`. */
  .topbar.gone,
  .torchip.gone,
  .roomchip.gone {
    visibility: hidden;
  }

  /* **Right**, and that is not a preference: `.osd` — the popup every volume
     change, seek and speed change raises — is `top: 60px; left: 20px`, which is
     within two pixels of where this sat. A status readout that the next volume
     nudge covers completely is worse than no readout, because it is there right
     up until the moment you look. Nothing else occupies this corner: the window
     buttons and the macOS logo end at the bar's 48px, and the skip button is
     bottom-right.

     Never interactive — it reports, it does not offer anything, and a readout
     that eats clicks over video is the gotcha the top bar's own gradient
     already taught once. */
  .torchip {
    position: absolute;
    top: 58px;
    /* The window's edge line — see `.controls` in Controls.svelte. */
    right: 20px;
    display: flex;
    flex-direction: column;
    gap: 5px;
    /* Outer, like every size here: 148 of content plus 22 of padding and 2 of
       border. Wide enough that the rate and the peer count changing width does
       not make the chip breathe. */
    min-width: 172px;
    padding: 7px 11px 8px;
    border: 1px solid rgba(255, 255, 255, 0.1);
    border-radius: 9px;
    background: rgba(16, 16, 22, 0.82);
    box-shadow: 0 2px 10px rgba(0, 0, 0, 0.4);
    color: #d6d6de;
    font-size: 11.5px;
    font-variant-numeric: tabular-nums;
    pointer-events: none;
    transition: opacity 0.25s ease;
  }

  .torchip.hidden {
    opacity: 0;
  }

  /* Stalled is the one state that stays up through idle, so it says so in more
     than words: the accent is what the rest of the UI uses for "this is the
     thing to look at". */
  .torchip.waiting {
    color: #e8e8ec;
    border-color: rgba(129, 140, 248, 0.45);
  }

  .torchip-line {
    display: flex;
    align-items: center;
    gap: 7px;
    white-space: nowrap;
  }

  .torchip-icon {
    /* An SVG has no border, so the box-sizing reset is a no-op here — but
       `flex: none` still matters, or a long label squashes the arrow into an
       oval. */
    flex: none;
    width: 12px;
    height: 12px;
    color: #8f8f9c;
  }

  .torchip.waiting .torchip-icon {
    color: #818cf8;
    /* The arrow stops meaning "downloading" when nothing is arriving. */
    animation: torchip-pulse 1.4s ease-in-out infinite;
  }

  .torchip-bar {
    height: 2px;
    border-radius: 1px;
    background: rgba(255, 255, 255, 0.14);
    overflow: hidden;
  }

  .torchip-bar span {
    display: block;
    height: 100%;
    border-radius: 1px;
    /* White, not the accent: this reports a value rather than offering one —
       the same reason `.seekfill` is white. */
    background: rgba(255, 255, 255, 0.75);
    transition: width 0.3s ease;
  }

  /* Same box as `.torchip` and deliberately so — two readouts in one corner
     that did not match would read as two unrelated bugs. Only the position and
     the "why it stays up" rule differ. */
  .roomchip {
    position: absolute;
    top: 58px;
    right: 20px;
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 5px;
    padding: 7px 11px 8px;
    text-align: left;
    cursor: pointer;
    border: 1px solid rgba(255, 255, 255, 0.1);
    border-radius: 9px;
    background: rgba(16, 16, 22, 0.82);
    box-shadow: 0 2px 10px rgba(0, 0, 0, 0.4);
    color: #d6d6de;
    font-size: 11.5px;
    transition:
      opacity 0.25s ease,
      background 0.15s ease,
      border-color 0.15s ease;
  }

  .roomchip:hover {
    background: rgba(26, 26, 34, 0.94);
    border-color: rgba(255, 255, 255, 0.2);
  }

  /* The torrent chip's own height plus the gap between them. A fixed number
     rather than a flex column, because the two are siblings of the page root
     and only one of them is ever conditional on the other. */
  .roomchip.below {
    top: 106px;
  }

  /* The opacity and the hit area move together: a button at zero opacity is an
     invisible thing swallowing clicks on the picture, which is the readout
     gotcha wearing the other hat. */
  .roomchip.hidden {
    opacity: 0;
    pointer-events: none;
  }

  /* Waiting is the state that outlives idle, and it says so in more than words:
     the accent is what the rest of the player uses for "look here". */
  .roomchip.waiting {
    color: #e8e8ec;
    border-color: rgba(129, 140, 248, 0.45);
  }

  .roomchip-line {
    display: flex;
    align-items: center;
    gap: 7px;
    white-space: nowrap;
  }

  .roomchip-icon {
    flex: none;
    width: 13px;
    height: 13px;
    color: #8f8f9c;
  }

  .roomchip-code {
    font-family: ui-monospace, 'SF Mono', Menlo, Consolas, monospace;
    letter-spacing: 0.08em;
    color: #e8e8ec;
  }

  /* The roster wraps rather than overflowing: names are whatever people type,
     and a chip that grows sideways would run off the window before it ran out
     of names. `column-gap` larger than `row-gap` keeps a wrapped second line
     reading as the same group. */
  .roomchip-second {
    flex-wrap: wrap;
    row-gap: 3px;
    column-gap: 10px;
    max-width: 240px;
    white-space: normal;
    color: #9a9aa6;
  }

  .roomchip-who {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    /* One long name must not push the others out of the chip. */
    max-width: 110px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .roomchip-who.me {
    color: #d6d6de;
  }

  /* Not "online": everybody in the list is connected, because the relay drops a
     member the moment their socket goes. Green is ready to be played to, the
     accent is still opening or buffering — which is the one thing about another
     viewer that changes what happens on this screen. */
  .roomchip-dot {
    flex: none;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: #5ad18f;
  }

  .roomchip-dot.away {
    opacity: 0.35;
  }

  .roomchip-dot.loading {
    background: #818cf8;
    animation: torchip-pulse 1.4s ease-in-out infinite;
  }

  .roomchip-event {
    color: #e8e8ec;
  }

  .roomchip.waiting .roomchip-icon {
    color: #818cf8;
    animation: torchip-pulse 1.4s ease-in-out infinite;
  }

  /* With no video the gradient is pointless — there is nothing to darken. It
     has to be targeted through ::before, because `.topbar` itself has no
     background (see the note on the scrim above).

     This used to read `.player.no-video .topbar::before`, with the state on the
     player root. That cannot survive the bar becoming a component — Svelte
     scopes the selector, and `.player` belongs to the page — so the mode comes
     down as a prop and is written on the bar's own element. */
  .topbar.no-video::before {
    background: none;
  }

  .topbar .title {
    transition:
      opacity 0.25s ease,
      transform 0.25s ease;
  }

  /* Slide: "next" sends the old title left and brings the new one in from the
     right; "prev" is mirrored */
  .topbar .title.slide-out-next {
    opacity: 0;
    transform: translateX(-28px);
  }

  .topbar .title.slide-out-prev {
    opacity: 0;
    transform: translateX(28px);
  }

  .topbar .title.slide-prep-next {
    opacity: 0;
    transform: translateX(28px);
    transition: none;
  }

  .topbar .title.slide-prep-prev {
    opacity: 0;
    transform: translateX(-28px);
    transition: none;
  }

  .topbar .title {
    /* Bounded by what is actually free: the window minus the wider of the two
       side clusters on BOTH sides (the title is centered in the window, so the
       reservation has to be symmetric), minus a gap so it never arrives flush
       against the logo. `--bar-side` is measured in JS and already carries that
       gap — see the comment there for why a constant does not survive an update
       button or a translation. A calc() that goes negative is clamped to 0, so
       a window too narrow for both clusters hides the title rather than
       dropping the bound and letting it overlap them. */
    max-width: min(46vw, calc(100vw - 2 * var(--bar-side, 0px)));
    color: #e8e8ec;
    font-size: 13px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    /* overflow: hidden is needed for the ellipsis, but it also clipped the
       shadow at the ends of the line. Vertical padding gives it room inside the
       block; the element is centered vertically by flex, so the text does not
       shift. */
    padding: 8px 0;
    text-shadow: var(--ui-shadow);
  }

  .chrome {
    position: absolute;
    top: 0;
    right: 0;
    height: 48px;
    display: flex;
    align-items: center;
  }

  /* Full-height title-bar buttons (Spotify style) */
  .winbtns {
    display: flex;
    height: 100%;
  }

  /* Fills as the download lands. The percentage is in the label already; the
     fill is what makes it readable at a glance on a bar the eye passes over. */
  .updbtn.progressing {
    background-image: linear-gradient(rgba(255, 255, 255, 0.28), rgba(255, 255, 255, 0.28));
    background-repeat: no-repeat;
    background-size: var(--pct, 0%) 100%;
    transition: background-size 0.25s linear;
  }

  .updbtn {
    align-self: center;
    margin-right: 8px;
    background: #6366f1;
    color: #ffffff;
    border: none;
    border-radius: 999px;
    padding: 4px 12px;
    font-size: 12px;
    font-weight: 500;
    letter-spacing: 0.02em;
    cursor: pointer;
    white-space: nowrap;
  }

  .updbtn:hover:not(:disabled) {
    background: #818cf8;
  }

  .updbtn:disabled {
    opacity: 0.75;
    cursor: default;
  }

  .winbtn {
    /* a square gives equal gaps around the icon on every side */
    width: 48px;
    height: 100%;
    display: grid;
    place-items: center;
    background: transparent;
    border: none;
    color: #d6d6de;
    padding: 0;
  }

  .winbtn svg {
    width: 10px;
    height: 10px;
    /* The same shadow as the logo and the titles: the glyphs sit directly over
       the frame, and without it the light gray lines are lost on bright video.
       drop-shadow rather than text-shadow — the shadow must follow the shape's
       outline, not the element's rectangle. */
    filter: var(--ui-shadow-drop);
  }

  /* On hover the button gets a background of its own, which provides the
     contrast — a shadow on top of it only muddies the glyph (especially on the
     red close button). */
  .winbtn:hover svg {
    filter: none;
  }

  /* The enter/exit fullscreen glyphs fill ~60% of their viewBox — compensate
     with size so they match their neighbours optically */
  .winbtn.fsx svg {
    width: 17px;
    height: 17px;
  }

  .winbtn:hover {
    background: rgba(255, 255, 255, 0.12);
    color: #fff;
  }

  .winbtn.close:hover {
    background: #c42b1c;
    color: #fff;
  }

  /* Mini: a 420px window is mostly picture, so the chrome has to earn its
     pixels. The title bar goes entirely (its own drag region goes with it, but
     an always-on-top window in a corner is moved by dragging the video, which
     already works), the bar keeps play/pause and the seek row, and everything
     that belongs to a full-sized session — clusters of toggles, menus,
     timecodes — stands down. Nothing is hidden that cannot be reached another
     way: the context menu is untouched. */
  .topbar.mini {
    display: none;
  }
  @keyframes torchip-pulse {
    0%, 100% { opacity: 0.35; }
    50% { opacity: 1; }
  }
</style>
