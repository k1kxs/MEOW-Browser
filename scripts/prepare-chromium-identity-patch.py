"""Generate native Chromium hooks against verified immutable public sources.

This prepares a patch, not a compiled/runtime-tested engine. Original inputs
and the pinned checkout are never edited by the generator.
"""
import difflib
import hashlib
import json
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[1]
manifest = json.loads((ROOT / 'research/octo/chromium-native-sources.json').read_text())
source = Path(manifest['directory'])
expected = {item['path']: item['sha256'] for item in manifest['files']}
changes = []


def original(name):
    data = (source / name).read_bytes()
    if hashlib.sha256(data).hexdigest() != expected[name]:
        raise ValueError('Source checksum mismatch: ' + name)
    return data.decode('utf-8')


def replace_once(text, old, new):
    if text.count(old) != 1:
        raise ValueError('Unexpected source context count: ' + old[:100])
    return text.replace(old, new, 1)


def include_adapter(text, header='orbit_identity.h'):
    first = re.search(r'^#include [^\n]+\n', text, re.MULTILINE)
    if first is None:
        raise ValueError('Source include boundary missing')
    return text[:first.end()] + f'\n#include "third_party/blink/renderer/platform/{header}"\n' + text[first.end():]


element = 'third_party/blink/renderer/core/dom/element.cc'
before = original(element)
after = include_adapter(before)
# Only the web binding is changed: internal layout geometry remains unmodified.
after = replace_once(after,
    '  return GetBoundingClientRect();\n}',
    '  DOMRect* rectangle = GetBoundingClientRect();\n'
    '  return DOMRect::FromRectF(orbit_chromium::TransformRectangle(gfx::RectF(\n'
    '      static_cast<float>(rectangle->x()), static_cast<float>(rectangle->y()),\n'
    '      static_cast<float>(rectangle->width()),\n'
    '      static_cast<float>(rectangle->height()))));\n}')
after = replace_once(after,
    '  return MakeGarbageCollected<DOMRectList>(rects);',
    '  for (auto& rectangle : rects)\n'
    '    rectangle = orbit_chromium::TransformRectangle(rectangle);\n'
    '  return MakeGarbageCollected<DOMRectList>(rects);')
changes.append((element, before, after))

range_file = 'third_party/blink/renderer/core/dom/range.cc'
before = original(range_file)
after = include_adapter(before)
after = replace_once(after,
    '  return DOMRect::FromRectF(BoundingRect());',
    '  return DOMRect::FromRectF(\n'
    '      orbit_chromium::TransformRectangle(BoundingRect()));')
after = replace_once(after,
    '  return MakeGarbageCollected<DOMRectList>(quads);',
    '  Vector<gfx::RectF> rectangles;\n'
    '  for (const auto& quad : quads)\n'
    '    rectangles.push_back(\n'
    '        orbit_chromium::TransformRectangle(quad.BoundingBox()));\n'
    '  return MakeGarbageCollected<DOMRectList>(rectangles);')
changes.append((range_file, before, after))

audio = 'third_party/blink/renderer/modules/webaudio/base_audio_context.cc'
before = original(audio)
after = include_adapter(before)
for waveform in ['Sine', 'Square', 'Sawtooth', 'Triangle']:
    after = replace_once(after, f'PeriodicWave::Create{waveform}(sampleRate())',
                         f'PeriodicWave::Create{waveform}(\n            orbit_chromium::WaveformSampleRate(sampleRate()))')
changes.append((audio, before, after))

webgl_header = 'third_party/blink/renderer/modules/webgl/webgl_rendering_context_base.h'
before = original(webgl_header)
old = re.search(r'  void BufferDataImpl\(GLenum target,[\s\S]+?GLenum usage\);', before)
if old is None:
    raise ValueError('BufferDataImpl declaration missing')
after = replace_once(before, old.group(),
    '  enum class OrbitUploadType { kNone, kFloat32, kFloat64 };\n'
    '  void BufferDataImpl(GLenum target, int64_t size, const void* data,\n'
    '                      GLenum usage,\n'
    '                      OrbitUploadType orbit_type = OrbitUploadType::kNone);')
changes.append((webgl_header, before, after))

def upload_type(value):
    return (f'{value}->GetType() == DOMArrayBufferView::kTypeFloat32\n'
            '          ? OrbitUploadType::kFloat32\n'
            f'          : ({value}->GetType() == DOMArrayBufferView::kTypeFloat64\n'
            '                 ? OrbitUploadType::kFloat64\n'
            '                 : OrbitUploadType::kNone)')

webgl = 'third_party/blink/renderer/modules/webgl/webgl_rendering_context_base.cc'
before = original(webgl)
after = include_adapter(before, 'orbit_upload.h')
signature = re.search(r'void WebGLRenderingContextBase::BufferDataImpl\(GLenum target,[\s\S]+?GLenum usage\) \{', after)
if signature is None:
    raise ValueError('BufferDataImpl definition missing')
after = replace_once(after, signature.group(),
    'void WebGLRenderingContextBase::BufferDataImpl(\n'
    '    GLenum target, int64_t size, const void* data, GLenum usage,\n'
    '    OrbitUploadType orbit_type) {')
after = replace_once(after, '  buffer->SetSize(size);\n\n  ContextGL()->BufferData(',
    '  orbit_chromium::UploadCopy orbit_copy;\n'
    '  if (orbit_chromium::Config().webgl_enabled && target == GL_ARRAY_BUFFER &&\n'
    '      orbit_type != OrbitUploadType::kNone && size != 0) {\n'
    '    orbit_copy = orbit_chromium::CopyFloatUpload(\n'
    '        data, static_cast<size_t>(size),\n'
    '        orbit_type == OrbitUploadType::kFloat64 ? orbit::FloatElement::Float64\n'
    '                                              : orbit::FloatElement::Float32);\n'
    '    if (!orbit_copy) {\n'
    '      SynthesizeGLError(GL_OUT_OF_MEMORY, "bufferData",\n'
    '                        "Unable to allocate identity upload copy");\n'
    '      return;\n'
    '    }\n'
    '    data = orbit_copy.get();\n'
    '  }\n'
    '  buffer->SetSize(size);\n\n  ContextGL()->BufferData(')
typed_call = re.search(r'  BufferDataImpl\(target, data->byteLength\(\), data->BaseAddressMaybeShared\(\),\s+usage\);', after)
if typed_call is None:
    raise ValueError('Typed-view upload boundary missing')
after = replace_once(after, typed_call.group(),
    '  const auto orbit_type =\n      ' + upload_type('data') + ';\n'
    '  BufferDataImpl(target, data->byteLength(), data->BaseAddressMaybeShared(),\n'
    '                 usage, orbit_type);')
changes.append((webgl, before, after))

webgl2 = 'third_party/blink/renderer/modules/webgl/webgl2_rendering_context_base.cc'
before = original(webgl2)
after = replace_once(before,
    '  BufferDataImpl(target, static_cast<GLsizeiptr>(sub_byte_length),\n                 sub_base_address, usage);',
    '  const auto orbit_type =\n      ' + upload_type('src_data') + ';\n'
    '  BufferDataImpl(target, static_cast<GLsizeiptr>(sub_byte_length),\n'
    '                 sub_base_address, usage, orbit_type);')
changes.append((webgl2, before, after))

canvas = 'third_party/blink/renderer/modules/canvas/canvas2d/base_rendering_context_2d.cc'
before = original(canvas)
after = include_adapter(before, 'orbit_canvas.h')
readback = re.search(r'    const bool read_pixels_successful =\s+snapshot->PaintImageForCurrentFrame\(\).readPixels\(\s+image_data_pixmap.info\(\), image_data_pixmap.writable_addr\(\),\s+image_data_pixmap.rowBytes\(\), sx, sy\);', after)
if readback is None:
    raise ValueError('Canvas 2D copied readback boundary missing')
after = replace_once(after, readback.group(),
    '    bool read_pixels_successful;\n'
    '    if (orbit_chromium::Config().canvas_enabled) {\n'
    '      auto orbit_image = orbit_chromium::CopyCanvasImage(\n'
    '          snapshot->PaintImageForCurrentFrame());\n'
    '      if (!orbit_image) {\n'
    '        exception_state.ThrowDOMException(\n'
    '            DOMExceptionCode::kInvalidStateError,\n'
    '            "Canvas identity requires a readable 8-bit image copy");\n'
    '        return nullptr;\n'
    '      }\n'
    '      read_pixels_successful = orbit_image->readPixels(image_data_pixmap, sx, sy);\n'
    '    } else {\n'
    '      read_pixels_successful = snapshot->PaintImageForCurrentFrame().readPixels(\n'
    '          image_data_pixmap.info(), image_data_pixmap.writable_addr(),\n'
    '          image_data_pixmap.rowBytes(), sx, sy);\n'
    '    }')
changes.append((canvas, before, after))

canvas_export = 'third_party/blink/renderer/core/html/canvas/html_canvas_element.cc'
before = original(canvas_export)
after = include_adapter(before, 'orbit_canvas.h')
export = re.search(r'    std::unique_ptr<ImageDataBuffer> data_buffer =\s+ImageDataBuffer::Create\(image_bitmap\);', after)
if export is None:
    raise ValueError('Synchronous Canvas export boundary missing')
after = replace_once(after, export.group(),
    '    sk_sp<SkImage> orbit_image;\n'
    '    std::unique_ptr<ImageDataBuffer> data_buffer;\n'
    '    if (orbit_chromium::Config().canvas_enabled) {\n'
    '      orbit_image = orbit_chromium::CopyCanvasImage(\n'
    '          image_bitmap->PaintImageForCurrentFrame());\n'
    '      SkPixmap pixels;\n'
    '      if (!orbit_image || !orbit_image->peekPixels(&pixels))\n'
    '        return String("data:,");\n'
    '      data_buffer = ImageDataBuffer::Create(pixels);\n'
    '    } else {\n'
    '      data_buffer = ImageDataBuffer::Create(image_bitmap);\n'
    '    }')
changes.append((canvas_export, before, after))

canvas_async = 'third_party/blink/renderer/core/html/canvas/canvas_async_blob_creator.cc'
before = original(canvas_async)
after = include_adapter(before, 'orbit_canvas.h')
after = replace_once(after, '    if (skia_image_->peekPixels(&src_data_)) {',
    '    if (orbit_chromium::Config().canvas_enabled)\n'
    '      skia_image_ = orbit_chromium::CopyCanvasImage(skia_image_);\n'
    '    if (skia_image_ && skia_image_->peekPixels(&src_data_)) {')
changes.append((canvas_async, before, after))

platform_build = 'third_party/blink/renderer/platform/BUILD.gn'
before = original(platform_build)
after = replace_once(before, '    "p2p/empty_network_manager.cc",',
    '    "orbit_canvas.h",\n'
    '    "orbit_identity.h",\n'
    '    "orbit_numeric_transforms.h",\n'
    '    "orbit_pixel_offset.h",\n'
    '    "orbit_upload.h",\n'
    '    "p2p/empty_network_manager.cc",')
changes.append((platform_build, before, after))

def chromium_header(local):
    text = (ROOT / local).read_text(encoding='utf-8')
    if local not in ('native/NumericTransforms.h', 'native/canvas/PixelOffset.h'):
        return text
    text = replace_once(text, '#include <cstdint>\n', '#include <cstdint>\n#include <span>\n\n#include "base/compiler_specific.h"\n')
    if local == 'native/canvas/PixelOffset.h':
        text = replace_once(text, '  PixelOffsetResult result{true, 0, 0};',
            '  // SAFETY: The caller supplies byteLength bytes; required was checked above.\n'
            '  auto pixels = UNSAFE_BUFFERS(std::span(bytes, required));\n'
            '  PixelOffsetResult result{true, 0, 0};')
        return replace_once(text, 'auto& value = bytes[', 'auto& value = pixels[')
    text = replace_once(text, '#include <cstring>\n', '#include <algorithm>\n#include <array>\n#include <bit>\n')
    start = text.index('  auto* data =')
    end = text.index('  return true;', start)
    return text[:start] + (
        '  // SAFETY: The caller supplies byteLength exclusively writable bytes.\n'
        '  auto data = UNSAFE_BUFFERS(std::span(static_cast<std::uint8_t*>(bytes), byteLength));\n'
        '  for (std::size_t offset = 0; offset < byteLength; offset += elementSize) {\n'
        '    auto scale = [factor]<typename T>(std::span<std::uint8_t> element) {\n'
        '      std::array<std::uint8_t, sizeof(T)> encoded;\n'
        '      std::ranges::copy(element, encoded.begin());\n'
        '      T value = static_cast<T>(static_cast<double>(std::bit_cast<T>(encoded)) * factor);\n'
        '      encoded = std::bit_cast<decltype(encoded)>(value);\n'
        '      std::ranges::copy(encoded, element.begin());\n'
        '    };\n'
        '    auto element = data.subspan(offset, elementSize);\n'
        '    if (type == FloatElement::Float32)\n'
        '      scale.template operator()<float>(element);\n'
        '    else\n'
        '      scale.template operator()<double>(element);\n'
        '  }\n'
    ) + text[end:]


for name, local in [('third_party/blink/renderer/platform/orbit_identity.h', 'native/chromium/OrbitIdentity.hpp'),
                    ('third_party/blink/renderer/platform/orbit_numeric_transforms.h', 'native/NumericTransforms.h'),
                    ('third_party/blink/renderer/platform/orbit_pixel_offset.h', 'native/canvas/PixelOffset.h'),
                    ('third_party/blink/renderer/platform/orbit_upload.h', 'native/chromium/OrbitUpload.hpp'),
                    ('third_party/blink/renderer/platform/orbit_canvas.h', 'native/chromium/OrbitCanvas.hpp')]:
    changes.append((name, '', chromium_header(local)))

output = ROOT / 'native/chromium/orbit-blink-identity.patch'
patch = ''.join(''.join(difflib.unified_diff(before.splitlines(keepends=True), after.splitlines(keepends=True),
                                           fromfile='a/' + name if before else '/dev/null', tofile='b/' + name))
                for name, before, after in changes)
output.write_text(patch, encoding='utf-8', newline='\n')
report = dict(sourceCommit=manifest['commit'], patch=str(output),
              patchSha256=hashlib.sha256(output.read_bytes()).hexdigest(),
              changedFiles=[name for name, _, _ in changes], compiled=False, runtimeVerified=False,
              scope='Geometry bindings, basic waveform arguments, Float32/64 ARRAY_BUFFER copies, 8-bit Canvas readback/URL/blob copies')
(ROOT / 'research/octo/chromium-identity-patch.json').write_text(json.dumps(report, indent=2) + '\n')
print(json.dumps(report, indent=2))
