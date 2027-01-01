// Route Chromium page traffic through a relay using CDP Fetch interception.
// Every in-scope http(s) request the page makes is forwarded through the relay
// and the response is fulfilled back into the page as raw binary, preserving
// method, request headers/body, upstream status, response headers and every
// Set-Cookie header. Transport headers that no longer match the decoded body
// (content-encoding / content-length / transfer-encoding) are stripped.
// Out-of-scope hosts, loopback addresses and non-HTTP schemes pass through
// untouched; WebSocket upgrades are not part of the Fetch domain and stay
// direct. Every paused request is always resolved (fulfil, continue or fail)
// so a page can never be left hanging on a paused request.
import { relayFetch } from "./relays.js";

const LOOPBACK = /^(localhost|127\.0\.0\.1|\[::1\]|::1)(:\d+)?$/i;
export const QWENWORK_HOST_SCOPE = [/(^|\.)qwenwork\.ai$/i];
const STRIP_RESPONSE_HEADERS = new Set(["content-encoding", "content-length", "transfer-encoding", "connection", "keep-alive"]);

function responseHeaderArray(headers) {
  const out = [];
  if (!headers) return out;
  const push = (name, value) => {
    if (value === undefined || value === null) return;
    out.push({ name: String(name), value: String(value) });
  };
  let cookieCount = 0;
  if (typeof headers.getSetCookie === "function") {
    try {
      const cookies = headers.getSetCookie();
      if (Array.isArray(cookies)) for (const cookie of cookies) { push("set-cookie", cookie); cookieCount += 1; }
    } catch {}
  }
  headers.forEach((value, name) => {
    const lower = String(name).toLowerCase();
    if (lower === "set-cookie") {
      if (!cookieCount) push("set-cookie", value);
      return;
    }
    if (STRIP_RESPONSE_HEADERS.has(lower)) return;
    push(name, value);
  });
  return out;
}

export async function attachRelayInterception(cdp, {
  relay,
  relayLabel = "",
  log = () => {},
  fetchImpl = null,
  hostScope = QWENWORK_HOST_SCOPE,
  timeoutMs = 45000,
  logStatus = 400,
  maxStatusLogs = 16,
} = {}) {
  if (!cdp || !relay || !relay.url) throw new Error("Relay interception needs a CDP client and a relay");
  const stats = { served: 0, failed: 0, fallback: 0, skipped: 0, bytes: 0, statusErrors: 0, lastError: "", lastUrl: "" };
  const rules = Array.isArray(hostScope) ? hostScope : [hostScope];
  const inScope = (host) => rules.some((rule) => (rule instanceof RegExp ? rule.test(host) : String(host).endsWith(String(rule))));
  let active = true;
  let statusLogged = 0;
  const note = (message) => {
    if (statusLogged >= maxStatusLogs) return;
    statusLogged += 1;
    try { log(message); } catch {}
  };

  const handle = async (params) => {
    const requestId = params.requestId;
    const req = params.request || {};
    const url = String(req.url || "");
    let settled = false;
    const continueRequest = async () => {
      if (settled) return;
      settled = true;
      try { await cdp.send("Fetch.continueRequest", { requestId }, 8000); } catch {}
    };
    try {
      let parsed;
      try { parsed = new URL(url); } catch { await continueRequest(); return; }
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") { await continueRequest(); return; }
      if (LOOPBACK.test(parsed.host) || !inScope(parsed.hostname)) {
        stats.skipped += 1;
        await continueRequest();
        return;
      }
      const method = String(req.method || "GET").toUpperCase();
      const headers = {};
      for (const [key, value] of Object.entries(req.headers || {})) {
        if (/^(host|content-length|connection|accept-encoding|x-fg-)/i.test(key)) continue;
        headers[key] = value;
      }
      let body;
      if (method !== "GET" && method !== "HEAD") {
        if (req.postData !== undefined && req.postData !== null) body = req.postData;
        else if (req.hasPostData) {
          try {
            const rb = await cdp.send("Fetch.getRequestBody", { requestId }, 5000);
            if (rb && typeof rb.body === "string") body = rb.base64Encoded ? Buffer.from(rb.body, "base64") : rb.body;
          } catch {}
        }
      }
      stats.lastUrl = url;
      let res;
      try {
        res = await relayFetch(relay, { url, method, headers, body, timeoutMs, ...(fetchImpl ? { fetchImpl } : {}) });
      } catch (err) {
        stats.failed += 1;
        stats.fallback += 1;
        stats.lastError = String(err?.message || err).slice(0, 200);
        note(`relay error for ${parsed.hostname}${parsed.pathname}: ${stats.lastError} (falling back to direct)`);
        await continueRequest();
        return;
      }
      const buf = Buffer.from(await res.arrayBuffer());
      if (res.status >= logStatus) {
        stats.statusErrors += 1;
        const kind = params.resourceType ? ` [${params.resourceType}]` : "";
        note(`relay HTTP ${res.status}${kind} ${method} ${parsed.hostname}${parsed.pathname.slice(0, 80)}`);
      }
      if (settled) return;
      settled = true;
      try {
        await cdp.send("Fetch.fulfillRequest", {
          requestId,
          responseCode: res.status,
          responseHeaders: responseHeaderArray(res.headers),
          body: buf.toString("base64"),
        }, 30000);
        stats.served += 1;
        stats.bytes += buf.length;
      } catch (err) {
        stats.failed += 1;
        stats.lastError = String(err?.message || err).slice(0, 200);
        settled = false;
        note(`relay fulfil failed for ${parsed.hostname}${parsed.pathname.slice(0, 80)}: ${stats.lastError}`);
        await continueRequest();
      }
    } catch (err) {
      stats.failed += 1;
      stats.lastError = String(err?.message || err).slice(0, 200);
      await continueRequest();
    }
  };

  const listener = (msg) => {
    if (!active || !msg || msg.method !== "Fetch.requestPaused") return;
    const params = msg.params || {};
    void handle(params).catch(() => {});
  };
  cdp.on("event", listener);
  await cdp.send("Fetch.enable", { patterns: [{ urlPattern: "*", requestStage: "Request" }] }, 15000);
  try { log(`relay scope: ${rules.map((r) => String(r)).join(", ")}`); } catch {}

  return {
    stats: () => ({ ...stats }),
    label: relayLabel || relay.name || relay.id,
    async detach() {
      if (!active) return;
      active = false;
      try { cdp.removeListener("event", listener); } catch {}
      try { await cdp.send("Fetch.disable", {}, 5000); } catch {}
    },
  };
}
