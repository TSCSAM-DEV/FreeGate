// Local browser panel handler, served by the same localhost server as the
// OpenAI-compatible proxy. Authenticates with the local token via an HttpOnly
// session cookie (set by the auto-opened URL) or an x-freegate-token header,
// enforces same-origin for browser requests, and redacts secrets from replies.

import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, normalize, sep } from "node:path";
import { safeEqual } from "./utils.js";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

function sendJson(res, status, value) {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(body);
}

function sendText(res, status, text, type = "text/plain; charset=utf-8") {
  res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
  res.end(text);
}

function cookieToken(req) {
  const raw = String(req.headers.cookie || "");
  for (const part of raw.split(";")) {
    const p = part.trim();
    if (p.startsWith("fg_session=")) {
      try { return decodeURIComponent(p.slice("fg_session=".length)); } catch { return ""; }
    }
  }
  return "";
}

function isLocalHostName(host) {
  const h = String(host || "").toLowerCase().split(":")[0];
  return h === "127.0.0.1" || h === "localhost" || h === "[::1]";
}

function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const o = new URL(origin);
    const h = String(req.headers.host || "");
    const oh = o.host.toLowerCase();
    return (isLocalHostName(oh) && oh === h.toLowerCase()) || (isLocalHostName(oh) && isLocalHostName(h));
  } catch {
    return false;
  }
}

function readJson(req, limit = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooBig = false;
    req.on("data", (c) => {
      size += c.length;
      if (size > limit) { tooBig = true; return; }
      chunks.push(c);
    });
    req.on("end", () => {
      if (tooBig) { const e = new Error("body too large"); e.status = 413; return reject(e); }
      const text = Buffer.concat(chunks).toString("utf8");
      if (!text) return resolve({});
      try { resolve(JSON.parse(text)); } catch { reject(new Error("invalid JSON")); }
    });
    req.on("error", reject);
  });
}

function maskSecret(value) {
  const s = String(value || "");
  if (!s) return "";
  if (s.length <= 8) return "••••";
  return s.slice(0, 4) + "••••" + s.slice(-4);
}

function redactString(text, secrets) {
  let out = String(text || "");
  for (const secret of secrets) {
    if (!secret || secret.length < 6) continue;
    if (out.includes(secret)) out = out.split(secret).join(maskSecret(secret));
  }
  out = out.replace(/fg-[A-Za-z0-9_-]{12,}/g, (m) => maskSecret(m));
  out = out.replace(/hub_[a-f0-9]{16,}/gi, (m) => maskSecret(m));
  out = out.replace(/sk-[A-Za-z0-9_-]{12,}/g, (m) => maskSecret(m));
  out = out.replace(/Bearer\s+[A-Za-z0-9._-]{12,}/g, "Bearer ••••");
  return out;
}

function collectSecrets(state) {
  const list = [state?.token];
  for (const accounts of Object.values(state?.accounts || {})) {
    if (!Array.isArray(accounts)) continue;
    for (const a of accounts) {
      if (a?.token) list.push(String(a.token));
    }
  }
  return list.filter(Boolean);
}

export function sanitizeForPanel(data, state) {
  const secrets = collectSecrets(state);
  const clean = JSON.parse(JSON.stringify(data ?? null));
  if (clean && typeof clean === "object") {
    if (typeof clean.token === "string") {
      clean.tokenMasked = maskSecret(clean.token);
      clean.token = clean.tokenMasked;
    }
    if (Array.isArray(clean.providers)) {
      for (const p of clean.providers) {
        for (const a of p.accounts || []) {
          const real = (state?.accounts?.[p.id] || []).find((x) => x.id === a.id);
          const key = real?.token || a.token || "";
          if (a && typeof a === "object") {
            delete a.token;
            if (key && key !== "[oauth]" && key !== "[session]") a.keyMasked = maskSecret(key);
            if (typeof a.lastError === "string") a.lastError = redactString(a.lastError, secrets);
            if (typeof a.errorReason === "string") a.errorReason = redactString(a.errorReason, secrets);
            if (typeof a.sessionEmail === "string") a.sessionEmail = redactString(a.sessionEmail, secrets);
          }
        }
      }
    }
    if (Array.isArray(clean.logs)) {
      for (const l of clean.logs) {
        for (const k of ["message", "error", "reason"]) {
          if (typeof l?.[k] === "string") l[k] = redactString(l[k], secrets);
        }
      }
    }
    if (typeof clean.update?.notes === "string") clean.update.notes = redactString(clean.update.notes, secrets);
  }
  return clean;
}

export function createPanelHandler({ getState, call, openPath, openExternal, dataDir, rendererRoot, version }) {
  async function handle(req, res, { url, path, method }) {
    const state = getState();
    if (path.startsWith("/v1/") || path === "/v1") return false;
    if (!isLocalHostName(req.headers.host)) {
      sendText(res, 403, "Forbidden host");
      return true;
    }
    if (method !== "GET" && method !== "HEAD" && !sameOrigin(req)) {
      sendJson(res, 403, { ok: false, error: "Origin not allowed" });
      return true;
    }

    if (path === "/api/health") {
      sendJson(res, 200, { ok: true, app: "FreeGate", version });
      return true;
    }

    if (path === "/api/sybil-login/status" && method === "GET") {
      // Public local-only endpoint for the login waiting tab. The random wait
      // id is the capability; no panel token is exposed in that tab URL.
      const id = String(url.searchParams.get("id") || "");
      const page = url.searchParams.get("page") === "1";
      try {
        const data = await call("sybil-login-status", { id, page });
        sendJson(res, 200, { ok: true, data });
      } catch (e) {
        sendJson(res, 200, { ok: false, error: redactString(e?.message || String(e), collectSecrets(state)) });
      }
      return true;
    }

    if (path === "/api/sybil-login/cancel" && method === "POST") {
      const body = await readJson(req).catch(() => ({}));
      try {
        const data = await call("sybil-login-cancel", { id: body.id, reason: body.reason });
        sendJson(res, 200, { ok: true, data });
      } catch (e) {
        sendJson(res, 200, { ok: false, error: redactString(e?.message || String(e), collectSecrets(state)) });
      }
      return true;
    }

    if (path === "/api/session" && method === "POST") {
      const body = await readJson(req);
      const token = String(body.token || "").trim();
      if (!safeEqual(token, state.token)) {
        sendJson(res, 401, { ok: false, error: "Invalid token" });
        return true;
      }
      res.writeHead(204, {
        "Set-Cookie": `fg_session=${encodeURIComponent(token)}; Path=/; Max-Age=2592000; HttpOnly; SameSite=Strict`,
        "Cache-Control": "no-store",
      });
      res.end();
      return true;
    }

    if (path === "/api/action" && method === "POST") {
      const payload = await readJson(req);
      const headerToken = String(req.headers["x-freegate-token"] || payload.token || cookieToken(req) || "").trim();
      if (!safeEqual(headerToken, state.token)) {
        sendJson(res, 401, { ok: false, error: "Unauthorized" });
        return true;
      }
      const action = String(payload.action || "");
      if (action === "open-data-folder") {
        if (openPath) openPath(dataDir);
        sendJson(res, 200, { ok: true, data: dataDir });
        return true;
      }
      if (action === "reveal-local-token") {
        sendJson(res, 200, { ok: true, data: state.token });
        return true;
      }
      try {
        const data = await call(action, payload.payload || {});
        sendJson(res, 200, { ok: true, data: sanitizeForPanel(data, state) });
      } catch (e) {
        sendJson(res, 200, { ok: false, error: redactString(e?.message || String(e), collectSecrets(state)) });
      }
      return true;
    }

    if (path === "/api/open-external" && method === "POST") {
      const payload = await readJson(req);
      const token = String(req.headers["x-freegate-token"] || payload.token || cookieToken(req) || "").trim();
      if (!safeEqual(token, state.token)) {
        sendJson(res, 401, { ok: false, error: "Unauthorized" });
        return true;
      }
      const target = String(payload.url || "");
      if (!/^https:\/\//i.test(target) && !/^http:\/\//i.test(target)) {
        sendJson(res, 400, { ok: false, error: "Invalid URL" });
        return true;
      }
      if (openExternal) await openExternal(target);
      sendJson(res, 200, { ok: true });
      return true;
    }

    if (method !== "GET" && method !== "HEAD") {
      sendText(res, 405, "Method not allowed");
      return true;
    }

    // Auto-open URL: /?token=<local token> sets the HttpOnly cookie then
    // redirects to the clean fixed panel address.
    if (path === "/" && typeof url.searchParams.get("token") === "string") {
      const token = String(url.searchParams.get("token") || "");
      if (safeEqual(token, state.token)) {
        res.writeHead(302, {
          Location: "/",
          "Set-Cookie": `fg_session=${encodeURIComponent(token)}; Path=/; Max-Age=2592000; HttpOnly; SameSite=Strict`,
          "Cache-Control": "no-store",
        });
        res.end();
        return true;
      }
    }

    if (path === "/" || path === "/index.html") {
      // The panel is local-only. The auto-opened `/?token=...` URL above sets
      // the HttpOnly session cookie; after that the fixed address works.
      // Without a session, show the login page instead of looping.
      const authed = safeEqual(cookieToken(req), state.token);
      if (!authed) {
        const login = join(rendererRoot, "login.html");
        if (existsSync(login)) {
          const html = readFileSync(login);
          res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Content-Length": html.length, "Cache-Control": "no-store" });
          res.end(method === "HEAD" ? undefined : html);
          return true;
        }
        sendText(res, 401, "Unauthorized");
        return true;
      }
    }

    let rel = path === "/" ? "/index.html" : path;
    try { rel = decodeURIComponent(rel); } catch { sendText(res, 400, "Bad path"); return true; }
    const target = normalize(join(rendererRoot, rel));
    if (!target.startsWith(rendererRoot + sep) && target !== rendererRoot) {
      sendText(res, 403, "Forbidden");
      return true;
    }
    if (!existsSync(target) || !statSync(target).isFile()) {
      sendText(res, 404, "Not found");
      return true;
    }
    const data = readFileSync(target);
    res.writeHead(200, {
      "Content-Type": MIME[extname(target).toLowerCase()] || "application/octet-stream",
      "Content-Length": data.length,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
    });
    res.end(method === "HEAD" ? undefined : data);
    return true;
  }

  return { handle };
}
