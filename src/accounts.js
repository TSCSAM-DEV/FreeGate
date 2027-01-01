// Generic multi-account store, per-token pacing and live account testing for
// any provider that declares `kind: "api-key"` in the mapping table.
// No provider-specific behaviour is hardcoded here.

import { randomUUID } from "node:crypto";
import { isRateLimited, isUnavailable, retryAfterMs } from "./utils.js";

export function getAccounts(state, providerId) {
  return state.accounts?.[providerId] || [];
}

export function getAccount(state, providerId, accountId) {
  return getAccounts(state, providerId).find((a) => a.id === accountId) || null;
}

export function mutateAccount(state, providerId, accountId, patch, save) {
  const list = state.accounts?.[providerId];
  if (!Array.isArray(list)) return null;
  const acc = list.find((a) => a.id === accountId);
  if (!acc) return null;
  Object.assign(acc, patch);
  save(state);
  return acc;
}

// Per-token rolling request window based on the site's requests-per-minute cap
// and optional per-account concurrency limit. A small spacing gap avoids bursts
// that waste a request on a 429.
export class PaceGate {
  constructor() {
    this.tables = new Map();
    this.active = new Map();
  }

  key(providerId, accountId) {
    return `${providerId}::${accountId}`;
  }

  // Diagnostic/test probes need only the concurrency guard, not the live RPM
  // window: a manual test is a single request and must not be blocked by the
  // pacing stamps of normal traffic (or starve the account's RPM budget).
  async acquireConcurrent(provider, accountId, signal, timeoutMs = 15000) {
    return this.acquire({ ...provider, ratePerMinute: 0 }, accountId, signal, timeoutMs);
  }

  async acquire(provider, accountId, signal, timeoutMs = 45000) {
    const key = this.key(provider.id, accountId);
    const deadline = Date.now() + timeoutMs;
    const maxConcurrent = Number(provider.maxConcurrent) || 0;
    if (maxConcurrent > 0) {
      for (;;) {
        if (signal?.aborted) {
          const e = new Error("request cancelled");
          e.name = "AbortError";
          throw e;
        }
        const running = this.active.get(key) || 0;
        if (running < maxConcurrent) break;
        if (Date.now() > deadline) {
          const e = new Error("Timed out waiting for a free request slot");
          e.status = 429;
          e.stage = "pace_gate";
          throw e;
        }
        await sleep(50, signal);
      }
      this.active.set(key, (this.active.get(key) || 0) + 1);
      try {
        await this.acquireWindow(provider, key, signal, deadline);
      } catch (err) {
        this.releaseConcurrent(key);
        throw err;
      }
      return () => this.releaseConcurrent(key);
    }
    await this.acquireWindow(provider, key, signal);
    return () => {};
  }

  releaseConcurrent(key) {
    const n = Math.max(0, (this.active.get(key) || 0) - 1);
    if (n) this.active.set(key, n);
    else this.active.delete(key);
  }

  async acquireWindow(provider, key, signal, deadline = 0) {
    const rpm = Number(provider.ratePerMinute) || 0;
    if (!rpm) return;
    const gapMs = Math.ceil(60000 / rpm) + 60;
    const windowMs = 60000;
    for (;;) {
      if (signal?.aborted) {
        const e = new Error("request cancelled");
        e.name = "AbortError";
        throw e;
      }
      if (deadline && Date.now() > deadline) {
        const e = new Error("Timed out waiting for a free request slot");
        e.status = 429;
        e.stage = "pace_gate";
        throw e;
      }
      const now = Date.now();
      const stamps = (this.tables.get(key) || []).filter((t) => now - t < windowMs);
      this.tables.set(key, stamps);
      if (stamps.length >= rpm) {
        const wait = Math.max(50, windowMs - (now - stamps[0]) + 20);
        if (deadline && now + wait > deadline) {
          const e = new Error("Timed out waiting for a free request slot");
          e.status = 429;
          e.stage = "pace_gate";
          throw e;
        }
        await sleep(wait, signal);
        continue;
      }
      const last = stamps[stamps.length - 1] || 0;
      const since = now - last;
      if (last && since < gapMs) {
        const wait = gapMs - since;
        if (deadline && now + wait > deadline) {
          const e = new Error("Timed out waiting for a free request slot");
          e.status = 429;
          e.stage = "pace_gate";
          throw e;
        }
        await sleep(wait, signal);
        continue;
      }
      // Under the per-minute cap and past the minimum spacing gap: the slot
      // is free now. Waiting for the oldest stamp to expire here would reject
      // every second request for providers with maxConcurrent > 0.
      stamps.push(Date.now());
      return;
    }
  }
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      const e = new Error("request cancelled");
      e.name = "AbortError";
      return reject(e);
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      const e = new Error("request cancelled");
      e.name = "AbortError";
      reject(e);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export function isCooling(account) {
  return Number(account?.cooldownUntil || 0) > Date.now();
}

export function cooldownMsFor(err, provider, headers = null) {
  const wait = retryAfterMs(headers, String(err?.message || ""));
  return wait > 0 ? wait : provider.cooldownMs;
}

export function describeAccount(account, provider) {
  const cool = isCooling(account);
  const hasCredential = Boolean(account.token);
  let state = "active";
  if (account.enabled === false) state = "disabled";
  else if (account.needsRelogin) state = "needs-relogin";
  else if (cool) state = account.errorKind === "new_account_hold" ? "api-hold" : "limited";
  else if (!hasCredential) state = "no-token";
  else if (account.lastError && account.lastStatus === "error") state = "error";
  return {
    id: account.id,
    label: account.label,
    enabled: account.enabled !== false,
    state,
    cooldownUntil: cool ? account.cooldownUntil : 0,
    errorKind: account.errorKind || "",
    errorReason: account.errorReason || "",
    quotaRemaining: account.quotaRemaining ?? null,
    lastError: account.lastError || "",
    lastStatus: account.lastStatus || "",
    lastUsedAt: account.lastUsedAt || 0,
    requests: account.requests || 0,
    failures: account.failures || 0,
  };
}

// Test a single token with ONE REAL completion request.
// Only a real answer marks the account complete. Any failure reports exactly
// where it stopped and the real error/status returned by the site.
export async function testAccount(provider, account, requestFn) {
  const body = {
    model: provider.model,
    messages: [{ role: "user", content: "Reply with the single word: ok" }],
    max_tokens: 128,
    stream: false,
  };
  // A stale cooldown whose unlock time has already passed must be re-checked,
  // not assumed to mean the account is still limited.
  if (Number(account.cooldownUntil || 0) > 0 && account.cooldownUntil <= Date.now()) {
    account.cooldownUntil = 0;
  }
  const payload = { ...body };
  if (Number(payload.max_tokens) > provider.maxOutput) payload.max_tokens = provider.maxOutput;
  const started = Date.now();
  try {
    let res = await requestFn(provider, account, payload, {});
    let quotaRemaining = null;
    // sendApiKeyRequest resolves to a raw fetch Response. Parse its JSON here
    // so the caller gets the real reply text and usage instead of treating the
    // ReadableStream body as the payload.
    if (res && typeof res.json === "function" && typeof res.status === "number") {
      const raw = res;
      // Sybil's x-ratelimit-remaining is requests per minute, not tokens.
      if (provider.id !== "sybil") {
        const h = raw.headers?.get?.("x-ratelimit-remaining") ?? raw.headers?.get?.("x-quota-remaining");
        if (h !== null && h !== undefined && Number.isFinite(Number(h))) quotaRemaining = Number(h);
      }
      if (!raw.ok) {
        const text = await raw.text().catch(() => "");
        const err = new Error(text.slice(0, 400) || `${provider.label} HTTP ${raw.status}`);
        err.status = raw.status;
        err.stage = "upstream_response";
        throw err;
      }
      const data = await raw.json();
      res = { body: data, response: raw };
    }
    if (res?.stream) {
      // A real SSE response started streaming; consume the first frame to prove
      // the provider actually answers, then release it.
      const reader = res.response.body?.getReader();
      let chunk = "";
      if (reader) {
        const first = await reader.read();
        if (first?.value) chunk = new TextDecoder().decode(first.value).slice(0, 200);
        await reader.cancel().catch(() => {});
      }
      return {
        ok: true,
        ms: Date.now() - started,
        status: res.response.status,
        detail: chunk || "real stream received",
      };
    }
    const data = res?.body;
    const text = data?.choices?.[0]?.message?.content ?? data?.choices?.[0]?.text ?? "";
    return {
      ok: true,
        ms: Date.now() - started,
        status: res?.response?.status || 200,
        detail: String(text || JSON.stringify(data || {})).slice(0, 240),
        usage: data?.usage || null,
        quotaRemaining,
      };
  } catch (err) {
    return {
      ok: false,
      ms: Date.now() - started,
      status: Number(err?.status) || 0,
      code: err?.code ?? "",
      reason: err?.reason ?? "",
      metadata: err?.metadata ?? null,
      headers: err?.headers ?? null,
      stage: err?.stage || "sending real request",
      detail: String(err?.message || err).slice(0, 400),
      limited: isRateLimited(Number(err?.status) || 0, String(err?.message || "")),
      unavailable: isUnavailable(Number(err?.status) || 0, String(err?.message || "")),
      raw: String(err?.message || err),
    };
  }
}

export function randomId() {
  return randomUUID();
}
