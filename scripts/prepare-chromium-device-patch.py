"""Generate and preflight a separate hardware patch without touching the active build."""
import difflib
import hashlib
import json
from pathlib import Path
import subprocess

ROOT = Path(__file__).resolve().parents[1]
SOURCE = Path('D:/OrbitChromiumBuild/src')
COMMIT = '653674df293788cf4932c40d914e9e15b41a2d31'
BLINK = 'third_party/blink'
PUBLIC_HEADER = f'{BLINK}/public/common/orbit_device_identity.h'


def original(name):
    return subprocess.check_output(
        ['git', '-C', str(SOURCE), 'show', f'{COMMIT}:{name}']).decode()


def insert(text, before, after):
    if text.count(before) != 1:
        raise ValueError('Unexpected pinned source context: ' + before)
    return text.replace(before, after)


if subprocess.check_output(['git', '-C', str(SOURCE), 'rev-parse', 'HEAD'], text=True).strip() != COMMIT:
    raise SystemExit('Expected the pinned Chromium tree')
header = '#include "' + PUBLIC_HEADER + '"\n'
sources = {
    f'{BLINK}/public/common/BUILD.gn': [
        ('    "device_memory/approximated_device_memory.h",\n',
         '    "device_memory/approximated_device_memory.h",\n    "orbit_device_identity.h",\n'),
    ],
    f'{BLINK}/common/device_memory/approximated_device_memory.cc': [
        (f'#include "{BLINK}/public/common/features.h"\n',
         f'#include "{BLINK}/public/common/features.h"\n' + header),
        ('  return approximated_device_memory_gb_;\n',
         '  return orbit_chromium::GetDeviceIdentity().device_memory_gb.value_or(\n'
         '      approximated_device_memory_gb_);\n'),
    ],
    f'{BLINK}/renderer/core/frame/navigator_concurrent_hardware.cc': [
        ('#include "base/system/sys_info.h"\n', '#include "base/system/sys_info.h"\n' + header),
        ('  return static_cast<unsigned>(base::SysInfo::NumberOfProcessors());\n',
         '  return orbit_chromium::GetDeviceIdentity().hardware_concurrency.value_or(\n'
         '      static_cast<unsigned>(base::SysInfo::NumberOfProcessors()));\n'),
    ],
}
originals = {}
diff = []
for name, changes in sources.items():
    before = original(name)
    originals[name] = hashlib.sha256(before.encode()).hexdigest()
    after = before
    for old, new in changes:
        after = insert(after, old, new)
    diff.extend(difflib.unified_diff(before.splitlines(True), after.splitlines(True),
                                    fromfile='a/' + name, tofile='b/' + name))
device_header = (ROOT / 'native/chromium/OrbitDeviceIdentity.hpp').read_text(encoding='utf-8')
diff.extend(difflib.unified_diff([], device_header.splitlines(True),
                                fromfile='/dev/null', tofile='b/' + PUBLIC_HEADER))
patch = ROOT / 'native/chromium/orbit-blink-device-identity.patch'
patch.write_text(''.join(diff), encoding='utf-8', newline='\n')
subprocess.run(['git', '-C', str(SOURCE), 'apply', '--check', str(patch)], check=True)
report = dict(sourceCommit=COMMIT, originalHashes=originals,
              patchSha256=hashlib.sha256(patch.read_bytes()).hexdigest(),
              addedHeader=PUBLIC_HEADER, applyCheck=True, applied=False,
              compiled=False, runtimeVerified=False)
(ROOT / 'research/octo/chromium-device-patch.json').write_text(json.dumps(report, indent=2) + '\n')
print(json.dumps(report))
