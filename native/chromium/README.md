# Profile Chromium for MEOW Browser 0.6.1

The Windows x64 installer carries a separate profile browser built from Chromium 157.0.8103.51. Electron runs the MEOW desktop interface. The Chromium package, its 255 member hashes and the nine applied patch hashes are identified in [the release manifest](../../orbit-chromium-manifest.json).

## Obtaining the source

The upstream Git commit is `653674df293788cf4932c40d914e9e15b41a2d31`. Its dependency list pins V8, ANGLE, FFmpeg, ICU and other separately maintained components. For example, this release uses Chromium's FFmpeg fork at `5c85ff666b3434d9323b83437f910ad8431ab7c9`. [Chromium source](https://chromium.googlesource.com/chromium/src/+/653674df293788cf4932c40d914e9e15b41a2d31) · [Pinned DEPS](https://chromium.googlesource.com/chromium/src/+/653674df293788cf4932c40d914e9e15b41a2d31/DEPS) · [FFmpeg source](https://chromium.googlesource.com/chromium/third_party/ffmpeg/+/5c85ff666b3434d9323b83437f910ad8431ab7c9)

On Windows, install the Chromium build prerequisites and `depot_tools` from the instructions for that revision. In a separate empty directory, obtain a checkout and synchronize the exact dependencies before applying the MEOW changes. [Windows build instructions](https://chromium.googlesource.com/chromium/src/+/653674df293788cf4932c40d914e9e15b41a2d31/docs/windows_build_instructions.md)

```powershell
fetch --nohooks chromium
cd src
git checkout 653674df293788cf4932c40d914e9e15b41a2d31
gclient sync -D --revision src@653674df293788cf4932c40d914e9e15b41a2d31
```

From the MEOW source directory, run the patch tool against this clean, dedicated checkout. Replace the example path with your Chromium `src` directory. The tool checks the upstream commit and the hashes of the nine patches and applies them in release order.

```powershell
python scripts/apply-release-chromium-patches.py "C:\build\chromium\src" --check
python scripts/apply-release-chromium-patches.py "C:\build\chromium\src"
```

## Building the browser

Use the following GN configuration for the x64 release in `out/Orbit/args.gn` under Chromium `src`. Run `gn gen out/Orbit` and `autoninja -C out/Orbit chrome mini_installer_archive` from the same source tree.

```gn
is_debug = false
is_component_build = false
is_official_build = false
target_cpu = "x64"
symbol_level = 0
blink_symbol_level = 0
v8_symbol_level = 0
use_remoteexec = false
use_siso = false
use_thin_lto = false
chrome_pgo_phase = 0
```

Compiler, SDK and MIDL versions can change the resulting binary bytes. The Windows build used a toolchain-specific rebaseline of the generated updater and tracing type libraries. Chromium's build diagnostics identify the affected MIDL output and print the rebaseline command when a local SDK produces a different file.

## Credits

The profile engine includes the Chromium BSD license as `CHROMIUM-LICENSE.txt`. Download `Chromium-157.0.8103.51-NOTICES.html` beside the installer for the third-party credits. To generate the Chromium credits used in this document, run the following command from the matching synchronized Chromium `src` checkout. The release document also carries notices from the Windows build graph, supplemental component license files and the application dependencies.

```powershell
python tools/licenses/licenses.py credits --target-os=win chromium-checkout-credits.html
```

Electron's `LICENSE.electron.txt` and `LICENSES.chromium.html` accompany the installed desktop runtime. See the [application's third-party notices](../../THIRD_PARTY_NOTICES.md) for the remaining dependencies.
