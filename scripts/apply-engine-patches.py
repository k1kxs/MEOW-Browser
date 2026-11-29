"""Prepare pinned Camoufox + Orbit patches in the dedicated WSL build tree.

Preserves a journal after each patch; never resets, cleans or deletes a tree.
"""
import hashlib
import json
import pathlib
import subprocess

ROOT = pathlib.Path(__file__).resolve().parents[1]
checkout = pathlib.Path.home() / '.cache/orbit-engine/camoufox'
browser = checkout / 'browser'
tree = browser / 'camoufox-158.0.1-beta.34'
commit = subprocess.check_output(['git', '-C', str(checkout), 'rev-parse', 'HEAD'], text=True).strip()
if commit != 'c3ad3bf2c3c6e93225aa6587246c8b70f9314664':
    raise ValueError('Unexpected Camoufox commit')
if not (tree / '.orbit-tree-copied').is_file():
    raise ValueError('Build tree copy is not complete')
journal = tree / '.orbit-patches.json'
state = json.loads(journal.read_text()) if journal.exists() else dict(commit=commit, applied={})
if state['commit'] != commit:
    raise ValueError('Patch journal commit mismatch')

def save():
    temporary = journal.with_suffix('.tmp')
    temporary.write_text(json.dumps(state, indent=2))
    temporary.replace(journal)

log_path = tree / '.orbit-patch.log'
with log_path.open('a') as log:
    def run(args):
        result = subprocess.run(args, cwd=tree, stdout=log, stderr=subprocess.STDOUT)
        log.flush()
        if result.returncode:
            raise RuntimeError(f'Command failed ({result.returncode}); inspect {log_path}')

    if not state.get('additionsCopied'):
        run(['bash', '../scripts/copy-additions.sh', '158.0.1', 'beta.34'])
        state['additionsCopied'] = True
        save()
    patches = sorted((browser / 'patches').rglob('*.patch'), key=lambda p: p.name)
    patches.append(ROOT / 'native/canvas/orbit-gecko-2d.patch')
    for patch in patches:
        key = str(patch.relative_to(browser)) if patch.is_relative_to(browser) else 'orbit/' + patch.name
        digest = hashlib.sha256(patch.read_bytes()).hexdigest()
        if key in state['applied']:
            if state['applied'][key] != digest:
                raise ValueError(f'Applied patch changed: {key}')
            continue
        print('Applying', key, flush=True)
        run(['patch', '--batch', '--forward', '--dry-run', '-p1', '-i', str(patch)])
        run(['patch', '--batch', '--forward', '-p1', '-i', str(patch)])
        state['applied'][key] = digest
        save()

properties = tree / 'lw/properties.json'
entries = json.loads(properties.read_text())
by_name = {entry['property']: entry for entry in entries}
for entry in json.loads((ROOT / 'native/canvas/properties.json').read_text()):
    if entry['property'] in by_name and by_name[entry['property']] != entry:
        raise ValueError('Conflicting engine property ' + entry['property'])
    if entry['property'] not in by_name:
        entries.append(entry)
properties.write_text(json.dumps(entries, indent=2) + '\n')
mozconfig = (browser / 'assets/base.mozconfig').read_text()
mozconfig += '\nac_add_options --target=x86_64-pc-windows-msvc\n'
mozconfig += (browser / 'assets/windows.mozconfig').read_text()
mozconfig += '\nmk_add_options MOZ_MAKE_FLAGS="-j4"\n'
(tree / 'mozconfig').write_text(mozconfig)
state.update(prepared=True, target='x86_64-pc-windows-msvc', jobs=4)
save()
print(json.dumps(dict(tree=str(tree), applied=len(state['applied']), prepared=True)))
