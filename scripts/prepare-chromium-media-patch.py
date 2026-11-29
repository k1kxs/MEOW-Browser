"""Generate the Orbit media device limits and audio synthesis patch.

Per-profile counts: the browser process trims enumerated devices to the declared
numbers, synthesizes extra audio devices as duplicates of a real one (the capture
path maps the synthetic id back to the base id) and keeps the video synthesis in
the capture factory. Configuration arrives as ORBIT_CHROMIUM_MEDIA.
"""
import difflib
import hashlib
import json
from pathlib import Path
import subprocess

ROOT = Path(__file__).resolve().parents[1]
SOURCE = Path('D:/OrbitChromiumBuild/src')
COMMIT = '653674df293788cf4932c40d914e9e15b41a2d31'
MANAGER = 'content/browser/renderer_host/media/media_devices_manager.cc'
AUDIO_INPUT = 'content/browser/renderer_host/media/audio_input_device_manager.cc'

HELPER = '''namespace {

// Orbit: per-profile media device limits. A negative value keeps the system
// list, zero hides the device type, a positive value keeps at most that many
// devices and synthesizes audio devices above the host count.
struct OrbitMediaLimits {
  int audio_input = -1;
  int audio_output = -1;
  int video_input = -1;

  bool empty() const {
    return audio_input < 0 && audio_output < 0 && video_input < 0;
  }
};

const OrbitMediaLimits& GetOrbitMediaLimits() {
  static const OrbitMediaLimits limits = [] {
    OrbitMediaLimits result;
    auto environment = base::Environment::Create();
    auto raw = environment->GetVar("ORBIT_CHROMIUM_MEDIA");
    if (!raw || raw->empty() || raw->size() > 512)
      return result;
    auto parsed = base::JSONReader::Read(*raw, base::JSON_PARSE_RFC);
    if (!parsed || !parsed->is_dict())
      return result;
    const auto& values = parsed->GetDict();
    const auto read = [&values](const char* name) {
      auto value = values.FindInt(name);
      if (!value || *value < 0 || *value > 5)
        return -1;
      return *value;
    };
    result.audio_input = read("audioinput");
    result.audio_output = read("audiooutput");
    result.video_input = read("videoinput");
    return result;
  }();
  return limits;
}

using OrbitMediaDeviceEnumeration =
    std::array<blink::WebMediaDeviceInfoArray,
               static_cast<size_t>(MediaDeviceType::kNumMediaDeviceTypes)>;

OrbitMediaDeviceEnumeration ApplyOrbitMediaLimits(
    const OrbitMediaDeviceEnumeration& snapshot) {
  const OrbitMediaLimits& limits = GetOrbitMediaLimits();
  if (limits.empty())
    return snapshot;
  OrbitMediaDeviceEnumeration limited = snapshot;
  const auto truncate = [](blink::WebMediaDeviceInfoArray& devices, int limit) {
    if (limit < 0 || limit >= static_cast<int>(devices.size()))
      return;
    devices.erase(devices.begin() + limit, devices.end());
  };
  truncate(limited[static_cast<size_t>(MediaDeviceType::kMediaAudioInput)],
           limits.audio_input);
  truncate(limited[static_cast<size_t>(MediaDeviceType::kMediaAudioOutput)],
           limits.audio_output);
  truncate(limited[static_cast<size_t>(MediaDeviceType::kMediaVideoInput)],
           limits.video_input);

  // Orbit: audio devices above the host count are synthesized as duplicates of
  // an existing one; the capture path maps the synthetic id back to the base.
  const auto duplicate = [](blink::WebMediaDeviceInfoArray& devices, int limit,
                            const char* suffix) {
    if (limit <= static_cast<int>(devices.size()) || devices.empty())
      return;
    const blink::WebMediaDeviceInfo base_device = devices.front();
    for (int index = static_cast<int>(devices.size()); index < limit; ++index) {
      blink::WebMediaDeviceInfo copy = base_device;
      copy.device_id = base_device.device_id + suffix + std::to_string(index);
      devices.push_back(std::move(copy));
    }
  };
  duplicate(limited[static_cast<size_t>(MediaDeviceType::kMediaAudioInput)],
            limits.audio_input, "#orbit-audio-in-");
  duplicate(limited[static_cast<size_t>(MediaDeviceType::kMediaAudioOutput)],
            limits.audio_output, "#orbit-audio-out-");
  return limited;
}

}  // namespace

'''

AUDIO_HELPER = '''namespace content {

namespace {

// Orbit: synthetic audio devices carry a suffix; the base id is what the audio
// system actually knows about.
std::string OrbitAudioBaseDeviceId(const std::string& device_id) {
  const size_t position = device_id.find("#orbit-audio-");
  return position == std::string::npos ? device_id : device_id.substr(0, position);
}

}  // namespace
'''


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

manager = current(MANAGER)
audio_input = current(AUDIO_INPUT)
originals = {MANAGER: sha256(manager), AUDIO_INPUT: sha256(audio_input)}

after = insert(manager,
               '#include "base/command_line.h"\n',
               '#include <array>\n#include <string>\n#include <vector>\n\n'
               '#include "base/command_line.h"\n#include "base/environment.h"\n'
               '#include "base/json/json_reader.h"\n')
after = insert(after, 'void MediaDevicesManager::ProcessClientRequests() {\n',
               HELPER + 'void MediaDevicesManager::ProcessClientRequests() {\n')
after = insert(after,
               '      std::move(request.callback).Run(current_snapshot_);\n',
               '      std::move(request.callback)\n'
               '          .Run(ApplyOrbitMediaLimits(current_snapshot_));\n')

after_audio = insert(audio_input, 'namespace content {\n', AUDIO_HELPER)
after_audio = insert(after_audio,
                     '  SendAudioLogMessage(GetOpenLogString(session_id, device));\n',
                     '  SendAudioLogMessage(GetOpenLogString(session_id, device));\n'
                     '  // Orbit: a synthetic audio device is a duplicate of a real one, so the\n'
                     '  // base id is what the audio system can actually open.\n'
                     '  const std::string orbit_device_id = OrbitAudioBaseDeviceId(device.id);\n')
after_audio = insert(after_audio,
                     '    audio_system_->GetAssociatedOutputDeviceID(\n'
                     '        device.id, base::BindOnce(&AudioInputDeviceManager::OpenedOnIOThread,\n',
                     '    audio_system_->GetAssociatedOutputDeviceID(\n'
                     '        orbit_device_id,\n'
                     '        base::BindOnce(&AudioInputDeviceManager::OpenedOnIOThread,\n')
after_audio = insert(after_audio,
                     '    audio_system_->GetInputDeviceInfo(\n'
                     '        device.id, base::BindOnce(&AudioInputDeviceManager::OpenedOnIOThread,\n',
                     '    audio_system_->GetInputDeviceInfo(\n'
                     '        orbit_device_id,\n'
                     '        base::BindOnce(&AudioInputDeviceManager::OpenedOnIOThread,\n')

diff = list(difflib.unified_diff(manager.splitlines(True), after.splitlines(True),
                                 fromfile='a/' + MANAGER, tofile='b/' + MANAGER))
diff.extend(difflib.unified_diff(audio_input.splitlines(True), after_audio.splitlines(True),
                                 fromfile='a/' + AUDIO_INPUT, tofile='b/' + AUDIO_INPUT))

patch = ROOT / 'native/chromium/orbit-blink-media-devices.patch'
patch.write_text(''.join(diff), encoding='utf-8', newline='\n')
try:
    subprocess.run(['git', '-C', str(SOURCE), 'apply', '--check', str(patch)], check=True)
    apply_check = True
    error = None
except subprocess.CalledProcessError as failure:
    apply_check = False
    error = (failure.stderr or b'').decode('utf-8', 'replace')[:400]
report = dict(sourceCommit=COMMIT, patchSha256=hashlib.sha256(patch.read_bytes()).hexdigest(),
              originalHashes=originals, addedFiles=[], changedFiles=[MANAGER, AUDIO_INPUT],
              transport='ORBIT_CHROMIUM_MEDIA in the browser process environment',
              applyCheck=apply_check, applyError=error, applied=False, compiled=False, runtimeVerified=False,
              scope='Trim enumerated devices to the profile counts; synthesize audio devices above the host count')
(ROOT / 'research/octo/chromium-media-patch.json').write_text(json.dumps(report, indent=2) + '\n')
print(json.dumps({key: value for key, value in report.items() if key != 'originalHashes'}))
if not apply_check:
    raise SystemExit(1)
