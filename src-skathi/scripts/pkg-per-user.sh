#!/usr/bin/env bash
# vpk's macOS .pkg made per-user ("Build and package (macOS)", step 4 of the README).
#
#   src-skathi/scripts/pkg-per-user.sh FEED OUT.pkg "<Developer ID Installer>" <notarytool profile>
#
# vpk's *-Setup.pkg offers an install for all users, into a root-owned /Applications bundle whose
# first update asks for a password. This expands it, sets enable_localSystem="false" in its
# Distribution, flattens it again, signs it with the Developer ID Installer identity, and notarizes
# and staples the result. NOTARY_KEYCHAIN names the keychain holding the profile, when it is not the
# default one (CI).
set -euo pipefail

FEED=$1 OUT=$2 IDENTITY=$3 PROFILE=$4
PKG=$(ls "$FEED"/*-Setup.pkg 2>/dev/null | head -1)
[ -f "$PKG" ] || { echo "no *-Setup.pkg in $FEED — run vpk pack first" >&2; exit 1; }
keychain=()
[ -n "${NOTARY_KEYCHAIN:-}" ] && keychain=(--keychain "$NOTARY_KEYCHAIN")

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
pkgutil --expand "$PKG" "$TMP/x"
sed -i '' 's/enable_localSystem="true"/enable_localSystem="false"/' "$TMP/x/Distribution"
grep -q 'enable_localSystem="false"' "$TMP/x/Distribution" ||
  { echo "the Distribution of $PKG has no enable_localSystem to turn off" >&2; exit 1; }
pkgutil --flatten "$TMP/x" "$TMP/u.pkg"
rm -f "$OUT"
productsign --timestamp --sign "$IDENTITY" "$TMP/u.pkg" "$OUT"
xcrun notarytool submit "$OUT" --keychain-profile "$PROFILE" ${keychain[@]+"${keychain[@]}"} --wait
xcrun stapler staple "$OUT"
xcrun stapler validate "$OUT"
pkgutil --check-signature "$OUT"
echo "wrote $OUT"
