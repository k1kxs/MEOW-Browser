"""Verify and unpack a diagnostic build; reuse installed fonts via hard links."""
import hashlib
import json
import os
import pathlib
import zipfile

ROOT = pathlib.Path(__file__).resolve().parents[1]
report = json.loads((ROOT / 'research/octo/latest-built-engine.json').read_text())
folder = pathlib.PurePosixPath(report['archive']).parent.name
archive = ROOT / 'test-results' / folder / 'engine.zip'
if hashlib.file_digest(archive.open('rb'), 'sha256').hexdigest() != report['archiveSha256']:
    raise ValueError('Archive checksum mismatch')
runtime = archive.parent / 'runtime'
runtime.mkdir(exist_ok=False)
expected = {f['path']: f for f in report['files']}
with zipfile.ZipFile(archive) as z:
    if set(z.namelist()) != set(expected):
        raise ValueError('Archive entries differ from staged manifest')
    for entry in z.infolist():
        name = pathlib.PurePosixPath(entry.filename)
        if name.is_absolute() or '..' in name.parts or '\\' in entry.filename or ':' in entry.filename:
            raise ValueError('Unsafe archive name')
        data = z.read(entry)
        if hashlib.sha256(data).hexdigest() != expected[entry.filename]['sha256']:
            raise ValueError('Entry checksum mismatch: ' + entry.filename)
        target = runtime.joinpath(*name.parts)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
fonts = pathlib.Path(os.environ['LOCALAPPDATA']) / 'camoufox/camoufox/Cache/browsers/official/158.0.1-beta.41-2644bd14/fonts'
if not fonts.is_dir():
    raise ValueError('Exact installed reference font directory missing')
linked = 0
for source in fonts.iterdir():
    if not source.is_file():
        continue
    target = runtime / 'fonts' / source.name
    target.parent.mkdir(exist_ok=True)
    if not target.exists():
        os.link(source, target)
        linked += 1
result = dict(executable=str(runtime / 'camoufox.exe'), verifiedBuildFiles=len(expected),
              fontSource=str(fonts), fontHardLinks=linked, diagnosticOnly=True,
              scope='Local launch fixture; reuses installed official fonts; not a standalone release package')
(archive.parent / 'runtime-stage.json').write_text(json.dumps(result, indent=2), encoding='utf-8')
print(json.dumps(result))
