"""Verify the staged Windows SDK/compiler with existing shared C++ math tests."""
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
CACHE = Path('D:/OrbitChromiumBuild')
if os.name != 'nt' or json.loads((CACHE / 'orbit-cache.json').read_text()).get('owner') != 'orbit-chromium-source-cache-v1':
    raise ValueError('Owned Windows build cache missing')
sdk = json.loads((ROOT / 'research/octo/chromium-windows-sdk.json').read_text())
if not sdk.get('complete'):
    raise ValueError('Native Windows SDK setup not verified')
os.environ['DEPOT_TOOLS_WIN_TOOLCHAIN'] = '1'
spec = importlib.util.spec_from_file_location('setup_toolchain', CACHE / 'src/build/toolchain/win/setup_toolchain.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
environment = module._LoadToolchainEnv('x64', sdk['toolchain'], sdk['sdk'], False)
compiler = Path(sdk['toolchain']) / 'VC/Tools/MSVC/14.51.36231/bin/Hostx64/x64/cl.exe'
directory = Path(tempfile.mkdtemp(prefix='msvc-check-', dir=CACHE))
checks = []
with (directory / 'compiler.log').open('w') as output:
    for name in ['native/NumericTransformsTest.cpp', 'native/canvas/PixelOffsetTest.cpp']:
        executable = directory / (Path(name).stem + '.exe')
        subprocess.run([str(compiler), '/nologo', '/std:c++17', '/EHsc', '/MT', '/O2', '/W4', '/WX',
                        '/Fe' + str(executable), '/Fo' + str(directory / (Path(name).stem + '.obj')),
                        str(ROOT / name)], cwd=directory, env=environment, check=True,
                       stdout=output, stderr=subprocess.STDOUT, creationflags=subprocess.CREATE_NO_WINDOW)
        subprocess.run([str(executable)], cwd=directory, env=environment, check=True,
                       stdout=output, stderr=subprocess.STDOUT, creationflags=subprocess.CREATE_NO_WINDOW)
        checks.append(name)
report = dict(passed=True, toolchain=sdk['toolchain'], checks=checks, log=str(directory / 'compiler.log'),
              scope='Actual MSVC/SDK linking and shared numeric operations only', chromiumCompiled=False)
(ROOT / 'research/octo/chromium-msvc-check.json').write_text(json.dumps(report, indent=2) + '\n')
print(json.dumps(report))
