// Dynamic fallback router for any number of providers and any number of
// accounts per provider. Sticky by default: rotation is forbidden; switching
// provider or account happens only on a real failure (rate limit, quota,
// error, timeout, unavailable).

import { randomUUID } from "node:crypto";
import { FIXED_MODEL, PROVIDERS, sharedLimits } from "./providers.js";
import { cooldownMsFor, isCooling } from "./accounts.js";
import { inputTokensOf, recordSybilInputTokens } from "./sybil.js";
import { applyErrorToAccount, classifyError, clearAccountError, reasonLabel } from "./errors.js";
import {
  CORS,
  STREAM_HEADERS,
  isRateLimited,
  isUnavailable,
  jsonError,
  readJsonBody,
  sseError,
} from "./utils.js";

const ALL_DOWN = "All providers are temporarily unavailable. Please try again shortly.";

function catalogModel(provider, value) {
  const wanted = String(value || "").trim().toLowerCase();
  if (!wanted) return null;
  for (const m of Array.isArray(provider?.modelCatalog) ? provider.modelCatalog : []) {
    const keys = [m.id, m.name, ...(Array.isArray(m.aliases) ? m.aliases : [])]
      .filter(Boolean)
      .map((x) => String(x).toLowerCase());
    if (keys.includes(wanted)) return m;
  }
  return null;
}

// Resolve a requested model to a specific provider catalog entry. The global
// fixed model keeps its existing fallback routing; an exact provider-qualified
// id, catalog id, display name or alias selects that provider and model only.
export function resolveRequestedModel(requested) {
  const raw = typeof requested === "string" ? requested.trim() : "";
  if (!raw) return null;
  const slash = raw.indexOf("/");
  if (slash > 0) {
    const prefix = raw.slice(0, slash).trim().toLowerCase();
    const rest = raw.slice(slash + 1).trim();
    const provider = PROVIDERS.find((p) => p.id.toLowerCase() === prefix);
    const found = provider ? catalogModel(provider, rest) : null;
    if (found) return { providerId: provider.id, modelId: found.id, model: found, requested: raw };
  }
  if (raw.toLowerCase() === FIXED_MODEL.toLowerCase()) return null;
  for (const provider of PROVIDERS) {
    const found = catalogModel(provider, raw);
    if (found) return { providerId: provider.id, modelId: found.id, model: found, requested: raw };
  }
  return null;
}

export function createRouter({ adapters, getState, saveState, paceGate, log, emit, usage }) {
  const providerCooldowns = new Map();
  let activeProviderId = getState().stickyProviderId || "";
  let activeAccountId = getState().stickyAccountId || "";

  // snapshot() is async. Emitting it without awaiting sends a Promise through
  // the event channel, which is not serializable.
  function emitProviders() {
    snapshot().then((rows) => emit?.("providers", rows)).catch(() => {});
  }

  // The default provider is chosen explicitly by the user (setDefault).
  // The router must not change it on its own; the only automatic switch is
  // when the default provider is disabled, in which case the first enabled
  // provider after it in table order becomes the default.
  function setDefault(providerId, accountId = "") {
    const s = getState();
    activeProviderId = providerId || "";
    activeAccountId = accountId || "";
    s.stickyProviderId = activeProviderId;
    s.stickyAccountId = activeAccountId;
    saveState(s);
    emitProviders();
    return { providerId: activeProviderId, accountId: activeAccountId };
  }

  function fallbackAfter(disabledId) {
    const disabled = getState().disabledProviders || [];
    const list = PROVIDERS.filter((p) => p.id !== disabledId && !disabled.includes(p.id));
    const idx = PROVIDERS.findIndex((p) => p.id === disabledId);
    return list.find((p) => p.priority > PROVIDERS[idx].priority) || list[0] || null;
  }

  function handleProviderDisabled(providerId) {
    if (activeProviderId !== providerId) return;
    const next = fallbackAfter(providerId);
    const s = getState();
    activeProviderId = next?.id || "";
    activeAccountId = "";
    s.stickyProviderId = activeProviderId;
    s.stickyAccountId = "";
    saveState(s);
    log.warn(`Default provider ${providerId} disabled; switching default to ${activeProviderId || "none"}`, {
      type: "route", providerId: activeProviderId || "",
      provider: next?.label || "", reason: "default_provider_disabled",
    });
    emitProviders();
  }

  function handleAccountRemoved(providerId, accountId) {
    if (activeProviderId !== providerId || activeAccountId !== accountId) return;
    activeAccountId = "";
    const s = getState();
    if (s.stickyProviderId === providerId && s.stickyAccountId === accountId) {
      s.stickyAccountId = "";
      saveState(s);
    }
    emitProviders();
  }

  function providerCooling(provider) {
    const until = providerCooldowns.get(provider.id) || 0;
    if (until <= Date.now()) {
      if (until) providerCooldowns.delete(provider.id);
      return false;
    }
    return true;
  }

  function coolProvider(provider, ms) {
    providerCooldowns.set(provider.id, Date.now() + Math.max(ms || 0, provider.cooldownMs));
  }

  function clearCooldown(id) {
    providerCooldowns.delete(id);
    const s = getState();
    for (const acc of s.accounts?.[id] || []) {
      acc.cooldownUntil = 0;
      acc.lastError = "";
      acc.lastStatus = "";
    }
    saveState(s);
    emitProviders();
  }

  function releaseCooldown(id) {
    providerCooldowns.delete(id);
  }

  // Cooldown expiry note: provider cooldowns are in memory only. An explicit
  // release (2-minute recheck or manual reset) clears the map entry here and
  // account cooldowns in state, so a recovered provider/account is used again
  // as soon as its limit clears. On restart the map is empty, which is safe
  // because the next request simply probes the sticky provider and falls back
  // on failure.

  async function statusOf(provider) {
    const adapter = adapters.get(provider.id);
    let s;
    try {
      s = await adapter?.status();
    } catch {
      s = { ready: false, auth: false, down: true, note: "Status unavailable" };
    }
    const cool = providerCooling(provider);
    const rawAccounts = getState().accounts?.[provider.id] || [];
    const rawById = new Map(rawAccounts.map((a) => [a.id, a]));
    const tokenOf = (a) => {
      if (a.token !== undefined) return a.token;
      return rawById.get(a.id)?.token || "";
    };
    const accounts = (s?.accounts && s.accounts.length ? s.accounts : rawAccounts.map((a) => ({
      id: a.id,
      label: a.label,
      token: a.token || "",
      enabled: a.enabled !== false,
      state: a.enabled === false
        ? "disabled"
        : a.needsRelogin
          ? "needs-relogin"
          : isCooling(a)
            ? (a.errorKind === "new_account_hold" ? "api-hold" : "limited")
            : provider.id === "qwenwork" && (a.exceeded === true || (a.quotaRemaining != null && Number.isFinite(Number(a.quotaRemaining)) && Number(a.quotaRemaining) <= 0))
              ? "limited"
              : !tokenOf(a)
                ? "no-token"
                : (a.lastStatus === "error" && a.lastError ? "error" : "active"),
      cooldownUntil: isCooling(a) ? a.cooldownUntil : 0,
      errorKind: a.errorKind || "",
      errorReason: a.errorReason || "",
      needsRelogin: a.needsRelogin === true,
      quotaRemaining: a.quotaRemaining ?? null,
      lastError: a.lastError || "",
      lastStatus: a.lastStatus || "",
      lastUsedAt: a.lastUsedAt || 0,
      requests: a.requests || 0,
      failures: a.failures || 0,
      out: Array.isArray(a.out) ? a.out : [],
      sessionBrowser: a.sessionBrowser || "",
      sessionEmail: a.sessionEmail || "",
      plan: a.plan || "",
      credits: a.credits ?? a.balance?.balance ?? a.balance?.available ?? a.balance?.remaining ?? null,
      creditAvailable: a.creditAvailable ?? null,
      creditTotal: a.creditTotal ?? null,
      quotaTotal: a.quotaTotal ?? null,
      email: a.email || "",
      uid: a.uid || "",
      name: a.name || "",
    }))).map((a) => {
      const merged = { ...a, token: tokenOf(a) };
      // For providers with an ordered model chain, show the model that is
      // expected to serve this account right now.
      if (Array.isArray(provider.models) && provider.models.length > 1) {
        const outIds = new Set((merged.out || []).map((o) => o.model));
        const chainIds = provider.models.map((m) => (typeof m === "string" ? m : m.id));
        // A zero-credit account can only use the free model in the chain.
        const remain = provider.id === "qwenwork"
          ? merged.quotaRemaining
          : merged.creditAvailable ?? merged.credits ?? null;
        merged.activeModel = remain != null && Number(remain) <= 0
          ? chainIds[0]
          : (chainIds.find((id) => !outIds.has(id)) || chainIds[chainIds.length - 1]);
      }
      return merged;
    });
    const disabled = (getState().disabledProviders || []).includes(provider.id);
    let state = "down";
    if (s?.accountCount === 0 && !s?.auth) state = "unconfigured";
    else if (disabled) state = "disabled";
    else if (cool && !s?.down) state = "limited";
    else if (s?.ready) state = "active";
    else if (s?.auth && !s?.down) state = "limited";
    const active = !disabled && activeProviderId === provider.id;
    return {
      id: provider.id,
      label: provider.label,
      priority: provider.priority,
      kind: provider.kind,
      model: provider.model,
      models: Array.isArray(provider.models) && provider.models.length
        ? provider.models.map((m) => (typeof m === "string" ? { id: m, free: false } : { id: m.id, free: m.free === true }))
        : [{ id: provider.model, free: false }],
      modelCatalog: Array.isArray(provider.modelCatalog)
        ? provider.modelCatalog.map((m) => ({
          id: m.id,
          name: m.name || m.id,
          aliases: Array.isArray(m.aliases) ? m.aliases : [],
          priceFactor: typeof m.priceFactor === "number" ? m.priceFactor : null,
          effort: m.effort || "",
          context: Number(m.maxInputTokens) || provider.context,
          maxOutput: Number(m.maxOutputTokens) || provider.maxOutput,
        }))
        : [],
      baseUrl: provider.baseUrl,
      auth: provider.auth,
      context: provider.context,
      maxOutput: provider.maxOutput,
      streaming: provider.streaming,
      toolCalling: provider.toolCalling,
      cooldownMs: provider.cooldownMs,
      cooldownUntil: cool ? providerCooldowns.get(provider.id) : 0,
      quota: provider.quota || "",
      ratePerMinute: provider.ratePerMinute || 0,
      signup: provider.signup || "",
      site: provider.site || "",
      description: provider.description || "",
      keyHint: provider.keyHint || "",
      maxConcurrent: provider.maxConcurrent || 0,
      state,
      authenticated: Boolean(s?.auth),
      note: cool
        ? `cooldown_until_${new Date(providerCooldowns.get(provider.id)).toISOString()}`
        : s?.note || "",
      active,
      disabled,
      uiManager: provider.uiManager || provider.kind,
      activeAccountId: active ? activeAccountId : "",
      activeRoute: active ? (s?.activeRoute || "Primary") : "",
      accounts,
    };
  }

  async function snapshot() {
    // Derived purely from PROVIDERS — no hardcoded names or counts.
    return Promise.all(PROVIDERS.map((p) => statusOf(p)));
  }

  function eligibleProviders(body) {
    const needsTools = Array.isArray(body?.tools) && body.tools.length > 0;
    const disabled = getState().disabledProviders || [];
    return PROVIDERS.filter((p) => {
      if (disabled.includes(p.id)) return false;
      if (p.streaming === false) return false;
      if (needsTools && p.toolCalling === false) return false;
      return true;
    });
  }

  // Account order for one provider: sticky account first, then enabled,
  // non-cooling accounts in their declared order. Never round-robin.
  function accountOrder(provider) {
    const list = (getState().accounts?.[provider.id] || [])
      .filter((a) => a.enabled !== false && !a.needsRelogin && Boolean(a.token))
      .map((a, idx) => ({ a, idx }));
    const outOfCredits = (a) => {
      if (provider.id !== "qwenwork") return false;
      if (a.exceeded === true) return true;
      return a.quotaRemaining != null && Number.isFinite(Number(a.quotaRemaining)) && Number(a.quotaRemaining) <= 0;
    };
    list.sort((x, y) => {
      // Accounts with an empty wallet are tried only after healthy ones, so a
      // marked zero-credit account can never shadow a usable one.
      const ox = outOfCredits(x.a) ? 1 : 0;
      const oy = outOfCredits(y.a) ? 1 : 0;
      if (ox !== oy) return ox - oy;
      const cx = isCooling(x.a) ? 1 : 0;
      const cy = isCooling(y.a) ? 1 : 0;
      if (cx !== cy) return cx - cy;
      if (x.a.id === activeAccountId) return -1;
      if (y.a.id === activeAccountId) return 1;
      return x.idx - y.idx;
    });
    return list.map((x) => x.a);
  }

  function markAccountError(providerId, accountId, err, headers = null, limited = false) {
    if (!accountId) return;
    const s = getState();
    const acc = (s.accounts?.[providerId] || []).find((a) => a.id === accountId);
    if (!acc) return;
    const provider = PROVIDERS.find((p) => p.id === providerId) || null;
    const withHeaders = err && typeof err === "object"
      ? { status: err.status, code: err.code, reason: err.reason, metadata: err.metadata, stage: err.stage, message: String(err.message || err), headers: err.headers || headers }
      : { message: String(err), headers };
    const result = classifyError(withHeaders, { provider });
    if (!limited && result.kind === "transient" && !(Number(err?.status) >= 500 || Number(err?.status) === 408 || !Number(err?.status))) {
      // A generic textual quota hint on a 200/other code is not a limit.
      result.cooldownMs = 0;
    }
    applyErrorToAccount(acc, result);
    log.warn(`Account error ${provider?.label || providerId} / ${acc.label}: ${reasonLabel(result)}`, {
      type: "account_state",
      providerId,
      provider: provider?.label || "",
      accountId: acc.id,
      account: acc.label || "",
      errorKind: result.kind,
      reason: reasonLabel(result),
      status: result.status,
      unlockAt: result.unlockAt ? new Date(result.unlockAt).toISOString() : "",
      message: result.message.slice(0, 300),
    });
    saveState(s);
  }

  function markAccountSuccess(providerId, accountId) {
    activeAccountId = accountId || "";
    if (!accountId) return;
    const s = getState();
    const acc = (s.accounts?.[providerId] || []).find((a) => a.id === accountId);
    if (!acc) return;
    clearAccountError(acc);
    saveState(s);
  }

  async function handleModels(req, res) {
    if (req.method !== "GET") return jsonError(res, 405, "method not allowed", "invalid_request_error");
    const limits = sharedLimits();
    const data = [{
      id: FIXED_MODEL,
      object: "model",
      created: 0,
      owned_by: "freegate",
      context_window: limits.context,
      max_output_tokens: limits.maxOutput,
      max_tokens: limits.maxOutput,
    }];
    const seen = new Set([FIXED_MODEL.toLowerCase()]);
    for (const provider of PROVIDERS) {
      for (const m of Array.isArray(provider.modelCatalog) ? provider.modelCatalog : []) {
        const id = String(m.id || "");
        if (!id || seen.has(id.toLowerCase())) continue;
        seen.add(id.toLowerCase());
        const contextWindow = Number(m.maxInputTokens) || Number(provider.context) || limits.context;
        const maxOutput = Number(m.maxOutputTokens) || Number(provider.maxOutput) || limits.maxOutput;
        data.push({
          id,
          name: m.name || id,
          object: "model",
          created: 0,
          owned_by: provider.id,
          context_window: contextWindow,
          max_output_tokens: maxOutput,
          max_tokens: maxOutput,
          price_factor: typeof m.priceFactor === "number" ? m.priceFactor : null,
        });
      }
    }
    res.writeHead(200, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...CORS,
    });
    res.end(JSON.stringify({ object: "list", data }));
  }

  async function handleChat(req, res) {
    let body;
    try {
      body = await readJsonBody(req);
    } catch (e) {
      return jsonError(res, e.status || 400, e.message, "invalid_request_error");
    }
    const wantsStream = body?.stream === true;
    const requestId = randomUUID().slice(0, 12);
    const startedAt = Date.now();
    const signalCtrl = new AbortController();
    res.on("close", () => {
      if (!res.writableFinished) signalCtrl.abort();
    });

    const limits = sharedLimits();
    const requestedModelRaw = typeof body?.model === "string" ? body.model.trim() : "";
    const directModel = resolveRequestedModel(requestedModelRaw);
    const outputModel = directModel ? requestedModelRaw : FIXED_MODEL;
    const base = { ...body, model: FIXED_MODEL };
    const asked = Number(base.max_tokens ?? base.max_completion_tokens ?? base.max_output_tokens);
    delete base.max_completion_tokens;
    delete base.max_output_tokens;
    if (Number.isFinite(asked) && asked > 0 && asked > limits.maxOutput) {
      base.max_tokens = limits.maxOutput;
    }

    const providers = eligibleProviders(base);
    const attempts = [];
    let usageSeen = null;
    log.info("Request received from harness", {
      requestId,
      type: "incoming",
      endpoint: "POST /v1/chat/completions",
      model: outputModel,
      requestedModel: requestedModelRaw,
      directProvider: directModel?.providerId || "",
      directModel: directModel?.modelId || "",
      stream: wantsStream,
      tools: Array.isArray(base.tools) && base.tools.length > 0,
      candidates: providers.map((x) => x.id),
    });
    // Sticky provider first, then the remaining providers in table priority
    // order. Providers that cooled earlier still take part as a last resort:
    // their cooldown is a memory hint, not a hard lock, so a single request
    // never returns "all unavailable" while a provider might have recovered.
    // Cooldown order is: sticky provider, then healthy (non-cooling) providers
    // by priority, then cooling providers by priority.
    const sortedProviders = [...providers].sort((a, b) => {
      const ca = providerCooling(a) ? 1 : 0;
      const cb = providerCooling(b) ? 1 : 0;
      if (ca !== cb) return ca - cb;
      if (a.id === activeProviderId) return -1;
      if (b.id === activeProviderId) return 1;
      return a.priority - b.priority;
    });
    const ordered = directModel
      ? sortedProviders.filter((p) => p.id === directModel.providerId)
      : sortedProviders;

    let headersSent = false;
    let beat = null;
    const startBeat = () => {
      if (!wantsStream || headersSent || beat) return;
      res.writeHead(200, STREAM_HEADERS);
      res.flushHeaders?.();
      headersSent = true;
      beat = setInterval(() => {
        if (!res.destroyed && !res.writableEnded) {
          try {
            res.write(": keep-alive\n\n");
          } catch {}
        }
      }, 15000);
      beat.unref?.();
      try {
        res.write(": keep-alive\n\n");
      } catch {}
    };
    const stopBeat = () => {
      if (beat) {
        clearInterval(beat);
        beat = null;
      }
    };

    let fallbackReason = "";
    let lastFailure = "";
    for (let pi = 0; pi < ordered.length; pi++) {
      if (signalCtrl.signal.aborted) return;
      const provider = ordered[pi];
      const adapter = adapters.get(provider.id);
      if (!adapter) continue;
      const cap = Math.min(provider.maxOutput, limits.maxOutput);
      const accounts = provider.uiManager === "api-key-multi-account" || provider.accountRotation === true ? accountOrder(provider) : [null];
      // A provider may expose an ordered model list (WorkBuddy: the free
      // deepseek-v4.1-flash first, then the credit-charging -sg model). Try
      // every model in order for every account; a model-level limit moves to
      // the next model before the next provider is ever considered.
      const modelChain = directModel && provider.id === directModel.providerId
        ? [{ id: directModel.modelId, free: false }]
        : (Array.isArray(provider.models) && provider.models.length
          ? provider.models.map((m) => (typeof m === "string" ? { id: m, free: false } : m))
          : [{ id: provider.model, free: false }]);
      // Declared order is the contract (free first, then the credit model).
      // The adapter may report which model is healthy right now from its own
      // ledger: pick the first healthy model in the declared order, so the
      // preferred model is used and the next one is the backup. If the ledger
      // has no data, the declared order itself is tried.
      let liveModels = null;
      if (!directModel && modelChain.length > 1 && typeof adapter.modelStatus === "function") {
        try {
          const st = await adapter.modelStatus();
          liveModels = Array.isArray(st?.models) ? st.models : null;
        } catch {}
      }
      let orderedModels = [...modelChain];
      if (liveModels) {
        const byId = new Map(liveModels.map((m) => [m.id, m]));
        const healthy = (id) => {
          const m = byId.get(id);
          return Boolean(m && (m.ready || 0) > 0 && !(m.out > 0 && !(m.ready > 0)));
        };
        const firstHealthy = modelChain.findIndex((m) => healthy(m.id));
        if (firstHealthy > 0) {
          // Start from the first healthy model in declared order; the rest
          // stay in declared order as backup.
          orderedModels = [...modelChain.slice(firstHealthy), ...modelChain.slice(0, firstHealthy)];
        }
      }
      let providerModelLimited = false;

      for (let oi = 0; oi < orderedModels.length; oi++) {
        const modelEntry = orderedModels[oi];
        const modelId = modelEntry.id;
        for (let ai = 0; ai < accounts.length; ai++) {
          if (signalCtrl.signal.aborted) return;
          const account = accounts[ai];
          if (account && (isCooling(account) || account.needsRelogin)) continue;
          if (account && account.localQuotaExhausted) {
            if (Date.now() < (account.localQuotaUntil || 0)) continue;
            account.localQuotaExhausted = false;
            account.localQuotaUntil = 0;
          }
          const attempt = { ...base, model: modelId };
          if (Number(attempt.max_tokens) > cap) attempt.max_tokens = cap;
          const accountLabel = account ? `${provider.label} / ${account.label}` : provider.label;
          const modelLabel = orderedModels.length > 1 ? ` [${modelId}${modelEntry.free ? " · free" : ""}]` : "";
          const attemptStart = Date.now();
          const step = attempts.length + 1;
          log.info(`Trying ${provider.label}${account ? " / " + account.label : ""}${modelLabel}`, {
            requestId, type: "attempt", step, providerId: provider.id,
            provider: provider.label, account: account?.label || "",
            upstreamModel: modelId,
            fallback: Boolean(fallbackReason), reason: fallbackReason,
          });
          try {
            const result = await adapter.call(attempt, {
              stream: wantsStream,
              signal: signalCtrl.signal,
              accountId: account?.id,
              responseModel: outputModel,
              onUsage: (u) => { usageSeen = u; },
            });
            // Only the account is sticky at runtime. The default provider is
            // chosen by the user and never replaced by a fallback; otherwise a
            // temporary fallback would silently rewrite the user's choice.
            const prevAccount = activeAccountId;
            if (fallbackReason) {
              activeAccountId = account?.id || "";
            } else if (account?.id) {
              activeAccountId = account.id;
            }
            // The vendored WorkBuddy proxy may serve a different twin than the
            // one we asked for (it reports `served`). Surface the real served
            // model in logs/usage so the model switch is always visible.
            const servedModel = result?.servedModel || modelId;
            if (provider.id === "sybil" && account?.id) {
              const s = getState();
              const acc = (s.accounts?.sybil || []).find((a) => a.id === account.id);
              if (acc) {
                const used = recordSybilInputTokens(acc, inputTokensOf(result.body?.usage));
                if (used !== null && acc.quotaRemaining <= 0) {
                  acc.localQuotaExhausted = true;
                }
                saveState(s);
              }
            }
            if (servedModel !== modelId) {
              log.info(`Model switched by upstream: ${modelId} -> ${servedModel}`, {
                requestId, type: "attempt", step, providerId: provider.id,
                provider: provider.label, account: account?.label || "",
                upstreamModel: servedModel, requestedModel: modelId,
                reason: "model_twin_switched",
              });
            }
            log.info(`Serving via ${provider.label}${account ? " / " + account.label : ""}${modelLabel}`, {
              requestId, type: "route", step, providerId: provider.id,
              provider: provider.label, account: account?.label || "",
              upstreamModel: servedModel, requestedModel: modelId,
              modelFallback: oi > 0,
              fallback: Boolean(fallbackReason),
            });
          const s = getState();
          s.stickyAccountId = activeAccountId;
          saveState(s);
          markAccountSuccess(provider.id, account?.id);
          if (prevAccount !== activeAccountId || fallbackReason) emitProviders();

          if (!wantsStream) {
            const ms = Date.now() - attemptStart;
            const u = result.body?.usage || usageSeen;
            attempts.push({ step, providerId: provider.id, provider: provider.label, account: account?.label || "", model: modelId, status: 200, ms, ok: true });
            log.request(requestId, accountLabel, ms, {
              providerId: provider.id,
              upstreamModel: servedModel,
              fallback: Boolean(fallbackReason),
              reason: fallbackReason,
              usage: u || null,
              type: "success",
            });
            usage?.record({
              requestId, providerId: provider.id, provider: provider.label,
              accountId: account?.id || "", account: account?.label || "",
              upstreamModel: servedModel, status: 200, stream: false,
              fallback: Boolean(fallbackReason), ms, ok: true, usage: u, attempts,
            });
            res.writeHead(200, {
              "Content-Type": "application/json; charset=utf-8",
              "Cache-Control": "no-store",
              ...CORS,
            });
            res.end(JSON.stringify({ ...result.body, model: outputModel }));
            return;
          }
          startBeat();
          stopBeat();
          const written = await result.pipe(res);
          if (signalCtrl.signal.aborted) return;
          if (provider.id === "sybil" && account?.id && usageSeen) {
            const s = getState();
            const acc = (s.accounts?.sybil || []).find((a) => a.id === account.id);
            if (acc) {
              recordSybilInputTokens(acc, inputTokensOf(usageSeen));
              saveState(s);
              emitProviders();
            }
          }
          const ms = Date.now() - attemptStart;
          attempts.push({ step, providerId: provider.id, provider: provider.label, account: account?.label || "", model: modelId, status: 200, ms, ok: true });
          log.request(requestId, accountLabel, ms, {
            providerId: provider.id,
            upstreamModel: servedModel,
            fallback: Boolean(fallbackReason),
            reason: fallbackReason,
            bytes: written,
            usage: usageSeen || null,
            type: "success",
          });
          usage?.record({
            requestId, providerId: provider.id, provider: provider.label,
            accountId: account?.id || "", account: account?.label || "",
            upstreamModel: servedModel, status: 200, stream: true,
            fallback: Boolean(fallbackReason), ms, ok: true, usage: usageSeen, attempts,
          });
          return;
          } catch (err) {
            if (signalCtrl.signal.aborted || err?.name === "AbortError") return;
            const text = String(err?.message || err);
            const status = Number(err?.status) || 0;
            const limited = isRateLimited(status, text);
            const down = isUnavailable(status, text);
            const ms = Date.now() - attemptStart;
            const reason = limited ? "rate_limit_or_quota" : down ? "unavailable_or_error" : "request_failed";
            lastFailure = `${accountLabel}${modelLabel}: ${text.slice(0, 160)}`;
            attempts.push({ step, providerId: provider.id, provider: provider.label, account: account?.label || "", model: modelId, status, ms, ok: false, reason });
            log.request(requestId, accountLabel, ms, {
              providerId: provider.id,
              upstreamModel: modelId,
              failed: true,
              reason,
              status,
              error: text.slice(0, 200),
              type: "attempt_error",
            });
            // A model-level limit (e.g. WorkBuddy's daily free allowance) is
            // not an account failure: the account can still serve the next
            // model in the chain, so the account is not cooled for it. Only a
            // plain account failure on the last model is recorded on the
            // account. The provider is cooled only when every model in its
            // chain failed on the last attempt.
            const lastModel = oi === orderedModels.length - 1;
            // An explicit balance error belongs to the account, not to the
            // requested model: cool it immediately instead of retrying every
            // model in the provider's chain with the same empty wallet.
            const accountScoped = status === 402 || /balance_insufficient/i.test(`${err?.code || ""} ${err?.reason || ""} ${text}`);
            if (orderedModels.length === 1 || lastModel || accountScoped) {
              markAccountError(provider.id, account?.id, err, null, limited);
            }
            providerModelLimited = limited || down;
            // Only advance the model loop when the upstream itself reports a
            // different model was served/failed; plain 429 from the requested
            // model must keep the declared order (free -> paid).
            const failedOnId = err?.servedModel && err.servedModel !== modelId ? err.servedModel : err?.upstreamModel;
            if (failedOnId && failedOnId !== modelId) {
              const failedOn = orderedModels.findIndex((m) => m.id === failedOnId);
              if (failedOn > oi) oi = failedOn;
            }
            if (ai < accounts.length - 1) {
              fallbackReason = `${accountLabel}${modelLabel}: ${reason}`;
              continue;
            }
            // Move to the next model of this provider before leaving it.
            if (oi < orderedModels.length - 1) {
              fallbackReason = `${accountLabel}${modelLabel}: ${reason}`;
              break;
            }
            if (orderedModels.length === 1 && (limited || down)) {
              coolProvider(provider, provider.cooldownMs);
            }
            if (pi < ordered.length - 1) {
              fallbackReason = `${accountLabel}${modelLabel}: ${reason}`;
              break;
            }
          }
        }
        // If the provider has more models and the last attempt failed, move on.
        if (oi < orderedModels.length - 1) {
          if (signalCtrl.signal.aborted) return;
          // A successful attempt returns above; reaching here means every
          // account failed on this model. Continue to the next model.
          continue;
        }
      }
      // Only cool the whole provider when every model in its chain failed.
      if (providerModelLimited && pi < ordered.length - 1) {
        coolProvider(provider, provider.cooldownMs);
      }
    }
    if (headersSent) {
      stopBeat();
      if (!res.destroyed && !res.writableEnded) {
        res.write(sseError(lastFailure || ALL_DOWN));
        res.end();
      }
      return;
    }
    usage?.record({
      requestId, providerId: "", provider: "", accountId: "", account: "",
      upstreamModel: "", status: 503, stream: wantsStream,
      fallback: Boolean(fallbackReason), ms: Date.now() - startedAt,
      ok: false, attempts,
    });
    return jsonError(res, 503, ALL_DOWN, "service_unavailable", "all_providers_unavailable");
  }

  return {
    handleModels,
    handleChat,
    snapshot,
    clearCooldown,
    setDefault,
    handleProviderDisabled,
    handleAccountRemoved,
    releaseCooldown,
    getActive: () => ({ providerId: activeProviderId, accountId: activeAccountId }),
  };
}
