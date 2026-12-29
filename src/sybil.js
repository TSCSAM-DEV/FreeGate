// Sybil-specific quota and cooldown rules during its temporary free window.
// Kept out of the generic provider table so removal after 1 Jan 2027 is a
// single-table edit; every other provider stays generic.

export const SYBIL_FREE_INPUT_TOKENS = 5_000_000;
export const SYBIL_WINDOW_MS = 24 * 60 * 60 * 1000;
export const SYBIL_FALLBACK_COOLDOWN_MS = 60 * 60 * 1000;
export const SYBIL_SESSION_ENDPOINT = "https://sybil.com/api/inference/session";
export const SYBIL_ACCOUNT_ENDPOINT = "https://sybil.com/api/account/me";
export const SYBIL_HUB_ENDPOINT = "https://api.hub.sybil.com/hub/chat/completions";
export const SYBIL_MODEL = "deepseek-ai/DeepSeek-V4.1-Flash-1214";
export const SYBIL_COOKIE_NAME = "__Host-sybilx-session";

// Upstream message example:
// "New free accounts (first 3 days) can use 5M input tokens per 24 hours.
//  The budget frees up from 2026-12-29 18:29 UTC."
export function sybilCooldownUntil(text, now = Date.now()) {
  const m = String(text || "").match(/(?:budget frees up from|free API access for this new account starts at)\s+(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}(?::\d{2})?)\s*UTC/i);
  if (!m) return 0;
  const iso = m[1].replace(" ", "T") + (m[1].includes(":") && m[1].split(":").length === 3 ? "Z" : ":00Z");
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) && parsed > now ? parsed : 0;
}

// Rolling 24-hour input-token counter for one Sybil account.
// Exported helper operates on the account's own ledger so it can be tested
// directly and persisted in state.json alongside the account.
export function recordSybilInputTokens(account, tokens, now = Date.now()) {
  const n = Number(tokens);
  if (!Number.isFinite(n) || n <= 0) return null;
  const windowMs = SYBIL_WINDOW_MS;
  const until = now - windowMs;
  const entries = (Array.isArray(account.inputTokenWindow) ? account.inputTokenWindow : [])
    .filter((e) => e && Number(e.at) > until && Number.isFinite(Number(e.tokens)));
  entries.push({ at: now, tokens: n });
  account.inputTokenWindow = entries;
  const used = entries.reduce((sum, e) => sum + Number(e.tokens), 0);
  const remaining = Math.max(0, SYBIL_FREE_INPUT_TOKENS - used);
  account.quotaRemaining = remaining;
  if (remaining <= 0 && !account.localQuotaUntil) {
    const oldest = Math.min(...entries.map((e) => Number(e.at)));
    account.localQuotaUntil = oldest + windowMs;
    account.localQuotaExhausted = true;
  }
  return remaining;
}

export function sybilInputUsed(account, now = Date.now()) {
  const until = now - SYBIL_WINDOW_MS;
  const entries = (Array.isArray(account?.inputTokenWindow) ? account.inputTokenWindow : [])
    .filter((e) => e && Number(e.at) > until && Number.isFinite(Number(e.tokens)));
  return entries.reduce((sum, e) => sum + Number(e.tokens), 0);
}

export function inputTokensOf(usage) {
  if (!usage || typeof usage !== "object") return 0;
  return Number(usage.prompt_tokens ?? usage.input_tokens ?? usage.promptTokens ?? usage.inputTokens) || 0;
}

// Translate a FreeGate OpenAI-compatible chat request into the Sybil Hub web
// request format captured from sybil.com/chat. No web-only system prompt or
// web tools are injected.
export function toSybilWebBody(body, fixedModel = SYBIL_MODEL) {
  const out = { ...body, model: fixedModel };
  delete out.max_completion_tokens;
  delete out.max_output_tokens;
  return out;
}

// Translate a Sybil Hub SSE frame into an OpenAI-compatible SSE frame.
// Keeps reasoning_content and tool_calls when the web path exposes them.
export function translateSybilWebFrame(frame, fixedModel) {
  if (!frame || typeof frame !== "object") return frame;
  const out = { ...frame, model: fixedModel };
  if (Array.isArray(out.choices)) {
    out.choices = out.choices.map((choice) => {
      if (!choice || typeof choice !== "object") return choice;
      const copy = { ...choice };
      if (copy.delta && typeof copy.delta === "object") {
        copy.delta = { ...copy.delta };
        delete copy.delta.model;
      }
      if (copy.message && typeof copy.message === "object") {
        copy.message = { ...copy.message };
        delete copy.message.model;
      }
      return copy;
    });
  }
  return out;
}

