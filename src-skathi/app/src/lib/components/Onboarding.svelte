<script lang="ts">
  /// Onboarding's surface: a panel at the top right of the window, and a
  /// shield over the rest of it.
  ///
  /// The player behind the panel is the preview, so it has to look alive and
  /// must not be operated: the shield takes every pointer event below the
  /// title bar, which stays the window's own (the traffic lights, dragging).
  /// The panel is the one thing on it that answers.
  ///
  /// The shield is not deaf, though. It asks what lies under the pointer and
  /// answers for it:
  /// - over the picture (and the bar's empty parts) a drag moves the window
  ///   and a double click does what the viewer gave it (fullscreen by
  ///   default), as on the picture of a film; a single click does nothing,
  ///   except on the Habits step, where the click and the wheel do what was
  ///   just chosen there (a pause stops the sun, a seek moves the playhead,
  ///   with the player's OSD), so a habit can be tried at once;
  /// - over the seekbar the hover preview follows the pointer, and a press or
  ///   a drag moves the demo's playhead (the bar's made-up values and nothing
  ///   else: `scrubDemo`), under the pointing hand a film's seekbar has;
  /// - over any other control of the bar the cursor says "not here".
  ///
  /// **A few controls stay the viewer's**, because what they do is not the
  /// film's: fullscreen is the window's, and is one key or one traffic light
  /// away in any case; and when the demo has a sound, the volume is the
  /// viewer's real one (the mute button, the slider, and the wheel wherever
  /// it is the volume over a film); and on the Habits step play/pause, which pauses and resumes the
  /// sun as a click tried there does (`tryPause`), so the bar's own button is not the one thing
  /// that cannot do what the step is about. Those are not answered for by the shield; they are
  /// lifted over it. The bar is raised above the shield and made deaf whole
  /// (`pointer-events: none`), and a live control is given its ears back, so
  /// a press on it is an ordinary press on an ordinary button, with its own
  /// cursor, hover and tooltip, and everything else of the bar still falls
  /// through to the shield (`LIVE`, and the rules under `data-onboarding`).
  ///
  /// **The sound can be turned off from the panel itself**: a speaker beside
  /// the title, which is the bar's own mute and shows the same state. The
  /// bar's button is live too, but it is one glyph of nine on a bar the
  /// viewer has just been told not to operate; the thing that makes a sound
  /// has to carry its own switch where the eye already is.
  ///
  /// **The cursor is said twice, by the control and by the shield, and the
  /// two have to agree.** Skathi does not take the cursor from the element the
  /// page's hit test finds. Every painted box that declares a `cursor` is
  /// asked, the last painted one under the pointer wins, and `pointer-events:
  /// none` does not take a box out of that question: so over the lifted bar
  /// the answer is the deaf button's own (`pointer`, from Controls.svelte),
  /// whatever the shield under it says. For the one event of a press or a
  /// release the engine narrows the question to the boxes the event is for,
  /// the deaf ones drop out, and the shield's answer shows until the next
  /// frame. That was the pointing hand over controls that cannot be used,
  /// blinking to "not here" on a press. So each deaf control declares the
  /// demo's cursor itself (the rules under `data-onboarding`), and the shield
  /// declares the same one for the point the pointer is at (`under`).
  /// `getComputedStyle` of the topmost element is not evidence of any of
  /// this; the window's own cursor is (the host's `FPUI_PTR_TEST`).
  ///
  /// **It is one panel**, with the look and the accent on it. A step is a branch of the `{#if}` below
  /// and an entry in `ALL_STEPS` (onboarding-steps.ts); the frame around it (the title, the language,
  /// skip, done, and with a second step the dots, back and next) is this component's.
  import { windowPointerRefresh } from '$host/window';
  import { mainWindow } from '$host/window';

  import { IS_MAC } from '$lib/platform';
  import HabitsChoices from '$lib/components/HabitsChoices.svelte';
  import ImportChoices from '$lib/components/ImportChoices.svelte';
  import { importV1 } from '$lib/import-v1.svelte';
  import { DEMO_FRAME } from '$lib/demo-frame';
  import { hint, type ActionId } from '$lib/keys.svelte';
  import LookChoices from '$lib/components/LookChoices.svelte';
  import OnboardingMenuLater from '$lib/components/OnboardingMenuLater.svelte';
  import type { AppearanceKey } from '$lib/appearance';
  import { chrome, toggleFullscreen } from '$lib/chrome.svelte';
  import Glyph, { type GlyphName } from '$lib/components/start/Glyph.svelte';
  import { borderHeight, keepFocusInView } from '$lib/dom';
  import { demo } from '$lib/demo.svelte';
  import { onWheel } from '$lib/input.svelte';
  import { LANGUAGES, chooseLocale } from '$lib/locale-choice';
  import { playback, toggleMute } from '$lib/playback.svelte';
  import { locale, t } from '$lib/i18n.svelte';
  import type { OnboardingStep } from '$lib/onboarding-steps';
  import {
    finishOnboarding,
    holdPreview,
    hoverPreview,
    leftHabits,
    leavePreview,
    makeRoom,
    offersDefaultApp,
    onboarding,
    importReady,
    nextStep,
    prevStep,
    primaryStep,
    scrubDemo,
    tryPause,
    tryingHabits,
  } from '$lib/onboarding.svelte';
  import { clickAction, doubleInForce } from '$lib/video-click';
  import { windowPrefs } from '$lib/window-prefs.svelte';

  /// How long the seek preview stays up after its choice was touched.
  const PREVIEW_HOLD_MS = 6000;

  function touched(key: AppearanceKey) {
    // The preview's own choice shows the preview; so does anything that may
    // move it (the theme and the bar's style take it along while it follows).
    if (key === 'preview') holdPreview(true, PREVIEW_HOLD_MS);
    else if (onboarding.previewHeld) holdPreview(true, PREVIEW_HOLD_MS);
  }

  /// The languages in the panel's own control: two letters each, the name in full for whoever asks.
  const SHORT = { ru: 'RU', en: 'EN', zh: '中文' } as const;

  /// The shortcuts the last step names, as they are bound.
  const FIRST_KEYS: readonly ActionId[] = ['pause', 'fullscreen', 'open_file'];

  /// The context menu's first rows, as ContextMenu.svelte has them.
  const MENU_ROWS: readonly [GlyphName, 'ctx.file' | 'ctx.frame' | 'ctx.playback' | 'ctx.picture'][] = [
    ['file', 'ctx.file'],
    ['frame', 'ctx.frame'],
    ['play', 'ctx.playback'],
    ['colour', 'ctx.picture'],
  ];

  let panelEl = $state<HTMLElement | null>(null);

  /// A right click anywhere on the shield or the panel: the menu of one line that says the real one
  /// comes after the setup (OnboardingMenuLater.svelte).
  function menuLater(e: MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    onboarding.menuAt = { x: e.clientX, y: e.clientY };
  }

  /// The sun goes on when the Habits step goes, whatever took it away.
  $effect(() => {
    void onboarding.step;
    leftHabits();
  });

  /// The panel has the focus for as long as it is up: at its opening, and at
  /// a step whose button went with the one before.
  $effect(() => {
    void onboarding.step;
    if (panelEl && !panelEl.contains(document.activeElement)) panelEl.focus();
  });

  /// Tab goes round inside the panel: what lies behind it is a picture.
  function onPanelKey(e: KeyboardEvent) {
    if (e.code !== 'Tab' || !panelEl) return;
    const stops = [...panelEl.querySelectorAll<HTMLElement>('button:not(:disabled)')].filter((el) => !el.closest('.onb-ghosts'));
    const at = stops.indexOf(document.activeElement as HTMLElement);
    const end = e.shiftKey ? at <= 0 : at === stops.length - 1;
    if (!end || !stops.length) return;
    e.preventDefault();
    stops[e.shiftKey ? stops.length - 1 : 0].focus();
  }

  /// What the pointer is over, through the shield.
  type Under = 'seek' | 'control' | 'picture';
  /// The bar's controls other than the seekbar: what a press would operate.
  const CONTROLS = '.osc .controls button, .osc .volumebar, .osc .seekrow button';
  /// The controls that stay the viewer's (see above). The stylesheet below
  /// names the same ones. In a narrow window the volume slider is a popup
  /// over the mute button (Controls.svelte, `volPopped`): live with the rest
  /// of the volume, and over the seekbar's end while it is up.
  const LIVE = $derived(
    [
      '.fs',
      ...(demo.sound ? ['.vol', '.volumebar'] : []),
      ...(tryingHabits() ? ['.play'] : []),
    ].join(', '),
  );
  const POPUP = '.osc .controls .volpop';

  let shieldEl = $state<HTMLElement | null>(null);
  let under = $state<Under>('picture');

  /// The shield's cursor follows `under`, and `under` follows the pointer's
  /// last event: the engine chose the cursor for that event from the boxes as
  /// they were painted before it, so the first event on a new kind of place
  /// shows the cursor of the place the pointer came from, until the next one
  /// (measured on Windows: the pointing hand kept over the picture and over
  /// the bar's empty parts after one event off the seekbar, for as long as
  /// the pointer rested; the arrow with a second event). Once the shield's
  /// new class has been painted the host is asked to have the engine look
  /// again where the pointer is. A host without the call changes nothing.
  $effect(() => {
    void under;
    void scrubbing;
    requestAnimationFrame(() =>
      requestAnimationFrame(() => void windowPointerRefresh().catch(() => {})),
    );
  });

  function holds(el: Element | null, x: number, y: number): boolean {
    const r = el?.getBoundingClientRect();
    return !!r && r.width > 0 && x >= r.left && x < r.right && y >= r.top && y < r.bottom;
  }

  /// By the boxes, not by a hit test: the bar under the shield is deaf, and a
  /// hit test does not report what cannot be hit.
  function whatIsUnder(e: MouseEvent): Under {
    const { clientX: x, clientY: y } = e;
    // Before the seekbar, which it covers: only a popup that is deaf lets the
    // pointer through to the shield at all (a demo without a sound).
    if (holds(document.querySelector(POPUP), x, y)) return demo.sound ? 'picture' : 'control';
    if (holds(document.querySelector('.osc .seekwrap'), x, y)) return 'seek';
    for (const el of document.querySelectorAll(CONTROLS)) {
      if (holds(el, x, y)) return el.matches(LIVE) ? 'picture' : 'control';
    }
    return 'picture';
  }

  /// The root says onboarding is up, for the rules that lift the bar.
  $effect(() => {
    const root = document.documentElement;
    root.setAttribute('data-onboarding', '');
    return () => root.removeAttribute('data-onboarding');
  });
  $effect(() => {
    document.documentElement.toggleAttribute('data-onboarding-sound', demo.sound);
    return () => document.documentElement.removeAttribute('data-onboarding-sound');
  });
  /// …and that the Habits step is up, for the rule that gives play/pause its ears back.
  $effect(() => {
    document.documentElement.toggleAttribute('data-onboarding-habits', tryingHabits());
    return () => document.documentElement.removeAttribute('data-onboarding-habits');
  });

  /// The wheel over the picture or the bar: the player's own handler, which
  /// knows what a demo lets a wheel do (`onDemoWheel`), and nothing further up.
  function onShieldWheel(e: WheelEvent) {
    e.stopPropagation();
    onWheel(e);
  }

  /// A press on the picture that may become a drag of the window (the same
  /// 5px as the picture's own, `onVideoPointerDown`).
  let dragStart: { x: number; y: number } | null = null;
  /// A press on the seekbar is held: the playhead follows the pointer until
  /// the release, wherever over the shield it goes meanwhile.
  let scrubbing = $state(false);

  function onDown(e: PointerEvent) {
    e.stopPropagation();
    dragStart = null;
    pressAt = { x: e.clientX, y: e.clientY };
    dragged = false;
    under = whatIsUnder(e);
    if (e.button === 0 && under === 'seek') {
      scrubbing = true;
      // The drag stays the shield's past its edges where the engine can hold it.
      try {
        shieldEl?.setPointerCapture(e.pointerId);
      } catch {
        // then it ends at the edge
      }
      scrubDemo(e.clientX);
      hoverPreview(e.clientX, true);
      return;
    }
    if (e.button !== 0 || under !== 'picture') return;
    if (chrome.fullscreen || chrome.isMaximized) return;
    dragStart = { x: e.clientX, y: e.clientY };
  }

  function onMove(e: PointerEvent) {
    e.stopPropagation();
    if (scrubbing) {
      scrubDemo(e.clientX);
      hoverPreview(e.clientX, true);
      return;
    }
    under = whatIsUnder(e);
    if (under === 'seek') hoverPreview(e.clientX);
    else leavePreview();
    if (!dragStart) return;
    const dx = e.clientX - dragStart.x;
    const dy = e.clientY - dragStart.y;
    if (dx * dx + dy * dy > 25) {
      dragStart = null;
      dragged = true;
      void mainWindow.startDragging();
    }
  }

  function onUp(e: PointerEvent) {
    e.stopPropagation();
    dragStart = null;
    if (!scrubbing) return;
    scrubbing = false;
    under = whatIsUnder(e);
    if (under !== 'seek') leavePreview();
  }

  function onLeave() {
    dragStart = null;
    if (scrubbing) return;
    under = 'picture';
    leavePreview();
  }

  /// A press on the picture that the release ended where it began (within the drag's 5px) and that
  /// did not move the window: only such a press is a click. A drag of the window from the picture ends
  /// with no click at all on some systems and with one at the release on others.
  let pressAt: { x: number; y: number } | null = null;
  let dragged = false;

  function wasClick(e: MouseEvent): boolean {
    if (dragged || !pressAt) return false;
    const dx = e.clientX - pressAt.x;
    const dy = e.clientY - pressAt.y;
    return dx * dx + dy * dy <= 25;
  }

  /// The panel keeps the keyboard: a press on the picture behind it does not take Enter, Tab and
  /// the arrows away from its buttons.
  function keepPanelFocus() {
    if (panelEl && !panelEl.contains(document.activeElement)) panelEl.focus();
  }

  /// A click on the picture. On the Habits step it does what the viewer has just chosen there, so the
  /// choice can be tried (`video-click.ts`, as `onVideoClick`): a pause stops the sun and says so,
  /// fullscreen goes at once. Elsewhere a click does nothing: the picture is not the film's.
  function onClick(e: MouseEvent) {
    e.stopPropagation();
    keepPanelFocus();
    if (!tryingHabits() || whatIsUnder(e) !== 'picture' || !wasClick(e)) return;
    const does = clickAction(windowPrefs.clicks, e.detail);
    if (does === 'pause') tryPause();
    else if (does === 'fullscreen') void toggleFullscreen();
  }

  function onDblClick(e: MouseEvent) {
    e.stopPropagation();
    // The viewer who gave the double click no meaning has none here either. On every step, since
    // fullscreen is the window's; its two clicks have already done what clicks do.
    if (whatIsUnder(e) !== 'picture' || dragged) return;
    if (doubleInForce(windowPrefs.clicks) === 'fullscreen') void toggleFullscreen();
  }

  const swallow = (e: Event) => e.stopPropagation();

  /// The part of the panel that scrolls when the window is too low for it.
  let bodyEl = $state<HTMLElement | null>(null);

  /// **The panel is as tall as its tallest step, at every step**, so that the buttons and the window
  /// stay where they are on the way through. No constant knows that height (it is the language's, and
  /// grows with every choice added), so a step that is not shown lies out in `.onb-ghosts`, a box
  /// of no height, and is measured there. In a window with
  /// no room for the tallest the panel is as low as it must be, and a step scrolls only for itself.
  const heights = $state<Partial<Record<OnboardingStep, number>>>({});
  const most = (of: Partial<Record<OnboardingStep, number>>) =>
    Math.max(0, ...onboarding.steps.map((step) => of[step] ?? 0));
  const BODY_PAD = 12;
  const bodyPx = $derived(most(heights) ? Math.ceil(most(heights)) + BODY_PAD : 0);
  /// **A window too low for the panel is asked to be taller.** By what the
  /// panel is short of, measured on the panel: the choices' height is their
  /// language's and grows with every choice added, so no constant knows it.
  /// Looked at once the panel has faded in and the bar has come to rest, and
  /// again after each answer, because the first measure is taken against a
  /// bar that may not have been drawn yet; a few times and no more, so a
  /// screen with no room left is not asked for ever. Only at opening, at a
  /// step and on the way out of fullscreen (which has the size while it
  /// lasts): a window the viewer makes lower afterwards is theirs.
  let opened = false;
  $effect(() => {
    void onboarding.step;
    // Another language is another height.
    void locale();
    if (chrome.fullscreen) return;
    let tries = 0;
    let id: ReturnType<typeof setTimeout>;
    const look = () => {
      const short = bodyEl ? Math.ceil(bodyPx - bodyEl.clientHeight) : 0;
      if (short <= 0 || chrome.fullscreen) return;
      void makeRoom(short).then((grew) => {
        if (grew && ++tries < 3) id = setTimeout(look, 500);
      });
    };
    // Out of fullscreen the window is its own again only after the way out.
    id = setTimeout(look, opened ? 1100 : 400);
    opened = true;
    return () => clearTimeout(id);
  });

  /// A fullscreen change sends the interface away until the viewer next moves
  /// (`chrome.hushed`). Here the interface is the preview, and a change made
  /// from the keyboard would leave the panel over a bare picture: it comes
  /// back by itself once the transition is over, in both directions
  /// (`chrome.showcase`). It used to be asked back from here by a timer of
  /// the grace period's own length, 900 ms against 900 ms: when the timer
  /// won by a fraction of a millisecond the poke fell inside the grace, was
  /// not taken for activity, and the bars stayed away until the pointer moved.
  $effect(() => {
    chrome.showcase = true;
    return () => {
      chrome.showcase = false;
    };
  });
</script>

<!-- The context menu as it opens under the pointer: the menu's own rows (the global `.menu-item`,
     the real names and glyphs, the first one hovered) on the theme's plate, over the demo's picture,
     at four fifths of its size, and the system's arrow at its corner. Drawn, not the menu: nothing in
     it can be pressed. -->
{#snippet menuPicture()}
  <span class="onb-menu-pic" aria-hidden="true">
    <img class="onb-menu-ground" src={DEMO_FRAME} alt="" />
    <span class="onb-menu-at">
      <span class="ctxmenu onb-menu">
        {#each MENU_ROWS as [glyph, key], i (key)}
          <span class="menu-item onb-menu-row" class:hovered={i === 0}>
            <Glyph name={glyph} />
            <span class="onb-menu-label">{t(key)}</span>
            <svg class="onb-menu-caret" viewBox="0 0 16 16" width="14" height="14">
              <path d="M6 3.5 10.5 8 6 12.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </span>
        {/each}
      </span>
    </span>
    {#if IS_MAC}
      <!-- macOS's arrow as the landing page's mock-ups draw it (site, Icons.astro `i-cursor`): black,
           a white rim, the tail rounded. -->
      <svg class="onb-cursor mac" viewBox="0 0 11 18" width="13" height="21.3">
        <path d="M1.501 0.2601L9.884 8.6611C10.937 9.7171 10.19 11.5191 8.699 11.5191L7.475 11.519L8.6908 14.4067C8.9038 14.9127 8.9068 15.4727 8.6998 15.9817C8.4918 16.4917 8.0978 16.8897 7.5898 17.1027C7.3338 17.2097 7.0658 17.2637 6.7918 17.2637C5.9608 17.2637 5.2158 16.7687 4.8938 16.0027L3.616 12.965L2.784 13.7031C1.703 14.6591 0 13.8921 0 12.4481V0.8811C0 0.0971 0.947 -0.2949 1.501 0.2601Z" fill="#fff" />
        <path d="M0.9995 1.5292C0.9995 1.3982 1.1585 1.3322 1.2505 1.4252L9.1585 9.3502C9.5895 9.7822 9.2835 10.5192 8.6735 10.5192L5.9695 10.5177L7.7691 14.7936C7.9961 15.3336 7.7421 15.9546 7.2031 16.1806C6.6621 16.4076 6.0421 16.1546 5.8161 15.6156L3.9985 11.2917L2.1385 12.9392C1.7225 13.3072 1.0806 13.0507 1.0065 12.5274L0.9995 12.4262V1.5292Z" fill="#000" />
      </svg>
    {:else}
      <!-- Windows' arrow as the mock-ups draw it (`i-cursor-win`): white, a black edge. -->
      <svg class="onb-cursor win" viewBox="0 0 11 18" width="13" height="21.3">
        <path d="M1.1 1.5V15.6L4.5 12.5L6.8 17.2L8.9 16.2L6.7 11.6H10.4Z" fill="#fff" stroke="#000" stroke-width="1" stroke-linejoin="round" />
      </svg>
    {/if}
  </span>
{/snippet}

{#snippet content(step: OnboardingStep)}
  {#if step === 'look'}
    <LookChoices tight onTouch={touched} />
  {:else if step === 'import'}
    <ImportChoices />
  {:else if step === 'habits'}
    <HabitsChoices />
  {:else if step === 'done'}
    <!-- macOS: the player takes its video types when the step's button is pressed
         (`nextStep`), not when the switch moves. No card of its own: two short lines
         and the switch, so the step stays under the look's height. -->
    {#if IS_MAC && offersDefaultApp()}
      <div class="onb-default">
        <span class="onb-default-text">
          <span>{t('onb.default_app')}</span>
          <span class="onb-where">{t('onb.default_app_sub')}</span>
        </span>
        <button
          class="switch"
          class:on={onboarding.takeVideos}
          role="switch"
          aria-checked={onboarding.takeVideos}
          aria-label={t('onb.default_app')}
          onclick={() => (onboarding.takeVideos = !onboarding.takeVideos)}
        >
          <span class="switch-knob"></span>
        </button>
      </div>
    {/if}
    <div class="onb-next">
      <Glyph name="film" size={18} />
      <span>{t('onb.done_drop')}</span>
    </div>
    <div class="onb-next">
      <Glyph name="keys" size={18} />
      <div class="onb-keys">
        {#each FIRST_KEYS as id (id)}
          {#if hint(id)}
            <span class="onb-key"><span>{t(`keys.${id}` as 'keys.pause')}</span><kbd>{hint(id)}</kbd></span>
          {/if}
        {/each}
        <span class="onb-where">{t('onb.done_keys', { settings: t('set.title'), tab: t('set.tab_keys') })}</span>
      </div>
    </div>
    <div class="onb-next">
      <Glyph name="gear" size={18} />
      <span>{t('onb.done_look', { settings: t('set.title'), tab: t('set.tab_look') })}</span>
    </div>
    <div class="onb-next">
      <Glyph name="mouse" size={18} />
      <div class="onb-menu-text">
        <span>{t(IS_MAC ? 'onb.done_menu_mac' : 'onb.done_menu')}</span>
        {@render menuPicture()}
      </div>
    </div>
  {/if}
{/snippet}

<!-- svelte-ignore a11y_click_events_have_key_events -->
<div
  class="onb-shield"
  class:blocked={under === 'control' && !scrubbing}
  class:seek={under === 'seek' || scrubbing}
  role="presentation"
  bind:this={shieldEl}
  onclick={onClick}
  ondblclick={onDblClick}
  oncontextmenu={menuLater}
  onpointerdown={onDown}
  onpointermove={onMove}
  onpointerup={onUp}
  onpointercancel={onUp}
  onmouseleave={onLeave}
  onwheel={onShieldWheel}
></div>

<!-- The panel, over the lifted bar: a layer of the shield's own box that takes
     no events itself, with the panel in it. What reaches the panel stops
     there; it is not the picture's click. -->
<div class="onb-layer">
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <div
    class="onb-panel"
    role="dialog"
    tabindex="-1"
    aria-labelledby="onb-title"
    bind:this={panelEl}
    onkeydown={onPanelKey}
    onclick={swallow}
    ondblclick={swallow}
    onpointerdown={swallow}
    onpointerup={swallow}
    onwheel={swallow}
    oncontextmenu={menuLater}
  >
    <header class="onb-head">
      <div class="onb-line">
        <h2 class="onb-title" id="onb-title" aria-live="polite">{t(`onb.${onboarding.step}_title`)}</h2>
        {#if onboarding.first}<div class="segmented onb-langs" role="group" aria-label={t('set.language')}>
          {#each LANGUAGES as l (l.id)}
            <button
              class="segopt"
              class:sel={locale() === l.id}
              aria-pressed={locale() === l.id}
              aria-label={l.name}
              data-tip={l.name}
              lang={l.lang}
              onclick={() => chooseLocale(l.id)}>{SHORT[l.id]}</button
            >
          {/each}
        </div>{/if}
        {#if demo.sound}
          <button
            class="onb-tool onb-sound"
            class:off={playback.muted}
            aria-label={t('osc.sound')}
            aria-pressed={!playback.muted}
            data-tip={t('osc.sound')}
            onclick={toggleMute}
          >
            {#if playback.muted}
              <svg viewBox="0 0 24 24"><path fill="currentColor" d="M16.5 12A4.5 4.5 0 0 0 14 8v2.2l2.5 2.5v-.7zM19 12a7 7 0 0 1-1.2 3.9l1.5 1.5A9 9 0 0 0 21 12a9 9 0 0 0-7-8.8v2.1A7 7 0 0 1 19 12zM4.3 3L3 4.3 7.7 9H3v6h4l5 5v-6.7l4.3 4.2a6.9 6.9 0 0 1-2.3 1.2v2.1a9 9 0 0 0 3.7-1.8L20 21.7 21.3 20 4.3 3zM12 4L9.9 6.1 12 8.2V4z"/></svg>
            {:else}
              <svg viewBox="0 0 24 24"><path fill="currentColor" d="M3 9v6h4l5 5V4L7 9H3zm13.5 3A4.5 4.5 0 0 0 14 8v8a4.5 4.5 0 0 0 2.5-4zM14 3.2v2.1a7 7 0 0 1 0 13.4v2.1a9 9 0 0 0 0-17.6z"/></svg>
            {/if}
          </button>
        {/if}
        <!-- The way out of a later step. On the first one it is the footer's
             own button, where the later one has the way back. -->
        {#if !onboarding.first}
          <button
            class="onb-tool"
            aria-label={t(onboarding.last ? 'bar.close' : 'onb.skip')}
            data-tip={t(onboarding.last ? 'bar.close' : 'onb.skip')}
            onclick={() => void finishOnboarding()}
          >
            <Glyph name="cross" size={15} />
          </button>
        {/if}
      </div>
    </header>

    <div class="onb-body" style:flex-basis={bodyPx ? `${bodyPx}px` : 'auto'} bind:this={bodyEl} onfocusin={keepFocusInView}>
      {#key onboarding.step}
        <div class="onb-step" {@attach borderHeight((px) => (heights[onboarding.step] = px))}>{@render content(onboarding.step)}</div>
      {/key}
    </div>

    <!-- Not while the window is resized by hand: the panel's width is its own, so their heights do not change
         (`heights` keeps them), and Skathi restyles the whole page at every step of a live resize, these copies of
         the other steps with it, over half of onboarding's elements (KNOWN-ISSUES 89). Back at the release. -->
    <div class="onb-ghosts" aria-hidden="true">
      {#if !chrome.resizing}
        {#each onboarding.steps as step (step)}
          {#if step !== onboarding.step}
            <div class="onb-ghost" {@attach borderHeight((px) => (heights[step] = px))}>{@render content(step)}</div>
          {/if}
        {/each}
      {/if}
    </div>

    <footer class="onb-foot">
      <span class="onb-side">
        {#if onboarding.first}
          <button class="onb-btn quiet" onclick={() => void finishOnboarding()}>{t('onb.skip')}</button>
        {:else}
          <button class="onb-btn quiet" onclick={prevStep}>{t('onb.back')}</button>
        {/if}
      </span>
      {#if onboarding.steps.length > 1}
        <ol class="onb-dots" aria-label={t('onb.progress', { n: onboarding.index + 1, total: onboarding.steps.length })}>
          {#each onboarding.steps as step, i (step)}
            <li
              class="onb-dot"
              class:here={i === onboarding.index}
              aria-label={t(`onb.${step}_title`)}
              aria-current={i === onboarding.index ? 'step' : undefined}
            ></li>
          {/each}
        </ol>
      {/if}
      <span class="onb-side end">
        {#if importReady()}
          <button class="onb-btn quiet" onclick={nextStep}>{t('onb.import_later')}</button>
        {/if}
        <button class="onb-btn primary" disabled={importV1.busy || (onboarding.step === 'import' && importV1.reading)} onclick={() => void primaryStep()}>
          {t(importV1.busy ? 'onb.import_busy' : importReady() ? 'onb.import_go' : onboarding.last ? 'onb.done' : 'onb.next')}
        </button>
      </span>
    </footer>
  </div>
</div>

{#if onboarding.menuAt}
  <OnboardingMenuLater at={onboarding.menuAt} onclose={() => (onboarding.menuAt = null)} />
{/if}

<style>
  /* Below the title bar, over everything else of the player. Under the
     context menu (60) and the fullscreen veil (100). */
  .onb-shield {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0;
    top: var(--top-reach, 48px);
    z-index: 40;
    /* Its own, for the picture and the bar's empty parts, and for the event of
       a press anywhere on the deaf bar (see the script). */
    cursor: default;
  }

  /* Over a control of the bar that the demo does not let be used, and over
     its seekbar: the same cursors the controls themselves declare below. */
  .onb-shield.blocked {
    cursor: not-allowed;
  }

  .onb-shield.seek {
    cursor: pointer;
  }

  /* The bar over the shield, deaf, and its live controls hearing again (the
     script's `LIVE`). 41 is one over the shield; the bar has no z-index of its
     own otherwise, and gets it back when onboarding goes. */
  :global(html[data-onboarding] .osc) {
    z-index: 41;
    pointer-events: none;
  }

  /* While the volume's popup is up the bar stands over the panel as well (43):
     with the transport first the mute button is under the panel's column, and
     the panel, ending 10px over the bar, lay across the upper third of the
     slider. The popup is the thing in hand for as long as it is there. */
  :global(html[data-onboarding] .osc:has(.volpop)) {
    z-index: 43;
  }

  /* What cannot be used says so itself, steadily: a deaf box still answers
     for the cursor over it (see the script), so the control's own `pointer`
     has to go, and `:disabled`'s arrow with it. The seekbar keeps its own. */
  :global(html[data-onboarding] .osc .controls button),
  :global(html[data-onboarding] .osc .controls button:disabled),
  :global(html[data-onboarding] .osc .controls .volumebar),
  :global(html[data-onboarding] .osc .controls .volpop),
  :global(html[data-onboarding] .osc .controls .volslider),
  :global(html[data-onboarding] .osc .seekrow button) {
    cursor: not-allowed;
  }

  :global(html[data-onboarding] .osc .controls button.fs),
  :global(html[data-onboarding-habits] .osc .controls button.play),
  :global(html[data-onboarding-sound] .osc .controls button.vol),
  :global(html[data-onboarding-sound] .osc .controls .volumebar),
  :global(html[data-onboarding-sound] .osc .controls .volslider) {
    pointer-events: auto;
    cursor: pointer;
  }

  /* The popup's plate around its slider: a surface of the viewer's own, with
     the arrow, over a seekbar that says something else. On its way out it is
     deaf again, as anywhere (Controls.svelte). */
  :global(html[data-onboarding-sound] .osc .controls .volpop) {
    pointer-events: auto;
    cursor: default;
  }

  :global(html[data-onboarding-sound] .osc .controls .volpop.closing) {
    pointer-events: none;
  }

  /* The panel's layer: the shield's box, two over it (the bar is between),
     and deaf, so that only the panel in it is a surface. */
  .onb-layer {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0;
    top: var(--top-reach, 48px);
    z-index: 42;
    pointer-events: none;
  }

  /* The panel is a real surface: the arrow, whatever the shield is saying. */
  .onb-panel {
    cursor: default;
    pointer-events: auto;
  }

  /* Top right, clear of the control bar where the window is tall enough for
     that: the bar is what is being chosen, so it stays in view. In a window
     too low for both the panel keeps 240px and lies over the bar's top. */
  .onb-panel {
    position: absolute;
    top: 2px;
    right: 16px;
    width: 316px;
    max-width: calc(100% - 32px);
    max-height: max(calc(100% - var(--bar-reach, 122px) - 10px), min(240px, calc(100% - 16px)));
    box-sizing: border-box;
    display: flex;
    flex-direction: column;
    border-radius: var(--r3);
    border: 1px solid var(--plate-line);
    background: var(--plate);
    backdrop-filter: var(--plate-blur);
    box-shadow: var(--shade);
    color: var(--fg);
    animation: onb-in 0.3s ease;
  }

  @keyframes onb-in {
    from {
      opacity: 0;
    }
  }

  .onb-head {
    padding: 14px 17px 8px;
    flex: 0 0 auto;
  }

  /* A line of its own and not a wrapping row with the text under it: Skathi laid the first frames of
     that out with the text beside the title, and the panel grew by a line half a second later. */
  .onb-line {
    display: flex;
    align-items: center;
  }

  .onb-title {
    flex: 1 1 0;
    min-width: 0;
    margin: 0;
    font-size: 17px;
    line-height: 26px;
    font-weight: 600;
    letter-spacing: var(--tight1);
  }

  /* The language, small: most viewers have the right one already. */
  .onb-langs {
    flex: none;
    padding: 2px;
  }

  .onb-langs :global(.segopt) {
    flex: none;
    min-height: 22px;
    padding: 0 7px;
    font-size: 12px;
  }

  /* The sound's own switch (the bar's speaker, at the panel's scale) and the
     way out. */
  .onb-tool {
    flex: 0 0 auto;
    display: grid;
    place-items: center;
    width: 28px;
    height: 28px;
    margin: -1px -6px -1px 6px;
    padding: 0;
    border: 0;
    border-radius: var(--r1);
    background: transparent;
    color: var(--fg2);
    cursor: pointer;
  }

  .onb-tool:hover {
    background: var(--hover);
    color: var(--fg);
  }

  .onb-tool.off {
    color: var(--fg3);
  }

  .onb-sound svg {
    display: block;
    width: 18px;
    height: 18px;
  }

  /* The one part that scrolls: the title and the buttons stay in a window of
     any height. */
  .onb-body {
    box-sizing: border-box;
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    overflow-x: hidden;
    padding: 4px 17px 8px;
    scrollbar-width: thin;
  }

  .onb-step {
    animation: onb-in 0.18s ease;
  }

  /* Where the other steps are measured: the panel's own width and padding, no height, nothing painted,
     nothing to press or to focus. */
  .onb-ghosts {
    position: absolute;
    left: 0;
    right: 0;
    top: 0;
    height: 0;
    padding: 0 17px;
    overflow: hidden;
    visibility: hidden;
    pointer-events: none;
  }

  .onb-ghost {
    visibility: hidden;
  }

  .onb-foot {
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    padding: 8px 17px 14px;
  }

  .onb-next {
    display: flex;
    align-items: flex-start;
    gap: 12px;
    margin-bottom: 8px;
    padding: 11px 13px;
    border-radius: var(--r2);
    background: var(--card);
    font-size: 13px;
    line-height: 18px;
  }

  .onb-default {
    display: flex;
    align-items: center;
    gap: 12px;
    margin-bottom: 8px;
    padding: 0 13px;
    font-size: 13px;
    line-height: 18px;
  }

  .onb-default-text {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }

  .onb-next :global(.glyph) {
    color: var(--fg2);
  }

  .onb-menu-text {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  /* The picture: a strip of the demo's frame, the menu opened at a point near its left, two rows of
     it, cut by the strip's bottom as a screen would cut a part of it. Its height is what the step has
     under the look's (the tallest, 539px on macOS), in Russian on macOS, where this card has four
     lines: 96px was right while the look had its subtitle (the step 579 without it). */
  .onb-menu-pic {
    position: relative;
    display: block;
    height: 56px;
    border-radius: var(--r1);
    overflow: hidden;
    background: #050304;
  }

  .onb-menu-ground {
    position: absolute;
    left: -40%;
    top: -30px;
    width: 180%;
    height: auto;
    opacity: 0.85;
  }

  .onb-menu-at {
    position: absolute;
    left: 24px;
    top: 10px;
    animation: onb-menu-in 0.22s ease-out 0.5s backwards;
  }

  /* The menu's own plate and rows (`.ctxmenu` and `.menu-item` give the tokens), at four fifths. */
  .onb-menu {
    display: block;
    width: 236px;
    padding: 5px;
    border-radius: var(--r2);
    border: 1px solid var(--plate-line);
    background: var(--plate);
    backdrop-filter: var(--plate-blur);
    box-shadow: var(--shade);
    transform: scale(0.8);
    transform-origin: 0 0;
  }

  .onb-menu-row {
    display: flex;
    align-items: center;
    gap: 11px;
    cursor: default;
  }

  .onb-menu-row:hover {
    background: transparent;
  }

  .onb-menu-row.hovered {
    background: var(--fill);
  }

  .onb-menu-label {
    flex: 1 1 auto;
    min-width: 0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .onb-menu-caret {
    display: block;
    flex: none;
    color: var(--fg3);
  }

  .onb-menu-row.hovered .onb-menu-caret {
    color: var(--fg);
  }

  /* The arrow is there before the menu is, its tip a few px left of the menu's corner (24, 10) and a
     little under its top, so that it does not stand on the corner itself. The tip is 0.6px into the
     macOS arrow's box and 1.3, 1.8 into the Windows one's (the mock-ups' 11x18 drawn at 13x21.3). */
  .onb-cursor {
    position: absolute;
    display: block;
  }

  .onb-cursor.mac {
    left: 19.4px;
    top: 12.4px;
  }

  .onb-cursor.win {
    left: 18.7px;
    top: 11.2px;
  }

  @keyframes onb-menu-in {
    from {
      opacity: 0;
    }
  }

  .onb-keys {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 5px;
  }

  .onb-key {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
  }

  .onb-key kbd {
    flex: none;
    padding: 0 6px;
    border: 1px solid var(--line-hi);
    border-radius: 5px;
    color: var(--fg2);
    font-family: inherit;
    font-size: 12px;
    line-height: 16px;
  }

  .onb-where {
    color: var(--fg3);
    font-size: 12.5px;
  }

  /* Two sides of one width, so the dots stand in the middle whatever the
     buttons say; a side whose button is wider takes what it needs. */
  .onb-side {
    flex: 1 1 0;
    display: flex;
  }

  .onb-side.end {
    justify-content: flex-end;
  }

  .onb-dots {
    flex: none;
    display: flex;
    align-items: center;
    gap: 4px;
    margin: 0 8px;
    padding: 0;
    list-style: none;
  }

  .onb-dot {
    width: 6px;
    height: 6px;
    border-radius: 3px;
    background: rgba(255, 255, 255, 0.3);
  }

  .onb-dot.here {
    width: 18px;
    background: var(--accent-hi);
  }

  .onb-btn {
    min-height: 30px;
    padding: 0 12px;
    border: 0;
    border-radius: var(--r1);
    background: var(--fill);
    color: var(--fg);
    font-size: 13px;
    font-weight: 500;
    white-space: nowrap;
    cursor: pointer;
  }

  .onb-btn:hover {
    background: var(--fill-hover);
  }

  .onb-btn.primary {
    background: var(--accent-rest);
    color: var(--on-accent);
  }

  .onb-btn.primary:hover {
    background: var(--accent-hover);
  }

  .onb-btn.primary:active {
    background: var(--accent-press);
  }

  .onb-btn.quiet {
    background: transparent;
    color: var(--fg2);
  }

  .onb-btn.quiet:hover {
    background: var(--fill-hover);
    color: var(--fg);
  }

  /* A window the panel cannot have its height in. */
  @media (max-height: 430px) {
    .onb-head {
      padding: 8px 17px 4px;
    }

    .onb-foot {
      padding: 6px 17px 8px;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .onb-panel,
    .onb-menu-at,
    .onb-step {
      animation: none;
    }
  }
</style>
