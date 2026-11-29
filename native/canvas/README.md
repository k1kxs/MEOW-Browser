# Canvas native operation

`PixelOffset.h` is Orbit's independent implementation of the bounded byte
operation described in `research/octo/canvas-operation.md`. It accepts an
explicit component index, dimensions, stride and buffer length. It rejects
invalid layouts before writing, supports padded rows, preserves endpoints,
and leaves overflowing sums unchanged. The candidate limit counts interior
values even when a sum cannot be stored.

This is an engine integration component, not a JavaScript shim or an active
feature of the packaged application. It is compiled into a diagnostic Gecko build,
not the installed Orbit runtime.
The caller must provide a writable copy and establish the pixel format and
alpha representation before choosing a component. Applying the operation to
premultiplied data versus unpremultiplied data can produce different RGB
readback; that decision is still pending the native integration work.

Standalone C++17 check (run the resulting executable after compiling):

```
zig c++ -std=c++17 -Wall -Wextra -Werror native/canvas/PixelOffsetTest.cpp -o PixelOffsetTest.exe
```

It covers every signed-byte offset against every input byte, candidate
counting, unchanged components, padded rows, zero limits and rejected buffer
layouts. Passing this check proves the helper's behavior, not browser API
coverage or integration into Gecko.

`OrbitCanvasConfig.hpp` adapts the operation to Camoufox's native `MaskConfig`
API. `scripts/prepare-gecko-canvas-patch.py` generates `orbit-gecko-2d.patch`
against the hash-pinned Firefox 158.0.1 source excerpt. The patch adds both
headers under `camoucfg` and hooks 2D synchronous export plus `getImageData`.
It respects existing Firefox restricted extraction modes and changes only
copied pixels. `getImageData` clones and maps its copy READ_WRITE before the
operation, then follows Gecko's existing swizzle/unpremultiplication path.

Experimental launch configuration keys:

| Key | Type | Constraint |
| --- | --- | --- |
| `orbit.canvas.enabled` | bool | Defaults to false |
| `orbit.canvas.startRow` | uint32 | Required when enabled |
| `orbit.canvas.startColumn` | uint32 | Required when enabled |
| `orbit.canvas.maxCandidates` | uint32 | Required when enabled |
| `orbit.canvas.delta` | int32 | Required, -128 through 127 |

All values are read once per process. Missing or invalid numeric settings
make an enabled extraction fail. A candidate modified engine must add these
keys to its launcher property schema; the installed engine does not support
them. Orbit currently launches one process per profile, but this adapter
does not implement separate settings for multiple contexts in one process.

The generated patch passes `git apply --check` against the selected pinned
Gecko files. It has been compiled in a complete Windows x64 Gecko build. Ordinary 2D `toBlob`
obtains pixels through the hooked `GetImageBuffer` before asynchronous
encoding, so the operation is applied once there. An additional helper guard
propagates an enabled 2D buffer failure rather than encoding a blank image.
Offscreen display export, other source types and WebGL readback remain
incomplete. The
patch also requires Camoufox's existing `/camoucfg` include path from its
canvas build patches. Those limitations must be resolved before enabling the
feature in Orbit or claiming equivalence with Octium.

The first real-engine test exposed a policy mismatch: the baseline default
uses EfficientRandomize rather than Unrestricted. The corrected hook accepts
both modes while excluding Placeholder and Randomize. After incremental
rebuild, the small black RGBA fixture passes with baseline protection enabled:
full/clipped readback, repeated reads and alpha decoded from PNG toDataURL and
toBlob all agree. Evidence is `test-results/built-engine-1794931259/canvas-probe.json`
with `baselineDisabled: false`. The expanded matrix now also measures colored pixels,
premultiplication, frames and a dedicated worker; see
`research/octo/canvas-runtime-matrix.md`. The engine is still
a local diagnostic package and is not installed in Orbit's managed runtime.

`python scripts/check-native-canvas-config.py` compiles the adapter against
the pinned real `MaskConfig.hpp` and its JSON parser, with only diagnostic
printing supplied by a standalone shim. All 27 configuration cases pass,
including oversized unsigned integers, signed limits, missing fields and
incorrect JSON types. The adapter validates the original numeric width
before narrowing. This standalone check does not establish Gecko compilation.

The existing Orbit engine capability declarations must continue to describe
the installed engine until a modified build has been compiled and measured.
