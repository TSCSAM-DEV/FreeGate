# Changelog

## 1.0.0

First release of the web-based FreeGate application.

- Pure Node.js local proxy and bilingual control panel served at `http://127.0.0.1:5055/`; no Electron, no desktop window and no tray process.
- OpenAI-compatible local endpoint exposing one fixed model for coding harnesses.
- Four providers in priority order: WorkBuddy, MegaSeek, 100milionseek and Sybil.
- WorkBuddy multi-account browser login, with separate free and credit tests per account and automatic fallback between the free and credit DeepSeek models.
- API-key multi-account providers with per-account rate pacing, sticky failover, cooldowns and live tests.
- Sybil browser-session authentication, automatic cookie capture from Chrome, Chromium, Brave, Edge and Firefox, duplicate protection and a waiting sign-in tab.
- English default LTR panel with Persian RTL option; dashboard, providers, logs, usage, settings and about views.
- Local token authentication with HttpOnly cookie support, localhost-only binding, same-origin checks and secret masking.
- Bundled Node.js 16.20.2 runtime; one Linux `.deb` and two Windows x64 executables (installer and portable) built from the same source.
- Per-user autostart, GitHub update checks and full uninstall support.
