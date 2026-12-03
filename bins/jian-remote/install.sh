#!/bin/sh
# Installs Jian Remote's standalone worker on Linux: downloads the binary of a GitHub release,
# checks it against the SHA-256 published beside it, and puts it on your PATH.
#
#   curl -fsSL https://raw.githubusercontent.com/lucasaarch/jian/core-rust/bins/jian-remote/install.sh | sh
#
# Options (after `sh -s --` when piped):
#   --pre            the newest release including candidates (-rc.N); the default is the newest
#                    final release. The same as JIAN_REMOTE_PRE=1.
#   --version X.Y.Z  one release, candidates included (1.2.3 or 1.2.3-rc.1).
#   -- ARGS...       run `jian-remote install ARGS...` after installing, to pair the machine.
#
# JIAN_REMOTE_INSTALL_DIR chooses the folder: ~/.local/bin, or /usr/local/bin for root.
# Only Linux, x86_64 and aarch64. On macOS and Windows the desktop app makes the computer a machine.

set -eu

REPOSITORY=lucasaarch/jian

say() { printf '%s\n' "$*"; }
fail() {
  printf 'Error: %s\n' "$*" >&2
  exit 1
}

pre=${JIAN_REMOTE_PRE:-}
case $pre in 1 | true | yes) pre=1 ;; *) pre= ;; esac
version=
while [ $# -gt 0 ]; do
  case $1 in
    --pre) pre=1 ;;
    --version)
      [ $# -ge 2 ] || fail '--version needs a version such as 1.2.3.'
      version=${2#v}
      shift
      ;;
    --) shift; break ;;
    -h | --help) sed -n '2,13p' "$0" 2>/dev/null | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) fail "Unknown option: $1 (see --help)." ;;
  esac
  shift
done
# What is left (after `--`) goes to `jian-remote install`.

[ "$(uname -s)" = Linux ] ||
  fail "This installs the standalone worker on Linux only. On macOS and Windows, use the Jian desktop app: it makes that computer a machine (Settings, Machines, This computer)."

case $(uname -m) in
  x86_64 | amd64) arch=x86_64 ;;
  aarch64 | arm64) arch=aarch64 ;;
  *) fail "No build for $(uname -m): Jian Remote has x86_64 and aarch64 builds for Linux." ;;
esac
asset=jian-remote-linux-$arch

command -v curl >/dev/null 2>&1 || fail 'curl is needed to download the release.'
if command -v sha256sum >/dev/null 2>&1; then
  sha256() { sha256sum "$1" | cut -d ' ' -f 1; }
elif command -v shasum >/dev/null 2>&1; then
  sha256() { shasum -a 256 "$1" | cut -d ' ' -f 1; }
else
  fail 'sha256sum is needed to check the download.'
fi

if [ -n "$version" ]; then
  base="https://github.com/$REPOSITORY/releases/download/v$version"
  what="release $version"
elif [ -n "$pre" ]; then
  # The list holds candidates too (never drafts). In sort's version order a `~` goes before the
  # end of a number, which puts 1.2.3-rc.1 before 1.2.3 as semver does.
  listing=$(curl -fsSL "https://api.github.com/repos/$REPOSITORY/releases?per_page=100") ||
    fail 'Could not list the releases on GitHub.'
  tag=$(printf '%s\n' "$listing" | tr ',' '\n' |
    sed -n 's/.*"tag_name": *"v\([0-9][^"]*\)".*/\1/p' |
    sed 's/-/~/' | sort -V | tail -n 1 | sed 's/~/-/')
  [ -n "$tag" ] || fail 'There is no release yet.'
  base="https://github.com/$REPOSITORY/releases/download/v$tag"
  what="release $tag (the newest, candidates included)"
else
  # GitHub's latest release is never a candidate.
  base="https://github.com/$REPOSITORY/releases/latest/download"
  what='the latest final release'
fi

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT INT TERM

say "Downloading $asset from $what"
status=$(curl -sSL -o "$work/$asset" -w '%{http_code}' "$base/$asset") || fail "Could not reach GitHub."
if [ "$status" != 200 ]; then
  if [ -z "$version" ] && [ -z "$pre" ] && [ "$status" = 404 ]; then
    fail "There is no final release yet. Run this installer again with --pre (or JIAN_REMOTE_PRE=1) to get the newest candidate."
  fi
  fail "Download failed (HTTP $status): $base/$asset"
fi
curl -fsSL -o "$work/$asset.sha256" "$base/$asset.sha256" ||
  fail "The release has no $asset.sha256, so the download cannot be checked."

expected=$(cut -d ' ' -f 1 "$work/$asset.sha256" | tr 'A-F' 'a-f')
actual=$(sha256 "$work/$asset")
[ "$expected" = "$actual" ] ||
  fail "The download does not match its checksum (expected $expected, got $actual). Nothing was installed."

if [ -n "${JIAN_REMOTE_INSTALL_DIR:-}" ]; then
  dir=$JIAN_REMOTE_INSTALL_DIR
elif [ "$(id -u)" = 0 ]; then
  dir=/usr/local/bin
else
  dir=${HOME:?HOME is not set}/.local/bin
fi
mkdir -p "$dir" || fail "Could not create $dir."
chmod 755 "$work/$asset"
# Moved over the old file, so a running worker keeps its own copy until it restarts.
mv "$work/$asset" "$dir/jian-remote.new" && mv "$dir/jian-remote.new" "$dir/jian-remote" ||
  fail "Could not write $dir/jian-remote."
say "Installed $("$dir/jian-remote" version) in $dir/jian-remote"
case :$PATH: in *":$dir:"*) ;; *) say "Add $dir to your PATH to run it by name." ;; esac

if [ $# -gt 0 ]; then
  rm -rf "$work"
  exec "$dir/jian-remote" install "$@"
fi
say
say 'Next, pair this machine with your gateway and start the service:'
say "  $dir/jian-remote install --gateway https://YOUR-GATEWAY --token-prompt"
say 'The gateway shows the exact command, with this machine'"'"'s token, under Settings, Machines.'
