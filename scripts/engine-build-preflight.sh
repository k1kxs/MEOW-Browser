#!/usr/bin/env bash
# Report prerequisites without changing the host or invoking privilege prompts.
set -uo pipefail
missing=0
for tool in python3 git make patch tar xz curl unzip c++ pkg-config msiextract 7z; do
  if command -v "$tool" >/dev/null 2>&1; then
    printf 'present %s: %s\n' "$tool" "$(command -v "$tool")"
  else
    printf 'missing %s\n' "$tool"
    missing=1
  fi
done
for tool in rustc cargo rustup; do
  if command -v "$tool" >/dev/null 2>&1; then
    printf 'present %s: %s\n' "$tool" "$(command -v "$tool")"
  elif [[ -x "$HOME/.cargo/bin/$tool" ]]; then
    printf 'present %s (not on PATH): %s\n' "$tool" "$HOME/.cargo/bin/$tool"
  else
    printf 'missing %s (mach bootstrap can provision Rust)\n' "$tool"
  fi
done
build_python=''
for candidate in "$HOME/.local/bin/python3" python3.14 python3.13 python3.12 python3.11 python3; do
  if command -v "$candidate" >/dev/null 2>&1 &&
      "$candidate" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 11) else 1)' 2>/dev/null; then
    build_python="$candidate"
    break
  fi
done
if [[ -n "$build_python" ]]; then
  printf 'build Python: %s\n' "$build_python"
  "$build_python" --version
else
  printf 'missing Python >= 3.11\n'
  missing=1
fi
printf '\nSource staging:\n'
source_dir="$HOME/.cache/orbit-engine/firefox-158.0.1-unpatched"
if [[ -f "$source_dir/.orbit-source-complete" ]]; then
  printf 'complete %s\n' "$source_dir"
else
  printf 'not complete %s\n' "$source_dir"
fi
exit "$missing"
