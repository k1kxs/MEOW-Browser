"""Run local runtime probes against the artifacts recorded by the build."""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]
REPORTS = ROOT / 'research/octo'
parser = argparse.ArgumentParser()
parser.add_argument('--wait', action='store_true', help='Wait for the current build pipeline')
parser.add_argument('--archive', action='store_true', help='Probe the Chromium installer payload after extraction')
args = parser.parse_args()
pipeline_path = REPORTS / 'chromium-build-pipeline.json'
if args.wait:
    while True:
        try:
            pipeline = json.loads(pipeline_path.read_text())
        except json.JSONDecodeError:
            time.sleep(1)
            continue
        if pipeline.get('complete'):
            break
        if pipeline.get('phase') == 'failed':
            raise SystemExit('Build pipeline failed. See ' + str(pipeline_path))
        time.sleep(5)

build = json.loads((REPORTS / 'chromium-build-compile.json').read_text())
if not build.get('complete') or not build.get('chromiumCompiled'):
    raise SystemExit('Chromium compilation has not completed')
artifact_names = ('chrome.exe', 'chrome.dll')
artifacts = build['artifacts']


def digest(file):
    with file.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


run_dir = ROOT / 'test-results' / f'chromium-runtime-{time.time_ns()}'
run_dir.mkdir(parents=True)
state = dict(complete=False, passed=False, layout='archive' if args.archive else 'build',
             sourceCommit=build['sourceCommit'],
             patchSha256=build['nativePatch']['patchSha256'], artifacts=artifacts, probes={})
for key in ('devicePatchSha256', 'timezonePatchSha256', 'rendererStartupPatchSha256',
            'geolocationPatchSha256', 'screenPatchSha256', 'fontsPatchSha256', 'mediaPatchSha256',
                              'webglLimitsPatchSha256'):
    if build['nativePatch'].get(key):
        state[key] = build['nativePatch'][key]
report = run_dir / 'evidence.json'


def save_report():
    report.write_text(json.dumps(state, indent=2) + '\n')


def extracted_executable(executable):
    package = json.loads((REPORTS / 'chromium-build-archive.json').read_text())
    if (not package.get('complete') or package['sourceCommit'] != state['sourceCommit'] or
            package['nativePatch'] != build['nativePatch']):
        raise ValueError('No completed archive report for this Chromium build')
    archive = package['archives']['chrome.7z']
    file = Path(archive['path'])
    if digest(file) != archive['sha256']:
        raise ValueError('Installer payload has changed: ' + str(file))
    build_dir = executable.parent
    extractor = build_dir.parents[1] / 'third_party/lzma_sdk/bin/host_platform/7za.exe'
    extracted = Path(tempfile.mkdtemp(prefix='orbit-runtime-extracted-', dir=build_dir.parents[2]))
    extract_log = run_dir / 'extract.log'
    state.update(archive=archive, extractedDirectory=str(extracted), extractLog=str(extract_log))
    with extract_log.open('w', encoding='utf-8') as output:
        subprocess.run([str(extractor), 'x', '-y', '-o' + str(extracted), str(file)],
                       stdout=output, stderr=subprocess.STDOUT, check=True)
    chrome_bin = extracted / 'Chrome-bin'
    executable = chrome_bin / 'chrome.exe'
    libraries = tuple(chrome_bin.glob('*/chrome.dll'))
    if (len(libraries) != 1 or digest(executable) != artifacts['chrome.exe']['sha256'] or
            digest(libraries[0]) != artifacts['chrome.dll']['sha256']):
        raise ValueError('Extracted executable and library must match the compiled artifacts')
    if 'geolocationPatchSha256' in state:
        # Test the same AppContainer read permissions the desktop installer sets.
        permission_log = run_dir / 'sandbox-permissions.log'
        with permission_log.open('w', encoding='utf-8') as output:
            subprocess.run(['powershell.exe', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
                            '-File', str(ROOT / 'src/configure-chromium-sandbox.ps1'), '-Directory', str(chrome_bin)],
                           stdout=output, stderr=subprocess.STDOUT, check=True)
        state['sandboxPermissionsLog'] = str(permission_log)
    return executable


save_report()
try:
    for name in artifact_names:
        artifact = artifacts[name]
        file = Path(artifact['path'])
        if digest(file) != artifact['sha256']:
            raise ValueError('Compiled artifact has changed: ' + str(file))
    executable = Path(artifacts['chrome.exe']['path'])
    if args.archive:
        executable = extracted_executable(executable)
    state['testedExecutable'] = str(executable)
    save_report()
    probes = ['native', 'network']
    if 'devicePatchSha256' in state:
        probes.append('device')
    if 'geolocationPatchSha256' in state:
        probes.append('geolocation')
    if 'screenPatchSha256' in state:
        probes.append('screen')
        probes.append('webgl')
    if 'fontsPatchSha256' in state:
        probes.append('fonts')
    if 'mediaPatchSha256' in state:
        probes.append('media')
    for name in probes:
        log = run_dir / (name + '.log')
        command = ['node', str(ROOT / f'scripts/probe-chromium-{name}.cjs'), str(executable)]
        if name == 'native' and 'timezonePatchSha256' in state:
            command.append('--timezone')
        with log.open('w', encoding='utf-8') as output:
            result = subprocess.run(command, cwd=ROOT, stdout=output, stderr=subprocess.STDOUT, check=False)
        state['probes'][name] = dict(exitCode=result.returncode, log=str(log))
        save_report()
    state.update(complete=True, passed=all(probe['exitCode'] == 0 for probe in state['probes'].values()))
except (OSError, ValueError, subprocess.SubprocessError) as error:
    state['error'] = str(error)
finally:
    save_report()
    print(report, flush=True)
raise SystemExit(0 if state['passed'] else 1)
