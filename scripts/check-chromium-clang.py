"""Check shared native headers with pinned Chromium Clang's buffer diagnostics."""
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
CACHE = Path('D:/OrbitChromiumBuild')
SOURCE = CACHE / 'src'
if os.name != 'nt' or json.loads((CACHE / 'orbit-cache.json').read_text()).get('owner') != 'orbit-chromium-source-cache-v1':
    raise ValueError('Owned Windows cache missing')
sdk = json.loads((ROOT / 'research/octo/chromium-windows-sdk.json').read_text())
os.environ['DEPOT_TOOLS_WIN_TOOLCHAIN'] = '1'
spec = importlib.util.spec_from_file_location('setup_toolchain', SOURCE / 'build/toolchain/win/setup_toolchain.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
environment = module._LoadToolchainEnv('x64', sdk['toolchain'], sdk['sdk'], False)
compiler = SOURCE / 'third_party/llvm-build/Release+Asserts/bin/clang-cl.exe'
version = subprocess.check_output([str(compiler), '--version'], text=True)
directory = Path(tempfile.mkdtemp(prefix='clang-header-check-', dir=CACHE))
fixture = directory / 'headers.cc'
fixture.write_text('#include "third_party/blink/renderer/platform/orbit_numeric_transforms.h"\n'
                   '#include "third_party/blink/renderer/platform/orbit_pixel_offset.h"\n'
                   'int main() { return 0; }\n')
log = directory / 'compiler.log'
with log.open('w') as output:
    common = dict(cwd=directory, env=environment, stdout=output, stderr=subprocess.STDOUT,
                  creationflags=subprocess.CREATE_NO_WINDOW)
    flags = [str(compiler), '/nologo', '/std:c++20', '/W4', '/WX', '/I' + str(SOURCE)]
    result = subprocess.run(flags + [
                             '/clang:-Wunsafe-buffer-usage', '/Zs', str(fixture)], **common)
    executed = []
    for name, header, patched in [
        ('native/NumericTransformsTest.cpp', 'NumericTransforms.h', 'orbit_numeric_transforms.h'),
        ('native/canvas/PixelOffsetTest.cpp', 'PixelOffset.h', 'orbit_pixel_offset.h'),
    ]:
        if result.returncode:
            break
        test = directory / Path(name).name
        contents = (ROOT / name).read_text().replace(
            f'#include "{header}"', f'#include "third_party/blink/renderer/platform/{patched}"')
        if header == 'NumericTransforms.h':
            contents = '#include <cstring>\n' + contents
        test.write_text(contents)
        executable = test.with_suffix('.exe')
        result = subprocess.run(flags + ['/MT', '/EHsc', '/O2', '/Fe' + str(executable), str(test)], **common)
        if result.returncode == 0:
            result = subprocess.run([str(executable)], **common)
            if result.returncode == 0:
                executed.append(name)
report = dict(passed=result.returncode == 0, exitCode=result.returncode, compilerVersion=version,
              log=str(log), chromiumCompiled=False,
              executedTests=executed,
              scope='Strict buffer diagnostics and arithmetic regression tests on the applied math headers only')
(ROOT / 'research/octo/chromium-clang-header-check.json').write_text(json.dumps(report, indent=2) + '\n')
print(json.dumps(report), flush=True)
raise SystemExit(result.returncode)
