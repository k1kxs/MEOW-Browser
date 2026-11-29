"""Download Mozilla's pinned full source archive and verify official SHA-512.

Keeps partial downloads for an explicit subsequent resume; never extracts or
executes downloaded files. The pinned hash came from the release SHA512SUMS.
"""
import hashlib
import json
import pathlib
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parents[1]
NAME = 'firefox-158.0.1.source.tar.xz'
URL = 'https://archive.mozilla.org/pub/firefox/releases/158.0.1/source/' + NAME
SHA512 = 'a5cc16a63f4b43f01bc26e2feb12e54e5281aebdc81775cbc0e8d77dd5ceefa5055e78d2a6ad54895c397d414d1fac13d49ddf28099f534269a6a166dedafa5e'
target = ROOT / 'research/tools' / NAME
partial = target.with_suffix(target.suffix + '.part')
target.parent.mkdir(parents=True, exist_ok=True)
if not target.exists():
    offset = partial.stat().st_size if partial.exists() else 0
    request = urllib.request.Request(URL, headers={'Range': f'bytes={offset}-'} if offset else {})
    with urllib.request.urlopen(request, timeout=60) as response:
        if offset and (response.status != 206 or not response.headers.get('Content-Range', '').startswith(f'bytes {offset}-')):
            raise ValueError('Server did not confirm requested resume offset')
        with partial.open('ab' if offset else 'wb') as output:
            while chunk := response.read(4 * 1024 * 1024):
                output.write(chunk)
    downloaded = partial
else:
    downloaded = target
digest = hashlib.file_digest(downloaded.open('rb'), 'sha512').hexdigest()
if digest != SHA512:
    raise ValueError('Mozilla source checksum mismatch; archive retained for inspection')
if downloaded == partial:
    partial.rename(target)
report = dict(version='158.0.1', url=URL, sha512=SHA512, bytes=target.stat().st_size,
              path=str(target), verified=True, extracted=False,
              checksumSource='https://archive.mozilla.org/pub/firefox/releases/158.0.1/SHA512SUMS')
(ROOT / 'research/octo/full-gecko-source.json').write_text(json.dumps(report, indent=2), encoding='utf-8')
print(json.dumps(report))
