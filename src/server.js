import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { dataDir, VERSION } from "./state.js";
import { createApiKeyAdapter, createWorkbuddyAdapter, sendApiKeyRequest } from "./adapters.js";
import { PaceGate, describeAccount, getAccounts, isCooling, testAccount } from "./accounts.js";
import { createLogger } from "./logger.js";
import { FIXED_MODEL, PROVIDERS, PROVIDER_BY_ID, sharedLimits } from "./providers.js";
import { createUsageTracker, usageSnapshot } from "./usage.js";
import { createRouter } from "./router.js";
import { rebindServer } from "./server-port.js";
import { newAccountId, saveState } from "./state.js";
import { checkUpdate, pickAsset } from "./update.js";
import { enableAutostart, disableAutostart } from "./autostart.js";
import { CORS, isRateLimited, jsonError, safeEqual } from "./utils.js";
import { inputTokensOf, recordSybilInputTokens } from "./sybil.js";
import { createSybilSessionBridge, clearSybilSession, getSybilSession, storeSybilSession, importSybilCookie, maskEmail, removeLegacySybilOAuth } from "./sybil-session.js";
import { readSybilCookiesFromBrowsers, extractCookieFromInput } from "./sybil-browser-session.js";
import { applyErrorToAccount, classifyError, clearAccountError, reasonLabel } from "./errors.js";
import { createKeyedQueue } from "./serial.js";

export function accountTestModelChain(providerId, chain, mode = "free") {
  const models = Array.isArray(chain) ? chain : [];
  if (providerId !== "workbuddy") return { models, paidModelsSkipped: 0 };
  if (mode === "credit") {
    const paidModels = models.filter((model) => typeof model === "object" && model?.free !== true);
    const sg = paidModels.filter((model) => model.id === "deepseek-v4.1-flash-sg");
    return { models: sg.length ? sg : paidModels, paidModelsSkipped: 0 };
  }
  const freeModels = models.filter((model) => typeof model === "object" && model?.free === true);
  return { models: freeModels, paidModelsSkipped: models.length - freeModels.length };
}

export function createAccountRecord(provider, payload = {}, existing = []) {
  const oauthProvider = provider?.uiManager === "oauth-token-multi-account";
  const token = String(payload.token || "").trim();
  if (!oauthProvider && !token) throw new Error("API key is empty");
  return {
    id: newAccountId(),
    label: String(payload.label || "").trim() || (oauthProvider ? `Sybil account ${existing.length + 1}` : `Account ${existing.length + 1}`),
    ...(oauthProvider ? { oauth: false, needsRelogin: false } : { token }),
    enabled: true,
    createdAt: Date.now(),
    lastError: "",
    lastStatus: "",
    errorKind: "",
    errorReason: "",
    lastUsedAt: 0,
    cooldownUntil: 0,
    quotaRemaining: null,
    inputTokenWindow: [],
    requests: 0,
    failures: 0,
    window: [],
  };
}

export async function createFreeGate({ getState, setState, emit = () => {}, openExternal, panel = null }) {
  const save = (s) => {
    saveState(s);
    setState(s);
  };
  const log = createLogger(emit);
  const usage = createUsageTracker();
  usage.pruneAccounts(getState());
  const paceGate = new PaceGate();
  const stats = { successes: 0, fallbacks: 0, errors: 0, totalMs: 0, count: 0 };
  const origRequest = log.request.bind(log);
  log.request = (id, provider, ms, extra = {}) => {
    stats.count += 1;
    stats.totalMs += ms || 0;
    if (extra.failed) stats.errors += 1;
    else stats.successes += 1;
    if (extra.fallback) stats.fallbacks += 1;
    return origRequest(id, provider, ms, extra);
  };
  log.info("FreeGate started");

  const adapters = new Map();
  const workbuddy = await createWorkbuddyAdapter({ getState, saveState: save, log });
  adapters.set("workbuddy", workbuddy);
  removeLegacySybilOAuth();
  // Accounts carried over from the old CLI-OAuth build have no browser session
  // cookie yet; prompt for the browser session instead of serving with a
  // stale hub API key.
  {
    const s0 = getState();
    let migrated = false;
    for (const acc of s0.accounts?.sybil || []) {
      if (acc.oauth && !getSybilSession(acc.id)?.cookie) {
        acc.oauth = false;
        acc.needsRelogin = true;
        acc.errorReason = "Needs re-login";
        delete acc.sybilKeyPrefix;
        migrated = true;
      }
    }
    if (migrated) save(getState());
  }
  const sybilBridge = createSybilSessionBridge();

  // --- Sybil account identity, duplicate checks and session attachment ---

  function sybilIdentityOf(account) {
    const sess = getSybilSession(account.id);
    return {
      sybilAccountId: String(account.sybilAccountId || sess?.sybilAccountId || ""),
      email: String(sess?.email || "").toLowerCase(),
    };
  }

  function currentSybilAccount(accountId) {
    return (getState().accounts?.sybil || []).find((a) => a.id === String(accountId || "")) || null;
  }

  function findSybilDuplicate(imported, excludeAccountId = "") {
    const list = getState().accounts?.sybil || [];
    for (const other of list) {
      if (excludeAccountId && other.id === String(excludeAccountId)) continue;
      const ident = sybilIdentityOf(other);
      if (imported.sybilAccountId && ident.sybilAccountId && String(imported.sybilAccountId) === ident.sybilAccountId) return other;
      if (imported.email && ident.email && String(imported.email).toLowerCase() === ident.email) return other;
    }
    return null;
  }

  function attachSybilSession(account, imported, browser) {
    // The account may have been removed while the browser cookie was being
    // validated over the network. Never revive a removed row or leave an
    // orphan session behind for it.
    const current = currentSybilAccount(account?.id);
    if (!current) throw new Error("Account not found");
    storeSybilSession(current.id, imported);
    current.oauth = true;
    current.needsRelogin = false;
    current.autoSession = true;
    current.sybilAccountId = String(imported.sybilAccountId || "");
    current.sessionBrowser = browser || "";
    current.sessionEmail = maskEmail(imported.email);
    if (imported.label) current.label = imported.label;
    const preserveQuota = current.errorKind === "rate_limited";
    if (!preserveQuota) clearAccountError(current);
    else {
      if (current.errorKind === "needs_relogin" || current.errorKind === "auth_error") {
        current.errorKind = "";
        current.errorReason = "";
        current.lastError = "";
      }
      current.lastStatus = "ok";
      current.needsRelogin = false;
    }
    save(getState());
    sybilBridge.invalidate(current.id);
    return current;
  }

  // Remove empty placeholder accounts created by older builds and merge exact
  // duplicate rows that point to the same Sybil account.
  function cleanupSybilAccountsOnStart() {
    const state = getState();
    const list = state.accounts?.sybil || [];
    const seen = new Map();
    const keep = [];
    let changed = false;
    for (const acc of list) {
      const sess = getSybilSession(acc.id);
      if (sess?.sybilAccountId && !acc.sybilAccountId) { acc.sybilAccountId = String(sess.sybilAccountId); changed = true; }
      if (sess?.email && !acc.sessionEmail) { acc.sessionEmail = maskEmail(sess.email); changed = true; }
      if (!acc.oauth && !sess?.cookie && /^Sybil account \d+$/.test(String(acc.label || "").trim())) {
        changed = true;
        log.info(`Removed empty Sybil placeholder ${acc.label}`);
        continue;
      }
      const ident = sybilIdentityOf(acc);
      const key = ident.sybilAccountId ? "id:" + ident.sybilAccountId : ident.email ? "email:" + ident.email : "";
      if (key) {
        if (seen.has(key)) {
          changed = true;
          log.warn(`Removed duplicate Sybil account ${acc.label || acc.id}`);
          continue;
        }
        seen.set(key, acc.id);
      }
      keep.push(acc);
    }
    if (changed) {
      state.accounts.sybil = keep;
      const ids = new Set(keep.map((a) => a.id));
      if (state.stickyAccountId && !ids.has(state.stickyAccountId) && state.stickyProviderId === "sybil") state.stickyAccountId = "";
      save(state);
    }
  }

  cleanupSybilAccountsOnStart();

  // Reads the signed-in Sybil web session from the local browser profiles and
  // attaches it to one existing account. Used automatically when restoring an
  // account and when a request reports that the web session ended.
  async function importSybilFromBrowserFor(account) {
    const accountId = String(account?.id || "");
    const initial = currentSybilAccount(accountId);
    if (!initial) return { ok: false, error: "Account not found" };
    const scan = readSybilCookiesFromBrowsers();
    if (!scan.cookies.length) {
      return {
        ok: false,
        error: scan.keyError || "No signed-in Sybil session was found in Chrome, Chromium, Brave, Edge or Firefox. Sign in at sybil.com in your browser, then try again.",
      };
    }
    const known = getSybilSession(initial.id);
    const knownEmail = String(known?.email || "").toLowerCase();
    const knownId = String(initial.sybilAccountId || known?.sybilAccountId || "");
    let lastError = "";
    let duplicate = null;
    for (const candidate of scan.cookies) {
      let imported;
      try {
        imported = await importSybilCookie(candidate.value);
      } catch (err) {
        lastError = err?.message || String(err);
        continue;
      }
      const current = currentSybilAccount(accountId);
      if (!current) return { ok: false, error: "Account not found" };
      const dup = findSybilDuplicate(imported, current.id);
      if (dup) { duplicate = dup; continue; }
      // An existing account must keep its own identity; a session for another
      // account belongs in a different row or a new account.
      if (knownId && imported.sybilAccountId && String(imported.sybilAccountId) !== knownId) continue;
      if (knownEmail && imported.email && String(imported.email).toLowerCase() !== knownEmail) continue;
      const updated = attachSybilSession(current, imported, candidate.browser || "");
      return { ok: true, label: updated.label || imported.label || "", browser: candidate.browser || "", email: maskEmail(imported.email) };
    }
    if (duplicate) {
      return { ok: false, duplicate: true, error: `This Sybil account is already added as ${duplicate.label || "another account"}` };
    }
    return { ok: false, error: lastError || "The browser session found for sybil.com is expired. Sign in at sybil.com again, then retry." };
  }

  // Browser sign-in waiters: when a Sybil account is not signed in in the
  // browser, FreeGate opens a local waiting tab that launches sybil.com and
  // watches the tab. The cookie is imported automatically after login, and the
  // wait is cancelled if the user closes the Sybil tab or the waiting tab.
  const sybilLoginWaits = new Map();

  function cleanupSybilWait(wait) {
    if (wait?.timer) clearInterval(wait.timer);
    if (wait) wait.timer = null;
  }

  function finishSybilWait(wait, status, extra = {}) {
    if (!wait || wait.status !== "waiting") return;
    wait.status = status;
    wait.finishedAt = Date.now();
    Object.assign(wait, extra);
    cleanupSybilWait(wait);
    const timer = setTimeout(() => sybilLoginWaits.delete(wait.id), 60000);
    timer.unref?.();
  }

  async function completeSybilWaitFromBrowser(wait, reasonTag = "login_wait_import") {
    if (!wait || wait.status !== "waiting") return false;
    const scan = readSybilCookiesFromBrowsers();
    const fresh = scan.cookies.filter((c) => !wait.baseline.has(c.value) && !wait.tried.has(c.value));
    if (!fresh.length) return false;
    if (wait.accountId && !currentSybilAccount(wait.accountId)) {
      finishSybilWait(wait, "cancelled", { reason: "account_removed" });
      return true;
    }
    for (const candidate of fresh) {
      wait.tried.add(candidate.value);
      let imported;
      try {
        imported = await importSybilCookie(candidate.value);
      } catch {
        continue;
      }
      // The user may have closed the waiting tab or cancelled while the
      // cookie was being validated. Never attach an account after cancellation.
      if (wait.status !== "waiting") return false;
      // Re-read state after the network validation: an account could have
      // been removed or another login could have added the same identity in
      // the meantime.
      let acc = wait.accountId ? currentSybilAccount(wait.accountId) : null;
      if (wait.accountId && !acc) {
        finishSybilWait(wait, "cancelled", { reason: "account_removed" });
        return true;
      }
      const dup = findSybilDuplicate(imported, acc?.id || "");
      if (dup) {
        finishSybilWait(wait, "cancelled", { reason: "already_added", label: dup.label || "", accountId: acc?.id || "" });
        log.info(`Sybil sign-in stopped because the account is already added as ${dup.label || dup.id}`);
        return true;
      }
      if (!acc) {
        const list = getState().accounts?.sybil || (getState().accounts.sybil = []);
        acc = createAccountRecord(PROVIDER_BY_ID.get("sybil"), {}, list);
        list.push(acc);
        wait.accountId = acc.id;
        log.info(`Account added for Sybil`);
      }
      attachSybilSession(acc, imported, candidate.browser || "");
      finishSybilWait(wait, "done", {
        accountId: acc.id,
        label: acc.label || imported.label || "",
        browser: candidate.browser || "",
        email: maskEmail(imported.email),
      });
      log.info(`Sybil session imported from ${candidate.browser || "browser"} as ${maskEmail(imported.email) || "account"}`, {
        type: "recover", providerId: "sybil", provider: "Sybil",
        accountId: acc.id, account: acc.label || "", reason: reasonTag,
      });
      await refreshProviders();
      return true;
    }
    return false;
  }

  async function pollSybilLoginWait(wait) {
    if (!wait || wait.status !== "waiting" || wait.pollBusy) return;
    const now = Date.now();
    if (now > wait.expiresAt) {
      finishSybilWait(wait, "cancelled", { reason: "timeout" });
      return;
    }
    if (!wait.pageSeen && now - wait.createdAt > 20000) {
      finishSybilWait(wait, "cancelled", { reason: "login_tab_not_opened" });
      return;
    }
    if (wait.pageSeen && now - wait.lastPageSeenAt > 8000) {
      finishSybilWait(wait, "cancelled", { reason: "login_tab_closed" });
      return;
    }
    wait.pollBusy = true;
    try {
      await completeSybilWaitFromBrowser(wait, "login_wait_import");
    } finally {
      wait.pollBusy = false;
    }
  }

  function startSybilLoginWait(account) {
    const id = "syb_" + randomBytes(12).toString("hex");
    const baseline = new Set(readSybilCookiesFromBrowsers().cookies.map((c) => c.value));
    const wait = {
      id,
      accountId: account?.id || "",
      url: "",
      status: "waiting",
      createdAt: Date.now(),
      expiresAt: Date.now() + 5 * 60 * 1000,
      lastPageSeenAt: 0,
      pageSeen: false,
      baseline,
      tried: new Set(),
      pollBusy: false,
      timer: null,
    };
    wait.timer = setInterval(() => { pollSybilLoginWait(wait).catch(() => {}); }, 1000);
    wait.timer.unref?.();
    sybilLoginWaits.set(id, wait);
    return wait;
  }

  async function cancelSybilLoginWait(wait, reason) {
    if (!wait) return { status: "expired", reason: "" };
    if (wait.status !== "waiting") {
      return { status: wait.status, reason: wait.reason || "", label: wait.label || "", accountId: wait.accountId || "" };
    }
    // The user may have completed sign-in and closed the tab immediately
    // before a poll ran: try one final browser import before cancelling.
    const completed = await completeSybilWaitFromBrowser(wait, "login_wait_final_import");
    if (completed) {
      return { status: wait.status, reason: wait.reason || "", label: wait.label || "", accountId: wait.accountId || "", browser: wait.browser || "" };
    }
    finishSybilWait(wait, "cancelled", { reason: reason || "cancelled" });
    log.info(`Sybil sign-in wait stopped (${reason || "cancelled"})`);
    return { status: "cancelled", reason: reason || "cancelled", accountId: wait.accountId || "" };
  }

  for (const p of PROVIDERS) {
    if (p.uiManager === "api-key-multi-account") {
      adapters.set(p.id, createApiKeyAdapter(p, { getState, saveState: save, paceGate }));
    }
  }
  async function callSybilAccount(account, body, opts) {
    try {
      return await sybilBridge.call(account, body, opts);
    } catch (err) {
      const probe = classifyError(err, { provider: PROVIDER_BY_ID.get("sybil") });
      if (probe.kind !== "needs_relogin") throw err;
      // The browser session may still be valid (or the user signed in again).
      // Re-read it and retry once without asking.
      const healed = await importSybilFromBrowserFor(account);
      if (!healed.ok) throw err;
      log.info(`Sybil session refreshed from ${healed.browser || "browser"} for ${account.label}`, {
        type: "recover", providerId: "sybil", provider: "Sybil",
        accountId: account.id, account: account.label || "", reason: "browser_session_refresh",
      });
      return await sybilBridge.call(account, body, opts);
    }
  }

  adapters.set("sybil", {
    id: "sybil",
    async status() {
      const list = getState().accounts?.sybil || [];
      const active = list.filter((a) => a.enabled !== false && a.oauth && !a.needsRelogin && !Number(a.cooldownUntil || 0));
      return {
        ready: active.length > 0,
        auth: list.some((a) => a.oauth),
        accountCount: list.length,
        activeCount: active.length,
        note: !list.length ? "Import your signed-in browser session to add a Sybil account" : !active.length ? "All Sybil accounts are cooling, disabled or need re-login" : "",
      };
    },
    async call(body, { stream, signal, onUsage, accountId }) {
      const list = getState().accounts?.sybil || [];
      const account = accountId
        ? list.find((a) => a.id === accountId && a.enabled !== false && a.oauth)
        : list.find((a) => a.enabled !== false && a.oauth && !a.needsRelogin && !isCooling(a));
      if (!account) {
        const err = new Error("No enabled Sybil account with a valid session");
        err.status = 401;
        throw err;
      }
      const releaseConcurrent = await paceGate.acquire(PROVIDER_BY_ID.get("sybil"), account.id, signal);
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        releaseConcurrent();
      };
      try {
        account.requests = (account.requests || 0) + 1;
        account.lastUsedAt = Date.now();
        saveState(getState());
        const result = await callSybilAccount(account, body, { stream, signal, onUsage });
        if (!stream && result.body?.usage) recordSybilInputTokens(account, inputTokensOf(result.body.usage));
        account.lastError = "";
        account.lastStatus = "ok";
        saveState(getState());
        if (stream) {
          const pipe = result.pipe;
          return { ...result, pipe: async (res) => { try { return await pipe(res); } finally { release(); } } };
        }
        release();
        return result;
      } catch (err) {
        release();
        const result = classifyError(err, { provider: PROVIDER_BY_ID.get("sybil") });
        applyErrorToAccount(account, result);
        log.warn(`Sybil / ${account.label}: ${reasonLabel(result)}`, {
          type: "account_state", providerId: "sybil", provider: "Sybil",
          accountId: account.id, account: account.label || "", errorKind: result.kind,
          reason: reasonLabel(result), status: result.status,
          unlockAt: result.unlockAt ? new Date(result.unlockAt).toISOString() : "",
          message: result.message.slice(0, 300),
        });
        saveState(getState());
        throw err;
      }
    },
  });

  const router = createRouter({ adapters, getState, saveState: save, paceGate, log, emit, usage });
  // Account tests for the same provider run strictly one after another. A
  // repeated click for the same account joins the in-flight run instead of
  // firing a second upstream request or overwriting the first test output.
  const testProviderQueue = createKeyedQueue();
  const testInFlight = new Map();
  function enqueueProviderTest(providerId, operation) {
    return testProviderQueue.run(providerId, operation);
  }
  function runTestAction(providerId, accountId, mode = "") {
    const wanted = mode === "credit" ? "credit" : mode === "free" ? "free" : "";
    const key = `${providerId}::${accountId}::${wanted || "default"}`;
    const pending = testInFlight.get(key);
    if (pending) return pending;
    const run = enqueueProviderTest(providerId, () => runLiveTest(providerId, accountId, wanted));
    testInFlight.set(key, run);
    const clear = () => { if (testInFlight.get(key) === run) testInFlight.delete(key); };
    run.then(clear, clear);
    return run;
  }
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const path = url.pathname.replace(/\/+$/, "") || "/";
    const method = req.method || "GET";
    res.on("error", () => {});
    req.on("error", () => {});
    if (method === "OPTIONS") {
      res.writeHead(204, CORS);
      return res.end();
    }
    try {
      if (panel && typeof panel.handle === "function") {
        const handled = await panel.handle(req, res, { url, path, method, state: getState() });
        if (handled) return;
      }
      if (path === "/v1/models" && method === "GET") return await router.handleModels(req, res);
      if (path === "/v1/chat/completions" && method === "POST") {
        const token = String(req.headers["x-api-key"] || (String(req.headers.authorization || "").startsWith("Bearer ")
          ? String(req.headers.authorization).slice(7)
          : "")).trim();
        if (!safeEqual(token, getState().token)) {
          return jsonError(res, 401, "Invalid local token", "authentication_error", "invalid_api_key");
        }
        return await router.handleChat(req, res);
      }
      return jsonError(res, 404, "Not found", "invalid_request_error");
    } catch (e) {
      log.error("Local server error: " + (e?.message || e));
      return jsonError(res, 500, "Internal local server error");
    }
  });

  let serverMutationTail = Promise.resolve();
  function runServerMutation(operation) {
    const current = serverMutationTail.then(operation, operation);
    serverMutationTail = current.catch(() => {});
    return current;
  }

  server.keepAliveTimeout = 0;
  server.headersTimeout = 0;
  server.requestTimeout = 0;
  server.timeout = 0;

  let port = Number(getState().port) || 5055;
  const listen = (p) => new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(p, "127.0.0.1", resolve);
  });
  try {
    await listen(port);
  } catch (e) {
    if (e?.code !== "EADDRINUSE") throw e;
    // Another instance already serves the port; pick the next free port so
    // this instance can still start (the UI shows the real port).
    let next = port + 1;
    let bound = false;
    for (let i = 0; i < 20; i++, next++) {
      try { await listen(next); port = next; bound = true; break; } catch {}
    }
    if (!bound) {
      log.error(`Local port ${port} and the next 19 ports are busy; FreeGate cannot start its proxy. Stop the process using the port or change the port in Settings.`);
      throw e;
    }
    log.warn(`Port ${port - 1} busy; using ${port}`);
  }
  log.info(`Local server listening on port ${server.address()?.port || port}`);

  // Restore Sybil sessions from the local browser shortly after startup so a
  // fresh browser sign-in works with no extra click in the panel.
  let sybilStartupTimer = setTimeout(() => {
    (async () => {
      let changed = false;
      for (const acc of getState().accounts?.sybil || []) {
        if (acc.enabled === false || acc.autoSession === false) continue;
        if (acc.oauth && getSybilSession(acc.id)?.cookie && !acc.needsRelogin) continue;
        const healed = await importSybilFromBrowserFor(acc);
        if (healed.ok) {
          changed = true;
          log.info(`Sybil session restored from ${healed.browser || "browser"} for ${acc.label}`, {
            type: "recover", providerId: "sybil", provider: "Sybil",
            accountId: acc.id, account: acc.label || "", reason: "startup_browser_session",
          });
        }
      }
      if (changed) await refreshProviders();
    })().catch(() => {});
  }, 1500);
  sybilStartupTimer.unref?.();

  const updateTimer = setInterval(() => {
    checkUpdate({ getState, log, emit, assetForPlatform: pickAsset }).catch(() => {});
  }, 3 * 60 * 60 * 1000);
  updateTimer.unref?.();
  const initialUpdateTimer = setTimeout(() => {
    checkUpdate({ getState, log, emit, assetForPlatform: pickAsset }).catch(() => {});
  }, 4000);
  initialUpdateTimer.unref?.();

  function api() {
    const limits = sharedLimits();
    return {
      version: VERSION,
      port: server.address()?.port || getState().port,
      token: getState().token,
      panelUrl: `http://127.0.0.1:${server.address()?.port || getState().port}/`,
      baseUrl: `http://127.0.0.1:${server.address()?.port || getState().port}/v1`,
      model: FIXED_MODEL,
      context: limits.context,
      maxOutput: limits.maxOutput,
      providers: [],
      logs: log.list(),
      autoStart: getState().autoStart,
      updateCheck: getState().updateCheck,
      update: getState().updateInfo || null,
      language: getState().language === "fa" ? "fa" : "en",
      theme: getState().theme || "system",
      minimizeToTray: getState().minimizeToTray !== false,
      dataDir: dataDir(),
      telemetry: {
        successes: stats.successes,
        fallbacks: stats.fallbacks,
        errors: stats.errors,
        avgMs: stats.count ? Math.round(stats.totalMs / stats.count) : 0,
      },
      usage: usageSnapshot(usage, getState()),
    };
  }

  async function refreshProviders() {
    const rows = await router.snapshot();
    emit("state", { ...api(), providers: rows });
    return rows;
  }

  // Every 2 minutes, re-test cooled-down accounts so a recovered key returns
  // to the chain automatically instead of staying out until a manual reset.
  // One real probe per cooled account; a successful probe clears the account
  // and provider cooldowns and logs the recovery.
  const RECHECK_MS = 2 * 60 * 1000;
  let recheckBusy = false;
  async function recheckCooled() {
    if (recheckBusy) return;
    recheckBusy = true;
    try {
      const s = getState();
      const now = Date.now();
      const targets = [];
      for (const provider of PROVIDERS) {
        if (provider.uiManager !== "api-key-multi-account") continue;
        if ((s.disabledProviders || []).includes(provider.id)) continue;
        const list = s.accounts?.[provider.id] || [];
        for (const acc of list) {
          if (acc.enabled === false || !acc.token) continue;
          if (Number(acc.cooldownUntil || 0) > now) {
            targets.push({ provider, acc });
          } else if (acc.lastStatus === "error" && acc.lastError && !acc.cooldownUntil) {
            targets.push({ provider, acc });
          }
        }
      }
      for (const { provider, acc } of targets) {
        const accId = acc.id;
        try {
          const result = await enqueueProviderTest(provider.id, async () => {
            const current = (getState().accounts?.[provider.id] || []).find((a) => a.id === accId);
            if (!current || current.enabled === false || !current.token) return null;
            const stillFailed = current.lastStatus === "error" && current.lastError;
            if (Number(current.cooldownUntil || 0) <= Date.now() && !stillFailed) return null;
            await paceGate.acquire(provider, current.id);
            const probe = await testAccount(provider, current, sendApiKeyRequest);
            return { probe, accountId: accId };
          });
          if (!result?.probe?.ok) continue;
          // The account could have been removed while the probe was running.
          const fresh = (getState().accounts?.[provider.id] || []).find((a) => a.id === accId);
          if (!fresh) continue;
          clearAccountError(fresh);
          save(getState());
          router.releaseCooldown(provider.id);
          log.info(`Account recovered ${provider.label} / ${fresh.label}`, {
            providerId: provider.id,
            provider: provider.label,
            account: fresh.label,
            type: "recover",
          });
          await refreshProviders();
        } catch {}
      }
      // Sybil: an account that lost its session (or was carried over from the
      // old API-key build) re-reads the signed-in browser session automatically.
      let sybilChanged = false;
      for (const acc of [...(getState().accounts?.sybil || [])]) {
        if (acc.enabled === false || acc.autoSession === false) continue;
        if (acc.oauth && !acc.needsRelogin && getSybilSession(acc.id)?.cookie) continue;
        const healed = await importSybilFromBrowserFor(acc);
        if (healed.ok) {
          sybilChanged = true;
          log.info(`Sybil session restored from ${healed.browser || "browser"} for ${acc.label}`, {
            type: "recover", providerId: "sybil", provider: "Sybil",
            accountId: acc.id, account: acc.label || "", reason: "periodic_browser_session",
          });
        }
      }
      if (sybilChanged) await refreshProviders();
    } finally {
      recheckBusy = false;
    }
  }
  const recheckTimer = setInterval(() => { recheckCooled().catch(() => {}); }, RECHECK_MS);
  recheckTimer.unref?.();

  // Test one model of one account with real probe bodies. Returns the model
  // test row used by both the per-account test and the provider connection
  // test, so the logs always say which model is being tested.
  async function probeModel(adapter, provider, accountId, modelEntry, accountLabel, call = adapter.call.bind(adapter)) {
    const providerId = provider.id;
    const modelId = typeof modelEntry === "string" ? modelEntry : modelEntry.id;
    const free = typeof modelEntry === "object" && modelEntry.free === true;
    const probe = {
      model: modelId,
      messages: [{ role: "user", content: "Reply with the single word: ok" }],
      max_tokens: 128,
      stream: false,
    };
    const startedAt = Date.now();
    log.info(`Testing ${provider.label}${accountLabel ? " / " + accountLabel : ""} [${modelId}${free ? " · free" : ""}]`, {
      provider: provider.label, providerId: provider.id,
      account: accountLabel || "", accountId: accountId || "",
      upstreamModel: modelId, type: "attempt", reason: "provider_test_model",
    });
    try {
      const res = await call(probe, {
        stream: false,
        accountId: accountId || undefined,
        signal: AbortSignal.timeout(30000),
      });
      const text = res?.body?.choices?.[0]?.message?.content ?? res?.body?.choices?.[0]?.text ?? "";
      const servedModel = res?.servedModel || modelId;
      return {
        model: modelId,
        free,
        ok: true,
        ms: Date.now() - startedAt,
        status: 200,
        code: 0,
        detail: String(text || JSON.stringify(res?.body || {})).slice(0, 240),
        usage: res?.body?.usage || null,
        servedModel,
        stage: "",
        limited: false,
      };
    } catch (err) {
      const status = Number(err?.status) || 0;
      const detail = String(err?.message || err).slice(0, 400);
      return {
        model: modelId,
        free,
        ok: false,
        ms: Date.now() - startedAt,
        status,
        code: Number(err?.code) || 0,
        stage: err?.stage || "sending real request",
        detail,
        limited: isRateLimited(status, detail),
        servedModel: err?.servedModel || modelId,
      };
    }
  }

  // Per-account live test. `accountId` is required so exactly one account is
  // tested and other accounts stay untouched. For providers with an ordered
  // model chain (WorkBuddy) every model is probed step by step: the first
  // healthy model in declared order is selected for that account.
  async function runLiveTest(providerId, accountId = "", testMode = "") {
    const provider = PROVIDER_BY_ID.get(providerId);
    if (!provider) throw new Error("Invalid provider");
    if (!accountId) throw new Error("Select an account to test");
    const started = Date.now();
    if (provider.uiManager === "api-key-multi-account") {
      const list = getAccounts(getState(), providerId).filter((a) => a.token);
      const targets = list.filter((a) => a.id === accountId);
      if (!targets.length) {
        return {
          ok: false,
          provider: providerId,
          label: provider.label,
          ms: Date.now() - started,
          stage: "account_selection",
          detail: "Account not found or has no valid token",
          results: [],
        };
      }
      const results = [];
      for (const acc of targets) {
        const accId = acc.id;
        const probeAccount = { ...acc };
        const release = await paceGate.acquire(provider, acc.id);
        try {
          const r = await testAccount(provider, probeAccount, sendApiKeyRequest);
          // Re-read the live account after the network call. The row may have
          // been removed or changed while the probe was in flight; never write
          // the result onto a stale object from before the await.
          const fresh = (getState().accounts?.[providerId] || []).find((a) => a.id === accId);
          if (fresh) {
            if (r.ok) {
              clearAccountError(fresh);
              if (r.usage) fresh.quotaRemaining = r.usage.remaining_tokens ?? fresh.quotaRemaining;
              if (r.quotaRemaining != null) fresh.quotaRemaining = r.quotaRemaining;
            } else {
              const classified = classifyError({ status: r.status, message: `${r.stage}: ${r.detail}`, stage: r.stage }, { provider });
              applyErrorToAccount(fresh, classified);
              log.warn(`Account test ${provider.label} / ${fresh.label}: ${reasonLabel(classified)}`, {
                type: "account_state", providerId, provider: provider.label, accountId: fresh.id, account: fresh.label || "",
                errorKind: classified.kind, reason: reasonLabel(classified), status: classified.status,
                unlockAt: classified.unlockAt ? new Date(classified.unlockAt).toISOString() : "",
                message: classified.message.slice(0, 300),
              });
            }
            save(getState());
          }
          results.push({ accountId: accId, label: fresh?.label || acc.label, ...r, errorKind: r.ok ? "" : fresh?.errorKind || "", reason: r.ok ? "" : fresh?.errorReason || "" });
        } finally {
          release?.();
        }
      }
      const ok = results.some((r) => r.ok);
      const first = results[0];
      log.info(`Account test ${provider.label} / ${first.label || accountId}: ${ok ? "OK" : "FAILED"}`, {
        provider: provider.label,
        ms: Date.now() - started,
        reason: ok ? "" : first.detail,
      });
      await refreshProviders();
      return {
        ok,
        provider: providerId,
        label: provider.label,
        ms: Date.now() - started,
        status: first.status,
        stage: first.stage,
        detail: first.detail,
        results,
      };
    }

    if (provider.uiManager === "oauth-token-multi-account") {
      const list = getAccounts(getState(), providerId).filter((a) => a.oauth);
      const targets = list.filter((a) => a.id === accountId);
      if (!targets.length) {
        return { ok: false, provider: providerId, label: provider.label, ms: Date.now() - started, stage: "account_selection", detail: "Account not found or needs re-login", results: [] };
      }
      const results = [];
      for (const acc of targets) {
        const accId = acc.id;
        const probe = {
          model: provider.model,
          messages: [{ role: "user", content: "Reply with the single word: ok" }],
          max_tokens: 128,
          stream: false,
        };
        const release = await paceGate.acquire(provider, acc.id);
        try {
          const r = await testAccount(provider, acc, async (p, a, body, opts) => {
            const res = await callSybilAccount(a, body, { ...opts, signal: opts?.signal || AbortSignal.timeout(30000) });
            return { stream: false, body: res.body, response: { status: 200 }, usage: res.body?.usage || null };
          });
          const fresh = (getState().accounts?.[providerId] || []).find((a) => a.id === accId);
          if (fresh) {
            if (r.ok) {
              clearAccountError(fresh);
              fresh.lastUsedAt = Date.now();
              recordSybilInputTokens(fresh, inputTokensOf(r.usage));
            } else {
              const classified = classifyError({ status: r.status, message: r.detail, stage: r.stage }, { provider });
              applyErrorToAccount(fresh, classified);
              log.warn(`Account test ${provider.label} / ${fresh.label}: ${reasonLabel(classified)}`, {
                type: "account_state", providerId, provider: provider.label, accountId: fresh.id, account: fresh.label || "",
                errorKind: classified.kind, reason: reasonLabel(classified), status: classified.status,
                unlockAt: classified.unlockAt ? new Date(classified.unlockAt).toISOString() : "",
                message: classified.message.slice(0, 300),
              });
            }
            save(getState());
          }
          results.push({ accountId: accId, label: fresh?.label || acc.label, ...r, errorKind: r.ok ? "" : fresh?.errorKind || "", reason: r.ok ? "" : fresh?.errorReason || "" });
        } finally {
          release?.();
        }
      }
      const ok = results.some((r) => r.ok);
      const first = results[0];
      await refreshProviders();
      return { ok, provider: providerId, label: provider.label, ms: Date.now() - started, status: first.status, stage: first.stage, detail: first.detail, results };
    }

    // Vendored providers (WorkBuddy / OAuth multi-account):
    // 1. Select the one requested account.
    // 2. Probe every model in the declared chain (free deepseek-v4.1-flash
    //    first, then -sg). The first healthy model becomes that account's
    //    active model.
    // 3. Only if EVERY model fails is that account marked limited; the rest of
    //    the accounts/providers stay untouched so fallback works correctly.
    const adapter = adapters.get(providerId);
    const requestedMode = providerId === "workbuddy" && testMode === "credit" ? "credit" : "free";
    const isWorkbuddy = providerId === "workbuddy";
    const configuredChain = typeof adapter?.modelChain === "function"
      ? await adapter.modelChain()
      : [{ id: provider.model, free: false }];
    const { models: chain, paidModelsSkipped } = accountTestModelChain(providerId, configuredChain, requestedMode);
    if (!chain.length) {
      return {
        ok: false,
        provider: providerId,
        label: provider.label,
        ms: Date.now() - started,
        stage: "safe_test_unavailable",
        detail: requestedMode === "credit"
          ? "No credit model is configured"
          : "No free model is configured; paid models were not tested",
        results: [],
        accounts: [],
        paidModelsSkipped,
        testMode: requestedMode,
      };
    }
    const allAccounts = getState().accounts?.[providerId] || [];
    const targets = allAccounts.filter((a) => a.id === accountId);
    if (!targets.length) {
      return {
        ok: false,
        provider: providerId,
        label: provider.label,
        ms: Date.now() - started,
        stage: "account_selection",
        detail: "Account not found",
        results: [],
        testMode: requestedMode,
      };
    }
    const accountResults = [];
    for (const acc of targets) {
      const runModelChain = async (call) => {
        const modelResults = [];
        for (const m of chain) {
          const r = await probeModel(adapter, provider, acc.id || acc.wbId || "", m, acc.label || "", call);
          // A test must prove the exact requested model. The vendored proxy
          // can fall back to another free model inside one request; report that
          // as a failed test for this model instead of a false success.
          if (r.ok && r.servedModel && r.servedModel !== r.model) {
            r.ok = false;
            r.status = 0;
            r.stage = "model_mismatch";
            r.detail = `Requested ${r.model} but WorkBuddy served ${r.servedModel}`;
          }
          modelResults.push(r);
          // Stop probing as soon as a model succeeds (step-by-step test with
          // stop at the first healthy model in declared order).
          if (r.ok) break;
        }
        return modelResults;
      };
      const modelResults = typeof adapter?.withTestAccount === "function" && acc.wbId
        ? await adapter.withTestAccount(acc.wbId, (call) => runModelChain(call), { mode: requestedMode })
        : await runModelChain((body, options) => adapter.call(body, options));
      const chosen = modelResults.find((r) => r.ok) || null;
      const accOk = Boolean(chosen);
      const accId = acc.id;
      const fresh = (getState().accounts?.[providerId] || []).find((a) => a.id === accId);
      if (fresh) {
        if (accOk) {
          clearAccountError(fresh);
          fresh.cooldownUntil = 0;
          fresh.activeModel = chosen.model;
          save(getState());
          // Vendor noteSuccess does not clear a stale restricted mark; a
          // successful probe proves the account is healthy again, so clear
          // the vendor cooldown/restriction without dropping other model quota.
          if (isWorkbuddy && typeof adapter?.markAccountHealthy === "function") {
            await adapter.markAccountHealthy(accId);
          }
        } else {
          const failure = modelResults.find((r) => !r.ok) || modelResults[0] || {};
          const classified = classifyError({
            status: failure.status,
            code: failure.code,
            message: failure.detail || "",
            stage: failure.stage,
          }, { provider });
          applyErrorToAccount(fresh, classified);
          fresh.lastError = modelResults.map((r) => `${r.model}: ${r.detail}`).join(" | ").slice(0, 400);
          if (classified.kind !== "restricted") fresh.cooldownUntil = Date.now() + provider.cooldownMs;
          save(getState());
        }
      }
      accountResults.push({
        accountId: fresh?.id || accId,
        label: fresh?.label || acc.label,
        ok: accOk,
        testMode: requestedMode,
        ms: modelResults.reduce((a, r) => a + r.ms, 0),
        status: chosen?.status ?? modelResults[0]?.status ?? 0,
        stage: accOk ? "" : modelResults[0]?.stage || "sending real request",
        detail: chosen
          ? `${chosen.model}${chosen.free ? " (free)" : ""}: ${chosen.detail}`
          : modelResults.map((r) => `${r.model}: ${r.detail}`).join(" | ").slice(0, 400),
        selectedModel: chosen?.model || "",
        models: modelResults,
        paidModelsSkipped,
      });
      log.info(`Account test ${provider.label} / ${acc.label}${isWorkbuddy ? ` [${requestedMode === "credit" ? "with credits" : "free"}]` : ""}: ${accOk ? "OK" : "FAILED"}`, {
        provider: provider.label, providerId: provider.id,
        account: acc.label || "", accountId: acc.id || "",
        testMode: isWorkbuddy ? requestedMode : "",
        ms: accountResults[accountResults.length - 1].ms,
        selectedModel: chosen?.model || "",
        models: modelResults.map((r) => ({ model: r.model, ok: r.ok, status: r.status, code: r.code })),
        reason: accOk ? "" : accountResults[accountResults.length - 1].detail,
      });
    }
    const ok = accountResults.some((r) => r.ok);
    const first = accountResults[0];
    const out = {
      ok,
      provider: providerId,
      label: provider.label,
      ms: Date.now() - started,
      testMode: requestedMode,
      status: first?.status ?? 0,
      stage: ok ? "" : first?.stage || "account_selection",
      detail: first?.detail || "",
      selectedModel: first?.selectedModel || "",
      models: first?.models || [],
      paidModelsSkipped,
      results: accountResults,
      accounts: accountResults,
    };
    await refreshProviders();
    return out;
  }

  async function handleIpc(action, payload = {}) {
    const s = getState();
    switch (action) {
      case "get-state": {
        const rows = await router.snapshot();
        return { ...api(), providers: rows };
      }
      case "logs":
        return log.list();
      case "clear-logs":
        log.clear();
        return true;
      case "usage":
        return usageSnapshot(usage, getState());
      case "reset-usage": {
        const snap = usage.reset();
        log.info("Usage counters reset");
        emit?.("usage", usageSnapshot(usage, getState()));
        return usageSnapshot(usage, getState());
      }
      case "add-account": {
        const id = String(payload.providerId || "");
        const provider = PROVIDER_BY_ID.get(id);
        if (!provider || (provider.uiManager !== "api-key-multi-account" && provider.uiManager !== "oauth-token-multi-account")) throw new Error("Invalid provider");
        const list = s.accounts[id] || (s.accounts[id] = []);
        const acc = createAccountRecord(provider, payload, list);
        list.push(acc);
        save(s);
        log.info(`Account added for ${provider.label}`);
        await refreshProviders();
        return acc.id;
      }
      case "sybil-add": {
        // Add a Sybil account only when a valid session is actually captured:
        // no placeholder row is created before login succeeds.
        const scan = readSybilCookiesFromBrowsers();
        let imported = null;
        let browserName = "";
        for (const candidate of scan.cookies) {
          try {
            const result = await importSybilCookie(candidate.value);
            const dup = findSybilDuplicate(result, "");
            if (dup) throw new Error(`This Sybil account is already added as ${dup.label || "another account"}`);
            imported = result;
            browserName = candidate.browser || "";
            break;
          } catch (err) {
            if (/already added/i.test(err?.message || "")) throw err;
            if (err?.status === 401) continue;
          }
        }
        if (imported) {
          // Re-read the account list after the network validation: another
          // action may have removed or added rows in the meantime.
          const current = getState();
          const list = current.accounts?.sybil || (current.accounts.sybil = []);
          const dup = findSybilDuplicate(imported, "");
          if (dup) throw new Error(`This Sybil account is already added as ${dup.label || "another account"}`);
          const acc = createAccountRecord(PROVIDER_BY_ID.get("sybil"), {}, list);
          list.push(acc);
          attachSybilSession(acc, imported, browserName);
          log.info(`Account added for Sybil`);
          log.info(`Sybil session imported from ${browserName || "browser"} as ${maskEmail(imported.email) || "account"}`);
          await refreshProviders();
          return { done: true, accountId: acc.id, label: acc.label || "", browser: browserName, email: maskEmail(imported.email) };
        }
        // Reuse an open waiting tab for a new account instead of cancelling it
        // and opening a second tab. Waits for other existing accounts are not
        // touched.
        for (const existing of sybilLoginWaits.values()) {
          if (existing.status === "waiting" && !existing.accountId && existing.url) {
            return { pending: true, id: existing.id, url: existing.url };
          }
        }
        const wait = startSybilLoginWait(null);
        const port = server.address()?.port || getState().port;
        const url = `http://127.0.0.1:${port}/sybil-login.html?id=${wait.id}&accountId=`;
        wait.url = url;
        const opened = typeof openExternal === "function" ? openExternal(url) : false;
        if (opened === false) {
          finishSybilWait(wait, "cancelled", { reason: "browser_open_failed" });
          throw new Error("Could not open the default browser");
        }
        log.info("Sybil sign-in tab opened for a new account");
        return { pending: true, id: wait.id, url };
      }
      case "sybil-login-open": {
        const accId = String(payload.accountId || "");
        const acc = accId ? currentSybilAccount(accId) : null;
        if (accId && !acc) throw new Error("Account not found");
        for (const existing of sybilLoginWaits.values()) {
          if (existing.status !== "waiting") continue;
          if ((accId && existing.accountId === accId) || (!accId && !existing.accountId)) {
            if (existing.url) return { id: existing.id, url: existing.url };
            finishSybilWait(existing, "cancelled", { reason: "superseded" });
          }
        }
        const wait = startSybilLoginWait(acc);
        const port = server.address()?.port || getState().port;
        const url = `http://127.0.0.1:${port}/sybil-login.html?id=${wait.id}&accountId=${encodeURIComponent(acc?.id || "")}`;
        wait.url = url;
        const opened = typeof openExternal === "function" ? openExternal(url) : false;
        if (opened === false) {
          finishSybilWait(wait, "cancelled", { reason: "browser_open_failed" });
          throw new Error("Could not open the default browser");
        }
        log.info(`Sybil sign-in tab opened for ${acc?.label || acc?.id || "a new account"}`);
        return { id: wait.id, url };
      }
      case "sybil-login-status": {
        const wait = sybilLoginWaits.get(String(payload.id || ""));
        if (!wait) return { status: "expired", reason: "" };
        if (payload.page === true) {
          wait.pageSeen = true;
          wait.lastPageSeenAt = Date.now();
        }
        return {
          status: wait.status,
          reason: wait.reason || "",
          label: wait.label || "",
          browser: wait.browser || "",
          email: wait.email || "",
          accountId: wait.accountId,
        };
      }
      case "sybil-login-cancel": {
        const wait = sybilLoginWaits.get(String(payload.id || ""));
        return await cancelSybilLoginWait(wait, String(payload.reason || "cancelled"));
      }
      case "sybil-import": {
        const accId = String(payload.accountId || "");
        const acc = currentSybilAccount(accId);
        if (!acc) throw new Error("Account not found");
        let imported = null;
        let browserName = "";
        if (typeof payload.cookie === "string" && payload.cookie.trim()) {
          const rawCookie = extractCookieFromInput(payload.cookie);
          imported = await importSybilCookie(rawCookie);
          // The row could be deleted while the cookie is validated.
          const current = currentSybilAccount(accId);
          if (!current) throw new Error("Account not found");
          const dup = findSybilDuplicate(imported, accId);
          if (dup) throw new Error(`This Sybil account is already added as ${dup.label || "another account"}`);
          attachSybilSession(current, imported, browserName);
          log.info(`Sybil session ${browserName ? "imported from " + browserName : "imported"} as ${maskEmail(imported.email) || "account"}`);
          await refreshProviders();
          return { label: current.label || imported.label || "", browser: browserName, email: maskEmail(imported.email) };
        } else {
          const auto = await importSybilFromBrowserFor(acc);
          if (!auto.ok) throw new Error(auto.error);
          log.info(`Sybil session ${auto.browser ? "imported from " + auto.browser : "imported"} as ${auto.email || "account"}`);
          await refreshProviders();
          return { label: auto.label, browser: auto.browser, email: auto.email };
        }
      }
      case "sybil-sign-out": {
        const accId = String(payload.accountId || "");
        clearSybilSession(accId);
        sybilBridge.invalidate(accId);
        const current = getState();
        const acc = (current.accounts?.sybil || []).find((a) => a.id === accId);
        if (acc) {
          acc.oauth = false;
          acc.needsRelogin = true;
          acc.autoSession = false;
          acc.errorReason = "Needs re-login";
          delete acc.sessionBrowser;
          save(current);
        }
        await refreshProviders();
        return true;
      }
      case "update-account": {
        const id = String(payload.providerId || "");
        const provider = PROVIDER_BY_ID.get(id);
        if (!provider) throw new Error("Invalid provider");
        const acc = (getState().accounts?.[id] || []).find((a) => a.id === payload.accountId);
        if (!acc) throw new Error("Account not found");
        if (provider?.uiManager === "oauth-multi-account") {
          if (typeof payload.enabled === "boolean") await adapters.get(id).toggleAccount(acc.id, payload.enabled);
          if (payload.cooldownUntil === 0) await adapters.get(id).resetAccount(acc.id);
          log.info("Account updated");
          await refreshProviders();
          return true;
        }
        if (provider?.uiManager === "oauth-token-multi-account") {
          if (typeof payload.label === "string") acc.label = payload.label.trim() || acc.label;
          if (typeof payload.enabled === "boolean") acc.enabled = payload.enabled;
          if (payload.cooldownUntil === 0) clearAccountError(acc);
          save(s);
          log.info("Account updated");
          await refreshProviders();
          return true;
        }
        if (typeof payload.token === "string") acc.token = payload.token.trim();
        if (typeof payload.label === "string") acc.label = payload.label.trim() || acc.label;
        if (typeof payload.enabled === "boolean") acc.enabled = payload.enabled;
        save(s);
        log.info("Account updated");
        await refreshProviders();
        return true;
      }
      case "remove-account": {
        const id = String(payload.providerId || "");
        const accountId = String(payload.accountId || "");
        const provider = PROVIDER_BY_ID.get(id);
        if (!provider) throw new Error("Invalid provider");
        if (!(getState().accounts?.[id] || []).some((a) => a.id === accountId)) {
          throw new Error("Account not found");
        }
        if (provider.uiManager === "oauth-multi-account") {
          await adapters.get(id).removeAccount(accountId);
          log.info("Account removed");
        } else {
          if (provider.uiManager === "oauth-token-multi-account") {
            clearSybilSession(accountId);
            sybilBridge.invalidate(accountId);
          }
          const current = getState();
          current.accounts[id] = (current.accounts?.[id] || []).filter((a) => a.id !== accountId);
          save(current);
          log.info("Account removed");
        }
        router.handleAccountRemoved(id, accountId);
        await refreshProviders();
        return true;
      }
      case "save-key": {
        // Backward-compatible single-token entry.
        const id = String(payload.id || "");
        const provider = PROVIDER_BY_ID.get(id);
        if (!provider || provider.uiManager !== "api-key-multi-account") throw new Error("Invalid provider");
        const key = String(payload.key || "").trim();
        if (!s.accounts[id]?.length) {
          if (key) s.accounts[id] = [{
            id: newAccountId(), label: "Primary", token: key, enabled: true,
            createdAt: Date.now(), lastError: "", lastStatus: "", lastUsedAt: 0,
            cooldownUntil: 0, quotaRemaining: null, inputTokenWindow: [], requests: 0, failures: 0, window: [],
          }];
        } else if (key) {
          s.accounts[id][0].token = key;
        } else {
          s.accounts[id] = [];
        }
        save(s);
        await refreshProviders();
        return true;
      }
      case "test-provider": {
        const providerId = String(payload.providerId || "");
        const accountId = String(payload.accountId || "");
        if (!accountId) throw new Error("Select an account to test");
        return runTestAction(providerId, accountId, String(payload.mode || ""));
      }
      case "set-preferences": {
        const next = { ...s };
        if (payload.language === "fa" || payload.language === "en") next.language = payload.language;
        next.language = next.language === "fa" ? "fa" : "en";
        if (["dark", "light", "system"].includes(payload.theme)) next.theme = payload.theme;
        if (typeof payload.minimizeToTray === "boolean") next.minimizeToTray = payload.minimizeToTray;
        save(next);
        emit?.("preferences", { language: next.language, theme: next.theme, minimizeToTray: next.minimizeToTray });
        return true;
      }
      case "set-provider-enabled": {
        const id = String(payload.providerId || "");
        if (!PROVIDER_BY_ID.has(id)) throw new Error("Invalid provider");
        const list = new Set(s.disabledProviders || []);
        if (payload.enabled === true) list.delete(id);
        else list.add(id);
        const next = { ...s, disabledProviders: [...list] };
        save(next);
        // Toggling a provider at runtime must not disturb requests already in
        // flight: the running request keeps its chosen provider, and only
        // future requests see the new chain. If the default provider is
        // disabled, move the default to the next enabled provider.
        if (payload.enabled === false && s.stickyProviderId === id) {
          router.handleProviderDisabled(id);
        }
        log.info(`${id} ${payload.enabled ? "enabled" : "disabled"} in failover chain`, {
          type: "route", providerId: id, provider: PROVIDER_BY_ID.get(id)?.label || "",
          reason: payload.enabled ? "provider_enabled" : "provider_disabled",
        });
        await refreshProviders();
        return true;
      }
      case "set-default-provider": {
        const id = String(payload.providerId || "");
        if (!PROVIDER_BY_ID.has(id)) throw new Error("Invalid provider");
        const provider = PROVIDER_BY_ID.get(id);
        if ((getState().disabledProviders || []).includes(id)) {
          throw new Error("Enable the provider before making it the default");
        }
        let accountId = String(payload.accountId || "");
        if (accountId) {
          const acc = (getState().accounts?.[id] || []).find((a) => a.id === accountId);
          if (!acc) accountId = "";
        }
        router.setDefault(id, accountId);
        log.info(`Default provider set to ${provider.label}${accountId ? " / " + (getState().accounts?.[id]?.find((a) => a.id === accountId)?.label || accountId) : ""}`, {
          type: "route", providerId: id, provider: provider.label, reason: "default_provider_set",
        });
        await refreshProviders();
        return true;
      }
      case "restart-adapter": {
        const id = String(payload.providerId || "");
        const adapter = adapters.get(id);
        if (!adapter?.restart) throw new Error("Adapter has no restart");
        adapter.stop();
        await new Promise((r) => setTimeout(r, 600));
        await adapter.restart();
        log.info("Restarted adapter " + id);
        await refreshProviders();
        return true;
      }
      case "regenerate-token": {
        const next = { ...s, token: "fg-" + randomBytes(24).toString("base64url") };
        save(next);
        log.info("Local token regenerated");
        return next.token;
      }
      case "open-data-folder": {
        if (typeof openExternal === "function") await openExternal(dataDir());
        return dataDir();
      }
      case "server-control": {
        const action = String(payload.action || "");
        return runServerMutation(async () => {
          const port = Number(getState().port) || 5055;
          if (action === "start" || action === "restart") {
            await rebindServer(server, port);
            log.info("Local server started");
            emit?.("server", { running: true, port: server.address()?.port || port });
            return true;
          }
          if (action === "stop") {
            if (server.listening) await new Promise((resolve, reject) => {
              server.close((error) => error ? reject(error) : resolve());
            });
            log.warn("Local server stopped");
            emit?.("server", { running: false, port });
            return true;
          }
          throw new Error("Unknown action: " + action);
        });
      }
      case "set-port": {
        const port = Number(payload.port);
        if (!Number.isInteger(port) || port < 1024 || port > 65535) {
          throw new Error("Port must be between 1024 and 65535");
        }
        return runServerMutation(async () => {
          await rebindServer(server, port);
          const next = { ...getState(), port };
          save(next);
          log.info(`Port changed to ${port}`);
          emit("state", { ...api(), providers: await router.snapshot() });
          return true;
        });
      }
      case "set-autostart": {
        const enabled = payload.enabled === true;
        if (enabled) enableAutostart();
        else disableAutostart();
        const next = { ...s, autoStart: enabled };
        save(next);
        emit?.("autostart", next.autoStart);
        return true;
      }
      case "set-update-check": {
        const next = { ...s, updateCheck: payload.enabled !== false };
        save(next);
        if (next.updateCheck) checkUpdate({ getState, log, emit, assetForPlatform: pickAsset }).catch(() => {});
        return true;
      }
      case "check-update": {
        const info = await checkUpdate({ getState, log, emit, force: true, assetForPlatform: pickAsset });
        return info || { available: false, error: "GitHub unreachable" };
      }
      case "workbuddy-login":
        return workbuddy.login();
      case "workbuddy-status":
        return workbuddy.status();
      case "reset-cooldown": {
        router.clearCooldown(String(payload.id || ""));
        log.info("Provider cooldown cleared");
        await refreshProviders();
        return true;
      }
      default:
        throw new Error("Unknown action: " + action);
    }
  }

  // Synchronous teardown for OS shutdown / signals: stop timers, close the
  // listening socket and kill the WorkBuddy child without waiting.
  function stopSync() {
    clearTimeout(sybilStartupTimer);
    clearTimeout(initialUpdateTimer);
    clearInterval(updateTimer);
    clearInterval(recheckTimer);
    for (const wait of sybilLoginWaits.values()) cleanupSybilWait(wait);
    try { server.close(); } catch {}
    try { workbuddy.stop(); } catch {}
  }

  async function stop() {
    stopSync();
    await new Promise((resolve) => {
      if (!server.listening) return resolve();
      try { server.close(() => resolve()); } catch { resolve(); }
    });
  }

  return { api, refreshProviders, handleIpc, runLiveTest, stop, stopSync, log, adapters, router, recheckCooled, server };
}
