<div align="center">

[![Telegram](https://img.shields.io/badge/TELEGRAM-@TSCSAM-2CA5E0?style=for-the-badge&logo=telegram&logoColor=white)](https://t.me/TSCSAM)
[![YouTube](https://img.shields.io/badge/YOUTUBE-@TSCSAM-FF0000?style=for-the-badge&logo=youtube&logoColor=white)](https://www.youtube.com/@TSCSAM)
[![Instagram](https://img.shields.io/badge/INSTAGRAM-@TSCSAM.DEV-E4405F?style=for-the-badge&logo=instagram&logoColor=white)](https://www.instagram.com/tscsam.dev)
[![Website](https://img.shields.io/badge/WEBSITE-DIGITKEY.ONLINE-0B7285?style=for-the-badge&logo=googlechrome&logoColor=white)](https://digitkey.online)

⭐ اگر این پروژه به کارتان آمد، با یک ستاره در گیت‌هاب و انتشار آن در حد توانتان از ما حمایت کنید. برای آموزش، پشتیبانی فارسی و اطلاع از نسخه‌های تازه، ما را در تلگرام و یوتیوب دنبال کنید.

</div>

---

# FreeGate

FreeGate is a local OpenAI-compatible proxy with a bilingual web control panel. It exposes one fixed model name and one local address to coding harnesses while the management panel runs in the user's browser at `http://127.0.0.1:5055/`.

- Fixed model: `deepseek-v4.1-flash`
- OpenAI-compatible endpoint: `http://127.0.0.1:5055/v1`
- Local web panel: `http://127.0.0.1:5055/`
- No external server, domain or hosted account is required
- Provider accounts, keys and sessions remain on the local machine
- The only outbound traffic is to the configured AI providers and to the GitHub release API for update checks

## Main features

- Pure Node.js local daemon serving the OpenAI-compatible API and the web panel from the same process on `127.0.0.1`.
- Bilingual panel: English is the default LTR layout; Persian RTL can be selected in Settings and is persisted in `state.json`.
- Dashboard with the local endpoint, token controls, model and context policy, live failover chain and session telemetry.
- Providers view for adding, removing, enabling, disabling, cooling down and testing accounts.
- Structured logs view with filtering, pause, export and clear controls.
- Usage view with per-provider and per-account request counters, token usage and recent request history.
- Settings for language, theme, port, autostart, update checks and data folder.
- Local authentication using a per-machine token set as an HttpOnly cookie or passed with the local API header; cross-origin requests and non-local Host headers are rejected and secrets are masked in panel responses and redacted from logs.
- Sticky failover: the chosen provider and account are reused until a real error or limit causes a switch. There is no random or round-robin rotation.
- Bundled Node.js 16.20.2 runtime, per-user autostart and boot/login behavior, and a single self-contained Linux package plus Windows installer and portable executables.
- No Electron dependency, no desktop window process and no tray icon.

## Runtime architecture

- `src/entry.cjs` installs Node 16 compatibility shims from `src/fetch-compat.cjs` (`undici`) and loads `src/daemon.js`.
- `src/daemon.js` starts the local server, opens the panel in the default browser, handles autostart mode and supervises shutdown and restart.
- `src/server.js` serves the OpenAI-compatible endpoint, the panel actions and the provider runtime.
- `src/panel.js` serves the panel files and enforces local host, same-origin and token checks.
- `src/router.js` implements sticky provider and account failover, cooldowns, model translation and output limits.
- `src/accounts.js` provides shared multi-account storage, per-account rate pacing and single-account live tests.
- `src/providers.js` is the provider mapping table; editing it is the intended way to add or remove a provider.
- `src/adapters.js` translates requests and responses for WorkBuddy and API-key providers.
- `src/errors.js` classifies upstream errors, cooldowns and unlock times (including WorkBuddy `11140` restricted-service responses).
- `src/sybil.js`, `src/sybil-session.js` and `src/sybil-browser-session.js` implement Sybil browser-session authentication, session storage and SSE translation.
- `src/state.js`, `src/usage.js`, `src/update.js`, `src/autostart.js`, `src/serial.js`, `src/logger.js`, `src/utils.js`, `src/server-port.js`, `src/workbuddy-test-scope.js` and `src/child-watchdog.cjs` provide local storage, usage counters, GitHub updates, autostart, serial queues, logging and runtime helpers.
- `renderer/` contains the plain HTML/CSS/JS web panel: `index.html`, `login.html`, `sybil-login.html`, `app.js`, `i18n.js` and `style.css`.
- `vendor/workbuddy-proxy/` is the vendored WorkBuddy-compatible proxy. Its `src/` protocol code is kept untouched and is spawned as a child process using the same bundled Node runtime.
- `tests/core.test.mjs` contains the automated test suite.
- `scripts/` contains the Linux package builder, Windows installer and portable builder, runtime downloader/checker, release script and Linux launcher.

## Providers

`src/providers.js` is the single provider table. Each entry declares its model, optional ordered model chain, base URL, authentication mode, context and output ceilings, streaming and tool-calling capabilities, priority, cooldown and per-account pacing limits.

| Priority | Provider | Upstream model(s) | Limit | Account type |
| --- | --- | --- | --- | --- |
| 1 | WorkBuddy | `deepseek-v4.1-flash` (free) then `deepseek-v4.1-flash-sg` (credits) | WorkBuddy plan credits | Browser login, multi-account |
| 2 | MegaSeek | `deepseek-v4.1-flash` | 10 RPM; 100M tokens/day | API key, multi-account |
| 3 | 100milionseek | `deepseek-v4.1-flash-free` | 5 RPM; 100M tokens one-time at signup | API key, multi-account |
| 4 | Sybil (temporary) | `deepseek-ai/DeepSeek-V4.1-Flash-1214` | 12 RPM; 2 concurrent; temporary free window until 1 Jan 2027 | Signed-in browser session, multi-account |

### WorkBuddy

WorkBuddy accounts sign in through the browser login flow handled by the vendored proxy. Each account supports two separate live tests:

- **Test without credits** probes `deepseek-v4.1-flash` in free mode and does not spend credits.
- **Test with credits** probes `deepseek-v4.1-flash-sg` in credit mode and can spend the account's credits.

Other WorkBuddy accounts are isolated while a per-account test runs and are restored immediately afterward. A successful test clears a stale restriction/cooldown mark in the vendored store. If the service rejects an account with `11140` (restricted due to unusual activity), the panel labels the account **Restricted** and reports **Restricted by service** with the concise provider message; the account can be retried after the restriction is lifted or after using the account Reset action.

### Sybil

Sybil uses the signed-in web-chat browser session instead of an API key. After signing in at `https://sybil.com` in Chrome, Chromium, Brave, Edge or Firefox, the panel reads the `__Host-sybilx-session` cookie from the local browser profile, validates it at `https://sybil.com/api/account/me`, and stores it per account in `sybil-session.json` with `0600` permissions. Each request mints a short-lived grant from `https://sybil.com/api/inference/session` and calls `https://api.hub.sybil.com/hub/chat/completions` with `X-Session-ID`, so no Hub API key is created or used. Chromium cookies are decrypted with the OS-held key (libsecret on Linux, Keychain on macOS, DPAPI on Windows). If the browser is not signed in, FreeGate opens a local waiting page that launches `sybil.com/sign-in` and automatically imports the session after login. Closing the waiting page or the Sybil tab cancels the wait. A manual session-cookie dialog is shown only if opening that waiting page fails. A shared network daily token cap can still apply and is shown as a daily quota with its unlock time. The web-only tools `calculator`, `run_js` and `read_url` are not exposed.

An adapter in `src/adapters.js` translates FreeGate's request and response shape to each provider's current interface. The upstream protocol logic of the vendored WorkBuddy adapter is untouched.

## Web panel

- Dashboard: local base URL, masked local token with copy/regenerate/show controls, fixed model, context policy, failover chain and session telemetry.
- Providers: account tables with add/delete/enable controls, per-account test buttons, rate pacing, credits and concise last-error messages.
- Logs: structured in-app log ring with search, level/provider filters, export and clear.
- Usage: local counters for requests, successes, failures, fallbacks, tokens and recent request history.
- Settings: English/Persian language selection, theme selection, local port, autostart, update check and data folder access.
- About: version, project description and social links.
- Login page: if the browser has no local session cookie, the panel asks for the local token shown on the dashboard or stored in `state.json`.

The panel polls state periodically and only re-renders sections whose data changed. Account tests for one provider run serially; each account has its own result output and repeated clicks for the same test join the in-flight request. A stale snapshot from an older request never overwrites newer panel state.

## Runtime data and security

Mutable data lives in `~/.config/freegate` on Linux and `%APPDATA%\freegate` on Windows:

- `state.json` — local settings, local panel token, provider accounts and caches
- `usage.json` — local usage counters
- `sybil-session.json` — per-account Sybil browser sessions with `0600` permissions
- `runtime/` — WorkBuddy runtime store and temporary recovery files

Nothing is written under `/opt/freegate` or `Program Files` except the installed application files. The local server binds only to `127.0.0.1`. Panel actions require the local token, reject cross-origin requests and non-local Host headers, and mask account tokens and local tokens in panel responses. Logs are redacted for known secrets. Provider traffic uses outbound HTTPS only.

## Build and package

Prerequisites on the build host:

- Node.js and npm
- `curl`, `tar`, `unzip`, `dpkg-deb` and `objdump` on Linux
- The cached NSIS compiler and stubs for Windows installer builds (used by `scripts/build-windows.mjs`)
- Cached Node.js runtime archives under `~/.cache/freegate-node/` (downloaded by `scripts/build-runtime.mjs` if missing)

Commands:

```bash
npm install
npm test
npm run release
```

Individual steps:

- `npm run build:linux` builds `dist/FreeGate-<version>-linux-amd64.deb`
- `npm run check:linux-compat` verifies the `.deb` content and the bundled Node runtime's GLIBC 2.17 baseline
- `npm run build:win` builds `dist/FreeGate-<version>-win-x64-setup.exe` and `dist/FreeGate-<version>-win-x64-portable.exe`
- `npm run release` runs tests, builds all three artifacts, checks the Linux package and writes `dist/FreeGate-<version>-SHA256SUMS.txt`

The only production dependency is `undici@5.28.5`, used as a fetch/Headers/Response polyfill on the bundled Node 16 runtime. See `docs/BUILD.md` for build details, `docs/COMPATIBILITY.md` for platform requirements, `docs/USER-GUIDE.md` for installation and daily use, and `CHANGELOG.md` for release notes.

## Release artifacts

- `dist/FreeGate-<version>-linux-amd64.deb` — self-contained Debian package with bundled Node 16 runtime, `/usr/bin/freegate` launcher, desktop entry and per-user autostart entry.
- `dist/FreeGate-<version>-win-x64-setup.exe` — per-user NSIS installer with bundled Windows x64 Node 16 runtime, Start Menu/Desktop shortcuts, per-user logon autostart and daemon launch.
- `dist/FreeGate-<version>-win-x64-portable.exe` — portable self-extracting launcher; runs without installation and writes nothing to the registry.
- `dist/FreeGate-<version>-SHA256SUMS.txt` — SHA-256 checksums for the three artifacts.

On Ubuntu 24.04 x64, the release is built with:

```bash
cd FreeGate
npm install
npm run release
```

## Autostart and uninstall

- Linux: the `.deb` installs `/etc/xdg/autostart/freegate.desktop`; the daemon starts at login only when autostart is enabled in the user's `state.json`. The Settings toggle also writes or removes `~/.config/autostart/freegate.desktop`.
- Windows: the installer registers `HKCU\Software\Microsoft\Windows\CurrentVersion\Run\FreeGate` pointing at the bundled `node.exe` and `src/entry.cjs --autostart-check`. The portable executable writes nothing to the registry and needs no administrator rights.
- Linux removal: `sudo apt remove freegate` or `purge` removes the package, launcher, desktop entry, icon and autostart entry while keeping user data in `~/.config/freegate`.
- Windows removal: the uninstaller removes shortcuts, the logon registry value and the install folder while keeping user data in `%APPDATA%\freegate`.

## Updates

FreeGate checks the latest GitHub release at startup and every three hours while the local daemon is running. When a newer version is available, the sidebar update card links to the release page.

## Social

- Telegram: https://t.me/tscsam
- YouTube: https://www.youtube.com/@TSCSAM
- GitHub: https://github.com/TSCSAM-DEV
- Instagram: https://www.instagram.com/tscsam.dev
- Website: https://digitkey.online
