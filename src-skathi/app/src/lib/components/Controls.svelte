<script lang="ts">
  /// The control row: play, previous/next, volume, speed, loop, the menu
  /// toggles, fullscreen.
  ///
  /// In the mini window everything that belongs to a full-sized session stands
  /// down and the row becomes one column — written on this element rather than
  /// as `.player.mini .controls`, since the player root is the page's and a
  /// scoped selector cannot reach across that boundary.
  import { tick } from 'svelte';
  import { rightFolds, sliderFolds } from '$lib/bar-fit';
  import { cast } from '$lib/cast.svelte';
  import { deferWhileResizing, forgetDeferred, holdBars } from '$lib/chrome.svelte';
  import { t } from '$lib/i18n.svelte';
  import { hintPair, withKey } from '$lib/keys.svelte';
  import { levelingHeard, toggleLeveling } from '$lib/leveling.svelte';
  import { tryPause, tryingHabits } from '$lib/onboarding.svelte';
  import {
    VOLUME_SCALE,
    advance,
    playback,
    setSpeed,
    setVolume,
    toggleMute,
    togglePause,
  } from '$lib/playback.svelte';
  import { overlays, type OscMenu } from '$lib/overlays.svelte';
  import { LOOP_LABEL, isNetworkSource, player } from '$lib/player.svelte';
  import { SPEED_LADDER } from '$lib/speed';
  import { playlist } from '$lib/playlist.svelte';
  import { settingsHaveKey } from '$lib/settings-place.svelte';
  import { parseTorrentUrl } from '$lib/source';
  import { audioBadge, playingAudio, subBadge } from '$lib/track-badge';
  import { audioMix } from '$lib/tracks.svelte';
  import MoreMenu from './MoreMenu.svelte';
  import SpeedMenu from './SpeedMenu.svelte';
  import TrackTag from './TrackTag.svelte';

  interface Props {
    mini: boolean;
    fullscreen: boolean;
    openMenu: OscMenu | null;
    onToggleMenu: (kind: OscMenu) => void;
    onCycleLoop: () => void;
    onToggleFullscreen: () => void;
  }

  let { mini, fullscreen, openMenu, onToggleMenu, onCycleLoop, onToggleFullscreen }: Props =
    $props();

  const hasFile = $derived(player.hasFile);
  /// Play/pause. On onboarding's Habits step the button is live (Onboarding.svelte, `LIVE`) and is
  /// the demo's own pause, as a click on the picture there: `cycle pause` behind the demo's back would
  /// be a pause its way out of the step does not undo.
  function playPause() {
    if (tryingHabits()) tryPause();
    else togglePause();
  }
  /// Rounded once: the readout, the tooltip and the label are the same number
  /// and must not disagree by a unit at a rounding boundary. Zero while muted,
  /// as the icon beside it says: the level is kept, and comes back with the
  /// sound (raising the bar is what takes the mute off — `setVolume`).
  const volume = $derived(playback.muted ? 0 : Math.round(playback.volume));

  // ---- Which right-hand tools this file offers ---------------------------
  //
  // Written once and read three times — by the buttons below, by the count
  // that decides whether they fit, and by the panel they fold into. The cast
  // condition in particular was a line of markup nobody would have thought to
  // keep in step with anything.
  const showQueue = $derived(playlist.hasQueue);
  const showChapters = $derived(player.hasChapters);
  const showAudio = $derived(player.audioTracks.length > 1);
  const showSubs = $derived(hasFile);
  /// Local files and torrents (whose data may be a complete file on this disk),
  /// plus whatever is already casting.
  const showCast = $derived(
    (hasFile && (!isNetworkSource(player.filePath) || !!parseTorrentUrl(player.filePath ?? ''))) ||
      cast.active,
  );

  // ---- What the track buttons say before they are opened ----------------
  //
  // A tag in the corner of each (see track-badge.ts for which states it has
  // and why the two buttons differ), and a tooltip that spells out what the
  // tag abbreviates. Both are passed on to the folded panel rather than
  // recomputed there.
  const heard = $derived(audioMix.multi ? audioMix.ticked : null);
  const audioTag = $derived(audioBadge(player.audioTracks, heard));
  const subTag = $derived(subBadge(player.subTracks));
  const audioTip = $derived.by(() => {
    const list = player.audioTracks;
    if (heard && heard.length > 1) return t('osc.audio_mix_tip', { n: heard.length, total: list.length });
    const playing = playingAudio(list, heard);
    if (!playing) return t('osc.audio');
    return t('osc.track_tip', { label: t('osc.audio'), track: playing.label, n: list.indexOf(playing) + 1, total: list.length });
  });
  /// What each tag measured itself at; zero until it has been laid out.
  let audioTagWidth = $state(0);
  let subTagWidth = $state(0);
  /// The glyph each tag stands on, as laid out: 20px on the minimal bar, 22 on a panel
  /// (`Overrides.svelte`). Zero until laid out, and the hole waits for it.
  let audioGlyph = $state(0);
  let subGlyph = $state(0);

  /// The hole a corner tag leaves in its glyph, in the glyph's 24-unit box: the
  /// tag's rectangle grown by `CUT_GAP` on every side, so the picture shows
  /// between the two instead of a drawn rim. Counted from the glyph's own box,
  /// which the tag is pinned to (`.glyphbox` here, `.tag.corner` in
  /// TrackTag.svelte: its right edge `TAG_OUT_X` past the glyph's, its bottom
  /// `TAG_OUT_Y` under it, 12px tall, 3px corners), so it holds for a glyph of
  /// any size. It was once counted from the 36x34 button of the minimal bar,
  /// and on a panel bar's 42x36 button with its 22px glyph the tag stood 2px
  /// further right and the hole 3px beside it. Change one of those numbers and
  /// the hole slides off the tag, which is at least impossible to miss.
  const CUT_GAP = 1.5;
  const TAG_OUT_X = 8;
  const TAG_OUT_Y = 5;
  function tagCut(tagWidth: number, glyph: number) {
    const unit = 24 / glyph;
    const left = glyph + TAG_OUT_X - tagWidth - CUT_GAP;
    const top = glyph + TAG_OUT_Y - 12 - CUT_GAP;
    return {
      x: left * unit,
      y: top * unit,
      width: (tagWidth + 2 * CUT_GAP) * unit,
      height: (12 + 2 * CUT_GAP) * unit,
      rx: (3 + CUT_GAP) * unit,
    };
  }

  const subTip = $derived.by(() => {
    const list = player.subTracks;
    const shown = list.find((track) => track.selected);
    if (shown) return t('osc.track_tip', { label: t('osc.subs'), track: shown.label, n: list.indexOf(shown) + 1, total: list.length });
    return list.length ? t('osc.subs_off_tip', { total: list.length }) : t('osc.subs');
  });

  // ---- Does the right cluster still fit? ---------------------------------
  //
  // The row is `1fr auto 1fr`, and a `1fr` column's automatic minimum is its
  // content: when the right cluster outgrows its share, the column takes what
  // it needs and the centre column slides left with it — play, prev and next
  // visibly off centre, which is how this was reported. A file with chapters,
  // several dubs, subtitles and a queue carries seven buttons where a plain
  // stream carries three, so the width where that happens is a property of the
  // FILE, not a breakpoint: measured, seven of them break a ~770px window and
  // three would not break a 500px one. A media query would therefore have to be
  // written for the worst case and would fold the bar away on files that fit.
  //
  // So the predicate is the grid's own arithmetic. The centre stays centred
  // while each side column can hold its content, i.e. while
  //     available - centre >= 2 x (what the right cluster needs).
  // Every term is measured except the count, and the count is what the markup
  // below already branches on. Nothing in it is read from the *current* layout,
  // which is what keeps it from oscillating: folding the cluster away changes
  // none of these numbers, so the answer cannot flip back the moment it acts.
  //
  // **The left cluster has the same arithmetic and its own way out.** Once the
  // right cluster is one button, what pushes the transport is the volume
  // slider: 104px of a 194px cluster, against 94 on the other side, so in a
  // window under ~580px play stood 6 to 51px right of the centre. Then the
  // slider leaves the row and comes back as a popup over the mute button
  // (`volPopped`, below). The term is again one the answer does not change:
  // the cluster's width *with the slider in it*, which while the slider is
  // away is the cluster as measured plus what the slider took when it was last
  // there. With the transport first nothing is off centre; there the slider
  // goes when the left cluster would run into the right one. The rule itself
  // is `bar-fit.ts`, where it is tested.
  let rowEl = $state<HTMLElement | undefined>();
  let leftEl = $state<HTMLElement | undefined>();
  let centerEl = $state<HTMLElement | undefined>();
  let rightEl = $state<HTMLElement | undefined>();
  let fsEl = $state<HTMLElement | undefined>();
  let volEl = $state<HTMLElement | undefined>();
  let barEl = $state<HTMLInputElement | undefined>();
  let avail = $state(0);
  let centerW = $state(0);
  /// One button and the gap after it. Every button in the cluster is the same
  /// 36px box (`.fs` differs only in its glyph), so the cluster's width is this
  /// times the count, less the trailing gap.
  let btnStep = $state(0);
  let gapW = $state(0);
  /// The left cluster with the slider in the row, and what the slider takes
  /// of it: its own width, what stands between it and the mute button, and
  /// the margin after it (`VOLUME_BAR_AFTER`, which the stylesheet reads too).
  let leftW = $state(0);
  let sliderStep = 0;
  /// The transport stands first in the row (the look's choice, read from the
  /// row as laid out), and what it keeps between itself and the left cluster.
  let transportFirst = $state(false);
  let leadW = $state(0);
  const VOLUME_BAR_AFTER = 6;

  $effect(() => {
    const row = rowEl;
    const center = centerEl;
    if (!row || !center) return;
    const measure = () => {
      // The bar is away while the window is resized by hand, and every read
      // below lays the page out again: once, at the release.
      if (deferWhileResizing(measure)) return;
      avail = row.clientWidth;
      const centerBox = center.getBoundingClientRect();
      centerW = centerBox.width;
      if (fsEl && rightEl) {
        // From the boxes: there is always a button before fullscreen (loop, or
        // the folded cluster's gear). The computed `column-gap` reads as
        // nothing in version 2's engine, which counted the cluster 50px short
        // and folded it 98px of window late, the transport 49px off meanwhile.
        const before = fsEl.previousElementSibling?.getBoundingClientRect();
        const fs = fsEl.getBoundingClientRect();
        gapW = before && before.width > 0
          ? Math.max(0, fs.left - before.right)
          : parseFloat(getComputedStyle(rightEl).columnGap) || 0;
        btnStep = fs.width + gapW;
      }
      if (leftEl) {
        const left = leftEl.getBoundingClientRect();
        if (barEl && volEl) {
          const bar = barEl.getBoundingClientRect();
          sliderStep = bar.right - volEl.getBoundingClientRect().right + VOLUME_BAR_AFTER;
        }
        leftW = left.width + (barEl ? 0 : sliderStep);
        transportFirst = centerBox.left < left.left;
        leadW = transportFirst ? Math.max(0, left.left - centerBox.right) : 0;
      }
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(row);
    observer.observe(center);
    if (leftEl) observer.observe(leftEl);
    // The transport's place is an attribute on the root, and moves the
    // clusters without resizing any of them.
    const restyled = new MutationObserver(measure);
    restyled.observe(document.documentElement, { attributes: true });
    return () => {
      observer.disconnect();
      restyled.disconnect();
      forgetDeferred(measure);
    };
  });

  /// The loop button and fullscreen are always there; the rest come and go.
  const toolCount = $derived(
    2 + [showQueue, showChapters, showAudio, showSubs, showCast].filter(Boolean).length,
  );
  const collapsed = $derived(
    !mini && btnStep > 0 && rightFolds(avail, centerW, toolCount * btnStep - gapW),
  );
  /// The slider is out of the row, and the mute button opens it as a popup.
  const volPopped = $derived(
    !mini &&
      btnStep > 0 &&
      sliderFolds({
        avail,
        center: centerW,
        left: leftW,
        right: (collapsed ? 2 : toolCount) * btnStep - gapW,
        transport: transportFirst ? 'left' : 'center',
        lead: leadW,
      }),
  );

  // Widening the window while the overflow panel is up takes its button away,
  // and a panel whose control is gone would hang there holding the chrome open
  // (`overlays.any`) with nothing left to close it but Escape.
  $effect(() => {
    if (!collapsed && openMenu === 'more') onToggleMenu('more');
  });

  // The panels opened from that button need to know they were: it is what puts
  // a "back" row at the top of them, and what takes it away again the moment
  // the window is wide enough for the buttons themselves.
  $effect(() => {
    overlays.folded = collapsed;
  });

  // ---- The volume as a popup ----------------------------------------------
  //
  // A vertical slider over the mute button, for a row that has no room for
  // the horizontal one. It is the same volume through the same two functions
  // (`volume` above, `setVolume`), drawn by hand: the engine's own range
  // control lies along the x axis and cannot be stood up (version 2's reads
  // the pointer's x against the box as painted, rotated or not).
  //
  // Up while the pointer is on the button or on the popup, while the slider
  // is being dragged wherever the pointer goes, and while the keyboard's focus
  // is on either. Down a moment after the last of those ends, so the pointer
  // can cross from the button to the slider. The keys and the wheel elsewhere
  // do not raise it: they have the OSD.
  const VOL_CLOSE_MS = 280;
  const VOL_FADE_MS = 170;
  /// The slider's track, and the room its knob keeps at either end.
  const VOL_TRACK = 84;
  const VOL_KNOB = 12;

  /// In the page at all, and up (not on its way out).
  let volShown = $state(false);
  let volOpen = $state(false);
  let volDragging = $state(false);
  let sliderEl = $state<HTMLElement | undefined>();
  let trackEl = $state<HTMLElement | undefined>();
  let overButton = false;
  let overPopup = false;
  /// The focus is on the button or the slider, and a key put it there.
  let keyOnButton = false;
  let keyOnSlider = false;
  /// When a press last landed on either: a focus that follows one is the
  /// press's, not the keyboard's, and must not hold the popup up after the
  /// pointer has gone.
  let pressedAt = -1e9;
  let closeTimer: ReturnType<typeof setTimeout> | undefined;
  let goneTimer: ReturnType<typeof setTimeout> | undefined;

  function settleVolume() {
    const wanted =
      volPopped &&
      playback.can.volume &&
      (overButton || overPopup || volDragging || keyOnButton || keyOnSlider);
    clearTimeout(closeTimer);
    if (wanted) {
      clearTimeout(goneTimer);
      volShown = true;
      volOpen = true;
    } else if (volOpen) {
      closeTimer = setTimeout(() => {
        volOpen = false;
        goneTimer = setTimeout(() => (volShown = false), VOL_FADE_MS);
      }, VOL_CLOSE_MS);
    }
  }

  function dropVolume() {
    // A popup drag cut short (the row found room, the mini player opened by
    // key) must not leave its listeners or its hold behind.
    releaseVolumeHold?.();
    releaseVolumeHold = null;
    window.removeEventListener('pointermove', dragVolume, true);
    window.removeEventListener('pointerup', endVolumeDrag, true);
    window.removeEventListener('pointercancel', endVolumeDrag, true);
    clearTimeout(closeTimer);
    clearTimeout(goneTimer);
    overButton = overPopup = keyOnButton = keyOnSlider = false;
    volDragging = false;
    volOpen = false;
    volShown = false;
  }

  // The row found room for the slider again, or the mini player took over.
  $effect(() => {
    if (!volPopped) dropVolume();
  });

  function hoverVolume(part: 'button' | 'popup', over: boolean) {
    if (part === 'button') overButton = over;
    else overPopup = over;
    settleVolume();
  }

  function focusVolume(part: 'button' | 'slider', focused: boolean) {
    const byKey = focused && performance.now() - pressedAt > 700;
    if (part === 'button') keyOnButton = byKey;
    else keyOnSlider = byKey;
    settleVolume();
  }

  // An enter or a leave is an edge, and edges get lost: the pointer leaving
  // the window from the popup, the bar fading out from under it. While the
  // popup is up every move of the mouse says where the pointer really is (the
  // same reconciliation the bars do for their own hover, chrome.svelte.ts).
  $effect(() => {
    if (!volShown) return;
    const reconcile = (e: MouseEvent) => pointerIsOver(e.target);
    const away = (e: Event) => {
      // The keyboard went to the settings' own window, not away from the player.
      if (settingsHaveKey()) return;
      // A held drag goes on outside the window: its release ends it, wherever
      // that is (V2-17). A blur still ends it, since that release may never come.
      if (e.type === 'mouseleave' && volDragging) return;
      endVolumeDrag();
      overButton = overPopup = false;
      settleVolume();
    };
    window.addEventListener('mousemove', reconcile, true);
    window.addEventListener('blur', away);
    document.documentElement.addEventListener('mouseleave', away);
    return () => {
      window.removeEventListener('mousemove', reconcile, true);
      window.removeEventListener('blur', away);
      document.documentElement.removeEventListener('mouseleave', away);
    };
  });

  function pointerIsOver(target: EventTarget | null) {
    const at = target instanceof Element ? target : null;
    const button = !!at?.closest('.controls .vol');
    const popup = !!at?.closest('.controls .volpop');
    if (button === overButton && popup === overPopup) return;
    overButton = button;
    overPopup = popup;
    settleVolume();
  }

  /// The level under a point of the track: its bottom is silence.
  function volumeAt(clientY: number): number {
    const box = trackEl?.getBoundingClientRect();
    if (!box || box.height <= 0) return volume;
    const share = Math.min(1, Math.max(0, (box.bottom - clientY) / box.height));
    return Math.round(share * VOLUME_SCALE);
  }

  function dragVolume(e: PointerEvent) {
    setVolume(volumeAt(e.clientY));
  }

  /// Lets the bars go when the popup's drag ends (`holdBars`).
  let releaseVolumeHold: (() => void) | null = null;

  function endVolumeDrag(e?: Event) {
    if (!volDragging) return;
    volDragging = false;
    releaseVolumeHold?.();
    releaseVolumeHold = null;
    // A drag that ended somewhere else left the popup without a leave (the
    // slider held the pointer): where the release happened is where it is.
    if (e instanceof PointerEvent) pointerIsOver(document.elementFromPoint(e.clientX, e.clientY));
    window.removeEventListener('pointermove', dragVolume, true);
    window.removeEventListener('pointerup', endVolumeDrag, true);
    window.removeEventListener('pointercancel', endVolumeDrag, true);
    // As the horizontal bar does after a change: the keys are the player's
    // again, not the slider's.
    sliderEl?.blur();
    settleVolume();
  }

  function pressVolume(e: PointerEvent) {
    pressedAt = performance.now();
    if (e.button !== 0 || !playback.can.volume) return;
    // Not the bar's press, and not the seekbar's under the popup.
    e.stopPropagation();
    volDragging = true;
    releaseVolumeHold?.();
    releaseVolumeHold = holdBars();
    // The drag is the slider's wherever the pointer goes: by capture where the
    // engine holds one, and by the window's own events either way.
    try {
      sliderEl?.setPointerCapture(e.pointerId);
    } catch {
      // then the window's listeners are all there is
    }
    window.addEventListener('pointermove', dragVolume, true);
    window.addEventListener('pointerup', endVolumeDrag, true);
    window.addEventListener('pointercancel', endVolumeDrag, true);
    dragVolume(e);
    settleVolume();
  }

  /// The row's bar: the engine moves its thumb on every pointer move, and the
  /// page takes the value once a frame — the volume, its fill, its readout and
  /// its tooltip are attributes the engine restyles the bar for, and a mouse
  /// reports up to a thousand times a second (KNOWN-ISSUES 99).
  let barPending: number | null = null;
  function barInput(v: number) {
    if (barPending === null)
      requestAnimationFrame(() => {
        const next = barPending;
        barPending = null;
        if (next !== null) setVolume(next);
      });
    barPending = v;
  }

  /// The row's bar is held from its press to its release, wherever the pointer
  /// goes meanwhile: the bars stay up under it (V2-17). The engine's range
  /// control keeps the drag itself; the page only needs to know it is held.
  function pressBar(e: PointerEvent) {
    if (e.button !== 0 || !playback.can.volume) return;
    releaseVolumeHold?.();
    releaseVolumeHold = holdBars();
  }

  /// The keys a range control answers to, one unit a press as the horizontal
  /// bar's `step`. Stopped here: the arrows are the player's volume and seek.
  function keyVolume(e: KeyboardEvent) {
    const page = VOLUME_SCALE / 10;
    const to: Record<string, number> = {
      ArrowUp: volume + 1,
      ArrowRight: volume + 1,
      ArrowDown: volume - 1,
      ArrowLeft: volume - 1,
      PageUp: volume + page,
      PageDown: volume - page,
      Home: 0,
      End: VOLUME_SCALE,
    };
    const next = to[e.code];
    if (next === undefined) return;
    e.preventDefault();
    e.stopPropagation();
    setVolume(Math.min(VOLUME_SCALE, Math.max(0, next)));
  }

  $effect(() => () => dropVolume());

  // ---- The speed's menu ------------------------------------------------------
  // Up while the pointer is over the speed or its menu, or the keyboard is on either; down a moment
  // after neither, with the volume popup's timings.
  let speedEl = $state<HTMLButtonElement | undefined>();
  let speedMenu = $state<ReturnType<typeof SpeedMenu> | undefined>();
  let speedOpen = $state(false);
  let speedShown = $state(false);
  let speedOver = false;
  let speedKeyed = false;
  let speedPressedAt = -1e9;
  let speedCloseTimer: ReturnType<typeof setTimeout> | undefined;
  let speedGoneTimer: ReturnType<typeof setTimeout> | undefined;

  function settleSpeed() {
    clearTimeout(speedCloseTimer);
    if (speedOver || speedKeyed) {
      clearTimeout(speedGoneTimer);
      speedShown = true;
      speedOpen = true;
    } else if (speedOpen) {
      speedCloseTimer = setTimeout(closeSpeed, VOL_CLOSE_MS);
    }
  }

  function closeSpeed() {
    clearTimeout(speedCloseTimer);
    speedOpen = false;
    speedGoneTimer = setTimeout(() => (speedShown = false), VOL_FADE_MS);
  }

  function hoverSpeed(over: boolean) {
    speedOver = over;
    settleSpeed();
  }

  /// A focus that follows a press is the press's: only the keyboard's holds the menu up.
  function focusSpeed(focused: boolean) {
    if (focused && performance.now() - speedPressedAt < 700) return;
    if (focused) speedKeyed = true;
    else if (!speedMenu || !document.activeElement?.closest('.speedplate')) speedKeyed = false;
    settleSpeed();
  }

  /// The arrows on the button go into the menu, on the speed in force.
  function keySpeed(e: KeyboardEvent) {
    const dir = { ArrowUp: -1, ArrowDown: 1 }[e.key] as -1 | 1 | undefined;
    if (dir === undefined) return;
    e.preventDefault();
    e.stopPropagation();
    speedKeyed = true;
    settleSpeed();
    void tick().then(() => speedMenu?.enter(0));
  }

  $effect(() => () => {
    clearTimeout(speedCloseTimer);
    clearTimeout(speedGoneTimer);
  });

  /// The speed's box, in em of its own text: as wide as the widest rung reads, so that the number
  /// changing (1× to 1.25×) moves nothing beside it. Onest's digits are proportional and none is
  /// wider than 0.62 em, the point 0.3 and the × 0.6 (as `timeEm` counts a time).
  const SPEED_EM = Math.max(
    ...SPEED_LADDER.map((v) => [...`${v}×`].reduce((em, c) => em + (c === '.' ? 0.3 : c === '×' ? 0.6 : 0.62), 0)),
  );
  /// Previous and next mean nothing with one file, and are not drawn: with the transport in the
  /// middle play stays in the middle either way (the column is centred), with it first the row closes
  /// up behind play, whose triangle then moves onto the pause bars' edge (`.controls.lone svg.tri`,
  /// Overrides.svelte).
  const lone = $derived(player.playlistCount <= 1);
</script>

<!-- A track button's glyph, with the hole its tag sits in once the tag has a
     width. The mask ids are fixed because this row exists once. -->
{#snippet tagged(id: string, tagWidth: number, glyph: number, d: string)}
  <svg viewBox="0 0 24 24">
    {#if tagWidth > 0 && glyph > 0}
      <defs>
        <mask {id} maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24">
          <rect width="24" height="24" fill="#fff" />
          <rect {...tagCut(tagWidth, glyph)} fill="#000" />
        </mask>
      </defs>
    {/if}
    <path fill="currentColor" mask={tagWidth > 0 && glyph > 0 ? `url(#${id})` : undefined} {d} />
  </svg>
{/snippet}

<div class="controls" class:mini class:lone bind:this={rowEl}>
  <div class="cluster cl-left" class:vol-popped={volPopped} bind:this={leftEl}>
  <!-- Disabled with the slider beside it, and for the same reason: a
       receiver that will not take a volume will not take a mute either, and
       a button that flips back on its own reads as broken. The keyboard
       path still explains where the volume lives. -->
  <!-- While the slider is a popup the button has no tooltip: it would come
       up exactly where the popup does. The popup's slider carries one, as the
       horizontal bar does. -->
  <button
    class="vol"
    bind:this={volEl}
    data-tip={volPopped ? undefined : withKey(t('osc.sound'), 'mute')}
    aria-label={t('osc.sound')}
    aria-expanded={volPopped ? volOpen : undefined}
    disabled={!playback.can.volume}
    onclick={toggleMute}
    onpointerdown={() => (pressedAt = performance.now())}
    onmouseenter={() => hoverVolume('button', true)}
    onmouseleave={() => hoverVolume('button', false)}
    onfocus={() => focusVolume('button', true)}
    onblur={() => focusVolume('button', false)}
  >
    {#if playback.muted}
      <svg viewBox="0 0 24 24"><path fill="currentColor" d="M16.5 12A4.5 4.5 0 0 0 14 8v2.2l2.5 2.5v-.7zM19 12a7 7 0 0 1-1.2 3.9l1.5 1.5A9 9 0 0 0 21 12a9 9 0 0 0-7-8.8v2.1A7 7 0 0 1 19 12zM4.3 3L3 4.3 7.7 9H3v6h4l5 5v-6.7l4.3 4.2a6.9 6.9 0 0 1-2.3 1.2v2.1a9 9 0 0 0 3.7-1.8L20 21.7 21.3 20 4.3 3zM12 4L9.9 6.1 12 8.2V4z"/></svg>
    {:else}
      <svg viewBox="0 0 24 24"><path fill="currentColor" d="M3 9v6h4l5 5V4L7 9H3zm13.5 3A4.5 4.5 0 0 0 14 8v8a4.5 4.5 0 0 0 2.5-4zM14 3.2v2.1a7 7 0 0 1 0 13.4v2.1a9 9 0 0 0 0-17.6z"/></svg>
    {/if}
  </button>
  <!-- One bar for both transports: `playback` speaks a single 0..VOLUME_SCALE
       scale, so nothing here has to know whose volume it is showing. While
       casting that is the receiver's own 0..1 with no amplification range —
       100 is the device's ceiling, not a point on the way to 200. -->
  {#if !volPopped}
    <input
      class="volumebar"
      type="range"
      min="0"
      max={VOLUME_SCALE}
      step="1"
      disabled={!playback.can.volume}
      bind:this={barEl}
      value={volume}
      onpointerdown={pressBar}
      oninput={(e) => barInput(Number(e.currentTarget.value))}
      onchange={(e) => e.currentTarget.blur()}
      style="--progress: {(volume / VOLUME_SCALE) * 100}%; --after: {VOLUME_BAR_AFTER}px"
      data-tip={t('osd.volume', { value: volume })}
      aria-label={t('osd.volume', { value: volume })}
    />
  {:else if volShown}
    <!-- The row had no room for the bar above (`volPopped`): the same volume,
         standing over the mute button. The outer box reaches down to the
         button, so there is no gap for the pointer to fall through on its way
         up; the plate inside it is what is drawn. The tooltip is the popup's
         rather than the slider's, so that it stands clear of the plate. -->
    <div
      class="volpop"
      class:closing={!volOpen}
      role="presentation"
      data-tip={t('osd.volume', { value: volume })}
      data-tip-drag
      onmouseenter={() => hoverVolume('popup', true)}
      onmouseleave={() => hoverVolume('popup', false)}
    >
      <div class="volplate">
        <div
          class="volslider"
          class:dragging={volDragging}
          bind:this={sliderEl}
          role="slider"
          tabindex="0"
          aria-orientation="vertical"
          aria-valuemin="0"
          aria-valuemax={VOLUME_SCALE}
          aria-valuenow={volume}
          aria-label={t('osd.volume', { value: volume })}
          style="height: {VOL_TRACK + VOL_KNOB}px"
          onpointerdown={pressVolume}
          onkeydown={keyVolume}
          onfocus={() => focusVolume('slider', true)}
          onblur={() => focusVolume('slider', false)}
        >
          <div class="voltrack" bind:this={trackEl} style="top: {VOL_KNOB / 2}px; height: {VOL_TRACK}px">
            <div class="volfill" style="height: {(volume / VOLUME_SCALE) * 100}%"></div>
          </div>
          <div class="volknob" style="bottom: {(volume / VOLUME_SCALE) * VOL_TRACK}px"></div>
        </div>
      </div>
    </div>
  {/if}
  <!-- Always there now, and a control rather than a readout: the wheel over it
       steps the speed (`speedWheel` in input.svelte.ts), a click puts it back
       to 1×. Drawn as the time readouts are, the same at 1× and at any other
       speed: only the number changes, in a box of one width. -->
  {#if playback.can.speed && player.hasFile}
    <!-- The main speeds over it while the pointer is on it or on them (SpeedMenu), the button's own
         click and wheel as before. -->
    <span
      class="speedwrap"
      role="presentation"
      onmouseenter={() => hoverSpeed(true)}
      onmouseleave={() => hoverSpeed(false)}
    >
      <button
        class="speed"
        bind:this={speedEl}
        style:--speed-em={SPEED_EM}

        aria-label={t('osc.speed_ctl')}
        aria-haspopup="menu"
        aria-expanded={speedOpen}
        onclick={() => setSpeed(1)}
        onpointerdown={() => (speedPressedAt = performance.now())}
        onfocus={() => focusSpeed(true)}
        onblur={() => focusSpeed(false)}
        onkeydown={keySpeed}
      >{player.speed}×</button>
      {#if speedShown}
        <SpeedMenu
          bind:this={speedMenu}
          value={player.speed}
          closing={!speedOpen}
          onpick={(v) => setSpeed(v)}
          onescape={() => {
            speedEl?.focus();
            speedKeyed = false;
            closeSpeed();
          }}
          onfocusout={() => {
            speedKeyed = false;
            settleSpeed();
          }}
        />
      {/if}
    </span>
  {/if}
  <!-- Shown only while leveling is on and heard: a
       state that changes how everything sounds should not be invisible once
       the evening is over. A click turns it off; turning it on is the key and
       the context menu's row. Narrower than the row's 36px buttons because it
       is a readout first, and the left cluster has no fold of its own. -->
  {#if levelingHeard()}
    <button
      class="leveling active"
      data-tip={withKey(t('osc.leveling'), 'normalize')}
      aria-label={t('osc.leveling')}
      onclick={toggleLeveling}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M3 4.5h18V6H3zM3 18h18v1.5H3zM5 9h2v6H5zm4-1.5h2v9H9zm4 0h2v9h-2zm4 1.5h2v6h-2z"/></svg>
    </button>
  {/if}
  </div>
  <div class="cluster cl-center" bind:this={centerEl}>
  {#if !lone}
  <button data-tip={withKey(t('osc.prev'), 'playlist_prev')} aria-label={t('osc.prev')} disabled={player.playlistPos <= 0} onclick={() => advance(-1)}>
    <svg viewBox="0 0 24 24"><path fill="currentColor" d="M6 6h2v12H6zm3.5 6l8.5 6V6z"/></svg>
  </button>
  {/if}
  <button class="play" data-tip={withKey(t('osc.play'), 'pause')} aria-label={t('osc.play')} disabled={!hasFile} onclick={playPause}>
    {#if playback.paused}
      <svg class="tri" viewBox="0 0 24 24"><path fill="currentColor" d="M8 5v14l11-7z"/></svg>
    {:else}
      <svg viewBox="0 0 24 24"><path fill="currentColor" d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/></svg>
    {/if}
  </button>
  {#if !lone}
  <button data-tip={withKey(t('osc.next'), 'playlist_next')} aria-label={t('osc.next')} disabled={player.playlistPos >= player.playlistCount - 1} onclick={() => advance(1)}>
    <svg viewBox="0 0 24 24"><path fill="currentColor" d="M16 6h2v12h-2zM6 18l8.5-6L6 6z"/></svg>
  </button>
  {/if}
  </div>
  <div class="cluster cl-right" bind:this={rightEl}>
  {#if collapsed}
    <!-- Everything above, folded into one control. It keeps `.menu-toggle`
         because that is what tells the outside-click dismissal that this
         button owns the panel: without it, pressing it while the panel is up
         would close the panel *and* toggle it back open.
         It is lit for whatever OSC menu is open rather than for its own panel
         alone: while the bar is folded, every one of them was opened from a row
         in here, and a panel hanging off a button that looks untouched reads as
         a stray window. -->
    <button
      class="menu-toggle"
      data-cast-anchor
      data-tip={t('osc.more')}
      aria-label={t('osc.more')}
      class:active={openMenu !== null}
      onclick={() => onToggleMenu('more')}
    >
      <!-- A gear rather than the three dots this started as. The dots are the
           truthful signifier for "what did not fit", but nobody reads a control
           bar that way: what people expect behind a gear in a player is exactly
           what is behind this one — repeat, tracks, subtitles, where it is
           playing. The panel is named for that rather than for the overflow it
           technically is, so the icon and its heading agree.
           The one gear already in the player means something else (`.tv-gear`,
           the per-device profile in the cast panel) and is drawn as sliders, so
           the two do not collide. This is Material's own settings glyph, which
           fills ~19 of the 24-unit box — the size its neighbours are drawn to. -->
      <svg viewBox="0 0 24 24" fill="currentColor">
        <path d="M19.14 12.94c.04-.3.06-.61.06-.94 0-.32-.02-.64-.07-.94l2.03-1.58c.18-.14.23-.41.12-.61l-1.92-3.32c-.12-.22-.37-.29-.59-.22l-2.39.96c-.5-.38-1.03-.7-1.62-.94l-.36-2.54c-.04-.24-.24-.41-.48-.41h-3.84c-.24 0-.43.17-.47.41l-.36 2.54c-.59.24-1.13.57-1.62.94l-2.39-.96c-.22-.08-.47 0-.59.22L2.74 8.87c-.12.21-.08.47.12.61l2.03 1.58c-.05.3-.09.63-.09.94s.02.64.07.94l-2.03 1.58c-.18.14-.23.41-.12.61l1.92 3.32c.12.22.37.29.59.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54c.05.24.24.41.48.41h3.84c.24 0 .44-.17.47-.41l.36-2.54c.59-.24 1.13-.56 1.62-.94l2.39.96c.22.08.47 0 .59-.22l1.92-3.32c.12-.22.07-.47-.12-.61l-2.01-1.58zM12 15.6c-1.98 0-3.6-1.62-3.6-3.6s1.62-3.6 3.6-3.6 3.6 1.62 3.6 3.6-1.62 3.6-3.6 3.6z"/>
      </svg>
    </button>
    {#if openMenu === 'more'}
      <!-- Inside the cluster, which costs nothing: the panel is absolutely
           positioned and `.osc` is the nearest positioned ancestor, so it
           lands exactly where every other OSC panel does. -->
      <MoreMenu
        {showQueue}
        {showChapters}
        {showAudio}
        {showSubs}
        {showCast}
        {audioTag}
        {subTag}
        onPick={onToggleMenu}
        {onCycleLoop}
      />
    {/if}
  {:else}
    <button
      data-tip={withKey(t(LOOP_LABEL[player.loopMode]), 'loop')}
      aria-label={t(LOOP_LABEL[player.loopMode])}
      class:active={player.loopMode !== 'off'}
      onclick={onCycleLoop}
    >
      <svg viewBox="0 0 24 24">
        <path fill="currentColor" d="M17 7H7v3l-4-4 4-4v3h12v6h-2V7zM7 17h10v-3l4 4-4 4v-3H5v-6h2v4z"/>
        <!-- The digit goes in the gap between the two arrows (y 7–17 of the
             viewBox), which is exactly where Material's own repeat_one puts
             it — drawn as a path rather than a "1" glyph, since a glyph has
             no dependable center in the em square. -->
        {#if player.loopMode === 'one'}
          <path fill="currentColor" d="M13 15V9h-1l-2 1v1h1.5v4H13z"/>
        {/if}
      </svg>
    </button>
    {#if showQueue}
      <button
        class="menu-toggle"
        data-tip={t('osc.queue')}
        aria-label={t('osc.queue')}
        class:active={openMenu === 'queue'}
        onclick={() => onToggleMenu('queue')}
      >
        <!-- The bars share the chapter icon's rhythm exactly — same rows,
             same thickness — because the two sit side by side and any
             difference in pitch reads as a mistake rather than as a
             distinction. Two earlier attempts got the vertical placement
             wrong in opposite directions: a play mark hanging BELOW the last
             bar dropped the glyph's center to y=14 (against the box's 12),
             and a tighter pitch then lifted the bar group above its
             neighbour's.
             Everything horizontal here is on a 1.2-unit grid, which is what
             keeps the bars sharp: the 24-unit box renders into 20 px, so one
             unit is 5/6 px and only multiples of 1.2 land on a whole pixel —
             at 1x and, being multiples of 0.6 device px, at 2x as well.
             Off-grid edges bleed across two rows of pixels, which reads as
             bars that are both blurry and too thick, and a glyph in a
             different sub-pixel phase from its neighbour looks like a
             different weight. Hence 2.4 thick on rows 3.6 / 10.8 / 18, shared
             verbatim with the chapter icon.
             The play mark is centered on the last row and kept NARROW (4.8
             against 5.6 tall). A wide one read as another arrowhead beside
             the repeat icon, which carries one in the same corner — two
             right-pointing wedges side by side stop looking like two
             different controls. The ink it gives up is handed back to the
             bottom bar, whose row has to weigh as much as a full-width one or
             the whole glyph floats above its neighbour: measured 11.89
             against the chapter icon's 11.94, where the same mark over a
             short bar gave 11.73. -->
        <svg viewBox="0 0 24 24" fill="currentColor">
          <path d="M2.4 3.6h19.2v2.4H2.4zM2.4 10.8h19.2v2.4H2.4zM2.4 18h13.2v2.4H2.4zM16.8 16.4v5.6l4.8-2.8z"/>
        </svg>
      </button>
    {/if}
    {#if showChapters}
      <button
        class="menu-toggle"
        data-type="chapters"
        data-tip={t('osc.with_key', { label: t('osc.chapters'), key: hintPair('chapter_prev', 'chapter_next') })}
        aria-label={t('osc.chapters')}
        class:active={openMenu === 'chapter'}
        onclick={() => onToggleMenu('chapter')}
      >
        <!-- Drawn to fill the box like its neighbours rather than to the
             proportions of Material's own list glyph: that one occupies
             16×12 of the 24×24 viewBox where the loop is 18×20 and the mic
             18×18, and at a shared 20px it visibly sat smaller than both.
             Bars are 2.4 thick on rows 3.6 / 10.8 / 18 — the 1.2-unit grid
             explained on the queue icon, which shares these rows exactly so
             the two read as one family standing side by side. -->
        <svg viewBox="0 0 24 24" fill="currentColor">
          <path d="M8.4 3.6h13.2v2.4H8.4zM8.4 10.8h13.2v2.4H8.4zM8.4 18h13.2v2.4H8.4z"/>
          <circle cx="4.2" cy="4.8" r="1.8"/>
          <circle cx="4.2" cy="12" r="1.8"/>
          <circle cx="4.2" cy="19.2" r="1.8"/>
        </svg>
      </button>
    {/if}
    {#if showAudio}
      <button class="menu-toggle tagged" data-tip={audioTip} aria-label={audioTip} class:active={openMenu === 'audio'} onclick={() => onToggleMenu('audio')}>
        <span class="glyphbox" bind:offsetWidth={audioGlyph}>
        {@render tagged('fp-cut-audio', audioTag ? audioTagWidth : 0, audioGlyph, 'M12 3a9 9 0 0 0-9 9v7a2 2 0 0 0 2 2h3v-8H5v-1a7 7 0 1 1 14 0v1h-3v8h3a2 2 0 0 0 2-2v-7a9 9 0 0 0-9-9z')}
        {#if audioTag}<TrackTag badge={audioTag} corner bind:width={audioTagWidth} />{/if}
        </span>
      </button>
    {/if}
    {#if showSubs}
      <button class="menu-toggle tagged" data-tip={subTip} aria-label={subTip} class:active={openMenu === 'sub'} onclick={() => onToggleMenu('sub')}>
        <span class="glyphbox" bind:offsetWidth={subGlyph}>
        {@render tagged('fp-cut-sub', subTag ? subTagWidth : 0, subGlyph, 'M20 4H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2zM6 10h2v2H6v-2zm8 6H6v-2h8v2zm4 0h-2v-2h2v2zm0-4H10v-2h8v2z')}
        {#if subTag}<TrackTag badge={subTag} corner bind:width={subTagWidth} />{/if}
        </span>
      </button>
    {/if}
    {#if showCast}
      <!-- The accent while connected: the accent means on/selected, and a live
           cast session is a boolean "on". Local files and torrents (whose
           data may be a complete file on this disk — resolveCastSource
           answers, and an incomplete one refuses with the reason); a plain
           network stream cannot be served to the TV from a disk it is
           not on. -->
      <button
        class="menu-toggle"
        class:cast-on={cast.engaged}
        data-cast-anchor
        data-tip={t('cast.tip')}
        aria-label={t('cast.tip')}
        class:active={openMenu === 'cast'}
        onclick={() => onToggleMenu('cast')}
      >
        <svg viewBox="0 0 24 24"><path fill="currentColor" d="M21 3H3c-1.1 0-2 .9-2 2v3h2V5h18v14h-7v2h7c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zM1 18v3h3c0-1.66-1.34-3-3-3zm0-4v2c2.76 0 5 2.24 5 5h2c0-3.87-3.13-7-7-7zm0-4v2c4.97 0 9 4.03 9 9h2c0-6.08-4.93-11-11-11z"/></svg>
      </button>
    {/if}
  {/if}
  <button
    class="fs"
    bind:this={fsEl}
    data-tip={withKey(t(fullscreen ? 'bar.fullscreen_exit' : 'bar.fullscreen'), 'fullscreen')}
    aria-label={t(fullscreen ? 'bar.fullscreen_exit' : 'bar.fullscreen')}
    onclick={onToggleFullscreen}
  >
    {#if fullscreen}
      <svg viewBox="0 0 24 24"><path fill="currentColor" d="M5 16h3v3h2v-5H5v2zm3-8H5v2h5V5H8v3zm6 11h2v-3h3v-2h-5v5zm2-11V5h-2v5h5V8h-3z"/></svg>
    {:else}
      <svg viewBox="0 0 24 24"><path fill="currentColor" d="M7 14H5v5h5v-2H7v-3zm-2-4h2V7h3V5H5v5zm12 7h-3v2h5v-5h-2v3zM14 5v2h3v3h2V5h-5z"/></svg>
    {/if}
  </button>
  </div>
</div>

<style>  /* One edge per side of the window, 20px in, and everything that sits against
     a side ends on it: the seekbar and the timestamps (`.osc`'s padding), the
     *glyphs* at the ends of this row, the logo in the title bar, the track
     menus, the skip button, the torrent and room readouts, the OSD — and the
     system's own traffic lights and window buttons, which is why the line is
     20 rather than anything rounder: they are the two things here nobody gets
     to move. A button's glyph sits 11px inside its 36px box (fullscreen: 6 of
     box, 5 of path; volume: 8 and 2.5), so the row reaches 11px past the bar's
     padding for the glyphs to land on the line. It used to stop at the padding,
     which put the fullscreen glyph 35px in against a logo at 20 and a menu at
     24 — three edges on one side of the window.
     A margin on the row, not on the clusters: `avail` below is the row's own
     width, so the fold arithmetic sees the extra 22px by itself. */
  .controls {
    display: grid;
    grid-template-columns: 1fr auto 1fr;
    align-items: center;
    margin: 8px -11px 0;
  }

  .cluster {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .cl-left {
    justify-self: start;
  }

  .cl-center {
    justify-self: center;
    gap: 14px;
  }

  .cl-right {
    justify-self: end;
  }

  .controls button {
    background: transparent;
    border: none;
    border-radius: 8px;
    width: 36px;
    height: 34px;
    display: grid;
    place-items: center;
    color: #e8e8ec;
    cursor: pointer;
    padding: 0;
  }

  .controls button svg {
    width: 20px;
    height: 20px;
  }

  .controls button.play {
    width: 46px;
    height: 42px;
  }

  /* 32 rather than 30: every other box in the row is a multiple of 4 (20 for
     the ordinary controls, 24 for fullscreen), and rounding up also widens the
     gap to prev/next, which is the point of them being small. Those stay at 20
     — their glyph fills 12 of its 24 units, so a 24px box would render it 12px
     wide against play's 14.7 and the two would read as the same size. */
  .controls button.play svg {
    width: 32px;
    height: 32px;
  }

  .controls button:hover:not(:disabled) {
    background: rgba(255, 255, 255, 0.12);
  }

  /* The enabled glyph at half its opacity, same shape and size (prev at the first file, next at the
     last): on every bar style and in the mini player. */
  .controls button:disabled {
    opacity: 0.5;
    cursor: default;
  }

  .controls button.active {
    color: var(--accent-bar);
  }

  /* A white accent is the colour of every glyph here: what is on has a ground instead. */
  :global(html[data-accent-white]) .controls button.active,
  :global(html[data-accent-white]) .controls button.cast-on {
    background: rgba(255, 255, 255, 0.2);
  }

  /* The box the track tag's corner is measured from: the glyph's own, whatever size a bar gives it,
     not the button's, which is wider on a panel bar than on the minimal one. */
  .controls button.tagged .glyphbox {
    position: relative;
    display: grid;
  }

  /* The time readouts' look (SeekBar.svelte `.time`; on a panel bar Overrides.svelte's), at 1× as at
     any speed, in a box of the widest rung's width (`--speed-em`) plus the padding. */
  .controls button.speed {
    width: calc(var(--speed-em, 3) * 1em + 8px);
    padding: 0 4px;
    color: #e0e0e6;
    font-size: 12px;
    font-weight: 400;
    text-shadow: var(--ui-shadow);
  }

  /* The speed's menu hangs from this. */
  .speedwrap {
    position: relative;
    display: flex;
  }

  .controls button.leveling {
    width: 28px;
  }

  /* The box is the whole control under the pointer, thumb included (app.css, the range skin): the
     row's height here, so the cursor and the hover are one from the button's top to its bottom. */
  .volumebar {
    width: 90px;
    height: 34px;
    /* `--after` is the script's `VOLUME_BAR_AFTER`: the fit counts it. */
    margin: 0 var(--after, 6px) 0 2px;
  }

  /* White, as everything on the bar is: the shared skin (app.css) is the settings' own. */
  .volumebar::-webkit-slider-runnable-track {
    background: linear-gradient(
      to right,
      #ffffff var(--progress, 0%),
      rgba(255, 255, 255, 0.28) var(--progress, 0%)
    );
  }

  .volumebar::-webkit-slider-thumb {
    width: 12px;
    height: 12px;
  }

  .volumebar:focus-visible {
    outline: none;
  }

  /* The TV declared its volume fixed (or never reported one): the slider is
     disabled rather than silently inert, and keys/wheel raise the OSD saying
     volume lives on the TV's own remote. */
  .volumebar:disabled {
    opacity: 0.35;
    cursor: default;
  }

  /* The volume as a popup (the script's `volPopped`). Hung on the cluster,
     whose first child is the mute button: the popup is the button's width and
     stands on its top edge. Over the seekbar's row where it reaches it, and
     taking what is pressed there. */
  .cl-left.vol-popped {
    position: relative;
  }

  .volpop {
    position: absolute;
    left: 0;
    bottom: 100%;
    z-index: 5;
    width: 36px;
    /* The way from the button to the plate. */
    padding-bottom: 6px;
    /* Its own: a box without one does not hide the cursors of what it covers
       in version 2's engine, and the seekbar's pointing hand is under it. */
    cursor: default;
    animation: volpop-in 0.17s ease;
  }

  .volpop.closing {
    animation: volpop-out 0.17s ease forwards;
    pointer-events: none;
  }

  @keyframes volpop-in {
    from {
      opacity: 0;
      transform: translateY(8px);
    }
  }

  @keyframes volpop-out {
    to {
      opacity: 0;
      transform: translateY(8px);
    }
  }

  /* The card the bar's menus are (`.menu`, app.css); a theme restyles both. */
  .volplate {
    padding: 10px 0;
    border-radius: 10px;
    background: rgba(16, 16, 22, 0.94);
    border: 1px solid rgba(255, 255, 255, 0.08);
    box-shadow: 0 6px 20px rgba(0, 0, 0, 0.4);
  }

  .volslider {
    position: relative;
    width: 100%;
    cursor: pointer;
    outline-offset: 2px;
    /* A drag on it is the volume's, not a selection or a scroll. */
    touch-action: none;
    user-select: none;
  }

  .voltrack {
    position: absolute;
    left: 50%;
    width: 4px;
    margin-left: -2px;
    border-radius: 2px;
    background: rgba(255, 255, 255, 0.28);
  }

  .volfill {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0;
    border-radius: 2px;
    background: #ffffff;
  }

  .volknob {
    position: absolute;
    left: 50%;
    width: 12px;
    height: 12px;
    margin-left: -6px;
    border-radius: 50%;
    background: #ffffff;
    transition: transform 0.12s ease;
  }

  .volslider:hover .volknob,
  .volslider.dragging .volknob {
    transform: scale(1.25);
  }

  /* The "corners" glyph is drawn more compactly than the rest — even out the
     optical size */
  .controls button.fs svg {
    width: 24px;
    height: 24px;
  }

  /* The accent means on: a live cast session is a boolean "on", same rule as
     the focus rings. */
  .controls button.cast-on {
    color: var(--accent-bar);
  }

  .controls.mini .cluster.cl-left,
  .controls.mini .cluster.cl-right {
    display: none;
  }

  /* `.controls` is a `1fr auto 1fr` grid, so hiding the side clusters does not
     center what is left — the remaining cluster auto-places into the first
     column and the row sits against the left edge. The mini row is one item,
     so it gets a one-column grid. */
  .controls.mini {
    grid-template-columns: 1fr;
    justify-items: center;
    margin: 4px 0 0;
  }

  .controls.mini button.play {
    width: 38px;
    height: 34px;
  }

  .controls.mini button.play svg {
    width: 24px;
    height: 24px;
  }
</style>
