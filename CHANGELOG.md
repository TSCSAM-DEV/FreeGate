# Changelog

## 1.0.23

- Fixed the QwenWork sign-in hang through Vercel relays. Root cause: relayed GET responses carried the upstream Cache-Control headers, so the Vercel edge cached one relayed response under the shared /api/relay URL (the real target lives in the x-fg-target header) and later served that stale asset - a JavaScript chunk instead of the sign-in HTML - for unrelated requests. The relay template now strips caching headers, sends Cache-Control/CDN-Cache-Control/Vercel-CDN-Cache-Control no-store, and the relay client appends a per-request cache-busting query. A second corruption path was fixed in the same template: upstream compressed bodies (gzip/br from the target CDN) were piped through after content-encoding was stripped, so the Vercel edge labeled them with its own compression and browsers received gzip bytes as JavaScript (SyntaxError, stuck logo). The relay now requests identity, decodes gzip/deflate/br itself and only then forwards uncompressed bytes, so relayed JS/HTML/CSS is byte-identical to direct. Response bodies stay raw binary (arrayBuffer to base64), transport headers that no longer match the decoded body (content-encoding, content-length, transfer-encoding) are stripped, redirects stay manual with the exact Location header, and every Set-Cookie header is passed through individually.
- Browser relay interception now routes only in-scope origins (qwenwork.ai and its subdomains) through the relay and lets third-party CDN, captcha, font, local, blob and WebSocket traffic pass through directly. Every paused request is always resolved (fulfil, continue or fail) with per-request timeouts, relay errors fall back to direct, and HTTP status >= 400, relay failures and fulfil errors are logged concisely into the job log.
- Psiphon tunnels now verify real traffic: each region moves through connecting -> verifying -> verified (or failed with the exact reason). Verification sends live HTTPS requests strictly through the tunnel's own local SOCKS5 port to geo/IP endpoints (ipwho.is, ipinfo.io, Cloudflare trace, ipify fallback) and records exit IP, actual GeoIP country, latency and verifiedAt; a country mismatch is flagged. Because the local SOCKS listener opens before the Psiphon tunnel is established, verification retries until the tunnel actually carries traffic or the deadline passes. Only verified tunnels are offered to the generator and router.
- Psiphon tunnels now bootstrap from the official Psiphon server list endpoint (zlib-wrapped signed package, 400+ entries): the manager downloads and validates it into `network/psiphon/server-list.dat` on first connect or Update servers and passes it to every psiphon-tunnel-core child with `-serverList`, which is required for tunnel establishment. Regions are connected concurrently, failed regions replace their old child process instead of leaking it, and the initial verification window is 90 seconds because tunnel establishment takes ~40 seconds on a TCP-only connection. Update servers now actually refreshes the list instead of only deleting a cache file.
- Psiphon UI: region chips show verified latency only after a successful probe and show connecting/verifying/error states; Live tunnels rows show status pill, SOCKS address, exit IP chip, actual country, mismatch warning, color-coded latency and per-tunnel Test plus Disconnect; added a Test all button to re-verify all active tunnels concurrently.
- 133 tests pass.

## 1.0.22

- Relays now deploy through a dedicated Deploy Vercel Relay modal: setup guide and token link, API token input hardened against browser autofill, optional encrypted local token storage with a Forget button, a Check my plan action, optional project base name, a 2-column 19-region selector (Select all / Clear / live counter), a Bun or Node runtime selector, and sequential per-region deployment with live progress. Each region becomes its own Vercel project pinned to that region and gets its own access token, region badge and health check.
- Vercel relays now work for browser account generation too: when a relay exit is assigned, the generator attaches CDP Fetch interception to the browser and forwards page HTTP(S) requests through the relay, preserving method, headers, body, status and Set-Cookie; loopback and non-HTTP traffic passes through directly and WebSocket upgrades stay direct. The job log reports the relay, served request count, bytes and failures.
- Overview exits now reflect readiness: disabled or not-running exits show a disabled Use this exit plus a Configure shortcut, the stray inline add-proxy form was removed (adding routes lives in Proxies or the Add route / Add relay shortcuts), and the duplicate horizontal network tabs were removed in favour of the sidebar tree.
- Psiphon page: selected rotation cards and region pills use a restrained elevated border and tint with radio/check indicators instead of solid white fills; Connect is disabled while connecting or with no selected regions (unless Auto-Pool is on), Disconnect is disabled when nothing is running; Smart Auto-Pool moved into its own sub-panel with On/Off badge, Wave mode and Standby bench controls; live tunnels show region status, latency and exit IP.
- Shell: the top strip now says Running like the sidebar, Start is disabled while running and Stop while stopped; focus rings are neutral monochrome.
- Added tests for encrypted token storage, the Vercel plan check, region-pinned runtime deployment and browser relay interception; 132 tests pass.

## 1.0.21

- Added a standalone Proxy Network subsystem (`src/network/`): an exit registry and router with Direct, Psiphon, Relays and custom proxies as interchangeable exits, persisted in `network/config.json` under the data folder.
- Proxy Network → Overview: preferred exit selector, advanced routing policy (fallback order, retry on burned exits, health timeout), a unified exit list with type tags, status, test IP/latency and Use this exit / Test / Enable-Disable / Delete actions, plus a quick add-route form.
- Proxy Network → Psiphon: native multi-region tunnel manager. Each region runs an isolated gateway-only `psiphon-tunnel-core` child on its own loopback SOCKS5 port (system proxy settings are never touched), with a region selector grid, Connect/Disconnect/Update servers, Take turns and Stay on one region rotation modes, and a Smart Auto-Pool option. Child processes are terminated on disconnect and on daemon exit (SIGTERM on Linux, taskkill on Windows).
- Proxy Network → Relays: Vercel first with an adapter pattern for future platforms (`RELAY_PLATFORMS`). One-click deploy creates the project, stores the relay token, uploads the bundled relay template, waits for READY and registers plus health-checks the relay; manual add, Test (exit IP + latency), Enable/Disable and Delete are included. A local HTTP proxy bridge forwards HTTP requests through relays and answers CONNECT with an explicit diagnostic (serverless relays cannot tunnel raw TLS/WebSocket), with counters shown in the UI.
- Proxy Network → Proxies: add HTTP/HTTPS/SOCKS5 proxies, test them (exit IP + latency via SOCKS5 dialing or HTTP proxy request), enable, delete and select as exit.
- QwenWork Manual Signup and Auto Generate now use a multi-select IP Sources pill bar (Direct IP, Psiphon, Vercel Relays, Custom Proxies with live counts). Slots rotate across the selected sources; each attempt records exitType/exitLabel/exitIp shown in Recent attempts and the job log, and failing exits are marked for cooldown.
- Added an optional Psiphon client prerequisite with cross-platform detection and one-click in-app download from the official Psiphon binary repository.
- UI refresh to an obsidian/zinc palette with monochrome high-contrast primary buttons, semantic emerald/amber/rose status colors only, a top status strip (Ready/Stopped, quick Start/Stop/Restart, active provider and exit chips), grouped sidebar sections (Gateway / Network / Monitoring / System) with a collapsible Proxy Network tree, all with Dark / Light / Auto parity and no external requests.
- Added tests for the network store and routing, the relay forwarding contract, CONNECT diagnostics, Psiphon option handling and multi-source generator options; 128 tests pass.
- The local Polygate installation was only studied read-only for its Psiphon/relay workflow shape; FreeGate has no runtime dependency on it and no Polygate API is called.

## 1.0.20

- Cross-platform prerequisites engine: the detector now branches strictly on the platform. On Windows it checks Chrome / Edge / Chromium in `%PROGRAMFILES%`, `%PROGRAMFILES(x86)%` and `%LOCALAPPDATA%`, then the registry App Paths, then PATH; on Linux it checks PATH plus common, Snap and Flatpak locations. The installed browser is reported with its product name (Google Chrome, Chromium, Microsoft Edge), path and detected version (version folder or PowerShell file info on Windows, `--version` on Linux).
- Windows gets its own system helpers: Windows Package Manager (winget, with the App Installer link when missing) and PowerShell. Linux helpers are the package manager (now including apk), pkexec/sudo elevation and xdg-open. Linux tools never appear on Windows and Windows tools never appear on Linux.
- The Node.js runtime is resolved bundled-first (`%FREEGATE_ROOT%\runtime\node\node.exe` on Windows, `runtime/node/bin/node` on Linux, then the running runtime) with a system PATH fallback and a 16.0.0 minimum version check.
- i18n: added every missing prerequisite key and a safe `L(key, fallback)` helper so raw dot-notation keys can never leak into the UI; the browser title is now "Chromium-based Browser (Chrome, Chromium, or Edge)" with its description, categories and system-helper labels translated.
- Installer logs now use human-readable names and resolved paths instead of internal ids (for example `Chromium-based Browser (Chrome, Chromium, or Edge) is already installed (/usr/bin/google-chrome)`), never `qwenwork-browser`.
- Prerequisites page: single page header with the Check again / Install all missing actions, a four-card readiness strip (Ready progress, Missing required, Optional tools, Platform & installer), a "Required core & browser" section and a clearly labeled "System helpers" section with icon, Required/Optional pill, feature badge, path/version line, status pill and Install / Copy command actions; the Installation console only appears while a job runs or has output and gained a Clear button; a compact emerald readiness banner replaces empty states.
- Added tests for the Windows mock platform (only Windows tools, no apt-get/pkexec/xdg-open), the winget to Chrome-installer fallback, Linux PATH/Snap browser detection, human-readable install log lines and an i18n audit that fails if any literal or dynamic prerequisite key is missing; 123 tests pass.

## 1.0.19

- Added a fluid motion system: top-level views enter with a fast fade plus 8px rise, Provider Workspace drill-in slides in from the right with the provider sidebar crossfading in, returning to the gateway slides back in from the left, and provider sub-tabs use a subtle vertical fade-slide. KPI cards and provider cards stagger in (28ms per card, capped at 150ms), buttons press with a 0.98 scale, and all entrance animations run only on real navigation changes (never on background polling). Animations use only transform/opacity, and `prefers-reduced-motion: reduce` disables them.
- Rebuilt the About page full-width: a hero identity card with the FreeGate mark, version pill, live server status and Check for updates / GitHub Repository / Copy System Info actions; a two-column grid with Runtime & environment diagnostics (app version, Node.js version and path, OS and architecture, local endpoint, package manager, active theme mode) and an Architecture & capabilities card; and the five community links as a responsive brand-tinted card grid with external-arrow hover motion.
- Prerequisites backend: `detectPrerequisites` now reports every real runtime dependency with rich metadata — id, name, category, required, usedBy, status (installed / missing / outdated), version and minVersion, binaryPath, installable, installStrategy and an OS-aware manualCommand. The audit found the real dependencies: the bundled Node.js runtime (Core), Chrome/Chromium/Edge for QwenWork and the account generator (Browser & Automation), the system package manager and on Linux pkexec and xdg-open (System Tools); WorkBuddy runs on the same bundled Node, and no Python/Java/Go runtime is used anywhere.
- Prerequisites installer: installer output now streams line by line into the job log (including the executed command), logs are kept up to 220 lines, failed installs log the exact manual command, and the manager accepts live output callbacks from the install runner.
- Redesigned the Prerequisites page: a single clean page header, right-aligned Check again / Install all missing actions, a four-card telemetry strip (Ready with progress bar, Missing required, Optional / feature tools, System environment), prerequisites grouped by category as structured cards with icon, Required/Optional badge, used-by chips, monospace path/version readout, status pill and per-item actions (Install, Copy command, Re-check), a readiness banner when everything is ready, and a terminal-grade Installation Console with status badge, auto-scroll and Copy log plus completion toasts.
- Added two regression tests for prerequisite metadata and streaming install logs; 118 tests pass.

## 1.0.18

- Rebuilt the whole web panel as a dark-first operations/telemetry dashboard: a 4-step surface elevation hierarchy, crisp hairline borders, emerald/cyan/amber/rose semantic accents, per-provider identity badges, tabular numerals everywhere, and full parity for the Dark / Light / Auto theme switcher.
- Dashboard: telemetry KPI cards with icons and accent bars, a segmented Start/Stop/Restart control with a live pulsing status dot, monospace endpoint rows with icon copy buttons and checkmark feedback, and the failover chain as a connected pipeline with step badges, provider avatars, account-health ratio bars and an emerald active-route highlight.
- Providers grid: equal-height cards, corrected "Accounts" capitalization, a padded three-column telemetry strip with non-wrapping status pills, and accent borders for the default provider.
- Account pool: added a live search box, status filter pills (All / Active / Limited / Disabled) with counts and a pool quota summary; quota bars on the Credits and Quota columns; the Level column now separates the status pill from metadata tags (active model, email, cooldown) and shows warnings such as insufficient credits in amber; the Disable/Enable action reads as an action instead of a state label.
- Models page: removed the duplicated header, rendered the model chain as connected pills, and added tier badges (Low / Medium / High) plus price-factor pills to the catalog cards.
- Provider settings: the sparse key-value table became a structured metadata grid with a copyable Base URL chip and model chain pills.
- Manual Signup / Auto Generate: separated the configuration form and the live worker telemetry into distinct cards, unified every input style (including disabled fields and URL/email inputs), fixed the truncated Email Source dropdown with a spanning field and tooltip, gave the four telemetry counters semantic accents, and styled the job log as a recessed terminal console with highlighted worker slots.
- Email Setup: inputs now match the rest of the panel, the eye toggle sits inside the password field, and each email service is its own sub-card with pill-style temp.tf provider toggles.
- Logs: fixed the Provider/route column overlap with a fixed layout and ellipsis tooltips, replaced the green row wash with alternating rows and a severity left border, and kept the header sticky.
- Usage: KPI cards gained icons and ratio meters (success rate, input vs output share), added a pure CSS/SVG telemetry row (token share stacked bar with legend, requests vs failures bars per provider), and polished the tables with tree connectors, mini bars, status pills and latency color coding.
- Added a stacking toast notification system with success/error variants and a clipboard helper with inline "Copied" feedback; all existing backend actions, IDs and event bindings are unchanged.

## 1.0.17

- Fixed the last remaining QwenWork model probe: the automatic two-minute cooldown recheck no longer sends a real chat completion (or opens a desktop model session) for a cooled account that still showed credits. It now only refreshes quota, balance and catalog read-only and recovers the account when the provider reports a positive balance, matching the read-only rule already used by the manual account test.
- Investigated the reported credit loss end to end: the 700-credit wallet was already empty on the provider side before the first model request (the wallet balance is exactly minus the price of that single request), no FreeGate chat or test request reached the account before it, and the signup log of the same run shows the provider stopped granting the new-user gift to later signups from the same device.
- Added regression tests proving a cooled QwenWork account is recovered read-only with zero chat completions and zero desktop sessions, and that a zero-credit account is never probed again.

## 1.0.16

- The QwenWork signup now solves the Aliyun captcha automatically instead of waiting for the user: it clicks the "Confirm you are not a robot" checkbox itself, and if a slider challenge appears it measures the puzzle gap from the background and piece images and drags the slider with human-like motion, retrying with a refresh on failure before falling back to manual waiting.
- Verified with a real signup: the checkbox was clicked automatically, the captcha passed and the flow continued to the verification code page without any user action.

## 1.0.15

- The purpose question can no longer be skipped: when the personal option cannot be found or is not selected, the driver waits instead of pressing Continue, so a preselected business option can never be submitted.
- Verified end to end on the real service: terms ticked, form submitted, captcha solved, verification code read from the disposable inbox and entered, onboarding completed, web app opened for activation and the login captured.

## 1.0.14

- Onboarding now selects the option element that actually carries the selection state (radio button with `aria-checked`) instead of the smallest matching text node; on the real page the inner text span never reports being selected, so the driver clicked forever and never pressed Continue.
- A click inside the personal option is accepted, the business option is never clicked, and Continue is only pressed once the personal option reports itself as selected.
- Added a regression test that reproduces the real option markup (radio buttons with inner text spans).

## 1.0.13

- Onboarding now always selects the personal option: only the option element itself may match, a wrapper that contains both options is rejected, business wording is excluded, the smallest matching element is used, and the continue button is never pressed until the personal option is really selected.
- The steps after the verification code now follow the running Polygate runner: submit the code, approve the OAuth consent or pick the account card, walk the onboarding questions, and open the QwenWork web app once after the first onboarding step so the new account is activated.
- Added offline regression tests for the personal versus business choice, including the case where business is already selected.

## 1.0.12

- Fixed the captcha verification failure: the signup browser reported `navigator.webdriver = true`, which the QwenWork captcha rejects with "Verification failed. Refresh to retry." The signup browser now starts with `--disable-blink-features=AutomationControlled` and an init script that hides any remaining automation flag, matching the flag set the running Polygate installation uses.
- Verified live: the captcha now shows the real "Confirm you are not a robot" widget, a click on it passes, and the popup disappears instead of failing.

## 1.0.11

- The signup driver now performs every click as a real mouse event at the point the page reports, because the QwenWork terms widget and buttons ignore synthetic `element.click()`.
- The terms checkbox is always ticked before the form is submitted: the driver reads the wording from the nearest ancestor that has it, never submits while a terms box is unchecked, and excludes checkbox widgets from the button list so the widget is never mistaken for a submit button.
- Verified live against the real QwenWork page: email filled, terms ticked, Continue with email pressed, then the captcha appears and the driver waits without clicking anything.

## 1.0.10

- Fixed the QwenWork signup driver getting stuck on the first page: the Terms of Service checkbox is a custom widget with a hidden native input, so the hidden input was never ticked and the form was never submitted. The driver now clicks the visible widget, remembers that it is done, and then presses Continue with email.
- Fixed a false captcha detection: hidden captcha markup that is always present in the page (for example the hidden Aliyun popup, mask and zero-size widgets) no longer counts as a captcha; only a widget or challenge frame that is really on screen, or captcha wording, makes the driver wait for the user.
- After the user solves the captcha the driver logs that it was cleared, allows one more form submit, keeps polling the inbox once a code was requested, enters the verification code as soon as the field is visible, and polls faster.
- Added offline regression tests for the signup driver covering the terms checkbox, single submit, hidden versus visible captcha and visible challenge frames.

## 1.0.9

- Added temp.tf provider selection for all four pools (outlook, hotmail, gmail, high.edu.pl) in Email Setup, with all four enabled by default and verified high.edu.pl allocation.
- Added multiple Cloudflare Mail Worker domains with rotation across all configured domains or selection of one specific domain, and made the auto/manual Email Source labels show the configured temp.tf pools, Cloudflare domain count and TempMail.lol API-key state.

## 1.0.8

- Redesigned the web panel around a global gateway sidebar, a provider selection grid, and a dedicated provider workspace with its own sidebar, routing card, enable/disable controls and Pool pages (Accounts, Models, Settings). QwenWork's workspace adds Generation pages for Manual Signup, Auto Generate and Email Setup.
- Added a Polygate-inspired QwenWork Auto Generate Controller with goal-count and fixed-attempt-budget modes, target/attempt limits, concurrency 1–5, slot cooldown, consecutive-failure auto-pause, timeout, email source and IP source/proxy settings, Start/Pause/Resume/Stop/Reset controls, live stats/progress, recent attempts, job logs and restart-safe controller recovery.
- Expanded Manual Signup to batch up to 20 accounts, concurrency up to 5, optional auto-generated or manual credentials, direct or pinned-proxy networking, and stop-all-workers control.
- Added Email Setup with temp.tf, TempMail.lol API v3 and Cloudflare Mail Worker inbox support; service keys and secrets persist locally with `0600` permissions and are never returned in panel state or logs.
- Removed the unused Persian language option; the panel is English-only.

## 1.0.7

- Added an Available models section in the QwenWork provider tab with a copy button for every model id and each model's price factor, so harness model ids can be copied directly from the panel.

## 1.0.6

- Fixed the local panel token: it is returned in full to the authenticated local dashboard, visible by default, copyable with the copy buttons and quick-connect snippets, and selectable directly in its field.
- Token regeneration now immediately shows the new full token selected for use.

## 1.0.5

- Exposed all QwenWork models from the provider catalog in `GET /v1/models`, including Qwen4-Max, Qwen3.8-Max, Qwen3.8-Flash, MiniMax-M4, DeepSeek-V4.1-Flash, GLM-5.3, GLM-5.3-Flash, Kimi-K3.1-Pro, MiniMax-M3.1-Flash and Flagship.
- Added direct per-model routing for QwenWork through `POST /v1/chat/completions` using the exact model id, display name, alias or `qwenwork/<id>`, without changing the default global fixed-model fallback chain.
- Requested model names are echoed back in both streaming and non-streaming responses.

## 1.0.4

- Fixed QwenWork refresh-token failure handling: `INVALID_REFRESH_TOKEN` and `invalid_grant` responses now produce a concise `refresh token is invalid` message and a `Needs re-login` state instead of showing the raw upstream JSON.
- Fixed test state isolation: a running core now keeps the state directory captured at startup, and the integration test always stops its core, so tests cannot write temporary state into the live configuration.

## 1.0.3

- Fixed QwenWork credit blocking triggered by account testing: the test action is now read-only and refreshes quota, balance and model catalog without creating a desktop model session or sending a chat request.
- Aligned QwenWork desktop and MaaS request profiles with the current client: updated version headers, removed unsupported `x-mm-*` and attribution headers, removed the third-party user-agent override, and matched the official session and token headers.
- Zero-credit QwenWork accounts are now reported as limited with `Insufficient credits`, including the `balance_insufficient` / `insufficient_quota` reason from the provider.

## 1.0.2

- Added a Prerequisites panel with per-item status checks, individual installation and install-all support for Windows and Linux; Chrome is installed with winget or Google's signed installer on Windows, and through the detected Linux package manager with a desktop privilege prompt.
- Fixed QwenWork browser discovery so installed Chrome/Chromium/Edge is detected by the generator, including after installing it from the panel.
- Added a per-user daemon lock to prevent duplicate instances from opening separate ports and racing over provider state.
- Fixed Windows WorkBuddy persistence by setting both HOME and USERPROFILE to FreeGate's persistent AppData runtime directory, migrating existing accounts from the legacy user-profile store without deleting the original; an unavailable WorkBuddy child no longer prevents the rest of FreeGate from starting.

## 1.0.1

- Added QwenWork as an OAuth multi-account provider with quota, balance, catalog, session refresh, OpenAI-compatible streaming, Anthropic message conversion and failover.
- Added a supervised browser-based QwenWork account generator with temporary-email automation, manual CAPTCHA handling, manual-email validation and strict positive-quota verification.
- Added QwenWork account testing and quota refresh in the panel; exhausted accounts no longer shadow accounts with remaining quota.
- Fixed shared account pacing so available requests are not rejected while waiting for the full rolling-window reset.

## 1.0.0

First release of the web-based FreeGate application.

- Pure Node.js local proxy and bilingual control panel served at `http://127.0.0.1:5055/`; no Electron, no desktop window and no tray process.
- OpenAI-compatible local endpoint exposing one fixed model for coding harnesses.
- Four providers in priority order: WorkBuddy, MegaSeek, 100milionseek and Sybil.
- WorkBuddy multi-account browser login, with separate free and credit tests per account and automatic fallback between the free and credit DeepSeek models.
- API-key multi-account providers with per-account rate pacing, sticky failover, cooldowns and live tests.
- Sybil API-key authentication: create a key at sybil.com/keys and paste it into FreeGate; multi-account with cooldown and quota tracking.
- English default LTR panel with Persian RTL option; dashboard, providers, logs, usage, settings and about views.
- Local token authentication with HttpOnly cookie support, localhost-only binding, same-origin checks and secret masking.
- Bundled Node.js 16.20.2 runtime; one Linux `.deb` and two Windows x64 executables (installer and portable) built from the same source.
- Per-user autostart, GitHub update checks and full uninstall support.
