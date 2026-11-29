"""Package Orbit's application sources and MPL-covered engine modifications."""
from pathlib import Path
import argparse
import json
import tempfile
import zipfile

root = Path(__file__).resolve().parents[1]
version = json.loads((root / 'package.json').read_text(encoding='utf-8'))['version']
options = argparse.ArgumentParser(description=__doc__)
options.add_argument('--output-dir', type=Path, help='Directory for the source ZIP')
destination = options.parse_args().output_dir or root / 'dist'
if (destination / f'release-verification-{version}.json').exists():
    candidates = destination / 'candidates'
    candidates.mkdir(exist_ok=True)
    destination = Path(tempfile.mkdtemp(prefix=f'MEOW-{version}-', dir=candidates))
output = destination / f'MEOW-{version}-source.zip'
files = []
for directory in ('src', 'ui', 'assets', 'native', 'scripts', 'test', 'docs'):
    files.extend(file for file in (root / directory).rglob('*')
                 if file.is_file() and '__pycache__' not in file.parts
                 and not (directory == 'scripts' and (
                     'octo' in file.stem or 'octium' in file.stem or 'reference' in file.stem
                     or file.name in ('live-proxy-check.cjs', 'inspect-chromium-audio.py'))))
files.extend(root / name for name in ('package.json', 'package-lock.json',
             'README.md', 'LICENSE', 'THIRD_PARTY_NOTICES.md', 'engine-provenance.json',
             'orbit-engine-manifest.json', '.gitattributes', '.gitignore'))
files.extend(root / 'manager' / name for name in ('publisher.cjs', 'verify-publisher.ps1'))
chromium_manifest = root / 'orbit-chromium-manifest.json'
if chromium_manifest.is_file():
    files.append(chromium_manifest)
output.parent.mkdir(parents=True, exist_ok=True)
with tempfile.TemporaryDirectory(prefix='.source-', dir=output.parent) as staging:
    candidate = Path(staging) / output.name
    with zipfile.ZipFile(candidate, 'w', zipfile.ZIP_DEFLATED, compresslevel=6) as archive:
        for file in sorted(set(files)):
            archive.write(file, file.relative_to(root).as_posix())
    with zipfile.ZipFile(candidate) as archive:
        damaged = archive.testzip()
        if damaged is not None:
            raise ValueError(f'Source archive failed verification: {damaged}')
    candidate.replace(output)
print(output)
