import { randomBytes } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { PROVIDERS } from "./providers.js";

export const VERSION = "1.0.23";
export const RELEASE_API = "https://api.github.com/repos/TSCSAM-DEV/FreeGate/releases/latest";
export const RELEASES_API = "https://api.github.com/repos/TSCSAM-DEV/FreeGate/releases?per_page=20";
export const REPO_SLUG = "TSCSAM-DEV/FreeGate";

export const SOCIAL = [
  { label: "Telegram", url: "https://t.me/tscsam" },
  { label: "YouTube", url: "https://www.youtube.com/@TSCSAM" },
  { label: "Instagram", url: "https://www.instagram.com/tscsam.dev" },
  { label: "Website", url: "https://digitkey.online" },
];

export function dataDir() {
  if (process.env.FREEGATE_DATA_DIR) return resolve(process.env.FREEGATE_DATA_DIR);
  const base = process.platform === "win32"
    ? process.env.APPDATA || join(homedir(), "AppData", "Roaming")
    : process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
  return join(base, "freegate");
}

export function statePath() {
  return join(dataDir(), "state.json");
}

export function newAccountId() {
  return "acc_" + randomBytes(8).toString("hex");
}

function blankAccount(id, label, token) {
  return {
    id: id || newAccountId(),
    label: label || "Account",
    token: token || "",
    enabled: true,
    createdAt: Date.now(),
    lastError: "",
    lastStatus: "",
    errorKind: "",
    errorReason: "",
    needsRelogin: false,
    lastUsedAt: 0,
    lastResetAt: 0,
    cooldownUntil: 0,
    quotaRemaining: null,
    inputTokenWindow: [],
    requests: 0,
    failures: 0,
    // Per-token rolling window for requests-per-minute pacing.
    window: [],
  };
}

function defaults() {
  return {
    version: VERSION,
    port: 5055,
    panelPort: 5056,
    token: "fg-" + randomBytes(24).toString("base64url"),
    // Dynamic multi-account store keyed by provider id from the mapping table.
    accounts: {},
    autoStart: true,
    updateCheck: true,
    lastUpdateCheck: 0,
    updateInfo: null,
    activeId: "",
    rotate: false,
    exhaustedFailover: true,
    allowDirect: false,
    stickyProviderId: "",
    stickyAccountId: "",
    disabledProviders: [],
    language: "en",
    theme: "system",
    minimizeToTray: true,
  };
}

export function normalizeState(raw = {}) {
  const d = defaults();
  const s = {
    ...d,
    ...raw,
    version: VERSION,
    accounts: raw.accounts && typeof raw.accounts === "object" && !Array.isArray(raw.accounts)
      ? { ...raw.accounts }
      : {},
    port: Number(raw.port) > 0 && Number(raw.port) < 65536 ? Number(raw.port) : d.port,
    panelPort: Number(raw.panelPort) > 0 && Number(raw.panelPort) < 65536 ? Number(raw.panelPort) : d.panelPort,
    autoStart: raw.autoStart !== false,
    updateCheck: raw.updateCheck !== false,
    rotate: raw.rotate === true,
    exhaustedFailover: raw.exhaustedFailover !== false,
    allowDirect: raw.allowDirect === true,
    disabledProviders: Array.isArray(raw.disabledProviders) ? raw.disabledProviders : [],
    language: "en",
    theme: ["dark", "light", "system"].includes(raw.theme) ? raw.theme : "system",
    minimizeToTray: raw.minimizeToTray !== false,
  };
  if (!s.token || typeof s.token !== "string") s.token = d.token;
  const knownProviders = new Set(PROVIDERS.map((p) => p.id));
  for (const key of Object.keys(s.accounts)) {
    // Providers removed from the mapping table are dropped completely,
    // including their saved accounts and tokens.
    if (!knownProviders.has(key) || !Array.isArray(s.accounts[key])) {
      delete s.accounts[key];
      continue;
    }
    s.accounts[key] = s.accounts[key].map((a) => ({
      ...blankAccount(a?.id, a?.label, a?.token),
      ...a,
      enabled: a?.enabled !== false,
      window: Array.isArray(a?.window) ? a.window.filter((t) => Number.isFinite(t)) : [],
      inputTokenWindow: Array.isArray(a?.inputTokenWindow)
        ? a.inputTokenWindow.filter((e) => e && Number(e.at) > Date.now() - 24 * 60 * 60 * 1000 && Number.isFinite(Number(e.tokens)))
        : [],
    }));
  }
  s.disabledProviders = s.disabledProviders.filter((id) => knownProviders.has(id));
  if (s.stickyProviderId && !knownProviders.has(s.stickyProviderId)) {
    s.stickyProviderId = "";
    s.stickyAccountId = "";
  }
  return s;
}

// Browser-session Sybil rows from the previous build have no API key and can
// no longer authenticate; drop them so the panel only shows usable key rows.
export function purgeLegacySybilSessions(s) {
  if (!Array.isArray(s.accounts?.sybil)) return false;
  const before = s.accounts.sybil.length;
  s.accounts.sybil = s.accounts.sybil
    .filter((a) => a && typeof a.token === "string" && a.token.trim())
    // Older builds copied Sybil's x-ratelimit-remaining (requests/minute)
    // into quotaRemaining. Clear those bogus numbers so the panel shows a
    // real token quota or a dash instead of 9.
    .map((a) => {
      if (a.quotaRemaining == null) return a;
      const clean = { ...a };
      delete clean.quotaRemaining;
      return clean;
    });
  if (s.stickyProviderId === "sybil" && s.stickyAccountId && !s.accounts.sybil.some((a) => a.id === s.stickyAccountId)) {
    s.stickyAccountId = "";
  }
  if (s.stickyProviderId === "sybil" && !s.accounts.sybil.length) {
    s.stickyProviderId = "";
  }
  return before !== s.accounts.sybil.length || s.accounts.sybil.some((a) => !("quotaRemaining" in a));
}

export function loadState() {
  let raw;
  try {
    raw = JSON.parse(readFileSync(statePath(), "utf8"));
  } catch {
    raw = {};
  }
  const s = normalizeState(raw);
  const migrated = purgeLegacySybilSessions(s);
  if (raw.keys && typeof raw.keys === "object") {
    for (const [id, key] of Object.entries(raw.keys)) {
      if (!PROVIDERS.some((p) => p.id === id)) continue;
      if (key && (!s.accounts[id] || !s.accounts[id].length)) {
        s.accounts[id] = [blankAccount(null, "Primary", String(key))];
      }
    }
  }
  if (migrated || raw.version !== VERSION) saveState(s);
  return s;
}

export function saveState(state, dirOverride = dataDir()) {
  const dir = dirOverride;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, "state.json");
  try {
    if (existsSync(file)) copyFileSync(file, file + ".bak");
  } catch {}
  const tmp = file + ".tmp-" + process.pid;
  writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600 });
  renameSync(tmp, file);
}
