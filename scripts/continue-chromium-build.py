"""Continue the current sync into build phases; never restart synchronization."""
import json
from pathlib import Path
import subprocess
import sys
import time

from chromium_build_inputs import graph_inputs

ROOT = Path(__file__).resolve().parents[1]
REPORTS = ROOT / 'research/octo'
state_file = REPORTS / 'chromium-build-pipeline.json'
state = dict(phase='waiting-for-current-dependency-sync', complete=False,
             chromiumCompiled=False, startedAt=time.time())


def save():
    state_file.write_text(json.dumps(state, indent=2) + '\n')


save()
try:
    while True:
        # The active sync writer can briefly truncate its report on completion.
        try:
            dependency = json.loads((REPORTS / 'chromium-deps-stage.json').read_text())
        except json.JSONDecodeError:
            time.sleep(1)
            continue
        if dependency.get('complete'):
            break
        if dependency.get('phase') != 'syncing-pinned-windows-dependencies':
            raise RuntimeError('Dependency sync did not succeed: ' + str(dependency))
        time.sleep(5)
    for phase in ['hooks', 'generate', 'compile']:
        phase_report = REPORTS / ('chromium-build-' + phase + '.json')
        if phase != 'compile' and phase_report.exists():
            previous = json.loads(phase_report.read_text())
            applied = json.loads(Path('D:/OrbitChromiumBuild/applied-native-patch.json').read_text())
            if (previous.get('complete') and previous['sourceCommit'] == applied['sourceCommit'] and
                    (phase == 'hooks' or graph_inputs(previous['nativePatch']) == graph_inputs(applied))):
                continue
        state.update(phase=phase)
        save()
        subprocess.run([sys.executable, str(ROOT / 'scripts/build-chromium-windows.py'), phase],
                       cwd=ROOT, check=True)
    state.update(phase='compiled-runtime-probe-required', complete=True, chromiumCompiled=True,
                 runtimeVerified=False)
except Exception as error:
    state.update(phase='failed', error=str(error))
    raise
finally:
    state['finishedAt'] = time.time()
    save()
    print(json.dumps(state), flush=True)
