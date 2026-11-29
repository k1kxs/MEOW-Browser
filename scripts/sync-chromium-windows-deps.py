"""Sync public, pinned Windows dependencies without running build hooks yet."""
import json
import os
from pathlib import Path
import subprocess

ROOT = Path(__file__).resolve().parents[1]
CACHE = Path('D:/OrbitChromiumBuild')
COMMIT = '653674df293788cf4932c40d914e9e15b41a2d31'
if os.name != 'nt' or json.loads((CACHE / 'orbit-cache.json').read_text()).get('owner') != 'orbit-chromium-source-cache-v1':
    raise ValueError('Owned Windows cache missing')
for name in ['chromium-full-working-tree.json', 'chromium-windows-tools.json', 'chromium-windows-sdk.json']:
    if not json.loads((ROOT / 'research/octo' / name).read_text()).get('complete'):
        raise ValueError('Prerequisite is incomplete: ' + name)
source = CACHE / 'src'
revision = subprocess.check_output(['git', '-C', str(source), 'rev-parse', 'HEAD'], text=True).strip()
if revision != COMMIT:
    raise ValueError('Source revision changed; preserving it')
config = """solutions = [{
    'name': 'src',
    'url': 'https://chromium.googlesource.com/chromium/src.git',
    'managed': False,
    'custom_deps': {},
    'custom_vars': {'checkout_pgo_profiles': False},
}]
target_os = ['win']
cache_dir = 'D:/OrbitChromiumBuild/git-cache'
"""
config_file = CACHE / '.gclient'
if config_file.exists() and config_file.read_text() != config:
    raise ValueError('Unknown existing .gclient configuration; preserving it')
config_file.write_text(config)
environment = dict(os.environ, DEPOT_TOOLS_UPDATE='0', DEPOT_TOOLS_WIN_TOOLCHAIN='0',
                   GIT_TERMINAL_PROMPT='0', CIPD_CACHE_DIR=str(CACHE / 'cipd-cache'),
                   VPYTHON_VIRTUALENV_ROOT=str(CACHE / 'vpython'),
                   TEMP=str(CACHE / 'tmp'), TMP=str(CACHE / 'tmp'))
environment['PATH'] = str(CACHE / 'depot_tools') + os.pathsep + environment['PATH']
sdk = json.loads((ROOT / 'research/octo/chromium-windows-sdk.json').read_text())
environment.update(GYP_MSVS_VERSION='2026', GYP_MSVS_OVERRIDE_PATH=sdk['toolchain'], WINDOWSSDKDIR=sdk['sdk'])
settings = [('http.sslBackend', 'openssl'), ('http.version', 'HTTP/1.1'),
            ('core.autocrlf', 'false'), ('core.longpaths', 'true'),
            ('core.filemode', 'false'), ('core.fscache', 'true'),
            ('core.preloadindex', 'true'), ('credential.helper', '')]
offset = int(environment.get('GIT_CONFIG_COUNT', '0'))
for index, (key, value) in enumerate(settings, offset):
    environment[f'GIT_CONFIG_KEY_{index}'] = key
    environment[f'GIT_CONFIG_VALUE_{index}'] = value
environment['GIT_CONFIG_COUNT'] = str(offset + len(settings))
report = ROOT / 'research/octo/chromium-deps-stage.json'
state = dict(phase='syncing-pinned-windows-dependencies', complete=False, sourceCommit=COMMIT,
             host='win32', hooksExecuted=False, log=str(CACHE / 'windows-deps.log'))
report.write_text(json.dumps(state, indent=2) + '\n')
try:
    with (CACHE / 'windows-deps.log').open('a') as output:
        subprocess.run(['cmd.exe', '/d', '/c', str(CACHE / 'depot_tools/gclient.bat'), 'sync',
                        '--nohooks', '--no-history', '--shallow', '--jobs=4',
                        '--output-json', str(CACHE / 'sync-result.json')],
                       cwd=CACHE, env=environment, check=True, stdout=output, stderr=subprocess.STDOUT,
                       creationflags=subprocess.CREATE_NO_WINDOW)
    revision = subprocess.check_output(['git', '-C', str(source), 'rev-parse', 'HEAD'], text=True).strip()
    if revision != COMMIT:
        raise ValueError('Dependency sync changed the source revision unexpectedly')
    state.update(phase='windows-dependencies-ready', complete=True)
except Exception as error:
    state.update(phase='failed', error=str(error))
    raise
finally:
    report.write_text(json.dumps(state, indent=2) + '\n')
    print(json.dumps(state), flush=True)
