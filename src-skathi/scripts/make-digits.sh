#!/bin/sh
# Rebuilds the digit faces the viewer may put in Onest's place (Settings, Appearance, "Digits"):
# fonts/digits-{inter,golos,rubik}.woff2, the ten digits alone, from the upstream variable fonts
# (github.com/google/fonts, ofl/inter, ofl/golostext, ofl/rubik), weights 300 to 700 where the face has
# them and Inter at its text size. Each is declared with `unicode-range: U+0030-0039` (app.css): every
# other character stays Onest's. One file per face, as make-font.sh says why.
#   src-skathi/scripts/make-digits.sh 'Inter[opsz,wght].ttf' 'GolosText[wght].ttf' 'Rubik[wght].ttf'
# Needs fonttools and brotli (pip).
set -e
here=$(cd "$(dirname "$0")/.." && pwd)
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
fonttools varLib.instancer "$1" wght=300:700 opsz=14 -o "$tmp/inter.ttf" -q
fonttools varLib.instancer "$2" wght=400:700 -o "$tmp/golos.ttf" -q
fonttools varLib.instancer "$3" wght=300:700 -o "$tmp/rubik.ttf" -q
# Each file is named inside as app.css names it ("FP Digits Inter", ...): Skathi matches a face by the
# name in the font, not by the `font-family` of its @font-face (measured: under their own names the
# three were never drawn, Onest's digits were).
py=$(head -1 "$(command -v pyftsubset)" | sed 's/^#!//')
for f in inter golos rubik; do
  case $f in inter) n="FP Digits Inter" ;; golos) n="FP Digits Golos" ;; rubik) n="FP Digits Rubik" ;; esac
  "$py" - "$tmp/$f.ttf" "$n" <<'PY'
import sys
from fontTools.ttLib import TTFont
path, name = sys.argv[1], sys.argv[2]
font = TTFont(path)
for rec in font["name"].names:
    if rec.nameID in (1, 16):
        rec.string = name
    elif rec.nameID in (4,):
        rec.string = name
    elif rec.nameID in (6,):
        rec.string = name.replace(" ", "")
font.save(path)
PY
  pyftsubset "$tmp/$f.ttf" --flavor=woff2 --output-file="$here/fonts/digits-$f.woff2" \
    --unicodes="U+0030-0039" --layout-features='' --no-hinting --desubroutinize --name-IDs='0,1,2,3,4,5,6,13,14,16,17'
done
ls -l "$here"/fonts/digits-*.woff2
