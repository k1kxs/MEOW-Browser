"""Check the staged time-zone translation unit with the generated Windows compile rule."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import struct
import subprocess

from chromium_build_inputs import TIMEZONE_SOURCE

ROOT = Path(__file__).resolve().parents[1]
SOURCE = Path('D:/OrbitChromiumBuild/src')
OUT = SOURCE / 'out/Orbit'
REPORT = ROOT / 'research/octo/chromium-timezone-patch.json'
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--object', action='store_true', help='Compile an x64 object in the scratch directory')
args = parser.parse_args()
state = json.loads(REPORT.read_text())
scratch = Path(state['scratch']).resolve()
relative = TIMEZONE_SOURCE
target = 'obj/third_party/blink/renderer/core/core/timezone_controller.obj'
patch = ROOT / 'native/chromium/orbit-blink-timezone.patch'
fixture_source = scratch / relative
if (scratch.parent != SOURCE.resolve().parent or not scratch.name.startswith('orbit-chromium-timezone-') or
        relative != state['relativePath'] or
        hashlib.sha256(fixture_source.read_bytes()).hexdigest() != state['sourceSha256'] or
        hashlib.sha256(patch.read_bytes()).hexdigest() != state['patchSha256']):
    raise SystemExit('Staged time-zone patch or source changed')

# Keep GN's compile rule and target bindings. The full graph is unnecessary
# to resolve its inputs and can take several minutes to load on Windows.
toolchain = (OUT / 'toolchain.ninja').read_text(encoding='utf-8')
core = (OUT / 'obj/third_party/blink/renderer/core/core.ninja').read_text(encoding='utf-8')
rule = re.search(r'^rule cxx\n(?:  [^\n]+\n)+', toolchain, re.M)[0]
bindings = core.split('\n\n', 1)[0]
edge = re.search(r'^build ' + re.escape(target) + r': cxx ' + re.escape('../../' + relative) +
                 r'[^\n]*\n((?:  [^\n]+\n)+)', core, re.M)
if not edge:
    raise SystemExit('Expected the TimeZoneController compile rule')
fixture = scratch / 'timezone-command.ninja'
fixture.write_text(f'{rule}\n{bindings}\n\nbuild {target}: cxx ../../{relative}\n{edge[1]}', encoding='utf-8')
ninja = SOURCE / 'third_party/ninja/ninja.exe'
clang = SOURCE / 'third_party/llvm-build/Release+Asserts/bin/clang-cl.exe'
command = subprocess.check_output([str(ninja), '-f', str(fixture), '-t', 'commands', '-s', target],
                                  cwd=OUT, text=True, timeout=20).strip()
if ('clang-cl.exe /c ' not in command or '\n' in command or command.count('../../' + relative) != 1 or
        command.count('/Fo' + target) != 1):
    raise SystemExit('Unexpected generated compile invocation')
# Both modes write only to the scratch directory.
command = command.replace('../../' + relative, subprocess.list2cmdline([str(fixture_source)]), 1)
command = command.replace('/Fo' + target, '', 1).replace(' /showIncludes:user ', ' ', 1)
command = re.sub(r'\s/Fd"obj/third_party/blink/[^\"]+\.pdb"', '', command)
if re.search(r'\s(?:/F[odmp]|-f(?:profile|save)-|@)', command):
    raise SystemExit('Unexpected output option or response file')

output = scratch / 'timezone_controller-orbit.obj'
if args.object:
    command += ' ' + subprocess.list2cmdline(['/Fo' + str(output)])
else:
    command = command.replace('clang-cl.exe /c ', 'clang-cl.exe /Zs ', 1)

log = scratch / ('clang-timezone-object.log' if args.object else 'clang-timezone.log')
with log.open('w', encoding='utf-8') as stream:
    result = subprocess.run(command, executable=str(clang), cwd=OUT, stdout=stream, stderr=subprocess.STDOUT)
state['ninjaCommandFixture'] = str(fixture)
if args.object:
    state['objectCheck'] = {'exitCode': result.returncode, 'log': str(log)}
    if result.returncode == 0:
        content = output.read_bytes()
        machine, signature, _, big_object_machine = struct.unpack_from('<HHHH', content[:8].ljust(8, b'\0'))
        if machine == 0 and signature == 0xffff:
            machine = big_object_machine
        if machine == 0x8664 and b'ORBIT_CHROMIUM_TIMEZONE' in content:
            state['objectCheck'].update(path=str(output), bytes=len(content), sha256=hashlib.sha256(content).hexdigest())
        else:
            state['objectCheck']['exitCode'] = 1
            state['objectCheck']['error'] = 'Expected an x64 COFF object with the time-zone setting'
else:
    state.update(syntaxExitCode=result.returncode, syntaxLog=str(log))
pending = REPORT.with_suffix('.tmp')
pending.write_text(json.dumps(state, indent=2) + '\n')
pending.replace(REPORT)
print(log)
raise SystemExit(state['objectCheck']['exitCode'] if args.object else result.returncode)
