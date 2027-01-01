# FreeGate Quick User Guide

## System requirements

FreeGate bundles its own Node.js 16.20.2 runtime, so Node.js does not need to be installed.

- Windows 7 SP1 or newer (x64); the bundled runtime is a Windows x64 build
- Ubuntu 18.04 or newer (x64); bundled runtime requires GLIBC 2.17
- A desktop browser (Chrome, Firefox, Edge, etc.) to use the web panel
- Chrome, Chromium or Edge is optional for normal proxy use, but required for the QwenWork browser sign-in and account generator
- Outbound HTTPS (port 443) access to the AI providers and to the GitHub release API

There is no desktop application window and no tray icon. Everything is managed in a local web panel at `http://127.0.0.1:5055/` — the panel opens automatically in your default browser after install/launch.

## Install on Windows

Installer:

- `FreeGate-1.0.23-win-x64-setup.exe`

Run the installer (no admin required, per-user install). It creates Start Menu and Desktop shortcuts, registers FreeGate to start with Windows logon, starts the local daemon, and opens the web panel in your browser.

Portable:

- `FreeGate-1.0.23-win-x64-portable.exe`

Run it without installation; nothing is written to the Windows registry and no admin rights are required. It starts the daemon and opens the panel.

## Install on Linux

```bash
sudo apt install ./FreeGate-1.0.23-linux-amd64.deb
```

Then launch with:

```bash
freegate
```

The first launch opens the panel in your default browser. A per-user autostart entry (`/etc/xdg/autostart/freegate.desktop`) is installed but only starts the daemon when autostart is enabled in the panel Settings (the saved preference is preserved across upgrades).

## Prerequisites

Open the **Prerequisites** section in the panel to inspect the bundled runtime, system helpers and optional browser dependency. The runtime is shipped inside both platform builds and cannot be removed independently. A browser is needed only for QwenWork browser sign-in or account generation; all other providers and the local proxy can run without Chrome. The optional Psiphon client binary can also be installed from Prerequisites; it is required only when you use Proxy Network → Psiphon and is downloaded from the official Psiphon binary repository.

Use **Install** beside one missing item, or **Install all missing items**. On Windows, FreeGate uses `winget` when available and otherwise downloads Google's standalone Chrome installer. On Linux, it uses the detected package manager and requests administrator approval through the desktop authorization prompt. The browser check refreshes automatically after installation; if the browser was installed outside a standard location, restart FreeGate so the generator can discover it.

## Web panel

The panel is responsive for mobile, served at `http://127.0.0.1:5055/`, and is English-only. On first launch FreeGate opens `http://127.0.0.1:5055/?token=...`, which sets an HttpOnly session cookie and redirects to the fixed clean address. If you open the address later without a session, the login page asks for the local token (shown in the Dashboard or in `~/.config/freegate/state.json`).

## Providers

Open the Providers tab in the panel and choose a provider card to enter its dedicated workspace. The global sidebar stays available from the gateway and the provider workspace has its own sidebar with Pool pages (Accounts, Models, Settings), routing summary and provider enable/disable controls.

1. WorkBuddy: click "Add WorkBuddy Account (Browser Login)" and finish sign-in in the browser.
2. MegaSeek and 100milionseek: add an API key from the provider site once.
3. Sybil (temporary): sign in at `https://sybil.com`, open `https://sybil.com/keys`, create an API key, then click "Add API Key" in FreeGate and paste the key. A new free key can take a few minutes to start working.
4. QwenWork: open the QwenWork workspace. Accounts manages the pool and existing browser sign-in. Manual Signup generates a batch of accounts with a real browser; Auto Generate runs the controller until the target account count or attempt budget is reached, with Pause/Resume/Stop/Reset and live progress, recent attempts and logs. Email Setup stores the default source plus TempMail.lol API v3 and Cloudflare Mail Worker credentials; temp.tf needs no key. Chrome, Chromium or Edge is required. The browser opens for signup, terms are accepted and the Aliyun CAPTCHA is solved automatically when possible, with a manual fallback. With positive-quota verification enabled, a generated account is saved only after QwenWork reports a positive remaining quota; an unverified or empty account is rejected. Account tests are read-only and never send a chat request.

Sybil uses an OpenAI-compatible API key from `https://sybil.com/keys`. Access is offered for a limited-time free window with 2 concurrent requests per account; a new-account API hold or a shared network daily token cap may still apply and shows a cooldown/unlock time. Each key is stored only on this device and can be replaced or removed from the panel.

Failover is automatic and sticky; no random/round-robin rotation. The current provider is shown at the bottom of the sidebar.

### Testing an account

Each account has its own test controls. API-key accounts send one real request with that account only and update only its status. QwenWork account tests are read-only: they refresh quota, balance and model catalog, and never send a chat request. WorkBuddy accounts have two separate tests: "Test without credits" probes `deepseek-v4.1-flash` in free mode without spending credits, and "Test with credits" probes `deepseek-v4.1-flash-sg` in credit mode and can spend account credits. Other WorkBuddy accounts are isolated during a test and the prior primary account and credit mode are restored afterward.

## Proxy Network

The **Proxy Network** section in the sidebar manages additional exits and browser traffic sources:

1. **Overview**: select the preferred exit, review fallback/routing policy and test exits. Each exit row shows its type, status, last exit IP and latency.
2. **Psiphon**: install the optional Psiphon client from Prerequisites first, choose countries, and click **Connect**. Each region shows `Connecting`, `Verifying`, `Verified` or `Failed`. A verified row shows its real exit IP, actual country, latency and local SOCKS5 address. Use **Test** for one tunnel, **Test all** for every active tunnel, **Update servers** to refresh the official server list and **Disconnect** to stop tunnels. Only verified tunnels are used by the generator and router. Disconnecting stops all Psiphon child processes.
3. **Relays**: click **Deploy Vercel Relay**, enter a Vercel API token, optionally click **Check my plan** and **Remember** (when Remember is off the token is not saved; when on it is stored locally encrypted), choose regions and runtime, and deploy. You can also add a deployed relay URL manually, test its exit IP, enable/disable or delete it. A relay forwards HTTP(S) requests; raw CONNECT/WebSocket tunnels are not supported by serverless relays and the local bridge answers them with a clear diagnostic, so use Psiphon or a SOCKS/HTTP proxy for those.
4. **Proxies**: add HTTP, HTTPS or SOCKS5 proxies, test them, enable/disable and select them as an exit.
5. **Multi-source IP routing**: in QwenWork Manual Signup and Auto Generate, use the IP Source pills to select any combination of Direct IP, Psiphon, Vercel Relays and Custom Proxies. The generator rotates slots across selected sources, records the exit type/label/IP in Recent attempts and the job log, and marks failing exits for cooldown. With a Vercel relay selected, browser traffic to `qwenwork.ai` hosts is routed through the relay while third-party CDN/font/captcha traffic stays direct.

Proxy Network settings are stored in the per-user data folder (`network/config.json`, `network/psiphon/`), never inside the install folder or release archive, and are preserved across updates and reinstalling.

## Harness connection

Copy the Base URL, local token and model ID from the Dashboard:

```text
Base URL: http://127.0.0.1:5055/v1
Model:    deepseek-v4.1-flash
API Key:  <local token shown in the panel>
```

## Updates

FreeGate checks the latest GitHub release on launch and every three hours. When a new version is available, the sidebar shows an update card with a button that opens the release page in your browser.

## Provider data persistence

Provider accounts, local settings, the panel token, Proxy Network settings and Psiphon configs are saved immediately to the per-user data directory, independently of the install folder: `~/.config/freegate` on Linux and `%APPDATA%\freegate` on Windows. Closing the browser tab does not stop the local daemon or erase provider setup. The daemon lock prevents a second launch from opening another port and writing over the first instance's state. Reinstalling or updating FreeGate keeps this data; uninstalling the application also leaves the data directory intact. Release archives contain only application files and never contain your accounts, tokens or local network settings.

## Uninstall

Linux: `sudo apt remove freegate` (or `purge`) removes the package, launcher, desktop entry, icon, and autostart entry. User data under `~/.config/freegate` is preserved unless you delete it.

Windows: run the uninstaller from Settings → Apps (or the install folder's `uninstall.exe`); it removes shortcuts, the logon autostart registry value, and the install folder. User data under `%APPDATA%\freegate` is preserved.

## Social

- Telegram: https://t.me/tscsam
- YouTube: https://www.youtube.com/@TSCSAM
- Instagram: https://www.instagram.com/tscsam.dev
- Website: https://digitkey.online
