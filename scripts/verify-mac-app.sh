#!/bin/bash
# Release gate for one packaged app (the one inside the dmg and the one extracted from the zip the updater downloads):
#   scripts/verify-mac-app.sh <path-to.app> <version>
# Signature valid, bundle id, both architectures, version, URL scheme, the update swap script shipped, and the packaged JavaScript
# (app.asar is stored uncompressed, so grep sees it) carries no e2e/dev hooks and does carry the update public key.
set -euo pipefail
app=$1 version=$2
plist="$app/Contents/Info.plist"
fail() { echo "::error::$app: $*"; exit 1; }

codesign --verify --deep --strict "$app" || fail "codesign verification failed"
id=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$plist")
[ "$id" = "fun.egorka.mcworld.launcher" ] || fail "bundle id $id"
exe=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$plist")
archs=$(lipo -archs "$app/Contents/MacOS/$exe")
echo "$app architectures: $archs"
case " $archs " in *" arm64 "*) ;; *) fail "arm64 missing" ;; esac
case " $archs " in *" x86_64 "*) ;; *) fail "x86_64 missing" ;; esac
short=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$plist")
[ "$short" = "$version" ] || fail "CFBundleShortVersionString $short is not $version"
scheme=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleURLTypes:0:CFBundleURLSchemes:0' "$plist")
[ "$scheme" = "mcworld-launcher" ] || fail "URL scheme $scheme"
[ -s "$app/Contents/Resources/mac-apply-update.sh" ] || fail "the update helper script is not shipped"
asar="$app/Contents/Resources/app.asar"
[ -f "$asar" ] || fail "no app.asar"
if grep -aEq 'MCWL_E2E_|MCWL_UPDATE_FEED_URL|__MCWL_E2E__|MCWL_FAKE_ERROR|MC4CAQAwBQYDK2VwBCIEI' "$asar"; then fail "the packaged JavaScript contains e2e/dev hooks or private key material"; fi
grep -aq 'releases/latest/download' "$asar" || fail "the feed URL is not in the packaged JavaScript"
key=$(tr -d '\n' < "$(dirname "$0")/../build/update-public-key.pem" | sed -E 's/-----[A-Z ]+-----//g')
grep -aqF "$key" "$asar" || fail "the update public key in build/update-public-key.pem is not the one packaged"
echo "$app: ok"
