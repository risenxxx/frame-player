#!/bin/sh
# Rebuilds the text faces the viewer may choose (fonts/{inter,golos,rubik}.woff2) and every face's
# digits alone (fonts/digits-*.woff2), each brought to Onest's size, line box and weight:
# make-faces.py says how and with which numbers. fonts/onest.woff2 is make-font.sh's.
#   src-skathi/scripts/make-faces.sh 'Onest[wght].ttf' 'Inter[opsz,wght].ttf' 'GolosText[wght].ttf' 'Rubik[wght].ttf'
# (github.com/google/fonts, ofl/{onest,inter,golostext,rubik}). Needs fonttools and brotli (pip).
set -e
py=$(head -1 "$(command -v pyftsubset)" | sed 's/^#!//')
"$py" "$(dirname "$0")/make-faces.py" "$@"
ls -l "$(dirname "$0")/../fonts"
