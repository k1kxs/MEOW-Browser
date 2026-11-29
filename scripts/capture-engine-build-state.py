"""Record the actual prepared WSL source tree without claiming a built engine."""
import hashlib
import json
import pathlib

ROOT = pathlib.Path(__file__).resolve().parents[1]
checkout = pathlib.Path.home() / '.cache/orbit-engine/camoufox'
tree = checkout / 'browser/camoufox-158.0.1-beta.34'
journal = json.loads((tree / '.orbit-patches.json').read_text())
build_result_path = pathlib.Path.home() / '.cache/orbit-engine/build-result.json'
build_result = json.loads(build_result_path.read_text()) if build_result_path.exists() else None
files = ('dom/canvas/CanvasRenderingContext2D.cpp',
         'dom/canvas/CanvasRenderingContextHelper.cpp',
         'camoucfg/PixelOffset.h', 'camoucfg/OrbitCanvasConfig.hpp',
         'lw/properties.json', 'mozconfig')
report = dict(tree=str(tree), commit=journal['commit'], prepared=journal.get('prepared', False),
              target=journal.get('target'), appliedPatches=len(journal['applied']),
              patchHashes=journal['applied'], jobs=journal.get('jobs'),
              files=[dict(path=name, sha256=hashlib.sha256((tree / name).read_bytes()).hexdigest())
                     for name in files],
              engineBuilt=bool(build_result and build_result.get('exitCode') == 0 and not journal.get('requiresRebuild')),
              buildResult=build_result,
              scope='Source and build-process evidence; functional browser tests are separate')
output = ROOT / 'research/octo/build-preparation.json'
output.write_text(json.dumps(report, indent=2), encoding='utf-8')
print(json.dumps(dict(report=str(output), prepared=report['prepared'], applied=report['appliedPatches'])))
