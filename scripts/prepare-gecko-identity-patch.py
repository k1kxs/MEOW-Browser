"""Generate native identity hooks from hash-pinned prepared Gecko sources.

The generated patch is an additional Orbit patch, not an upstream modification.
"""
import difflib
import hashlib
import json
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parents[1]
TREE = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else (
    pathlib.Path.home() / '.cache/orbit-engine/camoufox/browser/camoufox-158.0.1-beta.34')
PINNED = {
    'dom/base/Element.cpp': '60dd80c095d1d51974fea7fedaebd80917682dc7a691596d9d08f923c6a8bd0d',
    'dom/base/AbstractRange.cpp': '51280bc0dcd2da0db998626599e7600ab4b00c856467067504cd93b345183cbc',
    'dom/media/webaudio/AudioContext.cpp': 'a654c74501ab5087b2a134b387872b72ea9fe7d3a55c147fa248d1aebd8f05a6',
    'dom/canvas/ClientWebGLContext.cpp': 'a921360c819f06ef8a4380adb3f9a7230670b37b2bac4296c893ad480e0b783f',
}
originals = {}
for name, digest in PINNED.items():
    data = (TREE / name).read_bytes()
    if hashlib.sha256(data).hexdigest() != digest:
        raise ValueError('Unexpected native patch preimage: ' + name)
    originals[name] = data.decode('utf-8')
modified = originals.copy()


def replace(name, before, after):
    if modified[name].count(before) != 1:
        raise ValueError('Missing or ambiguous context in ' + name + ': ' + before[:80])
    modified[name] = modified[name].replace(before, after, 1)


element = 'dom/base/Element.cpp'
replace(element, '#include "Element.h"',
        '#include "Element.h"\n#include "OrbitGeometry.hpp"')
replace(element, '  rect->SetLayoutRect(frame->GetBoundingClientRect());',
        '  rect->SetLayoutRect(frame->GetBoundingClientRect());\n  orbit::TransformGeometry(*rect);')
replace(element, '''      nsLayoutUtils::GetAllInFlowRectsFlag::AccountForTransforms);
  return rectList.forget();''', '''      nsLayoutUtils::GetAllInFlowRectsFlag::AccountForTransforms);
  orbit::TransformGeometry(*rectList);
  return rectList.forget();''')

range_name = 'dom/base/AbstractRange.cpp'
replace(range_name, '#include "mozilla/dom/AbstractRange.h"',
        '#include "mozilla/dom/AbstractRange.h"\n#include "OrbitGeometry.hpp"')
replace(range_name, '  rect->SetLayoutRect(r);\n  return rect.forget();',
        '  rect->SetLayoutRect(r);\n  orbit::TransformGeometry(*rect);\n  return rect.forget();')
# This shared path also implements the cross-shadow-boundary variant.
replace(range_name, '''      aFlushLayout);
  return rectList.forget();''', '''      aFlushLayout);
  orbit::TransformGeometry(*rectList);
  return rectList.forget();''')

audio = 'dom/media/webaudio/AudioContext.cpp'
replace(audio, '#include "AudioContext.h"',
        '#include "AudioContext.h"\n#include "OrbitIdentityConfig.hpp"')
replace(audio, '''  MOZ_ASSERT(!NS_IsMainThread());
  if (aType == OscillatorType::Sawtooth) {''', '''  MOZ_ASSERT(!NS_IsMainThread());
  const auto& orbitAudio = orbit::AudioConfig();
  MOZ_RELEASE_ASSERT(orbitAudio.valid, "Invalid Orbit audio configuration");
  const float orbitRate = orbitAudio.enabled
      ? static_cast<float>(static_cast<double>(static_cast<float>(mSampleRate)) +
                           orbitAudio.value)
      : static_cast<float>(mSampleRate);
  if (aType == OscillatorType::Sawtooth) {''')
for waveform in ('Sawtooth', 'Square', 'Triangle'):
    replace(audio, f'create{waveform}(mSampleRate)', f'create{waveform}(orbitRate)')

webgl = 'dom/canvas/ClientWebGLContext.cpp'
replace(webgl, '#include "ClientWebGLContext.h"',
        '#include "ClientWebGLContext.h"\n#include "NumericTransforms.h"\n#include "OrbitIdentityConfig.hpp"')
replace(webgl, '    Run<RPROC(BufferData)>(target, *range, usage);', '''    const auto& orbitConfig = orbit::WebGLConfig();
    if (!orbitConfig.valid) {
      EnqueueError(LOCAL_GL_INVALID_OPERATION, "Invalid Orbit WebGL configuration.");
      return;
    }
    const auto type = src.Type();
    if (orbitConfig.enabled && target == LOCAL_GL_ARRAY_BUFFER &&
        (type == js::Scalar::Float32 || type == js::Scalar::Float64)) {
      // Transform an upload copy; never mutate a caller's JS/shared buffer.
      nsTArray<uint8_t> upload;
      if (!upload.AppendElements(range->data(), range->size(), fallible)) {
        EnqueueError(LOCAL_GL_OUT_OF_MEMORY, "Orbit upload copy allocation failed.");
        return;
      }
      const auto element = type == js::Scalar::Float32
          ? orbit::FloatElement::Float32 : orbit::FloatElement::Float64;
      if (!orbit::ScaleFloatElements(upload.Elements(), upload.Length(),
                                     element, orbitConfig.value)) {
        EnqueueError(LOCAL_GL_INVALID_OPERATION, "Invalid Orbit upload view.");
        return;
      }
      Run<RPROC(BufferData)>(
          target, Span<const uint8_t>(upload.Elements(), upload.Length()), usage);
      return;
    }
    Run<RPROC(BufferData)>(target, *range, usage);''')

patch = ''
for name, original in originals.items():
    patch += ''.join(difflib.unified_diff(
        original.splitlines(True), modified[name].splitlines(True),
        fromfile='a/' + name, tofile='b/' + name))
for header in ('NumericTransforms.h', 'OrbitIdentityConfig.hpp', 'OrbitGeometry.hpp'):
    content = (ROOT / 'native' / header).read_text(encoding='utf-8')
    patch += ''.join(difflib.unified_diff(
        [], content.splitlines(True), fromfile='/dev/null', tofile='b/camoucfg/' + header))
output = ROOT / 'native/orbit-gecko-identity.patch'
output.write_text(patch, encoding='utf-8', newline='\n')
report = dict(inputHashes=PINNED, patchSha256=hashlib.sha256(patch.encode()).hexdigest(),
              scope='Generated experimental native geometry, float upload and basic-waveform hooks')
(ROOT / 'research/octo/identity-patch-preparation.json').write_text(
    json.dumps(report, indent=2), encoding='utf-8')
print(json.dumps(dict(patch=str(output), sha256=report['patchSha256'])))
