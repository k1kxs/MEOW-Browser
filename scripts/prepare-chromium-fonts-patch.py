"""Generate the Orbit per-profile font list patch for the pinned Chromium tree.

The browser process forwards the profile's font list to every renderer command
line; the renderer font manager then exposes only those families. Original
inputs are read from the owned tree; nothing outside it is edited.
"""
import difflib
import hashlib
import json
from pathlib import Path
import subprocess

ROOT = Path(__file__).resolve().parents[1]
SOURCE = Path('D:/OrbitChromiumBuild/src')
COMMIT = '653674df293788cf4932c40d914e9e15b41a2d31'
FONT_UTILS = 'skia/ext/font_utils.cc'
SKIA_BUILD = 'skia/BUILD.gn'
RENDER_PROCESS = 'content/browser/renderer_host/render_process_host_impl.cc'
FONT_CACHE = 'third_party/blink/renderer/platform/fonts/font_cache.cc'
HEADER = 'skia/ext/orbit_font_mgr.h'
SOURCE_FILE = 'skia/ext/orbit_font_mgr.cc'


def sha256(text):
    return hashlib.sha256(text.encode('utf-8')).hexdigest()


def current(name):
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

font_utils = current(FONT_UTILS)
originals[FONT_UTILS] = sha256(font_utils)
after = insert(font_utils,
               '#include "skia/ext/font_utils.h"\n',
               '#include "skia/ext/font_utils.h"\n\n#include "skia/ext/orbit_font_mgr.h"\n')
after = insert(after,
               'sk_sp<SkFontMgr> DefaultFontMgr() {\n'
               '  static std::once_flag flag;\n'
               '  static SkFontMgr* mgr;\n'
               '  std::call_once(flag, [] {\n'
               '    mgr = fontmgr_factory().release();\n'
               '    g_factory_called = true;\n'
               '  });\n',
               'sk_sp<SkFontMgr> DefaultFontMgr() {\n'
               '  static std::once_flag flag;\n'
               '  static SkFontMgr* mgr;\n'
               '  std::call_once(flag, [] {\n'
               '    // A profile can expose only its declared font families; the\n'
               '    // wrapper is a no-op when the renderer carries no such list.\n'
               '    mgr = MaybeWrapOrbitFontMgr(fontmgr_factory()).release();\n'
               '    g_factory_called = true;\n'
               '  });\n')
diff.extend(difflib.unified_diff(font_utils.splitlines(True), after.splitlines(True),
                                 fromfile='a/' + FONT_UTILS, tofile='b/' + FONT_UTILS))

build = current(SKIA_BUILD)
originals[SKIA_BUILD] = sha256(build)
after = insert(build, '    "ext/opacity_filter_canvas.h",\n',
               '    "ext/opacity_filter_canvas.h",\n    "ext/orbit_font_mgr.h",\n')
after = insert(after, '    "ext/image_operations.cc",\n',
               '    "ext/image_operations.cc",\n    "ext/orbit_font_mgr.cc",\n')
diff.extend(difflib.unified_diff(build.splitlines(True), after.splitlines(True),
                                 fromfile='a/' + SKIA_BUILD, tofile='b/' + SKIA_BUILD))

# Chromium forwards only known switches to renderers, so the browser process
# copies the profile list onto the renderer command line itself.
render_process = current(RENDER_PROCESS)
originals[RENDER_PROCESS] = sha256(render_process)
after = insert(render_process,
               '#include "base/command_line.h"\n',
               '#include "base/command_line.h"\n#include "base/environment.h"\n')
after = insert(after,
               '  if (IsForTopChromeWebUI()) {\n'
               '    command_line->AppendSwitch(switches::kTopChromeWebUI);\n'
               '  }\n',
               '  if (IsForTopChromeWebUI()) {\n'
               '    command_line->AppendSwitch(switches::kTopChromeWebUI);\n'
               '  }\n\n'
               '  // Orbit: expose the profile\'s font list to this renderer only.\n'
               '  {\n'
               '    auto orbit_environment = base::Environment::Create();\n'
               '    auto orbit_fonts = orbit_environment->GetVar("ORBIT_CHROMIUM_FONTS");\n'
               '    if (orbit_fonts && !orbit_fonts->empty() &&\n'
               '        orbit_fonts->size() <= 16384) {\n'
               '      command_line->AppendSwitchASCII("orbit-profile-fonts",\n'
               '                                      *orbit_fonts);\n'
               '    }\n'
               '  }\n')
diff.extend(difflib.unified_diff(render_process.splitlines(True), after.splitlines(True),
                                 fromfile='a/' + RENDER_PROCESS, tofile='b/' + RENDER_PROCESS))

# document.fonts.check() treats every system family as available on Windows, so
# Blink's platform availability helper has to consult the profile filter.
font_cache = current(FONT_CACHE)
originals[FONT_CACHE] = sha256(font_cache)
after = insert(font_cache,
               '#include "skia/ext/font_utils.h"\n',
               '#include "skia/ext/font_utils.h"\n'
               '#include "skia/ext/orbit_font_mgr.h"\n')
after = insert(after,
               'bool FontCache::IsPlatformFamilyMatchAvailable(\n'
               '    const FontDescription& font_description,\n'
               '    const AtomicString& family) {\n',
               'bool FontCache::IsPlatformFamilyMatchAvailable(\n'
               '    const FontDescription& font_description,\n'
               '    const AtomicString& family) {\n'
               '  // Orbit: families hidden by the profile report as unavailable.\n'
               '  if (!skia::OrbitFontFamilyAllowed(family.Utf8().c_str()))\n'
               '    return false;\n')
diff.extend(difflib.unified_diff(font_cache.splitlines(True), after.splitlines(True),
                                 fromfile='a/' + FONT_CACHE, tofile='b/' + FONT_CACHE))
header = (ROOT / 'native/chromium/OrbitFontMgr.hpp').read_text(encoding='utf-8')
diff.extend(difflib.unified_diff([], header.splitlines(True),
                                 fromfile='/dev/null', tofile='b/' + HEADER))
implementation = (ROOT / 'native/chromium/OrbitFontMgr.cc').read_text(encoding='utf-8')
diff.extend(difflib.unified_diff([], implementation.splitlines(True),
                                 fromfile='/dev/null', tofile='b/' + SOURCE_FILE))

patch = ROOT / 'native/chromium/orbit-blink-fonts.patch'
patch.write_text(''.join(diff), encoding='utf-8', newline='\n')
subprocess.run(['git', '-C', str(SOURCE), 'apply', '--check', str(patch)], check=True)
report = dict(sourceCommit=COMMIT, patchSha256=hashlib.sha256(patch.read_bytes()).hexdigest(),
              originalHashes=originals, addedFiles=[HEADER, SOURCE_FILE],
              changedFiles=[FONT_UTILS, SKIA_BUILD, RENDER_PROCESS, FONT_CACHE],
              transport='Browser copies ORBIT_CHROMIUM_FONTS onto the renderer command line as --orbit-profile-fonts',
              applyCheck=True, applied=False, compiled=False, runtimeVerified=False,
              scope='Expose only the font families declared by the profile')
(ROOT / 'research/octo/chromium-fonts-patch.json').write_text(json.dumps(report, indent=2) + '\n')
print(json.dumps(report))
