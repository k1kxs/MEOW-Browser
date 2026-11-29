"""Probe a single public blob in an isolated repository, not the live checkout."""
import datetime
import json
import os
from pathlib import Path
import signal
import subprocess
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]
CACHE = Path('/mnt/d/OrbitChromiumBuild')
marker = CACHE / 'orbit-cache.json'
if not marker.is_file() or json.loads(marker.read_text()).get('owner') != 'orbit-chromium-source-cache-v1':
    raise ValueError('Owned Chromium cache missing')
probe = Path(tempfile.mkdtemp(prefix='transport-probe-', dir=CACHE))
subprocess.run(['git', 'init', '--bare', '-q', str(probe / 'repo.git')], check=True)
environment = dict(os.environ, GIT_TERMINAL_PROMPT='0', GIT_TRACE_CURL='1', GIT_TRACE_CURL_NO_DATA='1')
command = ['git', '-C', str(probe / 'repo.git'), '-c', 'credential.helper=', '-c', 'http.version=HTTP/1.1',
           '-c', 'protocol.version=2', 'fetch', '--no-tags', '--filter=blob:none',
           'https://chromium.googlesource.com/chromium/src.git', 'c6b7e3f599845a5cf13c7878a2bd9afc223d7b73']
started = time.monotonic()
result = dict(startedAt=datetime.datetime.now(datetime.timezone.utc).isoformat(),
              directory=str(probe), originalCheckoutModified=False)
with (probe / 'transport.log').open('w') as output:
    process = subprocess.Popen(command, env=environment, stdout=output, stderr=subprocess.STDOUT, start_new_session=True)
    try:
        result['exitCode'] = process.wait(timeout=60)
    except subprocess.TimeoutExpired:
        result['diagnosticTimedOut'] = True
        os.killpg(process.pid, signal.SIGTERM)
        try:
            process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            os.killpg(process.pid, signal.SIGKILL)
            process.wait()
result['elapsedSeconds'] = round(time.monotonic() - started, 2)
result['httpStatusLines'] = [line.strip() for line in (probe / 'transport.log').read_text().splitlines()
                           if '<= Recv header: HTTP/' in line]
(ROOT / 'research/octo/chromium-git-transport-probe.json').write_text(json.dumps(result, indent=2) + '\n')
print(json.dumps(result), flush=True)
