"""Apply the Chromium patches pinned by the public MEOW release manifest."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tempfile


ROOT = Path(__file__).resolve().parents[1]
PATCHES = (
    ('patchSha256', 'orbit-blink-identity.patch'),
    ('devicePatchSha256', 'orbit-blink-device-identity.patch'),
    ('timezonePatchSha256', 'orbit-blink-timezone.patch'),
    ('rendererStartupPatchSha256', 'orbit-profile-renderer-startup.patch'),
    ('geolocationPatchSha256', 'orbit-geolocation.patch'),
    ('screenPatchSha256', 'orbit-blink-screen-identity.patch'),
    ('fontsPatchSha256', 'orbit-blink-fonts.patch'),
    ('mediaPatchSha256', 'orbit-blink-media-devices.patch'),
    ('webglLimitsPatchSha256', 'orbit-blink-webgl-limits.patch'),
)


def git(source, *args, data=None, env=None, check=True):
    return subprocess.run(['git', '-C', source, *args], input=data, env=env,
                          stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=check)


def combined_patch(source, manifest, scratch):
    # Overlapping patches must be applied in release order. Build their final
    # diff in a disposable Git index, leaving the checkout and its index alone.
    objects = scratch / 'objects'
    objects.mkdir()
    upstream = git(source, 'rev-parse', '--path-format=absolute', '--git-path', 'objects')
    alternates = [os.fsdecode(upstream.stdout.rstrip(b'\r\n'))]
    if os.environ.get('GIT_ALTERNATE_OBJECT_DIRECTORIES'):
        alternates.append(os.environ['GIT_ALTERNATE_OBJECT_DIRECTORIES'])
    env = dict(os.environ, GIT_INDEX_FILE=str(scratch / 'index'),
               GIT_OBJECT_DIRECTORY=str(objects),
               GIT_ALTERNATE_OBJECT_DIRECTORIES=os.pathsep.join(alternates))

    patches = []
    targets = set()
    for key, name in PATCHES:
        data = (ROOT / 'native/chromium' / name).read_bytes()
        if hashlib.sha256(data).hexdigest() != manifest[key]:
            raise SystemExit(f'Patch checksum differs from the manifest: {name}')
        # The renderer startup patch has a CRLF hunk from the Windows build.
        # Git stores the target source as LF in the temporary index.
        data = data.replace(b'\r\n', b'\n')
        for item in git(source, 'apply', '--numstat', '-z', '-', data=data).stdout.split(b'\0'):
            if item:
                targets.add(os.fsdecode(item.split(b'\t', 2)[2]))
        patches.append(data)

    paths = sorted(targets)
    revision = manifest['sourceCommit']
    entries = git(source, 'ls-tree', '-r', '-z', revision, '--', *paths).stdout
    git(source, 'update-index', '-z', '--index-info', data=entries, env=env)
    for patch in patches:
        git(source, 'apply', '--cached', '--whitespace=nowarn', '-', data=patch, env=env)
    return git(source, 'diff', '--cached', '--no-ext-diff', '--no-textconv',
               '--src-prefix=a/', '--dst-prefix=b/', revision, '--', *paths, env=env).stdout


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path, help='Root of the pinned Chromium src checkout')
    parser.add_argument('--check', action='store_true', help='Verify without changing any files')
    args = parser.parse_args()
    source = args.source.resolve()
    manifest = json.loads((ROOT / 'orbit-chromium-manifest.json').read_bytes())
    recorded = {key for key in manifest if key.lower().endswith('patchsha256')}
    if recorded != {key for key, name in PATCHES}:
        raise SystemExit('The manifest and the ordered release patch list differ.')
    checkout = Path(os.fsdecode(git(source, 'rev-parse', '--show-toplevel').stdout.rstrip(b'\r\n')))
    if source != checkout.resolve():
        raise SystemExit('Pass the root directory of the Chromium checkout.')
    if git(source, 'rev-parse', 'HEAD').stdout.decode().strip() != manifest['sourceCommit']:
        raise SystemExit('The checkout must be at ' + manifest['sourceCommit'])

    with tempfile.TemporaryDirectory(prefix='meow-chromium-patches-') as temp:
        patch = combined_patch(source, manifest, Path(temp))
    forward = git(source, 'apply', '--check', '-', data=patch, check=False)
    if forward.returncode:
        if git(source, 'apply', '--reverse', '--check', '-', data=patch, check=False).returncode == 0:
            print('Release patches already applied.')
            return
        raise SystemExit(os.fsdecode(forward.stderr).strip())
    if args.check:
        print(f'All {len(PATCHES)} release patches apply.')
    else:
        git(source, 'apply', '--whitespace=nowarn', '-', data=patch)
        print(f'Applied {len(PATCHES)} release patches.')


if __name__ == '__main__':
    try:
        main()
    except subprocess.CalledProcessError as error:
        raise SystemExit(os.fsdecode(error.stderr).strip() or str(error)) from None
