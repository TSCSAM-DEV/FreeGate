// Proxy Network subsystem: a standalone exit registry + router that manages
// Psiphon tunnels, relays (Vercel first, extensible) and custom proxies as
// interchangeable exits. Consumers (account generators today, provider API
// routing later) pick an exit through pickExit()/snapshot().
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto";
import { readFileSync as readFs, writeFileSync as writeFs } from "node:fs";
import http from "node:http";
import { createPsiphonManager } from "./psiphon.js";
import { createRelayBridge } from "./proxy-bridge.js";
import { normalizeRelayUrl, probeRelay, relayFetch, RELAY_PLATFORMS, relayPlatformIds, vercelAccountInfo, VERCEL_REGIONS } from "./relays.js";
import { parseProxyUrl, probeSocksExit } from "./socks.js";

const EXIT_TYPES = ["direct", "psiphon", "relay", "proxy"];

function networkSecretKey(dir) {
  const keyPath = join(dir, "secret.key");
  try {
    if (existsSync(keyPath)) {
      const buf = readFs(keyPath);
      if (buf.length === 32) return buf;
    }
  } catch {}
  const key = randomBytes(32);
  try { writeFileSync(keyPath, key, { mode: 0o600 }); } catch {}
  return key;
}

function encryptSecret(dir, plainText) {
  const key = networkSecretKey(dir);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([cipher.update(String(plainText), "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, data]).toString("base64");
}

function decryptSecret(dir, blob) {
  try {
    const key = networkSecretKey(dir);
    const raw = Buffer.from(String(blob || ""), "base64");
    if (raw.length < 28) return "";
    const iv = raw.subarray(0, 12);
    const tag = raw.subarray(12, 28);
    const data = raw.subarray(28);
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
  } catch { return ""; }
}

function defaultConfig() {
  return {
    version: 1,
    preferredExit: "direct",
    policy: { order: ["psiphon", "relays", "proxies", "direct"], retryOnBurn: true, healthTimeoutMs: 10000 },
    psiphon: { rotation: "round-robin", autoPool: false, poolSize: 4, selectedRegions: ["US", "DE"] },
    relays: [],
    proxies: [],
    tests: {},
  };
}

function normalizeConfig(raw) {
  const base = defaultConfig();
  const src = raw && typeof raw === "object" ? raw : {};
  return {
    ...base,
    preferredExit: typeof src.preferredExit === "string" ? src.preferredExit : base.preferredExit,
    policy: { ...base.policy, ...(src.policy && typeof src.policy === "object" ? src.policy : {}) },
    psiphon: { ...base.psiphon, ...(src.psiphon && typeof src.psiphon === "object" ? src.psiphon : {}) },
    relays: Array.isArray(src.relays) ? src.relays.filter((r) => r && r.id && r.url).map((r) => ({ ...r })) : [],
    proxies: Array.isArray(src.proxies) ? src.proxies.filter((p) => p && p.id && p.url).map((p) => ({ ...p })) : [],
    tests: src.tests && typeof src.tests === "object" ? { ...src.tests } : {},
  };
}

function probeHttpProxy(proxyUrl, { timeoutMs = 12000 } = {}) {
  return new Promise((resolve, reject) => {
    const parsed = parseProxyUrl(proxyUrl);
    if (!parsed) return reject(new Error("Invalid proxy URL"));
    if (parsed.scheme.startsWith("socks")) return probeSocksExit(proxyUrl, { timeoutMs }).then(resolve, reject);
    const started = Date.now();
    const req = http.request({
      host: parsed.host,
      port: parsed.port,
      method: "GET",
      path: "http://api.ipify.org/?format=json",
      headers: { host: "api.ipify.org", "user-agent": "FreeGate-ProxyNetwork", accept: "*/*", connection: "close" },
      timeout: timeoutMs,
    }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (c) => { body += c; if (body.length > 8192) res.destroy(); });
      res.on("end", () => {
        let ip = "";
        try { ip = String(JSON.parse(body).ip || "").trim(); } catch { ip = String(body || "").trim(); }
        if (!ip) return reject(new Error(`Proxy test returned HTTP ${res.statusCode}`));
        resolve({ ip, ms: Date.now() - started, status: res.statusCode });
      });
    });
    req.on("timeout", () => req.destroy(new Error("Proxy test timed out")));
    req.on("error", reject);
    if (parsed.scheme === "https") {
      // https proxies are rare; the plain http probe fails cleanly and reports it.
    }
    req.end();
  });
}

function directExitProbe({ timeoutMs = 10000, fetchImpl = globalThis.fetch } = {}) {
  return (async () => {
    const started = Date.now();
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    timer.unref?.();
    try {
      const res = await fetchImpl("https://api.ipify.org/?format=json", { signal: ctrl.signal });
      const text = await res.text().catch(() => "");
      let ip = "";
      try { ip = String(JSON.parse(text).ip || "").trim(); } catch { ip = String(text || "").trim(); }
      if (!ip) throw new Error(`Direct exit check returned HTTP ${res.status}`);
      return { ip, ms: Date.now() - started, status: res.status };
    } finally {
      clearTimeout(timer);
    }
  })();
}

export function createNetworkModule({ dataDir, log = null, env = process.env, platform = process.platform, spawnImpl, fetchImpl = globalThis.fetch, exists = existsSync } = {}) {
  const lg = typeof log === "function"
    ? { info: log, warn: log, error: log }
    : { info: log?.info?.bind(log) || (() => {}), warn: log?.warn?.bind(log) || (() => {}), error: log?.error?.bind(log) || (() => {}) };
  const dir = join(dataDir, "network");
  const configPath = join(dir, "config.json");
  let config = defaultConfig();
  try {
    if (existsSync(configPath)) config = normalizeConfig(JSON.parse(readFileSync(configPath, "utf8")));
  } catch { config = defaultConfig(); }

  const psiphon = createPsiphonManager({ dataDir, platform, env, log: lg, spawnImpl, exists });
  psiphon.setOptions({
    rotation: config.psiphon.rotation,
    autoPool: config.psiphon.autoPool,
    poolSize: config.psiphon.poolSize,
    selectedRegions: config.psiphon.selectedRegions,
  });
  let relayIndex = 0;
  let proxyIndex = 0;
  let bridge = null;
  let bridgeRelayId = "";
  const tests = { ...(config.tests || {}) };

  function save() {
    try {
      mkdirSync(dir, { recursive: true });
      writeFileSync(configPath, JSON.stringify({ ...config, tests }, null, 2));
    } catch (err) { lg.warn("network: could not save config: " + (err?.message || err)); }
  }

  function relayById(id) { return config.relays.find((r) => r.id === id) || null; }
  function proxyById(id) { return config.proxies.find((p) => p.id === id) || null; }

  function publicRelay(relay) {
    const test = tests["relay:" + relay.id] || null;
    return {
      id: relay.id,
      type: "relay",
      platform: relay.platform || "vercel",
      name: relay.name || "Relay",
      url: relay.url,
      region: relay.region || "",
      runtime: relay.runtime || "",
      tokenSet: Boolean(relay.token),
      tokenHint: relay.token ? String(relay.token).slice(-4) : "",
      enabled: relay.enabled !== false,
      createdAt: relay.createdAt || 0,
      test,
    };
  }
  function publicProxy(proxy) {
    const test = tests["proxy:" + proxy.id] || null;
    return {
      id: proxy.id,
      type: "proxy",
      name: proxy.name || "Proxy",
      url: proxy.url,
      enabled: proxy.enabled !== false,
      createdAt: proxy.createdAt || 0,
      test,
    };
  }

  function exitsList() {
    const list = [];
    const directTest = tests["direct"] || null;
    list.push({
      id: "direct", type: "direct", name: "Direct connection", endpoint: "local network", enabled: true, ready: true,
      test: directTest, usedBy: [],
    });
    const ps = psiphon.snapshot();
    list.push({
      id: "psiphon", type: "psiphon", name: "Psiphon tunnels",
      endpoint: ps.connected ? `${ps.connected} active region${ps.connected === 1 ? "" : "s"}` : (ps.binaryInstalled ? "not connected" : "client not installed"),
      enabled: ps.binaryInstalled, ready: ps.connected > 0, connected: ps.connected, test: tests["psiphon"] || null, usedBy: [],
    });
    for (const relay of config.relays) list.push({ ...publicRelay(relay), endpoint: relay.url, ready: relay.enabled !== false });
    for (const proxy of config.proxies) list.push({ ...publicProxy(proxy), endpoint: proxy.url, ready: proxy.enabled !== false });
    return list;
  }

  function payloadToken(payload) {
    let token = String(payload.token || "").trim();
    if (!token && config.savedVercelToken) token = decryptSecret(dir, config.savedVercelToken);
    return token;
  }

  function getRelayForRequest(id) {
    const relay = relayById(String(id || ""));
    return relay ? { id: relay.id, name: relay.name || relay.id, url: relay.url, token: relay.token, region: relay.region || "" } : null;
  }

  async function routeFetch(url, opts = {}) {
    const preferred = config.preferredExit || "direct";
    const started = Date.now();
    if (preferred.startsWith("relay:")) {
      const relay = relayById(preferred.slice(6));
      if (!relay) throw new Error("Preferred relay not found");
      const res = await relayFetch(relay, { url, method: opts.method || "GET", headers: opts.headers || {}, body: opts.body, timeoutMs: opts.timeoutMs || 30000, fetchImpl });
      const text = await res.text().catch(() => "");
      return { via: "relay:" + relay.id, relayId: relay.id, region: relay.region || "", status: res.status, ms: Date.now() - started, bodyPreview: text.slice(0, 400) };
    }
    const res = await fetchImpl(url, { method: opts.method || "GET", headers: opts.headers || {} });
    const text = await res.text().catch(() => "");
    return { via: preferred, status: res.status, ms: Date.now() - started, bodyPreview: text.slice(0, 400) };
  }

  function snapshot() {
    const ps = psiphon.snapshot();
    const bridgeInfo = bridge ? { url: bridge.url(), diagnostics: bridge.diagnostics() } : { url: "", diagnostics: null };
    return {
      preferredExit: config.preferredExit,
      policy: { ...config.policy },
      psiphon: ps,
      relays: config.relays.map(publicRelay),
      proxies: config.proxies.map(publicProxy),
      exits: exitsList(),
      platforms: relayPlatformIds(),
      vercelRegions: VERCEL_REGIONS,
      vercelTokenSaved: Boolean(config.savedVercelToken),
      vercelTokenHint: config.savedVercelTokenHint || "",
      relayBridge: bridgeInfo,
      tests: { ...tests },
    };
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function ensureBridge() {
    if (!bridge) bridge = createRelayBridge({ getRelay: () => relayById(bridgeRelayId) || config.relays.find((r) => r.enabled !== false) || null, log: lg.info });
    await bridge.start();
    return bridge;
  }

  // Choose an exit for a consumer (generator attempts, future provider API
  // routing). `source` is one of direct|psiphon|relays|proxies.
  async function pickExit(source) {
    const kind = String(source || "direct").toLowerCase();
    if (kind === "psiphon") {
      const exit = psiphon.nextExit();
      if (!exit) return null;
      return { type: "psiphon", label: `Psiphon · ${exit.region}`, proxyUrl: exit.socksUrl, region: exit.region, exitIp: exit.exitIp || "" };
    }
    if (kind === "relays" || kind === "relay") {
      const enabled = config.relays.filter((r) => r.enabled !== false && r.url && r.token);
      if (!enabled.length) return null;
      const relay = enabled[relayIndex % enabled.length];
      relayIndex += 1;
      return { type: "relay", label: `Relay · ${relay.name || relay.id}`, proxyUrl: "", relayId: relay.id, interceptRelayId: relay.id, relayRegion: relay.region || "", relayName: relay.name || relay.id, exitIp: (tests["relay:" + relay.id] || {}).ip || "" };
    }
    if (kind === "proxies" || kind === "proxy") {
      const enabled = config.proxies.filter((p) => p.enabled !== false && p.url);
      if (!enabled.length) return null;
      const proxy = enabled[proxyIndex % enabled.length];
      proxyIndex += 1;
      return { type: "proxy", label: `Proxy · ${proxy.name || proxy.id}`, proxyUrl: proxy.url, proxyId: proxy.id, exitIp: (tests["proxy:" + proxy.id] || {}).ip || "" };
    }
    return { type: "direct", label: "Direct IP", proxyUrl: "", exitIp: "" };
  }

  function markExitFailure(exit) {
    if (!exit) return;
    if (exit.type === "psiphon" && exit.region) psiphon.markFailure(exit.region, 60000);
  }

  async function testExit(id) {
    if (id === "direct") {
      const r = await directExitProbe({ timeoutMs: Number(config.policy.healthTimeoutMs) || 10000, fetchImpl });
      tests["direct"] = { ok: true, ip: r.ip, ms: r.ms, at: Date.now() };
      save();
      return tests["direct"];
    }
    if (id === "psiphon") {
      const exit = psiphon.nextExit();
      if (!exit) throw new Error("No Psiphon region is connected");
      const r = await probeSocksExit(exit.socksUrl, { timeoutMs: 20000 });
      tests["psiphon"] = { ok: true, ip: r.ip, ms: r.ms, at: Date.now(), region: exit.region };
      save();
      return tests["psiphon"];
    }
    if (id.startsWith("relay:")) {
      const relay = relayById(id.slice(6));
      if (!relay) throw new Error("Relay not found");
      try {
        const r = await probeRelay(relay, { fetchImpl });
        tests[id] = { ok: true, ip: r.ip, ms: r.ms, at: Date.now(), runtime: r.runtime };
      } catch (err) {
        tests[id] = { ok: false, error: String(err?.message || err), at: Date.now() };
        save();
        throw err;
      }
      save();
      return tests[id];
    }
    if (id.startsWith("proxy:")) {
      const proxy = proxyById(id.slice(6));
      if (!proxy) throw new Error("Proxy not found");
      try {
        const r = await probeHttpProxy(proxy.url);
        tests[id] = { ok: true, ip: r.ip, ms: r.ms, at: Date.now() };
      } catch (err) {
        tests[id] = { ok: false, error: String(err?.message || err), at: Date.now() };
        save();
        throw err;
      }
      save();
      return tests[id];
    }
    throw new Error("Unknown exit");
  }

  async function action(op, payload = {}) {
    switch (String(op || "")) {
      case "set-preferred": {
        const exit = String(payload.exit || "direct");
        const valid = exit === "direct" || exit === "psiphon" || relayById(exit.slice(6)) || proxyById(exit.slice(6));
        if (!valid) throw new Error("Unknown exit route");
        config.preferredExit = exit;
        save();
        return snapshot();
      }
      case "set-policy": {
        const p = payload.policy || {};
        const order = Array.isArray(p.order) ? p.order.filter((x) => ["psiphon", "relays", "proxies", "direct"].includes(x)) : config.policy.order;
        config.policy = {
          order: order.length ? order : config.policy.order,
          retryOnBurn: p.retryOnBurn !== undefined ? Boolean(p.retryOnBurn) : config.policy.retryOnBurn,
          healthTimeoutMs: Number.isFinite(Number(p.healthTimeoutMs)) ? Math.max(2000, Math.min(60000, Math.round(Number(p.healthTimeoutMs)))) : config.policy.healthTimeoutMs,
        };
        save();
        return snapshot();
      }
      case "psiphon-options": {
        psiphon.setOptions(payload.options || payload);
        const o = psiphon.getOptions();
        config.psiphon = { rotation: o.rotation, autoPool: o.autoPool, poolSize: o.poolSize, selectedRegions: o.selectedRegions };
        save();
        return snapshot();
      }
      case "psiphon-connect": {
        const regions = Array.isArray(payload.regions) && payload.regions.length ? payload.regions : config.psiphon.selectedRegions;
        const results = await psiphon.connectRegions(regions);
        const failed = results.filter((r) => !r.ok);
        if (failed.length && failed.length === results.length) {
          throw new Error(failed[0].error || "Psiphon could not connect");
        }
        return snapshot();
      }
      case "psiphon-disconnect": {
        if (payload.region) psiphon.disconnectRegion(payload.region);
        else psiphon.disconnectAll();
        return snapshot();
      }
      case "psiphon-update-servers": {
        await psiphon.updateServers();
        return snapshot();
      }
      case "psiphon-verify": {
        const region = String(payload.region || "").toUpperCase();
        const result = await psiphon.verifyRegion(region, { timeoutMs: Number(payload.timeoutMs) || 30000 });
        return { result, network: snapshot() };
      }
      case "psiphon-verify-all": {
        const results = await psiphon.verifyAll();
        return { results, network: snapshot() };
      }
      case "relay-add": {
        const url = normalizeRelayUrl(payload.url);
        const token = String(payload.token || "").trim();
        if (!token) throw new Error("Relay access token is required");
        const relay = {
          id: "relay_" + randomBytes(5).toString("hex"),
          platform: String(payload.platform || "vercel"),
          name: String(payload.name || "").trim() || `Relay ${config.relays.length + 1}`,
          region: String(payload.region || "").trim(),
          url, token, enabled: true, createdAt: Date.now(),
        };
        config.relays.push(relay);
        save();
        return snapshot();
      }
      case "token-save": {
        const remember = payload.remember !== false;
        const token = String(payload.token || "").trim();
        if (remember) {
          if (!token) throw new Error("Enter a Vercel API token to remember");
          config.savedVercelToken = encryptSecret(dir, token);
          config.savedVercelTokenHint = token.slice(-4);
        } else {
          delete config.savedVercelToken;
          delete config.savedVercelTokenHint;
        }
        save();
        return snapshot();
      }
      case "token-forget": {
        delete config.savedVercelToken;
        delete config.savedVercelTokenHint;
        save();
        return snapshot();
      }
      case "relay-plan": {
        const token = payloadToken(payload);
        if (!token) throw new Error("Enter your Vercel API token first");
        const account = await vercelAccountInfo({ token, fetchImpl });
        return { account, network: snapshot() };
      }
      case "relay-deploy": {
        const platform = String(payload.platform || "vercel").toLowerCase();
        const adapter = RELAY_PLATFORMS[platform];
        if (!adapter) throw new Error("Unsupported relay platform");
        const token = payloadToken(payload);
        if (!token) throw new Error("Platform API token is required");
        if (payload.remember === true) {
          config.savedVercelToken = encryptSecret(dir, token);
          config.savedVercelTokenHint = token.slice(-4);
          save();
        } else if (payload.remember === false) {
          delete config.savedVercelToken;
          delete config.savedVercelTokenHint;
          save();
        }
        const runtime = payload.runtime === "node" ? "node" : "bun";
        let regions = Array.isArray(payload.regions) ? payload.regions.map((r) => String(r || "").trim().toLowerCase()).filter(Boolean) : [];
        if (!regions.length && payload.region) regions = [String(payload.region).toLowerCase()];
        if (platform === "vercel") regions = regions.filter((r) => VERCEL_REGIONS.some((x) => x.code === r));
        if (!regions.length) regions = [""];
        const results = [];
        for (const region of regions) {
          const relayToken = randomBytes(24).toString("hex");
          try {
            const deployed = await adapter.deploy({ token, name: payload.name, relayToken, region, runtime, fetchImpl, log: (m) => lg.info(m) });
            const baseName = String(payload.name || "").trim();
            const relay = {
              id: "relay_" + randomBytes(5).toString("hex"),
              platform,
              name: baseName ? baseName + (region ? " · " + region : "") : `${platform === "vercel" ? "Vercel" : platform} relay${region ? " · " + region : ""}`,
              region: deployed.region || region || "",
              runtime: deployed.runtime || runtime,
              url: deployed.url,
              token: relayToken,
              enabled: true,
              createdAt: Date.now(),
              projectId: deployed.projectId || "",
              deploymentId: deployed.deploymentId || "",
            };
            config.relays.push(relay);
            save();
            let test;
            try {
              const probe = await probeRelay(relay, { fetchImpl });
              test = { ok: true, ip: probe.ip, ms: probe.ms, at: Date.now(), runtime: probe.runtime };
            } catch (err) {
              test = { ok: false, error: String(err?.message || err), at: Date.now() };
            }
            tests["relay:" + relay.id] = test;
            save();
            results.push({ region: region || "default", ok: true, relayId: relay.id, url: relay.url, test });
          } catch (err) {
            results.push({ region: region || "default", ok: false, error: String(err?.message || err) });
          }
        }
        const okCount = results.filter((r) => r.ok).length;
        if (!okCount) throw new Error(results[0]?.error || "Relay deployment failed");
        return { results, network: snapshot() };
      }
      case "relay-toggle": {
        const relay = relayById(String(payload.id || ""));
        if (!relay) throw new Error("Relay not found");
        relay.enabled = payload.enabled === undefined ? relay.enabled === false : Boolean(payload.enabled);
        save();
        return snapshot();
      }
      case "relay-remove": {
        const id = String(payload.id || "");
        const before = config.relays.length;
        config.relays = config.relays.filter((r) => r.id !== id);
        if (config.relays.length === before) throw new Error("Relay not found");
        delete tests["relay:" + id];
        if (bridgeRelayId === id) bridgeRelayId = "";
        save();
        return snapshot();
      }
      case "proxy-add": {
        const raw = String(payload.url || "").trim();
        const parsed = parseProxyUrl(raw);
        if (!parsed) throw new Error("Enter a valid http, https or socks5 proxy URL");
        const proxy = {
          id: "proxy_" + randomBytes(5).toString("hex"),
          name: String(payload.name || "").trim() || `Proxy ${config.proxies.length + 1}`,
          url: parsed.url,
          enabled: true, createdAt: Date.now(),
        };
        config.proxies.push(proxy);
        save();
        return snapshot();
      }
      case "proxy-toggle": {
        const proxy = proxyById(String(payload.id || ""));
        if (!proxy) throw new Error("Proxy not found");
        proxy.enabled = payload.enabled === undefined ? proxy.enabled === false : Boolean(payload.enabled);
        save();
        return snapshot();
      }
      case "proxy-remove": {
        const id = String(payload.id || "");
        const before = config.proxies.length;
        config.proxies = config.proxies.filter((p) => p.id !== id);
        if (config.proxies.length === before) throw new Error("Proxy not found");
        delete tests["proxy:" + id];
        save();
        return snapshot();
      }
      case "route-fetch": {
        if (!payload.url) throw new Error("URL is required");
        const result = await routeFetch(String(payload.url), { method: payload.method, headers: payload.headers, body: payload.body });
        return { result, network: snapshot() };
      }
      case "test-exit": {
        const id = String(payload.id || "");
        const result = await testExit(id);
        return { exit: id, result, network: snapshot() };
      }
      default:
        throw new Error("Unknown network action: " + op);
    }
  }

  async function stop() {
    psiphon.stopSync();
    if (bridge) { await bridge.stop(); bridge = null; }
  }
  function stopSync() {
    psiphon.stopSync();
    if (bridge) { try { bridge.stop(); } catch {} bridge = null; }
  }

  return { snapshot, action, pickExit, markExitFailure, testExit, stop, stopSync, psiphon, getRelayForRequest, routeFetch, EXIT_TYPES, configPath };
}
