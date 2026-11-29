"""Pin a standalone package only after probes passed for its exact xul.dll."""
import argparse
import hashlib
import json
from pathlib import Path
import shutil
import zipfile

ROOT = Path(__file__).resolve().parents[1]


def digest_file(file):
    with file.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def main():
    parser = argparse.ArgumentParser(__doc__)
    parser.add_argument('archive', type=Path)
    parser.add_argument('probe_directory', type=Path)
    args = parser.parse_args()
    reports = [json.loads((args.probe_directory / name).read_text(encoding='utf-8'))
               for name in ('identity-probe.json', 'canvas-matrix.json')]
    for report in reports:
        if not report.get('passed') or not report.get('checks'):
            raise ValueError('Native runtime probes have not passed')
    with zipfile.ZipFile(args.archive) as archive:
        names = archive.namelist()
        if len({name.casefold() for name in names}) != len(names):
            raise ValueError('Conflicting archive paths')
        for name in names:
            if Path(name).is_absolute() or '..' in name.split('/') or '\\' in name or ':' in name:
                raise ValueError('Unsafe archive path')
        required = ['camoufox.exe', 'xul.dll', 'properties.json', 'application.ini']
        files = {name: hashlib.sha256(archive.read(name)).hexdigest() for name in required}
        if any(report.get('xulSha256') != files['xul.dll'] for report in reports):
            raise ValueError('Package library differs from the tested library')
        if not any(name.startswith('fonts/') and name.lower().endswith(('.ttf', '.otf', '.ttc')) for name in names):
            raise ValueError('Standalone font bundle missing')
        if 'msvcp140.dll' not in names or 'vcruntime140.dll' not in names:
            raise ValueError('Windows runtime redistribution missing')
        props = {item['property'] for item in json.loads(archive.read('properties.json'))}
        for name in ['canvas', 'geometry', 'webgl', 'audio']:
            if f'orbit.{name}.enabled' not in props:
                raise ValueError('Native property missing: ' + name)
        # Reading all entries checks CRCs including fonts and packaged locales.
        damaged = archive.testzip()
        if damaged:
            raise ValueError('Corrupt archive entry: ' + damaged)
    destination = ROOT / 'dist' / 'Orbit-Engine-0.5.0-win-x64.zip'
    destination.parent.mkdir(exist_ok=True)
    shutil.copy2(args.archive, destination)
    manifest = dict(schema=1, id='orbit-0.5.0', version='158.0.1-beta.34+orbit.0.5.0',
                    archiveSha256=digest_file(destination), files=files,
                    sourceCommit='c3ad3bf2c3c6e93225aa6587246c8b70f9314664',
                    patches={str(p.relative_to(ROOT)): digest_file(p) for p in
                             [ROOT / 'native/canvas/orbit-gecko-2d.patch', ROOT / 'native/orbit-gecko-identity.patch']},
                    probes=[dict(checks=len(report['checks']), xulSha256=report['xulSha256']) for report in reports])
    output = ROOT / 'orbit-engine-manifest.json'
    output.write_text(json.dumps(manifest, indent=2) + '\n', encoding='utf-8')
    shutil.copy2(output, destination.parent / output.name)
    print(json.dumps(dict(archive=str(destination), manifest=str(output), sha256=manifest['archiveSha256'])))


if __name__ == '__main__':
    main()
