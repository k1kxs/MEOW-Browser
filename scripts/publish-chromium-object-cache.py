"""Publish verified full-source packs to the existing partial object store.

Hard links share immutable pack/index files on D:. No checkout, refs, index,
existing packs or running transfer are reset, replaced or deleted.
"""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import subprocess

spec = importlib.util.spec_from_file_location('stage', Path(__file__).with_name('stage-chromium-source.py'))
stage = importlib.util.module_from_spec(spec)
spec.loader.exec_module(stage)
if json.loads((stage.CACHE / 'orbit-cache.json').read_text()).get('owner') != stage.OWNER:
    raise ValueError('Owned source cache missing')
full = stage.CACHE / 'full-windows.git'
partial = stage.CACHE / 'src'
for repository in [full, partial / '.git']:
    revision = subprocess.check_output(['git', '--git-dir', str(repository), 'rev-parse', 'HEAD'], text=True).strip()
    if revision != stage.COMMIT:
        raise ValueError('Repository revision differs from pinned upstream')
manifest = json.loads((stage.ROOT / 'research/octo/chromium-native-sources.json').read_text())
for item in manifest['files']:
    data = subprocess.check_output(['git', '--git-dir', str(full), 'cat-file', 'blob', 'HEAD:' + item['path']])
    if hashlib.sha256(data).hexdigest() != item['sha256']:
        raise ValueError('Full source differs from independently fetched source: ' + item['path'])
subprocess.run(['git', '-C', str(partial), 'config', 'gc.auto', '0'], check=True)
subprocess.run(['git', '-C', str(partial), 'config', 'maintenance.auto', 'false'], check=True)
destination = partial / '.git/objects/pack'
records = []
for pack in (full / 'objects/pack').glob('pack-*.pack'):
    index = pack.with_suffix('.idx')
    if not index.is_file():
        raise ValueError('Full pack index missing')
    with pack.open('rb') as stream:
        stream.seek(-20, 2)
        if stream.read().hex() != pack.stem[5:]:
            raise ValueError('Pack trailer differs from its identity')
    # Publish the data before the index: Git discovers complete packs by .idx.
    for file in [pack, index]:
        target = destination / file.name
        if target.exists():
            if not os.path.samefile(file, target):
                raise ValueError('Unknown existing pack; preserving it: ' + str(target))
        else:
            os.link(file, target)
    records.append(dict(pack=pack.name, bytes=pack.stat().st_size))
if not records:
    raise ValueError('No completed full snapshot packs found')
report = dict(sourceCommit=stage.COMMIT, complete=True, packs=records,
              independentlyComparedFiles=len(manifest['files']), refsOrIndexModified=False,
              originalCheckoutRestarted=False)
(stage.ROOT / 'research/octo/chromium-object-cache-published.json').write_text(json.dumps(report, indent=2) + '\n')
print(json.dumps(report), flush=True)
