#!/bin/sh
# SPDX-License-Identifier: Apache-2.0
#
# Installs the justshipped executable for this platform from a release, after
# checking it against the checksum recorded for that release in checksums/ next
# to this script. Those files are committed with the action, so the commit a
# workflow pins also fixes which executable it runs; the release's own
# SHA256SUMS is never trusted. Nothing is written to the install directory
# unless the checksum matches.
#
#   install.sh resolve   print "tag=<tag>", "asset=<file name>" and "sha256=<expected digest>"
#   install.sh install   download, verify, and install
#   install.sh verify    check the installed executable again (such as one restored from a cache);
#                        on a mismatch it is deleted
#
# Settings (environment):
#   JUSTSHIPPED_VERSION      "latest" (default), "1.2.3" or "v1.2.3" (the v is dropped)
#   JUSTSHIPPED_DEFAULT_VERSION_FILE  a package.json whose version is used when
#                            JUSTSHIPPED_VERSION is empty (the action's own); 0.0.0 means latest
#   JUSTSHIPPED_OS           Linux | macOS | Windows   (default: from uname)
#   JUSTSHIPPED_ARCH         X64 | ARM64               (default: from uname)
#   JUSTSHIPPED_INSTALL_DIR  where the executable goes (required for install)
#   JUSTSHIPPED_REPO         owner/name on github.com (default cwaits6/justshipped)
#   JUSTSHIPPED_CHECKSUMS_DIR  folder of <tag>.sha256 files (default: checksums/ next to this script)
#   JUSTSHIPPED_RELEASE_DIR  local folder holding the assets and their SHA256SUMS, used instead of
#                            the network and the committed checksums (for testing a local build)
set -eu
# pipefail is POSIX.1-2024; older shells (dash before 0.5.13) lack it, and every
# pipeline below fails closed on empty output anyway.
# shellcheck disable=SC3040
if (set -o pipefail) 2>/dev/null; then set -o pipefail; fi

fail() {
  printf 'justshipped install: %s\n' "$1" >&2
  exit 1
}

mode="${1:-install}"
version="${JUSTSHIPPED_VERSION:-}"
if [ -z "$version" ] && [ -n "${JUSTSHIPPED_DEFAULT_VERSION_FILE:-}" ] && [ -f "$JUSTSHIPPED_DEFAULT_VERSION_FILE" ]; then
  # The first "version" field of the action's own package.json: the release it was cut from.
  version="$(sed -n 's/^[[:space:]]*"version":[[:space:]]*"\([^"]*\)".*/\1/p' "$JUSTSHIPPED_DEFAULT_VERSION_FILE" | head -n 1)"
  [ "$version" = 0.0.0 ] && version=""
fi
[ -n "$version" ] || version=latest
repo="${JUSTSHIPPED_REPO:-cwaits6/justshipped}"
release_dir="${JUSTSHIPPED_RELEASE_DIR:-}"

case "$repo" in
  '' | *[!0-9A-Za-z._/-]* | *..*) fail "invalid repository: $repo" ;;
esac

case "${JUSTSHIPPED_OS:-$(uname -s)}" in
  Linux | linux) os=linux ;;
  macOS | Darwin | darwin) os=darwin ;;
  Windows | windows | MINGW* | MSYS* | CYGWIN*) os=windows ;;
  *) os=unknown ;;
esac
case "${JUSTSHIPPED_ARCH:-$(uname -m)}" in
  X64 | x64 | x86_64 | amd64) arch=x64 ;;
  ARM64 | arm64 | aarch64) arch=arm64 ;;
  *) arch=unknown ;;
esac

ext=""
case "$os-$arch" in
  linux-x64 | linux-arm64 | darwin-x64 | darwin-arm64) ;;
  windows-x64) ext=".exe" ;;
  *) fail "unsupported platform ${JUSTSHIPPED_OS:-$(uname -s)}/${JUSTSHIPPED_ARCH:-$(uname -m)}; supported: linux x64/arm64, macOS x64/arm64, windows x64" ;;
esac
asset="justshipped-$os-$arch$ext"

if [ -n "$release_dir" ]; then
  tag=local
elif [ "$version" = latest ]; then
  # The redirect of /releases/latest names the tag and needs no API token.
  url="$(curl -fsSLI --proto '=https' --tlsv1.2 --retry 3 -o /dev/null -w '%{url_effective}' "https://github.com/$repo/releases/latest")" ||
    fail "could not look up the latest release of $repo"
  case "$url" in
    */releases/tag/*) tag="${url##*/}" ;;
    *) fail "$repo has no published release" ;;
  esac
else
  # Releases are tagged without a v; one given out of habit is dropped.
  case "$version" in
    v[0-9]*) tag="${version#v}" ;;
    *) tag="$version" ;;
  esac
fi

# The tag becomes part of a URL and a cache key: releases are tagged X.Y.Z,
# optionally with a pre-release suffix ("local" is the test folder).
case "$tag" in
  local) [ -n "$release_dir" ] || fail "invalid version: $tag" ;;
  [0-9]*.[0-9]*.[0-9]*) ;;
  *) fail "invalid version: $tag (use latest or 1.2.3)" ;;
esac
case "$tag" in
  *[!0-9A-Za-z._-]* | *..*) fail "invalid version: $tag (use latest or 1.2.3)" ;;
esac

# The tag is checked above, so it is safe in a path.
if [ -n "$release_dir" ]; then
  sums_file="$release_dir/SHA256SUMS"
else
  sums_file="${JUSTSHIPPED_CHECKSUMS_DIR:-$(cd "$(dirname "$0")" && pwd)/checksums}/$tag.sha256"
fi
[ -f "$sums_file" ] ||
  fail "no checksums for justshipped $tag are recorded with this copy of the action, so it cannot be verified; leave the version input unset to run the release the action is pinned to, or pin the action to a commit from release $tag or later"
expected="$(awk -v f="$asset" '$2 == f || $2 == "*" f { print $1; exit }' "$sums_file")"
case "$expected" in
  '') fail "no checksum for $asset is recorded for justshipped $tag; refusing to install" ;;
  *[!0-9a-f]*) fail "the checksum recorded for $asset in justshipped $tag is malformed; refusing to install" ;;
esac
[ "${#expected}" -eq 64 ] || fail "the checksum recorded for $asset in justshipped $tag is malformed; refusing to install"

if [ "$mode" = resolve ]; then
  printf 'tag=%s\nasset=%s\nsha256=%s\n' "$tag" "$asset" "$expected"
  exit 0
fi
case "$mode" in
  install | verify) ;;
  *) fail "unknown mode: $mode (use resolve, install or verify)" ;;
esac

install_dir="${JUSTSHIPPED_INSTALL_DIR:-}"
[ -n "$install_dir" ] || fail "JUSTSHIPPED_INSTALL_DIR is not set"

# Hashing stdin keeps the tool from decorating its output for unusual paths.
sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum <"$1" | awk '{ print $1 }'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 <"$1" | awk '{ print $1 }'
  else
    fail "no sha256sum or shasum found; cannot verify the checksum, refusing to run"
  fi
}

# Deletes the file and fails unless it has the expected digest.
check_digest() {
  actual="$(sha256_of "$1")" || exit 1
  if [ "$actual" != "$expected" ]; then
    rm -f "$1"
    printf 'justshipped install: checksum mismatch for %s\n  expected %s\n  actual   %s\n' \
      "$asset" "$expected" "$actual" >&2
    exit 1
  fi
}

if [ "$mode" = verify ]; then
  bin="$install_dir/justshipped$ext"
  [ -f "$bin" ] || fail "no executable at $bin to verify"
  check_digest "$bin"
  printf 'verified %s (%s) against the checksum pinned with the action\n' "$asset" "$tag"
  exit 0
fi

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

if [ -n "$release_dir" ]; then
  cp "$release_dir/$asset" "$tmp/$asset" || fail "$asset is not in $release_dir"
else
  curl -fsSL --proto '=https' --tlsv1.2 --retry 3 -o "$tmp/$asset" "https://github.com/$repo/releases/download/$tag/$asset" ||
    fail "could not download $asset from release $tag of $repo"
fi
check_digest "$tmp/$asset"

mkdir -p "$install_dir"
mv "$tmp/$asset" "$install_dir/justshipped$ext"
chmod +x "$install_dir/justshipped$ext"
printf 'installed %s (%s), checksum verified\n' "$asset" "$tag"
