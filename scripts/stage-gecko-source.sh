#!/usr/bin/env bash
# Stage verified Firefox sources in a dedicated Linux build cache.
set -euo pipefail
if [[ $# != 1 ]]; then
  echo 'Usage: stage-gecko-source.sh /absolute/path/to/firefox-source.tar.xz' >&2
  exit 2
fi
archive=$(realpath -- "$1")
expected=a5cc16a63f4b43f01bc26e2feb12e54e5281aebdc81775cbc0e8d77dd5ceefa5055e78d2a6ad54895c397d414d1fac13d49ddf28099f534269a6a166dedafa5e
printf '%s  %s\n' "$expected" "$archive" | sha512sum --check --status
build_cache="$HOME/.cache/orbit-engine"
source_dir="$build_cache/firefox-158.0.1-unpatched"
mkdir -p -- "$build_cache"
if [[ -f "$source_dir/.orbit-source-complete" ]]; then
  [[ $(cat "$source_dir/.orbit-source-complete") == "$expected" ]]
  printf 'Verified source already staged: %s\n' "$source_dir"
  exit 0
fi
if [[ -d "$source_dir" ]] && [[ -n $(ls -A -- "$source_dir") ]]; then
  echo "Incomplete or unknown source tree at $source_dir; inspect it before continuing" >&2
  exit 1
fi
mkdir -p -- "$source_dir"
tar --extract --xz --file "$archive" --directory "$source_dir" --strip-components=1 --no-same-owner
[[ -f "$source_dir/mach" && -f "$source_dir/dom/canvas/CanvasRenderingContext2D.cpp" ]]
printf '%s\n' "$expected" > "$source_dir/.orbit-source-complete"
printf 'Staged full Firefox source: %s\n' "$source_dir"
