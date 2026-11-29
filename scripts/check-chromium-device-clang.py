"""Syntax-check the staged device patch with generated Chromium compiler flags."""
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
CACHE = Path('D:/OrbitChromiumBuild')
SOURCE = CACHE / 'src'
OUT = SOURCE / 'out/Orbit'
if os.name != 'nt' or json.loads((CACHE / 'orbit-cache.json').read_text()).get('owner') != 'orbit-chromium-source-cache-v1':
    raise SystemExit('Expected the owned Windows Chromium cache')
record = json.loads((ROOT / 'research/octo/chromium-device-patch.json').read_text())
patch = ROOT / 'native/chromium/orbit-blink-device-identity.patch'
if hashlib.sha256(patch.read_bytes()).hexdigest() != record['patchSha256']:
    raise SystemExit('Staged device patch has changed')
directory = Path(tempfile.mkdtemp(prefix='orbit-device-clang-', dir=CACHE))
for relative, expected in record['originalHashes'].items():
    content = (SOURCE / relative).read_bytes()
    if hashlib.sha256(content).hexdigest() != expected:
        raise SystemExit('Changed upstream input: ' + relative)
    destination = directory / relative
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_bytes(content)
subprocess.run(['git', 'init', '-q', str(directory)], check=True)
subprocess.run(['git', '-C', str(directory), 'apply', str(patch)], check=True)
subprocess.run(['git', '-C', str(directory), 'apply', '--reverse', '--check', str(patch)], check=True)

# Generate the common flags in the scratch copy if Ninja has not reached them.
# Consume GN's own definitions and generator, without writing into out/Orbit.
missing_flags = [
    name for name in ('third_party/blink/public/common/buildflags.h',)
    if not (OUT / 'gen' / name).is_file()
]
if missing_flags:
    rules = (OUT / 'toolchain.ninja').read_text(encoding='utf-8').split('\n\n')
    for name in missing_flags:
        candidates = [rule for rule in rules
                      if f'write_buildflag_header.py --output {name} ' in rule]
        if len(candidates) != 1:
            raise ValueError('Expected one generated build flag rule: ' + name)
        rule = candidates[0]
        flags = re.search(r'^  rspfile_content = (--flags .+)$', rule, re.M)
        label = re.search(r'--rulename ([^ ]+) --gen-dir gen --definitions', rule)
        if not flags or not label:
            raise ValueError('Unexpected build flag rule: ' + name)
        definitions = (directory / name).with_suffix('.rsp')
        definitions.parent.mkdir(parents=True, exist_ok=True)
        definitions.write_text(flags[1].replace('$:', ':'), encoding='ascii')
        subprocess.run([str(SOURCE / 'third_party/cpython3/host/bin/python3.exe'),
                        str(SOURCE / 'build/write_buildflag_header.py'), '--output', name,
                        '--gen-dir', str(directory), '--definitions', str(definitions),
                        '--rulename', label[1].replace('$:', ':')], check=True)

generated = list(missing_flags)
public_features = 'third_party/blink/public/common/features_generated.h'
if not (OUT / 'gen' / public_features).is_file():
    match = [line.removeprefix('  command = ') for line in
             (OUT / 'toolchain.ninja').read_text(encoding='utf-8').splitlines()
             if line.startswith('  command = ') and
             '/make_runtime_features_for_public.py ' in line and
             line.endswith(' --output_dir gen/third_party/blink/public')]
    if len(match) != 1:
        raise ValueError('Expected one generated public features rule')
    python = SOURCE / 'third_party/cpython3/host/bin/python3.exe'
    command = match[0].removesuffix('gen/third_party/blink/public') + subprocess.list2cmdline(
        [str(directory / 'third_party/blink/public')])
    subprocess.run(command, executable=str(python), cwd=OUT, check=True)
    if not (directory / public_features).is_file():
        raise ValueError('Public features generator produced no header')
    generated.append(public_features)

targets = {
    'third_party/blink/common/device_memory/approximated_device_memory.cc':
        'obj/third_party/blink/common/common/approximated_device_memory.obj',
    'third_party/blink/renderer/core/frame/navigator_concurrent_hardware.cc':
        'obj/third_party/blink/renderer/core/core/navigator_concurrent_hardware.obj',
}
ninja = SOURCE / 'third_party/ninja/ninja.exe'
clang = SOURCE / 'third_party/llvm-build/Release+Asserts/bin/clang-cl.exe'
fixture = directory / 'device_header.cc'
fixture.write_text(f'#include "{record["addedHeader"]}"\n')
checks = []
for source, target in targets.items():
    command = subprocess.check_output([str(ninja), '-t', 'commands', '-s', target],
                                      cwd=OUT, text=True).strip()
    original = '../../' + source
    if ('clang-cl.exe /c ' not in command or '\n' in command or
            command.count(original) != 1 or command.count('/Fo' + target) != 1):
        raise ValueError('Unexpected generated compiler invocation: ' + target)
    command = command.replace('clang-cl.exe /c ', 'clang-cl.exe /Zs ', 1)
    command = command.replace(original, subprocess.list2cmdline([str(directory / source)]), 1)
    command = command.replace('/Fo' + target, subprocess.list2cmdline(['/I' + str(directory)]), 1)
    command = re.sub(r'\s/Fd"obj/third_party/blink/[^"]+\.pdb"', '', command)
    command = command.replace(' /showIncludes:user ', ' ', 1)
    # Syntax checks must not publish output into the active Ninja build.
    if re.search(r'\s(?:/F[odmp]|-f(?:profile|save)-|@)', command):
        raise ValueError('Unexpected output option or response file in syntax check')
    inputs = [(source, command)]
    if not checks:
        inputs.insert(0, ('device_header.cc', command.replace(
            subprocess.list2cmdline([str(directory / source)]),
            subprocess.list2cmdline([str(fixture)]), 1)))
    for name, invocation in inputs:
        log = directory / (Path(name).stem + '.log')
        with log.open('w') as output:
            result = subprocess.run(invocation, executable=str(clang), cwd=OUT, stdout=output,
                                    stderr=subprocess.STDOUT, check=False)
        checks.append(dict(source=name, target=target, log=str(log), exitCode=result.returncode))
report = dict(patchSha256=record['patchSha256'], sourceCommit=record['sourceCommit'],
              passed=all(check['exitCode'] == 0 for check in checks), checks=checks,
              generatedInScratch=generated,
              scope='Syntax-only compiler checks with generated flags, not linked or runtime verified')
(ROOT / 'research/octo/chromium-device-clang-check.json').write_text(json.dumps(report, indent=2) + '\n')
print(json.dumps(report), flush=True)
raise SystemExit(0 if report['passed'] else 1)
