#!/bin/sh
# SPDX-License-Identifier: Apache-2.0
#
# Tests install.sh against a fake release folder. No network.
set -eu

here="$(cd "$(dirname "$0")" && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

release="$work/release"
mkdir -p "$release"
printf '#!/bin/sh\necho 0.0.0-pebble\n' >"$release/justshipped-linux-x64"

sums() {
  if command -v sha256sum >/dev/null 2>&1; then
    (cd "$release" && sha256sum "$@")
  else
    (cd "$release" && shasum -a 256 "$@")
  fi
}

hash_of() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum <"$1" | awk '{ print $1 }'
  else
    shasum -a 256 <"$1" | awk '{ print $1 }'
  fi
}

# Runs install.sh for linux-x64 against the fake release; output goes to $work/out.
run_install() {
  JUSTSHIPPED_RELEASE_DIR="$release" JUSTSHIPPED_INSTALL_DIR="$1" \
    JUSTSHIPPED_OS="${2:-Linux}" JUSTSHIPPED_ARCH="${3:-X64}" \
    sh "$here/install.sh" "${4:-install}" >"$work/out" 2>&1
}

ok() { printf 'ok - %s\n' "$1"; }
die() {
  printf 'not ok - %s\n' "$1" >&2
  cat "$work/out" >&2 || true
  exit 1
}

case="a matching checksum installs a runnable executable"
sums justshipped-linux-x64 >"$release/SHA256SUMS"
run_install "$work/good" || die "$case"
[ -x "$work/good/justshipped" ] || die "$case"
[ "$("$work/good/justshipped")" = "0.0.0-pebble" ] || die "$case"
ok "$case"

case="resolve prints the tag, the asset name and the expected checksum"
printf '#!/bin/sh\necho 0.0.0-pebble\n' >"$release/justshipped-windows-x64.exe"
sums justshipped-linux-x64 justshipped-windows-x64.exe >"$release/SHA256SUMS"
run_install "$work/unused" Windows X64 resolve || die "$case"
grep -qx 'tag=local' "$work/out" || die "$case"
grep -qx 'asset=justshipped-windows-x64.exe' "$work/out" || die "$case"
grep -qx "sha256=$(awk '$2 == "justshipped-windows-x64.exe" { print $1 }' "$release/SHA256SUMS")" "$work/out" || die "$case"
ok "$case"

case="verify accepts the installed executable when it is unchanged"
run_install "$work/good" Linux X64 verify || die "$case"
grep -q 'verified justshipped-linux-x64' "$work/out" || die "$case"
ok "$case"

case="verify refuses and removes an installed executable that was changed"
cp -R "$work/good" "$work/changed"
printf 'echo changed\n' >>"$work/changed/justshipped"
if run_install "$work/changed" Linux X64 verify; then die "$case"; fi
grep -q 'checksum mismatch' "$work/out" || die "$case"
[ ! -e "$work/changed/justshipped" ] || die "$case"
ok "$case"

case="verify fails when nothing is installed"
if run_install "$work/nothing" Linux X64 verify; then die "$case"; fi
grep -q 'no executable' "$work/out" || die "$case"
ok "$case"

case="a tampered executable is refused"
printf 'x' >>"$release/justshipped-linux-x64"
if run_install "$work/tampered"; then die "$case"; fi
grep -q 'checksum mismatch' "$work/out" || die "$case"
[ ! -e "$work/tampered" ] || die "$case"
ok "$case"

case="an executable missing from SHA256SUMS is refused"
: >"$release/SHA256SUMS"
if run_install "$work/missing"; then die "$case"; fi
grep -q 'checksum' "$work/out" || die "$case"
[ ! -e "$work/missing" ] || die "$case"
ok "$case"

case="an unsupported platform is refused"
if run_install "$work/unsupported" Windows ARM64; then die "$case"; fi
grep -q 'unsupported platform' "$work/out" || die "$case"
[ ! -e "$work/unsupported" ] || die "$case"
ok "$case"

# Checksums committed with the action, as the release workflow records them.
pinned="$work/checksums"
mkdir -p "$pinned"
digest="$(hash_of "$release/justshipped-linux-x64")"
other="0000000000000000000000000000000000000000000000000000000000000000"
for v in 1.2.3 1.2.3-rc.1 0.4.2 1.0.0; do
  printf '%s  justshipped-linux-arm64\n%s  justshipped-linux-x64\n' "$other" "$digest" >"$pinned/$v.sha256"
done

# Runs install.sh for a released version with the committed checksums; no network.
run_pinned() {
  JUSTSHIPPED_CHECKSUMS_DIR="$pinned" JUSTSHIPPED_VERSION="$1" JUSTSHIPPED_INSTALL_DIR="$2" \
    JUSTSHIPPED_OS=Linux JUSTSHIPPED_ARCH="${4:-X64}" \
    sh "$here/install.sh" "$3" >"$work/out" 2>&1
}

case="resolve takes the expected checksum from the checksums committed with the action"
run_pinned 1.2.3 "$work/unused" resolve || die "$case"
grep -qx "sha256=$digest" "$work/out" || die "$case"
ok "$case"

case="an executable is verified against the committed checksum, not a SHA256SUMS beside it"
mkdir -p "$work/pinned-good" "$work/pinned-bad"
cp "$release/justshipped-linux-x64" "$work/pinned-good/justshipped"
run_pinned 1.2.3 "$work/pinned-good" verify || die "$case"
printf '#!/bin/sh\necho other\n' >"$work/pinned-bad/justshipped"
printf '%s  justshipped-linux-x64\n' "$(hash_of "$work/pinned-bad/justshipped")" >"$work/pinned-bad/SHA256SUMS"
if run_pinned 1.2.3 "$work/pinned-bad" verify; then die "$case"; fi
grep -q 'checksum mismatch' "$work/out" || die "$case"
[ ! -e "$work/pinned-bad/justshipped" ] || die "$case"
ok "$case"

case="a version with no committed checksums is refused before any download"
if run_pinned 9.9.9 "$work/none" install; then die "$case"; fi
grep -q 'no checksums for justshipped 9.9.9' "$work/out" || die "$case"
[ ! -e "$work/none" ] || die "$case"
ok "$case"

case="a platform with no committed checksum is refused"
printf '%s  justshipped-linux-x64\n' "$digest" >"$pinned/2.0.0.sha256"
if run_pinned 2.0.0 "$work/none" resolve ARM64; then die "$case"; fi
grep -q 'no checksum for justshipped-linux-arm64' "$work/out" || die "$case"
ok "$case"

case="a malformed committed checksum is refused"
printf 'abc123  justshipped-linux-x64\n' >"$pinned/2.0.1.sha256"
if run_pinned 2.0.1 "$work/none" resolve; then die "$case"; fi
grep -q 'malformed' "$work/out" || die "$case"
printf '%sZ  justshipped-linux-x64\n' "$(printf '%s' "$digest" | cut -c2-)" >"$pinned/2.0.2.sha256"
if run_pinned 2.0.2 "$work/none" resolve; then die "$case"; fi
grep -q 'malformed' "$work/out" || die "$case"
ok "$case"

# Version checks run before any URL is built, so these never reach the network.
case="a malformed version is refused before any download"
# shellcheck disable=SC2016 # literal, never expanded
for bad in 'v1.2.3/../x' 'v1.2.3;id' 'main' '$(id)' 'v1' 'local'; do
  if JUSTSHIPPED_VERSION="$bad" JUSTSHIPPED_OS=Linux JUSTSHIPPED_ARCH=X64 \
    sh "$here/install.sh" resolve >"$work/out" 2>&1; then
    die "$case ($bad)"
  fi
  grep -q 'invalid version' "$work/out" || die "$case ($bad)"
done
ok "$case"

case="a v prefix is dropped: releases are tagged without one"
JUSTSHIPPED_CHECKSUMS_DIR="$pinned" JUSTSHIPPED_VERSION=v1.2.3-rc.1 JUSTSHIPPED_OS=Linux JUSTSHIPPED_ARCH=ARM64 \
  sh "$here/install.sh" resolve >"$work/out" 2>&1 || die "$case"
grep -qx 'tag=1.2.3-rc.1' "$work/out" || die "$case"

case="with no version, the action's own package.json version is used"
printf '{\n  "name": "justshipped",\n  "version": "0.4.2",\n  "dependencies": { "x": { "version": "9.9.9" } }\n}\n' >"$work/package.json"
JUSTSHIPPED_CHECKSUMS_DIR="$pinned" JUSTSHIPPED_DEFAULT_VERSION_FILE="$work/package.json" JUSTSHIPPED_OS=Linux JUSTSHIPPED_ARCH=X64 \
  sh "$here/install.sh" resolve >"$work/out" 2>&1 || die "$case"
grep -qx 'tag=0.4.2' "$work/out" || die "$case"

case="an explicit version wins over the action's own"
JUSTSHIPPED_CHECKSUMS_DIR="$pinned" JUSTSHIPPED_VERSION=1.0.0 JUSTSHIPPED_DEFAULT_VERSION_FILE="$work/package.json" JUSTSHIPPED_OS=Linux JUSTSHIPPED_ARCH=X64 \
  sh "$here/install.sh" resolve >"$work/out" 2>&1 || die "$case"
grep -qx 'tag=1.0.0' "$work/out" || die "$case"

case="a plain version is used as it is"
JUSTSHIPPED_CHECKSUMS_DIR="$pinned" JUSTSHIPPED_VERSION=1.2.3 JUSTSHIPPED_OS=Linux JUSTSHIPPED_ARCH=ARM64 \
  sh "$here/install.sh" resolve >"$work/out" 2>&1 || die "$case"
grep -qx 'tag=1.2.3' "$work/out" || die "$case"
grep -qx 'asset=justshipped-linux-arm64' "$work/out" || die "$case"
ok "$case"

# The checksums committed in this repository, read the way the action reads them: the default
# checksums folder and the action's own package.json, with no overrides.
case="the action's default version has committed checksums for every platform"
default_version="$(sed -n 's/^[[:space:]]*"version":[[:space:]]*"\([^"]*\)".*/\1/p' "$here/../packages/cli/package.json" | head -n 1)"
if [ -f "$here/checksums/$default_version.sha256" ]; then
  for platform in Linux:X64 Linux:ARM64 macOS:X64 macOS:ARM64 Windows:X64; do
    JUSTSHIPPED_DEFAULT_VERSION_FILE="$here/../packages/cli/package.json" \
      JUSTSHIPPED_OS="${platform%%:*}" JUSTSHIPPED_ARCH="${platform##*:}" \
      sh "$here/install.sh" resolve >"$work/out" 2>&1 || die "$case ($platform)"
    grep -qx "tag=$default_version" "$work/out" || die "$case ($platform)"
    grep -Eqx 'sha256=[0-9a-f]{64}' "$work/out" || die "$case ($platform)"
  done
  ok "$case"
else
  # A release pull request bumps the version before the release workflow records its sums.
  printf 'skip - %s (no checksums for %s yet)\n' "$case" "$default_version"
fi

case="0.2.0 resolves to its committed checksums"
JUSTSHIPPED_VERSION=0.2.0 JUSTSHIPPED_OS=Linux JUSTSHIPPED_ARCH=X64 \
  sh "$here/install.sh" resolve >"$work/out" 2>&1 || die "$case"
grep -qx 'sha256=16e5f4c6caac2291f23cb5468d66aec27b8077076a0c03e19a2ea69d353c36ac' "$work/out" || die "$case"
ok "$case"
