"""Apply the geolocation patch to the pinned, idle Orbit Chromium checkout."""
import hashlib
import json
from pathlib import Path
import subprocess

from chromium_build_inputs import GEOLOCATION_SOURCE

root = Path(__file__).resolve().parents[1]
cache = Path('D:/OrbitChromiumBuild')
source = cache / 'src'
patch = root / 'native/chromium/orbit-geolocation.patch'
marker = cache / 'applied-native-patch.json'


def git(*args):
    return subprocess.check_output(['git', '-C', str(source), '-c', 'core.autocrlf=false', *args])


def digest(file):
    return hashlib.sha256(file.read_bytes()).hexdigest()


if json.loads((cache / 'orbit-cache.json').read_text())['owner'] != 'orbit-chromium-source-cache-v1':
    raise SystemExit('Expected the owned Windows Chromium cache')
applied = json.loads(marker.read_text())
if not applied.get('applied') or applied['sourceCommit'] != git('rev-parse', 'HEAD').decode().strip():
    raise SystemExit('The base Orbit patches are required')
for name, expected in applied['files'].items():
    if digest(source / name) != expected:
        raise SystemExit('Existing patch source changed: ' + name)
if applied.get('geolocationPatchSha256') == digest(patch):
    git('apply', '--reverse', '--check', str(patch))
elif applied.get('geolocationPatchSha256') or GEOLOCATION_SOURCE in applied['files']:
    raise SystemExit('A different geolocation patch is present')
else:
    git('diff', '--exit-code', 'HEAD', '--', GEOLOCATION_SOURCE)
    git('apply', '--check', str(patch))
    git('apply', str(patch))
    try:
        git('apply', '--reverse', '--check', str(patch))
        applied['files'][GEOLOCATION_SOURCE] = digest(source / GEOLOCATION_SOURCE)
        applied.update(geolocationPatchSha256=digest(patch), compiled=False, runtimeVerified=False)
        temporary = marker.with_suffix('.tmp')
        temporary.write_text(json.dumps(applied, indent=2) + '\n')
        temporary.replace(marker)
    except Exception:
        git('apply', '--reverse', str(patch))
        raise
print(applied['geolocationPatchSha256'])
