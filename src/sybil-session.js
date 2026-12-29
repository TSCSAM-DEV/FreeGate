// Sybil browser-session store and web-chat request bridge.
//
// Sybil's web chat authenticates with a signed-in browser session cookie
// (__Host-sybilx-session), then mints a short-lived grant from
// /api/inference/session for /hub/chat/completions. No API key or CLI token is
// used: the account uses the same web session as sybil.com/chat, so the
// new-account API hold does not apply. The cookie is stored only in this
// machine's data directory with 0600 permissions.

import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FIXED_MODEL } from "./providers.js";
import { dataDir } from "./state.js";
import { SYBIL_MODEL, toSybilWebBody, translateSybilWebFrame } from "./sybil.js";
import {
  SYBIL_ORIGIN,
  mintSybilWebGrant,
  validateSybilCookie,
} from "./sybil-browser-session.js";

function sessionsPath() {
  return join(dataDir(), "sybil-session.json");
}

function legacyOAuthPath() {
  return join(dataDir(), "sybil-oauth.json");
}

export function loadSybilSessions() {
  try {
    const raw = JSON.parse(readFileSync(sessionsPath(), "utf8"));
    return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  } catch {
    return {};
  }
}

function saveSybilSessions(all) {
  const dir = dataDir();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = sessionsPath();
  const tmp = file + ".tmp-" + process.pid;
  writeFileSync(tmp, JSON.stringify(all), { mode: 0o600 });
  try { chmodSync(tmp, 0o600); } catch {}
  renameSync(tmp, file);
}

export function getSybilSession(accountId) {
  return loadSybilSessions()[String(accountId || "")] || null;
}

export function storeSybilSession(accountId, session) {
  const all = loadSybilSessions();
  all[String(accountId)] = {
    cookie: String(session.cookie || ""),
    sybilAccountId: String(session.sybilAccountId || ""),
    email: String(session.email || ""),
    name: String(session.name || ""),
    savedAt: Date.now(),
  };
  saveSybilSessions(all);
  return all[String(accountId)];
}

export function clearSybilSession(accountId) {
  const all = loadSybilSessions();
  if (!(String(accountId) in all)) return false;
  delete all[String(accountId)];
  saveSybilSessions(all);
  return true;
}

// The old CLI OAuth key store is removed: Sybil accounts no longer use an API
// key. Delete the file so no stale hub_... credential stays on disk.
export function removeLegacySybilOAuth() {
  const file = legacyOAuthPath();
  if (!existsSync(file)) return false;
  try { unlinkSync(file); } catch {}
  return true;
}

export function maskEmail(email) {
  const raw = String(email || "").trim();
  if (!raw) return "";
  const at = raw.indexOf("@");
  if (at <= 0) return raw.slice(0, 1) + "***";
  return raw.slice(0, 1) + "***" + raw.slice(at);
}

export async function importSybilCookie(cookie, { fetchImpl = fetch, signal = AbortSignal.timeout(15000) } = {}) {
  const account = await validateSybilCookie(cookie, { fetchImpl, signal });
  return {
    cookie,
    sybilAccountId: account.id,
    email: account.email,
    name: account.name,
    label: maskEmail(account.email) || "Sybil account",
  };
}

export function extractSybilError(data, status) {
  const errObj = data?.error || {};
  const message = String(errObj.message || data?.message || `Sybil Hub HTTP ${status}`);
  const err = new Error(message);
  err.status = status;
  err.code = String(errObj.code || errObj.metadata?.reason || "");
  err.reason = String(errObj.metadata?.reason || "");
  err.metadata = errObj.metadata || null;
  err.stage = "upstream_response";
  return err;
}

function grantFetchError(err) {
  if (err?.status) return err;
  const wrapped = new Error(err?.message || "Sybil network error");
  wrapped.status = 0;
  wrapped.stage = err?.stage || "sybil_session";
  return wrapped;
}

export function createSybilSessionBridge({ getSession = getSybilSession, fetchImpl = fetch } = {}) {
  const grants = new Map();

  function invalidate(accountId) {
    grants.delete(String(accountId || ""));
  }

  async function grantFor(account, signal, force = false) {
    const session = getSession(account.id);
    if (!session?.cookie) {
      const err = new Error("Please sign in to Sybil again");
      err.status = 401;
      err.code = "signed_in";
      err.stage = "sybil_session";
      throw err;
    }
    const key = String(account.id);
    const now = Date.now();
    const cached = grants.get(key);
    if (!force && cached && now - cached.at < Math.min(20000, Math.max(1000, cached.grant.expiresIn * 1000 - 5000))) {
      return cached.grant;
    }
    let grant;
    try {
      grant = await mintSybilWebGrant(session.cookie, { fetchImpl, signal: signal || AbortSignal.timeout(15000) });
    } catch (err) {
      throw grantFetchError(err);
    }
    grants.set(key, { grant, at: now });
    return grant;
  }

  async function sendOnce(account, grant, payload, { signal, stream, uuid }) {
    const res = await fetchImpl(grant.endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Authorization: "Bearer " + grant.token,
        "X-Session-ID": uuid,
      },
      body: JSON.stringify(payload),
      signal,
    });
    return res;
  }

  async function call(account, body, { stream = false, signal, onUsage } = {}) {
    const payload = toSybilWebBody(body, SYBIL_MODEL);
    payload.stream = Boolean(stream);
    if (stream) payload.stream_options = { ...(payload.stream_options || {}), include_usage: true };
    else delete payload.stream_options;
    const uuid = randomUUID();
    let res;
    let refreshed = false;
    for (;;) {
      const grant = await grantFor(account, signal, refreshed);
      try {
        res = await sendOnce(account, grant, payload, { signal, stream, uuid });
      } catch (err) {
        throw grantFetchError(err);
      }
      if (res.status === 401 && !refreshed) {
        refreshed = true;
        invalidate(account.id);
        try { await res.body?.cancel?.(); } catch {}
        continue;
      }
      break;
    }
    if (!res.ok) {
      const data = await res.json().catch(() => null);
      if (res.status === 401) {
        const err = extractSybilError(data, res.status);
        err.code = err.code || "signed_in";
        err.stage = "sybil_session";
        throw err;
      }
      throw extractSybilError(data, res.status);
    }
    if (!stream) {
      const data = await res.json();
      if (data?.error) throw extractSybilError(data, Number(data.error.code) || 502);
      return { body: { ...data, model: FIXED_MODEL }, servedModel: SYBIL_MODEL, accountId: account.id };
    }
    return {
      stream: true,
      response: res,
      accountId: account.id,
      pipe: async (clientRes) => {
        const { pipeSse } = await import("./utils.js");
        return pipeSse(res.body, clientRes, {
          model: FIXED_MODEL,
          signal,
          onUsage,
          transformFrame: (obj, model) => translateSybilWebFrame(obj, model),
        });
      },
    };
  }

  return { call, invalidate };
}

export { SYBIL_ORIGIN };
