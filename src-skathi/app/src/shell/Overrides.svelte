<!-- Version 1's stylesheet as Skathi needs it written. Each rule makes Skathi draw what WebKit and
     WebView2 draw from `src/` unchanged; none of them reaches version 1, which never loads this file.
     Measured against the same build in Playwright WebKit and Chromium (ui-port REPORT section 32). -->
<style>
  /* FPUI_GLASS (prototype): the control bar as a rounded glass panel over the video. The panel's
     tint and rim are the page's in every mode; what is behind it is the mode's:
     - css:    backdrop-filter, Skathi's snapshot of its own frame;
     - slang:  --shading: liquid-plus(...) (shaders/liquid-plus.slang), the default;
     - native: an NSVisualEffectView under the page at the bar's box (<sk-layer name="glass">);
     - mpv:    a blurred copy drawn into mpv's own drawable at the bar's box (<sk-layer name="glass">). */
  :global(html[data-glass] .osc) {
    left: 16px;
    right: 16px;
    bottom: 16px;
    padding: 6px 16px 10px;
    border-radius: 18px;
    /* Tint and rim over the glass; the env-free knobs for tuning by eye. */
    background: var(--glass-tint, rgba(255, 255, 255, 0.04));
    border: 1px solid var(--glass-rim, rgba(255, 255, 255, 0.18));
  }
  :global(html[data-glass-shown] .osc.hidden) {
    opacity: 1;
    transform: none;
  }
  :global(html[data-glass-shown] .osc.gone) {
    visibility: visible;
  }
  :global(html[data-glass] .osc .oscscrim) {
    display: none;
  }
  :global(html[data-glass] .player.mini .osc) {
    left: 6px;
    right: 6px;
    bottom: 6px;
    padding: 2px 8px 4px;
    border-radius: 12px;
  }
  :global(html[data-glass='css'] .osc) {
    backdrop-filter: blur(24px);
  }
  /* The bar drawn by a Slang backdrop effect over the default route, the video composited under
     the page as the video layer's picture (Skathi's Layer::picture, backdrop.rs). */
  /* The default glass (glass9's "C1+/2px+smoke" with the darkening of 2026-11-26, the user's pick
     "N8r0"): liquid-plus.slang, an inward refracting rim over a 2px-blurred clear panel, darkened in
     OKLab by the picture's brightness around each pixel (edge-aware, raised toward the bar's
     brightest region). The four arguments before the last are the video's picture rectangle; this
     rule has the "whole bar" one until glass-content.ts writes the real one (it also takes
     FPUI_GLASS_SHADING). The last is `isolate`, a lone bright blob's own darkening: 2, decided by the
     blurred picture (glass-content.ts, FPUI_GLASS_ISOLATE). */
  /* A start with a file given to the process (shell/start-cover.ts `installStartBase`, Windows): the base
     under the page is the video layer's black, not the start screen's dark, until the file is open. */
  :global(html[data-start-file] .player.no-video) {
    background: #000;
  }
  :global(html[data-glass='slang'] .osc),
  :global(html[data-glass='slang'] .start-glass) {
    --shading: liquid-plus(40px, 14px, 0.08, 3px, 0.6, 2px, 0.6, 24px, 1.25, 0.25, 1, 0, 3, 1, 0.75, 1, -100000px, -100000px, 100000px, 100000px, 2);
  }
  /* glass5: bar layouts (FPUI_GLASS_BAR_LAYOUT). `symmetric`: the top inset over the time row
     matches the bottom inset under the controls (whose 34px buttons leave ~8px under the icons).
     `compact`: the times on the seekbar's line, the controls row tighter. */
  :global(html[data-glass][data-bar='symmetric'] .osc) {
    padding-top: 21px;
  }
  :global(html[data-glass][data-bar='compact'] .osc) {
    padding: 8px 16px 3px;
  }
  :global(html[data-glass][data-bar='compact'] .osc .seekrow) {
    flex-wrap: nowrap;
  }
  :global(html[data-glass][data-bar='compact'] .osc .seekwrap) {
    order: 2;
    flex: 1 1 auto;
    margin: 0 10px;
  }
  :global(html[data-glass][data-bar='compact'] .osc .seekrow .time:first-child) {
    order: 1;
    margin-right: 0;
  }
  :global(html[data-glass][data-bar='compact'] .osc .seekrow .time:last-child) {
    order: 3;
  }
  :global(html[data-glass][data-bar='compact'] .osc .controls) {
    margin-top: 0;
  }
  :global(html[data-glass][data-bar='compact'] .osc .controls button) {
    height: 30px;
  }
  /* glass6: `v1` / `v1-dark` (FPUI_GLASS_BAR_LAYOUT), a mock of a layout the user picked: times
     above a thick accent seekbar, transport + volume (and speed) on the left, every other control
     of ours on the right in its usual order. `v1-dark`: the same over a darker tint. */
  :global(html[data-glass][data-bar^='v1'] .osc) {
    /* 7px under the controls row: its glyphs sat optically closer to the bottom
       edge than the times to the top (by measurement 17 against 18.5). */
    padding: 14px var(--pad-x) var(--pad-b);
    border-radius: var(--panel-r);
  }
  /* The panel's own measures, as variables: the controls' row and the corners of its two end
     buttons are counted from them (below, "one edge"). */
  :global(html[data-glass][data-bar^='v1'] .osc) {
    --panel-r: 18px;
    --pad-x: 22px;
    --pad-b: 7px;
  }
  :global(html[data-glass][data-bar='v1-dark'] .osc) {
    background: rgba(10, 10, 14, 0.72);
  }
  :global(html[data-glass][data-bar^='v1'] .osc .seekrow .time),
  :global(html[data-glass][data-bar^='v1'] .osc .controls button.speed) {
    font-size: 14px;
    color: #fff;
  }
  :global(html[data-glass][data-bar^='v1'] .osc .seekwrap) {
    margin-top: 6px;
    /* The v1 knob and track, as SeekBar.svelte's vars. */
    --track-h: 6px;
    --knob: 14px;
  }
  /* The hover preview (the frame, the time, the chapter's title) sits whole above the bar, 8px clear
     of its top edge, whatever the knob's size. Hung 31px above the seekbar's bottom it ended 24.5px
     below that edge: with a chapter the time's line lay across the edge (in the mini player the
     chapter's did), and the line under it shared a row with the bar's own time readouts, which a
     long title ran into at either end. Two lines do not fit between the edge and the knob without
     that (31.6px of text in 35), so the preview goes up rather than down.
     The preview's box is the seekbar's (`position: static` on it does not hand the preview to the
     bar in Skathi, measured), so the way up is counted: the seekbar's own height (`100%`), then
     `--bar-head`, what the bar has above the seekbar: its border, its top padding, the time row
     and the seekbar's margin. The time row's height is a font's line height unless it is said, and
     a line height is the one thing here that differs between systems, so it is said. */
  :global(html[data-glass][data-bar^='v1'] .osc) {
    --bar-head: 38px; /* 1 + 14 + 17 + 6 */
  }
  :global(html[data-glass][data-bar^='v1'] .player.mini .osc) {
    --bar-head: 26px; /* 1 + 2 + 17 + 6 */
  }
  :global(html[data-glass][data-bar^='v1'] .osc .seekrow .time) {
    line-height: 17px;
  }
  :global(html[data-glass][data-bar^='v1'] .osc .hovertip) {
    bottom: calc(100% + var(--bar-head) + 8px);
    /* Over the picture, not over the glass: the shadow the bar's own text does without. */
    text-shadow: 0 1px 2px rgba(0, 0, 0, 0.7), 0 0 6px rgba(0, 0, 0, 0.45);
  }
  /* That is `above`, the default, one of three places (seekbar.svelte.ts `PREVIEW_PLACES`, a setting).
     The rule for all of them: the bar's top edge never runs through a line of text.
     `near`: the preview down by the track, 8px clear of the hovered knob (the seekbar's
     6px band, half the track, the knob's 11.5px), which puts it across the bar's edge, so it stands
     on a plate of its own: a dark matte panel, a blur of what is behind it under a dark tint.
     The blur is what keeps the bar's edge out of the text: a see-through fill alone showed the edge
     as a step of tone through the time's line (lighter over the picture than over the glass), and a
     fill opaque enough to hide it was a black card. Over white the text's lines keep 7:1 and more.
     Where the plate comes over one of the bar's time readouts, the readout steps aside
     (SeekBar.svelte). */
  :global(html[data-glass][data-bar^='v1'] .osc .hovertip[data-place='near']) {
    bottom: 29px;
    padding: 5px;
    gap: 0;
    border-radius: 13px;
    background: rgba(20, 20, 26, 0.72);
    backdrop-filter: blur(16px);
    border: 1px solid rgba(255, 255, 255, 0.16);
    box-shadow: 0 6px 20px rgba(0, 0, 0, 0.4);
    text-shadow: none;
  }
  /* The text on the plate stands at one distance from its edges, as the eye measures it (the digits'
     tops, the last baseline, the glyphs' sides: 9px at 2x, as `above`'s plate, SeekBar.svelte; it was
     6.5 at the sides and 11 below once a held bar folded the plate to its text, the owner, task 15).
     The sides are the text's own, so the frame keeps the plate's 5px; the title is capped by the
     frame's width less them, or a long one would widen the plate past the frame. */
  :global(html[data-glass][data-bar^='v1'] .osc .hovertip[data-place='near'] .tiptext) {
    padding: 0 3px;
    line-height: 16px;
  }
  :global(html[data-glass][data-bar^='v1'] .osc .hovertip[data-place='near'] .hover-chapter) {
    max-width: calc(var(--thumb-w, 184px) - 6px);
    line-height: 15px;
  }
  /* On the plate the frame needs neither its white outline nor a shadow of its own. */
  :global(html[data-glass][data-bar^='v1'] .osc .hovertip[data-place='near'] .thumb) {
    border: 1px solid rgba(255, 255, 255, 0.14);
    border-radius: 8px;
    box-shadow: none;
  }
  :global(html[data-glass][data-bar^='v1'] .osc .hovertip[data-place='near'] .thumb.floor) {
    border-color: transparent;
  }
  /* A held bar takes the frame away and the next hover brings it back (SeekBar.svelte, `away`): the
     plate folds down to its time and chapter and opens again, rather than jumping between the two
     sizes. The frame's box goes to nothing in px (its size at rest is written in px for this; a
     percentage would not be interpolated, KNOWN-ISSUES 54), and the 5px under it with it (a margin
     of its own rather than the plate's gap, which a box of nothing would still keep), the frame inside
     keeps its size, centred and clipped, and fades. Only `away` changes the frame's opacity, so a
     frame arriving at a hover is not faded in. */
  :global(html[data-glass][data-bar^='v1'] .osc .hovertip[data-place='near'] .thumbwrap) {
    display: flex;
    justify-content: center;
    align-items: flex-start;
    min-width: 0;
    min-height: 0;
    overflow: hidden;
    margin-bottom: 5px;
    border-radius: 8px;
    transition:
      width 0.2s ease,
      height 0.2s ease,
      margin-bottom 0.2s ease;
  }
  :global(html[data-glass][data-bar^='v1'] .osc .hovertip[data-place='near'] .thumbwrap.away) {
    width: 0;
    height: 0;
    margin-bottom: 0;
  }
  :global(html[data-glass][data-bar^='v1'] .osc .hovertip[data-place='near'] .thumbwrap .thumb) {
    flex: none;
    transition: opacity 0.2s ease;
  }
  :global(html[data-glass][data-bar^='v1'] .osc .hovertip[data-place='near'] .thumbwrap.away .thumb) {
    opacity: 0;
  }
  /* `overlap`: the frame rests on the bar's top edge and the text is under that edge, inside the
     bar, straight on its glass: the edge runs between the frame and the text. From the edge down:
     the bar's 1px rim, 2px, the time's line (15px), 1px, the chapter's (14px), and 2.5px to a
     hovered knob (34.5px in all between the rim and the knob; the lines' heights are said, since
     30px of text is what fits). Where there is no chapter under the pointer (a film without
     chapters, or the stretch before a first chapter that starts late) the text is the time's line
     alone and the whole preview sits that much lower, the time over the knob (the owner, task 14:
     no empty row; it had kept the 30px, the time under the frame as its caption). A film whose
     first chapter starts late jumps there as the pointer crosses it, unanimated: it is rare.
     The popup's bottom is counted from the edge as `above`'s is. A readout the text reaches steps
     aside (SeekBar.svelte). */
  :global(html[data-glass][data-bar^='v1'] .osc .hovertip[data-place='overlap']) {
    bottom: calc(100% + var(--bar-head) - 33px);
    gap: 3px;
  }
  :global(html[data-glass][data-bar^='v1'] .osc .hovertip[data-place='overlap'] .tiptext) {
    height: 30px;
    justify-content: flex-start;
    gap: 1px;
    line-height: 15px;
    /* On the glass, which is already darkened under the bar's own text: a closer, lighter shadow
       than over the picture. */
    text-shadow: 0 1px 2px rgba(0, 0, 0, 0.6);
  }
  /* No chapter, or the time and the chapter in one row (a setting): one line, and the preview a line
     lower, as without a chapter. */
  :global(html[data-glass][data-bar^='v1'] .osc .hovertip[data-place='overlap'].nochap .tiptext),
  :global(html[data-glass][data-bar^='v1'] .osc .hovertip[data-place='overlap'].row .tiptext) {
    height: 15px;
  }
  :global(html[data-glass][data-bar^='v1'] .osc .hovertip[data-place='overlap'] .hover-chapter) {
    margin-top: 0;
    line-height: 14px;
    color: rgba(255, 255, 255, 0.86);
  }
  :global(html[data-glass][data-bar^='v1'] .osc .hovertip[data-place='overlap'].row .hover-chapter) {
    line-height: 15px;
  }
  /* The seekbar's parts, straight on the glass: no underlay and no outline (both were tried and
     looked wrong). The played part is white, as the knob is; the unplayed track is a translucent
     white, which reads as a grey of the picture's own tone; the knob is white too, parted by its shadow.
     Three tones 3:1 apart need a glass darker than 0.067 (relative luminance), which is what most
     pictures give (0.03-0.11 on seven real frames, where every pair measured 2.6-4.3); over a
     bright flat colour the track and the played part come within 2:1 of each other and of the
     glass, and there the knob says where playback is. `--seek-track` at 0.42 is where the two
     pairs are equally far from 3:1 on the real frames. */
  :global(html[data-glass][data-bar^='v1'] .osc) {
    --seek-track: rgba(255, 255, 255, 0.42);
  }
  /* A chapter boundary is a gap: the track is drawn as pieces (SeekBar.svelte, `pieced`) and
     nothing is drawn between two of them, so the boundary is the glass itself between whichever
     tones the track has there. `--seek-gap` is its width, and FPUI_GLASS_CHAPTER_GAP=<px> writes
     another over it on the document (look.ts; chapter-gap.ts). 3px, chosen by eye from
     captures of 2, 3 and 4: the tone either side of a gap is the same at every width (measured), so
     the width only decides how easily the cut is found. At 2 it is hard to find between two pieces
     of the fainter track a torrent has, at 4 a file of forty chapters reads as a dashed line.
     Between two pieces of that fainter track a gap is weak at any width (1.1-1.7:1 measured, where
     the notch it replaced held 3:1): the viewer asked for empty space, and the chapter's title
     under the pointer says the rest. The ends of two pieces at a gap have a radius of 1px, the
     track's own ends 3. */
  :global(html[data-glass][data-bar^='v1']) {
    --seek-gap: 3px;
  }
  :global(html[data-glass][data-bar^='v1'] .osc .seektrack) {
    height: 6px;
    border-radius: 3px;
  }
  :global(html[data-glass][data-bar^='v1'] .osc .seekpiece) {
    background: var(--seek-track);
  }
  :global(html[data-glass][data-bar^='v1'] .osc .seekpiece.first) {
    border-top-left-radius: 3px;
    border-bottom-left-radius: 3px;
  }
  :global(html[data-glass][data-bar^='v1'] .osc .seekpiece.last) {
    border-top-right-radius: 3px;
    border-bottom-right-radius: 3px;
  }
  :global(html[data-glass][data-bar^='v1'] .osc .seekpiece.played) {
    background: #fff;
  }
  :global(html[data-glass][data-bar^='v1'] .osc .seekfill) {
    height: 6px;
    background: #fff;
  }
  :global(html[data-glass][data-bar^='v1'] .osc .seekpiece.first .seekfill) {
    border-radius: 3px 0 0 3px;
  }
  /* What a torrent has on disk, as it was until 2026-11-28 and still is under
     `data-seek-ranges='line'` (and with the attribute absent): a thin white line down the track's
     middle. White, as everything that is "there" on this bar is, and apart from the played part by
     its shape: a third of its height. */
  :global(html[data-glass][data-bar^='v1'] .osc .seekbuffered) {
    top: 2px;
    bottom: 2px;
    border-radius: 1px;
    background: #fff;
  }
  /* What is on disk (`data-seek-ranges`, from FPUI_GLASS_SEEK_RANGES or the `rng:` hook;
     seek-ranges.ts). `fill` is the default, the user's pick of 2026-11-28; `line` is the thin line
     above, `fill-always` and `edge` the other candidates of that comparison. These three draw it
     as a fill of the track's full height, under the played part and the A-B band.
     `fill`: three tones. Under a source that has a map (`.ranged`) the track steps back to white
     at 0.16 and what is there is white at 0.50 (0.405 over the track); a file without a map keeps
     the track it has. `fill-always`: the same, with the fainter track for every source, so the bar
     does not change tone between a file and a torrent. `edge`: the track stays as it is, what is
     there is a little lighter (0.62 over all) and closed above and below by a white hairline. */
  :global(html[data-glass][data-bar^='v1'][data-seek-ranges='fill'] .osc .seektrack.ranged .seekpiece),
  :global(html[data-glass][data-bar^='v1'][data-seek-ranges='fill-always'] .osc .seekpiece) {
    background: rgba(255, 255, 255, 0.16);
  }
  :global(html[data-glass][data-bar^='v1'][data-seek-ranges='fill'] .osc .seektrack.ranged .seekpiece.played),
  :global(html[data-glass][data-bar^='v1'][data-seek-ranges='fill-always'] .osc .seekpiece.played) {
    background: #fff;
  }
  :global(html[data-glass][data-bar^='v1'][data-seek-ranges='fill'] .osc .seekbuffered),
  :global(html[data-glass][data-bar^='v1'][data-seek-ranges='fill-always'] .osc .seekbuffered) {
    top: 0;
    bottom: 0;
    border-radius: 1px;
    background: rgba(255, 255, 255, 0.405);
  }
  :global(html[data-glass][data-bar^='v1'][data-seek-ranges='edge'] .osc .seekbuffered) {
    top: 0;
    bottom: 0;
    box-sizing: border-box;
    border-radius: 0;
    background: rgba(255, 255, 255, 0.345);
    border-top: 1px solid #fff;
    border-bottom: 1px solid #fff;
  }
  /* The A-B segment, in the played part's own white: a translucent band taller than the track
     between two solid white posts. Its shape tells it from both neighbours, whatever their tones:
     the unplayed track has no posts and is 6px tall, and the played part, which the band's middle
     disappears into, still shows the posts and the band's rows above and below it. */
  :global(html[data-glass][data-bar^='v1'] .osc .abregion) {
    top: -4px;
    bottom: -4px;
    box-sizing: border-box;
    border-radius: 2px;
    background: rgba(255, 255, 255, 0.4);
    border-left: 2px solid #fff;
    border-right: 2px solid #fff;
  }
  /* A gap cuts the band as it cuts the track; only the band's own two ends have posts. */
  :global(html[data-glass][data-bar^='v1'] .osc .abregion.cut-head) {
    border-left-width: 0;
    border-top-left-radius: 0;
    border-bottom-left-radius: 0;
  }
  :global(html[data-glass][data-bar^='v1'] .osc .abregion.cut-tail) {
    border-right-width: 0;
    border-top-right-radius: 0;
    border-bottom-right-radius: 0;
  }
  :global(html[data-glass][data-bar^='v1'] .osc .abregion.disarmed) {
    background: rgba(255, 255, 255, 0.14);
    border-left-color: rgba(255, 255, 255, 0.6);
    border-right-color: rgba(255, 255, 255, 0.6);
  }
  /* 14px, and 16 under the pointer (it was 28.6 with a ring, at SeekBar.svelte's 1.3): on a 6px
     track the hovered knob was nearly five tracks tall. No ring: SeekBar.svelte's soft shadow, as on
     every bar (the accent's 3px ring until 2026-12-02). What takes the pointer is the seekbar's
     whole 18px band, which is not this. `data-seek-hover` is the demo's
     way to the hover size (onboarding's shield keeps the pointer off the bar itself) and the
     captures' way to the hover size (dev/seq.ts, FPUI_GLASS_SEQ). */
  :global(html[data-glass][data-bar^='v1'] .osc .seekknob) {
    width: 14px;
    height: 14px;
    background: #fff;
    opacity: 1;
  }
  :global(html[data-glass][data-bar^='v1'] .osc .seekwrap:hover .seekknob),
  :global(html[data-glass][data-bar^='v1'][data-seek-hover] .osc .seekknob) {
    transform: translate(-50%, -50%) scale(1.15);
  }
  /* The transport's place (FPUI_GLASS_TRANSPORT, default `center`): `center` keeps the classic
     three-column row (volume | transport | the rest); `left` puts prev/play/next first and the
     volume after them, in one flex row. The transport's choice (appearance.ts), under any bar:
     the rule asks for no panel. */
  /* One edge. The seekbar ends on the panel's padding, and the *glyphs* at the two ends of this row
     end there with it, as on version 1's bar (Controls.svelte, `.controls`): the row reaches past
     the padding by what the end button has around its ink, `--hang-l` and `--hang-r`. It reached 8px
     on a panel, which left the speaker 4.75px and the fullscreen corners 6.6px inside the seekbar's
     ends (measured). The ink's place in each glyph's 24-unit box, from its path:
       the speaker, 3 units in:  (42 - 22) / 2 + 22 * 3 / 24 = 12.75
       fullscreen,  5 units in:  (42 - 26) / 2 + 26 * 5 / 24 = 13.4
       previous,    6 units in:  (28 - 22) / 2 + 22 * 6 / 24 = 8.5    (the transport first: its own boxes, below)
       pause,       6 units in:  (32 - 32) / 2 + 32 * 6 / 24 = 8      (one file: play is first)
     taken to a whole pixel, so that every glyph in the row stays on the pixels it was drawn on at 1x. */
  :global(html[data-glass][data-bar^='v1'] .osc) {
    --hang-l: 13px;
    --hang-r: 13px;
  }
  :global(html[data-glass][data-bar^='v1'][data-transport='left'] .osc) {
    --hang-l: 8px;
  }
  :global(html[data-glass][data-bar^='v1'] .osc .controls) {
    margin: 6px calc(0px - var(--hang-r)) 0 calc(0px - var(--hang-l));
  }
  /* An end button's box now stands in the panel's corner, and its hover fill has one corner beside
     the panel's own. That corner follows the panel's: the panel's radius less the distance between
     the two edges (the rim's 1px and the padding, less what the row hangs out; under the row there is
     the bottom padding alone, the buttons being the row's height). The two distances differ (10px
     across, 8 down), and a corner with two radii, which would share the panel corner's centre
     exactly, is not drawn by Skathi (measured: `border-bottom-left-radius: 20px 6px` leaves the
     ordinary corner; one value per corner is drawn), so it is one radius, from the nearer edge.
     Never less than the button's ordinary 8px, which its other three corners keep. With the
     measures above that is 10px (11 in the compact bar); a panel with a rounder corner or a thinner
     padding gets more by itself. The controls are always the panel's bottom row, and in the mini
     player a row with no end buttons at all, so the bottom corners are the only ones. */
  :global(html[data-glass][data-bar^='v1'] .osc) {
    --edge-r-l: max(8px, max(calc(var(--panel-r) - 1px - var(--pad-b)), calc(var(--panel-r) - 1px - var(--pad-x) + var(--hang-l))));
    --edge-r-r: max(8px, max(calc(var(--panel-r) - 1px - var(--pad-b)), calc(var(--panel-r) - 1px - var(--pad-x) + var(--hang-r))));
  }
  :global(html[data-glass][data-bar^='v1'][data-transport='center'] .osc .controls .cl-left > button:first-child),
  :global(html[data-glass][data-bar^='v1'][data-transport='left'] .osc .controls .cl-center > button:first-child) {
    border-bottom-left-radius: var(--edge-r-l);
  }
  :global(html[data-glass][data-bar^='v1'] .osc .controls .cl-right > button.fs) {
    border-bottom-right-radius: var(--edge-r-r);
  }
  :global(html[data-glass][data-bar^='v1'] .osc .controls .cl-center) {
    gap: 6px;
  }
  :global(html[data-glass][data-bar^='v1'] .osc .controls .cl-left) {
    gap: 6px;
  }
  :global(html[data-glass][data-bar^='v1'] .osc .controls .cl-right) {
    gap: 10px;
  }
  :global(html[data-transport='left'] .osc .controls) {
    display: flex;
    align-items: center;
    /* The classic bar's row reaches 11px past the padding for the speaker's ink; previous, first
       here, has its ink 8px inside its box ((26 - 20) / 2 + 20 * 6 / 24), and so has the pause
       glyph when play is first (one file: (32 - 32) / 2 + 32 * 6 / 24). A panel's rule above
       outranks this. */
    margin-left: -8px;
  }
  /* The transport first is one group with the volume after it, and keeps the volume's rhythm: its
     glyphs stand as far apart as the speaker from the slider (18.5px on the classic bar, 20.75 on a
     panel, ink to ink). In the middle of the row they stood 35 to 45px apart, the width of three
     boxes built to be pressed alone (36 or 42, play 46), which beside the volume read as three
     buttons that happen to be neighbours (the owner, 2026-12-04). So here each box is its glyph
     and a little: previous and next 26 (28 on a panel, whose glyphs are 22), play 32, its glyph's
     own width; 2px between them (3 on a panel). The middle transport keeps its boxes. */
  :global(html[data-transport='left'] .osc .controls .cl-center) {
    gap: 2px;
  }
  :global(html[data-transport='left'] .osc .controls .cl-center button) {
    width: 26px;
  }
  :global(html[data-transport='left'] .osc .controls .cl-center button.play) {
    width: 32px;
  }
  :global(html[data-glass][data-bar^='v1'][data-transport='left'] .osc .controls .cl-center) {
    gap: 3px;
  }
  :global(html[data-glass][data-bar^='v1'][data-transport='left'] .osc .controls .cl-center button) {
    width: 28px;
  }
  :global(html[data-glass][data-bar^='v1'][data-transport='left'] .osc .controls .cl-center button.play) {
    width: 32px;
  }
  /* One file: play is first, and its two glyphs do not start at one place (the pause bars 6 units
     in, the triangle 8, which centres it by eye). The row is placed for the pause bars; the
     triangle is drawn 32 * 2 / 24 px further left, so neither stands past the seekbar's end (the
     pause bars did, by 3px) nor short of it. */
  :global(html[data-transport='left'] .osc .controls.lone button.play svg.tri) {
    transform: translateX(-2.667px);
  }
  :global(html[data-transport='left'] .osc .controls .cl-center) {
    order: 1;
  }
  :global(html[data-transport='left'] .osc .controls .cl-left) {
    order: 2;
    margin-left: 14px;
  }
  :global(html[data-transport='left'] .osc .controls .cl-right) {
    order: 3;
    margin-left: auto;
  }
  /* A compact bar (appearance.ts, the density): the times on the seekbar's own line, at its two
     ends, and on a panel the controls' row closer under it and the padding tighter, 23px lower in
     all than with the times above. It is a choice of its own, beside the transport's place, so it
     is written against no bar: the classic bar's row is the same flex row, and loses its line of
     times the same way. Nothing stands over a panel's seekbar then, so `--bar-head` is the border
     and the padding alone. Not in the mini player, which has a layout of its own. */
  :global(html[data-glass][data-bar^='v1'][data-density='compact'] .player:not(.mini) .osc) {
    padding: 11px var(--pad-x) var(--pad-b);
    --pad-b: 6px;
    --bar-head: 12px; /* 1 + 11 */
  }
  :global(html[data-density='compact'] .player:not(.mini) .osc .seekrow) {
    flex-wrap: nowrap;
  }
  :global(html[data-density='compact'] .player:not(.mini) .osc .seekrow .seekwrap) {
    order: 2;
    flex: 1 1 auto;
    margin: 0 14px;
  }
  :global(html[data-density='compact'] .player:not(.mini) .osc .seekrow .time:first-child) {
    order: 1;
    margin-right: 0;
  }
  :global(html[data-density='compact'] .player:not(.mini) .osc .seekrow .time:last-child) {
    order: 3;
  }
  :global(html[data-glass][data-bar^='v1'][data-density='compact'] .player:not(.mini) .osc .controls) {
    margin-top: 2px;
  }
  /* glass8: FPUI_GLASS_CONTROLS=clean: no text or icon shadows in the glass bar (the glass gives the
     contrast), and a disabled control is the same colour at 35 % rather than a fixed grey, so it
     fits a bright and a dark picture alike; 50 % since 2026-12-02. */
  :global(html[data-glass][data-glass-ctl^='clean'] .osc) {
    --ui-shadow: none;
    --ui-shadow-drop: none;
  }
  :global(html[data-glass][data-glass-ctl^='clean'] .osc .controls button:disabled) {
    color: #e8e8ec;
    opacity: 0.5;
  }
  :global(html[data-glass][data-glass-ctl^='clean'] .osc .volumebar:disabled) {
    opacity: 0.5;
  }
  :global(html[data-glass][data-bar^='v1'] .osc .controls button) {
    width: 42px;
    height: 36px;
  }
  :global(html[data-glass][data-bar^='v1'] .osc .controls button svg) {
    width: 22px;
    height: 22px;
  }
  /* Two glyphs keep the sizes version 1 gave them against their neighbours. The rule above is more
     specific than Controls.svelte's own for these two, so on a panel it had flattened both: the
     fullscreen corners, drawn more compactly than the rest, were 22 like everything else (version 1:
     24 beside 20), and play / pause was 26 beside 22, its ink 13px wide against prev's 11 (version 1:
     32 beside 20, 16 against 10). Fullscreen is 26 (22 x 1.2); play is version 1's own 32 in a 46px
     box of the row's height, so the bar is as tall as it was. */
  :global(html[data-glass][data-bar^='v1'] .osc .controls button.play) {
    width: 46px;
  }
  /* The speed keeps its own width (Controls.svelte, `--speed-em`), not the row's 42. */
  :global(html[data-glass][data-bar^='v1'] .osc .controls button.speed) {
    width: calc(var(--speed-em, 3) * 1em + 8px);
  }
  /* The volume's popup is its button's width (Controls.svelte, `.volpop`). */
  :global(html[data-glass][data-bar^='v1'] .osc .controls .volpop) {
    width: 42px;
  }
  :global(html[data-glass][data-bar^='v1'] .osc .controls button.play svg) {
    width: 32px;
    height: 32px;
  }
  :global(html[data-glass][data-bar^='v1'] .osc .controls button.fs svg) {
    width: 26px;
    height: 26px;
  }
  /* The overflow panel is inside the row, and none of the above is about its rows. */
  :global(html[data-glass][data-bar^='v1'] .osc .controls .moremenu button) {
    width: 100%;
    height: auto;
  }
  :global(html[data-glass][data-bar^='v1'] .osc .controls .moremenu button svg) {
    width: 16px;
    height: 16px;
  }
  /* Nor about the speed's menu (SpeedMenu.svelte), on any bar. */
  :global(html[data-glass] .osc .controls .speedplate button) {
    width: auto;
    height: 28px;
  }
  :global(html[data-glass] .osc .controls .speedplate button svg) {
    width: 16px;
    height: 16px;
  }
  :global(html[data-glass][data-bar^='v1'] .osc .controls .moremenu button.menu-edge) {
    width: 48px;
    height: 27px;
  }
  /* glass9: two disabled states for white controls over a bright picture. `clean45`: white at
     45 % with a heavier glyph (a stroke of its own colour); `clean40o`: white at 40 % with a 1px
     darker outline. */
  /* `clean45`, the panels' own since glass9, is now the plain half of the glyph (2026-12-02: the owner's
     50 %, same shape: no stroke of its own any more), which the `clean` rule above says. */
  :global(html[data-glass][data-glass-ctl='clean40o'] .osc .controls button:disabled) {
    opacity: 0.4;
  }
  :global(html[data-glass][data-glass-ctl='clean40o'] .osc .controls button:disabled svg) {
    filter: drop-shadow(0 0 0.6px rgba(0, 0, 0, 0.7));
  }
  :global(html[data-glass] .glass-layer) {
    position: absolute;
    /* The border box, not the padding box: the native view's corner must be the panel's own
       outer corner, or the rim and the blur show two curves of different radius. */
    inset: -1px;
    border-radius: inherit;
    z-index: -1;
    pointer-events: none;
    /* A layer's placement carries the element's own opacity, not its ancestors' (measured), so the
       bar's fade is repeated here. */
    transition: opacity var(--chrome-fade, 0.25s) ease;
  }
  :global(html[data-glass] .osc.hidden .glass-layer) {
    opacity: 0;
  }
  /* Not `display: none` while the bar is gone: an element coming back from `display: none` has no
     style to transition from, so the layer jumped to opacity 1 on the first frame of a reveal while
     the bar faded in over 0.25 s (glass2 part A, measured: 1.000 against 0.017). At opacity 0 the
     placement says 0 and the native view draws nothing. */
  :global(html[data-glass-shown] .osc.hidden .glass-layer) {
    opacity: 1;
  }

  /* The bar's style (appearance.ts): `glass` is everything above; `matte` is the same panel as a dark
     plate over a blur of the picture, the seek preview's plate at the bar's size (`data-glass='css'`
     gives it `backdrop-filter`); `minimal` is version 1's bar, where `data-glass` is absent and no
     rule here applies. Over white the matte plate keeps the bar's white text at 9:1 (measured for
     the preview's plate, the same fill). */
  :global(html[data-bar-style='matte'] .osc) {
    background: rgba(20, 20, 26, 0.72);
  }
  /* A switch of look: the bar is away while its box, corners and material change
     (appearance.svelte.ts `apply`, which waits the same 140 ms). */
  :global(html[data-look-switch] .osc) {
    opacity: 0 !important;
    transition: opacity 0.14s ease !important;
  }
  /* The volume's popup of a narrow bar, in the theme's material. It belongs to the control bar and
     keeps the bar's own measures; what else floats over the picture takes the plate's tokens
     (app.css). */
  :global(html[data-theme='glass'] .volplate),
  :global(html[data-theme='glass'] .speedplate) {
    background: rgba(20, 20, 26, 0.72);
    backdrop-filter: blur(16px);
    border-color: rgba(255, 255, 255, 0.16);
  }

  :global(html[data-theme='matte'] .volplate),
  :global(html[data-theme='matte'] .speedplate) {
    background: rgba(24, 24, 30, 0.88);
    backdrop-filter: blur(24px);
    border-color: rgba(255, 255, 255, 0.1);
  }

  /* Windows text. sk.config.json keeps `"textRendering": "optimized"` (DirectWrite, grayscale here:
     the window is not opaque, and WebView2 draws version 1's text grayscale too). Measured at
     a88f6683 against Edge 158 drawing the same `src/` (text-2026-11-25, ui-port REPORT section 50),
     126 text elements over the title bar, the control panel, the context menu, the settings sheet
     and the start screen in en/ru/zh:
     - optimized alone: 0.97 of Edge's ink, light text on dark lightest (control panel 0.91, title 0.94);
     - with `font-dilation: luminance`: 1.03 (panel 0.99, title 1.03), the same pixel error (9.7
       against 9.5 levels) and the same widths;
     - skathi-mode: 1.14 of Edge's ink and 60 % more pixel error (heavier, unhinted); with
       `font-smoothing: antialiased` 0.90, still 15 levels;
     - `font-smoothing: subpixel-antialiased`: ClearType fringes on 57-68 % of text pixels, none in Edge;
     - `line-metrics: snapped`: every line box a pixel taller, context menu rows 3.6-5.2 px off.
     macOS draws this weight itself (CoreText), so the rule is Windows' only (start.ts). */
  :global(html[data-sk-windows]) {
    font-dilation: luminance;
  }

  /* Gone with Skathi 0.8.5 (a88f6683): the root `line-height: normal` (Skathi starts at `normal`
     since skathi#98) and the Chinese `line-height: 1.4` with its Latin exceptions (a fallback font
     grows a normal line since skathi#106). Measured in the settings sheet against Edge 158: with
     the root rule or without it, en and ru rows are the same to the pixel; the zh rules made a
     label 17.33px against Edge's 16 and the tab row 34 against 32, and without them it is 16 and 32. */

  /* `--ui-shadow-drop` (the logo over the video, +page.svelte; the window buttons have an outline
     of their own, TopBar.svelte `.halo`) is two
     drop-shadows; Skathi keeps the first and drops the second, the 6px halo ("dropped a second
     drop-shadow()"), and the logo's shadow came out at 62% of WebView2's darkness. One shadow,
     a little wider and darker, is 90% (measured on a white strip at a88f6683, Edge 158). */
  :global(.player) {
    --ui-shadow-drop: drop-shadow(0 1px 2.5px rgba(0, 0, 0, 0.75)) !important;
  }

  /* Skathi 0.10 styles form controls by default (its `ua/forms.css`): a button, an input, a select
     and a textarea get a padding of 5px 9px or 5px 12px, a 1px border, a 6px radius, a fill, a text
     colour, `font: 13px/1.35 system-ui` and an outline while focused from the keyboard, light or dark
     by `color-scheme` (the page sets none, so light). Until then a control was a bare box that
     inherited its text, which is what every rule of this page was measured on. With the defaults
     (measured 2026-11-30, the same scenario on the two pins, 105 of 121 controls differing) every
     button's words were drawn in the system font instead of Rubik, a menu row went from 31px to
     33.5px, the primary buttons from 38px to 40px, the link field from 37px to 40px, and a button
     with no colour of its own took the light sheet's near-black. This puts back what a control was:
     with it the same 121 controls have the boxes they had, to the hundredth of a pixel.
     `:where()` keeps it at no specificity, so every rule of the page still wins over it; Skathi
     ranks its own sheet under any author rule whatever its state, so the hover, focus and disabled
     fills of the defaults go with it.
     `font` and not `font-family`: `font-family: inherit` (or `unset`, `initial`) is dropped by Skathi
     as it always was, so it does not undo the sheet's `system-ui` (measured: the primary button
     134px wide with it, 131px with `font: inherit`), which is also why app.css's
     `button, input { font-family: inherit }` no longer does what it does in a browser.
     One `:global()` to a selector: `css-orphans` splits a list at its commas. The page has no
     select and no textarea today; they are named so that the first one starts bare too. */
  :global(:where(button)),
  :global(:where(input)),
  :global(:where(select)),
  :global(:where(textarea)) {
    padding: 0;
    border: 0 none;
    border-radius: 0;
    background-color: transparent;
    color: inherit;
    font: inherit;
    outline: none;
  }

  /* The mini player is the system's picture in picture (the owner, 2026-12-02): no panel and no row of
     buttons (Osc.svelte `.pip`; play, the way back and close are in the picture, MiniButton.svelte), the
     seekbar along the bottom 12px from the window's sides and bottom alike, its two times over its
     ends, a shade under them. No knob: the track grows from 4 to 8px under the pointer and while
     pressed, upwards, its bottom edge where it was. Restated over every bar's rules, panels included. */
  :global(html .player.mini .osc.pip),
  :global(html[data-glass] .player.mini .osc.pip),
  :global(html[data-glass][data-bar^='v1'] .player.mini .osc.pip) {
    left: 0;
    right: 0;
    bottom: 0;
    padding: 0 12px 12px;
    border: none;
    border-radius: 0;
    background: transparent;
    backdrop-filter: none;
    --shading: none;
    /* What stands over the seekbar, for the hover preview's place: the time row and its margin. */
    --bar-head: 18px;
  }
  :global(html .player.mini .osc.pip .glass-layer) {
    opacity: 0 !important;
  }
  :global(html .player.mini .osc.pip .oscscrim),
  :global(html[data-glass] .player.mini .osc.pip .oscscrim) {
    display: block;
    /* 20px over the bar: 40 shaded more of a small picture than the line of times needs. */
    top: -20px;
  }
  :global(html .player.mini .osc.pip .seekrow .seekwrap),
  :global(html[data-glass][data-bar^='v1'] .player.mini .osc.pip .seekrow .seekwrap) {
    flex-basis: 100%;
    margin: 3px 0 0;
    padding: 8px 0 0;
    align-items: flex-end;
    --track-h: 4px;
  }
  :global(html .player.mini .osc.pip .seekrow .seekwrap:hover),
  :global(html .player.mini .osc.pip .seekrow .seekwrap.held),
  :global(html[data-glass][data-bar^='v1'] .player.mini .osc.pip .seekrow .seekwrap:hover),
  :global(html[data-glass][data-bar^='v1'] .player.mini .osc.pip .seekrow .seekwrap.held) {
    --track-h: 8px;
  }
  :global(html .player.mini .osc.pip .seektrack),
  :global(html[data-glass][data-bar^='v1'] .player.mini .osc.pip .seektrack) {
    height: var(--track-h);
    border-radius: 999px;
    transition: height 0.15s ease;
  }
  :global(html .player.mini .osc.pip .seekknob) {
    display: none;
  }
  /* The played part is the track's height in every state, and with no knob over its end that end is
     rounded as the track's are (the owner, task 13: it stayed 6px under an 8px track, square). The
     pieces' outer ends are the track's own, a pill. */
  :global(html .player.mini .osc.pip .seekfill),
  :global(html[data-glass][data-bar^='v1'] .player.mini .osc.pip .seekfill) {
    top: 0;
    bottom: 0;
    height: auto;
    border-radius: calc(var(--track-h) / 2);
  }
  :global(html .player.mini .osc.pip .seekpiece:not(.first) .seekfill),
  :global(html[data-glass][data-bar^='v1'] .player.mini .osc.pip .seekpiece:not(.first) .seekfill) {
    border-top-left-radius: var(--seek-gap-r, 1px);
    border-bottom-left-radius: var(--seek-gap-r, 1px);
  }
  :global(html .player.mini .osc.pip .seekpiece.first),
  :global(html[data-glass][data-bar^='v1'] .player.mini .osc.pip .seekpiece.first) {
    border-top-left-radius: calc(var(--track-h) / 2);
    border-bottom-left-radius: calc(var(--track-h) / 2);
  }
  :global(html .player.mini .osc.pip .seekpiece.last),
  :global(html[data-glass][data-bar^='v1'] .player.mini .osc.pip .seekpiece.last) {
    border-top-right-radius: calc(var(--track-h) / 2);
    border-bottom-right-radius: calc(var(--track-h) / 2);
  }
  /* The hover preview, compact (SeekBar.svelte, `data-place='mini'`): the frame low, 4px over the
     grown track (the preview's box is the seekbar's, measured: `100%` lands on the track's top), and under it one line, the time and the chapter, on the small plate; the readout it comes
     over steps aside. Over the play button in the picture's middle while the pointer is on the bar
     (MiniButton.svelte's z-index is 20). */
  :global(html .player.mini .osc.pip:hover) {
    z-index: 21;
  }
  :global(html .player.mini .osc.pip .hovertip[data-place='mini']),
  :global(html[data-glass][data-bar^='v1'] .player.mini .osc.pip .hovertip[data-place='mini']) {
    bottom: 100%;
    gap: 3px;
  }
  :global(html .player.mini .osc.pip .hovertip[data-place='mini'] .tiptext) {
    flex-direction: row;
    gap: 5px;
    padding: 1px 6px 2px;
    border-radius: 6px;
    font-size: 11.5px;
    line-height: 15px;
  }
  :global(html .player.mini .osc.pip .hovertip[data-place='mini'] .tiptext > span:first-child) {
    flex: none;
  }
  :global(html .player.mini .osc.pip .hovertip[data-place='mini'] .hover-chapter) {
    min-width: 0;
    font-size: 11.5px;
    line-height: 15px;
  }
  :global(html .player.mini .osc.pip .seekrow .time),
  :global(html[data-glass][data-bar^='v1'] .player.mini .osc.pip .seekrow .time) {
    margin-left: 0;
    font-size: 11.5px;
    line-height: 15px;
    color: #fff;
  }
  :global(html .player.mini .osc.pip .seekrow .time:first-child),
  :global(html[data-glass][data-bar^='v1'] .player.mini .osc.pip .seekrow .time:first-child) {
    margin-right: auto;
  }
  :global(html .player.mini .osc.pip .seekrow .time:last-child),
  :global(html[data-glass][data-bar^='v1'] .player.mini .osc.pip .seekrow .time:last-child) {
    margin-right: 0;
  }

  /* Over an HDR picture in an HDR window what stands over the picture is brighter than SDR white
     (shell/hdr-text.svelte.ts: `data-hdr-text` while an HDR file is open, the tones 1.8 times today's
     white, #e8e8ec and #d6d6de). Icons follow through `currentColor`; an icon with a colour of its own is
     clipped at white by Skathi. In an 8-bit window the tones are white. */
  @media (dynamic-range: high) {
    :global(html[data-hdr-text] .topbar .title),
    :global(html[data-hdr-text] .brand .appname),
    :global(html[data-hdr-text] .osc .seekrow .time),
    :global(html[data-hdr-text] .osc .controls button:not(.active):not(.cast-on):not(.sel)) {
      color: var(--hdr-text) !important;
    }
    :global(html[data-hdr-text][data-glass][data-bar^='v1'] .osc .seekrow .time),
    :global(html[data-hdr-text][data-glass][data-bar^='v1'] .osc .controls button.speed),
    :global(html[data-hdr-text] .player.mini .osc.pip .seekrow .time),
    :global(html[data-hdr-text] .hovertip .tiptext),
    :global(html[data-hdr-text] .mini-play),
    :global(html[data-hdr-text] .mini-corner),
    :global(html[data-hdr-text] .osd .osd-text),
    :global(html[data-hdr-text] .precise-hint > span.on) {
      color: var(--hdr-white) !important;
    }
    :global(html[data-hdr-text] .winbtn),
    :global(html[data-hdr-text] .hovertip .hover-chapter),
    :global(html[data-hdr-text] .osd .osd-sub),
    :global(html[data-hdr-text] .precise-hint > span:not(.on)) {
      color: var(--hdr-dim) !important;
    }
    /* The seekbar's played part (and a chapter already played) and knob: white boxes beside the brighter times, they read grey. */
    :global(html[data-hdr-text] .seekfill),
    :global(html[data-hdr-text] .seekpiece.played),
    :global(html[data-hdr-text] .seekknob) {
      background: var(--hdr-white) !important;
    }
    /* A torrent's buffered stretch inside a chapter already played is SDR white over the brighter fill:
       it would read as a dimmer patch of the played part. Played is all there, so it is not drawn. */
    :global(html[data-hdr-text] .seekpiece.played .seekbuffered) {
      display: none !important;
    }
    /* The caption buttons' glyphs: their dark halo path, and a stroke-only path's default fill, give the
       icon a colour of its own, which Skathi clips at white; without them it is a `currentColor` mask and
       takes the tone. The dense shade under the title bar stands in for the halo. */
    :global(html[data-hdr-text] .winbtn .halo) {
      stroke: none !important;
    }
    :global(html[data-hdr-text] .winbtn svg path[stroke]) {
      fill: none !important;
    }
  }

  /* Windows, while the window is in half float for the brighter text (`data-hdr-window`,
     hdr-text.svelte.ts): DWM composes it over the picture in linear light, where a black layer at alpha a
     lets 1 - a through, more than the 8-bit window these were chosen in. Each takes the alpha that lets
     through what it does there (`halfFloatAlpha`); the shades and plates over the picture have theirs
     in their components. The matte bar is its own plate (it has no shade); the mini player's stays
     transparent, by its own more specific rule. */
  :global(html[data-hdr-window] .settings-backdrop) {
    background: rgba(0, 0, 0, 0.697);
  }
  :global(html[data-hdr-window]:not([data-theme='matte']):not([data-theme='minimal'])) {
    --plate: rgba(20, 20, 26, 0.967);
    --sheet: rgba(19, 19, 25, 0.967);
  }
  :global(html[data-hdr-window][data-glass][data-bar^='v1'] .osc .hovertip[data-place='near']),
  :global(html[data-hdr-window][data-theme='glass'] .volplate),
  :global(html[data-hdr-window][data-theme='glass'] .speedplate),
  :global(html[data-hdr-window][data-bar-style='matte'] .osc) {
    background: rgba(20, 20, 26, 0.874);
  }
  :global(html[data-hdr-window][data-theme='matte'] .volplate),
  :global(html[data-hdr-window][data-theme='matte'] .speedplate) {
    background: rgba(24, 24, 30, 0.958);
  }
</style>
