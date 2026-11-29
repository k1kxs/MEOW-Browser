"""Apply the checked device extension after the current browser build finishes."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess

ROOT = Path(__file__).resolve().parents[1]
REPORTS = ROOT / 'research/octo'
CACHE = Path('D:/OrbitChromiumBuild')
SOURCE = CACHE / 'src'


def sha(file):
    return hashlib.sha256(file.read_bytes()).hexdigest()


def git(*args):
    return subprocess.check_output(['git', '-C', str(SOURCE), *args], text=True).strip()


if os.name != 'nt' or json.loads((CACHE / 'orbit-cache.json').read_text()).get('owner') != 'orbit-chromium-source-cache-v1':
    raise SystemExit('Expected the owned Windows Chromium cache')
jobs = subprocess.check_output(['powershell.exe', '-NoProfile', '-NonInteractive', '-Command',
    r"""$ErrorActionPreference = 'Stop'
    Get-CimInstance Win32_Process | Where-Object {
       ($_.Name -in @('ninja.exe','gn.exe','siso.exe') -and $_.CommandLine -match 'out[/\\]Orbit') -or
       ($_.Name -match '^python' -and $_.CommandLine -match '(continue-chromium-build|build-chromium-windows|verify-chromium-windows)\.py')
    } | Select-Object -ExpandProperty ProcessId"""], text=True).strip()
if jobs:
    raise SystemExit('Wait for active Orbit build and verification jobs: ' + ', '.join(jobs.splitlines()))
record = json.loads((REPORTS / 'chromium-device-patch.json').read_text())
check = json.loads((REPORTS / 'chromium-device-clang-check.json').read_text())
patch = ROOT / 'native/chromium/orbit-blink-device-identity.patch'
if (git('rev-parse', 'HEAD') != record['sourceCommit'] or check['sourceCommit'] != record['sourceCommit'] or
        not check.get('passed') or sha(patch) != record['patchSha256'] or
        sha(patch) != check['patchSha256']):
    raise SystemExit('Device patch does not match the successful pinned Clang check')
marker = CACHE / 'applied-native-patch.json'
applied = json.loads(marker.read_text())
if not applied.get('applied') or applied['sourceCommit'] != record['sourceCommit']:
    raise SystemExit('Expected the original Orbit Chromium patch')
for name, expected in applied['files'].items():
    if sha(SOURCE / name) != expected:
        raise SystemExit('Existing patch source changed: ' + name)
names = [*record['originalHashes'], record['addedHeader']]
if applied.get('devicePatchSha256') == record['patchSha256']:
    git('apply', '--reverse', '--check', str(patch))
    if not all(name in applied['files'] for name in names):
        raise SystemExit('Device patch metadata does not cover all files')
else:
    if applied.get('devicePatchSha256') or set(names).intersection(applied['files']):
        raise SystemExit('A different or overlapping device patch is already applied')
    for name, expected in record['originalHashes'].items():
        if sha(SOURCE / name) != expected:
            raise SystemExit('Unexpected device patch input: ' + name)
    if (SOURCE / record['addedHeader']).exists():
        raise SystemExit('Unexpected existing device header')
    git('apply', '--check', str(patch))
    git('apply', str(patch))
    git('apply', '--reverse', '--check', str(patch))
    shutil.copy2(patch, CACHE / ('applied-' + record['patchSha256'] + '.diff'))
    applied['files'].update({name: sha(SOURCE / name) for name in names})
    applied.update(devicePatchSha256=record['patchSha256'], compiled=False, runtimeVerified=False)
    temporary = marker.with_suffix('.tmp')
    temporary.write_text(json.dumps(applied, indent=2) + '\n')
    temporary.replace(marker)

report = {**record, 'applied': True, 'reverseCheck': True,
          'files': {name: applied['files'][name] for name in names}}
(REPORTS / 'chromium-device-patch-applied.json').write_text(json.dumps(report, indent=2) + '\n')
print(json.dumps(report))
