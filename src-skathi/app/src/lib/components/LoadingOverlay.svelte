<script lang="ts">
  /// Shown while a network source is resolving and buffering — and while the
  /// room's own content is being opened, which is the longest of those waits
  /// and the one that used to show nothing at all. And, veiled, while mpv
  /// compiles the upscaler with the picture stopped (upscale.svelte.ts).
  ///
  /// It reports a real figure rather than a guess: mpv's `cache-buffering-state`
  /// is the cache fill and is *absent* while there is no cache yet, which means
  /// "still resolving" and not "0 %". Where there is no figure to report at all
  /// — a magnet resolve — it reports the one thing it does know, which is how
  /// long it has been going.
  import { formatTime } from '$lib/format';
  import { spin } from '$lib/loop';
  import Parts from './Parts.svelte';

  interface Props {
    /// The sentence under the title — what is being waited on right now.
    label: string;
    /// Why it is waiting: a torrent's peers and rate, or — while the room's own
    /// content is being opened — what this player is opening and why.
    /// A list is the parts of a line, drawn with `Parts`.
    sub: string | readonly string[] | null;
    /// When the wait began, for a wait with nothing to count but seconds. Zero
    /// for one that reports a figure of its own, where a clock adds nothing.
    since?: number;
    /// How much of it is done, 0..1, where somebody counts it.
    progress?: number | null;
    /// Dim what is underneath: for a wait over a picture that has stopped,
    /// where the frame left on screen is stale and often stretched.
    shade?: boolean;
    /// One thing the viewer can do about the wait, under the reason: the only
    /// part of the plate that takes a click.
    action?: { label: string; run: () => void } | null;
  }

  let { label, sub, since = 0, progress = null, shade = false, action = null }: Props = $props();

  /// Seconds on screen. A timer rather than something derived, because while a
  /// magnet resolves **nothing else on this box changes** — no percentage, no
  /// peer count, no rate — and a plate that never moves for ninety seconds is
  /// exactly what reads as a player that has hung rather than one still looking.
  let elapsed = $state(0);

  // Writes `elapsed` and never reads it: an effect that read its own state back
  // would re-register itself on every tick (the ScrollFade lesson), and here it
  // would also restart the interval a second at a time.
  $effect(() => {
    if (!since) {
      elapsed = 0;
      return;
    }
    const tick = () => {
      elapsed = Math.max(0, Math.round((Date.now() - since) / 1000));
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  });
</script>

<div class="overlay loading-overlay afloat" class:shade>
  <div class="loading-box">
    <span class="loading-spin" {@attach spin}></span>
    <!-- The two lines are ONE flex item, not two siblings of the spinner.
         That is what makes them share a left edge structurally instead of
         by an offset someone has to keep correct. -->
    <span class="loading-text">
      <!-- The clock rides in the title rather than under it: it is not a
           second fact about the wait, it is how long *this* wait has been
           going on, and on its own line it would read as a duration of
           something. -->
      <span class="loading-title"
        >{label}{#if since}<span class="loading-clock">{formatTime(elapsed)}</span>{/if}</span
      >
      <!-- Why it is waiting, when the answer is a swarm. Without it a
           torrent stall is indistinguishable from a hung player. -->
      {#if sub}
        <span class="loading-sub">{#if typeof sub === 'string'}{sub}{:else}<Parts line={sub} wrap />{/if}</span>
      {/if}
      {#if progress !== null}
        <span class="loading-bar"><span style="width: {Math.round(progress * 100)}%"></span></span>
      {/if}
      {#if action}
        <span class="loading-act"><button class="btn-fill" onclick={action.run}>{action.label}</button></span>
      {/if}
    </span>
  </div>
</div>

<style>
  /* Over the black field mpv shows before its first frame. No backdrop of its
     own: there is nothing underneath to dim. */
  .loading-overlay {
    pointer-events: none;
  }

  /* Over a stopped picture there is something to dim, and it is better dimmed:
     the frame left there is stale, and after a resize it is stretched. */
  .loading-overlay.shade {
    background: rgba(0, 0, 0, 0.55);
  }

  /* The shared floating-surface fill comes with a hairline and a shadow, and
     both halves are load-bearing: this fill is the start screen's own color,
     so without the border the plate is invisible exactly when a link has just
     been pasted — which is the moment it exists for. The shadow does the same
     job over video, where the border alone would be lost against a bright
     frame. */
  /* Icon column, text column — the layout every notification with a subtitle
     uses, and the reason is not taste. The first version wrapped a second line
     onto a new flex row and re-derived its left offset by hand; measured, that
     put the two lines 4px apart horizontally and 16px apart vertically, because
     `flex-wrap` makes `gap` a ROW gap as well and because the spinner is not the
     width it is declared to be (see .loading-spin). With the text as one item
     there is no offset left to compute, and nothing to keep in sync when the
     spinner or the gap changes. */
  .loading-box {
    display: flex;
    align-items: center;
    gap: 16px;
    padding: 15px 22px;
    border: 1px solid var(--plate-line);
    border-radius: var(--r3);
    background: var(--plate);
    backdrop-filter: var(--plate-blur);
    box-shadow: var(--shade);
    color: var(--fg);
    font-size: 14px;
  }

  .loading-text {
    display: flex;
    flex-direction: column;
    /* Title to subtitle, not paragraph spacing: they are one statement. */
    gap: 2px;
    min-width: 0;
    /* A librqbit error can be a sentence. Wrapping it inside the column keeps
       the wrapped lines aligned under the first, where a wrap at the box level
       would not be. */
    max-width: min(420px, calc(var(--win-w) - 96px));
  }

  .loading-title {
    line-height: 1.3;
    font-weight: 500;
  }

  /* Dimmer than the sentence it follows, because it is a measurement rather
     than part of it. The gap is a margin and not a space in the markup: the two
     are one line of text, and this way the distance is a chosen 7px rather than
     whatever the font's word space happens to be. */
  .loading-clock {
    margin-left: 7px;
    font-weight: 400;
    color: var(--fg3);
  }

  .loading-box > .loading-spin {
    width: 26px;
    height: 26px;
  }

  .loading-bar {
    display: block;
    width: 240px;
    max-width: 100%;
    height: 3px;
    margin-top: 8px;
    border-radius: 2px;
    overflow: hidden;
    background: var(--fill);
  }

  .loading-bar > span {
    display: block;
    height: 100%;
    border-radius: 2px;
    background: var(--accent-hi);
  }

  /* The state is the title ("waiting for data"); this is the evidence for it.
     Below rather than beside, because on one line the two read as a single
     sentence and stop being a state and its reason. */
  /* The plate lets every click through to the picture except this one. */
  .loading-act {
    margin-top: 10px;
    pointer-events: auto;
  }

  .loading-sub {
    color: var(--fg3);
    font-size: 13px;
    line-height: 1.35;
  }
</style>
