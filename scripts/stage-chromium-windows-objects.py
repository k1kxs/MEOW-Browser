"""Use Git for Windows for the full upstream snapshot after GnuTLS failures.

The isolated bare cache contains only public source objects. No existing
checkout, profile or original Linux transfer is restarted or deleted.
"""
import json
import os
from pathlib import Path
import subprocess

ROOT = Path(__file__).resolve().parents[1]
CACHE = Path('D:/OrbitChromiumBuild')
COMMIT = '653674df293788cf4932c40d914e9e15b41a2d31'
if os.name != 'nt' or json.loads((CACHE / 'orbit-cache.json').read_text()).get('owner') != 'orbit-chromium-source-cache-v1':
    raise ValueError('Run on Windows with the owned D: cache')
target = CACHE / 'full-windows.git'
report = ROOT / 'research/octo/chromium-windows-objects.json'
state = dict(phase='cloning-full-shallow-snapshot', complete=False, sourceCommit=COMMIT,
             path=str(target), client='Git for Windows / OpenSSL', workingCheckoutModified=False)
report.write_text(json.dumps(state, indent=2) + '\n')
environment = dict(os.environ, GIT_TERMINAL_PROMPT='0')
try:
    if not target.exists():
        with (CACHE / 'windows-objects.log').open('a') as output:
            subprocess.run(['git', '-c', 'credential.helper=', '-c', 'http.sslBackend=openssl',
                            '-c', 'http.version=HTTP/1.1', 'clone', '--bare', '--depth=1', '--single-branch',
                            '--branch', '157.0.8103.51', '--no-tags', '--progress',
                            'https://chromium.googlesource.com/chromium/src.git', str(target)],
                           env=environment, check=True, stdout=output, stderr=subprocess.STDOUT,
                           creationflags=subprocess.CREATE_NO_WINDOW)
    revision = subprocess.check_output(['git', '--git-dir', str(target), 'rev-parse', 'HEAD'],
                                      text=True, env=environment, creationflags=subprocess.CREATE_NO_WINDOW).strip()
    if revision != COMMIT:
        raise ValueError('Snapshot differs from pinned upstream revision')
    state.update(phase='full-shallow-objects-ready', complete=True)
except Exception as error:
    state.update(phase='failed', error=str(error))
    raise
finally:
    report.write_text(json.dumps(state, indent=2) + '\n')
    print(json.dumps(state), flush=True)
