"""Compile the numeric adapter against the pinned native configuration parser."""
import json
import os
import pathlib
import subprocess

ROOT = pathlib.Path(__file__).resolve().parents[1]
work = ROOT / 'research/tools/identity-config-check'
debug = work / 'mozilla/glue/Debug.h'
debug.parent.mkdir(parents=True, exist_ok=True)
debug.write_text('''#pragma once
#include <cstdarg>
#include <cstdio>
inline void printf_stderr(const char* format, ...) {
  va_list args; va_start(args, format); vfprintf(stderr, format, args); va_end(args);
}
''')
program = work / 'check.cpp'
program.write_text('''#include "OrbitIdentityConfig.hpp"
#include <cstdlib>
int main(int argc, char** argv) {
  if (argc != 4) return 2;
  const auto& config = orbit::GeometryConfig();
  return config.valid == (std::atoi(argv[1]) != 0) &&
      config.enabled == (std::atoi(argv[2]) != 0) &&
      (!config.valid || !config.enabled || config.value == std::atof(argv[3])) ? 0 : 1;
}
''')
compiler = ROOT / 'research/tools/zig-x86_64-windows-0.15.2/zig.exe'
exe = work / 'check.exe'
result = subprocess.run([str(compiler), 'c++', '-std=c++17', '-Wall', '-Wextra', '-Werror',
                         str(program), '-I' + str(work), '-I' + str(ROOT / 'native'),
                         '-isystem', str(ROOT / 'research/tools/camoufox-source/browser/additions/camoucfg'),
                         '-o', str(exe)], capture_output=True, text=True)
if result.returncode:
    raise RuntimeError(result.stdout + result.stderr)
cases = [({}, True, False, 0),
         ({'orbit.geometry.enabled': False, 'orbit.geometry.factor': 'unused'}, True, False, 0),
         ({'orbit.geometry.enabled': 'true'}, False, False, 0),
         ({'orbit.geometry.enabled': True}, False, True, 0)]
for value in (0.000001, 1, 1.0001, 4):
    cases.append(({'orbit.geometry.enabled': True, 'orbit.geometry.factor': value}, True, True, value))
for value in (None, True, '1', -1, 0, 0.0000001, 4.0001, 2**64 - 1, [], {}):
    cases.append(({'orbit.geometry.enabled': True, 'orbit.geometry.factor': value}, False, True, 0))
for config, valid, enabled, value in cases:
    env = {k: v for k, v in os.environ.items() if not k.startswith('CAMOU_CONFIG')}
    env['CAMOU_CONFIG_1'] = json.dumps(config)
    subprocess.run([str(exe), str(int(valid)), str(int(enabled)), str(value)],
                   env=env, check=True, capture_output=True)
report = dict(passed=True, cases=len(cases), scope='Real MaskConfig numeric adapter; not browser coverage')
(ROOT / 'research/octo/native-identity-config-check.json').write_text(json.dumps(report, indent=2))
print(json.dumps(report))
