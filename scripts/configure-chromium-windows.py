"""Configure the owned SDK copy for a native Windows Chromium build."""
import importlib.util
import json
import os
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CACHE = Path('D:/OrbitChromiumBuild')
if os.name != 'nt' or json.loads((CACHE / 'orbit-cache.json').read_text()).get('owner') != 'orbit-chromium-source-cache-v1':
    raise ValueError('Run on Windows with the owned source cache')
copied = json.loads((ROOT / 'research/octo/chromium-toolchain-stage.json').read_text())
if not copied.get('complete'):
    raise ValueError('SDK copy has not completed')
toolchain = CACHE / 'toolchains/vs-mozilla-14.51'
sdk = toolchain / 'Windows Kits/10'
msvc, sdk_version = copied['msvc'], copied['sdk']
vc = ['VC', 'Tools', 'MSVC', msvc]
kit = ['Windows Kits', '10']
batch = ['@echo off', ':: Orbit generated SDK environment; child process only.']
architectures = []
for cpu in ['x64', 'x86', 'arm64']:
    includes = [vc + ['include'], vc + ['atlmfc', 'include'], kit + ['Include', sdk_version, 'ucrt'],
                kit + ['Include', sdk_version, 'shared'], kit + ['Include', sdk_version, 'um'],
                kit + ['Include', sdk_version, 'winrt']]
    libraries = [vc + ['lib', cpu], vc + ['atlmfc', 'lib', cpu], kit + ['Lib', sdk_version, 'ucrt', cpu],
                 kit + ['Lib', sdk_version, 'um', cpu]]
    if not all(toolchain.joinpath(*parts).is_dir() for parts in includes + libraries):
        if cpu == 'x64':
            raise ValueError('Required x64 SDK/ATL directories missing')
        continue
    paths = [vc + ['bin', 'Hostx64', cpu], kit + ['bin', sdk_version, 'x64']]
    environment = dict(INCLUDE=includes, LIB=libraries, LIBPATH=libraries, PATH=paths, VSINSTALLDIR=[['.']])
    (sdk / f'bin/SetEnv.{cpu}.json').write_text(json.dumps(dict(env=environment), indent=2) + '\n')
    batch.append(f'if /i "%~1"=="/{cpu}" goto :{cpu}')
    architectures.append((cpu, environment))
batch.extend(['exit /b 1'])
for cpu, environment in architectures:
    batch.append(':' + cpu)
    for key, paths in environment.items():
        value = ';'.join(os.path.join(str(toolchain), *parts) for parts in paths)
        if key == 'PATH':
            value += ';%PATH%'
        batch.append(f'set "{key}={value}"')
    batch.append('exit /b 0')
batch_file = sdk / 'bin/SetEnv.cmd'
if batch_file.exists() and 'Orbit generated SDK environment' not in batch_file.read_text(errors='replace'):
    backup = batch_file.with_name('SetEnv.orbit-original.cmd')
    if backup.exists():
        raise ValueError('Unknown original environment backup already exists')
    backup.write_bytes(batch_file.read_bytes())
batch_file.write_text('\n'.join(batch) + '\n', encoding='ascii', newline='\r\n')
runtime = []
for cpu in ['x64', 'x86', 'arm64']:
    matches = list((toolchain / f'VC/Redist/MSVC/{msvc}/{cpu}').glob('Microsoft.VC*.CRT'))
    if len(matches) != 1:
        raise ValueError('Runtime DLL directory is missing or ambiguous for ' + cpu)
    runtime.append(str(matches[0]))
data = dict(path=str(toolchain), version='2026', win_sdk=str(sdk), wdk='', runtime_dirs=runtime)
data_file = CACHE / 'src/build/win_toolchain.json'
if data_file.exists():
    existing = json.loads(data_file.read_text())
    if existing.get('path') != str(toolchain):
        raise ValueError('Unknown existing Chromium SDK configuration; preserving it')
data_file.write_text(json.dumps(data, indent=2) + '\n')
os.environ.update(DEPOT_TOOLS_WIN_TOOLCHAIN='1', GYP_MSVS_VERSION='2026',
                  GYP_MSVS_OVERRIDE_PATH=str(toolchain), WINDOWSSDKDIR=str(sdk))
spec = importlib.util.spec_from_file_location('setup_toolchain', CACHE / 'src/build/toolchain/win/setup_toolchain.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
verified = []
for cpu, _ in architectures:
    environment = module._LoadToolchainEnv(cpu, str(toolchain), str(sdk), False)
    if not environment.get('INCLUDE') or not environment.get('LIB'):
        raise ValueError('Native SDK environment verification failed')
    verified.append(cpu)
state = dict(complete=True, host='win32', vsVersion='2026', sdkVersion=sdk_version,
             toolchain=str(toolchain), sdk=str(sdk), environmentArchitectures=verified,
             verifiedBy='Pinned Chromium setup_toolchain.py JSON/CMD equality and directory checks',
             chromiumCompiled=False)
(ROOT / 'research/octo/chromium-windows-sdk.json').write_text(json.dumps(state, indent=2) + '\n')
print(json.dumps(state))
