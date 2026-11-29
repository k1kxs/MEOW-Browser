"""Fetch selected pinned upstream sources for native readback integration research."""
import concurrent.futures
import hashlib
import json
import pathlib
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parents[1]
TAG = 'FIREFOX_158_0_1_RELEASE'
BASE = f'https://raw.githubusercontent.com/mozilla-firefox/firefox/refs/tags/{TAG}/'
FILES = ['dom/canvas/CanvasRenderingContext2D.cpp', 'dom/canvas/CanvasUtils.cpp',
         'dom/base/ImageEncoder.cpp', 'dom/canvas/OffscreenCanvas.cpp',
         'dom/html/HTMLCanvasElement.cpp', 'dom/canvas/CanvasRenderingContext2D.h',
         'gfx/2d/Types.h', 'dom/canvas/CanvasRenderingContextHelper.cpp',
         'dom/canvas/OffscreenCanvasDisplayHelper.cpp']

def fetch(name):
    url = BASE + name
    with urllib.request.urlopen(url, timeout=45) as response:
        data = response.read()
    target = ROOT / 'research/tools/gecko-canvas' / name
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(data)
    return dict(path=name, url=url, bytes=len(data), sha256=hashlib.sha256(data).hexdigest())

with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
    files = list(pool.map(fetch, FILES))
report = dict(tag=TAG, files=files, scope='Selected upstream files only; not a buildable engine tree')
output = ROOT / 'research/octo/gecko-canvas-sources.json'
output.write_text(json.dumps(report, indent=2), encoding='utf-8')
print(json.dumps(dict(report=str(output), files=len(files), bytes=sum(f['bytes'] for f in files))))
