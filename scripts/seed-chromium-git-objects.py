"""Recover failed partial-clone blob transport through immutable Gitiles GETs.

Only missing objects from the pinned sparse tree are written, after matching
their Git blob IDs. The live checkout is not restarted and refs/index/working
files are not changed. Atomic immutable object additions may coexist with Git.
"""
import base64
from concurrent.futures import ThreadPoolExecutor, as_completed
import hashlib
import importlib.util
import json
import os
from pathlib import Path, PurePosixPath
import subprocess
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import zlib

specification = importlib.util.spec_from_file_location(
    'stage_chromium_source', Path(__file__).with_name('stage-chromium-source.py'))
stage = importlib.util.module_from_spec(specification)
specification.loader.exec_module(stage)
CACHE, COMMIT, OWNER, ROOT, SPARSE_DIRS = stage.CACHE, stage.COMMIT, stage.OWNER, stage.ROOT, stage.SPARSE_DIRS

marker = CACHE / 'orbit-cache.json'
if not marker.is_file() or json.loads(marker.read_text()).get('owner') != OWNER:
    raise ValueError('Owned Chromium cache missing')
source = CACHE / 'src'
revision = subprocess.check_output(['git', '-C', str(source), 'rev-parse', 'HEAD'], text=True).strip()
if revision != COMMIT:
    raise ValueError('Source is not the pinned revision')
objects = source / '.git/objects'
reader = Path(tempfile.mkdtemp(prefix='object-reader-', dir=CACHE))
subprocess.run(['git', 'init', '--bare', '-q', str(reader)], check=True)
environment = dict(os.environ, GIT_OBJECT_DIRECTORY=str(objects), GIT_TERMINAL_PROMPT='0')
tree = subprocess.check_output(['git', '-C', str(source), 'ls-tree', '-rz', '--full-tree', 'HEAD'])
parents = {''}
for directory in SPARSE_DIRS:
    parents.update(str(parent) for parent in PurePosixPath(directory).parents if str(parent) != '.')
selected = {}
for entry in tree.split(b'\0'):
    if not entry:
        continue
    metadata, raw_name = entry.split(b'\t', 1)
    _, kind, raw_oid = metadata.split()
    if kind != b'blob':
        continue
    name = raw_name.decode('utf-8')
    parent = name.rpartition('/')[0]
    if parent in parents or any(name.startswith(directory + '/') for directory in SPARSE_DIRS):
        selected.setdefault(raw_oid.decode(), name)


def local_objects(oids):
    output = subprocess.check_output(['git', '--git-dir', str(reader), 'cat-file',
                                      '--batch-check=%(objectname) %(objecttype)'],
                                     input=('\n'.join(oids) + '\n').encode(), env=environment)
    return {line.split()[0].decode() for line in output.splitlines() if line.endswith(b' blob')}


existing = local_objects(selected)
missing = {oid: name for oid, name in selected.items() if oid not in existing}
report_file = ROOT / 'research/octo/chromium-object-seed.json'
state = dict(commit=COMMIT, selectedObjects=len(selected), existingObjects=len(existing),
             missingObjects=len(missing), seededObjects=0, bytesDownloaded=0,
             workingTreeModified=False, originalCheckoutRestarted=False, complete=False, errors=[])


def journal():
    report_file.write_text(json.dumps(state, indent=2) + '\n')
    print(json.dumps({key: state[key] for key in ['selectedObjects', 'seededObjects', 'complete']}), flush=True)


def fetch(item):
    oid, name = item
    url = f'https://chromium.googlesource.com/chromium/src/+/{COMMIT}/{urllib.parse.quote(name, safe="/")}?format=TEXT'
    for attempt in range(3):
        try:
            with urllib.request.urlopen(url, timeout=45) as response:
                encoded = response.read(192 * 1024 * 1024 + 1)
            if len(encoded) > 192 * 1024 * 1024:
                raise ValueError('Oversized Gitiles object: ' + name)
            data = base64.b64decode(encoded, validate=True)
            break
        except urllib.error.HTTPError as error:
            if error.code not in [429, 500, 502, 503, 504] or attempt == 2:
                raise
            time.sleep(2 ** (attempt + 1))
        except (TimeoutError, urllib.error.URLError):
            if attempt == 2:
                raise
            time.sleep(2 ** (attempt + 1))
    content = b'blob ' + str(len(data)).encode() + b'\0' + data
    if hashlib.sha1(content).hexdigest() != oid:
        raise ValueError('Git blob checksum mismatch: ' + name)
    directory = objects / oid[:2]
    directory.mkdir(exist_ok=True)
    target = directory / oid[2:]
    descriptor, temporary = tempfile.mkstemp(prefix='.orbit-seed-', dir=directory)
    try:
        with os.fdopen(descriptor, 'wb') as output:
            output.write(zlib.compress(content, 1))
            output.flush()
        try:
            os.link(temporary, target)
        except FileExistsError:
            pass
    finally:
        os.unlink(temporary)
    return len(data)


journal()
with ThreadPoolExecutor(max_workers=4) as executor:
    jobs = {executor.submit(fetch, item): item for item in missing.items()}
    for job in as_completed(jobs):
        oid, name = jobs[job]
        try:
            state['bytesDownloaded'] += job.result()
            state['seededObjects'] += 1
        except Exception as error:
            state['errors'].append(dict(path=name, oid=oid, error=str(error)))
        if (state['seededObjects'] + len(state['errors'])) % 100 == 0:
            journal()
remaining = set(selected) - local_objects(selected)
state['remainingObjects'] = len(remaining)
state['complete'] = not remaining
journal()
if remaining:
    raise RuntimeError('Some pinned sparse objects are still unavailable; original checkout left running')
