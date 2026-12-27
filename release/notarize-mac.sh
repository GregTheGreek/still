#!/usr/bin/env bash
# Signs the Mac release with Greg's Developer ID certificate, has Apple notarize
# it and staples the tickets, so a downloaded DMG opens without Open Anyway.
# release/sign-release.sh runs it on Greg's Mac, where the certificate's private
# key and the notarization password stay in his Keychain:
#   release/notarize-mac.sh --check              checks the certificate and the password
#   release/notarize-mac.sh ARCHIVE.app.tar.gz DMG  replaces both with signed, notarized copies
set -euo pipefail

usage="usage: release/notarize-mac.sh --check | ARCHIVE.app.tar.gz DMG"
team=${STILL_APPLE_TEAM:-UHHCW7MJCV}
profile=${STILL_NOTARY_PROFILE:-still-notary}
die() { echo "$*; not notarizing" >&2; exit 1; }

[[ $(uname -s) == Darwin ]] || die "Apple signing runs on a Mac"
for c in codesign xcrun hdiutil ditto security spctl tar node; do command -v "$c" >/dev/null || die "this needs $c"; done

if [[ -n ${STILL_SIGNING_IDENTITY:-} ]]; then
  identity=$STILL_SIGNING_IDENTITY
else
  # Only certificates whose private key is in the Keychain are listed. With two
  # (an old one and its replacement) codesign can't choose by name, so we ask.
  found=$(security find-identity -v -p codesigning | grep -F "\"Developer ID Application: " | grep -F "($team)\"" || true)
  [[ -n $found ]] || die "the Keychain has no Developer ID Application certificate for team $team with its private key. Create one in Xcode › Settings › Accounts › Manage Certificates › + › Developer ID Application"
  identity=$(awk '{ print $2 }' <<<"$found" | sort -u)
  (($(wc -l <<<"$identity") == 1)) || die "the Keychain has more than one Developer ID Application certificate for team $team. Set STILL_SIGNING_IDENTITY to the hash of the one to use:
$found"
fi
xcrun notarytool history --keychain-profile "$profile" >/dev/null 2>&1 ||
  die "notarytool can't sign in with the Keychain profile \"$profile\". Save one with: xcrun notarytool store-credentials $profile --apple-id <your Apple ID> --team-id $team (it asks for an app-specific password)"

if [[ ${1:-} == --check ]]; then
  echo "signing as $(security find-identity -v -p codesigning | grep -F "$identity" | sed 's/^[^"]*"//; s/"$//' | head -1), notarizing with the Keychain profile \"$profile\""
  exit 0
fi
archive=${1:?$usage}
dmg=${2:?$usage}
[[ -f $archive && -f $dmg ]] || die "$usage"

work=$(mktemp -d)
mnt=$work/mnt
trap 'hdiutil detach -quiet -force "$mnt" 2>/dev/null || true; rm -rf "$work"' EXIT

notarize() {
  echo "Apple is notarizing $(basename "$1"); this usually takes a few minutes"
  local out id status
  out=$(xcrun notarytool submit "$1" --keychain-profile "$profile" --wait --output-format json) || true
  id=$(node -p 'JSON.parse(process.argv[1]).id || ""' "$out" 2>/dev/null) || id=
  status=$(node -p 'JSON.parse(process.argv[1]).status || ""' "$out" 2>/dev/null) || status=
  if [[ $status != Accepted ]]; then
    [[ -z $id ]] || xcrun notarytool log "$id" --keychain-profile "$profile" >&2 || true
    die "Apple did not notarize $(basename "$1") (${status:-no answer}: $out)"
  fi
}

# The app. The hardened runtime is what notarization requires; Still needs no
# entitlements under it, because WKWebView runs JavaScript in its own process.
mkdir "$work/app"
tar -xzf "$archive" -C "$work/app"
app=$work/app/Still.app
[[ -d $app ]] || die "$(basename "$archive") holds no Still.app"
xattr -cr "$app"
codesign --force --timestamp --options runtime --sign "$identity" "$app"
codesign --verify --deep --strict "$app" || die "codesign does not accept the signed Still.app"
ditto -c -k --keepParent "$app" "$work/Still.zip"
notarize "$work/Still.zip"
xcrun stapler staple -q "$app"
spctl --assess --type execute "$app" || die "Gatekeeper rejects the notarized Still.app"
# The updater unpacks the archive over the installed Still.app, so it keeps
# Tauri's layout: Still.app at the top, no AppleDouble files.
COPYFILE_DISABLE=1 tar -czf "$work/archive.tar.gz" -C "$work/app" Still.app

# The DMG. Swapping the app inside Tauri's image keeps its window layout and
# guarantees the DMG holds exactly the app the update archive holds.
hdiutil convert -quiet "$dmg" -format UDRW -o "$work/rw.dmg"
hdiutil resize -quiet -size "$(($(du -sm "$app" | cut -f1) * 2 + 20))m" "$work/rw.dmg"
hdiutil attach -quiet -nobrowse -noautoopen -mountpoint "$mnt" "$work/rw.dmg"
[[ -d $mnt/Still.app ]] || die "$(basename "$dmg") holds no Still.app"
rm -rf "$mnt/Still.app"
ditto "$app" "$mnt/Still.app"
hdiutil detach -quiet "$mnt" || hdiutil detach -quiet -force "$mnt"
hdiutil resize -quiet -sectors min "$work/rw.dmg"
out=$work/out/$(basename "$dmg")
mkdir "$work/out"
hdiutil convert -quiet "$work/rw.dmg" -format UDZO -imagekey zlib-level=9 -o "$out"
codesign --force --timestamp --sign "$identity" "$out"
notarize "$out"
xcrun stapler staple -q "$out"
spctl --assess --type open --context context:primary-signature "$out" || die "Gatekeeper rejects the notarized DMG"

mv "$work/archive.tar.gz" "$archive"
mv "$out" "$dmg"
echo "signed with Developer ID, notarized and stapled $(basename "$archive") and $(basename "$dmg")"
