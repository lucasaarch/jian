#!/usr/bin/env bash
# Builds the Linux computer-helper the npm package ships, one static binary per CPU, into
# native/bin/linux/ by default: computer-helper-x64 and computer-helper-arm64, named after
# Node's process.arch. Runs on macOS and Linux alike, with no Docker and no C toolchain.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
OUT_DIR="${1:-$HERE/bin/linux}"
case "${2:-all}" in
  all) ARCHES=(x64 arm64) ;;
  x64|arm64) ARCHES=("$2") ;;
  *) echo "Usage: $0 [output-directory] [x64|arm64|all]" >&2; exit 1 ;;
esac

if ! command -v rustup >/dev/null; then
  echo "build-linux.sh needs rustup (https://rustup.rs)." >&2
  exit 1
fi

# musl, linked statically: the binary needs no libc, libX11 or libxcb from the distro it runs
# on. Every dependency is pure Rust, so nothing needs a C cross compiler, and rust-lld, which
# ships with every rustup toolchain, links both targets from any host.
export CARGO_TARGET_X86_64_UNKNOWN_LINUX_MUSL_LINKER=rust-lld
export CARGO_TARGET_AARCH64_UNKNOWN_LINUX_MUSL_LINKER=rust-lld

TARGET_DIR="$(cargo metadata --format-version 1 --no-deps --manifest-path "$HERE/Cargo.toml" \
  | sed -n 's/.*"target_directory":"\([^"]*\)".*/\1/p')"
mkdir -p "$OUT_DIR"

for arch in "${ARCHES[@]}"; do
  case "$arch" in
    x64) target=x86_64-unknown-linux-musl ;;
    arm64) target=aarch64-unknown-linux-musl ;;
  esac
  rustup target add "$target" >/dev/null
  cargo build --release --locked --manifest-path "$HERE/Cargo.toml" --target "$target"
  install -m 755 "$TARGET_DIR/$target/release/computer-helper" "$OUT_DIR/computer-helper-$arch"
  echo "Built Linux $arch helper: $OUT_DIR/computer-helper-$arch"
done
