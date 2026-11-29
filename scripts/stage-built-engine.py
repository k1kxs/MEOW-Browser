"""Stage the successful WSL Windows build for an isolated diagnostic launch.

Dereferences generated links only within the dedicated engine cache. This is
not the final distributable: font and locale packaging remains separate.
"""
import hashlib
import json
import pathlib
import time
import zipfile

ROOT = pathlib.Path(__file__).resolve().parents[1]
cache = pathlib.Path.home() / '.cache/orbit-engine'
result = json.loads((cache / 'build-result.json').read_text())
if result.get('exitCode') != 0:
    raise ValueError('No successful engine build')
source = cache / 'camoufox/browser/camoufox-158.0.1-beta.34/obj-x86_64-pc-windows-msvc/dist/bin'
journal = json.loads((source.parents[2] / '.orbit-patches.json').read_text())
if journal.get('requiresRebuild'):
    raise ValueError('Source changed since last successful build')
if not (source / 'camoufox.exe').is_file():
    raise ValueError('Built executable missing')
output = ROOT / 'test-results' / f'built-engine-{int(time.time())}'
output.mkdir(parents=True, exist_ok=False)
archive = output / 'engine.zip'
records = []
names = {}

def add(z, file, name):
    resolved = file.resolve(strict=True)
    if not resolved.is_relative_to(cache.resolve()):
        raise ValueError('Build link outside dedicated cache: ' + str(file))
    data = resolved.read_bytes()
    digest = hashlib.sha256(data).hexdigest()
    key = name.casefold()
    if key in names:
        if names[key] != digest:
            raise ValueError('Conflicting Windows archive entry: ' + name)
        return
    names[key] = digest
    z.writestr(name, data)
    records.append(dict(path=name, sha256=digest, bytes=len(data)))

def walk(z, directory, ancestors=()):
    resolved = directory.resolve(strict=True)
    if resolved in ancestors:
        raise ValueError('Directory link cycle')
    for file in sorted(directory.iterdir()):
        if file.is_dir():
            walk(z, file, (*ancestors, resolved))
        else:
            add(z, file, file.relative_to(source).as_posix())

with zipfile.ZipFile(archive, 'x', compression=zipfile.ZIP_DEFLATED, compresslevel=3) as z:
    walk(z, source)
    redist = sorted((cache / 'toolchains/vs/VC/Redist/MSVC').glob('*/x64/Microsoft.VC*.CRT/*.dll'))
    if not redist:
        raise ValueError('Windows CRT redistribution files missing')
    for file in redist:
        add(z, file, file.name)
archive_hash = hashlib.sha256()
with archive.open('rb') as stream:
    while chunk := stream.read(1024 * 1024):
        archive_hash.update(chunk)
report = dict(archive=str(archive), archiveSha256=archive_hash.hexdigest(),
              files=records, buildLog=result['log'], patchHashes=journal['applied'], diagnosticOnly=True,
              scope='Compiled build and CRT only; font and locale release packaging not complete')
(output / 'manifest.json').write_text(json.dumps(report, indent=2), encoding='utf-8')
(ROOT / 'research/octo/latest-built-engine.json').write_text(json.dumps(report, indent=2), encoding='utf-8')
print(json.dumps(dict(archive=str(archive), files=len(records), sha256=report['archiveSha256'])))
