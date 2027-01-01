// Precise upstream error classification and unlock-time parsing.
// A false "rate-limited" mark breaks automatic account/provider failover, so
// every state-changing path uses this one classifier and logs its decision.

const UNLOCK_PATTERNS = [
  /budget frees up from\s+(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}(?::\d{2})?)\s*UTC/i,
  /free API access for this new account starts at\s+(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}(?::\d{2})?)\s*UTC/i,
  /(?:starts|unlocks|resets|available|retry after|until)\s+(?:at\s+)?(\d{4}-\d{2}-\d{2}[T\s]\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|UTC|[+-]\d{2}:?\d{2})?)/i,
];

const RELATIVE_PATTERNS = [
  /(?:retry in|reset in|try again in|after)\s*(\d+(?:\.\d+)?)\s*(s|sec|second|m|min|minute|h|hour)?/i,
];

export function parseUnlockTime(text, headers = null, now = Date.now()) {
  const body = String(text || "");
  for (const re of UNLOCK_PATTERNS) {
    const m = body.match(re);
    if (!m) continue;
    let raw = m[1].replace(" ", "T");
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(raw)) raw += ":00";
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(raw)) raw += "Z";
    else if (/UTC$/i.test(m[1])) raw = raw.replace(/UTC$/i, "") + "Z";
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed)) return parsed > now ? parsed : now;
  }
  const ra = headers?.get?.("retry-after");
  if (ra) {
    const n = Number(ra);
    if (Number.isFinite(n) && n > 0) return now + n * 1000;
    const date = Date.parse(ra);
    if (Number.isFinite(date)) return Math.max(now, date);
  }
  for (const re of RELATIVE_PATTERNS) {
    const m = body.match(re);
    if (!m) continue;
    const n = Number(m[1]);
    const unit = (m[2] || "s").toLowerCase();
    const mult = unit.startsWith("h") ? 3600000 : unit.startsWith("m") ? 60000 : 1000;
    if (Number.isFinite(n) && n > 0) return now + n * mult;
  }
  return 0;
}

// Categories:
// rate_limited         genuine 429 quota/rate limit
// new_account_hold     429/403 with a future activation/unlock time
// needs_relogin        web-session expired or rejected
// auth_error           401/403 invalid or missing credential
// config_error         400/404 model not found or bad request
// transient            5xx, 408, network timeout, overloaded
export function classifyError(err, { provider = null, sessionProvider = false } = {}) {
  const status = Number(err?.status) || 0;
  const text = String(err?.message || err || "");
  const lower = text.toLowerCase();
  const metadataReason = String(err?.metadata?.reason || err?.reason || "").toLowerCase();
  const code = String(err?.code || "").toLowerCase();
  const numericCode = Number(err?.code) || 0;
  const headers = err?.headers || null;
  let unlockAt = parseUnlockTime(text, headers);
  // Sybil's x-ratelimit-reset is a 60s request-window reset (ms epoch), not
  // the 24h token budget: use it only for short RPM 429s with no body unlock.
  if (!unlockAt && headers?.get?.("x-ratelimit-reset")) {
    const reset = Number(headers.get("x-ratelimit-reset"));
    if (Number.isFinite(reset) && reset > Date.now() && reset < Date.now() + 120000) {
      unlockAt = reset;
    }
  }

  // WorkBuddy service restriction (403 code 11140). It is account-level, not
  // a bad credential, and signing in again does not lift it.
  if (numericCode === 11140 || /code 11140|restricted due to unusual activity/i.test(text)) {
    return {
      kind: "restricted",
      status: status || 403,
      unlockAt: 0,
      reason: "Restricted by service",
      message: text,
      cooldownMs: 30 * 60 * 1000,
    };
  }
  const isHold = /free_tier_new_account_hold|new.account.hold|free api access for this new account starts at|not yet activated/i.test(lower + " " + metadataReason + " " + code);
  if (isHold && (status === 429 || status === 403)) {
    return { kind: "new_account_hold", status, unlockAt, reason: "API hold" + (unlockAt ? " until " + formatUntil(unlockAt) : ""), message: text, cooldownMs: 0 };
  }
  const insufficientCredits = code === "balance_insufficient"
    || /balance_insufficient|insufficient[_ ]balance|insufficient[_ ]quota|quota[_ ]exceeded/.test(lower + " " + metadataReason + " " + code);
  if (insufficientCredits) {
    return {
      kind: "rate_limited",
      status: status || 429,
      unlockAt: 0,
      reason: "Insufficient credits",
      message: text,
      cooldownMs: 60 * 60 * 1000,
    };
  }
  const isOAuth = sessionProvider;
  const sessionExpired = /session ended|sign in again|signed.out|session expired|needs re-login|sign in to continue|invalid_refresh_token|invalid_grant|refresh token is invalid/i.test(lower + " " + code)
    || (isOAuth && status === 401);
  if (sessionExpired && !/invalid api key|invalid_api_key|invalid credential|provide a valid/i.test(lower)) {
    return { kind: "needs_relogin", status: status || 401, unlockAt: 0, reason: "Needs re-login", message: text, cooldownMs: 0 };
  }
  if (status === 401 || status === 403 || /invalid api key|unauthorized|authentication failed|billing_hold/i.test(lower)) {
    return { kind: "auth_error", status, unlockAt, reason: status === 403 && /billing_hold/i.test(lower) ? "Billing hold" : "Invalid credentials", message: text, cooldownMs: 0 };
  }
  if (status === 400 || status === 404 || status === 405 || status === 413 || /model not found|does not exist|invalid request|context window/i.test(lower)) {
    return { kind: "config_error", status, unlockAt: 0, reason: "Configuration error", message: text, cooldownMs: 0 };
  }
  // A local pace-gate timeout is not an upstream quota rejection: do not put
  // the account into a 1-hour cooldown for it, or failover runs out of healthy
  // accounts while the real upstream is still available.
  if (err?.stage === "pace_gate") {
    return { kind: "transient", status, unlockAt: 0, reason: "Busy local queue", message: text, cooldownMs: 0 };
  }
  if (status === 429 || /quota|rate.?limit|too many requests|insufficient|exhausted|request.?limit|per.?minute|free.?usage.?limit|daily.?limit|free_tier_daily_tokens|free_tier_rate_limit|free_tier_concurrency|free_tier_capacity_new_accounts|余额不足|配额|限流/i.test(lower + " " + metadataReason)) {
    const daily = /free_tier_daily_tokens|daily|5m input tokens|budget frees up|network share/i.test(lower + " " + metadataReason);
    const capacity = /free_tier_capacity_new_accounts/i.test(lower + " " + metadataReason);
    return {
      kind: "rate_limited",
      status: status || 429,
      unlockAt,
      reason: capacity
        ? "Free capacity" + (unlockAt ? " until " + formatUntil(unlockAt) : "")
        : daily ? "Daily quota" + (unlockAt ? " until " + formatUntil(unlockAt) : "") : "Rate-limited" + (unlockAt ? " until " + formatUntil(unlockAt) : ""),
      message: text,
      cooldownMs: unlockAt ? 0 : 60 * 60 * 1000,
    };
  }
  if (status >= 500 || status === 408 || !status || /timeout|timed out|network|connect|offline|overloaded|unavailable|no serving path/i.test(lower)) {
    return { kind: "transient", status, unlockAt, reason: "Transient upstream error", message: text, cooldownMs: 30 * 1000 };
  }
  return { kind: "transient", status, unlockAt, reason: "Upstream error", message: text, cooldownMs: 30 * 1000 };
}

export function formatUntil(ms) {
  if (!ms) return "";
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function reasonLabel(result) {
  if (!result) return "—";
  if (typeof result === "object" && result.needsRelogin && !result.kind) return "Needs re-login";
  switch (result.kind) {
    case "new_account_hold": return result.unlockAt ? `API hold until ${formatUntil(result.unlockAt)}` : "API hold";
    case "rate_limited": {
      if (!result.unlockAt) return result.reason;
      const label = /Free capacity/i.test(result.reason) ? "Free capacity" : /Daily/i.test(result.reason) ? "Daily quota" : "Rate-limited";
      return `${label} until ${formatUntil(result.unlockAt)}`;
    }
    case "needs_relogin": return "Needs re-login";
    case "restricted": return "Restricted by service";
    case "auth_error": return result.reason || "Invalid credentials";
    case "config_error": return "Configuration error";
    default: return `Transient (${result.status || "network"})`;
  }
}

// Apply a classified error to one account. Only genuine upstream limits or a
// locally verified quota exhaustion may mark an account rate-limited.
export function applyErrorToAccount(account, result, now = Date.now()) {
  account.failures = (account.failures || 0) + 1;
  account.lastStatus = "error";
  account.lastError = String(result.message || result.reason || "").slice(0, 400);
  account.errorKind = result.kind;
  account.errorReason = reasonLabel(result);
if (result.kind === "rate_limited" || result.kind === "new_account_hold" || result.kind === "restricted") {
    account.cooldownUntil = result.unlockAt || now + (result.cooldownMs ?? 60 * 60 * 1000);
  } else if (result.kind === "needs_relogin") {
    account.needsRelogin = true;
    account.cooldownUntil = 0;
  } else if (result.kind === "auth_error") {
    account.cooldownUntil = 0;
  } else if (result.kind === "transient") {
    account.cooldownUntil = result.cooldownMs === 0 ? 0 : now + (result.cooldownMs || 30 * 1000);
  } else {
    account.cooldownUntil = 0;
  }
  return account;
}

export function clearAccountError(account) {
  account.lastStatus = "ok";
  account.lastError = "";
  account.errorKind = "";
  account.errorReason = "";
  account.cooldownUntil = 0;
  account.needsRelogin = false;
  return account;
}
