# Third-party notices for MEOW Browser 0.6.1

The original MEOW Browser application code is licensed under AGPL-3.0-only. Upstream code, font files and artwork attributed below retain their respective terms. The release includes a Windows x64 desktop application and a bundled Chromium profile browser. [Application license](LICENSE)

## Profile Chromium

The bundled browser is built from Chromium 157.0.8103.51, commit `653674df293788cf4932c40d914e9e15b41a2d31`, with nine local patches. Its archive preserves the Chromium BSD-3-Clause license as `CHROMIUM-LICENSE.txt`. Download **Chromium-157.0.8103.51-NOTICES.html** alongside the installer for the notices and license texts of Chromium's third-party components. The bundled profile-engine ZIP's SHA-256 is `7254f29fc466fc0724c074f99dbb7eb1138fc57ff4f753f65a0116784ac527e9`. [Download the profile-engine notices](https://github.com/k1kxs/MEOW-Browser/releases/download/v0.6.1/Chromium-157.0.8103.51-NOTICES.html) · [Chromium license at this revision](https://chromium.googlesource.com/chromium/src/+/653674df293788cf4932c40d914e9e15b41a2d31/LICENSE)

Use the source archive beside the installer for the application, native patches and patch tool. A complete Chromium checkout uses the upstream commit and its pinned DEPS. This includes the Chromium fork of FFmpeg, whose credits identify LGPL-2.1-or-later and additional file-specific terms. The native build instructions cover obtaining, patching and rebuilding the engine with its libraries. [Build instructions and source locations](native/chromium/README.md) · [Exact FFmpeg source and credits](https://chromium.googlesource.com/chromium/third_party/ffmpeg/+/5c85ff666b3434d9323b83437f910ad8431ab7c9/CREDITS.chromium)

## Electron and JavaScript packages

Electron 45.3.3 is MIT-licensed and includes Chromium, Node.js and other components with separate licenses. `LICENSE.electron.txt` and `LICENSES.chromium.html` are installed next to `MEOW Browser.exe`. The release tag supplies the Electron source and its dependency pins. [Electron 45.3.3](https://github.com/electron/electron/tree/v45.3.3)

The application uses these npm packages in its runtime. The source archive includes `package-lock.json` with versions, registry locations and integrity hashes. The downloadable notices also collect licenses for the JavaScript runtime packages and native module dependencies. Packaged dependency notices are under `node_modules` inside `resources/app.asar`.

| Component | License and source |
| --- | --- |
| Camoufox launcher 0.5.9 | MIT. Its bundled `THIRD_PARTY_NOTICES.md` covers the NumPy-derived code. [Launcher distribution](https://registry.npmjs.org/camoufox/-/camoufox-0.5.9.tgz) |
| UAParser.js 2.0.10, imported by Camoufox | AGPL-3.0-or-later. The source at the published package revision includes the unminified parser and notices. [Exact source](https://github.com/faisalman/ua-parser-js/tree/4121c59060c3f9b814f07978c361e44016028c74) |
| Playwright Core 1.62.0 | Apache-2.0. Includes `NOTICE` and `ThirdPartyNotices.txt`. [Exact source](https://github.com/microsoft/playwright/tree/e3950d9c140d007bd52853b45813c6274b24e36f) |
| fpgen-js 1.3.0 | Apache-2.0. See its `NOTICE` for port credits. [Exact source](https://github.com/JWriter20/fpgen-js/tree/27552e6d4cbb5ed87806c620f79ff6e182b5aa38) |
| proxy-chain 3.0.3 and https-proxy-agent 9.1.0 | Apache-2.0 and MIT, respectively. [proxy-chain distribution](https://registry.npmjs.org/proxy-chain/-/proxy-chain-3.0.3.tgz) · [https-proxy-agent distribution](https://registry.npmjs.org/https-proxy-agent/-/https-proxy-agent-9.1.0.tgz) |
| impit and impit-win32-x64-msvc 0.14.9 | Apache-2.0. The same upstream release provides the JavaScript and Windows native module. [License and source](https://github.com/apify/impit/blob/a900150bb4ce87829009c35d637e5b1f8115a443/LICENSE.md) |
| proxy-agent-negotiate 1.1.0 | MIT, Nathan Rajlich. The MIT license is included in the distribution under `node_modules/agent-base/LICENSE`. [Package at release tag](https://github.com/TooTallNate/proxy-agents/tree/b7e5f7ccce1a3ac5b339cc4c587974e8989cbc16/packages/negotiate) |
| language-subtag-registry 0.3.23 | CC0-1.0 for the JSON registry. [Exact source and dedication](https://github.com/mattcg/language-subtag-registry/tree/1e7d67e7f9646f47f0766a04b08522f7df59e932) |
| python-random 1.0.0 | PSF-2.0 and BSD-3-Clause. See the package's `NOTICE` and license. [Distribution](https://registry.npmjs.org/python-random/-/python-random-1.0.0.tgz) |

The remaining runtime packages include MIT-licensed dependencies, BSD-3-Clause `tiny-lru`, 0BSD `tslib`, BlueOak-1.0.0 `sax` and ISC `yaml`. Their package directories contain the corresponding license files. [Runtime dependency versions and package integrity](package-lock.json)

## Interface assets

- Manrope is distributed under the SIL Open Font License 1.1. [Bundled license](assets/MANROPE-LICENSE)
- The Phosphor icons are distributed under the MIT License. [Bundled license](assets/PHOSPHOR-LICENSE)

## Optional Gecko engines

The Windows 0.6.1 setup contains the JavaScript Camoufox launcher. Profiles that use Gecko can use a separate Camoufox runtime from the project release `v158.0.1-beta.41`, built on Firefox 158.0.1. Camoufox and Firefox contain MPL-2.0-covered code and additional components with their own notices. [Upstream release](https://github.com/daijro/camoufox/releases/tag/v158.0.1-beta.41) · [Upstream source](https://github.com/daijro/camoufox/tree/c3ad3bf2c3c6e93225aa6587246c8b70f9314664) · [Mozilla Public License 2.0](https://www.mozilla.org/MPL/2.0/)

The optional managed Gecko engine is identified as `orbit-0.5.0`. The modified MPL-covered files are supplied as patches against the revision above, with the engine manifest recording their digests. [Canvas patch](native/canvas/orbit-gecko-2d.patch) · [Identity patch](native/orbit-gecko-identity.patch) · [Gecko manifest](orbit-engine-manifest.json)
