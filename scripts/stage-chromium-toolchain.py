"""Copy the existing verified Mozilla MSVC/SDK cache to case-insensitive D:.

The original SDK is unchanged. This prepares Chromium's cross-build layout
and x64 environment metadata; compatibility still needs real GN/build checks.
"""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import shutil
import tempfile

spec = importlib.util.spec_from_file_location('stage', Path(__file__).with_name('stage-chromium-source.py'))
stage = importlib.util.module_from_spec(spec)
spec.loader.exec_module(stage)
if json.loads((stage.CACHE / 'orbit-cache.json').read_text()).get('owner') != stage.OWNER:
    raise ValueError('Owned cache missing')
source = Path.home() / '.cache/orbit-engine/toolchains/vs'
target = stage.CACHE / 'toolchains/vs-mozilla-14.51'
msvc, sdk = '14.51.36231', '10.0.28000.0'
owner = dict(owner='orbit-chromium-vs-copy-v1', source=str(source), msvc=msvc, sdk=sdk)
marker = target / '.orbit-toolchain-owner.json'
if target.exists():
    if not marker.is_file() or json.loads(marker.read_text()) != owner:
        raise ValueError('Unknown target SDK directory; preserving it')
else:
    target.mkdir(parents=True)
    marker.write_text(json.dumps(owner))


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


files = []
for path in source.rglob('*'):
    if path.is_symlink():
        raise ValueError('Inspect toolchain links before copying: ' + str(path))
    if path.is_file():
        files.append(path)
required = sum(path.stat().st_size for path in files)
if shutil.disk_usage(target).free < required + 10 * 1024**3:
    raise ValueError('Insufficient D: space for this SDK copy and headroom')
state = dict(phase='copying', complete=False, source=str(source), target=str(target),
             fileCount=len(files), bytes=required, copiedFiles=0, chromiumCompiled=False)
report = stage.ROOT / 'research/octo/chromium-toolchain-stage.json'


def journal():
    report.write_text(json.dumps(state, indent=2) + '\n')
    print(json.dumps(dict(phase=state['phase'], copiedFiles=state['copiedFiles'])), flush=True)


journal()
for path in files:
    destination = target / path.relative_to(source)
    destination.parent.mkdir(parents=True, exist_ok=True)
    if destination.exists():
        if digest(path) != digest(destination):
            raise ValueError('Existing SDK copy differs; preserving it: ' + str(destination))
    else:
        descriptor, temporary = tempfile.mkstemp(prefix='.orbit-copy-', dir=destination.parent)
        os.close(descriptor)
        try:
            shutil.copy2(path, temporary)
            os.link(temporary, destination)
        finally:
            os.unlink(temporary)
    state['copiedFiles'] += 1
    if state['copiedFiles'] % 2000 == 0:
        journal()

vc = ['VC', 'Tools', 'MSVC', msvc]
kit = ['Windows Kits', '10']
includes = [vc + ['include'], kit + ['Include', sdk, 'ucrt'], kit + ['Include', sdk, 'shared'],
            kit + ['Include', sdk, 'um'], kit + ['Include', sdk, 'winrt']]
libraries = [vc + ['lib', 'x64'], kit + ['Lib', sdk, 'ucrt', 'x64'], kit + ['Lib', sdk, 'um', 'x64']]
if target.joinpath(*vc, 'atlmfc/include').is_dir():
    includes.insert(1, vc + ['atlmfc', 'include'])
    libraries.insert(1, vc + ['atlmfc', 'lib', 'x64'])
for components in includes + libraries:
    if not target.joinpath(*components).is_dir():
        raise ValueError('Required SDK directory missing: ' + '/'.join(components))
environment = {'INCLUDE': includes, 'LIB': libraries, 'LIBPATH': libraries,
               'PATH': [vc + ['bin', 'Hostx64', 'x64'], kit + ['bin', sdk, 'x64']],
               'VSINSTALLDIR': [['.']]}
env_file = target.joinpath(*kit, 'bin/SetEnv.x64.json')
if env_file.exists():
    original = env_file.with_name('SetEnv.x64.original.json')
    if not original.exists():
        shutil.copy2(env_file, original)
env_file.write_text(json.dumps(dict(env=environment), indent=2) + '\n')
critical = [vc + ['include/vcruntime.h'], vc + ['lib/x64/libcmt.lib'],
            kit + ['Include', sdk, 'um/Windows.h'], kit + ['Include', sdk, 'ucrt/stdio.h'],
            kit + ['Lib', sdk, 'um/x64/kernel32.lib'], kit + ['Lib', sdk, 'ucrt/x64/ucrt.lib']]
state['criticalFiles'] = {'/'.join(parts): digest(target.joinpath(*parts)) for parts in critical}
state.update(phase='sdk-copy-and-environment-ready', complete=True, msvc=msvc, sdk=sdk,
             sdkPath=str(target.joinpath(*kit)), environment=str(env_file),
             vsVersion='2026', atlAvailable=target.joinpath(*vc, 'atlmfc/include').is_dir())
journal()
