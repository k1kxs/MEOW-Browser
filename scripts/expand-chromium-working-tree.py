"""Materialize the full pinned source with native Git for Windows."""
import json
import os
from pathlib import Path
import subprocess

ROOT = Path(__file__).resolve().parents[1]
CACHE = Path('D:/OrbitChromiumBuild')
source = CACHE / 'src'
COMMIT = '653674df293788cf4932c40d914e9e15b41a2d31'
if os.name != 'nt' or json.loads((CACHE / 'orbit-cache.json').read_text()).get('owner') != 'orbit-chromium-source-cache-v1':
    raise ValueError('Owned Windows cache missing')
published = json.loads((ROOT / 'research/octo/chromium-object-cache-published.json').read_text())
if not published.get('complete') or published['sourceCommit'] != COMMIT:
    raise ValueError('Full source objects not verified/published')
revision = subprocess.check_output(['git', '-C', str(source), 'rev-parse', 'HEAD'], text=True).strip()
if revision != COMMIT:
    raise ValueError('Source revision changed; preserving it')
for key, value in [('core.autocrlf', 'false'), ('core.filemode', 'false'), ('core.longpaths', 'true'),
                   ('core.symlinks', 'false'), ('http.sslBackend', 'openssl'),
                   ('http.version', 'HTTP/1.1'), ('gc.auto', '0')]:
    subprocess.run(['git', '-C', str(source), 'config', key, value], check=True, creationflags=subprocess.CREATE_NO_WINDOW)
report = ROOT / 'research/octo/chromium-full-working-tree.json'
state = dict(phase='verifying-clean-source', complete=False, sourceCommit=COMMIT, source=str(source))
report.write_text(json.dumps(state, indent=2) + '\n')
try:
    subprocess.run(['git', '-C', str(source), 'diff', '--quiet', '--ignore-submodules=all'], check=True,
                   creationflags=subprocess.CREATE_NO_WINDOW)
    state['phase'] = 'materializing-full-source'
    report.write_text(json.dumps(state, indent=2) + '\n')
    with (CACHE / 'full-working-tree.log').open('a') as output:
        subprocess.run(['git', '-C', str(source), 'sparse-checkout', 'disable'], check=True,
                       stdout=output, stderr=subprocess.STDOUT, creationflags=subprocess.CREATE_NO_WINDOW)
    state.update(phase='full-source-ready', complete=True,
                 dependenciesInstalled=False, compiled=False)
except Exception as error:
    state.update(phase='failed', error=str(error))
    raise
finally:
    report.write_text(json.dumps(state, indent=2) + '\n')
    print(json.dumps(state), flush=True)
