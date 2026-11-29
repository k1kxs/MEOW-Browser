"""Fetch a full shallow object snapshot from the official GitHub mirror.

This independent cache does not restart or modify the live sparse checkout.
The mirror tag was independently matched to the Google upstream commit.
"""
import importlib.util
import json
from pathlib import Path
import subprocess

spec = importlib.util.spec_from_file_location('stage', Path(__file__).with_name('stage-chromium-source.py'))
stage = importlib.util.module_from_spec(spec)
spec.loader.exec_module(stage)
cache, commit, root = stage.CACHE, stage.COMMIT, stage.ROOT
if json.loads((cache / 'orbit-cache.json').read_text()).get('owner') != stage.OWNER:
    raise ValueError('Owned cache missing')
target = cache / 'full-upstream.git'
report = root / 'research/octo/chromium-full-objects.json'
state = dict(phase='cloning-full-shallow-snapshot', complete=False, sourceCommit=commit,
             path=str(target), workingCheckoutModified=False, compiled=False)
report.write_text(json.dumps(state, indent=2) + '\n')
try:
    if not target.exists():
        with (cache / 'full-objects.log').open('a') as output:
            subprocess.run(['git', '-c', 'http.version=HTTP/1.1', 'clone', '--bare', '--depth=1',
                            '--single-branch', '--branch', stage.VERSION, '--no-tags', '--progress',
                            'https://github.com/chromium/chromium.git', str(target)],
                           check=True, stdout=output, stderr=subprocess.STDOUT)
    revision = subprocess.check_output(['git', '--git-dir', str(target), 'rev-parse', 'HEAD'], text=True).strip()
    if revision != commit:
        raise ValueError('Mirror snapshot does not match the independently pinned upstream revision')
    state.update(phase='full-shallow-objects-ready', complete=True)
except Exception as error:
    state.update(phase='failed', error=str(error))
    raise
finally:
    report.write_text(json.dumps(state, indent=2) + '\n')
    print(json.dumps(state), flush=True)
