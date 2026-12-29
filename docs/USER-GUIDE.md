# FreeGate Quick User Guide

## System requirements

FreeGate bundles its own Node.js 16.20.2 runtime, so Node.js does not need to be installed.

- Windows 7 SP1 or newer (x64); the bundled runtime is a Windows x64 build
- Ubuntu 18.04 or newer (x64); bundled runtime requires GLIBC 2.17
- A desktop browser (Chrome, Firefox, Edge, etc.) to use the web panel
- Outbound HTTPS (port 443) access to the AI providers and to the GitHub release API

There is no desktop application window and no tray icon. Everything is managed in a local web panel at `http://127.0.0.1:5055/` — the panel opens automatically in your default browser after install/launch.

## Install on Windows

Installer:

- `FreeGate-1.0.0-win-x64-setup.exe`

Run the installer (no admin required, per-user install). It creates Start Menu and Desktop shortcuts, registers FreeGate to start with Windows logon, starts the local daemon, and opens the web panel in your browser.

Portable:

- `FreeGate-1.0.0-win-x64-portable.exe`

Run it without installation; nothing is written to the Windows registry and no admin rights are required. It starts the daemon and opens the panel.

## Install on Linux

```bash
sudo apt install ./FreeGate-1.0.0-linux-amd64.deb
```

Then launch with:

```bash
freegate
```

The first launch opens the panel in your default browser. A per-user autostart entry (`/etc/xdg/autostart/freegate.desktop`) is installed but only starts the daemon when autostart is enabled in the panel Settings (the saved preference is preserved across upgrades).

## Web panel

The panel is responsive for mobile, served at `http://127.0.0.1:5055/`, and supports English (default, LTR) and Persian (RTL) through the language selector in Settings. On first launch FreeGate opens `http://127.0.0.1:5055/?token=...`, which sets an HttpOnly session cookie and redirects to the fixed clean address. If you open the address later without a session, the login page asks for the local token (shown in the Dashboard or in `~/.config/freegate/state.json`).

## Providers

Open the Providers tab in the panel:

1. WorkBuddy: click "Add WorkBuddy Account (Browser Login)" and finish sign-in in the browser.
2. MegaSeek and 100milionseek: add an API key from the provider site once.
3. Sybil (temporary): click "Add Sybil Account from Browser". If the browser is already signed in at `sybil.com`, the session is read automatically. Otherwise FreeGate opens a local waiting tab that launches `sybil.com/sign-in`; after sign-in the session is imported automatically. Closing the waiting tab or the Sybil sign-in tab cancels the wait.

Sybil uses the same web-chat session as the browser, not an API key, so the new-account API hold does not apply. It is free until 1 Jan 2027 with 2 concurrent requests per account; a shared network daily token cap may still apply and shows a daily-quota unlock time. Each account's session is stored locally; if it expires, the account shows a needs re-login state with a reconnect button.

Failover is automatic and sticky; no random/round-robin rotation. The current provider is shown at the bottom of the sidebar.

### Testing an account

Each account has its own test controls. API-key accounts send one real request with that account only and update only its status. WorkBuddy accounts have two separate tests: "Test without credits" probes `deepseek-v4.1-flash` in free mode without spending credits, and "Test with credits" probes `deepseek-v4.1-flash-sg` in credit mode and can spend account credits. Other WorkBuddy accounts are isolated during a test and the prior primary account and credit mode are restored afterward.

## Harness connection

Copy the Base URL, local token and model ID from the Dashboard:

```text
Base URL: http://127.0.0.1:5055/v1
Model:    deepseek-v4.1-flash
API Key:  <local token shown in the panel>
```

## Updates

FreeGate checks the latest GitHub release on launch and every three hours. When a new version is available, the sidebar shows an update card with a button that opens the release page in your browser.

## Uninstall

Linux: `sudo apt remove freegate` (or `purge`) removes the package, launcher, desktop entry, icon, and autostart entry. User data under `~/.config/freegate` is preserved unless you delete it.

Windows: run the uninstaller from Settings → Apps (or the install folder's `uninstall.exe`); it removes shortcuts, the logon autostart registry value, and the install folder. User data under `%APPDATA%\freegate` is preserved.

## Social

- Telegram: https://t.me/tscsam
- YouTube: https://www.youtube.com/@TSCSAM
- Instagram: https://www.instagram.com/tscsam.dev
- Website: https://digitkey.online
