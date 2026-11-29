"""Apply the checked Orbit font-list patch to the owned Chromium tree."""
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


def git(*args, check=True):
    result = subprocess.run(['git', '-C', str(SOURCE), *args], text=True,
                            capture_output=True, check=False)
    if check and result.returncode != 0:
        raise SystemExit(result.stderr.strip() or 'git command failed: ' + ' '.join(args))
    return result


if os.name != 'nt' or json.loads((CACHE / 'orbit-cache.json').read_text()).get('owner') != 'orbit-chromium-source-cache-v1':
    raise SystemExit('Expected the owned Windows Chromium cache')
active = subprocess.check_output(['powershell.exe', '-NoProfile', '-NonInteractive', '-Command',
    r"""$ErrorActionPreference = 'Stop'
    Get-CimInstance Win32_Process | Where-Object {
       ($_.Name -in @('ninja.exe','gn.exe','siso.exe') -and $_.CommandLine -match 'out[/\\]Orbit') -or
       ($_.Name -match '^python' -and $_.CommandLine -match '(continue-chromium-build|build-chromium-windows|verify-chromium-windows)\.py')
    } | Select-Object -ExpandProperty ProcessId"""], text=True).strip()
if active:
    raise SystemExit('Wait for active Orbit build or verification jobs: ' + ', '.join(active.splitlines()))

record = json.loads((REPORTS / 'chromium-fonts-patch.json').read_text())
patch = ROOT / 'native/chromium/orbit-blink-fonts.patch'
if not record.get('applyCheck') or sha(patch) != record['patchSha256']:
    raise SystemExit('Fonts patch does not match the successful apply check')
marker = CACHE / 'applied-native-patch.json'
applied = json.loads(marker.read_text())
if not applied.get('applied') or applied['sourceCommit'] != record['sourceCommit']:
    raise SystemExit('Expected the original Orbit Chromium patch in the tree')
names = [*record['changedFiles'], *record['addedFiles']]
if applied.get('fontsPatchSha256') == record['patchSha256']:
    git('apply', '--reverse', '--check', str(patch))
    if not all(name in applied['files'] for name in names):
        raise SystemExit('Fonts patch metadata does not cover all files')
else:
    if applied.get('fontsPatchSha256'):
        raise SystemExit('A different fonts patch is already applied')
    for name, expected in record['originalHashes'].items():
        if sha(SOURCE / name) != expected:
            raise SystemExit('Unexpected fonts patch input: ' + name)
    for name in record['addedFiles']:
        if (SOURCE / name).exists():
            raise SystemExit('Unexpected existing file: ' + name)
    git('apply', '--check', str(patch))
    git('apply', str(patch))
    git('apply', '--reverse', '--check', str(patch))
    shutil.copy2(patch, CACHE / ('applied-' + record['patchSha256'] + '.diff'))
    applied['files'].update({name: sha(SOURCE / name) for name in names})
    applied.update(fontsPatchSha256=record['patchSha256'], compiled=False, runtimeVerified=False)
    temporary = marker.with_suffix('.tmp')
    temporary.write_text(json.dumps(applied, indent=2) + '\n')
    temporary.replace(marker)

report = {**record, 'applied': True, 'reverseCheck': True,
          'files': {name: applied['files'][name] for name in names}}
(REPORTS / 'chromium-fonts-patch-applied.json').write_text(json.dumps(report, indent=2) + '\n')
print(json.dumps({key: value for key, value in report.items() if key != 'originalHashes'}))
