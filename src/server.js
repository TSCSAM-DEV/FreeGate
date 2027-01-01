import { createServer } from "node:http";
import { createApiKeyAdapter, createWorkbuddyAdapter, sendApiKeyRequest } from "./adapters.js";
import { PaceGate, describeAccount, getAccounts, isCooling, testAccount } from "./accounts.js";
import { createLogger } from "./logger.js";
import { FIXED_MODEL, PROVIDERS, PROVIDER_BY_ID, sharedLimits } from "./providers.js";
import { createUsageTracker, usageSnapshot } from "./usage.js";
import { createRouter } from "./router.js";
import { rebindServer } from "./server-port.js";
import { dataDir, newAccountId, saveState, VERSION } from "./state.js";
import { checkUpdate, pickAsset } from "./update.js";
import { enableAutostart, disableAutostart } from "./autostart.js";
import { CORS, isRateLimited, jsonError, safeEqual } from "./utils.js";
import { inputTokensOf, recordSybilInputTokens } from "./sybil.js";
import { applyErrorToAccount, classifyError, clearAccountError, reasonLabel } from "./errors.js";
import { createKeyedQueue } from "./serial.js";
import {
  cancelQwenLogin,
  createQwenWorkAdapter,
  pollQwenLogin,
  refreshQwenAccount,
  startQwenLogin,
  upsertQwenAccount,
} from "./qwenwork.js";
import { createQwenWorkGenerator } from "./qwenwork-generator.js";
import { createPrerequisiteManager } from "./prerequisites.js";
import { createNetworkModule } from "./network/index.js";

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
  const token = String(payload.token || "").trim();
  if (!token) throw new Error("API key is empty");
  return {
    id: newAccountId(),
    label: String(payload.label || "").trim() || `Account ${existing.length + 1}`,
    token,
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
  // Capture the data directory at startup so a changed environment (for
  // example in tests) can never redirect a running core into another store.
  const stateDir = dataDir();
  const save = (s) => {
    saveState(s, stateDir);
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
  const network = createNetworkModule({ dataDir: stateDir, log });

  const adapters = new Map();
  const workbuddy = await createWorkbuddyAdapter({ getState, saveState: save, log });
  adapters.set("workbuddy", workbuddy);
  const qwenworkGenerator = createQwenWorkGenerator({
    getState, saveState: save, log, dataDir: stateDir,
    pickExit: (source) => network.pickExit(source),
    markExitFailure: (exit) => network.markExitFailure(exit),
    getRelay: (id) => network.getRelayForRequest(id),
  });
  const prerequisites = createPrerequisiteManager({ dataDir: stateDir });

  for (const p of PROVIDERS) {
    if (p.uiManager === "api-key-multi-account") {
      adapters.set(p.id, createApiKeyAdapter(p, { getState, saveState: save, paceGate }));
    } else if (p.id === "qwenwork") {
      adapters.set(p.id, createQwenWorkAdapter(p, { getState, saveState: save, paceGate, log }));
    }
  }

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
    // Never leave a panel action hanging forever if the provider test lane or
    // an upstream request stalls: the UI gets an explicit error and can retry.
    return Promise.race([
      run,
      new Promise((_, reject) => {
        const timer = setTimeout(() => {
          const e = new Error("Account test timed out; please retry");
          e.status = 504;
          reject(e);
        }, 60000);
        timer.unref?.();
        run.then(() => clearTimeout(timer), () => clearTimeout(timer));
      }),
    ]);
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
      language: "en",
      theme: getState().theme || "system",
      minimizeToTray: getState().minimizeToTray !== false,
      dataDir: dataDir(),
      prerequisites: prerequisites.status(),
      network: network.snapshot(),
      qwenworkGenerator: qwenworkGenerator.publicState(),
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
        if (provider.uiManager !== "api-key-multi-account" && provider.id !== "qwenwork") continue;
        if ((s.disabledProviders || []).includes(provider.id)) continue;
        const list = s.accounts?.[provider.id] || [];
        for (const acc of list) {
          if (acc.enabled === false || !acc.token) continue;
          if (provider.id === "qwenwork" && acc.needsRelogin) continue;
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
            if (provider.id === "qwenwork") {
              // QwenWork rechecks are strictly read-only. The old path sent a
              // real chat completion (and minted a desktop model session) for
              // a cooled account that still had credits; the same kind of model
              // probe is what triggered upstream credit blocking before, so a
              // recheck now only refreshes quota, balance and catalog. The
              // account recovers when the provider reports a positive balance.
              const adapter = adapters.get(provider.id);
              const refreshed = await adapter.refreshAccount(current.id);
              const quota = refreshed?.quota;
              const usable = quota && quota.exceeded !== true
                && quota.remaining != null && Number(quota.remaining) > 0;
              if (!usable) return null;
              return { probe: { ok: true, readOnly: true }, accountId: accId };
            }
            const release = await paceGate.acquireConcurrent(provider, current.id);
            try {
              const probe = await testAccount(provider, current, sendApiKeyRequest);
              return { probe, accountId: accId };
            } finally {
              release();
            }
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
    if (provider.id === "qwenwork") {
      const acc = (getState().accounts?.qwenwork || []).find((a) => a.id === accountId && a.token);
      if (!acc) {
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
      // Keep QwenWork account tests read-only; a model probe can trigger upstream credit blocking.
      const adapter = adapters.get(providerId);
      let probe;
      try {
        const quota = await adapter.verifyAccount(acc.id);
        const remaining = quota.remaining;
        const limited = quota.exceeded === true || (remaining != null && Number(remaining) <= 0);
        const detail = remaining == null
          ? "Read-only account check passed; quota is unavailable"
          : limited
            ? "Access limited: insufficient balance (balance_insufficient / insufficient_quota)"
            : `Account verified; ${Number(remaining)} credits remain`;
        probe = {
          model: "Read-only account check",
          ok: true,
          limited,
          readOnly: true,
          ms: Date.now() - started,
          status: 200,
          code: 0,
          detail,
          servedModel: "",
          stage: "",
        };
      } catch (err) {
        const status = Number(err?.status) || 0;
        const detail = String(err?.message || err).slice(0, 400);
        probe = {
          model: "Read-only account check",
          ok: false,
          limited: isRateLimited(status, detail),
          readOnly: true,
          ms: Date.now() - started,
          status,
          code: Number(err?.code) || 0,
          stage: err?.stage || "account verification",
          detail,
          servedModel: "",
        };
      }
      const fresh = (getState().accounts?.qwenwork || []).find((a) => a.id === acc.id);
      if (fresh) {
        if (probe.ok) {
          clearAccountError(fresh);
          fresh.cooldownUntil = 0;
          if (probe.limited) fresh.errorReason = "Insufficient credits";
        } else {
          const classified = classifyError({
            status: probe.status,
            code: probe.code,
            message: `${probe.stage}: ${probe.detail}`,
            stage: probe.stage,
          }, { provider });
          applyErrorToAccount(fresh, classified);
        }
        save(getState());
      }
      const outcome = probe.ok
        ? (probe.limited ? "LIMITED (read-only)" : "verified (read-only)")
        : "FAILED";
      log.info(`Account test ${provider.label} / ${acc.label}: ${outcome}`, {
        provider: provider.label, providerId: provider.id,
        account: acc.label || "", accountId: acc.id || "",
        ms: probe.ms, reason: probe.ok ? (probe.limited ? probe.detail : "") : probe.detail,
      });
      await refreshProviders();
      return {
        ok: probe.ok && !probe.limited,
        provider: providerId,
        label: provider.label,
        ms: Date.now() - started,
        status: probe.status,
        stage: probe.ok ? "" : probe.stage,
        detail: probe.detail,
        selectedModel: "",
        models: [probe],
        results: [{ accountId: acc.id, label: acc.label, ...probe }],
        accounts: [{ accountId: acc.id, label: acc.label, models: [probe], ...probe }],
      };
    }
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
        const release = await paceGate.acquireConcurrent(provider, acc.id);
        try {
          const r = await testAccount(provider, probeAccount, sendApiKeyRequest);
          // Re-read the live account after the network call. The row may have
          // been removed or changed while the probe was in flight; never write
          // the result onto a stale object from before the await.
          const fresh = (getState().accounts?.[providerId] || []).find((a) => a.id === accId);
          if (fresh) {
            if (r.ok) {
              clearAccountError(fresh);
              if (provider.id === "sybil") {
                // Sybil does not expose a remaining-token field; use the local
                // 24-hour input-token ledger instead of the RPM header.
                if (r.usage) recordSybilInputTokens(fresh, inputTokensOf(r.usage));
              } else {
                if (r.usage) fresh.quotaRemaining = r.usage.remaining_tokens ?? fresh.quotaRemaining;
                if (r.quotaRemaining != null) fresh.quotaRemaining = r.quotaRemaining;
              }
            } else {
              const classified = classifyError({
                status: r.status,
                code: r.code,
                reason: r.reason,
                metadata: r.metadata,
                headers: r.headers,
                message: `${r.stage}: ${r.detail}`,
                stage: r.stage,
              }, { provider });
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

  async function completeQwenLogin(login, state) {
    const acc = upsertQwenAccount(state, login, { providerId: "qwenwork" });
    save(state);
    const fresh = (getState().accounts?.qwenwork || []).find((a) => a.id === acc.id) || acc;
    try {
      await refreshQwenAccount(fresh, { save });
    } catch {}
    save(getState());
    log.info(`QwenWork account added${fresh.label ? " / " + fresh.label : ""}`, {
      providerId: "qwenwork", provider: "QwenWork", account: fresh.label || "",
    });
    await refreshProviders();
    return fresh;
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
        if (!provider || provider.uiManager !== "api-key-multi-account") throw new Error("Invalid provider");
        const list = s.accounts[id] || (s.accounts[id] = []);
        const acc = createAccountRecord(provider, payload, list);
        list.push(acc);
        save(s);
        log.info(`Account added for ${provider.label}`);
        await refreshProviders();
        return acc.id;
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
        if (typeof payload.token === "string") acc.token = payload.token.trim();
        if (typeof payload.label === "string") acc.label = payload.label.trim() || acc.label;
        if (typeof payload.enabled === "boolean") acc.enabled = payload.enabled;
        if (payload.cooldownUntil === 0) {
          acc.cooldownUntil = 0;
          acc.lastError = "";
          acc.lastStatus = "";
          acc.errorKind = "";
          acc.errorReason = "";
          if (acc.needsRelogin) acc.needsRelogin = false;
        }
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
        next.language = "en";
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
      case "qwenwork-login": {
        const info = startQwenLogin({ timeoutMs: 5 * 60 * 1000 });
        log.info("QwenWork sign-in started; complete it in the browser", {
          providerId: "qwenwork", provider: "QwenWork", type: "route",
        });
        return { url: info.url, state: info.state, expiresAt: info.expiresAt };
      }
      case "qwenwork-login-status": {
        const stateId = String(payload.state || "");
        if (!stateId) throw new Error("Login state is required");
        try {
          const res = await pollQwenLogin(stateId);
          if (!res.done) return { done: false };
          const fresh = await completeQwenLogin(res.login, getState());
          return { done: true, accountId: fresh.id };
        } catch (err) {
          if (Number(err?.status) === 400) return { done: false, error: err.message };
          throw err;
        }
      }
      case "qwenwork-login-cancel": {
        cancelQwenLogin(String(payload.state || ""));
        return true;
      }
      case "qwenwork-refresh": {
        const adapter = adapters.get("qwenwork");
        const accountId = String(payload.accountId || "");
        if (accountId) {
          const out = await adapter.refreshAccount(accountId);
          await refreshProviders();
          return out;
        }
        const out = await adapter.refreshAll();
        await refreshProviders();
        return out;
      }
      case "network-action":
        return network.action(String(payload.op || ""), payload);
      case "prerequisites-status":
        return prerequisites.status();
      case "prerequisites-install":
        return prerequisites.install(String(payload.id || ""));
      case "prerequisites-install-all":
        return prerequisites.installAll();
      case "qwenwork-generator-config":
        return qwenworkGenerator.getConfig();
      case "qwenwork-generator-save-config": {
        const config = qwenworkGenerator.saveConfig(payload.config || payload);
        log.info("QwenWork generator settings saved", {
          providerId: "qwenwork", provider: "QwenWork", type: "route",
        });
        return config;
      }
      case "qwenwork-generator-save-email": {
        const mail = qwenworkGenerator.saveEmailConfig(payload.config || payload);
        log.info("QwenWork Email Setup saved", {
          providerId: "qwenwork", provider: "QwenWork", type: "route",
        });
        return mail;
      }
      case "qwenwork-generator-pause":
        return qwenworkGenerator.pause();
      case "qwenwork-generator-resume":
        return qwenworkGenerator.resume();
      case "qwenwork-generator-stop":
        return qwenworkGenerator.stopActive();
      case "qwenwork-generator-reset":
        return qwenworkGenerator.reset();
      case "qwenwork-generate-start": {
        if (payload.mode === "manual") qwenworkGenerator.saveConfig({ manual: payload });
        else qwenworkGenerator.saveConfig({ auto: payload });
        const job = qwenworkGenerator.start(payload);
        const detail = job.mode === "manual"
          ? `${job.attemptLimit} account(s)`
          : job.runMode === "attempts" ? `budget ${job.attemptLimit}` : `target ${job.target}`;
        log.info(`QwenWork ${job.mode === "manual" ? "manual signup" : "auto generator"} started (${detail})`, {
          providerId: "qwenwork", provider: "QwenWork", type: "route",
        });
        return job;
      }
      case "qwenwork-generate-status": {
        return qwenworkGenerator.status(String(payload.jobId || ""));
      }
      case "qwenwork-generate-cancel": {
        return qwenworkGenerator.cancel(String(payload.jobId || ""));
      }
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
    clearTimeout(initialUpdateTimer);
    clearInterval(updateTimer);
    clearInterval(recheckTimer);
    try { server.close(); } catch {}
    try { network.stopSync(); } catch {}
    try { workbuddy.stop(); } catch {}
    try { qwenworkGenerator.stop(); cancelQwenLogin(); } catch {}
  }

  async function stop() {
    stopSync();
    try { await network.stop(); } catch {}
    await new Promise((resolve) => {
      if (!server.listening) return resolve();
      try { server.close(() => resolve()); } catch { resolve(); }
    });
  }

  return { api, refreshProviders, handleIpc, runLiveTest, stop, stopSync, log, adapters, router, recheckCooled, server, network };
}
