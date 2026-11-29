"""Bootstrap pinned depot_tools for Windows without updating its Git revision."""
import json
import os
from pathlib import Path
import subprocess

ROOT = Path(__file__).resolve().parents[1]
CACHE = Path('D:/OrbitChromiumBuild')
if os.name != 'nt' or json.loads((CACHE / 'orbit-cache.json').read_text()).get('owner') != 'orbit-chromium-source-cache-v1':
    raise ValueError('Owned Windows cache missing')
tools = CACHE / 'depot_tools'
pin = json.loads((ROOT / 'research/octo/chromium-tools-stage.json').read_text())['commit']
revision = subprocess.check_output(['git', '-C', str(tools), 'rev-parse', 'HEAD'], text=True).strip()
if revision != pin:
    raise ValueError('depot_tools revision changed')
for name in ['cipd-cache', 'vpython', 'tmp']:
    (CACHE / name).mkdir(exist_ok=True)
environment = dict(os.environ, DEPOT_TOOLS_UPDATE='0', DEPOT_TOOLS_WIN_TOOLCHAIN='0', GIT_TERMINAL_PROMPT='0',
                   CIPD_CACHE_DIR=str(CACHE / 'cipd-cache'), VPYTHON_VIRTUALENV_ROOT=str(CACHE / 'vpython'),
                   TEMP=str(CACHE / 'tmp'), TMP=str(CACHE / 'tmp'))
environment['PATH'] = str(tools) + os.pathsep + environment['PATH']
report = ROOT / 'research/octo/chromium-windows-tools.json'
state = dict(complete=False, host='win32', sourceCommit=pin, phase='bootstrap-cipd')
report.write_text(json.dumps(state, indent=2) + '\n')
try:
    with (CACHE / 'windows-tools.log').open('a') as output:
        for phase, script, args in [('bootstrap-cipd', tools / 'cipd_bin_setup.bat', []),
                                     ('bootstrap-runtime', tools / 'bootstrap/win_tools.bat', []),
                                     ('gclient-version', tools / 'gclient.bat', ['--version'])]:
            state['phase'] = phase
            report.write_text(json.dumps(state, indent=2) + '\n')
            subprocess.run(['cmd.exe', '/d', '/c', str(script), *args], env=environment, check=True,
                           stdout=output, stderr=subprocess.STDOUT, creationflags=subprocess.CREATE_NO_WINDOW)
    state.update(phase='windows-tools-ready', complete=True)
except Exception as error:
    state.update(phase='failed', error=str(error))
    raise
finally:
    report.write_text(json.dumps(state, indent=2) + '\n')
    print(json.dumps(state), flush=True)
