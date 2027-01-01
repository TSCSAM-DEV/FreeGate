<div align="center">

[![Telegram](https://img.shields.io/badge/TELEGRAM-@TSCSAM-2CA5E0?style=for-the-badge&logo=telegram&logoColor=white)](https://t.me/TSCSAM)
[![YouTube](https://img.shields.io/badge/YOUTUBE-@TSCSAM-FF0000?style=for-the-badge&logo=youtube&logoColor=white)](https://www.youtube.com/@TSCSAM)
[![Instagram](https://img.shields.io/badge/INSTAGRAM-@TSCSAM.DEV-E4405F?style=for-the-badge&logo=instagram&logoColor=white)](https://www.instagram.com/tscsam.dev)
[![Website](https://img.shields.io/badge/WEBSITE-DIGITKEY.ONLINE-0B7285?style=for-the-badge&logo=googlechrome&logoColor=white)](https://digitkey.online)

⭐ اگر این پروژه به کارتان آمد، با یک ستاره در گیت‌هاب و انتشار آن در حد توانتان از ما حمایت کنید. برای آموزش، پشتیبانی فارسی و اطلاع از نسخه‌های تازه، ما را در تلگرام و یوتیوب دنبال کنید.

</div>

---

# FreeGate

FreeGate is a local OpenAI-compatible proxy with an English web control panel and a built-in Proxy Network. It exposes one fixed model name and one local address to coding harnesses while the management panel runs in the user's browser at `http://127.0.0.1:5055/`.

- Fixed model: `deepseek-v4.1-flash`
- OpenAI-compatible endpoint: `http://127.0.0.1:5055/v1`
- Local web panel: `http://127.0.0.1:5055/`
- No external server, domain or hosted account is required
- Provider accounts, keys and sessions remain on the local machine
- Outbound traffic goes to configured AI providers, QwenWork sign-in and account-generation endpoints (plus temporary-email services only when you enable them), the official Psiphon server list and the Psiphon network when Psiphon is used, Vercel when you deploy or use a relay, custom proxies you configure, and the GitHub release API for update checks
- No telemetry, analytics or personal data is uploaded; provider accounts, tokens and Proxy Network settings stay on the local machine

## What's new in 1.0.23

Version 1.0.23 is the first public release after 1.0.0 and packages all work from 1.0.1 through 1.0.23 in one final build for Linux and Windows:

- **QwenWork provider and account tools** (1.0.1–1.0.17): OAuth multi-account provider, streaming and Anthropic conversion, per-model routing, read-only account tests that refresh quota/balance without spending credits, Manual Signup, layered Auto Generate Controller with pause/resume/stop/reset and restart-safe state, Email Setup with temp.tf/TempMail.lol/Cloudflare Mail Worker, real-browser signup with trusted mouse clicks, terms handling, automatic Aliyun CAPTCHA solving and positive-quota verification.
- **Proxy Network** (1.0.21–1.0.23): Overview, Psiphon, Relays and Proxies views in the sidebar; multi-region Psiphon tunnels with live exit verification (real exit IP, GeoIP country, latency, mismatch flag, per-tunnel Test, Test all), official Psiphon server-list bootstrap and refresh, Vercel relay deployment with encrypted optional token storage and plan check, custom HTTP/SOCKS5 proxies, a local relay bridge, and multi-source IP routing (Direct, Psiphon, Relays, Proxies) for QwenWork generation.
- **Relay and browser routing fixes** (1.0.23): Vercel edge caching can no longer poison the shared relay endpoint; upstream gzip/deflate/br bodies are decoded before forwarding so relayed HTML/JS/CSS is byte-identical to direct; browser interception is scoped to `qwenwork.ai` hosts with binary-safe bodies, multiple `Set-Cookie` headers, manual redirects, timeouts and fallback to direct; relay errors and HTTP status errors are logged.
- **Real tunnel verification** (1.0.23): Psiphon regions now progress through `connecting → verifying → verified` (or `failed` with the exact reason), verification probes go through each tunnel's own local SOCKS5 port, and only verified tunnels are offered to the generator and router.
- **Prerequisites, UI and reliability** (1.0.2–1.0.20): real cross-platform Prerequisites engine (browser, Node runtime, system helpers, optional Psiphon client), full English-only obsidian-style panel with Dark/Light/Auto themes, motion, About page, structured logs, usage telemetry, per-user daemon lock, WorkBuddy Windows persistence fixes and safer shutdown.

See `CHANGELOG.md` for the complete per-version list.

## Main features

- Pure Node.js local daemon serving the OpenAI-compatible API and the web panel from the same process on `127.0.0.1`.
- English panel with a global gateway sidebar and a separate provider workspace sidebar for Pool (Accounts, Models, Settings) and Generation tools (Manual Signup, Auto Generate, Email Setup).
- Dashboard with the local endpoint, token controls, model and context policy, live failover chain and session telemetry.
- Proxy Network with Direct, Psiphon, Vercel relay and custom proxy exits, preferred-exit and routing policy controls, real exit testing and multi-source IP routing for QwenWork generation.
- Providers grid with account management, routing controls and per-provider workspaces covering adding, removing, enabling, disabling, cooling down and testing accounts.
- Prerequisites view for checking bundled and optional dependencies and installing missing browser, system-helper and optional Psiphon client components individually or all at once on Windows and Linux.
- Structured logs view with filtering, pause, export and clear controls.
- Usage view with per-provider and per-account request counters, token usage and recent request history.
- Settings for theme, port, autostart, update checks and data folder.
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
- `src/sybil.js` holds Sybil quota and cooldown helpers; Sybil uses the generic API-key adapter.
- `src/qwenwork.js`, `src/qwenwork-generator.js` and `src/mini-ws.js` implement QwenWork OAuth, model protocol translation, account generation and the local Chrome DevTools client.
- `src/network/` implements the Proxy Network: `socks.js` (minimal SOCKS5 dialing and exit/GeoIP probes), `psiphon.js` (isolated multi-region `psiphon-tunnel-core` children, official server-list bootstrap, real verification), `relays.js` (relay contract, Vercel deploy adapter, `relayFetch`), `proxy-bridge.js` (local HTTP relay bridge with a clear CONNECT diagnostic), `browser-relay.js` (CDP Fetch interception for browser generation), `index.js` (config, encrypted optional token storage and routing actions).
- `src/prerequisites.js` detects the bundled runtime, browser and system helpers and installs missing supported components; `src/instance-lock.js` prevents duplicate daemons from racing over persistent provider state.
- `src/state.js`, `src/usage.js`, `src/update.js`, `src/autostart.js`, `src/serial.js`, `src/logger.js`, `src/utils.js`, `src/server-port.js`, `src/workbuddy-test-scope.js` and `src/child-watchdog.cjs` provide local storage, usage counters, GitHub updates, autostart, serial queues, logging and runtime helpers.
- `renderer/` contains the plain HTML/CSS/JS web panel: `index.html`, `login.html`, `app.js`, `i18n.js` and `style.css`.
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
| 4 | Sybil (temporary) | `deepseek-ai/DeepSeek-V4.1-Flash-1214` | 12 RPM; 2 concurrent; limited-time free window | API key, multi-account |
| 5 | QwenWork | `deepseek-flash`, `qwen3.8-flash`, `glm-5.3`, `gpt-6.1-sol` | QwenWork account quota and credits | OAuth, multi-account; supervised account generator |

### WorkBuddy

WorkBuddy accounts sign in through the browser login flow handled by the vendored proxy. Each account supports two separate live tests:

- **Test without credits** probes `deepseek-v4.1-flash` in free mode and does not spend credits.
- **Test with credits** probes `deepseek-v4.1-flash-sg` in credit mode and can spend the account's credits.

Other WorkBuddy accounts are isolated while a per-account test runs and are restored immediately afterward. A successful test clears a stale restriction/cooldown mark in the vendored store. If the service rejects an account with `11140` (restricted due to unusual activity), the panel labels the account **Restricted** and reports **Restricted by service** with the concise provider message; the account can be retried after the restriction is lifted or after using the account Reset action.

### Sybil

Sybil uses an OpenAI-compatible API key from your Sybil Hub account. Sign in at `https://sybil.com`, open `https://sybil.com/keys`, create a key, then paste it into the FreeGate panel under Sybil. FreeGate sends requests as `Bearer <key>` to `https://api.hub.sybil.com/v1/chat/completions` with the `deepseek-ai/DeepSeek-V4.1-Flash-1214` model. Keys are stored only in this machine's `state.json` with `0600` permissions. A shared network daily token cap and a new-account API hold can still apply; the cooldown and unlock time are shown in the panel. Free access is offered for a limited window; 12 RPM and 2 concurrent requests per account.

### QwenWork

Add an existing QwenWork account with browser sign-in, then manage the pool from the dedicated QwenWork workspace. The workspace includes Manual Signup, an Auto Generate Controller and Email Setup.

- Manual Signup: batch size 1–20, concurrency 1–5, per-account timeout, email source, optional auto-generated credentials or a manual email/password, direct or pinned-proxy network source, and stop-all-workers control.
- Auto Generate Controller: goal mode (reach target account count) or fixed attempt budget, target/attempt ceilings, concurrency 1–5, per-slot cooldown, consecutive-failure auto-pause, timeout, email source and IP source. Start, Pause, Resume, Stop and Reset controls keep recoverable controller state across restarts; completed/active/failed counters, progress, recent attempts and job logs update live in the panel.
- Email Setup: default source plus temp.tf pools (outlook, hotmail, gmail, high.edu.pl), TempMail.lol API v3 key, and Cloudflare Mail Worker inbox URL, shared secret and multiple catch-all domains with rotation or per-domain selection. Secrets are stored locally with `0600` permissions and are never returned in panel state or logs; temp.tf needs no key.
- Supported email sources: temp.tf, TempMail.lol API v3, Cloudflare Mail Worker, and manual email for single-account manual runs.

Chrome, Chromium or Edge must be installed for browser sign-in and generation. The browser remains available for manual CAPTCHA solving. With positive-quota verification enabled, generated accounts are stored only after QwenWork reports a positive remaining quota; zero or unverified accounts are rejected. Account tests are read-only and refresh quota, balance and model catalog without sending a chat request; zero-credit accounts are reported as limited with insufficient balance. Provider requests use the QwenWork account session, and account failover moves away from exhausted balances. Each QwenWork catalog model is also listed by `GET /v1/models` and can be selected directly through `POST /v1/chat/completions` by model id, display name, alias or `qwenwork/<id>` without changing the global fixed-model fallback chain.

## Proxy Network

Open **Proxy Network** in the sidebar to manage exits used by the QwenWork generator and the local routing layer. The four views are:

- **Overview**: choose the preferred exit, review the routing policy (fallback order, retry on burned exits, health timeout) and inspect every configured exit with its type, status, last test IP and latency. Each exit can be tested, enabled/disabled, selected or deleted.
- **Psiphon**: select one or more countries and click **Connect**. Each region runs an isolated `psiphon-tunnel-core` child process bound to its own loopback SOCKS5 port; system proxy and VPN settings are never touched. Regions move through `Connecting`, `Verifying`, `Verified`, `Failed` or `Error`. A region becomes `Verified` only after a live HTTPS probe through that tunnel's own SOCKS5 port returns the real exit IP, GeoIP country and latency; a country mismatch is flagged. Only verified tunnels are offered to the generator and router. Use **Test** on a tunnel, **Test all**, **Update servers** to refresh the official server list, and **Disconnect** to stop a region or all regions. The optional Psiphon client binary is installed from **Prerequisites** (downloaded from the official Psiphon binary repository).
- **Relays**: deploy a Vercel relay per region with **Deploy Vercel Relay** (paste a Vercel API token, optionally Check my plan and optionally Remember token, choose one or more regions and runtime, then deploy sequentially). Each region becomes its own Vercel project pinned to that region and receives its own relay token. You can also add an already deployed relay URL manually, run **Test** (exit IP and latency), enable/disable or delete a relay. When Remember is selected, the Vercel API token is stored locally encrypted with AES-256-GCM in the data folder and is never returned by the panel; otherwise it is used only for the current request. The local relay bridge forwards HTTP(S) requests through a relay; serverless relays cannot tunnel raw CONNECT/WebSocket, so the bridge answers CONNECT with an explicit diagnostic — use Psiphon or a SOCKS/HTTP proxy for those destinations. Relayed responses are never edge-cached, upstream compression is decoded before forwarding, redirects keep their exact `Location`, multiple `Set-Cookie` headers are preserved and every request carries a cache-busting query.
- **Proxies**: add HTTP, HTTPS or SOCKS5 proxies, test their exit IP and latency, enable, delete or select them as an exit.

In the QwenWork Manual Signup and Auto Generate views, a multi-source IP pill bar lets you select any combination of **Direct IP**, **Psiphon**, **Vercel Relays** and **Custom Proxies** (with live counts). Slots rotate across the selected sources, each attempt records its exit type, label and IP in Recent attempts and the job log, and failing exits are marked for cooldown. When a Vercel relay is selected for a browser generation attempt, FreeGate attaches CDP Fetch interception to the browser and routes only `qwenwork.ai` and its subdomains through the relay; third-party CDN, captcha, font, loopback and non-HTTP traffic pass directly. WebSocket upgrades are not intercepted.

## Web panel

- Dashboard: local base URL, masked local token with copy/regenerate/show controls, fixed model, context policy, failover chain and session telemetry.
- Providers: provider cards open a dedicated workspace with its own sidebar, Pool pages (Accounts, Models, Settings), routing summary and provider enable/disable controls; QwenWork adds Generation pages for Manual Signup, Auto Generate and Email Setup.
- Proxy Network: Overview, Psiphon, Relays and Proxies views with live status, exit IP, country and latency telemetry, per-tunnel Test and Test all, relay deployment modal, proxy testing and multi-source IP routing controls.
- Prerequisites: readiness cards for the bundled runtime, browser and system helpers, plus an optional Psiphon client download and a streaming installation console.
- Logs: structured in-app log ring with search, level/provider filters, export and clear.
- Usage: local counters for requests, successes, failures, fallbacks, tokens and recent request history.
- Settings: theme selection, local port, autostart, update check and data folder access.
- About: version, project description and social links.
- Login page: if the browser has no local session cookie, the panel asks for the local token shown on the dashboard or stored in `state.json`.

The panel polls state periodically and only re-renders sections whose data changed. Account tests for one provider run serially; each account has its own result output and repeated clicks for the same test join the in-flight request. A stale snapshot from an older request never overwrites newer panel state.

## Runtime data and security

Mutable data lives in `~/.config/freegate` on Linux and `%APPDATA%\freegate` on Windows:

- `state.json` — local settings, local panel token, provider accounts and caches
- `usage.json` — local usage counters
- `qwenwork-generator.json` — QwenWork generator defaults, Email Setup secrets, and recoverable controller state
- `network/config.json` — Proxy Network exits, preferred exit, routing policy, Psiphon options, relay records and relay tokens (and the encrypted Vercel token only if Remember was selected)
- `network/secret.key` — local key for the optional encrypted token (mode `0600`)
- `network/psiphon/` — per-region tunnel configs, tunnel datastore and the downloaded official `server-list.dat`
- `runtime/` — WorkBuddy runtime store and temporary recovery files

These files are never part of the source repository or release archives. Reinstalling or upgrading FreeGate keeps them, and uninstalling the application does not delete the data directory.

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
- Linux removal: `sudo apt remove freegate` or `purge` removes the package, launcher, desktop entry, icon and autostart entry while keeping user data in `~/.config/freegate` (including Proxy Network settings and Psiphon configs).
- Windows removal: the uninstaller removes shortcuts, the logon registry value and the install folder while keeping user data in `%APPDATA%\freegate`.

## Updates

FreeGate checks the latest GitHub release at startup and every three hours while the local daemon is running. When a newer version is available, the sidebar update card links to the release page.

## Social

- Telegram: https://t.me/tscsam
- YouTube: https://www.youtube.com/@TSCSAM
- GitHub: https://github.com/TSCSAM-DEV
- Instagram: https://www.instagram.com/tscsam.dev
- Website: https://digitkey.online
