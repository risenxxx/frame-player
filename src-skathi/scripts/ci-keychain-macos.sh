#!/usr/bin/env bash
# CI only: a keychain for release-v2.yml's macOS job, with the two Developer ID identities and a
# notarytool profile, and their names in $GITHUB_ENV for the steps after it.
#
#   APPLE_CERTIFICATE, APPLE_CERTIFICATE_PASSWORD                 Developer ID Application (.p12, base64)
#   APPLE_INSTALLER_CERTIFICATE, APPLE_INSTALLER_CERTIFICATE_PASSWORD   Developer ID Installer (.p12, base64)
#   APPLE_SIGNING_IDENTITY                                        "Developer ID Application: <team>"
#   APPLE_API_KEY, APPLE_API_ISSUER, APPLE_API_KEY_P8             the App Store Connect API key notarytool uses
#
# Writes SIGN_APP, SIGN_INSTALL, NOTARY_PROFILE and NOTARY_KEYCHAIN. The installer identity is the
# application one with "Application" replaced by "Installer": one team, one Developer ID account.
# The keychain becomes the default and joins the search list, which is where notarytool looks for
# the profile vpk names (vpk has no option for a keychain).
set -euo pipefail

: "${APPLE_SIGNING_IDENTITY:?}" "${APPLE_CERTIFICATE:?}" "${APPLE_CERTIFICATE_PASSWORD:?}"
: "${APPLE_API_KEY:?}" "${APPLE_API_ISSUER:?}" "${APPLE_API_KEY_P8:?}"
tmp="${RUNNER_TEMP:?}"
keychain="$tmp/frameplayer2-release.keychain-db"
password="$(uuidgen)"
profile=fp2-notary

security create-keychain -p "$password" "$keychain"
security set-keychain-settings -lut 21600 "$keychain"
security unlock-keychain -p "$password" "$keychain"

import_p12() { # base64 p12, its password
  local p12="$tmp/identity.p12"
  (umask 077; printf '%s' "$1" | base64 --decode > "$p12")
  # Every tool that signs with these keys: one left out asks for the keychain in a dialog nobody sees
  # and waits for ever. vpk's Setup.pkg is signed by productbuild (it hung beta.83's first run).
  security import "$p12" -k "$keychain" -P "$2" -T /usr/bin/codesign -T /usr/bin/productsign \
    -T /usr/bin/productbuild -T /usr/bin/pkgbuild -T /usr/bin/security
  rm -f "$p12"
}
import_p12 "$APPLE_CERTIFICATE" "$APPLE_CERTIFICATE_PASSWORD"
if [ -n "${APPLE_INSTALLER_CERTIFICATE:-}" ]; then
  import_p12 "$APPLE_INSTALLER_CERTIFICATE" "${APPLE_INSTALLER_CERTIFICATE_PASSWORD:-}"
fi
security set-key-partition-list -S apple-tool:,apple:,codesign:,productsign: -s -k "$password" "$keychain" >/dev/null
# Split on purpose: the list is one keychain path per word.
# shellcheck disable=SC2046
security list-keychains -d user -s "$keychain" $(security list-keychains -d user | tr -d '"')
security default-keychain -s "$keychain"

# The Developer ID intermediate, when the runner's system keychain lacks it.
if ! security find-identity -v -p codesigning "$keychain" | grep -qF "$APPLE_SIGNING_IDENTITY"; then
  curl -fsSL --retry 3 -o "$tmp/DeveloperIDG2CA.cer" https://www.apple.com/certificateauthority/DeveloperIDG2CA.cer
  security add-certificates -k "$keychain" "$tmp/DeveloperIDG2CA.cer" || true
fi

install_identity="${APPLE_SIGNING_IDENTITY/Developer ID Application/Developer ID Installer}"
security find-identity -v -p codesigning "$keychain" | grep -qF "$APPLE_SIGNING_IDENTITY" ||
  { echo "no valid Developer ID Application identity in the keychain" >&2; exit 1; }
security find-identity -v "$keychain" | grep -qF "$install_identity" ||
  { echo "no valid Developer ID Installer identity in the keychain (APPLE_INSTALLER_CERTIFICATE)" >&2; exit 1; }

key="$tmp/AuthKey_${APPLE_API_KEY}.p8"
(umask 077; printf '%s\n' "$APPLE_API_KEY_P8" > "$key")
xcrun notarytool store-credentials "$profile" --key "$key" --key-id "$APPLE_API_KEY" --issuer "$APPLE_API_ISSUER" \
  --keychain "$keychain" >/dev/null
rm -f "$key"

{
  echo "SIGN_APP=$APPLE_SIGNING_IDENTITY"
  echo "SIGN_INSTALL=$install_identity"
  echo "NOTARY_PROFILE=$profile"
  echo "NOTARY_KEYCHAIN=$keychain"
} >> "${GITHUB_ENV:?}"
echo "keychain ready: both identities, notary profile $profile"
