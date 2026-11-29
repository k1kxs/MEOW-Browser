"""Apply Orbit's renderer time-zone patch to an idle, pinned build checkout."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess

from chromium_build_inputs import TIMEZONE_SOURCE

ROOT = Path(__file__).resolve().parents[1]
REPORTS = ROOT / 'research/octo'
CACHE = Path('D:/OrbitChromiumBuild')
SOURCE = CACHE / 'src'


def digest(file):
    return hashlib.sha256(file.read_bytes()).hexdigest()


def git(*args):
    return subprocess.check_output(['git', '-C', str(SOURCE), '-c', 'core.autocrlf=false', *args], text=True).strip()


def require_idle():
    jobs = subprocess.check_output(['powershell.exe', '-NoProfile', '-NonInteractive', '-Command',
        r"""$ErrorActionPreference = 'Stop'
        Get-CimInstance Win32_Process | Where-Object {
           ($_.Name -in @('ninja.exe','gn.exe','siso.exe') -and $_.CommandLine -match 'out[/\\]Orbit') -or
           ($_.Name -match '^python' -and $_.CommandLine -match '(continue-chromium-build|build-chromium-windows|verify-chromium-windows)\.py')
        } | Select-Object -ExpandProperty ProcessId"""], text=True).strip()
    if jobs:
        raise SystemExit('Wait for active Orbit build and verification jobs: ' + ', '.join(jobs.splitlines()))


parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--check', action='store_true', help='Check inputs and applicability without changing the build checkout')
args = parser.parse_args()
if os.name != 'nt' or json.loads((CACHE / 'orbit-cache.json').read_text()).get('owner') != 'orbit-chromium-source-cache-v1':
    raise SystemExit('Expected the owned Windows Chromium cache')
if not args.check:
    require_idle()

record_path = REPORTS / 'chromium-timezone-patch.json'
record = json.loads(record_path.read_text())
patch = ROOT / 'native/chromium/orbit-blink-timezone.patch'
patch_hash = digest(patch)
marker = CACHE / 'applied-native-patch.json'
applied = json.loads(marker.read_text())
commit = git('rev-parse', 'HEAD')
if (record['relativePath'] != TIMEZONE_SOURCE or record['sourceCommit'] != commit or record['patchSha256'] != patch_hash or
        not applied.get('applied') or applied['sourceCommit'] != commit):
    raise SystemExit('Time-zone patch does not match this Chromium checkout')
for name, expected in applied['files'].items():
    if digest(SOURCE / name) != expected:
        raise SystemExit('Existing patch source changed: ' + name)

target = SOURCE / TIMEZONE_SOURCE
if applied.get('timezonePatchSha256') == patch_hash:
    if applied['files'].get(TIMEZONE_SOURCE) != record['sourceSha256']:
        raise SystemExit('Applied time-zone source does not match the checked patch')
    git('apply', '--reverse', '--check', str(patch))
else:
    if applied.get('timezonePatchSha256') or TIMEZONE_SOURCE in applied['files'] or digest(target) != record['originalSha256']:
        raise SystemExit('Unexpected time-zone patch input')
    git('apply', '--check', str(patch))
    if not args.check:
        if record.get('syntaxExitCode') != 0:
            raise SystemExit('Successful pinned Clang check required before applying the patch')
        git('apply', str(patch))
        try:
            git('apply', '--reverse', '--check', str(patch))
            if digest(target) != record['sourceSha256']:
                raise ValueError('Applied time-zone source does not match the checked patch')
            (CACHE / ('applied-' + patch_hash + '.diff')).write_bytes(patch.read_bytes())
            applied['files'][TIMEZONE_SOURCE] = record['sourceSha256']
            applied.update(timezonePatchSha256=patch_hash, compiled=False, runtimeVerified=False)
            pending = marker.with_suffix('.timezone.tmp')
            pending.write_text(json.dumps(applied, indent=2) + '\n')
            pending.replace(marker)
        except Exception:
            git('apply', '--reverse', str(patch))
            raise

print(json.dumps({'sourceCommit': commit, 'patchSha256': patch_hash, 'checkOnly': args.check,
                  'applied': applied.get('timezonePatchSha256') == patch_hash}))
