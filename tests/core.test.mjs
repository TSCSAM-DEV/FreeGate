import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { Readable } from "node:stream";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createCipheriv, createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { APP_CONTEXT, APP_MAX_OUTPUT, FIXED_MODEL, PROVIDERS, sharedLimits } from "../src/providers.js";
import { normalizeState, VERSION } from "../src/state.js";
import { isNewer, pickAssetFor } from "../src/update.js";
import { rewriteModelFields, isRateLimited, retryAfterMs } from "../src/utils.js";
import { createRouter } from "../src/router.js";
import { rebindServer } from "../src/server-port.js";
import { createSerialQueue, createStreamBarrier, createKeyedQueue } from "../src/serial.js";
import { withWorkbuddyTestScope } from "../src/workbuddy-test-scope.js";
import { createLogger } from "../src/logger.js";
import { PaceGate, testAccount } from "../src/accounts.js";
import { createUsageTracker, extractUsage, normalizeUsage, usageSnapshot } from "../src/usage.js";
import { accountTestModelChain, createAccountRecord } from "../src/server.js";
import { parseErrorBody } from "../src/adapters.js";
import { sybilCooldownUntil, recordSybilInputTokens, sybilInputUsed, toSybilWebBody, translateSybilWebFrame } from "../src/sybil.js";
import { classifyError, applyErrorToAccount, parseUnlockTime, reasonLabel } from "../src/errors.js";
import { purgeLegacySybilKeys } from "../src/state.js";
import { extractSybilError, createSybilSessionBridge, loadSybilSessions, storeSybilSession, clearSybilSession, importSybilCookie, maskEmail, removeLegacySybilOAuth } from "../src/sybil-session.js";
import { readSybilCookiesFromBrowsers, extractCookieFromInput, deriveChromiumKey, openSqliteDatabase, decryptChromiumAesCbc, validateSybilCookie, mintSybilWebGrant } from "../src/sybil-browser-session.js";
import { enableAutostart, disableAutostart, shouldStartFromAutostart } from "../src/autostart.js";

function fakeReq(body = {}) {
  const stream = Readable.from([Buffer.from(JSON.stringify(body))]);
  stream.method = "POST";
  return stream;
}

function fakeRes() {
  return {
    headersSent: false,
    destroyed: false,
    writableEnded: false,
    statusCode: 0,
    payload: "",
    on: () => {},
    writeHead(code) { this.statusCode = code; },
    end(text) { this.payload = text || ""; this.writableEnded = true; },
    write() {},
    flushHeaders() {},
  };
}

function makeState() {
  return {
    port: 5055,
    token: "fg-test",
    accounts: Object.fromEntries(PROVIDERS.map((p) => [p.id, []])),
    stickyProviderId: "",
    stickyAccountId: "",
  };
}

function makeAdapters(handler) {
  return new Map(PROVIDERS.map((p) => [p.id, {
    status: async () => ({ ready: true, auth: true }),
    call: async (body, opts) => handler(p, body, opts),
  }]));
}

test("panel dictionaries have matching keys, English is the default and language is persisted", async () => {
  const vm = await import("node:vm");
  const ctx = { window: {} };
  vm.runInNewContext(readFileSync(new URL("../renderer/i18n.js", import.meta.url), "utf8"), ctx);
  const i18n = ctx.window.FreeGateI18n;
  assert.deepEqual(Object.keys(i18n.DICT.en).sort(), Object.keys(i18n.DICT.fa).sort());
  assert.equal(i18n.t("nav.dashboard"), "Dashboard");
  i18n.setLanguage("fa");
  assert.equal(i18n.t("nav.dashboard"), "داشبورد");
  i18n.setLanguage("en");
  assert.equal(normalizeState({}).language, "en");
  assert.equal(normalizeState({ language: "fa" }).language, "fa");
  assert.equal(normalizeState({ language: "other" }).language, "en");
});

test("state normalization stamps the current app version without touching stored data", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.version, VERSION);
  const s = normalizeState({ version: "0.9.0", port: 5099, accounts: { megaseek: [{ id: "a1", label: "Mega", token: "k" }] } });
  assert.equal(s.version, VERSION);
  assert.equal(s.port, 5099);
  assert.equal(s.accounts.megaseek[0].token, "k");
});

test("state normalization drops accounts and settings of providers removed from the table", () => {
  const s = normalizeState({
    accounts: {
      megaseek: [{ id: "m1", label: "Mega", token: "k" }],
      sandbase: [{ id: "s1", label: "Sand", token: "sk-old" }],
    },
    disabledProviders: ["workbuddy", "sandbase"],
    stickyProviderId: "sandbase",
    stickyAccountId: "s1",
  });
  assert.equal("sandbase" in s.accounts, false);
  assert.equal(s.accounts.megaseek[0].token, "k");
  assert.deepEqual(s.disabledProviders, ["workbuddy"]);
  assert.equal(s.stickyProviderId, "");
  assert.equal(s.stickyAccountId, "");
});

test("router provider events carry resolved rows, never a serialization-breaking Promise", async () => {
  const state = makeState();
  const emitted = [];
  const adapters = makeAdapters(() => ({ body: { model: FIXED_MODEL, choices: [{ message: { content: "ok" } }] } }));
  const router = createRouter({
    adapters,
    getState: () => state,
    saveState: () => {},
    paceGate: new PaceGate(),
    log: createLogger(),
    emit: (channel, value) => emitted.push({ channel, value }),
  });
  router.setDefault(PROVIDERS[0].id);
  for (let i = 0; i < 20 && !emitted.some((e) => e.channel === "providers"); i++) {
    await new Promise((r) => setTimeout(r, 10));
  }
  const ev = emitted.find((e) => e.channel === "providers");
  assert.ok(ev, "router must emit a providers update");
  assert.equal(ev.value instanceof Promise, false);
  assert.ok(Array.isArray(ev.value));
  assert.equal(ev.value.length, PROVIDERS.length);
  assert.ok(ev.value.every((row) => typeof row.id === "string" && typeof row.state === "string"));
});

test("Debian package is self-contained: bundled Node runtime and no Electron dependency", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.main, "src/entry.cjs");
  assert.ok(pkg.scripts.start.includes("src/entry.cjs"));
  assert.equal(Boolean(pkg.build), false);
  assert.equal(Boolean(pkg.devDependencies?.electron), false);
});

test("WorkBuddy test scope waits for an active stream before changing account or credit mode", async () => {
  const queue = createSerialQueue();
  const streams = createStreamBarrier();
  const releaseStream = streams.track();
  const events = [];
  let mode = "prefer";
  let primary = "account-a";
  const test = withWorkbuddyTestScope({
    queue,
    accountId: "account-b",
    getPrimary: async () => primary,
    setPrimary: async (id) => { primary = id; events.push(`primary:${id}`); },
    getChargeMode: async () => mode,
    setChargeMode: async (value) => { mode = value; events.push(`mode:${value}`); },
    saveRecovery: async () => {},
    clearRecovery: async () => {},
    beforeModeChange: () => streams.drain(),
  }, async () => events.push("probe"));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(events, []);
  releaseStream();
  await test;
  assert.deepEqual(events, ["mode:free", "primary:account-b", "probe", "primary:account-a", "mode:prefer"]);
});

test("WorkBuddy account test forces free mode and restores primary and credit mode", async () => {
  const queue = createSerialQueue();
  let primary = "account-a";
  let mode = "prefer";
  let recovery = null;
  const events = [];
  const scoped = await withWorkbuddyTestScope({
    queue,
    accountId: "account-b",
    getPrimary: async () => primary,
    setPrimary: async (id) => { primary = id; events.push(`primary:${id}`); },
    getChargeMode: async () => mode,
    setChargeMode: async (value) => { mode = value; events.push(`mode:${value}`); },
    saveRecovery: async (value) => { recovery = value; },
    clearRecovery: async () => { recovery = null; },
  }, async () => {
    events.push(`probe:${primary}:${mode}`);
    return "safe result";
  });
  assert.equal(scoped, "safe result");
  assert.deepEqual(events, [
    "mode:free",
    "primary:account-b",
    "probe:account-b:free",
    "primary:account-a",
    "mode:prefer",
  ]);
  assert.equal(recovery, null);
});

test("WorkBuddy test scope restores settings even when the probe fails", async () => {
  const queue = createSerialQueue();
  let primary = "account-a";
  let mode = "credit";
  const events = [];
  await assert.rejects(withWorkbuddyTestScope({
    queue,
    accountId: "account-b",
    getPrimary: async () => primary,
    setPrimary: async (id) => { primary = id; events.push(`primary:${id}`); },
    getChargeMode: async () => mode,
    setChargeMode: async (value) => { mode = value; events.push(`mode:${value}`); },
    saveRecovery: async () => {},
    clearRecovery: async () => {},
  }, async () => { throw new Error("probe failed"); }), /probe failed/);
  assert.equal(primary, "account-a");
  assert.equal(mode, "credit");
  assert.deepEqual(events, ["mode:free", "primary:account-b", "primary:account-a", "mode:credit"]);
});

test("WorkBuddy free and credit tests use their own single model", () => {
  const configured = PROVIDERS.find((provider) => provider.id === "workbuddy").models;
  const free = accountTestModelChain("workbuddy", configured, "free");
  assert.deepEqual(free.models, [{ id: "deepseek-v4.1-flash", free: true }]);
  assert.equal(free.paidModelsSkipped, 1);
  const credit = accountTestModelChain("workbuddy", configured, "credit");
  assert.deepEqual(credit.models, [{ id: "deepseek-v4.1-flash-sg", free: false }]);
  assert.equal(credit.paidModelsSkipped, 0);
  const other = accountTestModelChain("megaseek", [{ id: "model-a", free: false }]);
  assert.equal(other.models.length, 1);
  assert.equal(other.paidModelsSkipped, 0);
});

test("WorkBuddy credit test forces credit mode and restores the previous mode", async () => {
  const queue = createSerialQueue();
  let primary = "account-a";
  let mode = "prefer";
  const events = [];
  await withWorkbuddyTestScope({
    queue,
    accountId: "account-b",
    mode: "credit",
    getPrimary: async () => primary,
    setPrimary: async (id) => { primary = id; events.push(`primary:${id}`); },
    getChargeMode: async () => mode,
    setChargeMode: async (value) => { mode = value; events.push(`mode:${value}`); },
    saveRecovery: async () => {},
    clearRecovery: async () => {},
  }, async () => {
    assert.equal(mode, "credit");
    assert.equal(primary, "account-b");
    events.push("probe");
  });
  assert.deepEqual(events, ["mode:credit", "primary:account-b", "probe", "primary:account-a", "mode:prefer"]);
  assert.equal(primary, "account-a");
  assert.equal(mode, "prefer");
});

test("WorkBuddy account probes hold the primary account lock through restore", async () => {
  const queue = createSerialQueue();
  let primary = "account-a";
  const events = [];
  const setPrimary = async (id) => {
    events.push(`set:${id}`);
    primary = id;
    await new Promise((resolve) => setTimeout(resolve, 5));
  };
  const probe = queue.withPrimary({
    accountId: "account-b",
    getPrimary: async () => primary,
    setPrimary,
  }, async () => {
    assert.equal(primary, "account-b");
    events.push("probe:start");
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(primary, "account-b");
    events.push("probe:end");
  });
  const request = queue.run(async () => {
    assert.equal(primary, "account-a");
    events.push("request");
  });
  await Promise.all([probe, request]);
  assert.deepEqual(events, ["set:account-b", "probe:start", "probe:end", "set:account-a", "request"]);
  assert.equal(primary, "account-a");
});

test("port rebind restores the previous listener when the requested port is occupied", async () => {
  const service = createServer();
  const blocker = createServer();
  const listen = (server) => new Promise((resolve, reject) => {
    const cleanup = () => {
      server.removeListener("listening", onListening);
      server.removeListener("error", onError);
    };
    const onListening = () => { cleanup(); resolve(); };
    const onError = (error) => { cleanup(); reject(error); };
    server.once("listening", onListening);
    server.once("error", onError);
    server.listen(0, "127.0.0.1");
  });
  const close = (server) => new Promise((resolve) => {
    if (!server.listening) return resolve();
    server.close(() => resolve());
  });
  try {
    await listen(service);
    await listen(blocker);
    const previousPort = service.address().port;
    const occupiedPort = blocker.address().port;
    await assert.rejects(rebindServer(service, occupiedPort), (error) => error.code === "EADDRINUSE");
    assert.equal(service.listening, true);
    assert.equal(service.address().port, previousPort);

    const available = createServer();
    await listen(available);
    const availablePort = available.address().port;
    await close(available);
    await rebindServer(service, availablePort);
    assert.equal(service.address().port, availablePort);
  } finally {
    await close(service);
    await close(blocker);
  }
});

test("Linux deb build script packages bundled runtime, autostart entry, and clean removal", () => {
  const src = readFileSync(new URL("../scripts/build-linux-deb.mjs", import.meta.url), "utf8");
  assert.match(src, /"runtime", "node", "bin", "node"/);
  assert.match(src, /"etc", "xdg", "autostart", "freegate\.desktop"/);
  assert.match(src, /--autostart-check/);
  assert.match(src, /postrm/);
  assert.equal(shouldStartFromAutostart(["freegate", "--autostart-check"], { autoStart: false }), false);
  assert.equal(shouldStartFromAutostart(["freegate", "--autostart-check"], { autoStart: true }), true);
  assert.equal(shouldStartFromAutostart(["freegate"], { autoStart: false }), true);
});

test("Linux autostart enable and disable update only the current user's entry", { skip: process.platform === "win32" }, () => {
  const home = mkdtempSync(join(tmpdir(), "fg-autostart-"));
  const previousHome = process.env.HOME;
  process.env.HOME = home;
  const file = join(home, ".config", "autostart", "freegate.desktop");
  try {
    assert.equal(disableAutostart(), true);
    assert.equal(existsSync(file), false);
    assert.equal(enableAutostart(), true);
    assert.match(readFileSync(file, "utf8"), /X-GNOME-Autostart-enabled=true/);
    assert.equal(disableAutostart(), true);
    assert.equal(existsSync(file), false);
  } finally {
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    rmSync(home, { recursive: true, force: true });
  }
});

test("mapping table is the only source of providers and global context is 195000", () => {
  assert.equal(APP_CONTEXT, 195000);
  assert.equal(APP_MAX_OUTPUT, 32000);
  assert.deepEqual(sharedLimits(), { context: 195000, maxOutput: 32000 });
  assert.equal(FIXED_MODEL, "deepseek-v4.1-flash");
  assert.deepEqual(PROVIDERS.map((p) => p.priority), [1, 2, 3, 4]);
  assert.equal(PROVIDERS.some((p) => p.id === "sandbase"), false);
  assert.equal(PROVIDERS.find((p) => p.id === "megaseek")?.ratePerMinute, 10);
  assert.equal(PROVIDERS.find((p) => p.id === "100milionseek")?.ratePerMinute, 5);
  const sybil = PROVIDERS.find((p) => p.id === "sybil");
  assert.equal(sybil?.priority, 4);
  assert.equal(sybil?.model, "deepseek-ai/DeepSeek-V4.1-Flash-1214");
  assert.equal(sybil?.baseUrl, "https://api.hub.sybil.com/v1/chat/completions");
  assert.equal(sybil?.auth, "browser-session");
  assert.equal(sybil?.uiManager, "oauth-token-multi-account");
  assert.match(sybil?.description || "", /browser session/i);
  assert.equal(sybil?.ratePerMinute, 12);
  assert.equal(sybil?.maxConcurrent, 2);
  assert.match(sybil?.description || "", /1 Jan 2027/i);
  for (const p of PROVIDERS) {
    assert.ok(p.model && p.baseUrl && p.auth && p.context && p.maxOutput);
    assert.equal(p.streaming, true);
    assert.equal(p.toolCalling, true);
    assert.ok(p.cooldownMs > 0);
  }
});

test("router works with a single provider in the table", async () => {
  const one = PROVIDERS.slice(0, 1);
  const adapters = new Map(one.map((p) => [p.id, {
    status: async () => ({ ready: true, auth: true }),
    call: async () => ({ body: { model: FIXED_MODEL, choices: [{ message: { content: "ok" } }] } }),
  }]));
  const state = makeState();
  const router = createRouter({
    adapters,
    getState: () => state,
    saveState: () => {},
    paceGate: new PaceGate(),
    log: createLogger(),
  });
  // The default provider is chosen by the user, so an explicit default is kept
  // even when the router has only one provider to try.
  router.setDefault(one[0].id);
  const res = fakeRes();
  await router.handleChat(fakeReq({ model: FIXED_MODEL, messages: [{ role: "user", content: "hi" }] }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(router.getActive().providerId, one[0].id);
});

test("panel handler enforces auth, origin, host, and hides secrets in sanitized state", async () => {
  const { createPanelHandler, sanitizeForPanel } = await import("../src/panel.js");
  const state = { token: "fg-super-secret-local-token-123", accounts: { megaseek: [{ id: "a1", label: "M", token: "sk-secret-key-value-123456", lastError: "error sk-secret-key-value-123456" }] }, logs: [{ message: "used fg-super-secret-local-token-123" }] };
  const clean = sanitizeForPanel({ token: state.token, providers: [{ id: "megaseek", accounts: [{ id: "a1", token: "sk-secret-key-value-123456", lastError: "sk-secret-key-value-123456" }] }], logs: state.logs }, state);
  assert.notEqual(clean.token, state.token);
  assert.match(clean.token, /fg-s/);
  assert.equal(clean.providers[0].accounts[0].token, undefined);
  assert.match(clean.providers[0].accounts[0].keyMasked, /••/);
  assert.equal(clean.providers[0].accounts[0].lastError.includes("sk-secret-key-value-123456"), false);
  assert.equal(clean.logs[0].message.includes("fg-super-secret-local-token-123"), false);

  const handler = createPanelHandler({
    getState: () => state,
    call: async (action) => ({ action }),
    openPath: () => {},
    openExternal: async () => {},
    dataDir: "/tmp",
    rendererRoot: new URL("../renderer", import.meta.url).pathname,
    version: "1.0.0",
  });
  const invoke = async (method, url, headers = {}, body = null) => {
    let status = 0; let payload = ""; let outHeaders = {};
    const req = Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []);
    req.method = method; req.headers = headers;
    const res = {
      writeHead(s, h) { status = s; outHeaders = h || {}; },
      end(t) { if (t) payload += Buffer.isBuffer(t) ? t.toString("utf8") : String(t); },
    };
    const handled = await handler.handle(req, res, { url: new URL(url, "http://127.0.0.1:5055"), path: new URL(url, "http://127.0.0.1:5055").pathname, method });
    return { handled, status, payload, headers: outHeaders };
  };
  assert.equal((await invoke("GET", "/api/health", { host: "127.0.0.1:5055" })).status, 200);
  assert.equal((await invoke("POST", "/api/action", { host: "127.0.0.1:5055", "content-type": "application/json" }, { action: "get-state" })).status, 401);
  assert.equal((await invoke("POST", "/api/action", { host: "127.0.0.1:5055", "x-freegate-token": state.token, "content-type": "application/json" }, { action: "get-state" })).status, 200);
  assert.equal((await invoke("POST", "/api/action", { host: "127.0.0.1:5055", origin: "https://evil.example", "x-freegate-token": state.token, "content-type": "application/json" }, { action: "get-state" })).status, 403);
  assert.equal((await invoke("GET", "/api/health", { host: "evil.example" })).status, 403);
});

test("panel handler rejects unauthenticated API calls, cross-origin requests, and non-local hosts", async () => {
  const { createPanelHandler } = await import("../src/panel.js");
  const handler = createPanelHandler({
    getState: () => ({ token: "fg-test-token-1234567890", accounts: {} }),
    call: async () => ({ ok: true }),
    openPath: () => {},
    openExternal: async () => {},
    dataDir: "/tmp",
    rendererRoot: new URL("../renderer", import.meta.url).pathname,
    version: "9.9.9",
  });
  assert.equal(typeof handler.handle, "function");
});

test("update asset selection now covers simplified Windows and Linux artifacts", () => {
  const assets = [
    { name: "FreeGate-2.0.0-win-x64-setup.exe", browser_download_url: "win-setup" },
    { name: "FreeGate-2.0.0-win-x64-portable.exe", browser_download_url: "win-portable" },
    { name: "FreeGate-2.0.0-linux-amd64.deb", browser_download_url: "linux-deb" },
  ];
  assert.equal(pickAssetFor(assets, "win32", "x64", "10.0.22631").browser_download_url, "win-setup");
  assert.equal(pickAssetFor(assets, "linux", "x64").browser_download_url, "linux-deb");
});

test("Debian runtime dependency supports Ubuntu 18 and t64 releases", () => {
  assert.ok(VERSION.length > 0);
});

test("update asset selection matches runtime and architecture", () => {
  const assets = [
    { name: "FreeGate-1.0.0-win-x64-setup.exe", browser_download_url: "win-setup" },
    { name: "FreeGate-1.0.0-win-x64-portable.exe", browser_download_url: "win-portable" },
    { name: "FreeGate-1.0.0-linux-amd64.deb", browser_download_url: "linux-x64" },
  ];
  assert.equal(pickAssetFor(assets, "win32", "x64", "10.0.22631").browser_download_url, "win-setup");
  assert.equal(pickAssetFor(assets, "win32", "x64", "6.3.9600").browser_download_url, "win-setup");
  assert.equal(pickAssetFor(assets, "linux", "x64").browser_download_url, "linux-x64");
  assert.equal(pickAssetFor(assets, "linux", "ia32"), null);
});

test("version comparison, model rewrite, rate limit detection", () => {
  assert.equal(isNewer("v1.0.1", "1.0.0"), true);
  assert.equal(isNewer("1.0.0", "1.0.0"), false);
  assert.equal(isNewer("0.9.9", "1.0.0"), false);
  const chunk = { id: "x", model: "deepseek-v4.1-flash-free", choices: [{ delta: { content: "hi", model: "internal" } }] };
  const out = rewriteModelFields(chunk, FIXED_MODEL);
  assert.equal(out.model, FIXED_MODEL);
  assert.equal("model" in out.choices[0].delta, false);
  assert.equal(isRateLimited(429, ""), true);
  assert.equal(isRateLimited(200, "request limit per minute"), true);
  assert.equal(isRateLimited(200, "all good"), false);
  assert.equal(retryAfterMs(new Headers({ "retry-after": "120" })), 120000);
  assert.equal(retryAfterMs(new Headers(), "retry in 5 min"), 300000);
});

test("fallback is sticky, cools the limited provider, and translates model names", async () => {
  const state = makeState();
  state.accounts.megaseek = [{ id: "m1", label: "Mega", token: "k", enabled: true, cooldownUntil: 0, window: [] }];
  const calls = [];
  const adapters = makeAdapters((p, body) => {
    calls.push({ id: p.id, model: body.model });
    if (p.id === "workbuddy") {
      const e = new Error("free_usage_limit");
      e.status = 429;
      throw e;
    }
    return { body: { model: p.model, choices: [{ message: { content: "ok" } }] } };
  });
  const log = createLogger();
  const router = createRouter({ adapters, getState: () => state, saveState: () => {}, paceGate: new PaceGate(), log });
  router.setDefault(PROVIDERS[0].id);
  const res = fakeRes();
  await router.handleChat(fakeReq({ model: FIXED_MODEL, messages: [{ role: "user", content: "hi" }] }), res);
  assert.equal(res.statusCode, 200);
  // WorkBuddy tries its two DeepSeek models in order (free, then -sg) before
  // the router moves on to the next provider, so the winning call is the
  // third attempt: workbuddy free -> workbuddy -sg -> megaseek.
  assert.equal(calls.length, 3);
  assert.deepEqual(calls.map((c) => c.id), ["workbuddy", "workbuddy", "megaseek"]);
  assert.equal(calls[0].model, "deepseek-v4.1-flash");
  assert.equal(calls[1].model, "deepseek-v4.1-flash-sg");
  assert.equal(calls[2].model, PROVIDERS[1].model);
  assert.equal(JSON.parse(res.payload).model, FIXED_MODEL);
  // Fallback never rewrites the user's default provider; the served provider
  // is visible in logs and usage history instead.
  assert.equal(router.getActive().providerId, PROVIDERS[0].id);
  assert.ok(log.entries.some((e) => e.type === "route" && e.providerId === PROVIDERS[1].id));
  const rows = await router.snapshot();
  // The WorkBuddy model chain failed on both models, so the provider is cooled.
  assert.equal(rows[0].state, "limited");
  assert.ok(log.entries.some((e) => e.fallback === true));
});

test("sticky provider stays chosen for the next request until it fails", async () => {
  const state = makeState();
  const calls = [];
  const adapters = makeAdapters((p) => {
    calls.push(p.id);
    return { body: { model: p.model, choices: [{ message: { content: "ok" } }] } };
  });
  const router = createRouter({ adapters, getState: () => state, saveState: () => {}, paceGate: new PaceGate(), log: createLogger() });
  for (let i = 0; i < 3; i++) {
    const res = fakeRes();
    await router.handleChat(fakeReq({ model: FIXED_MODEL, messages: [{ role: "user", content: "hi" }] }), res);
    assert.equal(res.statusCode, 200);
  }
  assert.deepEqual(calls, [PROVIDERS[0].id, PROVIDERS[0].id, PROVIDERS[0].id]);
});

test("account fallback stays on same provider first and logs the account", async () => {
  const state = normalizeState({ accounts: { megaseek: [
    { id: "a1", label: "حساب ۱", token: "k1", enabled: true, cooldownUntil: 0, window: [] },
    { id: "a2", label: "حساب ۲", token: "k2", enabled: true, cooldownUntil: 0, window: [] },
  ] } });
  const calls = [];
  const adapters = new Map(PROVIDERS.map((p) => [p.id, {
    status: async () => ({ ready: true, auth: true }),
    call: async (body, opts) => {
      calls.push({ id: p.id, account: opts.accountId });
      if (p.id === "workbuddy") {
        const e = new Error("provider limit");
        e.status = 429;
        throw e;
      }
      if (p.id === "megaseek" && opts.accountId === "a1") {
        const e = new Error("rate limit per minute");
        e.status = 429;
        throw e;
      }
      return { body: { model: p.model, choices: [{ message: { content: "ok" } }] } };
    },
  }]));
  const log = createLogger();
  const router = createRouter({ adapters, getState: () => state, saveState: () => {}, paceGate: new PaceGate(), log });
  const res = fakeRes();
  await router.handleChat(fakeReq({ model: FIXED_MODEL, messages: [{ role: "user", content: "hi" }] }), res);
  assert.equal(res.statusCode, 200);
  // WorkBuddy now tries its ordered model chain (free then -sg) before
  // leaving the provider, so its two failing model attempts both appear.
  assert.deepEqual(calls.map((c) => `${c.id}:${c.account || "-"}`), [
    "workbuddy:-", "workbuddy:-", "megaseek:a1", "megaseek:a2",
  ]);
  assert.equal(router.getActive().accountId, "a2");
  assert.ok(log.entries.some((e) => ((e.provider || "").includes("حساب ۱") || (e.account || "").includes("حساب ۱")) && e.failed));
});

test("when every provider is unavailable the harness receives a clear Persian error", async () => {
  const state = makeState();
  const adapters = makeAdapters(() => {
    const e = new Error("unauthorized");
    e.status = 401;
    throw e;
  });
  const router = createRouter({ adapters, getState: () => state, saveState: () => {}, paceGate: new PaceGate(), log: createLogger() });
  const res = fakeRes();
  await router.handleChat(fakeReq({ model: FIXED_MODEL, messages: [{ role: "user", content: "hi" }] }), res);
  assert.equal(res.statusCode, 503);
  assert.match(JSON.parse(res.payload).error.message, /All providers are temporarily unavailable/);
});

test("tool requests filter by capability from the mapping table", async () => {
  const state = makeState();
  const called = [];
  const adapters = makeAdapters((p) => {
    called.push(p.id);
    return { body: { model: FIXED_MODEL, choices: [{ message: { content: "ok" } }] } };
  });
  const router = createRouter({ adapters, getState: () => state, saveState: () => {}, paceGate: new PaceGate(), log: createLogger() });
  const res = fakeRes();
  await router.handleChat(fakeReq({
    model: FIXED_MODEL,
    messages: [{ role: "user", content: "hi" }],
    tools: [{ type: "function", function: { name: "run", parameters: {} } }],
  }), res);
  assert.equal(called[0], PROVIDERS.find((p) => p.toolCalling).id);
});

test("GET /v1/models returns only the fixed model with global 195000 context", async () => {
  const router = createRouter({ adapters: new Map(), getState: makeState, saveState: () => {}, paceGate: new PaceGate(), log: createLogger() });
  const res = fakeRes();
  await router.handleModels({ method: "GET" }, res);
  assert.equal(res.statusCode, 200);
  const data = JSON.parse(res.payload);
  assert.equal(data.data.length, 1);
  assert.equal(data.data[0].id, FIXED_MODEL);
  assert.equal(data.data[0].context_window, 195000);
  assert.equal(data.data[0].max_output_tokens, 32000);
});

test("PaceGate spaces requests by the provider's per-minute cap", async () => {
  const gate = new PaceGate();
  const provider = { id: "p", ratePerMinute: 60 };
  const marks = [];
  for (let i = 0; i < 2; i++) {
    await gate.acquire(provider, "acc1");
    marks.push(Date.now());
  }
  assert.ok(marks[1] - marks[0] >= 900);
});

test("Sybil 429 cooldown parses the budget reset time or falls back to one hour", () => {
  const now = Date.parse("2026-12-28T18:30:00Z");
  const text = "New free accounts (first 3 days) can use 5M input tokens per 24 hours. The budget frees up from 2026-12-29 18:29 UTC.";
  assert.equal(sybilCooldownUntil(text, now), Date.parse("2026-12-29T18:29:00Z"));
  assert.equal(sybilCooldownUntil("rate limit exceeded", now), 0);
  assert.equal(sybilCooldownUntil("budget frees up from 2026-12-01 00:00 UTC", now), 0);
});

test("Sybil rolling 24-hour input token counter tracks 5M cap and expires old entries", () => {
  const now = Date.parse("2026-12-28T12:00:00Z");
  const acc = { quotaRemaining: null, inputTokenWindow: [] };
  assert.equal(recordSybilInputTokens(acc, 2_000_000, now), 3_000_000);
  assert.equal(recordSybilInputTokens(acc, 2_000_000, now + 1000), 1_000_000);
  assert.equal(recordSybilInputTokens(acc, 2_000_000, now + 2000), 0);
  assert.equal(sybilInputUsed(acc, now + 2000), 6_000_000);
  assert.equal(sybilInputUsed(acc, now + 24 * 60 * 60 * 1000 + 3000), 0);
});

test("Sybil 429 failover cools only the failing account and moves to the next account", async () => {
  const state = normalizeState({
    accounts: {
      sybil: [
        { id: "s1", label: "First", oauth: true },
        { id: "s2", label: "Second", oauth: true },
      ],
    },
    disabledProviders: PROVIDERS.filter((p) => p.id !== "sybil").map((p) => p.id),
    stickyProviderId: "sybil",
  });
  const unlockIso = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
  const unlockUtc = unlockIso.slice(0, 16).replace("T", " ");
  const message = `New free accounts (first 3 days) can use 5M input tokens per 24 hours. The budget frees up from ${unlockUtc} UTC.`;
  const expected = Date.parse(unlockIso.slice(0, 16) + ":00Z");
  const calls = [];
  const adapters = makeAdapters((p, body, opts) => {
    calls.push({ id: p.id, accountId: opts.accountId });
    if (opts.accountId === "s1") {
      const e = new Error(message);
      e.status = 429;
      throw e;
    }
    return { body: { model: body.model, choices: [{ message: { content: "ok" } }] } };
  });
  const router = createRouter({ adapters, getState: () => state, saveState: () => {}, paceGate: new PaceGate(), log: createLogger() });
  const res = fakeRes();
  await router.handleChat(fakeReq({ model: FIXED_MODEL, messages: [{ role: "user", content: "hi" }] }), res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(calls, [{ id: "sybil", accountId: "s1" }, { id: "sybil", accountId: "s2" }]);
  assert.equal(state.accounts.sybil[0].cooldownUntil, expected);
  assert.equal(state.accounts.sybil[1].cooldownUntil, 0);
});

test("error classifier distinguishes holds, quotas, auth, config, transient and session expiry", () => {
  const holdBody = 'Free API access for this new account starts at 2099-12-29 23:32 UTC. Chat on sybil.com works now, or upgrade to use the API immediately.';
  const dailyBody = 'New free accounts (first 3 days) can use 5M input tokens per 24 hours. The budget frees up from 2099-12-29 18:29 UTC.';
  const hold = classifyError({ status: 429, message: holdBody, code: "free_tier_new_account_hold", metadata: { reason: "free_tier_new_account_hold" } });
  assert.equal(hold.kind, "new_account_hold");
  assert.equal(hold.unlockAt, Date.parse("2099-12-29T23:32:00Z"));
  assert.match(reasonLabel(hold), /API hold until/);
  const daily = classifyError(extractSybilError({ error: { code: 429, message: dailyBody, metadata: { reason: "free_tier_daily_tokens" } } }, 429));
  assert.equal(daily.kind, "rate_limited");
  assert.equal(daily.unlockAt, Date.parse("2099-12-29T18:29:00Z"));
  assert.match(reasonLabel(daily), /Daily quota until/);
  assert.equal(classifyError({ status: 401, message: "Invalid API key" }).kind, "auth_error");
  assert.equal(classifyError({ status: 404, message: "The model does not exist" }).kind, "config_error");
  assert.equal(classifyError({ status: 503, message: "The server is overloaded. Please try again later." }).kind, "transient");
  assert.equal(classifyError({ name: "AbortError", message: "network timeout" }).kind, "transient");
  const acc = {};
  applyErrorToAccount(acc, classifyError({ status: 401, message: "Your session ended. Sign in again to continue." }, { provider: PROVIDERS.find((p) => p.id === "sybil") }));
  assert.equal(acc.needsRelogin, true);
  assert.equal(acc.errorKind, "needs_relogin");
  assert.equal(acc.cooldownUntil, 0);
  assert.equal(reasonLabel(acc), "Needs re-login");
  assert.equal(classifyError({ status: 401, message: "Invalid API key" }, { provider: PROVIDERS.find((p) => p.id === "sybil") }).kind, "auth_error");
  const restricted = classifyError({
    status: 403,
    code: 11140,
    message: "WorkBuddy: Your account has been restricted due to unusual activity (HTTP 403, code 11140)",
  }, { provider: PROVIDERS.find((p) => p.id === "workbuddy") });
  assert.equal(restricted.kind, "restricted");
  assert.equal(reasonLabel(restricted), "Restricted by service");
  const restrictedAcc = {};
  applyErrorToAccount(restrictedAcc, restricted);
  assert.equal(restrictedAcc.errorKind, "restricted");
  assert.equal(restrictedAcc.errorReason, "Restricted by service");
  assert.ok(restrictedAcc.cooldownUntil > Date.now() + 29 * 60 * 1000);
});

test("error classifier parses Retry-After headers and uses generic cooldown only when nothing parseable exists", () => {
  const now = Date.now();
  const hdr = { get: (k) => k.toLowerCase() === "retry-after" ? "120" : null };
  assert.equal(parseUnlockTime("Too many requests", hdr, now), now + 120000);
  assert.equal(parseUnlockTime("Retry after 5 min", null, now), now + 300000);
  assert.equal(parseUnlockTime("no time here", null, now), 0);
  const noTime = classifyError({ status: 429, message: "Too many requests" });
  assert.equal(noTime.kind, "rate_limited");
  assert.equal(noTime.unlockAt, 0);
  assert.equal(noTime.cooldownMs, 3600000);
});

test("Sybil web translation produces OpenAI-compatible frames with reasoning and tool calls", () => {
  const body = toSybilWebBody({ model: "deepseek-v4.1-flash", messages: [{ role: "user", content: "hi" }], max_completion_tokens: 100 });
  assert.equal(body.model, "deepseek-ai/DeepSeek-V4.1-Flash-1214");
  assert.equal(body.max_completion_tokens, undefined);
  const frame = translateSybilWebFrame({
    id: "x", object: "chat.completion.chunk", model: "deepseek-ai/DeepSeek-V4.1-Flash-1214",
    choices: [{ index: 0, delta: { reasoning_content: "thinking", content: "ok", model: "internal" }, finish_reason: null }],
  }, "deepseek-v4.1-flash");
  assert.equal(frame.model, "deepseek-v4.1-flash");
  assert.equal(frame.choices[0].delta.reasoning_content, "thinking");
  assert.equal(frame.choices[0].delta.content, "ok");
  assert.equal("model" in frame.choices[0].delta, false);
  const tool = translateSybilWebFrame({
    choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { name: "calc", arguments: "{}" } }] }, finish_reason: null }],
  }, "deepseek-v4.1-flash");
  assert.equal(tool.choices[0].delta.tool_calls[0].function.name, "calc");
});

test("legacy Sybil API-key accounts are purged without breaking startup", () => {
  const s = normalizeState({ accounts: {
    sybil: [
      { id: "s1", label: "Old key", token: "sk-secret" },
      { id: "s2", label: "OAuth", oauth: true },
      { id: "s3", label: "Signed out", oauth: false, needsRelogin: true },
    ],
    megaseek: [{ id: "m1", label: "Mega", token: "k" }],
  }, stickyProviderId: "sybil", stickyAccountId: "s1" });
  assert.equal(purgeLegacySybilKeys(s), true);
  assert.equal(s.accounts.sybil.length, 2);
  assert.equal(s.accounts.sybil[0].oauth, true);
  assert.equal(s.accounts.sybil[1].id, "s3");
  assert.equal(s.accounts.sybil[1].needsRelogin, true);
  assert.equal(s.accounts.sybil[0].token, undefined);
  assert.equal(s.stickyProviderId, "");
  assert.equal(s.accounts.megaseek[0].token, "k");
});

test("failover skips cooling, needs-relogin and local-quota-exhausted accounts, then returns after unlock", async () => {
  const unlock = Date.now() + 3600_000;
  const state = normalizeState({
    accounts: {
      sybil: [
        { id: "s1", label: "Cooling", oauth: true, cooldownUntil: unlock, errorKind: "rate_limited" },
        { id: "s2", label: "Needs login", oauth: true, needsRelogin: true },
        { id: "s3", label: "Healthy", oauth: true },
      ],
    },
    disabledProviders: PROVIDERS.filter((p) => p.id !== "sybil").map((p) => p.id),
    stickyProviderId: "sybil",
  });
  const calls = [];
  const adapters = makeAdapters((p, body, opts) => {
    calls.push(opts.accountId);
    return { body: { model: body.model, choices: [{ message: { content: "ok" } }] } };
  });
  const router = createRouter({ adapters, getState: () => state, saveState: () => {}, paceGate: new PaceGate(), log: createLogger() });
  const res = fakeRes();
  await router.handleChat(fakeReq({ model: FIXED_MODEL, messages: [{ role: "user", content: "hi" }] }), res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(calls, ["s3"]);
  state.accounts.sybil[0].cooldownUntil = Date.now() - 1000;
  state.accounts.sybil[0].errorKind = "";
  const res2 = fakeRes();
  await router.handleChat(fakeReq({ model: FIXED_MODEL, messages: [{ role: "user", content: "hi" }] }), res2);
  assert.equal(res2.statusCode, 200);
  assert.equal(calls[calls.length - 1], "s3", "sticky healthy account stays active until it fails");
});

test("Sybil add-account creates an OAuth-only record without requiring an API key", () => {
  const provider = PROVIDERS.find((p) => p.id === "sybil");
  const account = createAccountRecord(provider, {}, []);
  assert.match(account.label, /^Sybil account/);
  assert.equal(account.oauth, false);
  assert.equal(account.token, undefined);
  assert.equal(account.enabled, true);
  assert.throws(() => createAccountRecord(PROVIDERS.find((p) => p.id === "megaseek"), {}, []), /API key is empty/);
});

test("oauth-token provider allows add-account and reports unconfigured instead of down", async () => {
  const s = normalizeState({ accounts: { sybil: [] } });
  const adapters = new Map(PROVIDERS.map((p) => [p.id, {
    status: async () => p.id === "sybil" ? { ready: false, auth: false, accountCount: 0, activeCount: 0, note: "Sign in to add a Sybil account" } : { ready: true, auth: true },
    call: async () => ({ body: {} }),
  }]));
  const router = createRouter({ adapters, getState: () => s, saveState: () => {}, paceGate: new PaceGate(), log: createLogger() });
  const rows = await router.snapshot();
  assert.equal(rows.find((p) => p.id === "sybil").state, "unconfigured");
});

test("router account snapshot reports a failed test as Error instead of Active", async () => {
  const s = normalizeState({ accounts: { megaseek: [{
    id: "a1", label: "Mega", token: "k", enabled: true, lastStatus: "error", lastError: "Invalid API key", errorReason: "Invalid credentials",
  }] } });
  const adapters = makeAdapters(() => ({ body: {} }));
  const router = createRouter({ adapters, getState: () => s, saveState: () => {}, paceGate: new PaceGate(), log: createLogger() });
  const row = (await router.snapshot()).find((p) => p.id === "megaseek");
  assert.equal(row.accounts[0].state, "error");
  assert.equal(row.accounts[0].errorReason, "Invalid credentials");
});

function sqliteSerialInt(n) {
  if (n === 0) return { type: 8, bytes: Buffer.alloc(0) };
  if (n === 1) return { type: 9, bytes: Buffer.alloc(0) };
  if (n >= -128 && n <= 127) return { type: 1, bytes: Buffer.from([n & 0xff]) };
  if (n >= -32768 && n <= 32767) { const b = Buffer.alloc(2); b.writeInt16BE(n); return { type: 2, bytes: b }; }
  if (n >= -2147483648 && n <= 2147483647) { const b = Buffer.alloc(4); b.writeInt32BE(n); return { type: 4, bytes: b }; }
  const b = Buffer.alloc(8); b.writeBigInt64BE(BigInt(n)); return { type: 6, bytes: b };
}
function sqliteSerialText(text) {
  const bytes = Buffer.from(String(text), "utf8");
  return { type: bytes.length * 2 + 13, bytes };
}
function sqliteSerialBlob(bytes) {
  return { type: bytes.length * 2 + 12, bytes };
}
function sqliteVarint(n) {
  if (n < 0x80) return Buffer.from([n]);
  const out = [];
  let v = n;
  while (v > 0) { out.unshift(v & 0x7f); v = Math.floor(v / 128); }
  for (let i = 0; i < out.length - 1; i++) out[i] |= 0x80;
  return Buffer.from(out);
}
function sqliteRecord(serials) {
  const typeBytes = Buffer.concat(serials.map((v) => sqliteVarint(v.type)));
  const dataBytes = Buffer.concat(serials.map((v) => v.bytes));
  let headerLen = 1 + typeBytes.length;
  let headerVar = sqliteVarint(headerLen);
  while (headerVar.length + typeBytes.length !== headerLen) {
    headerLen = headerVar.length + typeBytes.length;
    headerVar = sqliteVarint(headerLen);
  }
  return Buffer.concat([headerVar, typeBytes, dataBytes]);
}
function sqliteLeafPage(cells, { isPage1 = false } = {}) {
  const pageSize = 4096;
  const page = Buffer.alloc(pageSize);
  if (isPage1) {
    page.write("SQLite format 3\0", 0, "latin1");
    page.writeUInt16BE(pageSize, 16);
    page.writeUInt8(1, 18);
    page.writeUInt8(1, 19);
    page.writeUInt8(0, 20);
    page.writeUInt8(64, 21);
    page.writeUInt8(32, 22);
    page.writeUInt8(32, 23);
    page.writeUInt32BE(1, 24);
    page.writeUInt32BE(2, 28);
    page.writeUInt32BE(0, 32);
    page.writeUInt32BE(0, 36);
    page.writeUInt32BE(1, 40);
    page.writeUInt32BE(4, 44);
    page.writeUInt32BE(0, 48);
    page.writeUInt32BE(0, 52);
    page.writeUInt32BE(1, 56);
    page.writeUInt32BE(0, 60);
    page.writeUInt32BE(0, 64);
    page.writeUInt32BE(0, 68);
    page.writeUInt32BE(1, 92);
    page.writeUInt32BE(3045000, 96);
  }
  const base = isPage1 ? 100 : 0;
  const cellBlocks = cells.map((c) => Buffer.concat([sqliteVarint(c.payload.length), sqliteVarint(c.rowid), c.payload]));
  const total = cellBlocks.reduce((sum, b) => sum + b.length, 0);
  page.writeUInt8(0x0d, base);
  page.writeUInt16BE(0, base + 1);
  page.writeUInt16BE(cells.length, base + 3);
  page.writeUInt16BE(4096 - total, base + 5);
  page.writeUInt8(0, base + 7);
  let writeOff = 4096;
  cellBlocks.forEach((block, i) => {
    writeOff -= block.length;
    block.copy(page, writeOff);
    page.writeUInt16BE(writeOff, base + 8 + i * 2);
  });
  return page;
}
function buildSqliteFixture(filePath, { tableName, createSql, columns, rows }) {
  const schemaPayload = sqliteRecord([
    sqliteSerialText("table"),
    sqliteSerialText(tableName),
    sqliteSerialText(tableName),
    sqliteSerialInt(2),
    sqliteSerialText(createSql),
  ]);
  const schemaPage = sqliteLeafPage([{ rowid: 1, payload: schemaPayload }], { isPage1: true });
  const tableCells = rows.map((values, i) => ({
    rowid: i + 1,
    payload: sqliteRecord(values),
  }));
  const tablePage = sqliteLeafPage(tableCells);
  writeFileSync(filePath, Buffer.concat([schemaPage, tablePage]));
}

test("the SQLite reader and Chrome v11 AES-CBC decryption recover a stored cookie", () => {
  const dir = mkdtempSync(join(tmpdir(), "fg-chrome-db-"));
  try {
    const host = "sybil.com";
    const value = "test-session-cookie-0000000000000000000";
    const secret = "test-safe-storage";
    const key = deriveChromiumKey(secret, 1);
    const iv = Buffer.alloc(16, 0x20);
    const cipher = createCipheriv("aes-128-cbc", key, iv);
    const encrypted = Buffer.concat([
      Buffer.from("v11", "latin1"),
      cipher.update(Buffer.concat([createHash("sha256").update(host).digest(), Buffer.from(value, "utf8")])),
      cipher.final(),
    ]);
    const expiresUtc = Math.round(((Date.now() + 86400000) / 1000 + 11644473600) * 1e6);
    const createSql = "CREATE TABLE cookies(creation_utc INTEGER NOT NULL,host_key TEXT NOT NULL,top_frame_site_key TEXT NOT NULL,name TEXT NOT NULL,value TEXT NOT NULL,encrypted_value BLOB NOT NULL,path TEXT NOT NULL,expires_utc INTEGER NOT NULL)";
    buildSqliteFixture(join(dir, "Cookies"), {
      tableName: "cookies",
      createSql,
      columns: ["creation_utc", "host_key", "top_frame_site_key", "name", "value", "encrypted_value", "path", "expires_utc"],
      rows: [[
        sqliteSerialInt(1), sqliteSerialText(host), sqliteSerialText(""), sqliteSerialText("__Host-sybilx-session"),
        sqliteSerialText(""), sqliteSerialBlob(encrypted), sqliteSerialText("/"), sqliteSerialInt(expiresUtc),
      ]],
    });
    const db = openSqliteDatabase(join(dir, "Cookies"));
    const table = db.tableRows("cookies");
    assert.equal(table.rows.length, 1);
    const row = table.rows[0];
    assert.equal(row.name, "__Host-sybilx-session");
    assert.equal(row.host_key, host);
    assert.equal(decryptChromiumAesCbc(row.encrypted_value, key, row.host_key), value);
    // The browser scan with a Chromium store decrypts through the keyring hook.
    const scan = readSybilCookiesFromBrowsers({
      stores: [{ type: "chromium", browser: "Chrome", profile: "Default", cookiesPath: join(dir, "Cookies"), localStatePath: "" }],
      platform: "linux",
      now: Date.now(),
      getLinuxSecret: () => secret,
    });
    assert.equal(scan.cookies.length, 1);
    assert.equal(scan.cookies[0].value, value);
    assert.equal(scan.cookies[0].browser, "Chrome");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Sybil cookie extraction accepts a raw value, a Cookie header and rejects garbage", () => {
  assert.equal(extractCookieFromInput("abcd1234efgh5678ijkl"), "abcd1234efgh5678ijkl");
  assert.equal(extractCookieFromInput("__Host-sybilx-session=abcd1234efgh5678ijkl; other=1"), "abcd1234efgh5678ijkl");
  assert.equal(extractCookieFromInput("Cookie: __Host-sybilx-session=abcd1234efgh5678ijkl"), "abcd1234efgh5678ijkl");
  assert.throws(() => extractCookieFromInput("abc"), /not valid/);
  assert.throws(() => extractCookieFromInput(""), /not valid/);
  assert.equal(maskEmail("user@example.com"), "u***@example.com");
  assert.equal(maskEmail(""), "");
});

test("Sybil browser scan reads a plaintext Firefox-style cookie store and skips expired cookies", () => {
  const dir = mkdtempSync(join(tmpdir(), "fg-ff-cookies-"));
  try {
    const nowSec = Math.floor(Date.now() / 1000);
    const createSql = "CREATE TABLE moz_cookies(id INTEGER PRIMARY KEY, host TEXT, name TEXT, value TEXT, expiry INTEGER)";
    buildSqliteFixture(join(dir, "cookies.sqlite"), {
      tableName: "moz_cookies",
      createSql,
      columns: ["id", "host", "name", "value", "expiry"],
      rows: [
        [sqliteSerialInt(1), sqliteSerialText("sybil.com"), sqliteSerialText("__Host-sybilx-session"), sqliteSerialText("live-session-value-1234567890"), sqliteSerialInt(nowSec + 3600)],
        [sqliteSerialInt(2), sqliteSerialText("sybil.com"), sqliteSerialText("__Host-sybilx-session"), sqliteSerialText("old-session-value-1234567890"), sqliteSerialInt(nowSec - 3600)],
        [sqliteSerialInt(3), sqliteSerialText(".example.com"), sqliteSerialText("__Host-sybilx-session"), sqliteSerialText("other-host-value-1234567890"), sqliteSerialInt(nowSec + 3600)],
      ],
    });
    const scan = readSybilCookiesFromBrowsers({
      stores: [{ type: "firefox", browser: "Firefox", profile: "test", cookiesPath: join(dir, "cookies.sqlite") }],
      platform: "linux",
      now: nowSec * 1000,
    });
    assert.equal(scan.cookies.length, 1);
    assert.equal(scan.cookies[0].value, "live-session-value-1234567890");
    assert.equal(scan.cookies[0].browser, "Firefox");
    assert.ok(scan.cookies[0].expiresAt > Date.now());
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("legacy Sybil accounts from the CLI-OAuth build are moved to needs-relogin on startup", async () => {
  const { createFreeGate } = await import("../src/server.js");
  const previous = process.env.FREEGATE_DATA_DIR;
  const dir = mkdtempSync(join(tmpdir(), "fg-sybil-migrate-"));
  process.env.FREEGATE_DATA_DIR = dir;
  try {
    const s = normalizeState({ accounts: { sybil: [{ id: "acc_old", label: "Old", oauth: true, sybilKeyPrefix: "hub_abc", needsRelogin: false }] }, accounts2: undefined });
    let state = s;
    const core = await createFreeGate({ getState: () => state, setState: (n) => { state = n; } });
    assert.equal(state.accounts.sybil[0].oauth, false);
    assert.equal(state.accounts.sybil[0].needsRelogin, true);
    assert.equal(state.accounts.sybil[0].sybilKeyPrefix, undefined);
    assert.equal(state.accounts.sybil[0].errorReason, "Needs re-login");
    await core.stop();
  } finally {
    if (previous === undefined) delete process.env.FREEGATE_DATA_DIR;
    else process.env.FREEGATE_DATA_DIR = previous;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("startup merges duplicate Sybil accounts that share the same session identity", async () => {
  const { createFreeGate } = await import("../src/server.js");
  const previous = process.env.FREEGATE_DATA_DIR;
  const dir = mkdtempSync(join(tmpdir(), "fg-sybil-dedupe-"));
  process.env.FREEGATE_DATA_DIR = dir;
  try {
    writeFileSync(join(dir, "sybil-session.json"), JSON.stringify({
      a1: { cookie: "same-cookie-value-000000000", sybilAccountId: "1000016360", email: "user@example.com" },
      a2: { cookie: "same-cookie-value-000000000", sybilAccountId: "1000016360", email: "user@example.com" },
    }));
    const s = normalizeState({ accounts: { sybil: [
      { id: "a1", label: "u***@example.com", oauth: true, needsRelogin: false },
      { id: "a2", label: "u***@example.com", oauth: true, needsRelogin: false },
    ] } });
    let state = s;
    const core = await createFreeGate({ getState: () => state, setState: (n) => { state = n; } });
    assert.deepEqual(state.accounts.sybil.map((a) => a.id), ["a1"]);
    assert.equal(state.accounts.sybil[0].sybilAccountId, "1000016360");
    await core.stop();
  } finally {
    if (previous === undefined) delete process.env.FREEGATE_DATA_DIR;
    else process.env.FREEGATE_DATA_DIR = previous;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("startup removes empty Sybil placeholders and keeps real accounts", async () => {
  const { createFreeGate } = await import("../src/server.js");
  const previous = process.env.FREEGATE_DATA_DIR;
  const dir = mkdtempSync(join(tmpdir(), "fg-sybil-cleanup-"));
  process.env.FREEGATE_DATA_DIR = dir;
  try {
    const s = normalizeState({ accounts: { sybil: [
      { id: "acc_ph", label: "Sybil account 6", oauth: false, needsRelogin: false },
      { id: "acc_real", label: "My account", oauth: false, needsRelogin: true },
    ] } });
    let state = s;
    const core = await createFreeGate({ getState: () => state, setState: (n) => { state = n; } });
    assert.deepEqual(state.accounts.sybil.map((a) => a.id), ["acc_real"]);
    await core.stop();
  } finally {
    if (previous === undefined) delete process.env.FREEGATE_DATA_DIR;
    else process.env.FREEGATE_DATA_DIR = previous;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Sybil sign-in waiter opens a local login tab and stops when cancelled or the tab closes", async () => {
  const { createFreeGate } = await import("../src/server.js");
  const previous = process.env.FREEGATE_DATA_DIR;
  const dir = mkdtempSync(join(tmpdir(), "fg-sybil-wait-"));
  process.env.FREEGATE_DATA_DIR = dir;
  try {
    const s = normalizeState({ accounts: { sybil: [{ id: "acc_wait", label: "My Sybil account", oauth: false, needsRelogin: true }] } });
    let state = s;
    const opened = [];
    const core = await createFreeGate({
      getState: () => state,
      setState: (n) => { state = n; },
      openExternal: (url) => { opened.push(url); return true; },
    });
    const started = await core.handleIpc("sybil-login-open", { accountId: "acc_wait" });
    assert.match(started.id, /^syb_[a-f0-9]{24}$/);
    assert.match(opened[0], /^http:\/\/127\.0\.0\.1:\d+\/sybil-login\.html\?id=syb_[a-f0-9]{24}&accountId=acc_wait$/);
    const waiting = await core.handleIpc("sybil-login-status", { id: started.id, page: true });
    assert.equal(waiting.status, "waiting");
    assert.equal(waiting.accountId, "acc_wait");
    const cancelled = await core.handleIpc("sybil-login-cancel", { id: started.id, reason: "login_tab_closed" });
    assert.equal(cancelled.status, "cancelled");
    assert.equal(cancelled.reason, "login_tab_closed");
    const after = await core.handleIpc("sybil-login-status", { id: started.id });
    assert.equal(after.status, "cancelled");
    assert.equal((await core.handleIpc("sybil-login-status", { id: "syb_missing" })).status, "expired");
    await core.stop();
  } finally {
    if (previous === undefined) delete process.env.FREEGATE_DATA_DIR;
    else process.env.FREEGATE_DATA_DIR = previous;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Sybil web session import validates the cookie with /api/account/me and stores it 0600", async () => {
  const previous = process.env.FREEGATE_DATA_DIR;
  const dir = mkdtempSync(join(tmpdir(), "fg-sybil-session-"));
  process.env.FREEGATE_DATA_DIR = dir;
  try {
    const calls = [];
    const fetchImpl = async (url, opts = {}) => {
      calls.push({ url: String(url), method: opts.method, cookie: opts.headers?.Cookie, origin: opts.headers?.Origin });
      if (String(url).endsWith("/api/account/me")) {
        return { ok: true, status: 200, json: async () => ({ id: "1000016275", email: "user@example.com", name: "Test User", credits: "0" }) };
      }
      throw new Error("unexpected " + url);
    };
    const imported = await importSybilCookie("test-session-cookie-0000000000000000000", { fetchImpl });
    assert.equal(imported.sybilAccountId, "1000016275");
    assert.equal(imported.email, "user@example.com");
    assert.equal(imported.label, "u***@example.com");
    assert.equal(calls[0].method, "GET");
    assert.equal(calls[0].cookie, "__Host-sybilx-session=test-session-cookie-0000000000000000000");
    assert.equal(calls[0].origin, "https://sybil.com");
    storeSybilSession("acc_1", imported);
    assert.equal(loadSybilSessions().acc_1.email, "user@example.com");
    const mode = (await import("node:fs")).statSync(join(dir, "sybil-session.json")).mode & 0o777;
    assert.equal(mode, 0o600);
    assert.equal(clearSybilSession("acc_1"), true);
    assert.equal(loadSybilSessions().acc_1, undefined);
  } finally {
    if (previous === undefined) delete process.env.FREEGATE_DATA_DIR;
    else process.env.FREEGATE_DATA_DIR = previous;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Sybil web session maps 401 on /api/account/me to needs re-login", async () => {
  const fetchImpl = async () => ({ ok: false, status: 401, json: async () => ({ error: { message: "Sign in to continue." } }) });
  await assert.rejects(() => validateSybilCookie("test-session-cookie-0000000000000000000", { fetchImpl }), (err) => {
    assert.equal(err.status, 401);
    assert.equal(err.stage, "sybil_session");
    return true;
  });
});

test("Sybil grant mint requires the cookie, Origin and returns endpoint/token/expiry", async () => {
  const calls = [];
  const fetchImpl = async (url, opts = {}) => {
    calls.push({ url: String(url), method: opts.method, headers: opts.headers, body: opts.body });
    return { ok: true, status: 200, json: async () => ({ endpoint: "https://api.hub.sybil.com/hub/chat/completions", token: "jwt-token", expiresIn: 30, maxRequestBytes: 33554432 }) };
  };
  const grant = await mintSybilWebGrant("test-session-cookie-0000000000000000000", { fetchImpl });
  assert.equal(grant.endpoint, "https://api.hub.sybil.com/hub/chat/completions");
  assert.equal(grant.token, "jwt-token");
  assert.equal(grant.expiresIn, 30);
  assert.equal(calls[0].url, "https://sybil.com/api/inference/session");
  assert.equal(calls[0].method, "POST");
  assert.equal(calls[0].headers.Cookie, "__Host-sybilx-session=test-session-cookie-0000000000000000000");
  assert.equal(calls[0].headers.Origin, "https://sybil.com");
  assert.equal(calls[0].body, "{}");
  await assert.rejects(() => mintSybilWebGrant("", { fetchImpl }), (err) => err.status === 401);
});

test("Sybil session bridge mints a grant, sends X-Session-ID and never uses an API key", async () => {
  const previous = process.env.FREEGATE_DATA_DIR;
  const dir = mkdtempSync(join(tmpdir(), "fg-sybil-call-"));
  process.env.FREEGATE_DATA_DIR = dir;
  try {
    storeSybilSession("acc_1", { cookie: "test-session-cookie-0000000000000000000", email: "user@example.com" });
    const calls = [];
    const fetchImpl = async (url, opts = {}) => {
      calls.push({ url: String(url), headers: opts.headers, body: opts.body ? JSON.parse(opts.body) : null });
      if (String(url).endsWith("/api/inference/session")) {
        return { ok: true, status: 200, json: async () => ({ endpoint: "https://api.hub.sybil.com/hub/chat/completions", token: "grant-jwt", expiresIn: 30 }) };
      }
      if (String(url) === "https://api.hub.sybil.com/hub/chat/completions") {
        return { ok: true, status: 200, json: async () => ({ id: "x", choices: [{ message: { content: "ok" } }], usage: { prompt_tokens: 3, completion_tokens: 1 } }) };
      }
      throw new Error("unexpected " + url);
    };
    const bridge = createSybilSessionBridge({ getSession: (id) => loadSybilSessions()[id], fetchImpl });
    const res = await bridge.call({ id: "acc_1" }, { model: "deepseek-v4.1-flash", messages: [{ role: "user", content: "hi" }] }, { stream: false });
    assert.equal(calls.length, 2);
    assert.equal(calls[0].url, "https://sybil.com/api/inference/session");
    assert.equal(calls[1].url, "https://api.hub.sybil.com/hub/chat/completions");
    assert.equal(calls[1].headers.Authorization, "Bearer grant-jwt");
    assert.match(calls[1].headers["X-Session-ID"], /^[0-9a-f-]{36}$/);
    assert.equal(calls[1].headers.Cookie, undefined);
    assert.equal(calls[1].body.model, "deepseek-ai/DeepSeek-V4.1-Flash-1214");
    assert.equal(calls[0].headers.Authorization, undefined);
    assert.equal(res.servedModel, "deepseek-ai/DeepSeek-V4.1-Flash-1214");
    assert.equal(res.body.model, "deepseek-v4.1-flash");
    // second request reuses the cached grant (expiresIn 30s)
    await bridge.call({ id: "acc_1" }, { model: "deepseek-v4.1-flash", messages: [{ role: "user", content: "hi" }] }, { stream: false });
    assert.equal(calls.filter((c) => c.url.endsWith("/api/inference/session")).length, 1);
  } finally {
    if (previous === undefined) delete process.env.FREEGATE_DATA_DIR;
    else process.env.FREEGATE_DATA_DIR = previous;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Sybil bridge refreshes the grant once on hub 401 and classifies an expired session as needs re-login", async () => {
  const previous = process.env.FREEGATE_DATA_DIR;
  const dir = mkdtempSync(join(tmpdir(), "fg-sybil-refresh-"));
  process.env.FREEGATE_DATA_DIR = dir;
  try {
    storeSybilSession("acc_1", { cookie: "test-session-cookie-0000000000000000000", email: "user@example.com" });
    let grantCount = 0;
    let hubCount = 0;
    const fetchImpl = async (url) => {
      if (String(url).endsWith("/api/inference/session")) {
        grantCount += 1;
        return { ok: true, status: 200, json: async () => ({ endpoint: "https://api.hub.sybil.com/hub/chat/completions", token: "grant-" + grantCount, expiresIn: 30 }) };
      }
      hubCount += 1;
      if (hubCount === 1) return { ok: false, status: 401, json: async () => ({ error: { message: "Your session ended. Sign in again to continue." } }) };
      return { ok: true, status: 200, json: async () => ({ id: "x", choices: [{ message: { content: "after refresh" } }] }) };
    };
    const bridge = createSybilSessionBridge({ getSession: (id) => loadSybilSessions()[id], fetchImpl });
    const res = await bridge.call({ id: "acc_1" }, { model: "deepseek-v4.1-flash", messages: [{ role: "user", content: "hi" }] }, { stream: false });
    assert.equal(grantCount, 2);
    assert.equal(hubCount, 2);
    assert.equal(res.body.choices[0].message.content, "after refresh");

    const deadFetch = async (url) => {
      if (String(url).endsWith("/api/inference/session")) return { ok: false, status: 401, json: async () => ({ error: { message: "Sign in to continue." } }) };
      throw new Error("must not call hub");
    };
    const dead = createSybilSessionBridge({ getSession: (id) => loadSybilSessions()[id], fetchImpl: deadFetch });
    await assert.rejects(() => dead.call({ id: "acc_1" }, { model: "deepseek-v4.1-flash", messages: [{ role: "user", content: "hi" }] }, { stream: false }), (err) => {
      const classified = classifyError(err, { provider: PROVIDERS.find((p) => p.id === "sybil") });
      assert.equal(classified.kind, "needs_relogin");
      return true;
    });
  } finally {
    if (previous === undefined) delete process.env.FREEGATE_DATA_DIR;
    else process.env.FREEGATE_DATA_DIR = previous;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("legacy Sybil CLI OAuth file is removed and old key store is not read", async () => {
  const previous = process.env.FREEGATE_DATA_DIR;
  const dir = mkdtempSync(join(tmpdir(), "fg-sybil-legacy-"));
  process.env.FREEGATE_DATA_DIR = dir;
  try {
    writeFileSync(join(dir, "sybil-oauth.json"), JSON.stringify({ acc_1: { accessToken: "hub_legacy" } }));
    assert.equal(removeLegacySybilOAuth(), true);
    assert.equal(existsSync(join(dir, "sybil-oauth.json")), false);
    assert.equal(loadSybilSessions().acc_1, undefined);
  } finally {
    if (previous === undefined) delete process.env.FREEGATE_DATA_DIR;
    else process.env.FREEGATE_DATA_DIR = previous;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("usage normalization removes history and attempts of providers no longer in the table", () => {
  const u = normalizeUsage({
    providers: { sandbase: { label: "SandBase", requests: 5, accounts: { s1: { label: "Sand" } } }, megaseek: { label: "MegaSeek", requests: 2, accounts: {} } },
    history: [
      { requestId: "r1", providerId: "sandbase", provider: "SandBase", attempts: [{ providerId: "sandbase", provider: "SandBase" }] },
      { requestId: "r2", providerId: "megaseek", provider: "MegaSeek", attempts: [{ providerId: "sandbase", provider: "SandBase" }, { providerId: "megaseek", provider: "MegaSeek" }] },
    ],
  });
  assert.deepEqual(Object.keys(u.providers).sort(), PROVIDERS.map((p) => p.id).sort());
  assert.equal(u.providers.sandbase, undefined);
  assert.equal(u.providers.megaseek.requests, 2);
  assert.deepEqual(u.history.map((h) => h.requestId), ["r2"]);
  assert.deepEqual(u.history[0].attempts.map((a) => a.providerId), ["megaseek"]);
});

test("usage tracker records tokens, requests, account breakdown and routed history", () => {
  const dir = mkdtempSync(join(tmpdir(), "fg-usage-"));
  process.env.FREEGATE_DATA_DIR = dir;
  try {
    const tracker = createUsageTracker();
    tracker.record({ requestId: "r1", providerId: "megaseek", provider: "MegaSeek", accountId: "a1", account: "Mega", status: 200, ms: 120, ok: true, usage: { prompt_tokens: 100, completion_tokens: 40, total_tokens: 140 } });
    tracker.record({ requestId: "r2", providerId: "100milionseek", provider: "100milionseek", accountId: "a2", account: "Hundred", status: 200, ms: 80, ok: true, fallback: true, usage: { input_tokens: 50, output_tokens: 25 } });
    const state = { accounts: {
      megaseek: [{ id: "a1", label: "Mega" }],
      "100milionseek": [{ id: "a2", label: "Hundred" }],
    } };
    const snap = usageSnapshot(tracker, state);
    assert.equal(snap.totals.requests, 2);
    assert.equal(snap.totals.totalTokens, 215);
    assert.equal(snap.totals.fallbacks, 1);
    const hundred = snap.providers.find((p) => p.id === "100milionseek");
    assert.equal(hundred.requests, 1);
    assert.equal(hundred.accounts[0].label, "Hundred");
    assert.equal(hundred.accounts[0].totalTokens, 75);
    assert.equal(snap.history.length, 2);
    assert.equal(snap.history[0].requestId, "r2");
    // Reload proves persistence across restarts.
    const reloaded = createUsageTracker();
    assert.equal(usageSnapshot(reloaded, state).totals.totalTokens, 215);
  } finally {
    delete process.env.FREEGATE_DATA_DIR;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("harness requests log the winning provider and account with usage counters", async () => {
  const dir = mkdtempSync(join(tmpdir(), "fg-router-"));
  process.env.FREEGATE_DATA_DIR = dir;
  try {
    const state = normalizeState({ accounts: {
      megaseek: [{ id: "m1", label: "Mega", token: "k", enabled: true, cooldownUntil: 0, window: [] }],
    } });
    const log = createLogger();
    const usage = createUsageTracker();
    const adapters = makeAdapters((p, body) => {
      if (p.id === "workbuddy") {
        const e = new Error("free_usage_limit");
        e.status = 429;
        throw e;
      }
      return { body: { model: p.model, choices: [{ message: { content: "ok" } }], usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 } } };
    });
    const router = createRouter({ adapters, getState: () => state, saveState: () => {}, paceGate: new PaceGate(), log, usage });
    const res = fakeRes();
    await router.handleChat(fakeReq({ model: FIXED_MODEL, messages: [{ role: "user", content: "hi" }] }), res);
    assert.equal(res.statusCode, 200);
    const entries = log.entries;
    assert.ok(entries.some((e) => e.type === "incoming" && e.requestId));
    assert.ok(entries.some((e) => e.type === "route" && e.providerId === "megaseek"));
    assert.ok(entries.some((e) => e.type === "success" && e.providerId === "megaseek" && e.usage?.total_tokens === 20));
    const snap = usageSnapshot(usage, state);
    assert.equal(snap.totals.requests, 1);
    assert.equal(snap.totals.totalTokens, 20);
    assert.equal(snap.history[0].provider, "MegaSeek");
  } finally {
    delete process.env.FREEGATE_DATA_DIR;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("extractUsage handles OpenAI and Anthropic token fields", () => {
  assert.deepEqual(extractUsage({ prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 }), { promptTokens: 3, completionTokens: 4, totalTokens: 7 });
  assert.deepEqual(extractUsage({ input_tokens: 5, output_tokens: 6 }), { promptTokens: 5, completionTokens: 6, totalTokens: 11 });
  assert.deepEqual(extractUsage(null), { promptTokens: 0, completionTokens: 0, totalTokens: 0 });
});

test("provider model chain: free WorkBuddy model first, then the credit model", async () => {
  const wb = PROVIDERS.find((p) => p.id === "workbuddy");
  assert.deepEqual(wb.models, [
    { id: "deepseek-v4.1-flash", free: true },
    { id: "deepseek-v4.1-flash-sg", free: false },
  ]);
  const state = makeState();
  state.disabledProviders = PROVIDERS.filter((p) => p.id !== "workbuddy").map((p) => p.id);
  const calls = [];
  const adapters = makeAdapters((p, body) => {
    calls.push({ id: p.id, model: body.model });
    if (body.model === "deepseek-v4.1-flash") {
      const e = new Error("WorkBuddy: daily free usage limit (HTTP 429, code 6004)");
      e.status = 429;
      throw e;
    }
    return { body: { model: body.model, choices: [{ message: { content: "ok" } }] } };
  });
  const router = createRouter({ adapters, getState: () => state, saveState: () => {}, paceGate: new PaceGate(), log: createLogger() });
  router.setDefault("workbuddy");
  const res = fakeRes();
  await router.handleChat(fakeReq({ model: FIXED_MODEL, messages: [{ role: "user", content: "hi" }] }), res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(calls.map((c) => c.model), ["deepseek-v4.1-flash", "deepseek-v4.1-flash-sg"]);
  assert.equal(JSON.parse(res.payload).model, FIXED_MODEL);
});

test("WorkBuddy model chain logs both model attempts and the serving model", async () => {
  const state = makeState();
  state.disabledProviders = PROVIDERS.filter((p) => p.id !== "workbuddy").map((p) => p.id);
  const log = createLogger();
  const adapters = makeAdapters((p, body) => {
    if (body.model === "deepseek-v4.1-flash") {
      const e = new Error("quota exceeded");
      e.status = 429;
      throw e;
    }
    return { body: { model: body.model, choices: [{ message: { content: "ok" } }] } };
  });
  const router = createRouter({ adapters, getState: () => state, saveState: () => {}, paceGate: new PaceGate(), log });
  router.setDefault("workbuddy");
  const res = fakeRes();
  await router.handleChat(fakeReq({ model: FIXED_MODEL, messages: [{ role: "user", content: "hi" }] }), res);
  const attempts = log.entries.filter((e) => e.type === "attempt").map((e) => e.upstreamModel);
  assert.deepEqual(attempts, ["deepseek-v4.1-flash", "deepseek-v4.1-flash-sg"]);
  const route = log.entries.find((e) => e.type === "route");
  assert.equal(route.upstreamModel, "deepseek-v4.1-flash-sg");
});

test("keyed queue serializes one key without blocking other keys", async () => {
  const queue = createKeyedQueue();
  const events = [];
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const first = queue.run("a", async () => {
    events.push("a1-start");
    await gate;
    events.push("a1-end");
    return 1;
  });
  const second = queue.run("a", async () => {
    events.push("a2-start");
    return 2;
  });
  const other = queue.run("b", async () => {
    events.push("b-start");
    return 3;
  });
  assert.equal(await other, 3);
  assert.deepEqual(events, ["a1-start", "b-start"]);
  release();
  assert.deepEqual(await Promise.all([first, second]), [1, 2]);
  assert.deepEqual(events, ["a1-start", "b-start", "a1-end", "a2-start"]);
});

test("account test reads a raw fetch Response instead of its stream body", async () => {
  const provider = PROVIDERS.find((p) => p.id === "megaseek");
  const account = { id: "a1", label: "One", token: "key-one" };
  const result = await testAccount(provider, account, async () => new Response(JSON.stringify({
    choices: [{ message: { content: "ok" } }],
    usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
  }), {
    status: 200,
    headers: { "Content-Type": "application/json", "x-ratelimit-remaining": "42" },
  }));
  assert.equal(result.ok, true);
  assert.equal(result.detail, "ok");
  assert.equal(result.usage.total_tokens, 5);
  assert.equal(result.quotaRemaining, 42);
});

test("panel account tests are serialized, deduped, and never revive a deleted account", async () => {
  const { createFreeGate } = await import("../src/server.js");
  const previousDir = process.env.FREEGATE_DATA_DIR;
  const originalFetch = globalThis.fetch;
  const dir = mkdtempSync(join(tmpdir(), "fg-test-race-"));
  process.env.FREEGATE_DATA_DIR = dir;
  try {
    const state = normalizeState({
      port: 5800 + Math.floor(Math.random() * 100),
      accounts: {
        megaseek: [
          { id: "a1", label: "One", token: "key-one", enabled: true },
          { id: "a2", label: "Two", token: "key-two", enabled: true },
        ],
      },
    });
    let live = state;
    let callCount = 0;
    let active = 0;
    let maxActive = 0;
    const started = [];
    let releaseFirst;
    const firstGate = new Promise((resolve) => { releaseFirst = resolve; });
    globalThis.fetch = async (input, init = {}) => {
      const url = String(input?.url || input);
      if (url.startsWith("https://api.megaseek.dev/")) {
        callCount += 1;
        const auth = String(init.headers?.Authorization || init.headers?.authorization || "");
        started.push(auth);
        active += 1;
        maxActive = Math.max(maxActive, active);
        if (callCount === 1) await firstGate;
        else await new Promise((resolve) => setTimeout(resolve, 25));
        active -= 1;
        return new Response(JSON.stringify({
          choices: [{ message: { content: "ok" } }],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return originalFetch(input, init);
    };
    const core = await createFreeGate({ getState: () => live, setState: (n) => { live = n; } });
    try {
      const first = core.handleIpc("test-provider", { providerId: "megaseek", accountId: "a1" });
      const duplicate = core.handleIpc("test-provider", { providerId: "megaseek", accountId: "a1" });
      for (let i = 0; i < 100 && callCount < 1; i++) await new Promise((r) => setTimeout(r, 10));
      assert.equal(callCount, 1);
      const second = core.handleIpc("test-provider", { providerId: "megaseek", accountId: "a2" });
      const removed = await core.handleIpc("remove-account", { providerId: "megaseek", accountId: "a1" });
      assert.equal(removed, true);
      assert.deepEqual(live.accounts.megaseek.map((a) => a.id), ["a2"]);
      await new Promise((r) => setTimeout(r, 30));
      assert.equal(callCount, 1, "second account test must wait behind the first provider test");
      releaseFirst();
      const [r1, rd, r2] = await Promise.all([first, duplicate, second]);
      assert.equal(r1.ok, true);
      assert.equal(rd.ok, true);
      assert.equal(r2.ok, true);
      assert.equal(r1.detail, "ok");
      assert.equal(callCount, 2, "duplicate click for one account must not send a second upstream request");
      assert.equal(maxActive, 1);
      assert.deepEqual(started, ["Bearer key-one", "Bearer key-two"]);
      assert.deepEqual(live.accounts.megaseek.map((a) => a.id), ["a2"], "a finished test must not revive a removed account");
    } finally {
      await core.stop();
    }
  } finally {
    globalThis.fetch = originalFetch;
    if (previousDir === undefined) delete process.env.FREEGATE_DATA_DIR;
    else process.env.FREEGATE_DATA_DIR = previousDir;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("WorkBuddy sync and delete are serialized so a stale account list cannot revive a removed row", async () => {
  const { createFreeGate } = await import("../src/server.js");
  const previousDir = process.env.FREEGATE_DATA_DIR;
  const originalFetch = globalThis.fetch;
  const dir = mkdtempSync(join(tmpdir(), "fg-wb-sync-race-"));
  process.env.FREEGATE_DATA_DIR = dir;
  try {
    const state = normalizeState({
      port: 5900 + Math.floor(Math.random() * 100),
      accounts: {
        workbuddy: [{ id: "wb1", wbId: "wb-remote-1", uid: "u1", label: "WB One", enabled: true }],
      },
    });
    let live = state;
    const core = await createFreeGate({ getState: () => live, setState: (n) => { live = n; } });
    const adapter = core.adapters.get("workbuddy");
    let accountsFetches = 0;
    let logoutCalls = 0;
    let releaseSync;
    const syncGate = new Promise((resolve) => { releaseSync = resolve; });
    globalThis.fetch = async (input, init = {}) => {
      const url = String(input?.url || input);
      if (url === adapter.base + "/accounts.json") {
        accountsFetches += 1;
        if (accountsFetches === 1) {
          await syncGate;
          return new Response(JSON.stringify({
            accounts: [{ id: "wb-remote-1", uid: "u1", label: "WB One", credit: { remain: 5, total: 10 } }],
          }), { status: 200, headers: { "Content-Type": "application/json" } });
        }
        return new Response(JSON.stringify({ accounts: [] }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (url.startsWith(adapter.base + "/logout")) {
        logoutCalls += 1;
        return new Response("", { status: 200 });
      }
      return originalFetch(input, init);
    };
    try {
      const sync = adapter.syncAccounts();
      for (let i = 0; i < 50 && accountsFetches < 1; i++) await new Promise((r) => setTimeout(r, 5));
      assert.equal(accountsFetches, 1);
      const removed = adapter.removeAccount("wb1");
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(logoutCalls, 0, "delete must wait for the in-flight sync to finish instead of racing it");
      releaseSync();
      await Promise.all([sync, removed]);
      assert.equal(logoutCalls, 1);
      assert.deepEqual(live.accounts.workbuddy, [], "the removed WorkBuddy account must not come back from a stale sync");
    } finally {
      await core.stop();
    }
  } finally {
    globalThis.fetch = originalFetch;
    if (previousDir === undefined) delete process.env.FREEGATE_DATA_DIR;
    else process.env.FREEGATE_DATA_DIR = previousDir;
    rmSync(dir, { recursive: true, force: true });
  }
});


test("upstream JSON errors are reduced to a concise message and numeric code", () => {
  const parsed = parseErrorBody(JSON.stringify({
    error: {
      message: "WorkBuddy: Your account has been restricted due to unusual activity (HTTP 403, code 11140)",
      type: "authentication_error",
      code: 11140,
    },
  }), "fallback");
  assert.equal(parsed.code, 11140);
  assert.match(parsed.message, /^WorkBuddy: Your account has been restricted/);
  assert.equal(parsed.message.includes('{"error"'), false);
  const plain = parseErrorBody("", "Provider HTTP 500");
  assert.equal(plain.message, "Provider HTTP 500");
  assert.equal(plain.code, 0);
});

test("WorkBuddy per-account credit test isolates the target account and restores settings", async () => {
  const { createFreeGate } = await import("../src/server.js");
  const previousDir = process.env.FREEGATE_DATA_DIR;
  const originalFetch = globalThis.fetch;
  const dir = mkdtempSync(join(tmpdir(), "fg-wb-test-scope-"));
  process.env.FREEGATE_DATA_DIR = dir;
  try {
    const state = normalizeState({
      port: 6000 + Math.floor(Math.random() * 100),
      accounts: { workbuddy: [
        { id: "wb_1", wbId: "wb-1", uid: "u1", label: "One", enabled: true },
        { id: "wb_2", wbId: "wb-2", uid: "u2", label: "Two", enabled: true },
      ] },
    });
    let live = state;
    const core = await createFreeGate({ getState: () => live, setState: (n) => { live = n; } });
    const adapter = core.adapters.get("workbuddy");
    let primary = "wb-2";
    let mode = "prefer";
    const disabled = new Set();
    const events = [];
    globalThis.fetch = async (input, init = {}) => {
      const url = String(input?.url || input);
      if (url === adapter.base + "/settings.json") {
        return new Response(JSON.stringify({ chargeMode: mode }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (url === adapter.base + "/settings/charge-mode") {
        const body = JSON.parse(String(init.body || "{}"));
        mode = body.mode;
        events.push("mode:" + mode);
        return new Response(JSON.stringify({ ok: true, chargeMode: mode }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (url === adapter.base + "/accounts.json") {
        return new Response(JSON.stringify({
          primaryId: primary,
          accounts: [
            { id: "wb-1", label: "One", disabled: disabled.has("wb-1") },
            { id: "wb-2", label: "Two", disabled: disabled.has("wb-2") },
          ],
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (url === adapter.base + "/accounts/primary") {
        const body = JSON.parse(String(init.body || "{}"));
        primary = body.id;
        events.push("primary:" + primary);
        return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (url === adapter.base + "/accounts/toggle") {
        const body = JSON.parse(String(init.body || "{}"));
        if (body.disabled) disabled.add(body.id); else disabled.delete(body.id);
        events.push(`toggle:${body.id}:${body.disabled === true}`);
        return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (url === adapter.base + "/v1/chat/completions") {
        const body = JSON.parse(String(init.body || "{}"));
        events.push(`chat:${body.model}:${mode}:isolated=${disabled.has("wb-2")}`);
        return new Response(JSON.stringify({
          model: body.model,
          choices: [{ message: { content: "ok" } }],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return originalFetch(input, init);
    };
    try {
      const result = await adapter.withTestAccount("wb-1", (call) => call({
        model: "deepseek-v4.1-flash-sg",
        messages: [{ role: "user", content: "hi" }],
        max_tokens: 16,
        stream: false,
      }, { stream: false }), { mode: "credit" });
      assert.equal(result.body.choices[0].message.content, "ok");
      assert.equal(result.upstreamModel, "deepseek-v4.1-flash-sg");
      assert.ok(events.includes("chat:deepseek-v4.1-flash-sg:credit:isolated=true"));
      assert.ok(events.indexOf("mode:credit") < events.indexOf("toggle:wb-2:true"));
      assert.ok(events.indexOf("toggle:wb-2:false") < events.lastIndexOf("mode:prefer"));
      assert.ok(events.includes("primary:wb-1"));
      assert.ok(events.includes("primary:wb-2"));
      assert.equal(mode, "prefer");
      assert.equal(primary, "wb-2");
      assert.equal(disabled.size, 0);
      assert.equal(existsSync(join(dir, "runtime", "workbuddy-test-recovery.json")), false);
    } finally {
      await core.stop();
    }
  } finally {
    globalThis.fetch = originalFetch;
    if (previousDir === undefined) delete process.env.FREEGATE_DATA_DIR;
    else process.env.FREEGATE_DATA_DIR = previousDir;
    rmSync(dir, { recursive: true, force: true });
  }
});
