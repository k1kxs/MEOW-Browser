#!/usr/bin/env bash
# Provision the compiler required by the pinned Gecko source, without setting
# the user's global default toolchain.
set -euo pipefail
rustup="$HOME/.cargo/bin/rustup"
[[ -x "$rustup" ]]
original_default=$("$rustup" default 2>/dev/null || true)
restore_default() {
  # rustup automatically picks the first installed toolchain as the default.
  # Preserve the prior absence of a default; existing defaults are unchanged.
  if [[ -z "$original_default" ]]; then
    "$rustup" default none
  fi
}
trap restore_default EXIT
source_util="$HOME/.cache/orbit-engine/camoufox/browser/camoufox-158.0.1-beta.34/python/mozboot/mozboot/util.py"
grep -q '^MINIMUM_RUST_VERSION = "1.90.0"' "$source_util"
"$rustup" toolchain install 1.90.0 --profile minimal --target x86_64-pc-windows-msvc
RUSTUP_TOOLCHAIN=1.90.0 "$HOME/.cargo/bin/rustc" --version
RUSTUP_TOOLCHAIN=1.90.0 "$HOME/.cargo/bin/cargo" --version
