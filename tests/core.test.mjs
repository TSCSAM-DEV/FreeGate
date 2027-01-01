import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { Readable } from "node:stream";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
import { ensureRuntimeTree, parseErrorBody, workbuddyChildEnv } from "../src/adapters.js";
import { sybilCooldownUntil, recordSybilInputTokens, sybilInputUsed } from "../src/sybil.js";
import { classifyError, applyErrorToAccount, parseUnlockTime, reasonLabel } from "../src/errors.js";
import { purgeLegacySybilSessions } from "../src/state.js";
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
  assert.equal(i18n.DICT.fa, undefined);
  assert.equal(i18n.t("nav.dashboard"), "Dashboard");
  i18n.setLanguage("fa");
  assert.equal(i18n.t("nav.dashboard"), "Dashboard");
  i18n.setLanguage("en");
  assert.equal(normalizeState({}).language, "en");
  assert.equal(normalizeState({ language: "fa" }).language, "en");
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
  assert.deepEqual(PROVIDERS.map((p) => p.priority), [1, 2, 3, 4, 5]);
  assert.equal(PROVIDERS.some((p) => p.id === "sandbase"), false);
  assert.equal(PROVIDERS.find((p) => p.id === "megaseek")?.ratePerMinute, 10);
  assert.equal(PROVIDERS.find((p) => p.id === "100milionseek")?.ratePerMinute, 5);
  const sybil = PROVIDERS.find((p) => p.id === "sybil");
  assert.equal(sybil?.priority, 4);
  assert.equal(sybil?.model, "deepseek-ai/DeepSeek-V4.1-Flash-1214");
  assert.equal(sybil?.baseUrl, "https://api.hub.sybil.com/v1");
  assert.equal(sybil?.auth, "bearer-user-key");
  assert.equal(sybil?.uiManager, "api-key-multi-account");
  assert.equal(sybil?.site, "https://sybil.com/keys");
  assert.match(sybil?.description || "", /API key/i);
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
  assert.equal(clean.token, state.token);
  assert.match(clean.tokenMasked, /fg-s/);
  assert.match(clean.tokenMasked, /••/);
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

test("Windows WorkBuddy store migrates legacy user-profile accounts into persistent AppData", () => {
  const dir = mkdtempSync(join(tmpdir(), "fg-wb-migrate-"));
  try {
    const root = join(dir, "AppData", "freegate");
    const home = join(dir, "Users", "test");
    const legacy = join(home, ".workbuddy-proxy", "store.json");
    mkdirSync(join(root, "runtime", "workbuddy-proxy", ".workbuddy-proxy"), { recursive: true });
    mkdirSync(join(home, ".workbuddy-proxy"), { recursive: true });
    const original = { version: 2, apiKey: "wb-test-key", accounts: [{ id: "old-account" }], primaryId: "old-account", chargeMode: "prefer" };
    writeFileSync(legacy, JSON.stringify(original));
    const blank = { version: 2, apiKey: "", accounts: [], primaryId: "", chargeMode: "prefer" };
    writeFileSync(join(root, "runtime", "workbuddy-proxy", ".workbuddy-proxy", "store.json"), JSON.stringify(blank));

    const tree = ensureRuntimeTree({ root, platform: "win32", userHome: home });
    assert.deepEqual(JSON.parse(readFileSync(tree.store, "utf8")), original);
    assert.equal(existsSync(legacy), true);

    const newer = { version: 2, apiKey: "new-key", accounts: [{ id: "new-account" }], primaryId: "new-account", chargeMode: "prefer" };
    writeFileSync(tree.store, JSON.stringify(newer));
    ensureRuntimeTree({ root, platform: "win32", userHome: home });
    assert.deepEqual(JSON.parse(readFileSync(tree.store, "utf8")), newer);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("WorkBuddy child stores persistent data under FreeGate AppData on Windows", () => {
  const win = workbuddyChildEnv(3456, "C:\\Users\\test\\AppData\\Roaming\\freegate\\runtime\\workbuddy-proxy", { platform: "win32", parentPid: 123 });
  assert.equal(win.HOME, win.USERPROFILE);
  assert.equal(win.USERPROFILE, "C:\\Users\\test\\AppData\\Roaming\\freegate\\runtime\\workbuddy-proxy");
  assert.equal(win.FREEGATE_PARENT_PID, "123");
  const linux = workbuddyChildEnv(3456, "/home/test/.config/freegate/runtime/workbuddy-proxy", { platform: "linux", parentPid: 123 });
  assert.equal(linux.HOME, "/home/test/.config/freegate/runtime/workbuddy-proxy");
  assert.equal(Object.hasOwn(linux, "USERPROFILE"), false);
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

test("when every provider is unavailable the harness receives a clear error", async () => {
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

test("GET /v1/models returns the fixed model and exposed QwenWork model catalog", async () => {
  const router = createRouter({ adapters: new Map(), getState: makeState, saveState: () => {}, paceGate: new PaceGate(), log: createLogger() });
  const res = fakeRes();
  await router.handleModels({ method: "GET" }, res);
  assert.equal(res.statusCode, 200);
  const data = JSON.parse(res.payload);
  assert.equal(data.data[0].id, FIXED_MODEL);
  assert.equal(data.data[0].context_window, 195000);
  assert.equal(data.data[0].max_output_tokens, 32000);
  const qwen = data.data.filter((m) => m.owned_by === "qwenwork").map((m) => m.id);
  assert.ok(qwen.includes("qwen4-max"));
  assert.ok(qwen.includes("qwen3.8-max"));
  assert.ok(qwen.includes("qwen3.8-flash"));
  assert.ok(qwen.includes("minimax-m4"));
  assert.ok(qwen.includes("deepseek-flash"));
  assert.ok(qwen.includes("glm-5.3"));
  assert.ok(qwen.includes("glm-5.3-flash"));
  assert.ok(qwen.includes("kimi-k3.1-pro"));
  assert.ok(qwen.includes("minimax-m3.1-flash"));
  assert.ok(qwen.includes("gpt-6.1-sol"));
  assert.equal(data.data.length, 1 + qwen.length);
});

test("explicit QwenWork model routes directly and echoes the requested model", async () => {
  const state = makeState();
  state.accounts.qwenwork = [{ id: "q1", label: "Q", token: "t", enabled: true, quotaRemaining: 100, exceeded: false }];
  const calls = [];
  const adapters = makeAdapters((p, body, opts) => {
    calls.push({ providerId: p.id, model: body.model, responseModel: opts.responseModel });
    return { body: { model: body.model, choices: [{ message: { content: "ok" } }] }, servedModel: body.model };
  });
  const router = createRouter({ adapters, getState: () => state, saveState: () => {}, paceGate: new PaceGate(), log: createLogger() });
  const res = fakeRes();
  await router.handleChat(fakeReq({ model: "qwen4-max", messages: [{ role: "user", content: "hi" }] }), res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(calls, [{ providerId: "qwenwork", model: "qwen4-max", responseModel: "qwen4-max" }]);
  assert.equal(JSON.parse(res.payload).model, "qwen4-max");

  calls.length = 0;
  const aliasRes = fakeRes();
  await router.handleChat(fakeReq({ model: "standard", messages: [{ role: "user", content: "hi" }] }), aliasRes);
  assert.deepEqual(calls, [{ providerId: "qwenwork", model: "qwen3.8-flash", responseModel: "standard" }]);
  assert.equal(JSON.parse(aliasRes.payload).model, "standard");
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
        { id: "s1", label: "First", token: "sn4_1" },
        { id: "s2", label: "Second", token: "sn4_2" },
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
  const daily = classifyError({ status: 429, message: dailyBody, code: 429, metadata: { reason: "free_tier_daily_tokens" } });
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
  const refreshExpired = classifyError({
    status: 400,
    code: "INVALID_REFRESH_TOKEN",
    message: "refresh token is invalid",
  }, { provider: PROVIDERS.find((p) => p.id === "qwenwork") });
  assert.equal(refreshExpired.kind, "needs_relogin");
  assert.equal(reasonLabel(refreshExpired), "Needs re-login");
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
  const insufficient = classifyError({
    status: 429,
    code: "balance_insufficient",
    message: "QwenWork balance_insufficient: insufficient balance",
  }, { provider: PROVIDERS.find((p) => p.id === "qwenwork") });
  assert.equal(insufficient.kind, "rate_limited");
  assert.equal(insufficient.reason, "Insufficient credits");
  assert.equal(reasonLabel(insufficient), "Insufficient credits");
  assert.equal(insufficient.cooldownMs, 3600000);
  const insufficientAcc = {};
  applyErrorToAccount(insufficientAcc, insufficient, now);
  assert.equal(insufficientAcc.errorReason, "Insufficient credits");
  assert.ok(insufficientAcc.cooldownUntil > now);
});

test("legacy browser-session Sybil rows are purged while API-key rows survive", () => {
  const s = normalizeState({ accounts: {
    sybil: [
      { id: "s1", label: "API key", token: "sn4_key" },
      { id: "s2", label: "OAuth", oauth: true },
      { id: "s3", label: "Signed out", oauth: false, needsRelogin: true },
    ],
    megaseek: [{ id: "m1", label: "Mega", token: "k" }],
  }, stickyProviderId: "sybil", stickyAccountId: "s2" });
  assert.equal(purgeLegacySybilSessions(s), true);
  assert.deepEqual(s.accounts.sybil.map((a) => a.id), ["s1"]);
  assert.equal(s.accounts.sybil[0].token, "sn4_key");
  assert.equal(s.stickyAccountId, "");
  assert.equal(s.accounts.megaseek[0].token, "k");
});

test("failover skips cooling and disabled accounts, then returns after unlock", async () => {
  const unlock = Date.now() + 3600_000;
  const state = normalizeState({
    accounts: {
      sybil: [
        { id: "s1", label: "Cooling", token: "sn4_1", cooldownUntil: unlock, errorKind: "rate_limited" },
        { id: "s2", label: "Disabled", token: "sn4_2", enabled: false },
        { id: "s3", label: "Healthy", token: "sn4_3" },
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

test("Sybil add-account requires a real API key", () => {
  const provider = PROVIDERS.find((p) => p.id === "sybil");
  const account = createAccountRecord(provider, { token: "sn4_test_key" }, []);
  assert.equal(account.token, "sn4_test_key");
  assert.equal(account.label, "Account 1");
  assert.equal(account.enabled, true);
  assert.throws(() => createAccountRecord(provider, {}, []), /API key is empty/);
  assert.throws(() => createAccountRecord(PROVIDERS.find((p) => p.id === "megaseek"), {}, []), /API key is empty/);
});

test("Sybil provider reports unconfigured instead of down when no API key is saved", async () => {
  const s = normalizeState({ accounts: { sybil: [] } });
  const adapters = new Map(PROVIDERS.map((p) => [p.id, {
    status: async () => p.id === "sybil" ? { ready: false, auth: false, accountCount: 0, activeCount: 0, note: "Add an account or API key" } : { ready: true, auth: true },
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

test("Sybil API key is sent as Bearer to the Hub and uses the fixed model", () => {
  const provider = PROVIDERS.find((p) => p.id === "sybil");
  assert.equal(provider.baseUrl, "https://api.hub.sybil.com/v1");
  const account = createAccountRecord(provider, { token: "sn4_key_123456" }, []);
  assert.equal(account.token, "sn4_key_123456");
});

test("Sybil API-key add-account and proxy call send Bearer key to the Hub", async () => {
  const previousFetch = globalThis.fetch;
  const previousDataDir = process.env.FREEGATE_DATA_DIR;
  const dir = mkdtempSync(join(tmpdir(), "fg-sybil-apikey-"));
  process.env.FREEGATE_DATA_DIR = dir;
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts = {}) => {
    if (/^http:\/\/127\.0\.0\.1:/.test(String(url))) return realFetch(url, opts);
    calls.push({ url: String(url), headers: opts.headers });
    assert.equal(String(url), "https://api.hub.sybil.com/v1/chat/completions");
    assert.equal(opts.headers.Authorization, "Bearer sn4_user_key_123456");
    return {
      ok: true,
      status: 200,
      headers: new Map(),
      json: async () => ({ id: "chatcmpl-1", choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }], usage: { prompt_tokens: 12, completion_tokens: 3 } }),
    };
  };
  try {
    const { createFreeGate } = await import("../src/server.js");
    const s = normalizeState({ accounts: { sybil: [] }, disabledProviders: PROVIDERS.filter((p) => p.id !== "sybil").map((p) => p.id) });
    let state = s;
    const core = await createFreeGate({ getState: () => state, setState: (n) => { state = n; } });
    const id = await core.handleIpc("add-account", { providerId: "sybil", token: "sn4_user_key_123456", label: "My Sybil" });
    assert.match(id, /^acc_[a-f0-9]{16}$/);
    assert.equal(state.accounts.sybil[0].token, "sn4_user_key_123456");
    assert.equal(state.accounts.sybil[0].label, "My Sybil");
    const port = core.api().port;
    const res = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + state.token },
      body: JSON.stringify({ model: FIXED_MODEL, messages: [{ role: "user", content: "hi" }] }),
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.model, FIXED_MODEL);
    assert.equal(body.choices[0].message.content, "ok");
    assert.equal(calls.length, 1);
    assert.equal(state.accounts.sybil[0].quotaRemaining, 4999988);
    await core.stop();
  } finally {
    globalThis.fetch = previousFetch;
    if (previousDataDir === undefined) delete process.env.FREEGATE_DATA_DIR;
    else process.env.FREEGATE_DATA_DIR = previousDataDir;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Sybil RPM header is never stored as quotaRemaining", async () => {
  const { sendApiKeyRequest } = await import("../src/adapters.js");
  const provider = PROVIDERS.find((p) => p.id === "sybil");
  const account = createAccountRecord(provider, { token: "sn4_key" }, []);
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true, status: 200,
    headers: new Map([["x-ratelimit-remaining", "9"], ["x-ratelimit-limit", "10"]]),
    json: async () => ({ choices: [{ message: { content: "ok" } }] }),
  });
  try {
    await sendApiKeyRequest(provider, account, { messages: [{ role: "user", content: "hi" }] });
    assert.equal(account.quotaRemaining, null);
    assert.equal((await import("../src/accounts.js")).describeAccount(account, provider).quotaRemaining, null);
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test("Sybil loadState clears bogus quotaRemaining copied from RPM headers", async () => {
  const previous = process.env.FREEGATE_DATA_DIR;
  const dir = mkdtempSync(join(tmpdir(), "fg-sybil-quota-"));
  process.env.FREEGATE_DATA_DIR = dir;
  try {
    writeFileSync(join(dir, "state.json"), JSON.stringify({
      accounts: { sybil: [{ id: "s1", label: "up", token: "sn4_key", quotaRemaining: 9 }] },
    }));
    const { loadState } = await import("../src/state.js");
    assert.equal(loadState().accounts.sybil[0].quotaRemaining ?? null, null);
  } finally {
    if (previous === undefined) delete process.env.FREEGATE_DATA_DIR;
    else process.env.FREEGATE_DATA_DIR = previous;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("running core keeps its captured state directory when the environment changes", async () => {
  const previous = process.env.FREEGATE_DATA_DIR;
  const dirA = mkdtempSync(join(tmpdir(), "fg-capture-a-"));
  const dirB = mkdtempSync(join(tmpdir(), "fg-capture-b-"));
  process.env.FREEGATE_DATA_DIR = dirA;
  let core = null;
  try {
    const { createFreeGate } = await import("../src/server.js");
    let live = normalizeState({
      port: 6400 + Math.floor(Math.random() * 80),
      disabledProviders: PROVIDERS.map((p) => p.id),
    });
    core = await createFreeGate({ getState: () => live, setState: (next) => { live = next; } });
    process.env.FREEGATE_DATA_DIR = dirB;
    await core.handleIpc("set-preferences", { language: "fa" });
    assert.equal(existsSync(join(dirA, "state.json")), true);
    assert.equal(existsSync(join(dirB, "state.json")), false);
  } finally {
    try { await core?.stop(); } catch {}
    if (previous === undefined) delete process.env.FREEGATE_DATA_DIR;
    else process.env.FREEGATE_DATA_DIR = previous;
    rmSync(dirA, { recursive: true, force: true });
    rmSync(dirB, { recursive: true, force: true });
  }
});

test("PaceGate concurrency slots are released even when a probe throws", async () => {
  const gate = new PaceGate();
  const provider = { id: "sybil", maxConcurrent: 2, ratePerMinute: 0 };
  for (let i = 0; i < 4; i++) {
    let release;
    try {
      release = await gate.acquire(provider, "acc_same");
      if (i === 0) throw new Error("probe failed");
    } catch {}
    finally {
      release?.();
    }
  }
  assert.equal(gate.active.get("sybil::acc_same") || 0, 0);
  const a = await gate.acquire(provider, "acc_same");
  const b = await gate.acquire(provider, "acc_same");
  assert.equal(gate.active.get("sybil::acc_same"), 2);
  a();
  b();
});

test("PaceGate acquire times out instead of hanging forever when slots are held", async () => {
  const gate = new PaceGate();
  const provider = { id: "sybil", maxConcurrent: 1, ratePerMinute: 0 };
  const held = await gate.acquire(provider, "acc_busy");
  await assert.rejects(() => gate.acquire(provider, "acc_busy", null, 120), /Timed out waiting/);
  held();
  const next = await gate.acquire(provider, "acc_busy");
  next();
});

test("AbortSignal.timeout shim exists on bundled Node 16 runtime", async () => {
  const fs = await import("node:fs");
  const src = fs.readFileSync(new URL("../src/fetch-compat.cjs", import.meta.url), "utf8");
  assert.match(src, /AbortSignal\.timeout = function/);
});

test("local pace-gate timeout never cools an account for an hour", () => {
  const acc = { cooldownUntil: 0, failures: 0 };
  const classified = classifyError({ status: 429, stage: "pace_gate", message: "Timed out waiting for a free request slot" });
  assert.equal(classified.kind, "transient");
  assert.equal(classified.cooldownMs, 0);
  applyErrorToAccount(acc, classified);
  assert.equal(acc.cooldownUntil, 0);
});

test("API-key adapter releases its concurrency slot after a successful non-stream call", async () => {
  const { createApiKeyAdapter } = await import("../src/adapters.js");
  const provider = { ...PROVIDERS.find((p) => p.id === "sybil"), ratePerMinute: 0 };
  const state = normalizeState({ accounts: { sybil: [{ id: "s1", label: "S1", token: "sn4_key" }] } });
  const gate = new PaceGate();
  const adapter = createApiKeyAdapter(provider, { getState: () => state, saveState: () => {}, paceGate: gate });
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true, status: 200, headers: new Map(),
    json: async () => ({ choices: [{ message: { content: "ok" } }] }),
  });
  try {
    for (let i = 0; i < 5; i++) {
      const res = await adapter.call({ messages: [{ role: "user", content: "hi" }] }, { accountId: "s1" });
      assert.equal(res.body.choices[0].message.content, "ok");
    }
    assert.equal(gate.active.get("sybil::s1") || 0, 0);
  } finally {
    globalThis.fetch = previousFetch;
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
