"""Reverse the synthetic camera patch when it is present in the tree."""
import hashlib
import json
import subprocess
from pathlib import Path

ROOT = Path('.').resolve()
CACHE = Path('D:/OrbitChromiumBuild')
SOURCE = CACHE / 'src'
REPORTS = ROOT / 'research/octo'

marker = CACHE / 'applied-native-patch.json'
applied = json.loads(marker.read_text())
record = json.loads((REPORTS / 'chromium-synthetic-cameras-patch.json').read_text())
patch = ROOT / 'native/chromium/orbit-synthetic-cameras.patch'
if applied.get('syntheticCamerasPatchSha256') != record['patchSha256']:
    print(json.dumps({'reverted': False, 'reason': 'patch not applied'}))
    raise SystemExit(0)
subprocess.run(['git', '-C', str(SOURCE), 'apply', '--reverse', str(patch)], check=True)
applied.pop('syntheticCamerasPatchSha256', None)
for name in record['changedFiles']:
    applied['files'].pop(name, None)
for name, original in record['originalHashes'].items():
    applied['files'][name] = original
marker.write_text(json.dumps(applied, indent=2) + '\n')
for name, original in record['originalHashes'].items():
    actual = hashlib.sha256((SOURCE / name).read_bytes()).hexdigest()
    if actual != original:
        raise SystemExit('Reverse did not restore: ' + name)
print(json.dumps({'reverted': True, 'restored': list(record['originalHashes'])}))
