// Relay engine for the Proxy Network subsystem. A relay is a small serverless
// endpoint that forwards a request to a target URL on behalf of FreeGate using
// a shared per-relay token. The forwarding contract is deliberately simple:
//
//   request  -> x-fg-relay-token: <token>, x-fg-target: <absolute target URL>
//               method, body and end-to-end headers are forwarded as-is
//   response -> upstream status, headers and body (streamed when possible)
//
// Vercel is the first deploy target; the platform adapters below make adding
// Cloudflare Workers, Netlify or Deno Deploy a matter of another entry.

const RELAY_TOKEN_HEADER = "x-fg-relay-token";
const RELAY_TARGET_HEADER = "x-fg-target";

// The Vercel serverless relay function (api/relay.js). Self-contained CommonJS
// with no npm dependencies.
export const VERCEL_RELAY_TEMPLATE = `"use strict";
const http = require("http");
const https = require("https");
const zlib = require("zlib");
const { URL } = require("url");

const DROP_REQUEST = /^(host|connection|keep-alive|proxy-.*|te|trailer|transfer-encoding|upgrade|x-fg-.*|content-length|accept-encoding|x-forwarded-.*|x-real-ip|forwarded|true-client-ip|x-client-ip|x-vercel-.*|cf-.*|cdn-loop|x-nf-.*|via|x-middleware-subrequest|x-invocation-id)$/i;
const DROP_RESPONSE = /^(connection|keep-alive|transfer-encoding|content-length|content-encoding|x-powered-by|cache-control|expires|age|etag|last-modified|vary|content-md5|ali-swift-global-savetime|eagleid|x-vercel-.*)$/i;

module.exports = async function freegateRelay(req, res) {
  const expected = process.env.FREEGATE_RELAY_TOKEN || "";
  const given = String(req.headers["x-fg-relay-token"] || "");
  if (!expected || given !== expected) {
    res.statusCode = 401;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ error: "unauthorized" }));
    return;
  }
  if (req.method === "CONNECT") {
    res.statusCode = 501;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ error: "relays do not support raw CONNECT tunnels" }));
    return;
  }
  let target;
  try {
    target = new URL(String(req.headers["x-fg-target"] || ""));
  } catch {
    res.statusCode = 400;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ error: "invalid x-fg-target" }));
    return;
  }
  if (target.protocol !== "http:" && target.protocol !== "https:") {
    res.statusCode = 400;
    res.end("unsupported target protocol");
    return;
  }
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = Buffer.concat(chunks);
  const headers = {};
  for (const [key, value] of Object.entries(req.headers)) {
    if (DROP_REQUEST.test(key)) continue;
    headers[key] = value;
  }
  headers.host = target.host;
  headers["accept-encoding"] = "identity";
  if (body.length) headers["content-length"] = String(body.length);
  const transport = target.protocol === "https:" ? https : http;
  const upstream = transport.request({
    protocol: target.protocol,
    hostname: target.hostname,
    port: target.port || undefined,
    path: target.pathname + target.search,
    method: req.method,
    headers,
  }, (up) => {
    res.statusCode = up.statusCode || 502;
    for (const [key, value] of Object.entries(up.headers)) {
      if (DROP_RESPONSE.test(key)) continue;
      try { res.setHeader(key, value); } catch {}
    }
    res.setHeader("x-fg-relay-runtime", "vercel");
    // Never let the Vercel edge cache a relayed response: the relay URL is a
    // single endpoint whose real target lives in the x-fg-target header, so a
    // cached response would be served for unrelated targets.
    res.setHeader("cache-control", "no-store");
    res.setHeader("cdn-cache-control", "no-store");
    res.setHeader("vercel-cdn-cache-control", "no-store");
    if (String(up.headers["content-type"] || "").includes("text/event-stream")) {
      res.setHeader("cache-control", "no-cache, no-transform");
      try { res.flushHeaders(); } catch {}
    }
    // Decode any upstream compression ourselves. The relay strips
    // content-encoding/content-length from the response it hands back, so
    // forwarding compressed bytes would leave the body mislabeled and corrupt
    // text assets (JS/CSS/HTML) for browser clients.
    let stream = up;
    const encodings = String(up.headers["content-encoding"] || "").toLowerCase().split(",").map((v) => v.trim()).filter(Boolean);
    for (let i = encodings.length - 1; i >= 0; i--) {
      const enc = encodings[i];
      if (enc === "gzip" || enc === "x-gzip") stream = stream.pipe(zlib.createGunzip());
      else if (enc === "deflate") stream = stream.pipe(zlib.createInflate());
      else if (enc === "br") stream = stream.pipe(zlib.createBrotliDecompress());
    }
    stream.on("error", () => { try { res.destroy(); } catch {} });
    stream.pipe(res);
  });
  upstream.on("error", (err) => {
    if (!res.headersSent) res.statusCode = 502;
    try { res.end(JSON.stringify({ error: String((err && err.message) || err) })); } catch {}
  });
  if (body.length) upstream.write(body);
  upstream.end();
};
`;

export const VERCEL_REGIONS = [
  { code: "fra1", name: "Frankfurt" },
  { code: "iad1", name: "Washington, D.C." },
  { code: "sfo1", name: "San Francisco" },
  { code: "lhr1", name: "London" },
  { code: "cdg1", name: "Paris" },
  { code: "arn1", name: "Stockholm" },
  { code: "dub1", name: "Dublin" },
  { code: "cle1", name: "Cleveland" },
  { code: "pdx1", name: "Portland" },
  { code: "yul1", name: "Montréal" },
  { code: "gru1", name: "São Paulo" },
  { code: "sin1", name: "Singapore" },
  { code: "hnd1", name: "Tokyo" },
  { code: "kix1", name: "Osaka" },
  { code: "icn1", name: "Seoul" },
  { code: "hkg1", name: "Hong Kong" },
  { code: "bom1", name: "Mumbai" },
  { code: "syd1", name: "Sydney" },
  { code: "cpt1", name: "Cape Town" },
];

export function vercelRelayJson(runtime = "bun") {
  const config = { version: 2, functions: { "api/relay.js": { maxDuration: 60 } } };
  if (runtime === "bun") config.bunVersion = "1.x";
  return JSON.stringify(config, null, 2);
}

export const VERCEL_RELAY_VERCEL_JSON = vercelRelayJson("node");

export function normalizeRelayUrl(raw) {
  let text = String(raw || "").trim();
  if (!text) throw new Error("Relay URL is required");
  if (!/^https?:\/\//i.test(text)) text = "https://" + text;
  const url = new URL(text);
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("Relay URL must be http or https");
  return url.toString();
}

function buildUpstreamHeaders(headers) {
  const out = {};
  for (const [key, value] of Object.entries(headers || {})) {
    if (/^(host|content-length|connection|keep-alive|transfer-encoding|accept-encoding|x-fg-|x-forwarded-|x-real-ip|forwarded|via|cf-|cdn-loop)/i.test(key)) continue;
    if (value === undefined || value === null) continue;
    out[key] = value;
  }
  return out;
}

// Forward a request through a relay using the shared forwarding contract.
export async function relayFetch(relay, { url, method = "GET", headers = {}, body, signal, timeoutMs = 30000, fetchImpl = globalThis.fetch } = {}) {
  if (!relay || !relay.url) throw new Error("Relay URL is missing");
  if (!relay.token) throw new Error("Relay access token is missing");
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener("abort", onAbort, { once: true });
  }
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();
  try {
    const outHeaders = buildUpstreamHeaders(headers);
    outHeaders[RELAY_TOKEN_HEADER] = relay.token;
    outHeaders[RELAY_TARGET_HEADER] = String(url);
    const cacheBust = "__fgcb=" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    const relayEndpoint = relay.url + (relay.url.includes("?") ? "&" : "?") + cacheBust;
    return await fetchImpl(relayEndpoint, {
      method,
      headers: outHeaders,
      body: body === undefined || method === "GET" || method === "HEAD" ? undefined : body,
      signal: controller.signal,
      redirect: "manual",
    });
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener("abort", onAbort);
  }
}

// Verify a relay by asking it to fetch a tiny IP echo endpoint.
export async function probeRelay(relay, { url = "https://ifconfig.me/ip", timeoutMs = 20000, fetchImpl = globalThis.fetch } = {}) {
  const started = Date.now();
  const res = await relayFetch(relay, { url, timeoutMs, fetchImpl });
  const text = await res.text().catch(() => "");
  const ms = Date.now() - started;
  if (!res.ok) throw new Error(`Relay test failed with HTTP ${res.status}`);
  let ip = "";
  try { ip = String(JSON.parse(text).ip || "").trim(); } catch { ip = String(text || "").trim(); }
  if (!ip) throw new Error("Relay test did not return an exit IP");
  return { ip, ms, status: res.status, runtime: res.headers?.get?.("x-fg-relay-runtime") || "" };
}

// ---------------------------------------------------------------------------
// Deploy adapters
// ---------------------------------------------------------------------------

function vercelHeaders(token) {
  return { authorization: "Bearer " + token, "content-type": "application/json" };
}

async function vercelApi(path, { token, method = "GET", body, fetchImpl = globalThis.fetch, timeoutMs = 30000 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();
  try {
    const res = await fetchImpl("https://api.vercel.com" + path, {
      method,
      headers: vercelHeaders(token),
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
    });
    const text = await res.text().catch(() => "");
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch {}
    if (!res.ok) {
      const detail = data?.error?.message || data?.message || text.slice(0, 200) || `HTTP ${res.status}`;
      const err = new Error(`Vercel API: ${detail}`);
      err.status = res.status;
      err.code = data?.error?.code || "";
      err.body = data;
      throw err;
    }
    return data || {};
  } finally {
    clearTimeout(timer);
  }
}

function randomSlug(len = 6) {
  const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
  let out = "";
  for (let i = 0; i < len; i++) out += alphabet[Math.floor(Math.random() * alphabet.length)];
  return out;
}

export const RELAY_PLATFORMS = {
  vercel: {
    id: "vercel",
    label: "Vercel",
    // Creates a Vercel project, stores the relay token as an environment
    // variable, deploys the bundled relay template and waits for the
    // production deployment to become ready.
    async deploy({ token, name = "", relayToken, region = "", runtime = "bun", fetchImpl = globalThis.fetch, log = () => {}, pollMs = 2000, timeoutMs = 120000 } = {}) {
      if (!token) throw new Error("A Vercel API token is required");
      if (!relayToken) throw new Error("A relay access token is required");
      const regionCode = String(region || "").trim().toLowerCase();
      if (regionCode && !VERCEL_REGIONS.some((r) => r.code === regionCode)) throw new Error("Unknown Vercel region: " + regionCode);
      const base = String(name || "").trim().toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || `freegate-relay-${randomSlug()}`;
      const projectName = regionCode ? `${base}-${regionCode}`.slice(0, 52) : base.slice(0, 52);
      const runtimeMode = runtime === "node" ? "node" : "bun";
      log(`Vercel: creating project ${projectName}${regionCode ? ` in ${regionCode}` : ""}`);
      let project = null;
      try {
        const body = { name: projectName, framework: null };
        if (regionCode) body.serverlessFunctionRegion = regionCode;
        try {
          project = await vercelApi("/v10/projects", { token, method: "POST", fetchImpl, body });
        } catch (err) {
          if (Number(err.status) === 400 && regionCode) {
            project = await vercelApi("/v10/projects", { token, method: "POST", fetchImpl, body: { name: projectName, framework: null } });
          } else {
            throw err;
          }
        }
      } catch (err) {
        if (Number(err.status) === 409 || /already exists|ALREADY_EXISTS/i.test(String(err.message || ""))) {
          log(`Vercel: project ${projectName} already exists, reusing it`);
          project = null;
        } else {
          throw err;
        }
      }
      let projectId = project?.id || "";
      if (!projectId) {
        const existing = await vercelApi(`/v9/projects/${encodeURIComponent(projectName)}`, { token, fetchImpl });
        projectId = existing.id;
      }
      if (!projectId) throw new Error("Vercel did not return a project id");
      // Public relay: disable Vercel Authentication (the relay enforces its own
      // per-relay access token). Some accounts do not allow this; ignore errors.
      try {
        await vercelApi(`/v9/projects/${projectId}`, { token, method: "PATCH", fetchImpl, body: { ssoProtection: null } });
      } catch (err) {
        log("Vercel: could not disable deployment protection (" + String(err?.message || err) + ")");
      }
      try {
        await vercelApi(`/v10/projects/${projectId}/env`, {
          token, method: "POST", fetchImpl,
          body: { key: "FREEGATE_RELAY_TOKEN", value: relayToken, type: "encrypted", target: ["production", "preview"] },
        });
      } catch (err) {
        if (!/already exists|ENV_ALREADY_EXISTS/i.test(String(err.message || ""))) throw err;
        log("Vercel: relay token environment variable already configured, updating it");
        try {
          const envs = await vercelApi(`/v9/projects/${projectId}/env`, { token, fetchImpl });
          const list = Array.isArray(envs?.envs) ? envs.envs : [];
          const existing = list.find((entry) => entry.key === "FREEGATE_RELAY_TOKEN");
          if (existing) {
            await vercelApi(`/v9/projects/${projectId}/env/${existing.id}`, { token, method: "PATCH", fetchImpl, body: { value: relayToken } });
          }
        } catch (patchErr) {
          log("Vercel: could not update the existing relay token (" + String(patchErr?.message || patchErr) + ")");
        }
      }
      log("Vercel: uploading relay template");
      const deployment = await vercelApi("/v13/deployments", {
        token, method: "POST", fetchImpl,
        body: {
          name: projectName,
          project: projectId,
          target: "production",
          ...(regionCode ? { regions: [regionCode] } : {}),
          files: [
            { file: "api/relay.js", data: VERCEL_RELAY_TEMPLATE, encoding: "utf-8" },
            { file: "vercel.json", data: vercelRelayJson(runtimeMode), encoding: "utf-8" },
          ],
        },
      });
      const deploymentId = deployment?.id || deployment?.uid || "";
      if (!deploymentId) throw new Error("Vercel did not return a deployment id");
      const started = Date.now();
      for (;;) {
        const info = await vercelApi(`/v13/deployments/${encodeURIComponent(deploymentId)}`, { token, fetchImpl });
        const state = String(info.readyState || info.status || "");
        if (state === "READY") {
          const host = info.url || `${projectName}.vercel.app`;
          return {
            platform: "vercel",
            projectId,
            deploymentId,
            region: regionCode,
            runtime: runtimeMode,
            url: `https://${host}/api/relay`,
            origin: `https://${host}`,
          };
        }
        if (state === "ERROR" || state === "CANCELED") throw new Error(`Vercel deployment failed (${state})`);
        if (Date.now() - started > timeoutMs) throw new Error("Vercel deployment did not become ready in time");
        await new Promise((resolve) => setTimeout(resolve, pollMs));
      }
    },
  },
};

export function relayPlatformIds() {
  return Object.keys(RELAY_PLATFORMS);
}

// Validate a Vercel token and return the account identity (the token is never
// echoed back). Masked values are safe to show in the panel.
export async function vercelAccountInfo({ token, fetchImpl = globalThis.fetch } = {}) {
  if (!token) throw new Error("A Vercel API token is required");
  const user = await vercelApi("/v2/user", { token, fetchImpl });
  const u = user?.user || user || {};
  const email = String(u.email || "");
  const maskedEmail = email ? email.replace(/^(.).*(@.*)$/, "$1***$2") : "";
  return {
    username: String(u.username || u.name || ""),
    name: String(u.name || ""),
    email: maskedEmail,
    plan: String(u.plan || u.version || "hobby"),
    defaultRegion: String(u.defaultRegion || ""),
  };
}

export { RELAY_TOKEN_HEADER, RELAY_TARGET_HEADER };
