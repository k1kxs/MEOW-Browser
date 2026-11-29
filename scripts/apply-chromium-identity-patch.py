"""Apply only the verified Orbit patch to the owned pinned Windows tree."""
import difflib
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
CACHE = Path('D:/OrbitChromiumBuild')
source = CACHE / 'src'
if os.name != 'nt' or json.loads((CACHE / 'orbit-cache.json').read_text()).get('owner') != 'orbit-chromium-source-cache-v1':
    raise ValueError('Owned Windows cache missing')
if not json.loads((ROOT / 'research/octo/chromium-full-working-tree.json').read_text()).get('complete'):
    raise ValueError('Full source checkout not completed')
record = json.loads((ROOT / 'research/octo/chromium-identity-patch.json').read_text())
manifest = json.loads((ROOT / 'research/octo/chromium-native-sources.json').read_text())
revision = subprocess.check_output(['git', '-C', str(source), 'rev-parse', 'HEAD'], text=True).strip()
if revision != record['sourceCommit'] or revision != manifest['commit']:
    raise ValueError('Pinned source revision changed')
patch = ROOT / 'native/chromium/orbit-blink-identity.patch'
if hashlib.sha256(patch.read_bytes()).hexdigest() != record['patchSha256']:
    raise ValueError('Patch changed since verification')
marker = CACHE / 'applied-native-patch.json'
if marker.exists():
    previous = json.loads(marker.read_text())
    if previous.get('devicePatchSha256'):
        raise ValueError('A device extension is applied; preserve its combined patch metadata')
    if previous.get('patchSha256') != record['patchSha256']:
        existing = previous['files']
        if previous['sourceCommit'] != revision or set(existing) != set(record['changedFiles']):
            raise ValueError('Patch revision or file set differs; preserve and review the prior patch')
        if not record.get('applyCheck') or not record.get('reverseCheck'):
            raise ValueError('Check the revised patch against its exact-source fixture first')
        fixture = Path(record['checkedFixture'])
        subprocess.run(['git', '-C', str(fixture), 'apply', '--reverse', '--check', str(patch)],
                       check=True, creationflags=subprocess.CREATE_NO_WINDOW)
        changes = []
        for name, expected in existing.items():
            before = (source / name).read_bytes()
            if hashlib.sha256(before).hexdigest() != expected:
                raise ValueError('Applied source changed independently: ' + name)
            after = (fixture / name).read_bytes()
            changes.extend(difflib.diff_bytes(difflib.unified_diff, before.splitlines(keepends=True),
                after.splitlines(keepends=True), ('a/' + name).encode(), ('b/' + name).encode()))
        if changes:
            incremental = Path(tempfile.mkdtemp(prefix='orbit-patch-update-', dir=CACHE)) / 'update.diff'
            incremental.write_bytes(b''.join(changes))
            for options in [['--check'], []]:
                subprocess.run(['git', '-C', str(source), 'apply', *options, str(incremental)],
                               check=True, creationflags=subprocess.CREATE_NO_WINDOW)
        shutil.copy2(patch, CACHE / ('applied-' + record['patchSha256'] + '.diff'))
else:
    originals = {item['path']: item for item in manifest['files']}
    for name in record['changedFiles']:
        if name not in originals:
            if (source / name).exists():
                raise ValueError('Unexpected existing added header: ' + name)
            continue
        if hashlib.sha256((source / name).read_bytes()).hexdigest() != originals[name]['sha256']:
            raise ValueError('Source already modified; preserving it: ' + name)
    subprocess.run(['git', '-C', str(source), 'apply', '--check', str(patch)], check=True,
                   creationflags=subprocess.CREATE_NO_WINDOW)
    subprocess.run(['git', '-C', str(source), 'apply', str(patch)], check=True,
                   creationflags=subprocess.CREATE_NO_WINDOW)
    saved = CACHE / ('applied-' + record['patchSha256'] + '.diff')
    shutil.copy2(patch, saved)
subprocess.run(['git', '-C', str(source), 'apply', '--reverse', '--check', str(patch)], check=True,
               creationflags=subprocess.CREATE_NO_WINDOW)
result = dict(sourceCommit=revision, patchSha256=record['patchSha256'], applied=True,
              reverseCheck=True, compiled=False, runtimeVerified=False,
              files={name: hashlib.sha256((source / name).read_bytes()).hexdigest() for name in record['changedFiles']})
marker.write_text(json.dumps(result, indent=2) + '\n')
(ROOT / 'research/octo/chromium-patch-applied.json').write_text(json.dumps(result, indent=2) + '\n')
print(json.dumps(dict(applied=True, changedFiles=len(result['files']), compiled=False, sourceCommit=revision)))
