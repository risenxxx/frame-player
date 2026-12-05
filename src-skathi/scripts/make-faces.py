"""Rebuilds the faces the viewer may choose for the interface (Settings, Appearance, "Type"):
fonts/{inter,golos,rubik}.woff2, the whole text face, and fonts/digits-{onest,inter,golos,rubik}.woff2,
its ten digits alone (declared with `unicode-range: U+0030-0039` in app.css, first in the stack, when
the digits are another face's than the text). fonts/onest.woff2 is make-font.sh's.

    python3 src-skathi/scripts/make-faces.py Onest[wght].ttf Inter[opsz,wght].ttf GolosText[wght].ttf Rubik[wght].ttf

The upstream variable fonts are github.com/google/fonts, ofl/{onest,inter,golostext,rubik}. Needs
fonttools and brotli (pip).

Each face is normalised to Onest, so that a times readout, a settings row and a menu look the same
size and weight whichever is chosen (task 13, measured with fontTools on the upstream files):
- Size: the em is rescaled (`unitsPerEm`) so the x-height is Onest's 0.527 em. Skathi does not read
  `size-adjust` in @font-face, and `font-size-adjust` would act on every element and line box.
- Line box: ascent, descent and line gap (hhea, OS/2 typo and win) are Onest's, so a line is as tall
  and its baseline where it is with Onest: the layout was measured on Onest.
- Weight: the `wght` axis is relabelled (fvar's range and an avar map), so a CSS weight draws the
  design weight whose stems and ink match Onest's at that weight, after the size above. Measured
  (I's stem, the digits' ink, a word's ink; averaged): Rubik 400 -> 371, 500 -> 422, 600 -> 469;
  Golos 500 -> 462, 600 -> 537 (it has nothing lighter than 400); Inter 400 -> 409, 500 -> 513.
Every file is named inside as app.css names its family: Skathi matches a face by the name in the
font, not by the `font-family` of its @font-face (measured with the digits' faces).
"""

import os
import sys
import tempfile

from fontTools import subset
from fontTools.ttLib import TTFont, newTable
from fontTools.varLib import instancer
from fontTools.varLib.models import piecewiseLinearMap

HERE = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'fonts')

# Onest's metrics, per em: what every other face is brought to.
ONEST_XH = 0.527
ONEST_ASC, ONEST_DESC = 0.970, 0.305
ONEST_WIN_ASC, ONEST_WIN_DESC = 1.212, 0.334

# The text's characters, as make-font.sh subsets Onest (Latin, Cyrillic, punctuation, arrows).
TEXT = ('U+0000-02FF,U+0300-0304,U+0306-0308,U+030C,U+0329,U+0400-052F,U+1E00-1EFF,U+2000-206F,'
        'U+20A0-20C0,U+2113,U+2116,U+2122,U+2190-2193,U+2212,U+2215,U+2264-2265')
DIGITS = 'U+0030-0039'

# face: (instancing limits, pinned axes, CSS weight -> design weight, the measured points)
FACES = {
    'onest': ((300, 700), {}, None),
    'inter': ((300, 800), {'opsz': 14}, {300: 337, 400: 409, 500: 513, 600: 617, 700: 720}),
    'golos': ((400, 700), {}, {400: 400, 500: 462, 600: 537, 700: 609}),
    'rubik': ((300, 700), {}, {300: 326, 400: 371, 500: 422, 600: 469, 700: 531}),
}
FAMILY = {'onest': 'Onest', 'inter': 'Inter', 'golos': 'Golos', 'rubik': 'Rubik'}


def lerp_table(table, x):
    """The table's map at x, straight lines between its points and past its ends."""
    pts = sorted(table.items())
    if x <= pts[0][0]:
        (a, fa), (b, fb) = pts[0], pts[1]
    elif x >= pts[-1][0]:
        (a, fa), (b, fb) = pts[-2], pts[-1]
    else:
        for (a, fa), (b, fb) in zip(pts, pts[1:]):
            if a <= x <= b:
                break
    return fa + (x - a) * (fb - fa) / (b - a)


def inverse(table, y):
    inv = {v: k for k, v in table.items()}
    return lerp_table(inv, y)


def normalise(v, lo, dflt, hi):
    if v < dflt:
        return 0.0 if dflt == lo else (v - dflt) / (dflt - lo)
    return 0.0 if hi == dflt else (v - dflt) / (hi - dflt)


def reweigh(font, table):
    """Relabel `wght` so that CSS weight u draws design weight table(u)."""
    axis = next(a for a in font['fvar'].axes if a.axisTag == 'wght')
    dmin, ddef, dmax = axis.minValue, axis.defaultValue, axis.maxValue
    old = font['avar'].segments.get('wght') if 'avar' in font else None
    umin, udef, umax = (round(inverse(table, d), 2) for d in (dmin, ddef, dmax))
    keys = sorted({umin, udef, umax, *(u for u in range(int(umin) + 1, int(umax) + 1, 10))})
    seg = {}
    for u in keys:
        n_new = normalise(u, umin, udef, umax)
        n_old = normalise(min(max(lerp_table(table, u), dmin), dmax), dmin, ddef, dmax)
        seg[round(n_new, 4)] = round(piecewiseLinearMap(n_old, old) if old else n_old, 4)
    seg[-1.0], seg[0.0], seg[1.0] = -1.0, 0.0, 1.0
    axis.minValue, axis.defaultValue, axis.maxValue = umin, udef, umax
    if 'avar' not in font:
        font['avar'] = newTable('avar')
    for a in font['fvar'].axes:
        font['avar'].segments.setdefault(a.axisTag, {-1.0: -1.0, 0.0: 0.0, 1.0: 1.0})
    font['avar'].segments['wght'] = dict(sorted(seg.items()))
    # Named instances and the default's class are in the old user space.
    font['fvar'].instances = []
    font['OS/2'].usWeightClass = max(1, min(1000, round(udef)))
    return umin, udef, umax


def to_onest(font):
    """The em rescaled to Onest's x-height, and Onest's line box."""
    upm = font['head'].unitsPerEm
    glyphs = font.getGlyphSet()
    from fontTools.pens.boundsPen import BoundsPen

    pen = BoundsPen(glyphs)
    glyphs[font.getBestCmap()[ord('x')]].draw(pen)
    xh = pen.bounds[3] / upm
    em = round(upm * xh / ONEST_XH)
    font['head'].unitsPerEm = em
    hhea, os2 = font['hhea'], font['OS/2']
    hhea.ascent, hhea.descent, hhea.lineGap = round(ONEST_ASC * em), -round(ONEST_DESC * em), 0
    os2.sTypoAscender, os2.sTypoDescender, os2.sTypoLineGap = hhea.ascent, hhea.descent, 0
    os2.usWinAscent, os2.usWinDescent = round(ONEST_WIN_ASC * em), round(ONEST_WIN_DESC * em)
    os2.fsSelection |= 1 << 7  # USE_TYPO_METRICS
    # The metrics' own variations would undo the line box at other weights.
    if 'MVAR' in font:
        del font['MVAR']
    return xh, em


def rename(font, name):
    for rec in font['name'].names:
        if rec.nameID in (1, 4, 16):
            rec.string = name
        elif rec.nameID == 6:
            rec.string = name.replace(' ', '')
    for rec in list(font['name'].names):
        if rec.nameID == 17 or rec.nameID >= 256:
            font['name'].names.remove(rec)


def write(font, unicodes, out, features):
    with tempfile.TemporaryDirectory() as tmp:
        path = os.path.join(tmp, 'f.ttf')
        font.save(path)
        opts = subset.Options()
        opts.flavor = 'woff2'
        opts.hinting = False
        opts.desubroutinize = True
        opts.layout_features = features
        opts.name_IDs = [0, 1, 2, 3, 4, 5, 6, 13, 14, 16]
        f = subset.load_font(path, opts)
        s = subset.Subsetter(opts)
        s.populate(unicodes=subset.parse_unicodes(unicodes))
        s.subset(f)
        subset.save_font(f, out, opts)
    return os.path.getsize(out)


def main(paths):
    for face, path in zip(FACES, paths):
        (lo, hi), pinned, table = FACES[face]
        font = TTFont(path)
        font = instancer.instantiateVariableFont(font, {'wght': (lo, hi), **pinned})
        line = face
        if table:
            xh, em = to_onest(font)
            umin, udef, umax = reweigh(font, table)
            line += f' x-height {xh:.3f} em -> em {em}; wght {umin:g}..{udef:g}..{umax:g}'
            rename(font, f'FP {FAMILY[face]}')
            n = write(font, TEXT, os.path.join(HERE, f'{face}.woff2'), ['*'])
            line += f'; text {n} B'
            font = TTFont(os.path.join(HERE, f'{face}.woff2'))
        rename(font, f'FP Digits {FAMILY[face]}')
        n = write(font, DIGITS, os.path.join(HERE, f'digits-{face}.woff2'), [])
        print(f'{line}; digits {n} B')


if __name__ == '__main__':
    if len(sys.argv) != 5:
        sys.exit(__doc__)
    main(sys.argv[1:])
