#!/usr/bin/env bash
# Prepare a separate build tree; never reset or delete a source checkout.
set -euo pipefail
cache="$HOME/.cache/orbit-engine"
checkout="$cache/camoufox"
pristine="$cache/firefox-158.0.1-unpatched"
build="$checkout/browser/camoufox-158.0.1-beta.34"
[[ $(git -C "$checkout" rev-parse HEAD) == c3ad3bf2c3c6e93225aa6587246c8b70f9314664 ]]
[[ -f "$pristine/.orbit-source-complete" ]]
if [[ -f "$build/.orbit-tree-copied" ]]; then
  printf 'Build tree already copied: %s\n' "$build"
  exit 0
fi
if [[ -e "$build" ]]; then
  echo "Inspect existing incomplete build directory before proceeding: $build" >&2
  exit 1
fi
cp -a -- "$pristine" "$build"
printf '%s\n' c3ad3bf2c3c6e93225aa6587246c8b70f9314664 > "$build/.orbit-tree-copied"
printf 'Prepared separate build tree: %s\n' "$build"
