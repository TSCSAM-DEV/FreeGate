// Persistent local usage accounting. Every harness request that reaches the
// FreeGate API is recorded with the provider/account that actually served it
// and the token counts reported by the upstream response (when available).
// Nothing leaves this machine; the file lives next to state.json.

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PROVIDERS } from "./providers.js";
import { dataDir } from "./state.js";

const HISTORY_LIMIT = 150;

export function usagePath() {
  return join(dataDir(), "usage.json");
}

export function blankStats() {
  return {
    requests: 0,
    successes: 0,
    failures: 0,
    fallbacks: 0,
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    totalMs: 0,
    lastUsedAt: 0,
  };
}

function normalizeStats(raw = {}) {
  const out = blankStats();
  for (const key of Object.keys(out)) {
    const n = Number(raw?.[key]);
    if (Number.isFinite(n) && n >= 0) out[key] = key === "lastUsedAt" ? n : Math.round(n);
  }
  return out;
}

function blankUsage() {
  return {
    version: 1,
    startedAt: Date.now(),
    totals: blankStats(),
    providers: Object.fromEntries(PROVIDERS.map((p) => [p.id, { label: p.label, ...blankStats(), accounts: {} }])),
    history: [],
  };
}

export function normalizeUsage(raw = {}) {
  const base = blankUsage();
  const totals = normalizeStats(raw.totals);
  const providers = {};
  for (const p of PROVIDERS) {
    const saved = raw.providers?.[p.id] || {};
    const accounts = {};
    for (const [id, acc] of Object.entries(saved.accounts || {})) {
      accounts[id] = { label: String(acc?.label || id), ...normalizeStats(acc) };
    }
    providers[p.id] = { label: p.label, ...normalizeStats(saved), accounts };
  }
  const known = new Set(PROVIDERS.map((p) => p.id));
  const history = Array.isArray(raw.history)
    ? raw.history
      .filter((h) => h && typeof h === "object" && (!h.providerId || known.has(String(h.providerId))))
      .map((h) => Array.isArray(h.attempts)
        ? { ...h, attempts: h.attempts.filter((a) => !a || !a.providerId || known.has(String(a.providerId))) }
        : h)
      .slice(-HISTORY_LIMIT)
    : [];
  return {
    version: 1,
    startedAt: Number(raw.startedAt) > 0 ? Number(raw.startedAt) : base.startedAt,
    totals,
    providers,
    history,
  };
}

export function loadUsage() {
  try {
    return normalizeUsage(JSON.parse(readFileSync(usagePath(), "utf8")));
  } catch {
    return blankUsage();
  }
}

export function saveUsage(usage) {
  const dir = dataDir();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = usagePath();
  const tmp = file + ".tmp-" + process.pid;
  writeFileSync(tmp, JSON.stringify(usage), { mode: 0o600 });
  renameSync(tmp, file);
}

// Accept both OpenAI snake_case and Anthropic-style token field names.
export function extractUsage(body) {
  const u = body?.usage && typeof body.usage === "object" ? body.usage : body;
  if (!u || typeof u !== "object") return { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
  const prompt = Number(u.prompt_tokens ?? u.input_tokens ?? u.promptTokens ?? u.inputTokens) || 0;
  const completion = Number(u.completion_tokens ?? u.output_tokens ?? u.completionTokens ?? u.outputTokens) || 0;
  const total = Number(u.total_tokens ?? u.totalTokens) || (prompt + completion);
  return { promptTokens: prompt, completionTokens: completion, totalTokens: total };
}

function add(target, tokens, ms, ok, fallback) {
  target.requests += 1;
  if (ok) target.successes += 1;
  else target.failures += 1;
  if (fallback) target.fallbacks += 1;
  target.promptTokens += tokens.promptTokens;
  target.completionTokens += tokens.completionTokens;
  target.totalTokens += tokens.totalTokens;
  target.totalMs += ms || 0;
  target.lastUsedAt = Date.now();
}

export function createUsageTracker() {
  let usage = loadUsage();
  return {
    snapshot() {
      return usage;
    },
    // One row per incoming harness request, with the winning route and tokens.
    record(entry) {
      const tokens = extractUsage(entry.usage);
      const ms = Math.max(0, Number(entry.ms) || 0);
      const ok = entry.ok !== false;
      const fallback = entry.fallback === true;
      add(usage.totals, tokens, ms, ok, fallback);
      const p = usage.providers[String(entry.providerId || "")];
      if (p) {
        add(p, tokens, ms, ok, fallback);
        if (entry.accountId) {
          const a = p.accounts[entry.accountId] || { label: entry.accountLabel || entry.accountId, ...blankStats() };
          if (entry.accountLabel) a.label = entry.accountLabel;
          add(a, tokens, ms, ok, fallback);
          p.accounts[entry.accountId] = a;
        }
      }
      usage.history.push({
        requestId: String(entry.requestId || ""),
        at: new Date().toISOString(),
        providerId: String(entry.providerId || ""),
        provider: String(entry.provider || ""),
        accountId: String(entry.accountId || ""),
        account: String(entry.account || ""),
        upstreamModel: String(entry.upstreamModel || ""),
        status: Number(entry.status) || (ok ? 200 : 503),
        stream: entry.stream === true,
        fallback,
        ms,
        promptTokens: tokens.promptTokens,
        completionTokens: tokens.completionTokens,
        totalTokens: tokens.totalTokens,
        attempts: Array.isArray(entry.attempts) ? entry.attempts.slice(-12) : [],
      });
      if (usage.history.length > HISTORY_LIMIT) usage.history.splice(0, usage.history.length - HISTORY_LIMIT);
      try { saveUsage(usage); } catch {}
      return usage;
    },
    pruneAccounts(state) {
      let changed = false;
      for (const [pid, p] of Object.entries(usage.providers)) {
        const valid = new Set((state.accounts?.[pid] || []).map((a) => a.id));
        for (const id of Object.keys(p.accounts)) {
          if (!valid.has(id)) { delete p.accounts[id]; changed = true; }
        }
      }
      if (changed) { try { saveUsage(usage); } catch {} }
    },
    reset() {
      usage = blankUsage();
      try { saveUsage(usage); } catch {}
      return usage;
    },
  };
}

// Public snapshot shape for the renderer: provider rows follow mapping-table
// order, with per-account breakdown ready for the Usage table.
export function usageSnapshot(tracker, state) {
  const u = tracker.snapshot();
  const providers = PROVIDERS.map((p) => {
    const s = u.providers[p.id] || { ...blankStats(), accounts: {} };
    const accounts = Object.entries(s.accounts || {}).map(([id, a]) => {
      const live = (state?.accounts?.[p.id] || []).find((x) => x.id === id);
      return { id, label: live?.label || a.label || id, ...normalizeStats(a) };
    }).sort((a, b) => b.requests - a.requests);
    return { id: p.id, label: p.label, ...normalizeStats(s), accounts };
  });
  return {
    totals: normalizeStats(u.totals),
    providers,
    history: u.history.slice().reverse(),
    startedAt: u.startedAt,
  };
}
