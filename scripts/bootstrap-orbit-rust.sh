#!/usr/bin/env bash
# Install the official Rust toolchain manager without changing shell profiles.
set -euo pipefail
if [[ -x "$HOME/.cargo/bin/rustup" ]]; then
  "$HOME/.cargo/bin/rustup" --version
  exit 0
fi
[[ $(uname -m) == x86_64 && $(uname -s) == Linux ]]
download_dir="$HOME/.cache/orbit-engine/rustup-installer"
mkdir -p -- "$download_dir"
url=https://static.rust-lang.org/rustup/dist/x86_64-unknown-linux-gnu/rustup-init
curl --fail --location --proto '=https' --connect-timeout 20 --max-time 180 \
  "$url" --output "$download_dir/rustup-init"
curl --fail --location --proto '=https' --connect-timeout 20 --max-time 60 \
  "$url.sha256" --output "$download_dir/rustup-init.sha256"
cd -- "$download_dir"
sha256sum --check rustup-init.sha256
chmod u+x rustup-init
./rustup-init -y --no-modify-path --default-toolchain none
"$HOME/.cargo/bin/rustup" --version
