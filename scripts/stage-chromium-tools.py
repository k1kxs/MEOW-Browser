"""Pin official depot_tools inside the owned Chromium cache; do not run hooks."""
import datetime
import json
from pathlib import Path
import subprocess

ROOT = Path(__file__).resolve().parents[1]
CACHE = Path('/mnt/d/OrbitChromiumBuild')
marker = CACHE / 'orbit-cache.json'
if not marker.is_file() or json.loads(marker.read_text()).get('owner') != 'orbit-chromium-source-cache-v1':
    raise ValueError('Owned Chromium cache not initialized')
target = CACHE / 'depot_tools'
log = CACHE / 'tools-stage.log'
report = ROOT / 'research/octo/chromium-tools-stage.json'
state = dict(phase='cloning', complete=False, path=str(target), hooksExecuted=False,
             startedAt=datetime.datetime.now(datetime.timezone.utc).isoformat())
report.write_text(json.dumps(state, indent=2) + '\n')
try:
    if not target.exists():
        with log.open('a') as output:
            subprocess.run(['git', 'clone', '--depth=1',
                            'https://chromium.googlesource.com/chromium/tools/depot_tools.git', str(target)],
                           check=True, stdout=output, stderr=subprocess.STDOUT)
    origin = subprocess.check_output(['git', '-C', str(target), 'remote', 'get-url', 'origin'], text=True).strip()
    if origin != 'https://chromium.googlesource.com/chromium/tools/depot_tools.git':
        raise ValueError('Unexpected tools origin; existing checkout preserved')
    state['commit'] = subprocess.check_output(['git', '-C', str(target), 'rev-parse', 'HEAD'], text=True).strip()
    state.update(phase='tools-pinned', complete=True)
except Exception as error:
    state.update(phase='failed', error=str(error))
    raise
finally:
    state['finishedAt'] = datetime.datetime.now(datetime.timezone.utc).isoformat()
    report.write_text(json.dumps(state, indent=2) + '\n')
    print(json.dumps(state), flush=True)
