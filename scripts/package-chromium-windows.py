"""Package the tested Chromium installer payload for Orbit's local engine loader."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[1]
CACHE = Path('D:/OrbitChromiumBuild')
SOURCE = CACHE / 'src'
REPORTS = ROOT / 'research/octo'


def digest(file):
    with file.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def read_json(path):
    return json.loads(path.read_text(encoding='utf-8'))


def require_matching_file(destination, expected):
    if destination.exists() and digest(destination) != expected:
        raise SystemExit('Existing release file does not match the verified payload: ' + str(destination))


def publish_file(pending, destination, expected):
    try:
        pending.rename(destination)
    except FileExistsError:
        # Windows rename preserves a file published by another invocation.
        require_matching_file(destination, expected)


def write_application_manifest(destination, contents, previous=None):
    digest_expected = hashlib.sha256(contents).hexdigest()
    with tempfile.NamedTemporaryFile(prefix='.orbit-chromium-', suffix='.json',
                                     dir=destination.parent, delete=False) as stream:
        pending = Path(stream.name)
        stream.write(contents)
    try:
        if previous is None:
            publish_file(pending, destination, digest_expected)
        else:
            if destination.read_bytes() != previous:
                raise SystemExit('The application manifest changed during the desktop test')
            pending.replace(destination)
    finally:
        pending.unlink(missing_ok=True)


parser = argparse.ArgumentParser()
parser.add_argument('evidence', type=Path, help='Successful verify-chromium-windows.py --archive report')
parser.add_argument('--desktop-smoke', action='store_true',
                    help='Pin the verified archive in the source app and exercise installation through Orbit')
parser.add_argument('--previous-manifest', type=Path,
                    help='Exact currently pinned manifest to replace if the desktop test passes')
args = parser.parse_args()
if args.previous_manifest and not args.desktop_smoke:
    parser.error('--previous-manifest requires --desktop-smoke')
if read_json(CACHE / 'orbit-cache.json')['owner'] != 'orbit-chromium-source-cache-v1':
    raise SystemExit('Expected the owned Chromium cache')
runtime = read_json(args.evidence)
build = read_json(REPORTS / 'chromium-build-compile.json')
pack = read_json(REPORTS / 'chromium-build-archive.json')
patch = build['nativePatch']
required_probes = {'native', 'network'}
if patch.get('devicePatchSha256'):
    required_probes.add('device')
if patch.get('geolocationPatchSha256'):
    required_probes.add('geolocation')
if patch.get('screenPatchSha256'):
    required_probes.add('screen')
if patch.get('fontsPatchSha256'):
    required_probes.add('fonts')
if patch.get('screenPatchSha256'):
    required_probes.add('webgl')
if patch.get('mediaPatchSha256'):
    required_probes.add('media')
if (not build.get('chromiumCompiled') or not pack.get('complete') or
        not runtime.get('complete') or not runtime.get('passed') or
        runtime['sourceCommit'] != build['sourceCommit'] or
        runtime['patchSha256'] != patch['patchSha256'] or
        runtime.get('devicePatchSha256') != patch.get('devicePatchSha256') or
        runtime.get('timezonePatchSha256') != patch.get('timezonePatchSha256') or
        runtime.get('geolocationPatchSha256') != patch.get('geolocationPatchSha256') or
        runtime.get('rendererStartupPatchSha256') != patch.get('rendererStartupPatchSha256') or
        runtime.get('screenPatchSha256') != patch.get('screenPatchSha256') or
        runtime.get('fontsPatchSha256') != patch.get('fontsPatchSha256') or
        runtime.get('mediaPatchSha256') != patch.get('mediaPatchSha256') or
        runtime.get('webglLimitsPatchSha256') != patch.get('webglLimitsPatchSha256') or
        runtime['artifacts'] != build['artifacts'] or
        pack['sourceCommit'] != build['sourceCommit'] or pack['nativePatch'] != patch or
        set(runtime['probes']) != required_probes or
        any(probe['exitCode'] != 0 for probe in runtime['probes'].values()) or
        runtime.get('archive') != pack['archives']['chrome.7z']):
    raise SystemExit('Expected passing runtime evidence from this exact installer archive')
archive = Path(runtime['archive']['path'])
if archive.resolve() != (SOURCE / 'out/Orbit/chrome.7z').resolve() or digest(archive) != runtime['archive']['sha256']:
    raise SystemExit('The checked Chromium payload has changed')

with tempfile.TemporaryDirectory(prefix='orbit-package-', dir=CACHE) as scratch:
    staging = Path(scratch).resolve()
    if staging.parent != CACHE.resolve():
        raise SystemExit('Unexpected resolved staging path')
    extractor = SOURCE / 'third_party/lzma_sdk/bin/host_platform/7za.exe'
    subprocess.run([str(extractor), 'x', '-y', '-o' + str(staging), str(archive)],
                   stdout=subprocess.DEVNULL, check=True)
    chrome = staging / 'Chrome-bin'
    libraries = list(chrome.glob('*/chrome.dll'))
    if (len(libraries) != 1 or digest(chrome / 'chrome.exe') != build['artifacts']['chrome.exe']['sha256'] or
            digest(libraries[0]) != build['artifacts']['chrome.dll']['sha256']):
        raise SystemExit('Extracted browser does not match the verified executables')
    version = libraries[0].parent.name
    if not re.fullmatch(r'\d+\.\d+\.\d+\.\d+', version):
        raise SystemExit('Unexpected Chromium layout')

    files = {}
    member_names = set()
    for source in sorted(chrome.rglob('*')):
        if source.lstat().st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT:
            raise SystemExit('Unsupported reparse point in browser payload')
        if source.is_file():
            relative = source.relative_to(chrome).as_posix()
            if relative.casefold() in member_names:
                raise SystemExit('Duplicate browser archive path: ' + relative)
            member_names.add(relative.casefold())
            files[relative] = source
    if 'chromium-license.txt' in member_names:
        raise SystemExit('Chromium payload conflicts with the license path')
    files['CHROMIUM-LICENSE.txt'] = SOURCE / 'LICENSE'
    release = ROOT / 'dist'
    release.mkdir(exist_ok=True)
    identifier = f'orbit-chromium-{version}-{build["artifacts"]["chrome.dll"]["sha256"][:12]}'
    archive_output = release / (identifier + '-win-x64.zip')
    manifest_output = release / (identifier + '-manifest.json')
    with tempfile.TemporaryDirectory(prefix='.chromium-', dir=release) as pending:
        pending_dir = Path(pending).resolve()
        if pending_dir.parent != release.resolve():
            raise SystemExit('Unexpected temporary release directory')
        pending_zip = pending_dir / archive_output.name
        pending_manifest = pending_dir / manifest_output.name
        hashes = {}
        with zipfile.ZipFile(pending_zip, 'w', zipfile.ZIP_STORED) as output:
            for name, source in sorted(files.items()):
                member = zipfile.ZipInfo(name)
                member.file_size = source.stat().st_size
                member.external_attr = 0o644 << 16
                member_digest = hashlib.sha256()
                with source.open('rb') as contents, output.open(member, 'w') as destination:
                    while chunk := contents.read(1024 * 1024):
                        destination.write(chunk)
                        member_digest.update(chunk)
                hashes[name] = member_digest.hexdigest()
        if (hashes['chrome.exe'] != build['artifacts']['chrome.exe']['sha256'] or
                hashes[f'{version}/chrome.dll'] != build['artifacts']['chrome.dll']['sha256']):
            raise SystemExit('Verified Chromium executable changed during packaging')
        manifest = dict(schema=1, family='chromium', id=identifier, version=version,
                        executable='chrome.exe', archiveSha256=digest(pending_zip), files=hashes,
                        sourceCommit=build['sourceCommit'], patchSha256=patch['patchSha256'],
                        devicePatchSha256=patch.get('devicePatchSha256'), testedArchiveSha256=runtime['archive']['sha256'])
        if patch.get('timezonePatchSha256'):
            manifest['timezonePatchSha256'] = patch['timezonePatchSha256']
        if patch.get('geolocationPatchSha256'):
            manifest['geolocationPatchSha256'] = patch['geolocationPatchSha256']
        if patch.get('rendererStartupPatchSha256'):
            manifest['rendererStartupPatchSha256'] = patch['rendererStartupPatchSha256']
        if patch.get('screenPatchSha256'):
            manifest['screenPatchSha256'] = patch['screenPatchSha256']
        if patch.get('fontsPatchSha256'):
            manifest['fontsPatchSha256'] = patch['fontsPatchSha256']
        if patch.get('mediaPatchSha256'):
            manifest['mediaPatchSha256'] = patch['mediaPatchSha256']
        if patch.get('webglLimitsPatchSha256'):
            manifest['webglLimitsPatchSha256'] = patch['webglLimitsPatchSha256']
        pending_manifest.write_text(json.dumps(manifest, indent=2) + '\n', encoding='utf-8', newline='\n')
        manifest_hash = digest(pending_manifest)
        require_matching_file(archive_output, manifest['archiveSha256'])
        require_matching_file(manifest_output, manifest_hash)
        publish_file(pending_zip, archive_output, manifest['archiveSha256'])
        publish_file(pending_manifest, manifest_output, manifest_hash)
print(archive_output)
print(manifest_output)

if args.desktop_smoke:
    application_manifest = ROOT / 'orbit-chromium-manifest.json'
    candidate = manifest_output.read_bytes()
    if hashlib.sha256(candidate).hexdigest() != manifest_hash:
        raise SystemExit('The packaged Chromium manifest changed before the desktop test')
    previous = application_manifest.read_bytes() if application_manifest.exists() else None
    replacing = previous is not None and previous != candidate
    if replacing and (not args.previous_manifest or args.previous_manifest.read_bytes() != previous):
        raise SystemExit('Existing release file does not match the verified payload: ' + str(application_manifest))
    write_application_manifest(application_manifest, candidate, previous if replacing else None)
    environment = dict(os.environ, ORBIT_TEST_CHROMIUM_ARCHIVE=str(archive_output))
    environment.pop('ORBIT_EXECUTABLE', None)
    passed = False
    try:
        result = subprocess.run(['node', str(ROOT / 'test/managed-chromium-desktop.cjs')], cwd=ROOT, env=environment)
        passed = result.returncode == 0
    finally:
        if replacing and not passed:
            write_application_manifest(application_manifest, previous, candidate)
    raise SystemExit(result.returncode)
