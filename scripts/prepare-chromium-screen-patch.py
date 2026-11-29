"""Generate the Orbit screen/WebGL string patch for the pinned Chromium tree.

Screen and WebGL string settings travel inside ORBIT_CHROMIUM_IDENTITY, the
channel that already reaches sandboxed renderers, instead of a separate
variable. Original inputs are read from the owned tree; nothing outside it is
edited and no build is started.
"""
import difflib
import hashlib
import json
from pathlib import Path
import subprocess

ROOT = Path(__file__).resolve().parents[1]
SOURCE = Path('D:/OrbitChromiumBuild/src')
COMMIT = '653674df293788cf4932c40d914e9e15b41a2d31'
BLINK = 'third_party/blink/renderer'
IDENTITY = f'{BLINK}/platform/orbit_identity.h'
SCREEN = f'{BLINK}/core/frame/screen.cc'
WEBGL = f'{BLINK}/modules/webgl/webgl_rendering_context_base.cc'
ORIENTATION = f'{BLINK}/modules/screen_orientation/screen_orientation.cc'


def sha256(text):
    return hashlib.sha256(text.encode('utf-8')).hexdigest()


def current(name):
    """Return LF-normalized text, rewriting mixed Windows checkouts once."""
    raw = (SOURCE / name).read_bytes()
    text = raw.decode('utf-8')
    if '\r\n' in text:
        text = text.replace('\r\n', '\n')
        (SOURCE / name).write_bytes(text.encode('utf-8'))
    return text


def insert(text, old, new):
    if text.count(old) != 1:
        raise ValueError(f'Unexpected source context ({text.count(old)} matches): {old[:80]}')
    return text.replace(old, new, 1)


if subprocess.check_output(['git', '-C', str(SOURCE), 'rev-parse', 'HEAD'], text=True).strip() != COMMIT:
    raise SystemExit('Expected the pinned Chromium tree')

originals = {}
diff = []

# --- identity configuration: screen fields inside the existing JSON ---
identity = current(IDENTITY)
originals[IDENTITY] = sha256(identity)
after = insert(identity,
               '#include <cmath>\n#include <cstdint>\n',
               '#include <cmath>\n#include <cstdint>\n#include <string>\n')
after = insert(after,
               '#include "base/json/json_reader.h"\n',
               '#include "base/json/json_reader.h"\n#include "base/no_destructor.h"\n')
after = insert(after,
               '  int8_t canvas_delta = 0;\n};',
               '  int8_t canvas_delta = 0;\n'
               '  // Screen identity: zero width means the profile does not set one.\n'
               '  int screen_width = 0;\n'
               '  int screen_height = 0;\n'
               '  int screen_avail_width = 0;\n'
               '  int screen_avail_height = 0;\n'
               '  unsigned screen_color_depth = 0;\n'
               '  std::string webgl_vendor;\n'
               '  std::string webgl_renderer;\n};')
after = insert(after, '  CHECK_EQ(values.size(), 11u);\n',
               '  CHECK(values.size() == 11u || values.size() == 18u);\n')
after = insert(after,
               '  return {*geometry_enabled, *geometry_factor, *audio_enabled, *audio_offset,\n'
               '          *webgl_enabled, *webgl_factor, *canvas_enabled,\n'
               '          read_count("canvas.startRow"), read_count("canvas.startColumn"),\n'
               '          read_count("canvas.maxCandidates"), static_cast<int8_t>(*canvas_delta)};\n}',
               '  IdentityConfig config{*geometry_enabled, *geometry_factor, *audio_enabled,\n'
               '                        *audio_offset, *webgl_enabled, *webgl_factor,\n'
               '                        *canvas_enabled, read_count("canvas.startRow"),\n'
               '                        read_count("canvas.startColumn"),\n'
               '                        read_count("canvas.maxCandidates"),\n'
               '                        static_cast<int8_t>(*canvas_delta)};\n'
               '  if (values.size() == 18u) {\n'
               '    const auto read_screen = [&values](const char* name) -> int {\n'
               '      auto value = values.FindDouble(name);\n'
               '      CHECK(value.has_value());\n'
               '      CHECK_GE(*value, 1.0);\n'
               '      CHECK_LE(*value, 16384.0);\n'
               '      CHECK_EQ(std::trunc(*value), *value);\n'
               '      return static_cast<int>(*value);\n'
               '    };\n'
               '    config.screen_width = read_screen("screen.width");\n'
               '    config.screen_height = read_screen("screen.height");\n'
               '    config.screen_avail_width = read_screen("screen.availWidth");\n'
               '    config.screen_avail_height = read_screen("screen.availHeight");\n'
               '    CHECK_LE(config.screen_avail_width, config.screen_width);\n'
               '    CHECK_LE(config.screen_avail_height, config.screen_height);\n'
               '    const auto depth = values.FindInt("screen.colorDepth");\n'
               '    CHECK(depth.has_value());\n'
               '    CHECK(*depth == 24 || *depth == 30 || *depth == 32);\n'
               '    config.screen_color_depth = static_cast<unsigned>(*depth);\n'
               '    const auto* vendor = values.FindString("webgl.vendor");\n'
               '    const auto* renderer = values.FindString("webgl.renderer");\n'
               '    CHECK(vendor && renderer);\n'
               '    CHECK(!vendor->empty() && !renderer->empty());\n'
               '    CHECK_LE(vendor->size(), 256u);\n'
               '    CHECK_LE(renderer->size(), 512u);\n'
               '    config.webgl_vendor = *vendor;\n'
               '    config.webgl_renderer = *renderer;\n'
               '  }\n'
               '  return config;\n}')
after = insert(after,
               'inline const IdentityConfig& Config() {\n'
               '  static const IdentityConfig config = ReadIdentityConfig();\n'
               '  return config;\n}',
               'inline const IdentityConfig& Config() {\n'
               '  // Strings live for the process lifetime; NoDestructor keeps the\n'
               '  // destructor out of static teardown and avoids the exit-time warning.\n'
               '  static const base::NoDestructor<IdentityConfig> config(\n'
               '      ReadIdentityConfig());\n'
               '  return *config;\n}')
diff.extend(difflib.unified_diff(identity.splitlines(True), after.splitlines(True),
                                 fromfile='a/' + IDENTITY, tofile='b/' + IDENTITY))

# --- Screen geometry ---
screen = current(SCREEN)
originals[SCREEN] = sha256(screen)
after = insert(screen,
               '#include "third_party/blink/renderer/core/page/chrome_client.h"\n',
               '#include "third_party/blink/renderer/core/page/chrome_client.h"\n'
               '#include "third_party/blink/renderer/platform/orbit_identity.h"\n')
after = insert(after,
               '  if (!DomWindow()) {\n    return unknown_color_depth;\n  }\n',
               '  if (!DomWindow()) {\n    return unknown_color_depth;\n  }\n'
               '  if (orbit_chromium::Config().screen_width > 0)\n'
               '    return orbit_chromium::Config().screen_color_depth;\n')
after = insert(after,
               '  LocalFrame* frame = DomWindow()->GetFrame();\n'
               '  const display::ScreenInfo& screen_info = GetScreenInfo();\n'
               '  gfx::Rect rect = available ? screen_info.available_rect : screen_info.rect;\n',
               '  LocalFrame* frame = DomWindow()->GetFrame();\n'
               '  const auto& orbit_identity = orbit_chromium::Config();\n'
               '  if (orbit_identity.screen_width > 0) {\n'
               '    return gfx::Rect(0, 0,\n'
               '                     available ? orbit_identity.screen_avail_width\n'
               '                               : orbit_identity.screen_width,\n'
               '                     available ? orbit_identity.screen_avail_height\n'
               '                               : orbit_identity.screen_height);\n'
               '  }\n'
               '  const display::ScreenInfo& screen_info = GetScreenInfo();\n'
               '  gfx::Rect rect = available ? screen_info.available_rect : screen_info.rect;\n')
# --- single display and orientation coherence ---
after = insert(after,
               'bool Screen::isExtended() const {\n'
               '  if (!DomWindow()) {\n'
               '    return false;\n'
               '  }\n',
               'bool Screen::isExtended() const {\n'
               '  if (!DomWindow()) {\n'
               '    return false;\n'
               '  }\n'
               '  // A profile describes one display, whatever the host reports.\n'
               '  if (orbit_chromium::Config().screen_width > 0)\n'
               '    return false;\n')
diff.extend(difflib.unified_diff(screen.splitlines(True), after.splitlines(True),
                                 fromfile='a/' + SCREEN, tofile='b/' + SCREEN))

orientation = current(ORIENTATION)
originals[ORIENTATION] = sha256(orientation)
after_orientation = insert(orientation,
                           '#include "third_party/blink/renderer/modules/screen_orientation/screen_orientation_controller.h"\n',
                           '#include "third_party/blink/renderer/modules/screen_orientation/screen_orientation_controller.h"\n'
                           '#include "third_party/blink/renderer/platform/orbit_identity.h"\n')
after_orientation = insert(after_orientation,
                           'V8OrientationType ScreenOrientation::type() const {\n'
                           '  return V8OrientationType(OrientationTypeToV8Enum(type_));\n}',
                           'V8OrientationType ScreenOrientation::type() const {\n'
                           '  // The profile declares the resolution, so the orientation follows it\n'
                           '  // instead of the host display.\n'
                           '  const auto& orbit_identity = orbit_chromium::Config();\n'
                           '  if (orbit_identity.screen_width > 0) {\n'
                           '    return V8OrientationType(orbit_identity.screen_width >=\n'
                           '                                     orbit_identity.screen_height\n'
                           '                                 ? V8OrientationType::Enum::kLandscapePrimary\n'
                           '                                 : V8OrientationType::Enum::kPortraitPrimary);\n'
                           '  }\n'
                           '  return V8OrientationType(OrientationTypeToV8Enum(type_));\n}')
after_orientation = insert(after_orientation,
                           'uint16_t ScreenOrientation::angle() const {\n'
                           '  return angle_;\n}',
                           'uint16_t ScreenOrientation::angle() const {\n'
                           '  const auto& orbit_identity = orbit_chromium::Config();\n'
                           '  if (orbit_identity.screen_width > 0)\n'
                           '    return orbit_identity.screen_width >= orbit_identity.screen_height\n'
                           '               ? 0\n'
                           '               : 90;\n'
                           '  return angle_;\n}')
diff.extend(difflib.unified_diff(orientation.splitlines(True), after_orientation.splitlines(True),
                                 fromfile='a/' + ORIENTATION, tofile='b/' + ORIENTATION))

# --- unmasked WebGL vendor/renderer strings ---
webgl = current(WEBGL)
originals[WEBGL] = sha256(webgl)
after = insert(webgl,
               '#include "third_party/blink/renderer/platform/orbit_upload.h"\n',
               '#include "third_party/blink/renderer/platform/orbit_identity.h"\n'
               '#include "third_party/blink/renderer/platform/orbit_upload.h"\n')
after = insert(after,
               '    case WebGLDebugRendererInfo::kUnmaskedRendererWebgl:\n'
               '      if (ExtensionEnabled(kWebGLDebugRendererInfoName)) {\n'
               '        return WebGLAny(script_state,\n'
               '                        String(ContextGL()->GetString(GL_RENDERER)));\n',
               '    case WebGLDebugRendererInfo::kUnmaskedRendererWebgl:\n'
               '      if (ExtensionEnabled(kWebGLDebugRendererInfoName)) {\n'
               '        const auto& orbit_identity = orbit_chromium::Config();\n'
               '        if (!orbit_identity.webgl_renderer.empty())\n'
               '          return WebGLAny(script_state,\n'
               '                          String::FromUtf8(orbit_identity.webgl_renderer));\n'
               '        return WebGLAny(script_state,\n'
               '                        String(ContextGL()->GetString(GL_RENDERER)));\n')
after = insert(after,
               '    case WebGLDebugRendererInfo::kUnmaskedVendorWebgl:\n'
               '      if (ExtensionEnabled(kWebGLDebugRendererInfoName)) {\n'
               '        return WebGLAny(script_state,\n'
               '                        String(ContextGL()->GetString(GL_VENDOR)));\n',
               '    case WebGLDebugRendererInfo::kUnmaskedVendorWebgl:\n'
               '      if (ExtensionEnabled(kWebGLDebugRendererInfoName)) {\n'
               '        const auto& orbit_identity = orbit_chromium::Config();\n'
               '        if (!orbit_identity.webgl_vendor.empty())\n'
               '          return WebGLAny(script_state,\n'
               '                          String::FromUtf8(orbit_identity.webgl_vendor));\n'
               '        return WebGLAny(script_state,\n'
               '                        String(ContextGL()->GetString(GL_VENDOR)));\n')
diff.extend(difflib.unified_diff(webgl.splitlines(True), after.splitlines(True),
                                 fromfile='a/' + WEBGL, tofile='b/' + WEBGL))

patch = ROOT / 'native/chromium/orbit-blink-screen-identity.patch'
patch.write_text(''.join(diff), encoding='utf-8', newline='\n')
subprocess.run(['git', '-C', str(SOURCE), 'apply', '--check', str(patch)], check=True)
report = dict(sourceCommit=COMMIT, patchSha256=hashlib.sha256(patch.read_bytes()).hexdigest(),
              originalHashes=originals, changedFiles=[IDENTITY, SCREEN, WEBGL, ORIENTATION],
              transport='ORBIT_CHROMIUM_IDENTITY (11 legacy keys or 18 keys with screen identity)',
              applyCheck=True, applied=False, compiled=False, runtimeVerified=False,
              scope='Screen rect, color depth, single-display flag, orientation plus unmasked WebGL vendor/renderer strings')
(ROOT / 'research/octo/chromium-screen-patch.json').write_text(json.dumps(report, indent=2) + '\n')
print(json.dumps(report))
