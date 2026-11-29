"""Convert only known upstream WSL symlinks to Windows Git's plain-file form.

Original links are moved, individually, to a unique backup directory. Their
targets must exactly match the pinned Git blob; unfamiliar changes are kept.
"""
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import tempfile

spec = importlib.util.spec_from_file_location('stage', Path(__file__).with_name('stage-chromium-source.py'))
stage = importlib.util.module_from_spec(spec)
spec.loader.exec_module(stage)
if json.loads((stage.CACHE / 'orbit-cache.json').read_text()).get('owner') != stage.OWNER:
    raise ValueError('Owned source cache missing')
source = stage.CACHE / 'src'
revision = subprocess.check_output(['git', '-C', str(source), 'rev-parse', 'HEAD'], text=True).strip()
if revision != stage.COMMIT:
    raise ValueError('Unexpected source revision')
backup = Path(tempfile.mkdtemp(prefix='reparse-backups-', dir=stage.CACHE))
tree = subprocess.check_output(['git', '-C', str(source), 'ls-tree', '-rz', 'HEAD'])
converted = []
for entry in tree.split(b'\0'):
    if not entry:
        continue
    metadata, name = entry.split(b'\t', 1)
    mode, kind, oid = metadata.split()
    if mode != b'120000':
        continue
    relative = Path(name.decode('utf-8'))
    if relative.is_absolute() or '..' in relative.parts:
        raise ValueError('Unexpected upstream link path')
    file = source / relative
    if not file.is_symlink():
        continue
    expected = subprocess.check_output(['git', '-C', str(source), 'cat-file', 'blob', oid.decode()])
    if os.readlink(file).encode() != expected:
        raise ValueError('Link differs from pinned source; preserving it: ' + str(file))
    saved = backup / relative
    saved.parent.mkdir(parents=True, exist_ok=True)
    os.rename(file, saved)
    with file.open('xb') as output:
        output.write(expected)
    converted.append(str(relative))
report = dict(complete=True, sourceCommit=stage.COMMIT, converted=converted,
              backup=str(backup), originalLinkTargetsVerified=True, recursiveMoves=False)
(stage.ROOT / 'research/octo/chromium-windows-links.json').write_text(json.dumps(report, indent=2) + '\n')
print(json.dumps(report))
