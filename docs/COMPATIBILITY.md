# FreeGate Compatibility Matrix

FreeGate 1.0.23 is a pure Node.js application with a bundled Node.js 16.20.2 runtime. It has no Electron dependency and no desktop window.

## Windows

| OS | Architecture | Runtime | Evidence/status |
| --- | --- | --- | --- |
| Windows 7 SP1 | x64 | Bundled Node 16.20.2 (Windows x64) | Builds and targets Windows x64; native execution on Windows 7/8/8.1/10/11 hardware has not been smoke-tested here |
| Windows 8 / 8.1 | x64 | Bundled Node 16.20.2 (Windows x64) | Same as above |
| Windows 10 / 11 | x64 | Bundled Node 16.20.2 (Windows x64) | Windows artifacts are built from the same source; earlier builds were smoke-tested under Wine 9.0. Native Windows execution of this release should be smoke-tested on real hardware |

Windows artifacts are unsigned; SmartScreen may show a warning. Windows ARM64 and 32-bit Windows are not supported by the single x64 build.

## Linux

| Distribution | Architecture | Runtime | Evidence/status |
| --- | --- | --- | --- |
| Ubuntu 18.04 LTS | x64 | Bundled Node 16.20.2 (GLIBC 2.17) | Package built and inspected: runtime needs GLIBC ≤ 2.17; native run on 18.04 not done here |
| Ubuntu 20.04 / 22.04 | x64 | Bundled Node 16.20.2 (GLIBC 2.17) | GLIBC baseline covered; native run not done here |
| Ubuntu 24.04 LTS | x64 | Bundled Node 16.20.2 (GLIBC 2.17) | Host release; package installed and daemon/panel/proxy verified on this host |
| Ubuntu 26.04+ / Debian 10+ | x64 | Bundled Node 16.20.2 (GLIBC 2.17) | Expected by GLIBC baseline; not individually certified |

Linux ARM64 is not supported by this x64 release.

Linux prerequisites: 64-bit x86-64 with GLIBC 2.17 or newer, and a browser to open the local web panel. Outbound HTTPS (443) to providers, `api.github.com`, `s3.amazonaws.com` (official Psiphon server list) and Vercel (only if you deploy or use relays) is required. No external Node.js, Python, or Electron installation is required. Psiphon additionally requires the optional Psiphon client binary, which can be installed from Prerequisites.

## Artifacts

- `FreeGate-<version>-linux-amd64.deb` — single Debian package with bundled runtime.
- `FreeGate-<version>-win-x64-setup.exe` — per-user NSIS installer with bundled runtime.
- `FreeGate-<version>-win-x64-portable.exe` — portable self-extracting launcher with bundled runtime.

## Security notes

The server and panel listen only on `127.0.0.1`. Panel API calls require the local token; browser cross-origin requests are rejected by Origin checks and SameSite cookies; non-local Host headers are rejected. Account tokens and local tokens are masked in panel responses and redacted from logs. The panel is served over plain localhost HTTP by design.
