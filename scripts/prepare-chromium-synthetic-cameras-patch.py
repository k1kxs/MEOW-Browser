"""Generate the Orbit synthetic camera patch.

A profile may declare more cameras than the host has. Real cameras stay real;
the deficit is filled with synthetic ones backed by the fake capture
implementation, so enumerateDevices() and getUserMedia() agree.

Transport: the capture factory is created inside the video capture service
process, which receives neither environment variables nor unknown switches. The
browser therefore passes the requested count to the service as an extra command
line switch (orbit-media), and the factory reads that switch with the
environment as a fallback for in-process launches.
"""
import difflib
import hashlib
import json
from pathlib import Path
import subprocess

ROOT = Path(__file__).resolve().parents[1]
SOURCE = Path('D:/OrbitChromiumBuild/src')
COMMIT = '653674df293788cf4932c40d914e9e15b41a2d31'
FACTORY = 'media/capture/video/create_video_capture_device_factory.cc'
LAUNCHER = 'content/browser/video_capture_service_impl.cc'
UTILITY = 'content/browser/service_host/utility_process_host.cc'
GPU_PROCESS = 'content/browser/gpu/gpu_process_host.cc'

CODE = '''namespace {

// Orbit: fills the gap between the cameras a profile claims and the cameras the
// host has with synthetic devices, so the fingerprint and getUserMedia agree.
// Real cameras keep their own descriptors and captures.
constexpr char kOrbitFakeDevicePrefix[] = "orbit-fake-video-";

int OrbitRequestedCameras() {
  std::string raw;
  const base::CommandLine* command_line =
      base::CommandLine::ForCurrentProcess();
  if (command_line && command_line->HasSwitch("orbit-media"))
    raw = command_line->GetSwitchValueASCII("orbit-media");
  if (raw.empty()) {
    auto environment = base::Environment::Create();
    auto value = environment->GetVar("ORBIT_CHROMIUM_MEDIA");
    if (value && !value->empty())
      raw = *value;
  }
  if (raw.empty() || raw.size() > 256)
    return 0;
  const std::string key = "\\"videoinput\\"";
  auto position = raw.find(key);
  if (position == std::string::npos)
    return 0;
  position += key.size();
  while (position < raw.size() &&
         (raw.at(position) == ' ' || raw.at(position) == ':')) {
    ++position;
  }
  int value = 0;
  int digits = 0;
  while (position < raw.size() && raw.at(position) >= '0' &&
         raw.at(position) <= '9' && digits < 2) {
    value = value * 10 + (raw.at(position) - '0');
    ++position;
    ++digits;
  }
  return digits > 0 && value <= 8 ? value : 0;
}

bool OrbitCaptureDebug() {
  auto environment = base::Environment::Create();
  auto value = environment->GetVar("ORBIT_CAPTURE_DEBUG");
  return value && !value->empty();
}

std::string OrbitFakeSourceId(int index) {
  return base::StringPrintf("/dev/video%d", index);
}

std::string OrbitCameraLabel(int index) {
  static constexpr const char* kLabels[] = {"Integrated Camera", "USB Video Device",
                                            "HD Webcam", "Front Camera"};
  return kLabels[index % (sizeof(kLabels) / sizeof(kLabels[0]))];
}

class OrbitSyntheticCameraFactory : public VideoCaptureDeviceFactory {
 public:
  OrbitSyntheticCameraFactory(std::unique_ptr<VideoCaptureDeviceFactory> platform,
                              std::unique_ptr<FakeVideoCaptureDeviceFactory> fake)
      : platform_(std::move(platform)), fake_(std::move(fake)) {}
  ~OrbitSyntheticCameraFactory() override = default;

  VideoCaptureErrorOrDevice CreateDevice(
      const VideoCaptureDeviceDescriptor& descriptor) override {
    // The fake factory matches its own ids ("/dev/video<index>"), so a
    // synthetic id is translated back to the index it was created from.
    if (descriptor.device_id.rfind(kOrbitFakeDevicePrefix, 0) == 0) {
      const std::string suffix =
          descriptor.device_id.substr(sizeof(kOrbitFakeDevicePrefix) - 1);
      const int index = std::atoi(suffix.c_str());
      VideoCaptureDeviceDescriptor translated = descriptor;
      translated.device_id = OrbitFakeSourceId(index);
      return fake_->CreateDevice(translated);
    }
    return platform_->CreateDevice(descriptor);
  }

  void GetDevicesInfo(GetDevicesInfoCallback callback) override {
    platform_->GetDevicesInfo(base::BindOnce(
        &OrbitSyntheticCameraFactory::OnPlatformDevices,
        weak_factory_.GetWeakPtr(), std::move(callback)));
  }

#if BUILDFLAG(IS_WIN)
  scoped_refptr<DXGIDeviceManager> GetDxgiDeviceManager() override {
    return platform_->GetDxgiDeviceManager();
  }
  void OnGpuInfoUpdate(const CHROME_LUID& luid) override {
    platform_->OnGpuInfoUpdate(luid);
  }
#endif

 private:
  void OnPlatformDevices(GetDevicesInfoCallback callback,
                         std::vector<VideoCaptureDeviceInfo> devices) {
    const int requested = OrbitRequestedCameras();
    if (OrbitCaptureDebug()) {
      LOG(ERROR) << "ORBIT-CAPTURE requested=" << requested
                 << " platform=" << devices.size();
    }
    if (requested <= static_cast<int>(devices.size())) {
      std::move(callback).Run(std::move(devices));
      return;
    }
    fake_->GetDevicesInfo(base::BindOnce(
        &OrbitSyntheticCameraFactory::OnFakeDevices,
        weak_factory_.GetWeakPtr(), std::move(callback), std::move(devices),
        requested));
  }

  void OnFakeDevices(GetDevicesInfoCallback callback,
                     std::vector<VideoCaptureDeviceInfo> devices,
                     int requested,
                     std::vector<VideoCaptureDeviceInfo> fakes) {
    const int missing = requested - static_cast<int>(devices.size());
    for (int index = 0; index < missing && index < static_cast<int>(fakes.size()); ++index) {
      VideoCaptureDeviceInfo synthetic = fakes[index];
      synthetic.descriptor = VideoCaptureDeviceDescriptor(
          OrbitCameraLabel(index), OrbitFakeSourceId(index),
          std::string(), synthetic.descriptor.capture_api,
          synthetic.descriptor.control_support(),
          VideoCaptureTransportType::OTHER_TRANSPORT,
          MEDIA_VIDEO_FACING_NONE, std::nullopt);
      synthetic.descriptor.device_id =
          kOrbitFakeDevicePrefix + std::to_string(index);
      devices.push_back(std::move(synthetic));
    }
    std::move(callback).Run(std::move(devices));
  }

  std::unique_ptr<VideoCaptureDeviceFactory> platform_;
  std::unique_ptr<FakeVideoCaptureDeviceFactory> fake_;
  base::WeakPtrFactory<OrbitSyntheticCameraFactory> weak_factory_{this};
};

}  // namespace

'''

GPU_HOOK = '''  // Orbit: the video capture factory can run inside the GPU process, which also
  // lacks the browser environment, so the declared camera count travels here too.
  {
    auto orbit_environment = base::Environment::Create();
    auto orbit_media = orbit_environment->GetVar("ORBIT_CHROMIUM_MEDIA");
    if (orbit_media && !orbit_media->empty() && orbit_media->size() <= 256) {
      cmd_line->AppendSwitchASCII("orbit-media", *orbit_media);
    }
  }

'''

UTILITY_HOOK = '''  // Orbit: utility processes do not inherit the environment, so the profile's
  // declared camera count is appended to their command line. Only the capture
  // factory reads the switch, so other utility processes ignore it.
  {
    auto orbit_environment = base::Environment::Create();
    auto orbit_media = orbit_environment->GetVar("ORBIT_CHROMIUM_MEDIA");
    if (orbit_media && !orbit_media->empty() && orbit_media->size() <= 256) {
      cmd_line->AppendSwitchASCII("orbit-media", *orbit_media);
    }
  }

'''

TRANSPORT = '''  // Orbit: the capture service runs in its own process, so the requested
  // camera count travels as an extra command line switch. The key/value variant
  // is used because the value contains JSON with quotes and braces.
  {
    auto orbit_environment = base::Environment::Create();
    auto orbit_media = orbit_environment->GetVar("ORBIT_CHROMIUM_MEDIA");
    if (orbit_media && !orbit_media->empty() && orbit_media->size() <= 256) {
      options.WithExtraCommandLineSwitchKeyValues({{"orbit-media", *orbit_media}});
    }
  }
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

factory = current(FACTORY)
launcher = current(LAUNCHER)
originals = {FACTORY: sha256(factory), LAUNCHER: sha256(launcher)}

after = insert(factory,
               '#include "base/command_line.h"\n',
               '#include "base/command_line.h"\n'
               '#include <cstdlib>\n\n'
               '#include "base/command_line.h"\n#include "base/environment.h"\n'
               '#include "base/strings/stringprintf.h"\n')
after = insert(after, 'namespace media {\n', 'namespace media {\n\n' + CODE)
after = insert(after,
               '  if (ShouldUseFakeVideoCaptureDeviceFactory()) {\n'
               '    return CreateFakeVideoCaptureDeviceFactory();\n'
               '  } else {\n'
               '    // |ui_task_runner| is needed for the Linux ChromeOS factory to retrieve\n'
               '    // screen rotations.\n'
               '    return CreatePlatformSpecificVideoCaptureDeviceFactory(ui_task_runner,\n'
               '                                                           gpu_workarounds);\n'
               '  }\n',
               '  if (ShouldUseFakeVideoCaptureDeviceFactory()) {\n'
               '    return CreateFakeVideoCaptureDeviceFactory();\n'
               '  }\n'
               '  // |ui_task_runner| is needed for the Linux ChromeOS factory to retrieve\n'
               '  // screen rotations.\n'
               '  auto platform = CreatePlatformSpecificVideoCaptureDeviceFactory(\n'
               '      ui_task_runner, gpu_workarounds);\n'
               '  if (OrbitRequestedCameras() <= 0 || !platform)\n'
               '    return platform;\n'
               '  auto fake = std::make_unique<FakeVideoCaptureDeviceFactory>();\n'
               '  fake->SetToDefaultDevicesConfig(8);\n'
               '  return std::make_unique<OrbitSyntheticCameraFactory>(std::move(platform),\n'
               '                                                       std::move(fake));\n')

after_launcher = insert(launcher,
                        '#include "base/no_destructor.h"\n',
                        '#include "base/environment.h"\n'
                        '#include "base/no_destructor.h"\n')
after_launcher = insert(after_launcher,
                        '    ServiceProcessHost::Launch(std::move(receiver), options.Pass());\n',
                        TRANSPORT + '    ServiceProcessHost::Launch(std::move(receiver), options.Pass());\n')

gpu_process = current(GPU_PROCESS)
originals[GPU_PROCESS] = sha256(gpu_process)
after_gpu = insert(gpu_process,
                   '#include "base/command_line.h"\n',
                   '#include "base/command_line.h"\n'
                   '#include "base/environment.h"\n')
after_gpu = insert(after_gpu,
                   '  cmd_line->AppendSwitchASCII(switches::kProcessType, switches::kGpuProcess);\n',
                   '  cmd_line->AppendSwitchASCII(switches::kProcessType, switches::kGpuProcess);\n\n'
                   + GPU_HOOK)

utility = current(UTILITY)
originals[UTILITY] = sha256(utility)
after_utility = insert(utility,
                       '#include "base/command_line.h"\n',
                       '#include "base/command_line.h"\n'
                       '#include "base/environment.h"\n')
after_utility = insert(after_utility,
                       '#endif  // BUILDFLAG(ENABLE_GPU_CHANNEL_MEDIA_CAPTURE) && !BUILDFLAG(IS_WIN)\n\n'
                       '  std::unique_ptr<UtilitySandboxedProcessLauncherDelegate> delegate =\n',
                       '#endif  // BUILDFLAG(ENABLE_GPU_CHANNEL_MEDIA_CAPTURE) && !BUILDFLAG(IS_WIN)\n\n'
                       + UTILITY_HOOK +
                       '  std::unique_ptr<UtilitySandboxedProcessLauncherDelegate> delegate =\n')

diff = list(difflib.unified_diff(factory.splitlines(True), after.splitlines(True),
                                 fromfile='a/' + FACTORY, tofile='b/' + FACTORY))
diff.extend(difflib.unified_diff(launcher.splitlines(True), after_launcher.splitlines(True),
                                 fromfile='a/' + LAUNCHER, tofile='b/' + LAUNCHER))
diff.extend(difflib.unified_diff(gpu_process.splitlines(True), after_gpu.splitlines(True),
                                 fromfile='a/' + GPU_PROCESS, tofile='b/' + GPU_PROCESS))
diff.extend(difflib.unified_diff(utility.splitlines(True), after_utility.splitlines(True),
                                 fromfile='a/' + UTILITY, tofile='b/' + UTILITY))
patch = ROOT / 'native/chromium/orbit-synthetic-cameras.patch'
patch.write_text(''.join(diff), encoding='utf-8', newline='\n')
try:
    subprocess.run(['git', '-C', str(SOURCE), 'apply', '--check', str(patch)], check=True)
    apply_check = True
    error = None
except subprocess.CalledProcessError as failure:
    apply_check = False
    error = (failure.stderr or b'').decode('utf-8', 'replace')[:400]
    # Keep the artifact for inspection even when the context drifted.
report = dict(sourceCommit=COMMIT, patchSha256=hashlib.sha256(patch.read_bytes()).hexdigest(),
              originalHashes=originals, addedFiles=[], changedFiles=[FACTORY, LAUNCHER, UTILITY, GPU_PROCESS],
              transport='orbit-media switch appended to the capture utility process command line',
              applyCheck=apply_check, applyError=error, applied=False, compiled=False, runtimeVerified=False,
              scope='Synthetic cameras above the host count, with working fake capture')
(ROOT / 'research/octo/chromium-synthetic-cameras-patch.json').write_text(json.dumps(report, indent=2) + '\n')
print(json.dumps({key: value for key, value in report.items() if key != 'originalHashes'}))
if not apply_check:
    raise SystemExit(1)
