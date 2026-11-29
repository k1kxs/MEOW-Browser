"""Compile Orbit's config adapter against real MaskConfig and run isolated inputs.

Only Mozilla's diagnostic print function is supplied by a standalone shim.
This does not compile Gecko or mock the configuration parser.
"""
import json
import os
import pathlib
import subprocess

ROOT = pathlib.Path(__file__).resolve().parents[1]
work = ROOT / 'research/tools/canvas-config-check'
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
program.write_text('''#include "OrbitCanvasConfig.hpp"
#include <cstdlib>
int main(int argc, char** argv) {
  if (argc != 2) return 2;
  const bool expected = std::atoi(argv[1]) != 0;
  return orbit::canvas::OffsetConfig().has_value() == expected ? 0 : 1;
}
''')
compiler = ROOT / 'research/tools/zig-x86_64-windows-0.15.2/zig.exe'
exe = work / 'check.exe'
subprocess.run([str(compiler), 'c++', '-std=c++17', str(program),
                '-I' + str(work), '-I' + str(ROOT / 'native/canvas'),
                '-I' + str(ROOT / 'research/tools/camoufox-source/browser/additions/camoucfg'),
                '-o', str(exe)], check=True, capture_output=True)
base = {'orbit.canvas.startRow': 0, 'orbit.canvas.startColumn': 0,
        'orbit.canvas.maxCandidates': 16, 'orbit.canvas.delta': 1}
cases = [(base, True), ({}, False)]
for key in ('orbit.canvas.startRow', 'orbit.canvas.startColumn', 'orbit.canvas.maxCandidates'):
    for value in (-1, 1.5, True, 2**32, 2**64-1):
        cases.append(({**base, key: value}, False))
for value in (-129, 128, 2**32+1, 2**64-1, 1.25, True):
    cases.append(({**base, 'orbit.canvas.delta': value}, False))
for value in (-128, -1, 0, 127):
    cases.append(({**base, 'orbit.canvas.delta': value}, True))
for config, valid in cases:
    env = {k: v for k, v in os.environ.items() if not k.startswith('CAMOU_CONFIG')}
    env['CAMOU_CONFIG_1'] = json.dumps(config)
    subprocess.run([str(exe), str(int(valid))], env=env, check=True, capture_output=True)
result = dict(cases=len(cases), passed=True,
              scope='Config adapter compiled against real MaskConfig; diagnostic-only shim; not Gecko')
(ROOT / 'research/octo/native-config-check.json').write_text(json.dumps(result, indent=2))
print(json.dumps(result))
