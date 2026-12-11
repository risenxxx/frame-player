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
  import AppMark from './AppMark.svelte';
  import Parts from './Parts.svelte';
  import { APP_NAME } from '$lib/app-name';
  import { chrome } from '$lib/chrome.svelte';
  import { borderHeight } from '$lib/dom';
  import { hdrPicture } from '$lib/hdr-picture.svelte';
  import { t } from '$lib/i18n.svelte';
  import { chipPulse } from '$lib/loop';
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
  import type { StallReadout } from '$lib/buffering-readout';
  import { fmtSpeed } from '$lib/units';
  import type { Waiting } from '$lib/updater.svelte';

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
    /// `body` is the release's notes from the update feed, shown as the button's
    /// tooltip; absent for a release packed without them.
    updateAvail: Waiting | null;
    updatePct: number | null;
    /// The download is in and being prepared: no percent, a label of its own.
    updatePreparing: boolean;
    /// Downloaded: the button restarts the player into it.
    updateReady: boolean;
    torrentChip: TorrentStatus | null;
    torrentLabel: string | readonly string[] | null;
    /// A stream stopped mid-film to refill its cache (`opening.streamStall`).
    streamStall: StallReadout | null;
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
    /// The panel is up: it stands where the chip is and says all of it.
    roomOpen: boolean;
    /// Hold the chrome up while the pointer is on the chip — the same thing the
    /// bar itself reports, and needed for the same reason now that this is a
    /// control: a button that fades out under a resting cursor cannot be
    /// pressed.
    onChipHover: (over: boolean) => void;
    /// The announcement's button (announce.svelte.ts), beside the update button; null: none.
    /// `folded`: the mark alone, the film's title comes first. `accent`: the feed's emphasis,
    /// answered with a filled button in the accent; otherwise a neutral fill.
    news?: { label: string; tag: string | null; tip: string; accent: boolean; folded: boolean; onclick: () => void } | null;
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
    updatePreparing,
    updateReady,
    torrentChip,
    torrentLabel,
    streamStall,
    onTitlebarMouseDown,
    onInstallUpdate,
    onMinimize,
    onClose,
    onToggleFullscreen,
    onExitFullscreen,
    onBarHover,
    news = null,
    onOpenRoom,
    roomOpen,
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

  /// The connection to the room went and is being got back: the chip stays, and says so — from the
  /// moment the socket goes (or the watchdog gives up on it), not half a minute later.
  const roomLost = $derived(wire.phase === 'connecting' && wire.room !== '');

  /// The chip stays up through the idle fade for anything the viewer needs to
  /// see without touching the keyboard — which is precisely when a room goes
  /// quiet, somebody leaves, or a torrent runs dry.
  const alert = $derived(
    roomLost || wire.waiting.length > 0 || sync.opening || sync.failed || sync.asking || shownEvent !== null,
  );

  /// Off the page once faded, not only transparent — `faded` says why.
  const barGone = faded(() => idle);
  const torGone = faded(() => idle && !player.stalled);
  const roomGone = faded(() => idle && !alert);

  function eventText(e: RoomEvent): string {
    const name = e.name || t('sync.anon');
    if (e.kind === 'joined') return t('sync.ev_joined', { name });
    if (e.kind === 'left') {
      if (e.me) return t('sync.ev_left_host_you', { name });
      if (e.host !== undefined) return t('sync.ev_left_host', { name, host: e.host || t('sync.anon') });
      return t('sync.ev_left', { name });
    }
    if (e.kind === 'late') return t('sync.ev_late', { name });
    if (e.kind === 'away') return t('sync.ev_away', { name });
    if (e.kind === 'restored') return t('sync.ev_restored');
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
  <AppMark class="logo" bright />
  <span class="appname">{APP_NAME}</span>
{/snippet}

<div
  class="topbar"
  {@attach borderHeight((px) => (chrome.topBarPx = px))}
  class:hidden={idle}
  class:gone={barGone.on}
  class:mini
  style="--bar-side: {barSide}px"
  data-drag-region={IS_MAC || undefined}
  role="presentation"
  onmousedown={onTitlebarMouseDown}
  onmouseenter={() => (onBarHover(true))}
  onmouseleave={() => (onBarHover(false))}
  onclick={(e) => e.stopPropagation()}
  ondblclick={(e) => e.stopPropagation()}
>
  {#if !noVideo}
    <div class="topscrim" class:hdr={hdrPicture.on} aria-hidden="true"></div>
  {/if}
  {#if !IS_MAC}
    <div class="brand" bind:this={brandEl}>{@render brandMark()}</div>
  {/if}
  <div class="titlecenter">
    <span
      class="title"
      class:slide-out-next={titleSlide === 'out-next'}
      class:slide-out-prev={titleSlide === 'out-prev'}
      class:slide-prep-next={titleSlide === 'prep-next'}
      class:slide-prep-prev={titleSlide === 'prep-prev'}>{barTitleText}</span>
  </div>
  <div class="chrome" bind:this={chromeEl}>
  {#if news}
    <button
      class="newsbtn"
      class:accent={news.accent}
      class:folded={news.folded}
      data-tip={news.folded ? `${news.label}: ${news.tip}` : news.tip}
      data-tip-below
      aria-label={news.label}
      onclick={news.onclick}
    >
      <AppMark class="newsbtn-mark" />
      {#if !news.folded}
        <span>{news.label}</span>
        {#if news.tag}<span class="newsbtn-tag">{news.tag}</span>{/if}
      {/if}
    </button>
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
      {updatePreparing
        ? t('bar.update_preparing')
        : updatePct !== null
        ? t('bar.downloading', { percent: updatePct })
        : updateReady
          ? t('bar.update_restart')
          : t('bar.update', { version: updateAvail.version })}
    </button>
  {/if}
  <!-- macOS: minimize/close/fullscreen are the system traffic lights on the
       left, and fullscreen is left with the OSC button (bottom right), Esc or
       F — there are no title-bar buttons of our own there at all. -->
  {#if !IS_MAC}
    <div class="winbtns">
      <!-- The minimise line on a whole pixel row (5 to 6) at 100 %: at y=5 it straddled two rows at half
           strength, 2:1 over a white picture with its outline bleeding into both. -->
      <button class="winbtn" data-tip={t('bar.minimize')} aria-label={t('bar.minimize')} onclick={onMinimize}>
        <svg viewBox="0 0 10 10"><path class="halo" d="M0 5.5h10"/><path stroke="currentColor" d="M0 5.5h10"/></svg>
      </button>
      {#if fullscreen}
        <button class="winbtn fsx" data-tip={t('bar.fullscreen_exit_esc')} aria-label={t('bar.fullscreen_exit_esc')} onclick={() => onExitFullscreen()}>
          <svg viewBox="0 0 24 24"><path class="halo" d="M5 16h3v3h2v-5H5v2zm3-8H5v2h5V5H8v3zm6 11h2v-3h3v-2h-5v5zm2-11V5h-2v5h5V8h-3z"/><path fill="currentColor" d="M5 16h3v3h2v-5H5v2zm3-8H5v2h5V5H8v3zm6 11h2v-3h3v-2h-5v5zm2-11V5h-2v5h5V8h-3z"/></svg>
        </button>
      {:else}
        <button class="winbtn fsx" data-tip={withKey(t('bar.fullscreen'), 'fullscreen')} aria-label={t('bar.fullscreen')} onclick={() => onToggleFullscreen()}>
          <svg viewBox="0 0 24 24"><path class="halo" d="M7 14H5v5h5v-2H7v-3zm-2-4h2V7h3V5H5v5zm12 7h-3v2h5v-5h-2v3zM14 5v2h3v3h2V5h-5z"/><path fill="currentColor" d="M7 14H5v5h5v-2H7v-3zm-2-4h2V7h3V5H5v5zm12 7h-3v2h5v-5h-2v3zM14 5v2h3v3h2V5h-5z"/></svg>
        </button>
      {/if}
      <button class="winbtn close" data-tip={t('bar.close')} aria-label={t('bar.close')} onclick={onClose}>
        <svg viewBox="0 0 10 10"><path class="halo" d="M0 0l10 10M10 0L0 10"/><path stroke="currentColor" d="M0 0l10 10M10 0L0 10"/></svg>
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
      <svg class="torchip-icon" viewBox="0 0 16 16" aria-hidden="true" {@attach player.stalled ? chipPulse : null}>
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
      {#if player.stalled || typeof torrentLabel === 'string' || !torrentLabel}
        <span>{player.stalled ? t('load.stalled') : (torrentLabel ?? '')}</span>
      {:else}
        <Parts line={torrentLabel} />
      {/if}
    </div>
    {#if torrentChip.file_size > 0}
      <div class="torchip-bar">
        <span style="width: {(torrentChip.file_done / torrentChip.file_size) * 100}%"></span>
      </div>
    {/if}
  </div>
{/if}

<!-- A stream's stall: the torrent chip's place and look, because it answers the
     same question — "why has the film stopped, and is it coming back" — for a
     link that is not a torrent. Up only while the stall lasts, so it needs no
     idle rule of its own: the moment it exists is the moment to read it. The
     bar is the refill towards `cache-pause-wait`, the rate how fast it is
     arriving. A torrent keeps its own chip, which knows about peers. -->
{#if streamStall && !torrentChip}
  <div class="torchip afloat waiting">
    <div class="torchip-line">
      <svg class="torchip-icon" viewBox="0 0 16 16" aria-hidden="true" {@attach chipPulse}>
        <path
          d="M8 2.5v8m0 0L4.8 7.3M8 10.5l3.2-3.2M3 13.5h10"
          fill="none"
          stroke="currentColor"
          stroke-width="1.6"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
      </svg>
      {#if streamStall.speed !== null}
        <Parts
          line={[
            streamStall.percent !== null ? t('load.buffering', { percent: streamStall.percent }) : t('load.stalled'),
            fmtSpeed(streamStall.speed),
          ]}
        />
      {:else}
        <span>{streamStall.percent !== null ? t('load.buffering', { percent: streamStall.percent }) : t('load.stalled')}</span>
      {/if}
    </div>
    {#if streamStall.progress !== null}
      <div class="torchip-bar"><span style="width: {streamStall.progress * 100}%"></span></div>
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
{#if (wire.on || roomLost) && !roomOpen}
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
    class:below={!!torrentChip || !!streamStall}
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
      <svg class="roomchip-icon" viewBox="0 0 16 16" aria-hidden="true" {@attach alert ? chipPulse : null}>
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
      {#if roomLost}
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
      {:else if sync.own}
        <!-- Their own film: said for as long as it is true, in place of the
             roster, and the panel behind the chip has the way back. -->
        <span>{t('sync.elsewhere_chip')}</span>
      {:else}
        <!-- The roster. A dot per member: everybody listed is connected, since
             the relay drops a member the moment their socket goes — so the dot
             is not "online", it is whether they are ready to be played to. -->
        {#each roster as member (member.id)}
          <span class="roomchip-who" class:me={member.id === wire.me}>
            <i class="roomchip-dot" class:loading={!member.ready || member.away} {@attach !member.ready || member.away ? chipPulse : null}></i>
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
       HIT AREA: the gradient tail lives in .topscrim, which catches no events.
       The bar used to occupy all 76px and swallowed clicks in the bottom 28px
       (nothing but a faint shadow there) — to the user that looked like
       clicking the video and the player ignoring it. The children
       (.brand/.titlecenter/.chrome) are absolutely positioned within 48px
       anyway, so they do not depend on the bar's height. */
    height: 48px;
    /* `--chrome-fade` is the page's: the viewer's speed (`chrome-fade.ts`),
       none while the window changes into the mini player, and a short one
       while it moves under the bars, which have to be gone before the next
       frame. */
    transition: opacity var(--chrome-fade, 0.25s) ease;
  }

  /* An element and not `.topbar::before`: Skathi paints a colour on a pseudo-element but not a gradient
     (measured on 0.10: nothing was drawn, and the window's buttons were white on a white frame). */
  .topscrim {
    position: absolute;
    left: 0;
    right: 0;
    top: 0;
    height: 84px;
    /* Held for its first 8 %, then one S-curve down to nothing, in 16 steps: 0.57 at the title's line
       (4.5:1 over a white picture, with its shadow). The five stops this replaces changed slope at each
       one, and every change read as an edge: a dark band ending and a fading shadow beginning. */
    background: linear-gradient(
      to bottom,
      rgba(0, 0, 0, 0.660) 0%,
      rgba(0, 0, 0, 0.660) 6.25%,
      rgba(0, 0, 0, 0.659) 12.50%,
      rgba(0, 0, 0, 0.651) 18.75%,
      rgba(0, 0, 0, 0.629) 25%,
      rgba(0, 0, 0, 0.590) 31.25%,
      rgba(0, 0, 0, 0.534) 37.50%,
      rgba(0, 0, 0, 0.463) 43.75%,
      rgba(0, 0, 0, 0.384) 50%,
      rgba(0, 0, 0, 0.300) 56.25%,
      rgba(0, 0, 0, 0.218) 62.50%,
      rgba(0, 0, 0, 0.145) 68.75%,
      rgba(0, 0, 0, 0.084) 75%,
      rgba(0, 0, 0, 0.040) 81.25%,
      rgba(0, 0, 0, 0.013) 87.50%,
      rgba(0, 0, 0, 0.002) 93.75%,
      rgba(0, 0, 0, 0.000) 100%
    );
    pointer-events: none;
  }

  /* An HDR picture on a display showing it as HDR: its highlights are several times the interface's
     white (2.6 times on a MacBook's own display, 4.3 on the Windows test monitor, measured), and a
     third of that through the scrim is as bright as the title or brighter. The same curve from 0.9. */
  @media (dynamic-range: high) {
    .topscrim.hdr {
      background: linear-gradient(
        to bottom,
        rgba(0, 0, 0, 0.900) 0%,
        rgba(0, 0, 0, 0.900) 6.25%,
        rgba(0, 0, 0, 0.899) 12.50%,
        rgba(0, 0, 0, 0.888) 18.75%,
        rgba(0, 0, 0, 0.858) 25%,
        rgba(0, 0, 0, 0.804) 31.25%,
        rgba(0, 0, 0, 0.728) 37.50%,
        rgba(0, 0, 0, 0.632) 43.75%,
        rgba(0, 0, 0, 0.523) 50%,
        rgba(0, 0, 0, 0.409) 56.25%,
        rgba(0, 0, 0, 0.298) 62.50%,
        rgba(0, 0, 0, 0.197) 68.75%,
        rgba(0, 0, 0, 0.115) 75%,
        rgba(0, 0, 0, 0.055) 81.25%,
        rgba(0, 0, 0, 0.018) 87.50%,
        rgba(0, 0, 0, 0.003) 93.75%,
        rgba(0, 0, 0, 0.000) 100%
      );
    }

    /* Windows, the window in half float for the brighter text (shell/hdr-text.svelte.ts): the alpha that
       lets through what the stops above do in the 8-bit window, each through `halfFloatAlpha`. */
    :global(html[data-hdr-window]) .topscrim.hdr {
      background: linear-gradient(
        to bottom,
        rgba(0, 0, 0, 0.967) 0%,
        rgba(0, 0, 0, 0.967) 6.25%,
        rgba(0, 0, 0, 0.967) 12.50%,
        rgba(0, 0, 0, 0.961) 18.75%,
        rgba(0, 0, 0, 0.947) 25%,
        rgba(0, 0, 0, 0.922) 31.25%,
        rgba(0, 0, 0, 0.879) 37.50%,
        rgba(0, 0, 0, 0.810) 43.75%,
        rgba(0, 0, 0, 0.717) 50%,
        rgba(0, 0, 0, 0.596) 56.25%,
        rgba(0, 0, 0, 0.461) 62.50%,
        rgba(0, 0, 0, 0.325) 68.75%,
        rgba(0, 0, 0, 0.190) 75%,
        rgba(0, 0, 0, 0.091) 81.25%,
        rgba(0, 0, 0, 0.030) 87.50%,
        rgba(0, 0, 0, 0.005) 93.75%,
        rgba(0, 0, 0, 0.000) 100%
      );
    }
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
    /* Skathi lays out `static` as `relative`, so the base rule's `left: 18px`
       would still push the brand 18px past the window's edge there. */
    left: auto;
    height: auto;
    flex-direction: row-reverse;
    padding-right: 18px;
  }
  /* Skathi drops `flex-direction: inherit` (it computes `row`), so without this
     the mark and the name swap sides once `.home` exists (a file open). */
  .brand.brand-right .home {
    flex-direction: row-reverse;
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

  .brand :global(.logo) {
    width: 18px;
    height: 18px;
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
    /* 10px under the title bar (`--top-reach`, bars.svelte.ts). */
    top: calc(var(--top-reach, 48px) + 10px);
    /* The window's edge line — see `.controls` in Controls.svelte — or clear of
       the room's panel (`--side-reach`, bars.svelte.ts). */
    right: max(20px, var(--side-reach, 0px));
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
    pointer-events: none;
    transition: opacity var(--chrome-fade, 0.25s) ease;
  }

  .torchip.hidden {
    opacity: 0;
  }

  /* Stalled is the one state that stays up through idle, so it says so in more
     than words: the accent is what the rest of the UI uses for "this is the
     thing to look at". */
  .torchip.waiting {
    color: #e8e8ec;
    border-color: rgba(var(--accent-hi-rgb), 0.45);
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
    color: var(--accent-hi);
    /* The arrow stops meaning "downloading" when nothing is arriving: it pulses
       (`chipPulse`, a Web Animation — see `$lib/loop`). */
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
    /* 10px under the title bar (`--top-reach`, bars.svelte.ts). */
    top: calc(var(--top-reach, 48px) + 10px);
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
      opacity var(--chrome-fade, 0.25s) ease,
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
    top: calc(var(--top-reach, 48px) + 58px);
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
    border-color: rgba(var(--accent-hi-rgb), 0.45);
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
    background: var(--ok);
  }

  .roomchip-dot.loading {
    background: var(--accent-hi);
  }

  .roomchip-event {
    color: #e8e8ec;
  }

  .roomchip.waiting .roomchip-icon {
    color: var(--accent-hi);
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
    max-width: min(calc(var(--win-w) * 0.46), calc(var(--win-w) - 2 * var(--bar-side, 0px)));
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

  /* The announcement: a near-opaque fill, so it reads over a bright frame. Neutral unless the feed
     asks for the accent; the update button keeps the accent's fill to itself either way. */
  .newsbtn {
    align-self: center;
    display: inline-flex;
    align-items: center;
    gap: 7px;
    margin-right: 8px;
    padding: 3px 10px 3px 6px;
    border: 1px solid var(--line-hi);
    border-radius: 999px;
    background: rgba(var(--sheet-rgb), 0.92);
    color: var(--fg);
    font-size: 12px;
    font-weight: 500;
    white-space: nowrap;
    cursor: pointer;
  }

  .newsbtn.accent {
    border-color: rgba(var(--accent-hi-rgb), 0.55);
  }

  .newsbtn.folded {
    padding: 3px 6px;
  }

  .newsbtn:hover {
    background: rgba(var(--sheet-rgb), 1);
    border-color: var(--fg3);
  }

  .newsbtn :global(.newsbtn-mark) {
    flex: none;
    width: 16px;
    height: 16px;
  }

  .newsbtn-tag {
    padding: 0 7px;
    border-radius: 999px;
    background: rgba(var(--accent-hi-rgb), 0.2);
    color: var(--accent-text);
    font-size: 11px;
    line-height: 17px;
  }

  .updbtn {
    align-self: center;
    margin-right: 8px;
    background: var(--accent);
    color: var(--on-accent);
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
    background: var(--accent-hover);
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
    /* The halo reaches past the glyph's box (the cross's ends are its corners). */
    overflow: visible;
  }

  /* The glyph's own dark outline, drawn under it: the glyphs sit directly over the frame, and the top
     shade alone leaves the thin light lines at about 2:1 over a white picture (it is 0.4 to 0.57 black
     where they are, and lighter towards its tail for the title's sake). It used to be the logo's
     `drop-shadow`, which Skathi does not draw on these: nothing at all was measured around them. A ring
     about a pixel wide darkens nothing beyond it, so the top of a dark picture keeps its shade. */
  .winbtn .halo {
    fill: none;
    stroke: rgba(0, 0, 0, 0.62);
    stroke-width: 3;
    stroke-linejoin: round;
  }

  .winbtn.fsx .halo {
    stroke-width: 3.4;
  }

  /* On hover the button gets a background of its own, which provides the
     contrast — an outline on top of it only muddies the glyph (especially on the
     red close button). */
  .winbtn:hover .halo {
    stroke: transparent;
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
</style>
