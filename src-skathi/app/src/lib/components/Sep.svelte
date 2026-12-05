<script lang="ts">
  /// The separator between two facts of one line: a dot drawn by CSS, never a "·" in the text.
  /// Its size is the same whatever face, size and weight the text around it has (a glyph would be
  /// as big and as heavy as the face makes it, and sits at a different height in each of the four);
  /// its colour is the text's, quieter. A screen reader hears nothing: the parts are said one after
  /// the other. Placed by `Parts.svelte`, which says how it stands in a line.
</script>

<span class="sep" aria-hidden="true"><span class="dot"></span></span>

<style>
  /* Halfway between the middle of the lowercase and the middle of the capitals and digits: a line
     like "S01E04 · 29:40 left" has both beside the dot, and a dot on the lowercase's middle exactly
     (as it was until 2026-12-03) read low next to the digits — 2.5 device pixels under their middle
     at 13px, 2x. Here it is 1 above the middle of "о" and 1.5 under the digits' at 2x, and (by the
     same rounding) 1 above "о" at 1x. In all four faces x-height is 0.527 em (`make-faces.py` brings
     them to Onest's) and the capitals 0.70 to 0.71 em, so the middle between is (0.527 + 0.705) / 4
     = 0.31 em over the baseline; the faces' own "·" stand at 0.27 to 0.36 em.
     In a baseline row a box with no text stands on the baseline, so the outer box is lifted by that
     and the dot inside lowered by half itself (two boxes because Skathi 0.10 drops a `calc()` of a
     font unit and `px` in an inset or a transform, and nested relative offsets add up). Skathi puts
     the dot on whole device pixels: 3px is six of them at 2x, three at 1x, never blurred.
     Measured on the home screen's cards at 13px, 2x, in the four faces: the same pixel in each. */
  .sep {
    flex: none;
    align-self: baseline;
    position: relative;
    top: -0.31em;
    width: 3px;
    height: 3px;
    margin: 0 6px;
  }

  .dot {
    position: relative;
    top: 1.5px;
    display: block;
    width: 3px;
    height: 3px;
    border-radius: 50%;
    background: currentColor;
    opacity: 0.6;
  }
</style>
