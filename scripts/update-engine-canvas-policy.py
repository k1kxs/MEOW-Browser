"""Update only the measured extraction-policy guard in the prepared build."""
import hashlib
import json
import pathlib

ROOT = pathlib.Path(__file__).resolve().parents[1]
tree = pathlib.Path.home() / '.cache/orbit-engine/camoufox/browser/camoufox-158.0.1-beta.34'
previous = json.loads((ROOT / 'research/octo/build-preparation.json').read_text())
journal_path = tree / '.orbit-patches.json'
journal = json.loads(journal_path.read_text())
patch_key = 'orbit/orbit-gecko-2d.patch'
if journal['applied'][patch_key] != previous['patchHashes'][patch_key]:
    raise ValueError('Prepared patch state changed')
changes = {
    'dom/canvas/CanvasRenderingContext2D.cpp': [
        ('aExtractionBehavior == CanvasUtils::ImageExtraction::Unrestricted) {',
         '(aExtractionBehavior == CanvasUtils::ImageExtraction::Unrestricted ||\n         aExtractionBehavior == CanvasUtils::ImageExtraction::EfficientRandomize)) {'),
        ('extractionBehavior == CanvasUtils::ImageExtraction::Unrestricted;',
         '(extractionBehavior == CanvasUtils::ImageExtraction::Unrestricted ||\n       extractionBehavior == CanvasUtils::ImageExtraction::EfficientRandomize);')],
    'dom/canvas/CanvasRenderingContextHelper.cpp': [
        ('aExtractionBehavior == CanvasUtils::ImageExtraction::Unrestricted) {',
         '(aExtractionBehavior == CanvasUtils::ImageExtraction::Unrestricted ||\n       aExtractionBehavior == CanvasUtils::ImageExtraction::EfficientRandomize)) {')],
}
prepared = {}
for name, replacements in changes.items():
    data = (tree / name).read_bytes()
    expected = next(f['sha256'] for f in previous['files'] if f['path'] == name)
    if hashlib.sha256(data).hexdigest() != expected:
        raise ValueError('Source preimage changed: ' + name)
    text = data.decode()
    for before, after in replacements:
        if text.count(before) != 1:
            raise ValueError('Source context missing or ambiguous: ' + name)
        text = text.replace(before, after, 1)
    prepared[name] = text
for name, text in prepared.items():
    (tree / name).write_text(text)
journal['applied'][patch_key] = hashlib.sha256((ROOT / 'native/canvas/orbit-gecko-2d.patch').read_bytes()).hexdigest()
journal['requiresRebuild'] = True
journal_path.write_text(json.dumps(journal, indent=2))
print(json.dumps(dict(updated=list(prepared), requiresRebuild=True)))
