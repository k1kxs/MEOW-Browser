#!/usr/bin/env bash
# Package the built engine with pinned fonts/locales and Orbit's property schema.
set -euo pipefail
package_orbit_engine() {
  cache="$HOME/.cache/orbit-engine"
  browser="$cache/camoufox/browser"
  build="$browser/camoufox-158.0.1-beta.34"
  build_python="$HOME/.local/bin/python3"
  "$build_python" - "$build" "$cache" <<'PY'
import json,pathlib,sys
tree,cache=map(pathlib.Path,sys.argv[1:])
state=json.loads((tree/'.orbit-patches.json').read_text())
result=json.loads((cache/'build-result.json').read_text())
assert state.get('prepared') and not state.get('requiresRebuild') and result.get('exitCode')==0
assert (tree/'lw/properties.json').is_file()
PY
  [[ -f "$browser/bundle/fonts/groups.json" ]]
  export PATH="$HOME/.cargo/bin:$HOME/.local/bin:$PATH"
  export MOZBUILD_STATE_PATH="$cache/toolchains"
  export MOZCONFIG="$build/mozconfig"
  export RUSTUP_TOOLCHAIN=1.90.0
  export CARGO_BUILD_JOBS=1
  shopt -s nullglob
  redist=("$MOZBUILD_STATE_PATH"/vs/VC/Redist/MSVC/*/x64/Microsoft.VC*.CRT/*.dll)
  [[ ${#redist[@]} -gt 0 ]]
  mkdir -p -- "$cache/logs"
  log="$cache/logs/package-$(date -u +%Y%m%dT%H%M%SZ).log"
  cd -- "$browser"
  set +e
  "$build_python" scripts/package.py windows --version 158.0.1 --release beta.34 \
    --arch x86_64 --includes "$build/lw/properties.json" "${redist[@]}" \
    --fonts windows macos linux 2>&1 | tee "$log"
  package_status=$?
  set -e
  "$build_python" - "$package_status" "$log" <<'PY'
import json,pathlib,sys
status,log=sys.argv[1:]
cache=pathlib.Path.home()/'.cache/orbit-engine'
archive=cache/'camoufox/browser/camoufox-158.0.1-beta.34-win.x86_64.zip'
(cache/'package-result.json').write_text(json.dumps(dict(exitCode=int(status),log=log,archive=str(archive)),indent=2))
PY
  exit "$package_status"
}
package_orbit_engine "$@"
