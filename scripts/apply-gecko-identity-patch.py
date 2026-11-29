"""Apply only the additional Orbit identity patch to the prepared build tree."""
import hashlib
import json
import pathlib
import subprocess

ROOT = pathlib.Path(__file__).resolve().parents[1]
tree = pathlib.Path.home() / '.cache/orbit-engine/camoufox/browser/camoufox-158.0.1-beta.34'
journal_path = tree / '.orbit-patches.json'
state = json.loads(journal_path.read_text())
if state.get('commit') != 'c3ad3bf2c3c6e93225aa6587246c8b70f9314664' or not state.get('prepared'):
    raise ValueError('Expected pinned prepared build tree')
patch = ROOT / 'native/orbit-gecko-identity.patch'
key = 'orbit/' + patch.name
digest = hashlib.sha256(patch.read_bytes()).hexdigest()
if key in state['applied']:
    raise ValueError('Identity patch already applied; refusing to change existing work')
expected = json.loads((ROOT / 'research/octo/identity-patch-preparation.json').read_text())
if expected['patchSha256'] != digest:
    raise ValueError('Patch hash mismatch')
for name, sha256 in expected['inputHashes'].items():
    if hashlib.sha256((tree / name).read_bytes()).hexdigest() != sha256:
        raise ValueError('Native source changed before application: ' + name)
properties = tree / 'lw/properties.json'
entries = json.loads(properties.read_text())
by_name = {entry['property']: entry for entry in entries}
for entry in json.loads((ROOT / 'native/identity-properties.json').read_text()):
    if entry['property'] in by_name and by_name[entry['property']] != entry:
        raise ValueError('Conflicting property: ' + entry['property'])
    if entry['property'] not in by_name:
        entries.append(entry)
subprocess.run(['patch', '--batch', '--forward', '--dry-run', '-p1', '-i', str(patch)],
               cwd=tree, check=True)
subprocess.run(['patch', '--batch', '--forward', '-p1', '-i', str(patch)], cwd=tree, check=True)
properties.write_text(json.dumps(entries, indent=2) + '\n')
state['applied'][key] = digest
state['requiresRebuild'] = True
journal_path.write_text(json.dumps(state, indent=2))
print(json.dumps(dict(applied=key, requiresRebuild=True)))
