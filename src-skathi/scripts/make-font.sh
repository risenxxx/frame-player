#!/bin/sh
# Rebuilds fonts/onest.woff2 from the upstream variable font.
#   src-skathi/scripts/make-font.sh Onest[wght].ttf      (github.com/google/fonts, ofl/onest)
# One file for every script the interface is in, not one per unicode-range as a browser would like it:
# Skathi draws a weight of one subset with another's glyphs when several subsets share a name (with
# Google's four files every 500 and 600 was garbage, 400 was right; Skathi 0.10, macOS, 2026-12-01).
# Needs fonttools and brotli (pip). Weights 300 to 700: nothing else is used.
set -e
here=$(cd "$(dirname "$0")/.." && pwd)
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
fonttools varLib.instancer "$1" wght=300:700 -o "$tmp/o.ttf" -q
pyftsubset "$tmp/o.ttf" --flavor=woff2 --output-file="$here/fonts/onest.woff2" \
  --layout-features='*' \
  --unicodes="U+0000-02FF,U+0300-0304,U+0306-0308,U+030C,U+0329,U+0400-052F,U+1E00-1EFF,U+2000-206F,U+20A0-20C0,U+2113,U+2116,U+2122,U+2190-2193,U+2212,U+2215,U+2264-2265"
ls -l "$here/fonts/onest.woff2"
