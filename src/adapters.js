// Thin adapters connecting FreeGate's stable OpenAI surface to the current
// inputs/outputs of the two vendored projects and the two free API sites.
// None of the vendored code is modified here; only the boundary is adapted.

import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { FIXED_MODEL, PROVIDER_BY_ID } from "./providers.js";
import { isCooling } from "./accounts.js";
import { dataDir } from "./state.js";
import { createSerialQueue, createStreamBarrier } from "./serial.js";
import { withWorkbuddyTestScope } from "./workbuddy-test-scope.js";
import { CORS, STREAM_HEADERS } from "./utils.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
// Application root (contains src/ and vendor/). Works from any install path.
const ROOT = join(__dirname, "..");

function freePort(start) {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.unref?.();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const port = srv.address().port;
      srv.close(() => resolve(port >= start ? port : start));
    });
  });
}

function waitForHttp(url, timeoutMs = 90000, probe = null) {
  const until = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const attempt = async () => {
      if (Date.now() > until) return reject(new Error("Timed out waiting for internal service"));
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(2500) });
        if (!res.ok && res.status !== 401 && res.status !== 404) throw new Error("HTTP " + res.status);
        if (probe) {
          const ok = await probe();
          if (!ok) throw new Error("not ready");
        }
        return resolve();
      } catch {
        setTimeout(attempt, 700);
      }
    };
    attempt();
  });
}

export function parseErrorBody(text, fallback) {
  const raw = String(text || "").trim();
  let message = raw || fallback;
  let code = 0;
  let reason = "";
  let metadata = null;
  try {
    const data = JSON.parse(raw);
    const source = data?.error && typeof data.error === "object" ? data.error : data;
    const candidate = source?.message || data?.msg || data?.message;
    if (candidate) message = String(candidate);
    code = Number(source?.code ?? data?.code) || 0;
    reason = String(source?.metadata?.reason || data?.metadata?.reason || "");
    metadata = source?.metadata || data?.metadata || null;
  } catch {}
  return { message: String(message).slice(0, 400) || fallback, code, reason, metadata };
}

function spawnNode(args, env, log, cwd = ROOT) {
  const childEnv = { ...process.env, ...env };
  const child = spawn(process.execPath, args, {
    cwd,
    env: childEnv,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  const tag = "WorkBuddy";
  const drain = (buf, isErr) => {
    buf.toString("utf8").split("\n").forEach((line) => {
      const t = line.trim();
      if (t && isErr && /error|failed/i.test(t)) log?.warn(`${tag}: ${t.slice(0, 220)}`);
    });
  };
  let outBuf = "";
  let errBuf = "";
  child.stdout.on("data", (d) => {
    outBuf += d.toString("utf8");
    if (outBuf.length > 4000) outBuf = outBuf.slice(-2000);
  });
  child.stderr.on("data", (d) => {
    errBuf += d.toString("utf8");
    if (errBuf.length > 4000) errBuf = errBuf.slice(-2000);
  });
  const flush = () => {
    if (outBuf.trim()) drain(Buffer.from(outBuf), false);
    if (errBuf.trim()) drain(Buffer.from(errBuf), true);
    outBuf = "";
    errBuf = "";
  };
  setInterval(flush, 3000).unref?.();
  child.on("exit", (code) => {
    flush();
    if (code && code !== 0) log?.warn(`${tag} exited with code ${code}`);
  });
  return child;
}

// Writable runtime data root in userData/runtime. The vendored WorkBuddy
// proxy reads os.homedir()/.workbuddy-proxy/store.json. On Windows, Node uses
// USERPROFILE instead of HOME, so both variables must point to this directory.
export function ensureRuntimeTree({ root = dataDir(), platform = process.platform, userHome = homedir() } = {}) {
  const runtime = join(root, "runtime");
  const wb = join(runtime, "workbuddy-proxy");
  const wbStoreDir = join(wb, ".workbuddy-proxy");
  mkdirSync(wbStoreDir, { recursive: true });
  const store = join(wbStoreDir, "store.json");
  const blankStore = { version: 2, apiKey: "", accounts: [], primaryId: "", chargeMode: "prefer" };
  if (platform === "win32") {
    const legacyStore = join(userHome, ".workbuddy-proxy", "store.json");
    if (existsSync(legacyStore)) {
      try {
        const legacyText = readFileSync(legacyStore, "utf8");
        const legacy = JSON.parse(legacyText);
        const legacyHasData = Boolean(legacy.apiKey || legacy.primaryId || (Array.isArray(legacy.accounts) && legacy.accounts.length));
        let targetHasData = false;
        if (existsSync(store)) {
          try {
            const target = JSON.parse(readFileSync(store, "utf8"));
            targetHasData = Boolean(target.apiKey || target.primaryId || (Array.isArray(target.accounts) && target.accounts.length));
          } catch {}
        }
        if (legacyHasData && !targetHasData) {
          writeFileSync(store, legacyText, { mode: 0o600 });
          try { chmodSync(store, 0o600); } catch {}
        }
      } catch {}
    }
  }
  if (!existsSync(store)) writeFileSync(store, JSON.stringify(blankStore), { mode: 0o600 });
  return { runtime, wb, store };
}

// ---------------------------------------------------------------------------
// Priority 1: WorkBuddy (vendored source, untouched)
// ---------------------------------------------------------------------------

export function workbuddyChildEnv(port, wbRoot, { platform = process.platform, parentPid = process.pid } = {}) {
  return {
    PORT: String(port),
    HOST: "127.0.0.1",
    WB_TWIN: "0",
    WB_COMPACT_BUFFER: "0",
    WB_QUIET: "1",
    HOME: wbRoot,
    ...(platform === "win32" ? { USERPROFILE: wbRoot } : {}),
    FREEGATE_PARENT_PID: String(parentPid),
  };
}

export async function createWorkbuddyAdapter({ getState, saveState, log }) {
  const port = await freePort(3400);
  const base = `http://127.0.0.1:${port}`;
  const { wb: wbRoot, store: storePath } = ensureRuntimeTree();
  const env = workbuddyChildEnv(port, wbRoot);
  let child = null;
  const calls = createSerialQueue();
  // Account store mutations (sync, remove, toggle, reset) share one serial
  // lane so a stale account list fetched by an auto-refresh can never write
  // back a just-removed account.
  const accountQueue = createSerialQueue();
  const activeStreams = createStreamBarrier();
  let activeTest = null;
  async function waitActiveTest() {
    while (activeTest) {
      try { await activeTest; } catch {}
    }
  }
  const start = async () => {
    child = spawnNode([
      "-r", join(ROOT, "src/fetch-compat.cjs"),
      "-r", join(ROOT, "src/child-watchdog.cjs"),
      join(ROOT, "vendor/workbuddy-proxy/src/index.js"),
    ], env, log, wbRoot);
    await waitForHttp(base + "/health", 20000);
    log?.info("WorkBuddy internal service ready");
  };
  try {
    await start();
  } catch (err) {
    try { child?.kill("SIGTERM"); } catch {}
    child = null;
    // The shared FreeGate API must still start when an optional provider child
    // cannot boot (for example, a missing Windows runtime dependency). Keep the
    // adapter visible as unavailable so the user can continue with other
    // providers and retry WorkBuddy from the panel.
    log?.warn(`WorkBuddy internal service unavailable at startup: ${err?.message || err}`);
  }

  async function callUnlocked(body, { stream, signal, onFirstByte, onUsage } = {}) {
    const provider = PROVIDER_BY_ID.get("workbuddy");
    const out = { ...body };
    const modelId = String(out.model || provider.model);
    const modelCap = modelId === "deepseek-v4.1-flash-sg" ? 128000 : provider.maxOutput;
    if (Number(out.max_tokens) > modelCap) out.max_tokens = modelCap;
    delete out.max_completion_tokens;
    delete out.max_output_tokens;
    const res = await fetch(base + "/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(out),
      signal,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      const parsed = parseErrorBody(text, `WorkBuddy HTTP ${res.status}`);
      const err = new Error(parsed.message);
      err.status = res.status;
      if (parsed.code) err.code = parsed.code;
      err.raw = text.slice(0, 2000);
      err.retryAfter = res.headers.get("retry-after") || "";
      err.upstreamModel = modelId;
      throw err;
    }
    if (!stream) {
      const data = await res.json();
      const servedModel = data?.workbuddy?.served || data?.model || modelId;
      return {
        body: { ...data, model: FIXED_MODEL },
        retryAfter: res.headers.get("retry-after") || "",
        upstreamModel: servedModel,
        requestedModel: modelId,
        servedModel,
      };
    }
    const releaseStream = activeStreams.track(signal);
    return {
      stream: true,
      response: res,
      upstreamModel: modelId,
      requestedModel: modelId,
      servedModel: modelId,
      pipe: async (clientRes) => {
        try {
          const { pipeSse } = await import("./utils.js");
          return await pipeSse(res.body, clientRes, {
            model: FIXED_MODEL,
            signal,
            onFirstByte,
            onUsage,
          });
        } finally {
          releaseStream();
        }
      },
    };
  }

  async function getSettings() {
    const res = await fetch(base + "/settings.json", { signal: AbortSignal.timeout(2500) });
    if (!res.ok) throw new Error(`WorkBuddy settings lookup failed (HTTP ${res.status})`);
    return res.json();
  }

  async function setChargeMode(mode) {
    const res = await fetch(base + "/settings/charge-mode", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode }),
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) throw new Error(`WorkBuddy credit mode change failed (HTTP ${res.status})`);
    const data = await res.json();
    if (data?.chargeMode !== mode) throw new Error("WorkBuddy did not confirm the requested credit mode");
  }

  async function setPrimary(id) {
    const res = await fetch(base + "/accounts/primary", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id }),
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) throw new Error(`WorkBuddy account switch failed (HTTP ${res.status})`);
  }

  async function setAccountDisabledRaw(id, disabled) {
    const res = await fetch(base + "/accounts/toggle", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, disabled: disabled === true }),
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) throw new Error(`WorkBuddy account toggle failed (HTTP ${res.status})`);
    return true;
  }

  function recoveryPath() {
    return join(dataDir(), "runtime", "workbuddy-test-recovery.json");
  }

  async function clearRecovery() {
    try { unlinkSync(recoveryPath()); } catch (error) { if (error?.code !== "ENOENT") throw error; }
  }

  async function recoverTestScope() {
    let recovery;
    try {
      recovery = JSON.parse(readFileSync(recoveryPath(), "utf8"));
    } catch (error) {
      if (error?.code === "ENOENT") return;
      log?.error("WorkBuddy test recovery file is invalid: " + (error?.message || error));
      return;
    }
    if (!["free", "prefer", "credit"].includes(recovery.chargeMode)) {
      log?.error("WorkBuddy test recovery file has an invalid credit mode");
      return;
    }
    if (Array.isArray(recovery.disabledIds) && recovery.disabledIds.length) {
      for (const id of recovery.disabledIds) {
        try {
          await setAccountDisabledRaw(String(id), false);
        } catch (error) {
          log?.error("WorkBuddy isolated account recovery failed: " + (error?.message || error));
          return;
        }
      }
    }

    let primaryError = null;
    if (recovery.primaryId) {
      try { await setPrimary(recovery.primaryId); } catch (error) { primaryError = error; }
    }
    try {
      await setChargeMode(recovery.chargeMode);
    } catch (error) {
      log?.error("WorkBuddy credit mode recovery failed; the main app will continue: " + (error?.message || error));
      return;
    }
    try {
      await clearRecovery();
    } catch (error) {
      log?.warn("Could not clear WorkBuddy test recovery state: " + (error?.message || error));
    }
    if (primaryError) {
      log?.warn("WorkBuddy primary account recovery failed; restored the credit mode: " + (primaryError?.message || primaryError));
      return;
    }
    log?.info("Recovered WorkBuddy settings after an interrupted account test");
  }

  await recoverTestScope();

  async function withTestAccount(wbId, operation, options = {}) {
    let started;
    await accountQueue.run(() => {
      started = withWorkbuddyTestScope({
        queue: calls,
        accountId: wbId,
        mode: options?.mode === "credit" ? "credit" : "free",
        getPrimary: async () => {
          const res = await fetch(base + "/accounts.json", { signal: AbortSignal.timeout(2500) });
          if (!res.ok) throw new Error(`WorkBuddy account lookup failed (HTTP ${res.status})`);
          const data = await res.json();
          return data?.primaryId || "";
        },
        setPrimary,
        getChargeMode: async () => {
          const settings = await getSettings();
          return settings?.chargeMode;
        },
        setChargeMode,
        saveRecovery: async (recovery) => writeFileSync(recoveryPath(), JSON.stringify(recovery), { mode: 0o600 }),
        clearRecovery,
        beforeModeChange: async () => {
          await activeStreams.drain();
          if (existsSync(recoveryPath())) {
            await recoverTestScope();
            if (existsSync(recoveryPath())) {
              throw new Error("A previous WorkBuddy test still needs settings recovery; no new account test was started");
            }
          }
        },
        onRestoreError: (error) => log?.error("WorkBuddy test scope restore failed: " + (error?.message || error)),
      }, async () => {
        // A test must exercise exactly the selected account. The vendor pool
        // still falls back to the next account when its primary fails, so the
        // other accounts are disabled for the duration of this probe and
        // restored immediately afterwards (with crash recovery above).
        const isolatedIds = [];
        try {
          const listRes = await fetch(base + "/accounts.json", { signal: AbortSignal.timeout(3000) });
          if (!listRes.ok) throw new Error(`WorkBuddy account lookup failed (HTTP ${listRes.status})`);
          const list = (await listRes.json()).accounts || [];
          for (const other of list) {
            if (other.id === wbId || other.disabled) continue;
            await setAccountDisabledRaw(other.id, true);
            isolatedIds.push(other.id);
          }
          if (isolatedIds.length) {
            try {
              const rec = JSON.parse(readFileSync(recoveryPath(), "utf8"));
              rec.disabledIds = isolatedIds;
              writeFileSync(recoveryPath(), JSON.stringify(rec), { mode: 0o600 });
            } catch {}
          }
          return await operation((body, options) => callUnlocked(body, options));
        } finally {
          const failed = [];
          for (const id of isolatedIds) {
            try {
              await setAccountDisabledRaw(id, false);
            } catch (error) {
              failed.push(id);
              log?.error("Could not restore isolated WorkBuddy account: " + (error?.message || error));
            }
          }
          if (failed.length) {
            let recoveryState = null;
            try { recoveryState = { ...JSON.parse(readFileSync(recoveryPath(), "utf8")), disabledIds: failed }; } catch {}
            const err = new Error("Could not restore other WorkBuddy accounts after the test");
            err.recoveryState = recoveryState;
            throw err;
          }
        }
      });
      activeTest = started;
    });
    try {
      return await started;
    } catch (error) {
      if (error?.recoveryState) {
        try { writeFileSync(recoveryPath(), JSON.stringify(error.recoveryState), { mode: 0o600 }); } catch {}
      }
      throw error;
    } finally {
      if (activeTest === started) activeTest = null;
    }
  }

  async function markAccountHealthy(accountId) {
    await waitActiveTest();
    return accountQueue.run(async () => {
      const state = getState();
      const acc = (state.accounts?.workbuddy || []).find((a) => a.id === accountId);
      if (!acc?.wbId) return false;
      let cleared = false;
      try {
        const res = await fetch(base + "/accounts/reset-cooldown", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: acc.wbId, clearQuota: false }),
          signal: AbortSignal.timeout(5000),
        });
        cleared = res.ok;
      } catch {}
      if (cleared) {
        const latest = getState();
        const current = (latest.accounts?.workbuddy || []).find((a) => a.id === accountId);
        if (current) {
          current.cooldownUntil = 0;
          current.restrictedUntil = 0;
          current.restricted = false;
          current.lastError = "";
          current.errorKind = "";
          current.errorReason = "";
          current.lastStatus = "ok";
          saveState(latest);
        }
      }
      return cleared;
    });
  }

  async function syncAccountsNow() {
    // The untouched vendored login flow writes tokens only to its own store,
    // not to FreeGate's multi-account table. Read its /accounts.json and
    // mirror every signed-in account into FreeGate's account list so the
    // signed-in account appears immediately in the UI and logs. Accounts
    // removed from the vendored store are removed here too. The credit
    // meter is read by the vendored /capacity.json route before we read the
    // account list, so the displayed balance is always the fresh total.
    let list = [];
    try {
      const res = await fetch(base + "/accounts.json", { signal: AbortSignal.timeout(2500) });
      if (!res.ok) return [];
      list = (await res.json()).accounts || [];
    } catch { return []; }
    const state = getState();
    const current = state.accounts.workbuddy || [];
    const wbIds = new Set(list.map((a) => a.id));
    let changed = false;
    // Drop mirrors whose account no longer exists in the vendored store.
    const kept = current.filter((x) => x.wbId && wbIds.has(x.wbId));
    if (kept.length !== current.length) changed = true;
    for (const a of list) {
      const key = a.uid || a.id;
      const existing = kept.find((x) => x.wbId === a.id || (key && x.uid === key));
      // The vendored API reports cooldown as rounded-up seconds, so naively
      // recomputing Date.now()+seconds*1000 churns a few hundred ms every
      // poll and writes state continuously. Keep the existing timestamp while
      // it still agrees with the reported cooldown within two seconds.
      const prevCooldown = Number(existing?.cooldownUntil || 0);
      let cooldownUntil = 0;
      if (a.cooling) {
        const reported = Date.now() + Math.max(0, Number(a.cooldownSeconds) || 0) * 1000;
        cooldownUntil = prevCooldown > Date.now() && Math.abs(prevCooldown - reported) <= 2000 ? prevCooldown : reported;
      }
      const restrictedFields = a.restricted
        ? { errorKind: "restricted", errorReason: "Restricted by service", lastStatus: "error" }
        : existing?.errorKind === "restricted"
          ? { errorKind: "", errorReason: "", lastStatus: a.lastError ? "error" : "ok" }
          : {};
      const patch = {
        wbId: a.id,
        uid: key || "",
        label: a.label || key || "WorkBuddy",
        enabled: a.disabled !== true,
        lastError: a.lastError || "",
        lastUsedAt: a.lastUsedAt || 0,
        cooldownUntil,
        restricted: a.restricted === true,
        restrictedUntil: a.restrictedUntil || 0,
        credits: a.credit ? (a.credit.remain ?? a.credits ?? null) : (a.credits || null),
        creditTotal: a.credit?.total ?? null,
        creditAvailable: a.credit?.remain ?? null,
        plan: a.credit?.plan || "",
        ...restrictedFields,
        state: a.disabled ? "disabled" : a.restricted ? "restricted" : a.needsLogin ? "error" : a.cooling ? "limited" : "active",
        // Per-account model availability from the vendored proxy ledger:
        // which models are currently out (rate-limited/blocked/credit) and
        // when they come back.
        out: Array.isArray(a.out) ? a.out : [],
        activeModel: (() => {
          // The model that would serve this account right now: the first
          // WorkBuddy DeepSeek model not marked out in the ledger. When the
          // account has zero credits the paid SG model cannot serve, so the
          // free model is the only one left even if the ledger looks empty.
          const chain = (PROVIDER_BY_ID.get("workbuddy")?.models || []).map((m) => m.id);
          const outSet = new Set((Array.isArray(a.out) ? a.out : []).map((o) => o.model));
          const remain = a.credit?.remain ?? a.credits ?? null;
          if (remain != null && Number(remain) <= 0) return chain[0] || "";
          return chain.find((id) => !outSet.has(id)) || "";
        })(),
      };
      if (!existing) {
        kept.push({ id: "wb_" + a.id, token: "", ...patch, createdAt: Date.now(), requests: a.requests || 0, failures: a.failures || 0, window: [] });
        changed = true;
      } else if (JSON.stringify(existing) !== JSON.stringify({ ...existing, ...patch })) {
        Object.assign(existing, patch);
        changed = true;
      }
    }
    if (changed) {
      state.accounts.workbuddy = kept;
      saveState(state);
    }
    return kept;
  }

  return {
    id: "workbuddy",
    base,
    childRef: () => child,
    async syncAccounts() {
      // Never mirror the temporary disabled flags used while isolating one
      // account test; they are restored before the test promise resolves.
      if (activeTest) return getState().accounts?.workbuddy || [];
      return accountQueue.run(() => syncAccountsNow());
    },
    // Remove an account from the vendored WorkBuddy store too, so deleting
    // it in FreeGate actually removes it (the next status sync would otherwise
    // bring it back). Works even when the provider is disabled in the chain.
    async removeAccount(accountId) {
      await waitActiveTest();
      return accountQueue.run(async () => {
        const state = getState();
        const acc = (state.accounts?.workbuddy || []).find((a) => a.id === accountId);
        if (!acc) throw new Error("Account not found");
        let wbId = acc.wbId;
        if (!wbId) {
          let list;
          try {
            list = await fetch(base + "/accounts.json", { signal: AbortSignal.timeout(2500) }).then((r) => {
              if (!r.ok) throw new Error("HTTP " + r.status);
              return r.json();
            });
          } catch (e) {
            throw new Error("WorkBuddy account lookup failed: " + (e?.message || e));
          }
          const match = (list.accounts || []).find((a) => a.uid === acc.uid);
          wbId = match?.id;
        }
        if (wbId) {
          // The vendored /logout?id= answers with a 302 redirect; fetch follows
          // it and reports 200. Accept any status: the account is gone once the
          // store no longer lists it.
          try {
            const r = await fetch(base + "/logout?id=" + encodeURIComponent(wbId), {
              redirect: "manual",
              signal: AbortSignal.timeout(5000),
            });
            await r.text().catch(() => {});
          } catch {}
          // Verify removal; if the store still lists it or cannot be reached,
          // report the real failure instead of deleting the local mirror and
          // letting the next sync silently bring the account back.
          let after;
          try {
            const check = await fetch(base + "/accounts.json", { signal: AbortSignal.timeout(2500) });
            if (!check.ok) throw new Error("HTTP " + check.status);
            after = await check.json();
          } catch (e) {
            throw new Error("Could not verify WorkBuddy account removal: " + (e?.message || e));
          }
          const still = (after.accounts || []).some((a) => a.id === wbId);
          if (still) throw new Error("WorkBuddy did not remove the account");
        }
        const latest = getState();
        latest.accounts.workbuddy = (latest.accounts?.workbuddy || []).filter((a) => a.id !== accountId);
        saveState(latest);
        return true;
      });
    },
    async resetAccount(accountId) {
      await waitActiveTest();
      return accountQueue.run(async () => {
        const state = getState();
        const acc = (state.accounts?.workbuddy || []).find((a) => a.id === accountId);
        const wbId = acc?.wbId || (await fetch(base + "/accounts.json").then((r) => r.json()).catch(() => ({}))).accounts?.find((a) => a.uid === acc?.uid)?.id;
        if (wbId) {
          let resetRes;
          try {
            resetRes = await fetch(base + "/accounts/reset-cooldown", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ id: wbId, clearQuota: true }),
              signal: AbortSignal.timeout(5000),
            });
          } catch (e) {
            throw new Error("WorkBuddy account reset failed: " + (e?.message || e));
          }
          if (!resetRes.ok) throw new Error("WorkBuddy account reset failed: HTTP " + resetRes.status);
        }
        const latest = getState();
        const current = (latest.accounts?.workbuddy || []).find((a) => a.id === accountId);
        if (current) {
          current.cooldownUntil = 0;
          current.restrictedUntil = 0;
          current.restricted = false;
          current.lastError = "";
          saveState(latest);
        }
        return true;
      });
    },
    async toggleAccount(accountId, enabled) {
      await waitActiveTest();
      return accountQueue.run(async () => {
        const state = getState();
        const acc = (state.accounts?.workbuddy || []).find((a) => a.id === accountId);
        if (!acc) throw new Error("Account not found");
        if (acc.wbId) {
          let toggleRes;
          try {
            toggleRes = await fetch(base + "/accounts/toggle", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ id: acc.wbId, disabled: enabled === false }),
              signal: AbortSignal.timeout(5000),
            });
          } catch (e) {
            throw new Error("WorkBuddy account update failed: " + (e?.message || e));
          }
          if (!toggleRes.ok) throw new Error("WorkBuddy account update failed: HTTP " + toggleRes.status);
        }
        const latest = getState();
        const current = (latest.accounts?.workbuddy || []).find((a) => a.id === accountId);
        if (current) {
          current.enabled = enabled !== false;
          saveState(latest);
        }
        return true;
      });
    },
    async status() {
      try {
        const res = await fetch(base + "/health", { signal: AbortSignal.timeout(2500) });
        const body = await res.json();
        const accounts = Number(body.accounts) || 0;
        const usable = Number(body.usable) || 0;
        const mirrored = await this.syncAccounts();
        let reason = "";
        if (accounts === 0) reason = "WorkBuddy sign-in required";
        else if (usable === 0) {
          if (mirrored.some((a) => a.restricted)) reason = "All WorkBuddy accounts are restricted by the service";
          else if (mirrored.some((a) => a.state === "error")) reason = "WorkBuddy sign-in required";
          else reason = "All WorkBuddy accounts are cooling down";
        }
        const ready = mirrored.some((a) => a.state === "active");
        return { ready, auth: accounts > 0, accounts: mirrored, note: reason };
      } catch {
        return { ready: false, auth: false, note: "WorkBuddy internal service unavailable", down: true };
      }
    },
    async login() {
      const res = await fetch(base + "/login?force=1", { signal: AbortSignal.timeout(15000) });
      const html = await res.text();
      const m = html.match(/https:\/\/[^"'\s<>]+/);
      if (!m) throw new Error("WorkBuddy sign-in URL not found");
      return { url: m[0].replace(/&amp;/g, "&"), statusUrl: base + "/login/status", accountsUrl: base + "/accounts.json" };
    },
    // Live model availability from the vendored proxy's own ledger
    // (/capacity.json). Used by the router to skip a model that is known to be
    // out on every account before spending a request on it.
    async modelStatus() {
      try {
        const res = await fetch(base + "/capacity.json", { signal: AbortSignal.timeout(4000) });
        if (!res.ok) return null;
        const body = await res.json();
        const rows = Array.isArray(body?.models) ? body.models : [];
        // The capacity route only lists models that are out/blocked or not
        // ready. Merge that with the full model chain so callers know the
        // status of every model, including the ready ones.
        const chain = (PROVIDER_BY_ID.get("workbuddy")?.models || []).map((m) => m.id);
        const byId = new Map(rows.map((m) => [m.id, m]));
        const liveAccounts = (body?.accounts || []).filter((a) => !a.disabled);
        const liveCount = liveAccounts.length;
        const models = chain.map((id) => {
          const m = byId.get(id);
          if (m) return { id, name: m.name || id, free: m.free === true, ready: m.ready || 0, out: m.out || 0, blocked: m.blocked || 0, nextResetAt: m.nextResetAt || 0 };
          // Not listed: not out and not blocked. Count live accounts whose
          // per-account out list does not mention this model.
          const ready = liveAccounts.filter((a) => !(Array.isArray(a.out) ? a.out : []).some((o) => o.model === id)).length;
          return { id, name: id, free: false, ready, out: Math.max(0, liveCount - ready), blocked: 0, nextResetAt: 0 };
        });
        return { models, accounts: liveAccounts.map((a) => ({ id: a.id, label: a.label, credits: a.credits, credit: a.credit, out: a.out || [], cooling: a.cooling })) };
      } catch {
        return null;
      }
    },
    async call(body, options = {}) {
      return calls.run(() => callUnlocked(body, options));
    },
    async withTestAccount(wbId, operation, options = {}) {
      return withTestAccount(wbId, operation, options);
    },
    async markAccountHealthy(accountId) {
      return markAccountHealthy(accountId);
    },
    // Return the configured chain with free/paid labels. Account tests filter
    // this to free models; normal routing keeps the full ordered chain.
    async modelChain() {
      const provider = PROVIDER_BY_ID.get("workbuddy");
      const models = Array.isArray(provider?.models) && provider.models.length
        ? provider.models
        : [{ id: provider?.model || "deepseek-v4.1-flash", free: true }];
      return models.map((m) => (typeof m === "string" ? { id: m, free: false } : m));
    },
    stop() {
      try {
        child?.kill("SIGTERM");
      } catch {}
    },
    restart: start,
  };
}

// ---------------------------------------------------------------------------
// Generic multi-account API-key provider adapter (any entry with kind: "api-key")
// ---------------------------------------------------------------------------

export function sendApiKeyRequest(provider, account, body, { stream = false, signal } = {}) {
  const out = { ...body, model: provider.model };
  if (Number(out.max_tokens) > provider.maxOutput) out.max_tokens = provider.maxOutput;
  delete out.max_completion_tokens;
  delete out.max_output_tokens;
  if (stream) {
    out.stream = true;
    // OpenAI-compatible sites that support it return a final usage frame.
    out.stream_options = { ...(out.stream_options || {}), include_usage: true };
  } else {
    delete out.stream;
    delete out.stream_options;
  }
  const run = async () => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(new Error("upstream timeout after 30s")), 30000);
    timeout.unref?.();
    const onAbort = () => controller.abort(signal?.reason);
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener("abort", onAbort, { once: true });
    }
    const endpoint = /\/chat\/completions$/.test(provider.baseUrl)
      ? provider.baseUrl
      : `${provider.baseUrl.replace(/\/+$/, "")}/chat/completions`;
    let res;
    try {
      res = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          Authorization: "Bearer " + String(account.token || "").trim(),
        },
        body: JSON.stringify(out),
        signal: controller.signal,
      });
    } catch (err) {
      clearTimeout(timeout);
      if (signal) signal.removeEventListener("abort", onAbort);
      if (controller.signal.aborted && !signal?.aborted) {
        const e = new Error(`Connection to ${provider.baseUrl} timed out after 30s`);
        e.status = 0;
        e.stage = "network";
        throw e;
      }
      throw err;
    }
    clearTimeout(timeout);
    if (signal) signal.removeEventListener("abort", onAbort);
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      const parsed = parseErrorBody(text, `${provider.label} HTTP ${res.status}`);
      const err = new Error(parsed.message);
      err.status = res.status;
      if (parsed.code) err.code = parsed.code;
      err.reason = parsed.reason || "";
      err.metadata = parsed.metadata || null;
      err.raw = text.slice(0, 2000);
      err.retryAfter = res.headers.get("retry-after") || "";
      err.headers = res.headers;
      err.rateLimitRemaining = res.headers.get("x-ratelimit-remaining");
      err.rateLimitReset = res.headers.get("x-ratelimit-reset");
      err.stage = "upstream_response";
      err.url = provider.baseUrl;
      throw err;
    }
    return res;
  };
  return run().catch((err) => {
    if (err?.name === "AbortError") throw err;
    if (err?.status) throw err; // Real HTTP status + body from the site: keep it exact.
    const e = new Error(`Connection to ${provider.baseUrl} failed: ${err?.message || err}`);
    e.status = 0;
    e.stage = "network";
    throw e;
  });
}

export function createApiKeyAdapter(provider, { getState, saveState, paceGate }) {
  return {
    id: provider.id,
    async status() {
      const list = getState().accounts?.[provider.id] || [];
      const active = list.filter((a) => a.enabled !== false && a.token && !Number(a.cooldownUntil || 0));
      const ready = active.length > 0;
      let note = "";
      if (!list.length) note = "Add an account or API key";
      else if (!ready) note = "All accounts are cooling or disabled";
      return { ready, auth: list.length > 0, accountCount: list.length, activeCount: active.length, note };
    },
    async call(body, { stream, signal, onFirstByte, onUsage, accountId }) {
      const list = getState().accounts?.[provider.id] || [];
      const account = accountId
        ? list.find((a) => a.id === accountId && a.enabled !== false && a.token)
        : list.find((a) => a.enabled !== false && a.token && !isCooling(a));
      if (!account) {
        const err = new Error("No enabled non-cooling account for this provider");
        err.status = 401;
        throw err;
      }
      const releaseConcurrent = await paceGate.acquire(provider, account.id, signal, 10000);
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
        const res = await sendApiKeyRequest(provider, account, body, { stream, signal });
        // x-ratelimit-remaining is the rolling per-minute request budget,
        // not the token quota. Never mix the two into quotaRemaining.
        if (provider.id !== "sybil") {
          const remaining = res.headers.get("x-ratelimit-remaining") || res.headers.get("x-quota-remaining");
          if (remaining !== null && Number.isFinite(Number(remaining))) {
            account.quotaRemaining = Number(remaining);
          }
        }
        if (!stream) {
          const data = await res.json();
          account.lastError = "";
          account.lastStatus = "ok";
          saveState(getState());
          release();
          return { body: { ...data, model: FIXED_MODEL }, accountId: account.id, retryAfter: "" };
        }
        return {
          stream: true,
          response: res,
          accountId: account.id,
          pipe: async (clientRes) => {
            const { pipeSse } = await import("./utils.js");
            try {
              return await pipeSse(res.body, clientRes, { model: FIXED_MODEL, signal, onFirstByte, onUsage });
            } finally {
              release();
            }
          },
        };
      } catch (err) {
        release();
        throw err;
      }
    },
  };
}
