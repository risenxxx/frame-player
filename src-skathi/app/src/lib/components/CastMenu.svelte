<script lang="ts">
  /// The television picker: one row per set, merged by IP address.
  ///
  /// Discovery runs only while this panel is up — mounting *is* opening, so the
  /// browse starts in an effect here and its cleanup covers every way the panel
  /// closes (Escape, an outside click, a cast starting). Nothing multicasts at
  /// startup, which is the rule that keeps the app from asking for Local
  /// Network permission before anyone has asked to cast.
  import {
    airplaySummary,
    cast,
    castCurrentFile,
    castOverAirPlay,
    castStateLabel,
    deviceKind,
    deviceProfile,
    deviceSummary,
    disconnectCast,
    pinnedUnavailable,
    plannedTransport,
    setDeviceTransport,
    startCastDiscovery,
    stopCastDiscovery,
    type TvDevice,
  } from '$lib/cast.svelte';
  import {
    airplayMode,
    airplayRefusals,
    forgetRefusals,
    setAirPlayMode,
    type AirPlayMode,
    type PictureKind,
  } from '$lib/airplay-choice';
  import { t } from '$lib/i18n.svelte';
  import Parts from './Parts.svelte';
  import { IS_MAC } from '$lib/platform';
  import CastIcon from './CastIcon.svelte';
  import MenuBack from './MenuBack.svelte';
  import MenuBody from './MenuBody.svelte';

  interface Props {
    close: () => void;
    /// Which row is running a check. The report itself is a dialog the page
    /// owns, so the run is started from there.
    diagBusy: string | null;
    onDiagnose: (device: TvDevice) => void;
  }

  let { close, diagBusy, onDiagnose }: Props = $props();

  /// The search has been going long enough to say something about it. The panel
  /// must not announce failure while it is still looking: on macOS the system's
  /// Local Network prompt is usually still on screen at six seconds.
  let castSearchLong = $state(false);
  /// Which device row has its profile expanded. One at a time: two open rows in
  /// a panel this size read as a form rather than a list of televisions.
  let tvSettingsFor = $state<string | null>(null);

  $effect(() => {
    if (cast.active) return;
    startCastDiscovery();
    castSearchLong = false;
    tvSettingsFor = null;
    const timer = setTimeout(() => (castSearchLong = true), 6000);
    return () => {
      clearTimeout(timer);
      stopCastDiscovery();
    };
  });

  /// The rows' second lines, read again when what they depend on is changed by hand (the revisions).
  function summaryOf(device: Parameters<typeof deviceSummary>[0]): string[] {
    void cast.profileRevision;
    return deviceSummary(device);
  }

  function airplayLine(): string[] {
    void cast.airplayRevision;
    return airplaySummary();
  }
</script>

{#snippet gearGlyph()}
  <svg
    viewBox="0 0 24 24"
    width="15"
    height="15"
    fill="none"
    stroke="currentColor"
    stroke-width="1.7"
    stroke-linecap="round"
    aria-hidden="true"
  >
    <path d="M4 8h8.4M17.6 8H20M4 16h4.4M13.6 16H20" />
    <circle cx="15" cy="8" r="2.6" />
    <circle cx="11" cy="16" r="2.6" />
  </svg>
{/snippet}

<div class="menu castmenu">
  <MenuBody>
    <MenuBack />
    <div class="menu-title">{t('cast.title')}</div>
    {#if cast.active}
      <div class="cast-current">
        {#if cast.kind}<CastIcon kind={cast.kind} size={26} />{/if}
        <span class="cast-text">
          <span class="cast-name">{cast.deviceName}</span>
          <span class="cast-state">{castStateLabel()}</span>
        </span>
      </div>
      <button
        class="menu-item"
        onclick={() => {
          close();
          void disconnectCast();
        }}
      >
        {t('cast.disconnect')}
      </button>
    {:else}
      {#each cast.tvs as device (device.key)}
        <!-- One row per television, however many protocols reach it. The
             second line states the consequence for the open file; the gear
             holds the per-device profile, which is where the protocol names
             live for whoever came looking for them. -->
        <div class="tv-row">
          <button
            class="menu-item cast-device"
            onclick={() => {
              close();
              void castCurrentFile(device);
            }}
          >
            <CastIcon kind={deviceKind(device)} />
            <span class="cast-text">
              <span class="cast-name">{device.name}</span>
              <span class="cast-model">
                <Parts line={summaryOf(device)} />
              </span>
            </span>
          </button>
          {#if cast.dlnaSweeping && !device.dlna}
            <div
              class="tv-sweep"
              data-tip={t('cast.looking_for_transports')}
              aria-label={t('cast.looking_for_transports')}
            ></div>
          {:else if device.cast && device.dlna}
            <button
              class="tv-gear"
              class:open={tvSettingsFor === device.key}
              aria-label={t('cast.transport_settings')}
              data-tip={t('cast.transport_settings')}
              onclick={() =>
                (tvSettingsFor = tvSettingsFor === device.key ? null : device.key)}
            >
              {@render gearGlyph()}
            </button>
          {/if}
        </div>
        {#if tvSettingsFor === device.key}
          <!-- Expanded in place rather than in a second floating panel: a
               panel hoisted out of this one would need the submenu's hover
               bridge, its click guards and its drill-down fallback for a
               window too narrow to hold two — all of that for one control. -->
          <div class="tv-settings">
            <!-- Two blocks, in the order a person needs them: the choice
                 with its explanation directly under it, then — behind a
                 hairline, so it reads as a different subject — the way out
                 when the choice is not the problem. The check used to sit
                 between the control and its own hint, which split one
                 thought in half. -->
            <div class="tv-block">
              <div class="tv-settings-label">{t('cast.transport')}</div>
              <div class="segmented">
                {#each [['auto', t('cast.transport_auto')], ['dlna', t('cast.transport_dlna')], ['cast', t('cast.transport_cast')]] as [value, label] (value)}
                  <button
                    class="segopt"
                    class:sel={(cast.profileRevision, deviceProfile(device).transport === value)}
                    onclick={() => setDeviceTransport(device, value as 'auto' | 'cast' | 'dlna')}
                  >
                    {label}
                  </button>
                {/each}
              </div>
              <div class="tv-settings-hint">
                {#if pinnedUnavailable(device)}
                  {t('cast.transport_unavailable')}
                {:else if deviceProfile(device).transport === 'auto'}
                  {plannedTransport(device) === 'dlna'
                    ? t('cast.transport_auto_dlna')
                    : t('cast.transport_auto_cast')}
                {/if}
              </div>
            </div>
            <!-- The row says what the button is FOR. "Проверить устройство"
                 on its own is a button whose purpose a viewer has to guess;
                 the question in front of it is the whole affordance, and the
                 action shrinks to a link-sized thing beside it. -->
            <div class="tv-block tv-trouble">
              <span class="tv-trouble-q">{t('cast.trouble')}</span>
              <button
                class="tv-check"
                disabled={diagBusy === device.key}
                onclick={() => onDiagnose(device)}
              >
                {diagBusy === device.key ? t('cast.diagnosing') : t('cast.diagnose')}
              </button>
            </div>
          </div>
        {/if}
      {:else}
        <!-- **Never a verdict while the search is still running.** The
             first version said "no devices found" after six seconds, which
             is exactly when a permission prompt is still on screen waiting
             to be answered — so the panel announced failure at the moment
             the viewer was in the middle of fixing it, and the only way
             forward was to close it and open it again. It now says what is
             true: still looking, and an allowed prompt will be picked up. -->
        <div class="cast-empty">
          <span class="cast-spin"></span>
          {castSearchLong ? t('cast.still_looking') : t('cast.searching')}
        </div>
      {/each}
      {#if IS_MAC && cast.airplayRoutes}
        <!-- AirPlay is one row, not one per television: macOS lists its
             receivers only in its own picker, so this row opens that list.
             It is anchored to the bar's button rather than to the row: the
             system decides the side itself (below, unless the screen has no
             room), so from a row above the seekbar it opened over the
             seekbar and grew down across it as receivers arrived. From the
             button it opens below the window, or — fullscreen, or a window
             at the bottom of the screen — above the button, growing up. The
             rectangles are read before the panel closes. -->
        <div class="tv-row">
          <button
            class="menu-item cast-device"
            onclick={(e) => {
              const button = document.querySelector('[data-cast-anchor]');
              const b = button?.getBoundingClientRect();
              const r = b && b.width > 0 ? b : e.currentTarget.getBoundingClientRect();
              close();
              void castOverAirPlay({ x: r.left, y: r.top, w: r.width, h: r.height });
            }}
          >
            <CastIcon kind="airplay" />
            <span class="cast-text">
              <span class="cast-name">{t('cast.airplay_row')}</span>
              <span class="cast-model"><Parts line={airplayLine()} /></span>
            </span>
          </button>
          <button
            class="tv-gear"
            class:open={tvSettingsFor === 'airplay'}
            aria-label={t('cast.airplay_settings')}
            data-tip={t('cast.airplay_settings')}
            onclick={() => (tvSettingsFor = tvSettingsFor === 'airplay' ? null : 'airplay')}
          >
            {@render gearGlyph()}
          </button>
        </div>
        {#if tvSettingsFor === 'airplay'}
          <!-- One setting for every AirPlay receiver, since the system's list
               is where a receiver is chosen; what each one has been found to
               refuse is shown under it, by the name it announces. -->
          {@const mode = (cast.airplayRevision, airplayMode())}
          {@const known = (cast.airplayRevision, Object.entries(airplayRefusals()))}
          <div class="tv-settings">
            <div class="tv-block">
              <div class="tv-settings-label">{t('cast.transport')}</div>
              <div class="segmented">
                {#each [['auto', t('cast.airplay_mode_auto')], ['tracks', t('cast.airplay_mode_tracks')], ['original', t('cast.airplay_mode_original')]] as [value, label] (value)}
                  <button
                    class="segopt"
                    class:sel={mode === value}
                    onclick={() => {
                      setAirPlayMode(value as AirPlayMode);
                      cast.airplayRevision++;
                    }}
                  >
                    {label}
                  </button>
                {/each}
              </div>
              <div class="tv-settings-hint">
                {mode === 'tracks'
                  ? t('cast.airplay_mode_tracks_hint')
                  : mode === 'original'
                    ? t('cast.airplay_mode_original_hint')
                    : t('cast.airplay_mode_auto_hint')}
              </div>
            </div>
            {#each known as [name, kinds] (name)}
              <div class="tv-block tv-trouble">
                <span class="tv-trouble-q">
                  {t('cast.airplay_known', {
                    name,
                    what: (['sd', 'uhd', 'hdr'] as PictureKind[])
                      .filter((k) => kinds[k])
                      .map((k) => t(`cast.airplay_kind_${k}`))
                      .join(', '),
                  })}
                </span>
                <button
                  class="tv-check"
                  onclick={() => {
                    forgetRefusals(name);
                    cast.airplayRevision++;
                  }}
                >
                  {t('cast.airplay_forget')}
                </button>
              </div>
            {/each}
          </div>
        {/if}
      {/if}
      <!-- The number-one cause of "casting doesn't work" is the network,
           not the code, so the panel says so up front: the Defender prompt
           before the first cast, and the usual reasons a TV is invisible
           once the search has clearly come up dry. -->
      <!-- Three ages of the same panel. Before anything is known: the
           platform's permission warning, so the prompt is expected rather
           than a surprise. Once the search has run a while with nothing:
           what to do about it. Only after discovery has been rebuilt a few
           times — by then a granted prompt would have taken effect — the
           reasons a television is genuinely invisible. -->
      <div class="cast-hint">
        {#if cast.tvs.length}
          {IS_MAC ? t('cast.perm_warn_mac') : t('cast.firewall_warn')}
        {:else if cast.rebuilds >= 2}
          {t('cast.empty_hint')}
        {:else if castSearchLong}
          {IS_MAC ? t('cast.perm_wait_mac') : t('cast.perm_wait_win')}
        {:else}
          {IS_MAC ? t('cast.perm_warn_mac') : t('cast.firewall_warn')}
        {/if}
      </div>
    {/if}
  </MenuBody>
</div>

<style>
  .cast-model {
    font-size: 12.5px;
    color: var(--fg3);
  }

  .tv-row {
    display: flex;
    align-items: stretch;
  }

  .tv-row .cast-text,
  .tv-row .cast-name,
  .tv-row .cast-model {
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  /* Same footprint as the gear, so nothing shifts when one replaces the other. */
  .tv-sweep {
    display: flex;
    align-items: center;
    align-self: center;
    width: 39px;
    height: 15px;
    justify-content: center;
  }

  .tv-sweep::after {
    content: '';
    width: 12px;
    height: 12px;
    border-radius: 50%;
    border: 2px solid var(--line-hi);
    border-top-color: var(--fg);
    animation: spin 0.8s linear infinite;
  }

  .tv-gear {
    display: flex;
    align-items: center;
    padding: 0 12px;
    background: none;
    border: none;
    cursor: pointer;
    /* Three strengths in color, never opacity: a thin glyph re-rasterises
       when it leaves full opacity, and in WebKit that reads as a twitch. */
    color: var(--fg3);
  }

  .tv-row:hover .tv-gear {
    color: var(--fg2);
  }

  /* Deliberately not `.btn-outline`: that button is 15px with 20px of padding,
     which inside a 280px panel row reads as the panel's main action rather
     than as a way out of a rare problem. The question beside it carries the
     meaning; this only has to be pressable. */
  .tv-check {
    flex: none;
    background: transparent;
    border: 1px solid var(--line-hi);
    border-radius: var(--r1);
    padding: 3px 10px;
    color: var(--fg);
    font-size: 12.5px;
    cursor: pointer;
  }

  .tv-check:hover:not(:disabled) {
    background: var(--card-hi);
    border-color: rgba(255, 255, 255, 0.3);
    color: var(--fg);
  }

  .tv-check:disabled {
    color: var(--fg3);
    cursor: default;
  }

  .cast-current {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 4px 14px 8px;
    /* Explicit: this is a bare div, not a .menu-item button, so it inherits
       the document's default (black) rather than the menu's text color —
       which is exactly how the device name shipped unreadable. */
    color: var(--fg);
  }

  .cast-name {
    font-size: 13.5px;
    font-weight: 500;
  }

  .cast-state {
    font-size: 12.5px;
    color: var(--fg3);
  }

  .cast-spin {
    /* Centred on the label by the row's `align-items` rather than nudged down
       with `vertical-align`, which needs a line box: Skathi does not have one.
       The flex row also drops the space after the spinner that an inline row
       kept, so the margin takes that space in: 7px + one space of 12.5px text
       (3px in WebKit) = 10px. */
    flex: none;
    width: 11px;
    height: 11px;
    margin-right: 10px;
    border-radius: 50%;
    border: 2px solid var(--line-hi);
    border-top-color: var(--fg);
    animation: spin 0.8s linear infinite;
  }

  .cast-empty {
    display: flex;
    align-items: center;
    padding: 10px 14px;
    font-size: 12.5px;
    color: var(--fg3);
  }

  /* `.cast-hint` lives in app.css: the track menu says the same kind of thing
     about a DLNA session and was rendering it unstyled. */

  /* Takes the panel's width rather than proposing one. The panel is as wide
     as its longest row, and a paragraph's longest row is the whole paragraph
     on one line: the AirPlay hint alone asked for more than the 520px cap, so
     opening the gear took the panel from 314px to its ceiling (css.md). The
     rows above decide the width; these hints wrap inside it. */
  .tv-settings {
    contain: inline-size;
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 4px 14px 12px;
    color: var(--fg);
  }

  .tv-settings-label {
    font-size: 12.5px;
    color: var(--fg3);
  }

  .tv-settings-hint {
    font-size: 12.5px;
    line-height: 1.4;
    color: var(--fg3);
  }

  /* The expanded row is two subjects, and the hairline is what says so: the
     choice with its explanation, then the way out when the choice is not the
     problem. */
  .tv-block {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  /* Written to win rather than left to source order: `.tv-block` sets a column
     and this element carries both classes, which is the two-class trap that has
     already cost this project two bugs. */
  .tv-block.tv-trouble {
    flex-direction: row;
    align-items: baseline;
    justify-content: space-between;
    gap: 10px;
    padding-top: 10px;
    border-top: 1px solid var(--line);
  }

  .tv-trouble-q {
    font-size: 12.5px;
    color: var(--fg3);
  }

  /* Written to win against .menu-item's display: block (the two-class lesson:
     a lone modifier class of equal weight loses to source order). */
  .menu-item.cast-device {
    display: flex;
    align-items: center;
    gap: 10px;
  }

  /* The name over its consequence line, beside the icon. `min-width: 0` is
     what lets the two ellipsize instead of widening the row (css.md). */
  .cast-text {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 2px;
    min-width: 0;
  }

  /* Without this the long consequence line grows the row instead of
     ellipsizing, and the panel sprouts a horizontal scrollbar — min-width: auto
     is the flex default and every ancestor between the label and the fixed box
     needs it cleared. */
  .tv-row > .menu-item.cast-device {
    flex: 1;
    min-width: 0;
  }

  /* Written to beat the container's own hover: Svelte scopes the descendant
     selector with a free :where(), so `.tv-row:hover .tv-gear` outweighs a bare
     `.tv-gear:hover` and the glyph would never reach full strength. */
  .tv-row:hover .tv-gear:hover,
  .tv-gear.open {
    color: var(--fg);
  }
  .menu.castmenu {
    min-width: 340px;
    --menu-cap: 380px;
  }
</style>
