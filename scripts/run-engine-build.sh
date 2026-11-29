#!/usr/bin/env bash
# Configure or compile the prepared Windows engine, preserving complete logs.
set -euo pipefail
run_orbit_build() {
mode=${1:-configure}
case "$mode" in configure|build) ;; *) echo 'Expected configure or build' >&2; exit 2 ;; esac
build="$HOME/.cache/orbit-engine/camoufox/browser/camoufox-158.0.1-beta.34"
build_python="$HOME/.local/bin/python3"
"$build_python" -c 'import json,sys; state=json.load(open(sys.argv[1])); assert state.get("prepared") and state.get("target")=="x86_64-pc-windows-msvc"' "$build/.orbit-patches.json"
export PATH="$HOME/.cargo/bin:$HOME/.local/bin:$PATH"
export MOZBUILD_STATE_PATH="$HOME/.cache/orbit-engine/toolchains"
export MOZCONFIG="$build/mozconfig"
export CARGO_BUILD_JOBS=1
export RUSTUP_TOOLCHAIN=1.90.0
for tool in msiextract 7z; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    printf 'Missing Windows SDK extraction tool: %s\n' "$tool" >&2
    exit 1
  fi
done
mkdir -p -- "$HOME/.cache/orbit-engine/logs"
log="$HOME/.cache/orbit-engine/logs/$mode-$(date -u +%Y%m%dT%H%M%SZ).log"
cd -- "$build"
set +e
"$build_python" mach "$mode" 2>&1 | tee "$log"
build_status=$?
set -e
"$build_python" - "$mode" "$build_status" "$log" <<'PY'
import json,pathlib,sys
mode,status,log=sys.argv[1:]
path=pathlib.Path.home()/'.cache/orbit-engine'/f'{mode}-result.json'
path.write_text(json.dumps(dict(mode=mode,exitCode=int(status),log=log),indent=2))
if mode == 'build' and int(status) == 0:
    journal=pathlib.Path.cwd()/'.orbit-patches.json'
    state=json.loads(journal.read_text())
    state['requiresRebuild']=False
    journal.write_text(json.dumps(state,indent=2))
PY
exit "$build_status"
}

# Bash parses the function before starting a long-running command, so later
# file edits cannot change the remainder of this invocation midway through it.
run_orbit_build "$@"
