# Orbit native components

Current integration, 0.5: both patches are compiled into the managed Windows x64 engine. The exact xul.dll passed 559 geometry/WebGL/Audio checks and 359 Canvas checks in `test-results/built-engine-1794948088`. Native configuration defaults to disabled; the profile manager saves independent operation parameters before first navigation. Existing official-engine profiles retain their original runtime.

`orbit-gecko-identity.patch` contains the Element/Range hooks, copied Float32/64 ARRAY_BUFFER uploads and square/sawtooth/triangle wavetable hooks. The JavaScript upload buffer is not changed; bufferSubData, sine and custom waveforms remain unchanged. These are measured independent operations, not a complete Octium implementation.

Historical standalone-stage notes follow; statements about hooks being absent describe that earlier stage.


`canvas/` contains the pixel operation and experimental Gecko patch. Its
integration status and checks are documented in `canvas/README.md`.

`NumericTransforms.h` independently implements the numeric operations
identified in the Octium static analysis:

- Float32 array elements multiply in double precision and narrow on storage.
- Float64 array elements multiply in double precision.
- Rectangle coordinates multiply by a factor narrowed to float. Width and
  height become zero unless the product is strictly greater than `2^-20`.

The array helper accepts an exclusive writable view, validates its complete
length before writing, and supports unaligned buffers without aliasing casts.
The caller must establish the correct typed-array type, ownership and API
scope. These helpers do not yet have Gecko WebGL or geometry hooks and are
not active in the installed Orbit engine. Input mutation, subviews, repeat
uploads, page/worker behavior and live API parity remain integration checks.

`NumericTransformsTest.cpp` compiled and passed with Zig 0.15.2 using C++17
and `-Wall -Wextra -Werror`. It checks precision, unaligned views, guards,
invalid inputs, signed zero, infinity, the rectangle threshold and NaN. The
standalone check does not prove browser behavior or full Octium equivalence.

Research derivations: `research/octo/webgl-operation.md` and
`research/octo/rects-operation.md`. The source is Orbit's implementation of
observed arithmetic, not a copy of proprietary target code.
