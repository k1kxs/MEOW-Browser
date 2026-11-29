"""Stage the exact Octium upstream Chromium revision, without target binaries.

Run in WSL. The dedicated D: cache avoids filling the system drive or the
existing WSL VHD. Initial sparse checkout is for native patch preparation;
dependencies and a complete build are separate, explicitly recorded stages.
"""
import datetime
import hashlib
import json
import os
from pathlib import Path
import subprocess

ROOT = Path(__file__).resolve().parents[1]
CACHE = Path('/mnt/d/OrbitChromiumBuild')
COMMIT = '653674df293788cf4932c40d914e9e15b41a2d31'
VERSION = '157.0.8103.51'
OWNER = 'orbit-chromium-source-cache-v1'
REPORT = ROOT / 'research/octo/chromium-source-stage.json'
SPARSE_DIRS = ['build', 'docs',
              'third_party/blink/renderer/modules/webaudio',
              'third_party/blink/renderer/modules/webgl',
              'third_party/blink/renderer/core/geometry',
              'third_party/blink/renderer/core/dom',
              'third_party/blink/renderer/core/html/canvas',
              'third_party/blink/renderer/platform/audio',
              'third_party/blink/renderer/platform/graphics']


def main():
    if not Path('/proc/version').exists() or not CACHE.parent.is_dir():
        raise ValueError('Run this script in WSL with D: mounted')
    if CACHE.exists():
        marker = CACHE / 'orbit-cache.json'
        if not marker.is_file() or json.loads(marker.read_text()).get('owner') != OWNER:
            raise ValueError('Refusing to use an unknown existing cache directory')
    else:
        CACHE.mkdir()
        (CACHE / 'orbit-cache.json').write_text(json.dumps(dict(owner=OWNER, sourceCommit=COMMIT)))
    source = CACHE / 'src'
    log = CACHE / 'source-stage.log'
    state = dict(version=VERSION, sourceCommit=COMMIT, cache=str(CACHE), source=str(source),
                 startedAt=datetime.datetime.now(datetime.timezone.utc).isoformat(), pid=os.getpid(),
                 phase='starting', complete=False, log=str(log), fullCheckout=False,
                 dependenciesInstalled=False, compiled=False)

    def journal(phase):
        state['phase'] = phase
        REPORT.write_text(json.dumps(state, indent=2) + '\n')
        print(phase, flush=True)

    def command(args, cwd=None):
        with log.open('a') as output:
            subprocess.run(args, cwd=cwd, check=True, stdout=output, stderr=subprocess.STDOUT)

    try:
        if source.exists():
            revision = subprocess.check_output(['git', '-C', str(source), 'rev-parse', 'HEAD'], text=True).strip()
            if revision != COMMIT:
                raise ValueError('Existing source is not the pinned revision; preserving it')
        else:
            journal('cloning-pinned-upstream')
            command(['git', '-c', 'core.autocrlf=false', 'clone', '--depth=1', '--filter=blob:none',
                     '--no-checkout', '--branch', VERSION,
                     'https://chromium.googlesource.com/chromium/src.git', str(source)])
        revision = subprocess.check_output(['git', '-C', str(source), 'rev-parse', 'HEAD'], text=True).strip()
        if revision != COMMIT:
            raise ValueError('Cloned revision differs from the independently resolved tag')
        journal('checking-out-native-api-sources')
        command(['git', 'sparse-checkout', 'init', '--cone'], source)
        command(['git', 'sparse-checkout', 'set', *SPARSE_DIRS], source)
        command(['git', 'checkout', '--detach', COMMIT], source)
        required = ['DEPS', 'LICENSE', 'build/vs_toolchain.py',
                    'third_party/blink/renderer/modules/webaudio/base_audio_context.cc',
                    'third_party/blink/renderer/modules/webgl/webgl_rendering_context_base.cc',
                    'third_party/blink/renderer/core/dom/element.cc']
        state['files'] = {name: hashlib.sha256((source / name).read_bytes()).hexdigest() for name in required}
        state['complete'] = True
        state['finishedAt'] = datetime.datetime.now(datetime.timezone.utc).isoformat()
        journal('sparse-source-ready')
    except Exception as error:
        state['error'] = str(error)
        journal('failed')
        raise


if __name__ == '__main__':
    main()
