// Reads the signed-in Sybil web session cookie from a browser installed on this
// machine. The cookie is the same one sybil.com's own web chat uses; it is read
// locally and is only ever sent back to sybil.com.
//
// Chromium-family cookie databases are encrypted with an OS-held key
// (libsecret on Linux, Keychain on macOS, DPAPI/AES-GCM on Windows). Firefox
// stores cookie values unencrypted in cookies.sqlite. A small read-only SQLite
// reader is included so no native module is needed by the bundled Node 16
// runtime.

import { spawnSync } from "node:child_process";
import { createDecipheriv, createHash, pbkdf2Sync } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { SYBIL_COOKIE_NAME } from "./sybil.js";

// ---------------------------------------------------------------------------
// Minimal read-only SQLite reader (table B-trees, overflow pages, WAL overlay)
// ---------------------------------------------------------------------------

function readVarint(buf, off) {
  let value = 0n;
  for (let i = 0; i < 8; i++) {
    const b = buf[off + i];
    if (b === undefined) throw new Error("varint out of range");
    value = (value << 7n) | BigInt(b & 0x7f);
    if ((b & 0x80) === 0) return { value, next: off + i + 1 };
  }
  const ninth = buf[off + 8];
  if (ninth === undefined) throw new Error("varint out of range");
  value = (value << 8n) | BigInt(ninth);
  return { value, next: off + 9 };
}

function serialValue(buf, off, type) {
  if (type === 0) return { value: null, next: off };
  if (type === 1) return { value: buf.readInt8(off), next: off + 1 };
  if (type === 2) return { value: buf.readInt16BE(off), next: off + 2 };
  if (type === 3) {
    const v = (buf[off] << 16) | (buf[off + 1] << 8) | buf[off + 2];
    return { value: (v << 8) >> 8, next: off + 3 };
  }
  if (type === 4) return { value: buf.readInt32BE(off), next: off + 4 };
  if (type === 5) {
    const hi = buf.readInt16BE(off);
    const lo = buf.readUInt32BE(off + 2);
    const v = (BigInt(hi) << 32n) | BigInt(lo);
    return { value: Number((v << 16n) >> 16n), next: off + 6 };
  }
  if (type === 6) return { value: Number(buf.readBigInt64BE(off)), next: off + 8 };
  if (type === 7) return { value: buf.readDoubleBE(off), next: off + 8 };
  if (type === 8) return { value: 0, next: off };
  if (type === 9) return { value: 1, next: off };
  if (type >= 12 && type % 2 === 0) {
    const len = (type - 12) / 2;
    return { value: buf.subarray(off, off + len), next: off + len };
  }
  if (type >= 13 && type % 2 === 1) {
    const len = (type - 13) / 2;
    return { value: buf.subarray(off, off + len).toString("utf8"), next: off + len };
  }
  return { value: null, next: off };
}

function parseRecord(payload) {
  const header = readVarint(payload, 0);
  const headerLen = Number(header.value);
  if (!Number.isFinite(headerLen) || headerLen <= 0 || headerLen > payload.length) {
    throw new Error("invalid record header");
  }
  let off = header.next;
  const types = [];
  while (off < headerLen) {
    const t = readVarint(payload, off);
    types.push(Number(t.value));
    off = t.next;
  }
  const values = [];
  let pos = headerLen;
  for (const type of types) {
    const parsed = serialValue(payload, pos, type);
    values.push(parsed.value);
    pos = parsed.next;
  }
  return values;
}

function parseColumns(sql) {
  const open = sql.indexOf("(");
  const close = sql.lastIndexOf(")");
  if (open < 0 || close < open) return [];
  const inner = sql.slice(open + 1, close);
  const parts = [];
  let depth = 0;
  let cur = "";
  let quote = null;
  for (const ch of inner) {
    if (quote) {
      cur += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") { quote = ch; cur += ch; continue; }
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) { parts.push(cur); cur = ""; continue; }
    cur += ch;
  }
  if (cur.trim()) parts.push(cur);
  const cols = [];
  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    if (/^(PRIMARY|UNIQUE|CHECK|FOREIGN|CONSTRAINT)\b/i.test(trimmed)) continue;
    const m = trimmed.match(/^["`\[]?([A-Za-z_][A-Za-z0-9_ ]*?)["`\]]?\s/);
    if (m) cols.push(m[1].trim());
  }
  return cols;
}

function readWalPages(walPath, expectedPageSize) {
  let buf;
  try { buf = readFileSync(walPath); } catch { return null; }
  if (buf.length < 32) return null;
  const magic = buf.readUInt32BE(0);
  if (magic !== 0x377f0682 && magic !== 0x377f0683) return null;
  let pageSize = buf.readUInt32BE(8);
  if (pageSize === 1) pageSize = 65536;
  if (!pageSize || (expectedPageSize && pageSize !== expectedPageSize)) return null;
  const salt1 = buf.readUInt32BE(16);
  const salt2 = buf.readUInt32BE(20);
  const committed = new Map();
  let pending = new Map();
  let off = 32;
  while (off + 24 + pageSize <= buf.length) {
    const pgno = buf.readUInt32BE(off);
    const commitSize = buf.readUInt32BE(off + 4);
    const fs1 = buf.readUInt32BE(off + 8);
    const fs2 = buf.readUInt32BE(off + 12);
    if (fs1 !== salt1 || fs2 !== salt2) break;
    const pageData = buf.subarray(off + 24, off + 24 + pageSize);
    if (pgno > 0) pending.set(pgno, pageData);
    if (commitSize > 0) {
      for (const [k, v] of pending) committed.set(k, v);
      pending = new Map();
    }
    off += 24 + pageSize;
  }
  return committed;
}

export function openSqliteDatabase(filePath, { walPath } = {}) {
  const info = statSync(filePath);
  if (info.size > 256 * 1024 * 1024) throw new Error("SQLite file is too large");
  const buf = readFileSync(filePath);
  if (buf.length < 100 || buf.subarray(0, 16).toString("latin1") !== "SQLite format 3\u0000") {
    throw new Error("Not a SQLite database");
  }
  let pageSize = buf.readUInt16BE(16);
  if (pageSize === 1) pageSize = 65536;
  if (pageSize < 512 || pageSize > 65536) throw new Error("Invalid SQLite page size");
  const reserved = buf[20];
  const usable = pageSize - reserved;
  const walPages = readWalPages(walPath || filePath + "-wal", pageSize);

  function page(n) {
    if (walPages && walPages.has(n)) return walPages.get(n);
    const start = (n - 1) * pageSize;
    if (n < 1 || start < 0 || start + pageSize > buf.length) throw new Error("SQLite page out of range: " + n);
    return buf.subarray(start, start + pageSize);
  }

  function payloadOf(pg, cellOff, payloadSize, maxLocal) {
    const minLocal = Math.floor(((usable - 12) * 32) / 255) - 23;
    let local;
    if (payloadSize <= maxLocal) local = payloadSize;
    else {
      const k = minLocal + ((payloadSize - minLocal) % (usable - 4));
      local = k <= maxLocal ? k : minLocal;
    }
    let payload = pg.subarray(cellOff, cellOff + local);
    if (local < payloadSize) {
      let nextPage = pg.readUInt32BE(cellOff + local);
      const chunks = [payload];
      let remaining = payloadSize - local;
      let guard = 0;
      while (nextPage && remaining > 0) {
        if (++guard > 100000) throw new Error("SQLite overflow chain is too long");
        const op = page(nextPage);
        const take = Math.min(remaining, usable - 4);
        chunks.push(op.subarray(4, 4 + take));
        remaining -= take;
        nextPage = op.readUInt32BE(0);
      }
      payload = Buffer.concat(chunks);
    }
    return payload;
  }

  function walkTable(rootPage, onRow) {
    const stack = [rootPage];
    const seen = new Set();
    let guard = 0;
    while (stack.length) {
      if (++guard > 1000000) throw new Error("SQLite tree is too large");
      const pageNo = stack.pop();
      if (seen.has(pageNo)) continue;
      seen.add(pageNo);
      const pg = page(pageNo);
      const hdrOff = pageNo === 1 ? 100 : 0;
      const type = pg[hdrOff];
      const cellCount = pg.readUInt16BE(hdrOff + 3);
      if (type === 0x0d) {
        const ptrOff = hdrOff + 8;
        const maxLocal = usable - 35;
        for (let i = 0; i < cellCount; i++) {
          const cell = pg.readUInt16BE(ptrOff + i * 2);
          const size = readVarint(pg, cell);
          const rowid = readVarint(pg, size.next);
          const payload = payloadOf(pg, rowid.next, Number(size.value), maxLocal);
          onRow(rowid.value, parseRecord(payload));
        }
      } else if (type === 0x05) {
        const ptrOff = hdrOff + 12;
        const children = [];
        for (let i = 0; i < cellCount; i++) {
          const cell = pg.readUInt16BE(ptrOff + i * 2);
          children.push(pg.readUInt32BE(cell));
        }
        const right = pg.readUInt32BE(hdrOff + 8);
        for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]);
        stack.push(right);
      } else {
        throw new Error("Unsupported SQLite page type " + type);
      }
    }
  }

  function schemaRows() {
    const rows = [];
    walkTable(1, (rowid, values) => rows.push({ rowid, values }));
    return rows;
  }

  function hasTable(name) {
    return schemaRows().some((r) => r.values[0] === "table" && r.values[1] === name);
  }

  function tableRows(name) {
    const entry = schemaRows().find((r) => r.values[0] === "table" && r.values[1] === name);
    if (!entry) throw new Error("Table not found: " + name);
    const root = Number(entry.values[3]);
    const cols = parseColumns(String(entry.values[4] || ""));
    const rows = [];
    walkTable(root, (rowid, values) => {
      const obj = { __rowid: rowid };
      cols.forEach((col, i) => { obj[col] = values[i]; });
      rows.push(obj);
    });
    return { columns: cols, rows };
  }

  return { tableRows, hasTable, schemaRows };
}

// ---------------------------------------------------------------------------
// Chromium cookie decryption
// ---------------------------------------------------------------------------

function sha256(text) {
  return createHash("sha256").update(text).digest();
}

function stripCookieHostHash(plain, host) {
  const hash = sha256(host);
  if (plain.length >= 32 && plain.subarray(0, 32).equals(hash)) return plain.subarray(32);
  return plain;
}

export function deriveChromiumKey(secret, iterations = 1) {
  return pbkdf2Sync(Buffer.from(String(secret), "utf8"), "saltysalt", iterations, 16, "sha1");
}

export function decryptChromiumAesCbc(encrypted, key, host, { hostHash = true } = {}) {
  if (!Buffer.isBuffer(encrypted) || encrypted.length <= 3) throw new Error("Empty encrypted cookie");
  const body = encrypted.subarray(3);
  const decipher = createDecipheriv("aes-128-cbc", key, Buffer.alloc(16, 0x20));
  let plain = Buffer.concat([decipher.update(body), decipher.final()]);
  if (hostHash) plain = stripCookieHostHash(plain, host);
  return plain.toString("utf8");
}

export function decryptChromiumAesGcm(encrypted, key, host, { hostHash = true } = {}) {
  if (!Buffer.isBuffer(encrypted) || encrypted.length <= 3 + 12 + 16) throw new Error("Empty encrypted cookie");
  const body = encrypted.subarray(3);
  const nonce = body.subarray(0, 12);
  const tag = body.subarray(body.length - 16);
  const ciphertext = body.subarray(12, body.length - 16);
  const decipher = createDecipheriv("aes-256-gcm", key, nonce);
  decipher.setAuthTag(tag);
  let plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  if (hostHash) plain = stripCookieHostHash(plain, host);
  return plain.toString("utf8");
}

function keyError(message) {
  const err = new Error(message);
  err.code = "KEY_UNAVAILABLE";
  return err;
}

function unsupportedEncryption(message) {
  const err = new Error(message);
  err.code = "APP_BOUND_ENCRYPTION";
  return err;
}

// ---------------------------------------------------------------------------
// OS key sources
// ---------------------------------------------------------------------------

let linuxSecretCache;

export function getLinuxChromeSecret() {
  if (linuxSecretCache !== undefined) return linuxSecretCache;
  let secret = null;
  try {
    const tool = spawnSync("secret-tool", ["lookup", "application", "chrome"], {
      encoding: "utf8", timeout: 4000, stdio: ["ignore", "pipe", "ignore"],
    });
    if (!tool.error && tool.status === 0 && String(tool.stdout || "").trim()) {
      secret = String(tool.stdout).trim();
    }
  } catch {}
  if (!secret) {
    try {
      // python3-gi ships with Ubuntu desktop and talks to the same Secret
      // Service item Chrome stores "Chrome Safe Storage" in. The script has no
      // user-controlled input and prints only a base64-encoded secret.
      const script = [
        "import base64,sys",
        "try:",
        " import gi",
        " gi.require_version('Secret','1')",
        " from gi.repository import Secret",
        " schema=Secret.Schema.new('chrome_libsecret_os_crypt_password_v2', Secret.SchemaFlags.NONE, {'application': Secret.SchemaAttributeType.STRING})",
        " p=Secret.password_lookup_sync(schema, {'application': 'chrome'}, None)",
        " if p: sys.stdout.write(base64.b64encode(p.encode('utf-8')).decode())",
        "except Exception:",
        " pass",
      ].join("\n");
      const py = spawnSync("python3", ["-c", script], {
        encoding: "utf8", timeout: 6000, stdio: ["ignore", "pipe", "ignore"],
      });
      if (!py.error && py.status === 0 && String(py.stdout || "").trim()) {
        const decoded = Buffer.from(String(py.stdout).trim(), "base64").toString("utf8");
        if (decoded) secret = decoded;
      }
    } catch {}
  }
  linuxSecretCache = secret;
  return secret;
}

export function getMacChromeSecret() {
  for (const args of [
    ["find-generic-password", "-w", "-s", "Chrome Safe Storage", "-a", "Chrome"],
    ["find-generic-password", "-w", "-s", "Chrome Safe Storage"],
  ]) {
    try {
      const r = spawnSync("security", args, { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] });
      if (!r.error && r.status === 0 && String(r.stdout || "").trim()) return String(r.stdout).trim();
    } catch {}
  }
  return null;
}

const windowsKeyCache = new Map();

export function getWindowsChromiumKey(localStatePath) {
  if (!localStatePath) return null;
  if (windowsKeyCache.has(localStatePath)) return windowsKeyCache.get(localStatePath);
  let key = null;
  try {
    const raw = JSON.parse(readFileSync(localStatePath, "utf8"));
    const encoded = raw?.os_crypt?.encrypted_key;
    if (encoded) {
      let buf = Buffer.from(String(encoded), "base64");
      if (buf.subarray(0, 5).toString("latin1") === "DPAPI") buf = buf.subarray(5);
      const b64 = buf.toString("base64");
      const ps = "Add-Type -AssemblyName System.Security; " +
        "$b=[Convert]::FromBase64String('" + b64 + "'); " +
        "$p=[System.Security.Cryptography.ProtectedData]::Unprotect($b,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser); " +
        "[Convert]::ToBase64String($p)";
      const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], {
        encoding: "utf8", timeout: 8000, windowsHide: true, stdio: ["ignore", "pipe", "ignore"],
      });
      if (!r.error && r.status === 0 && String(r.stdout || "").trim()) {
        key = Buffer.from(String(r.stdout).trim(), "base64");
      }
    }
  } catch {}
  windowsKeyCache.set(localStatePath, key);
  return key;
}

// ---------------------------------------------------------------------------
// Browser profile discovery and cookie extraction
// ---------------------------------------------------------------------------

function safeStat(path) {
  try { return statSync(path); } catch { return null; }
}

function mtimeOf(path) {
  return safeStat(path)?.mtimeMs || 0;
}

function chromiumUserDataDirs(platform, env, home) {
  const dirs = [];
  if (platform === "win32") {
    const local = env.LOCALAPPDATA || join(home, "AppData", "Local");
    dirs.push({ browser: "Chrome", dir: join(local, "Google", "Chrome", "User Data") });
    dirs.push({ browser: "Edge", dir: join(local, "Microsoft", "Edge", "User Data") });
    dirs.push({ browser: "Brave", dir: join(local, "BraveSoftware", "Brave-Browser", "User Data") });
    dirs.push({ browser: "Chromium", dir: join(local, "Chromium", "User Data") });
  } else if (platform === "darwin") {
    const app = join(home, "Library", "Application Support");
    dirs.push({ browser: "Chrome", dir: join(app, "Google", "Chrome") });
    dirs.push({ browser: "Edge", dir: join(app, "Microsoft Edge") });
    dirs.push({ browser: "Brave", dir: join(app, "BraveSoftware", "Brave-Browser") });
    dirs.push({ browser: "Chromium", dir: join(app, "Chromium") });
  } else {
    const cfg = env.XDG_CONFIG_HOME || join(home, ".config");
    dirs.push({ browser: "Chrome", dir: join(cfg, "google-chrome") });
    dirs.push({ browser: "Chromium", dir: join(cfg, "chromium") });
    dirs.push({ browser: "Brave", dir: join(cfg, "BraveSoftware", "Brave-Browser") });
    dirs.push({ browser: "Edge", dir: join(cfg, "microsoft-edge") });
    dirs.push({ browser: "Vivaldi", dir: join(cfg, "vivaldi") });
    dirs.push({ browser: "Chrome", dir: join(home, ".var", "app", "com.google.Chrome", "config", "google-chrome") });
    dirs.push({ browser: "Chromium", dir: join(home, ".var", "app", "org.chromium.Chromium", "config", "chromium") });
  }
  return dirs.filter((d) => existsSync(d.dir));
}

function chromiumStores(platform, env, home) {
  const out = [];
  for (const { browser, dir } of chromiumUserDataDirs(platform, env, home)) {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (entry.name !== "Default" && !/^Profile \d+$/.test(entry.name)) continue;
      const base = join(dir, entry.name);
      const candidates = [join(base, "Network", "Cookies"), join(base, "Cookies")].filter((p) => existsSync(p));
      if (!candidates.length) continue;
      candidates.sort((a, b) => mtimeOf(b) - mtimeOf(a));
      out.push({
        type: "chromium",
        browser,
        profile: entry.name,
        cookiesPath: candidates[0],
        localStatePath: join(dir, "Local State"),
      });
    }
  }
  return out;
}

function firefoxStores(platform, env, home) {
  const bases = [];
  if (platform === "win32") {
    bases.push(join(env.APPDATA || join(home, "AppData", "Roaming"), "Mozilla", "Firefox", "Profiles"));
  } else if (platform === "darwin") {
    bases.push(join(home, "Library", "Application Support", "Firefox", "Profiles"));
  } else {
    bases.push(join(home, ".mozilla", "firefox"));
    bases.push(join(home, "snap", "firefox", "common", ".mozilla", "firefox"));
    bases.push(join(home, ".var", "app", "org.mozilla.firefox", ".mozilla", "firefox"));
  }
  const out = [];
  for (const base of bases) {
    let entries;
    try { entries = readdirSync(base, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const sqlite = join(base, entry.name, "cookies.sqlite");
      if (existsSync(sqlite)) out.push({ type: "firefox", browser: "Firefox", profile: entry.name, cookiesPath: sqlite });
    }
  }
  return out;
}

export function listCookieStores({ platform = process.platform, env = process.env, home = homedir() } = {}) {
  const stores = [...chromiumStores(platform, env, home), ...firefoxStores(platform, env, home)];
  stores.sort((a, b) => mtimeOf(b.cookiesPath) - mtimeOf(a.cookiesPath));
  return stores.slice(0, 16);
}

function readRows(store, now) {
  const db = openSqliteDatabase(store.cookiesPath);
  const rows = [];
  if (store.type === "firefox") {
    if (!db.hasTable("moz_cookies")) return rows;
    const table = db.tableRows("moz_cookies");
    for (const row of table.rows) {
      if (String(row.name || "") !== SYBIL_COOKIE_NAME) continue;
      const host = String(row.host || "").toLowerCase();
      if (host !== "sybil.com" && !host.endsWith(".sybil.com")) continue;
      const expiry = Number(row.expiry || 0);
      const expiresAt = expiry > 0 ? expiry * 1000 : 0;
      if (expiresAt && expiresAt <= now) continue;
      rows.push({ host, name: String(row.name), value: String(row.value || ""), expiresAt });
    }
    return rows;
  }
  if (!db.hasTable("cookies")) return rows;
  const table = db.tableRows("cookies");
  for (const row of table.rows) {
    if (String(row.name || "") !== SYBIL_COOKIE_NAME) continue;
    const host = String(row.host_key || "").toLowerCase();
    if (host !== "sybil.com" && !host.endsWith(".sybil.com")) continue;
    const rawExpiry = Number(row.expires_utc || 0);
    const expiresAt = rawExpiry > 0 ? (rawExpiry / 1e6 - 11644473600) * 1000 : 0;
    if (expiresAt && expiresAt <= now) continue;
    rows.push({
      host,
      name: String(row.name),
      value: typeof row.value === "string" ? row.value : "",
      encrypted: Buffer.isBuffer(row.encrypted_value) ? row.encrypted_value : null,
      expiresAt,
    });
  }
  return rows;
}

function decryptChromeRow(store, row, platform, deps) {
  if (row.value) return row.value;
  const encrypted = row.encrypted;
  if (!encrypted || !encrypted.length) return "";
  const prefix = encrypted.subarray(0, 3).toString("latin1");
  if (prefix === "v20") {
    throw unsupportedEncryption("Chrome app-bound cookie encryption (v20) is not readable; paste the cookie manually");
  }
  if (prefix !== "v10" && prefix !== "v11") {
    if (platform === "win32") {
      // Very old Chrome on Windows encrypted the whole value with DPAPI.
      const key = deps.getWindowsKey(store.localStatePath);
      if (!key) return "";
    }
    throw new Error("Unsupported cookie encryption format");
  }
  if (platform === "win32") {
    const key = deps.getWindowsKey(store.localStatePath);
    if (!key) throw keyError("Chrome cookie key is not available (DPAPI)");
    try {
      return decryptChromiumAesGcm(encrypted, key, row.host);
    } catch {
      throw keyError("Could not decrypt Chrome cookie with the Windows DPAPI key");
    }
  }
  if (platform === "darwin") {
    const secret = deps.getMacSecret();
    if (!secret) throw keyError("Chrome Safe Storage key is not available in the macOS Keychain");
    const key = deriveChromiumKey(secret, 1003);
    try {
      return decryptChromiumAesCbc(encrypted, key, row.host);
    } catch {
      throw keyError("Could not decrypt Chrome cookie with the Keychain key");
    }
  }
  const secret = deps.getLinuxSecret();
  if (secret) {
    const key = deriveChromiumKey(secret, 1);
    try {
      return decryptChromiumAesCbc(encrypted, key, row.host);
    } catch {}
  }
  // Basic password store fallback (Chrome started without a keyring).
  try {
    return decryptChromiumAesCbc(encrypted, deriveChromiumKey("peanuts", 1), row.host);
  } catch {}
  if (!secret) throw keyError("Chrome Safe Storage key is not available in the system keyring");
  throw keyError("Could not decrypt Chrome cookie with the keyring key");
}

export function readSybilCookiesFromBrowsers(options = {}) {
  const platform = options.platform || process.platform;
  const env = options.env || process.env;
  const home = options.home || homedir();
  const now = options.now || Date.now();
  const stores = options.stores || listCookieStores({ platform, env, home });
  const deps = {
    getLinuxSecret: options.getLinuxSecret || getLinuxChromeSecret,
    getMacSecret: options.getMacSecret || getMacChromeSecret,
    getWindowsKey: options.getWindowsKey || getWindowsChromiumKey,
  };
  const cookies = [];
  const errors = [];
  let keyErrorText = "";
  for (const store of stores) {
    let rows;
    try {
      rows = readRows(store, now);
    } catch (err) {
      errors.push({ browser: store.browser, profile: store.profile, message: err?.message || String(err) });
      continue;
    }
    for (const row of rows) {
      try {
        const value = store.type === "firefox" ? row.value : decryptChromeRow(store, row, platform, deps);
        if (!value) continue;
        cookies.push({
          value,
          browser: store.browser,
          profile: store.profile,
          expiresAt: row.expiresAt || 0,
        });
      } catch (err) {
        if (err?.code === "KEY_UNAVAILABLE" || err?.code === "APP_BOUND_ENCRYPTION") {
          keyErrorText = err.message;
        }
        errors.push({ browser: store.browser, profile: store.profile, message: err?.message || String(err) });
      }
    }
  }
  const seen = new Set();
  const unique = [];
  for (const cookie of cookies) {
    if (seen.has(cookie.value)) continue;
    seen.add(cookie.value);
    unique.push(cookie);
  }
  return { ok: true, cookies: unique, errors, keyError: keyErrorText, stores: stores.length };
}

// ---------------------------------------------------------------------------
// Sybil web-session HTTP client
// ---------------------------------------------------------------------------

export const SYBIL_ORIGIN = "https://sybil.com";

export function sybilCookieHeader(value) {
  return `${SYBIL_COOKIE_NAME}=${String(value || "")}`;
}

async function readJsonSafe(res) {
  try { return await res.json(); } catch { return null; }
}

function upstreamError(data, status, stage = "sybil_web") {
  const errObj = data?.error || {};
  const message = String(errObj.message || data?.message || `Sybil HTTP ${status}`);
  const err = new Error(message);
  err.status = status;
  err.code = String(errObj.code || errObj.metadata?.reason || errObj.type || "");
  err.reason = String(errObj.metadata?.reason || errObj.code || "");
  err.metadata = errObj.metadata || null;
  err.stage = stage;
  return err;
}

export async function validateSybilCookie(cookie, { fetchImpl = fetch, signal } = {}) {
  if (!cookie) {
    const err = new Error("Sign in to Sybil again");
    err.status = 401;
    err.stage = "sybil_session";
    throw err;
  }
  const res = await fetchImpl(SYBIL_ORIGIN + "/api/account/me", {
    method: "GET",
    headers: {
      Accept: "application/json",
      Cookie: sybilCookieHeader(cookie),
      Origin: SYBIL_ORIGIN,
      Referer: SYBIL_ORIGIN + "/chat",
    },
    signal,
  });
  const data = await readJsonSafe(res);
  if (!res.ok) {
    if (res.status === 401 || res.status === 403) {
      const err = new Error(data?.error?.message || "Your Sybil session ended. Sign in again to continue.");
      err.status = 401;
      err.code = "signed_in";
      err.stage = "sybil_session";
      throw err;
    }
    throw upstreamError(data, res.status, "sybil_session");
  }
  return {
    id: String(data?.id || ""),
    email: String(data?.email || ""),
    name: String(data?.name || ""),
    plan: String(data?.plan || ""),
    credits: String(data?.credits ?? ""),
  };
}

export async function mintSybilWebGrant(cookie, { fetchImpl = fetch, signal } = {}) {
  if (!cookie) {
    const err = new Error("Sign in to Sybil again");
    err.status = 401;
    err.stage = "sybil_session";
    throw err;
  }
  const res = await fetchImpl(SYBIL_ORIGIN + "/api/inference/session", {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      Cookie: sybilCookieHeader(cookie),
      Origin: SYBIL_ORIGIN,
      Referer: SYBIL_ORIGIN + "/chat",
    },
    body: "{}",
    signal,
  });
  const data = await readJsonSafe(res);
  if (res.status === 401) {
    const err = new Error(data?.error?.message || "Your session ended. Sign in again to continue.");
    err.status = 401;
    err.code = "signed_out";
    err.stage = "sybil_session";
    throw err;
  }
  if (!res.ok || !data?.token || !data?.endpoint) {
    throw upstreamError(data, res.ok ? 502 : res.status, "sybil_session");
  }
  return {
    endpoint: String(data.endpoint),
    token: String(data.token),
    expiresIn: Number(data.expiresIn) || 30,
    maxRequestBytes: Number(data.maxRequestBytes) || 32 * 1024 * 1024,
  };
}

export function extractCookieFromInput(input) {
  const raw = String(input || "").trim();
  if (!raw) throw new Error("Sybil session cookie is not valid");
  let value = raw;
  const match = raw.match(new RegExp("(?:^|[;\\s])" + SYBIL_COOKIE_NAME + "=([^;\\s]+)"));
  if (match) value = match[1];
  else if (raw.includes(";") && raw.includes("=")) {
    const m2 = raw.match(/=([^;\s]+)/);
    if (m2) value = m2[1];
  }
  value = value.replace(/^["']|["']$/g, "").trim();
  if (!/^[A-Za-z0-9._~-]{16,512}$/.test(value)) {
    throw new Error("Sybil session cookie is not valid");
  }
  return value;
}
