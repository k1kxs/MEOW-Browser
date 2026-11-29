"""Check patch applicability to pinned excerpts, without claiming compilation."""
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
manifest = json.loads((ROOT / 'research/octo/chromium-native-sources.json').read_text())
patch = ROOT / 'native/chromium/orbit-blink-identity.patch'
record = json.loads((ROOT / 'research/octo/chromium-identity-patch.json').read_text())
if hashlib.sha256(patch.read_bytes()).hexdigest() != record['patchSha256']:
    raise ValueError('Patch changed since generation')
source = Path(manifest['directory'])
fixture = Path(tempfile.mkdtemp(prefix='chromium-patch-', dir=ROOT / 'test-results'))
expected = {item['path']: item['sha256'] for item in manifest['files']}
notices = []
for name in record['changedFiles']:
    if name not in expected:
        continue
    original = source / name
    if hashlib.sha256(original.read_bytes()).hexdigest() != expected[name]:
        raise ValueError('Fixture source changed: ' + name)
    target = fixture / name
    target.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(original, target)
    text = original.read_text(encoding='utf-8')
    notices.append(name + '\n\n' + text.split('#include', 1)[0])
subprocess.run(['git', 'init', '-q', str(fixture)], check=True)
subprocess.run(['git', '-C', str(fixture), 'apply', '--check', str(patch)], check=True)
subprocess.run(['git', '-C', str(fixture), 'apply', str(patch)], check=True)
subprocess.run(['git', '-C', str(fixture), 'apply', '--reverse', '--check', str(patch)], check=True)
record.update(applyCheck=True, reverseCheck=True, checkedFixture=str(fixture))
(ROOT / 'research/octo/chromium-identity-patch.json').write_text(json.dumps(record, indent=2) + '\n')
(ROOT / 'native/chromium/UPSTREAM-NOTICES.txt').write_text(
    'Original source-file notices for the Chromium patch contexts.\n'
    'Original upstream file headers remain unchanged by the patch.\n\n' + '\n\n'.join(notices), encoding='utf-8')
print(json.dumps(dict(applyCheck=True, reverseCheck=True, compiled=False, runtimeVerified=False, fixture=str(fixture))))
