"""Fetch immutable public Chromium files for native hook preparation."""
import base64
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
from pathlib import Path
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
COMMIT = '653674df293788cf4932c40d914e9e15b41a2d31'
FILES = [
    'build/vs_toolchain.py', 'build/toolchain/win/setup_toolchain.py',
    'build/config/win/visual_studio_version.gni',
    'third_party/blink/renderer/platform/BUILD.gn',
    'third_party/blink/renderer/core/geometry/dom_rect_list.cc',
    'base/environment.h', 'base/values.h', 'base/json/json_reader.h',
    'third_party/blink/renderer/core/typed_arrays/dom_array_buffer_view.h',
    'third_party/blink/renderer/platform/wtf/vector.h',
    'cc/paint/paint_image.h',
    'base/process/memory.h',
    'third_party/blink/renderer/core/dom/element.cc',
    'third_party/blink/renderer/core/dom/range.cc',
    'third_party/blink/renderer/core/geometry/dom_rect.cc',
    'third_party/blink/renderer/core/geometry/dom_rect_read_only.cc',
    'third_party/blink/renderer/modules/canvas/canvas2d/base_rendering_context_2d.cc',
    'third_party/blink/renderer/modules/webgl/webgl_rendering_context_base.cc',
    'third_party/blink/renderer/modules/webgl/webgl_rendering_context_base.h',
    'third_party/blink/renderer/modules/webgl/webgl2_rendering_context_base.cc',
    'third_party/blink/renderer/core/html/canvas/html_canvas_element.cc',
    'third_party/blink/renderer/core/html/canvas/canvas_async_blob_creator.cc',
    'third_party/blink/renderer/platform/graphics/image_data_buffer.cc',
    'third_party/blink/renderer/modules/webaudio/base_audio_context.cc',
]
directory = ROOT / 'research/tools' / f'chromium-native-{COMMIT[:12]}'
directory.mkdir(parents=True, exist_ok=True)
manifest_file = ROOT / 'research/octo/chromium-native-sources.json'
previous = json.loads(manifest_file.read_text()) if manifest_file.exists() else {}
known = {item['path']: item for item in previous.get('files', [])} if previous.get('commit') == COMMIT else {}


def fetch(name):
    url = f'https://chromium.googlesource.com/chromium/src/+/{COMMIT}/{name}?format=TEXT'
    target = directory / name
    if target.exists() and name in known and known[name]['url'] == url:
        if hashlib.sha256(target.read_bytes()).hexdigest() != known[name]['sha256']:
            raise ValueError('Existing immutable source changed: ' + name)
        return known[name]
    data = base64.b64decode(urllib.request.urlopen(url, timeout=45).read(), validate=True)
    target.parent.mkdir(parents=True, exist_ok=True)
    if target.exists():
        if target.read_bytes() != data:
            raise ValueError('Refusing to replace a differing research source: ' + name)
    else:
        target.write_bytes(data)
    return dict(path=name, url=url, sha256=hashlib.sha256(data).hexdigest(), bytes=len(data))


with ThreadPoolExecutor(max_workers=4) as executor:
    records = list(executor.map(fetch, FILES))
report = dict(commit=COMMIT, version='157.0.8103.51', directory=str(directory), files=records,
              scope='Immutable public upstream sources, not recovered proprietary source; no target runtime executed')
(ROOT / 'research/octo/chromium-native-sources.json').write_text(json.dumps(report, indent=2) + '\n')
print(json.dumps(dict(files=len(records), bytes=sum(item['bytes'] for item in records), directory=str(directory))))
