"""Generate the Orbit WebGL limit patch.

Profiles declare a GPU model, but capability numbers come from the host driver.
A software rasterizer reports small limits that contradict the declared model,
so the profile also carries the numbers and the renderer answers getParameter
from them. The values arrive as ORBIT_CHROMIUM_WEBGL_LIMITS, which the browser
process copies to the renderer switch --orbit-webgl-limits.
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
CONTEXT = f'{BLINK}/modules/webgl/webgl_rendering_context_base.cc'
RENDER_PROCESS = 'content/browser/renderer_host/render_process_host_impl.cc'

HELPER = '''namespace {

// Orbit: capability numbers the profile declares for its GPU. Zero keeps the
// host value. The values arrive through the renderer switch, with the browser
// environment as a fallback for unsandboxed starts.
struct OrbitWebglLimits {
  int max_texture_size = 0;
  int max_renderbuffer_size = 0;
  int max_cube_map_texture_size = 0;
};

const OrbitWebglLimits& GetOrbitWebglLimits() {
  static const OrbitWebglLimits limits = [] {
    OrbitWebglLimits result;
    std::string raw;
    const base::CommandLine* command_line =
        base::CommandLine::ForCurrentProcess();
    if (command_line && command_line->HasSwitch("orbit-webgl-limits"))
      raw = command_line->GetSwitchValueASCII("orbit-webgl-limits");
    if (raw.empty()) {
      auto environment = base::Environment::Create();
      auto value = environment->GetVar("ORBIT_CHROMIUM_WEBGL_LIMITS");
      if (value && !value->empty())
        raw = *value;
    }
    if (raw.empty() || raw.size() > 256)
      return result;
    auto parsed = base::JSONReader::Read(raw, base::JSON_PARSE_RFC);
    if (!parsed || !parsed->is_dict())
      return result;
    const auto& values = parsed->GetDict();
    const auto read = [&values](const char* name, int minimum, int maximum) {
      auto value = values.FindInt(name);
      if (!value || *value < minimum || *value > maximum)
        return 0;
      return *value;
    };
    result.max_texture_size = read("maxTextureSize", 4096, 32768);
    result.max_renderbuffer_size = read("maxRenderbufferSize", 4096, 32768);
    result.max_cube_map_texture_size = read("maxCubeMapTextureSize", 2048, 16384);
    return result;
  }();
  return limits;
}

}  // namespace

'''

RENDERER_HOOK = (
    '    // Orbit: capability numbers the profile declares for its GPU.\n'
    '    auto orbit_limits = orbit_environment->GetVar(\n'
    '        "ORBIT_CHROMIUM_WEBGL_LIMITS");\n'
    '    if (orbit_limits && !orbit_limits->empty() &&\n'
    '        orbit_limits->size() <= 256) {\n'
    '      command_line->AppendSwitchASCII("orbit-webgl-limits",\n'
    '                                      *orbit_limits);\n'
    '    }\n'
)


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

context = current(CONTEXT)
render_process = current(RENDER_PROCESS)
originals = {CONTEXT: sha256(context), RENDER_PROCESS: sha256(render_process)}

after = insert(context,
               '#include "base/synchronization/lock.h"\n',
               '#include "base/synchronization/lock.h"\n\n'
               '#include "base/command_line.h"\n'
               '#include "base/environment.h"\n'
               '#include "base/json/json_reader.h"\n')
after = insert(after,
               'namespace blink {\n',
               'namespace blink {\n\n' + HELPER)

for enum_name, field in (('GL_MAX_CUBE_MAP_TEXTURE_SIZE', 'max_cube_map_texture_size'),
                         ('GL_MAX_RENDERBUFFER_SIZE', 'max_renderbuffer_size'),
                         ('GL_MAX_TEXTURE_SIZE', 'max_texture_size')):
    after = insert(after,
                   f'    case {enum_name}:\n'
                   '      return GetIntParameter(script_state, pname);\n',
                   f'    case {enum_name}:\n'
                   '      if (orbit_chromium::WebglLimitConfig().' + field + ' > 0)\n'
                   '        return WebGLAny(script_state,\n'
                   '                        orbit_chromium::WebglLimitConfig().' + field + ');\n'
                   '      return GetIntParameter(script_state, pname);\n')

# The helper lives in the anonymous namespace of the file, so namespace-qualified
# access is not required; generate plain calls instead.
after = after.replace('orbit_chromium::WebglLimitConfig()', 'GetOrbitWebglLimits()')

diff = list(difflib.unified_diff(context.splitlines(True), after.splitlines(True),
                                 fromfile='a/' + CONTEXT, tofile='b/' + CONTEXT))

after_renderer = insert(render_process,
                        '    if (orbit_fonts && !orbit_fonts->empty() &&\n'
                        '        orbit_fonts->size() <= 16384) {\n'
                        '      command_line->AppendSwitchASCII("orbit-profile-fonts",\n'
                        '                                      *orbit_fonts);\n'
                        '    }\n'
                        '  }\n',
                        '    if (orbit_fonts && !orbit_fonts->empty() &&\n'
                        '        orbit_fonts->size() <= 16384) {\n'
                        '      command_line->AppendSwitchASCII("orbit-profile-fonts",\n'
                        '                                      *orbit_fonts);\n'
                        '    }\n'
                        + RENDERER_HOOK +
                        '  }\n')
diff.extend(difflib.unified_diff(render_process.splitlines(True), after_renderer.splitlines(True),
                                 fromfile='a/' + RENDER_PROCESS, tofile='b/' + RENDER_PROCESS))

patch = ROOT / 'native/chromium/orbit-blink-webgl-limits.patch'
patch.write_text(''.join(diff), encoding='utf-8', newline='\n')
subprocess.run(['git', '-C', str(SOURCE), 'apply', '--check', str(patch)], check=True)
report = dict(sourceCommit=COMMIT, patchSha256=hashlib.sha256(patch.read_bytes()).hexdigest(),
              originalHashes=originals, addedFiles=[], changedFiles=[CONTEXT, RENDER_PROCESS],
              transport='ORBIT_CHROMIUM_WEBGL_LIMITS copied to the renderer switch --orbit-webgl-limits',
              applyCheck=True, applied=False, compiled=False, runtimeVerified=False,
              scope='MAX_TEXTURE_SIZE, MAX_RENDERBUFFER_SIZE and MAX_CUBE_MAP_TEXTURE_SIZE follow the profile')
(ROOT / 'research/octo/chromium-webgl-limits-patch.json').write_text(json.dumps(report, indent=2) + '\n')
print(json.dumps({key: value for key, value in report.items() if key != 'originalHashes'}))
