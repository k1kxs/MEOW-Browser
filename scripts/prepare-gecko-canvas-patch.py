"""Generate Orbit's experimental native 2D patch against hash-pinned Gecko input.

Writes a reviewable patch only; does not edit the research checkout or engine.
"""
import difflib
import hashlib
import json
import pathlib

ROOT = pathlib.Path(__file__).resolve().parents[1]
manifest = json.loads((ROOT / 'research/octo/gecko-canvas-sources.json').read_text())
name = 'dom/canvas/CanvasRenderingContext2D.cpp'
entry = next(f for f in manifest['files'] if f['path'] == name)
data = (ROOT / 'research/tools/gecko-canvas' / name).read_bytes()
if hashlib.sha256(data).hexdigest() != entry['sha256']:
    raise ValueError('Pinned Gecko source hash mismatch')
original = data.decode('utf-8')
modified = original

def replace_once(before, after):
    global modified
    if modified.count(before) != 1:
        raise ValueError('Source context missing or ambiguous: ' + before[:80])
    modified = modified.replace(before, after, 1)

replace_once('#include "CanvasRenderingContext2D.h"',
             '#include "CanvasRenderingContext2D.h"\n#include "OrbitCanvasConfig.hpp"')
replace_once('''  if (ret) {
    nsRFPService::PotentiallyDumpImage(''', '''  if (ret) {
    if (orbit::canvas::OffsetEnabled() &&
        (aExtractionBehavior == CanvasUtils::ImageExtraction::Unrestricted ||
         aExtractionBehavior == CanvasUtils::ImageExtraction::EfficientRandomize)) {
      const size_t width = out_imageSize->width;
      const size_t height = out_imageSize->height;
      CheckedInt<size_t> length = CheckedInt<size_t>(width) * height * 4;
      if (!length.isValid() ||
          !orbit::canvas::OffsetCopiedPixels(ret.get(), length.value(), width,
                                            height, width * 4)) {
        return nullptr;
      }
    }
    nsRFPService::PotentiallyDumpImage(''')
replace_once('''  if (extractionBehavior == CanvasUtils::ImageExtraction::Randomize) {
    if (readback) {
      readback = CreateDataSourceSurfaceByCloning(readback);
    }
  }

  DataSourceSurface::MappedSurface rawData;
  if (!readback || !readback->Map(DataSourceSurface::READ, &rawData)) {''', '''  const bool orbitOffset = orbit::canvas::OffsetEnabled() &&
      (extractionBehavior == CanvasUtils::ImageExtraction::Unrestricted ||
       extractionBehavior == CanvasUtils::ImageExtraction::EfficientRandomize);
  if (orbitOffset ||
      extractionBehavior == CanvasUtils::ImageExtraction::Randomize) {
    if (readback) {
      readback = CreateDataSourceSurfaceByCloning(readback);
    }
  }

  DataSourceSurface::MappedSurface rawData;
  const auto mapType = orbitOffset ? DataSourceSurface::READ_WRITE
                                  : DataSourceSurface::READ;
  if (!readback || !readback->Map(mapType, &rawData)) {''')
replace_once('''  do {
    uint8_t* randomData;
    const IntSize size = readback->GetSize();''', '''  if (orbitOffset) {
    const IntSize size = readback->GetSize();
    CheckedInt<size_t> length = CheckedInt<size_t>(rawData.mStride) * size.height;
    if (rawData.mStride <= 0 || !length.isValid() ||
        !orbit::canvas::OffsetCopiedPixels(rawData.mData, length.value(),
                                          size.width, size.height,
                                          rawData.mStride)) {
      readback->Unmap();
      return NS_ERROR_FAILURE;
    }
  }

  do {
    uint8_t* randomData;
    const IntSize size = readback->GetSize();''')

patch = ''.join(difflib.unified_diff(original.splitlines(True), modified.splitlines(True),
                                     fromfile='a/' + name, tofile='b/' + name))

# Async encoding treats a null input as a request for a blank canvas. An
# enabled 2D transform failure must instead propagate to the calling API.
helper_name = 'dom/canvas/CanvasRenderingContextHelper.cpp'
helper_entry = next(f for f in manifest['files'] if f['path'] == helper_name)
helper_data = (ROOT / 'research/tools/gecko-canvas' / helper_name).read_bytes()
if hashlib.sha256(helper_data).hexdigest() != helper_entry['sha256']:
    raise ValueError('Pinned Canvas helper source hash mismatch')
helper_original = helper_data.decode('utf-8')
helper_modified = helper_original.replace(
    '#include "CanvasRenderingContextHelper.h"',
    '#include "CanvasRenderingContextHelper.h"\n#include "OrbitCanvasConfig.hpp"', 1)
before = '''  RefPtr<EncodeCompleteCallback> callback = aCallback;

  aRv = ImageEncoder::ExtractDataAsync('''
after = '''  if (!imageBuffer && mCurrentContext &&
      (mCurrentContextType == CanvasContextType::Canvas2D ||
       mCurrentContextType == CanvasContextType::OffscreenCanvas2D) &&
      orbit::canvas::OffsetEnabled() &&
      (aExtractionBehavior == CanvasUtils::ImageExtraction::Unrestricted ||
       aExtractionBehavior == CanvasUtils::ImageExtraction::EfficientRandomize)) {
    aRv.Throw(NS_ERROR_FAILURE);
    return;
  }
  RefPtr<EncodeCompleteCallback> callback = aCallback;

  aRv = ImageEncoder::ExtractDataAsync('''
if helper_modified.count(before) != 1:
    raise ValueError('Async helper context missing or ambiguous')
helper_modified = helper_modified.replace(before, after, 1)
patch += ''.join(difflib.unified_diff(helper_original.splitlines(True), helper_modified.splitlines(True),
                                    fromfile='a/' + helper_name, tofile='b/' + helper_name))
for header in ('PixelOffset.h', 'OrbitCanvasConfig.hpp'):
    content = (ROOT / 'native/canvas' / header).read_text()
    patch += ''.join(difflib.unified_diff([], content.splitlines(True),
                                         fromfile='/dev/null', tofile='b/camoucfg/' + header))
output = ROOT / 'native/canvas/orbit-gecko-2d.patch'
output.write_text(patch, encoding='utf-8', newline='\n')
print(json.dumps(dict(patch=str(output), inputSha256=entry['sha256'],
                      patchSha256=hashlib.sha256(patch.encode()).hexdigest(),
                      status='Experimental 2D hooks; not a compiled engine or complete export coverage')))
