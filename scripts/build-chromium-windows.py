"""Run pinned Chromium hooks, GN, browser build and archive in the owned cache.

Each phase requires its predecessor's successful report. Logs stay on D:;
neither a launched job nor generated Ninja files count as a compiled browser.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
import time

from chromium_build_inputs import graph_inputs

ROOT = Path(__file__).resolve().parents[1]
CACHE = Path('D:/OrbitChromiumBuild')
SOURCE = CACHE / 'src'
COMMIT = '653674df293788cf4932c40d914e9e15b41a2d31'
parser = argparse.ArgumentParser()
parser.add_argument('phase', choices=['hooks', 'generate', 'compile', 'archive'])
args = parser.parse_args()
if os.name != 'nt' or json.loads((CACHE / 'orbit-cache.json').read_text()).get('owner') != 'orbit-chromium-source-cache-v1':
    raise ValueError('Owned Windows cache missing')
prerequisite = {'hooks': 'chromium-deps-stage.json',
                'generate': 'chromium-build-hooks.json',
                'compile': 'chromium-build-generate.json',
                'archive': 'chromium-build-compile.json'}[args.phase]
previous = json.loads((ROOT / 'research/octo' / prerequisite).read_text())
if not previous.get('complete'):
    raise ValueError('Incomplete prerequisite: ' + prerequisite)
revision = subprocess.check_output(['git', '-C', str(SOURCE), 'rev-parse', 'HEAD'], text=True).strip()
if revision != COMMIT:
    raise ValueError('Source revision changed')
patch = json.loads((CACHE / 'applied-native-patch.json').read_text())
if not patch.get('applied') or patch['sourceCommit'] != COMMIT:
    raise ValueError('Native patch is not applied to this revision')
rebaseline_path = ROOT / 'research/octo/chromium-midl-rebaseline.json'
rebaseline = json.loads(rebaseline_path.read_text()) if rebaseline_path.exists() else None
midl_references = {
    SOURCE / 'third_party/win_build_output/midl/chrome/updater/app/server/win/x64/updater_legacy_idl.tlb',
    SOURCE / 'third_party/win_build_output/midl/chrome/windows_services/elevated_tracing_service/x64/tracing_service_idl.tlb',
}
def verify_source_files():
    for relative, expected in patch['files'].items():
        if hashlib.sha256((SOURCE / relative).read_bytes()).hexdigest() != expected:
            raise ValueError('Applied source changed: ' + relative)
    if rebaseline:
        allowed = {file.resolve() for file in midl_references}
        for record in [rebaseline, *rebaseline.get('additional', [])]:
            target = Path(record['target']).resolve()
            if target not in allowed or hashlib.sha256(target.read_bytes()).hexdigest() != record['replacementSha256']:
                raise ValueError('Windows MIDL reference output changed: ' + str(target))
            allowed.remove(target)


verify_source_files()


def describe(path):
    with path.open('rb') as stream:
        digest = hashlib.file_digest(stream, 'sha256').hexdigest()
    return dict(path=str(path), bytes=path.stat().st_size, sha256=digest)


def check_compiled_artifacts():
    if (not previous.get('chromiumCompiled') or previous['sourceCommit'] != revision or
            previous['nativePatch'] != patch):
        raise ValueError('The completed compile report does not match this source and patch')
    for name in ['chrome.exe', 'chrome.dll']:
        if describe(out / name) != previous['artifacts'][name]:
            raise ValueError('Compiled artifact changed before packaging: ' + name)


sdk = json.loads((ROOT / 'research/octo/chromium-windows-sdk.json').read_text())
environment = dict(os.environ, DEPOT_TOOLS_UPDATE='0',
                   DEPOT_TOOLS_WIN_TOOLCHAIN='0' if args.phase == 'hooks' else '1',
                   GIT_TERMINAL_PROMPT='0', CIPD_CACHE_DIR=str(CACHE / 'cipd-cache'),
                   VPYTHON_VIRTUALENV_ROOT=str(CACHE / 'vpython'),
                   TEMP=str(CACHE / 'tmp'), TMP=str(CACHE / 'tmp'),
                   GYP_MSVS_VERSION='2026', GYP_MSVS_OVERRIDE_PATH=sdk['toolchain'],
                   WINDOWSSDKDIR=sdk['sdk'])
environment['PATH'] = str(CACHE / 'depot_tools') + os.pathsep + environment['PATH']
out = SOURCE / 'out/Orbit'
gn_args = '''is_debug = false
is_component_build = false
is_official_build = false
target_cpu = "x64"
symbol_level = 0
blink_symbol_level = 0
v8_symbol_level = 0
use_remoteexec = false
use_siso = false
use_thin_lto = false
chrome_pgo_phase = 0
'''
if args.phase == 'hooks':
    command = ['cmd.exe', '/d', '/c', str(CACHE / 'depot_tools/gclient.bat'), 'runhooks']
    cwd = CACHE
elif args.phase == 'generate':
    out.mkdir(parents=True, exist_ok=True)
    args_file = out / 'args.gn'
    if args_file.exists() and args_file.read_text() != gn_args:
        raise ValueError('Unknown GN arguments; preserving existing build')
    args_file.write_text(gn_args)
    command = [str(SOURCE / 'buildtools/win/gn.exe'), 'gen', 'out/Orbit', '--fail-on-unused-args']
    cwd = SOURCE
else:
    if (out / 'args.gn').read_text() != gn_args:
        raise ValueError('GN arguments changed after generation')
    if args.phase == 'compile' and graph_inputs(previous['nativePatch']) != graph_inputs(patch):
        raise ValueError('Regenerate GN after changing the applied patch set')
    if args.phase == 'archive':
        check_compiled_artifacts()
    target = 'chrome' if args.phase == 'compile' else 'mini_installer_archive'
    command = ['cmd.exe', '/d', '/c', str(CACHE / 'depot_tools/autoninja.bat'), '-C', 'out/Orbit', '-j4', target]
    cwd = SOURCE
log = CACHE / ('windows-build-' + args.phase + '.log')
report = ROOT / 'research/octo' / ('chromium-build-' + args.phase + '.json')
state = dict(phase=args.phase, complete=False, chromiumCompiled=False,
             sourceCommit=COMMIT, nativePatch=patch, command=command,
             log=str(log), startedAt=time.time())
if rebaseline:
    state['midlRebaseline'] = rebaseline
report.write_text(json.dumps(state, indent=2) + '\n')
try:
    with log.open('a') as output:
        subprocess.run(command, cwd=cwd, env=environment, check=True,
                       stdout=output, stderr=subprocess.STDOUT,
                       creationflags=subprocess.CREATE_NO_WINDOW)
    if subprocess.check_output(['git', '-C', str(SOURCE), 'rev-parse', 'HEAD'], text=True).strip() != COMMIT:
        raise ValueError('Source revision changed during build phase')
    verify_source_files()
    if args.phase == 'compile':
        artifacts = {name: describe(out / name) for name in ['chrome.exe', 'chrome.dll']}
        state.update(chromiumCompiled=True, artifacts=artifacts, runtimeVerified=False)
    elif args.phase == 'archive':
        check_compiled_artifacts()
        state.update(chromiumCompiled=True, runtimeVerified=False,
                     archives={name: describe(out / name) for name in ('chrome.7z', 'chrome.packed.7z')},
                     packageRecipe=describe(SOURCE / 'chrome/installer/mini_installer/chrome.release'))
    state.update(complete=True)
except Exception as error:
    state.update(error=str(error))
    raise
finally:
    state['finishedAt'] = time.time()
    report.write_text(json.dumps(state, indent=2) + '\n')
    print(json.dumps({key: value for key, value in state.items() if key != 'nativePatch'}), flush=True)
