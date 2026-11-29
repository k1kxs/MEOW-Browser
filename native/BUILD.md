# Reproducing the Orbit 0.5 engine

The managed runtime is a Windows x64 cross-build of Firefox 158.0.1 with
Camoufox and two independently authored Orbit patches. It is separate from
the optional official Camoufox runtime. The application manifest pins the
distributed archive and the tested xul.dll.

Base build system: Camoufox commit
`c3ad3bf2c3c6e93225aa6587246c8b70f9314664`, public tag
`v158.0.1-beta.41`, internal `browser/upstream.sh` release `beta.34`.
Base source: https://github.com/daijro/camoufox/tree/c3ad3bf2c3c6e93225aa6587246c8b70f9314664

Firefox source:
https://archive.mozilla.org/pub/firefox/releases/158.0.1/source/firefox-158.0.1.source.tar.xz

SHA-512:
`a5cc16a63f4b43f01bc26e2feb12e54e5281aebdc81775cbc0e8d77dd5ceefa5055e78d2a6ad54895c397d414d1fac13d49ddf28099f534269a6a166dedafa5e`.

Apply the pinned build system's patches first, then
`canvas/orbit-gecko-2d.patch`, then `orbit-gecko-identity.patch`.
The patches contain the added headers and changes to covered Gecko files.
Merge `canvas/properties.json` and `identity-properties.json` into the
build's `lw/properties.json`. Orbit defaults are disabled unless configured.
Keep the original MPL-2.0 file headers and engine license notices.

The workspace's `scripts/` directory provides preparation and checked patch
application, toolchain bootstrap, compilation, packaging and probes. The
reference build used WSL Ubuntu-H6200, Python 3.12.16, Rust 1.90.0 and the
Mozilla bootstrap's Windows/MSVC toolchains. The dedicated cache is
`~/.cache/orbit-engine`; build scripts refuse unknown pre-existing trees.
Read the pinned upstream AGENTS.md and ci/tribal-rules.yml before modifying
its source. The upstream checkout itself remains unchanged.

After compilation run `scripts/package-engine.sh` in WSL. Packaging adds
the original font bundle, packaged locales and MSVC CRT redistribution.
Diagnostic staging uses `scripts/stage-built-engine.py` followed by
`scripts/unpack-built-engine.py` on Windows; it is not a release package.

On Windows, run both `scripts/probe-built-identity.cjs` and
`scripts/probe-built-canvas-matrix.cjs` with the staged `camoufox.exe` path.
Pass the standalone package and the probes' directory to
`python scripts/release-engine.py <archive.zip> <probe-directory>`.
The release step refuses a library that differs from the tested xul.dll.
Run managed persistence/network/UI and portable tests before distributing.

The original Camoufox/Firefox build is not claimed as Orbit's authorship.
No proprietary Octo source or binaries are included in this distribution.
