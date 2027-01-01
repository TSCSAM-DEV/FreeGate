# Building FreeGate

FreeGate is a pure Node.js application with a bundled Node.js 16.20.2 runtime. There is no Electron dependency and no desktop shell. One codebase builds three artifacts.

## Prerequisites

- Node.js 26 and npm on the build host (for building and running the build scripts)
- `curl`, `tar`, `unzip`, `dpkg-deb`, `objdump` on the Linux build host
- The cached NSIS compiler from electron-builder (`~/.cache/electron-builder/nsis-3.0.4.1/.../linux/makensis`) for Windows installer/portable builds
- Node runtime binaries are downloaded and cached in `~/.cache/freegate-node/` by `scripts/build-runtime.mjs`

The only production npm dependency is `undici@5.28.5`, used as a fetch/Headers/Response polyfill on the bundled Node 16 runtime.

## Commands

```bash
cd FreeGate
npm install
npm test
npm run release
```

`npm run build:linux` creates the single `dist/FreeGate-<version>-linux-amd64.deb` with the bundled Node 16 runtime, launcher at `/usr/bin/freegate`, desktop entry, and `/etc/xdg/autostart/freegate.desktop`.

`npm run build:win` creates `dist/FreeGate-<version>-win-x64-setup.exe` (NSIS per-user installer) and `dist/FreeGate-<version>-win-x64-portable.exe` (portable self-extracting launcher), both bundling the Windows x64 Node 16 runtime.

`npm run check:linux-compat` verifies the built `.deb` contains the bundled runtime and application files and that the Node runtime requires no GLIBC symbol newer than 2.17 (Ubuntu 18.04+).

`npm run release` runs the tests, builds all artifacts, verifies them, and writes `dist/FreeGate-<version>-SHA256SUMS.txt`.

## Runtime architecture

- `src/entry.cjs` loads `src/fetch-compat.cjs` (Node 16 fetch/stream shims via `undici`) and imports `src/daemon.js`.
- `src/daemon.js` starts the single localhost server (`src/server.js`) that serves the OpenAI-compatible API at `/v1/*` and the panel at `/` and `/api/*`.
- `src/panel.js` handles panel HTTP requests: HttpOnly session cookie from the auto-opened URL, local-token authentication, same-origin and localhost Host checks, and redaction of tokens/secrets from panel responses.
- The panel is opened with the OS default browser: `xdg-open` on Linux/Ubuntu and `cmd /c start` on Windows.
- `vendor/workbuddy-proxy/src/` is spawned as a child process using the same bundled Node runtime; `src/child-watchdog.cjs` terminates it if the parent disappears.
- The bundled Node 16 runtime has a GLIBC 2.17 baseline and runs on Ubuntu 18.04 and newer.
- QwenWork's supervised signup requires a Chrome/Chromium/Edge executable. The Prerequisites panel checks it at runtime, installs Chrome through `winget` or Google's standalone installer on Windows, and uses the detected Linux package manager with `pkexec` for elevation. The generator resolves the browser path again when starting a job, so an install made from the panel is usable without restarting FreeGate. The optional Psiphon client is downloaded at runtime from the official Psiphon binary repository into the user's data folder, not into the install folder or release artifacts.
- `src/network/` is the Proxy Network subsystem; it stores configuration under the user's data folder (`network/config.json`, `network/psiphon/`, `network/secret.key`) and never writes into the install folder or source tree. The release artifacts contain only application files.
- Windows provider data is stored under `%APPDATA%\\freegate`; WorkBuddy's child process receives both `HOME` and `USERPROFILE` pointing to its persistent runtime subdirectory because Node on Windows uses `USERPROFILE` for `os.homedir()`. Existing WorkBuddy accounts are migrated from the legacy `%USERPROFILE%\\.workbuddy-proxy` store when the new runtime store is empty; the original file is retained. Linux data remains under `~/.config/freegate`.
- `src/instance-lock.js` uses an atomic per-user lock in the data directory to reject duplicate daemon launches and avoid multiple in-memory state copies writing the same provider configuration.

## Autostart and uninstall

- Ubuntu: the `.deb` installs `/etc/xdg/autostart/freegate.desktop` with `Exec=/opt/freegate/launch.sh --autostart-check`. The daemon exits immediately unless `autoStart` is true in the user's `state.json` (the panel Settings toggle updates this preference and also writes/removes `~/.config/autostart/freegate.desktop`).
- Windows: the installer writes `HKCU\Software\Microsoft\Windows\CurrentVersion\Run\FreeGate` pointing at the bundled `node.exe` and `src/entry.cjs --autostart-check`; the portable exe writes nothing to the registry and requires no admin rights.
- Removing the package (Linux `apt remove/purge` postrm, Windows uninstaller) removes the launcher, shortcuts, and autostart entries. User data in the config folder is preserved.

## Adding or removing a provider

Edit `src/providers.js` only. Add one object with `id`, `label`, `priority`, `model`, `baseUrl`, `auth`, `context`, `maxOutput`, `streaming`, `toolCalling`, and `cooldownMs`. A provider may also declare `models` as an ordered list of `{ id, free }` objects. If the provider needs a new authentication or transport mechanism, add a matching adapter in `src/adapters.js` and register it in `src/server.js`.
