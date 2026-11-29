#!/usr/bin/env bash
# Provision build toolchains in Orbit's dedicated user cache.
set -euo pipefail
build="$HOME/.cache/orbit-engine/camoufox/browser/camoufox-158.0.1-beta.34"
build_python="$HOME/.local/bin/python3"
"$build_python" -c 'import json,sys; state=json.load(open(sys.argv[1])); assert state.get("prepared") and state.get("target")=="x86_64-pc-windows-msvc"' "$build/.orbit-patches.json"
export PATH="$HOME/.cargo/bin:$HOME/.local/bin:$PATH"
export MOZBUILD_STATE_PATH="$HOME/.cache/orbit-engine/toolchains"
export MOZCONFIG="$build/mozconfig"
mkdir -p -- "$MOZBUILD_STATE_PATH"
cd -- "$build"
exec "$build_python" mach --no-interactive bootstrap \
  --application-choice=browser --no-system-changes
