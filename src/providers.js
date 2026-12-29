// FreeGate provider mapping table.
// Adding or removing a provider in a later release is an edit to this table only.
// Nothing elsewhere in the application hardcodes provider names or their count.

export const FIXED_MODEL = "deepseek-v4.1-flash";

// Global application context ceiling. This belongs to FreeGate as a whole, not
// to any single provider: even if the active provider advertises a larger
// context, FreeGate reports 195000 so a fallback never breaks the harness.
export const APP_CONTEXT = 195000;

// Global application output ceiling (the smallest useful shared ceiling).
export const APP_MAX_OUTPUT = 32000;

export const PROVIDERS = [
  {
    id: "workbuddy",
    label: "WorkBuddy",
    priority: 1,
    kind: "oauth-multi-account",
    uiManager: "oauth-multi-account",
    model: "deepseek-v4.1-flash",
    // Ordered WorkBuddy DeepSeek models: the free daily-allowance model is
    // always tried first; only when it is limited (or unavailable) does the
    // request move to the credit-charging SG model so the model never stops.
    models: [
      { id: "deepseek-v4.1-flash", free: true },
      { id: "deepseek-v4.1-flash-sg", free: false },
    ],
    baseUrl: "https://www.workbuddy.ai/v2/chat/completions",
    auth: "browser-oauth",
    context: 1000000,
    maxOutput: 393216,
    streaming: true,
    toolCalling: true,
    cooldownMs: 5 * 60 * 1000,
    cooldownReset: "quota-reset-or-5m",
    quota: "WorkBuddy plan credits",
    ratePerMinute: 0,
    site: "https://www.workbuddy.ai",
  },
  {
    id: "megaseek",
    label: "MegaSeek",
    priority: 2,
    kind: "api-key-multi-account",
    uiManager: "api-key-multi-account",
    model: "deepseek-v4.1-flash",
    baseUrl: "https://api.megaseek.dev/v1",
    auth: "bearer-user-key",
    context: 200000,
    maxOutput: 64000,
    streaming: true,
    toolCalling: true,
    cooldownMs: 5 * 60 * 1000,
    cooldownReset: "retry-after-or-5m",
    quota: "100M tokens / day",
    ratePerMinute: 10,
    signup: "Email signup, no card",
    site: "https://megaseek.dev",
  },
  {
    id: "100milionseek",
    label: "100milionseek",
    priority: 3,
    kind: "api-key-multi-account",
    uiManager: "api-key-multi-account",
    model: "deepseek-v4.1-flash-free",
    baseUrl: "https://100milionseek.top/v1",
    auth: "bearer-user-key",
    context: 198000,
    maxOutput: 64000,
    streaming: true,
    toolCalling: true,
    cooldownMs: 5 * 60 * 1000,
    cooldownReset: "retry-after-or-5m",
    quota: "100M tokens one-time at signup",
    ratePerMinute: 5,
    signup: "Email signup, no card",
    site: "https://100milionseek.top",
  },
  {
    id: "sybil",
    label: "Sybil",
    priority: 4,
    kind: "oauth-multi-account",
    uiManager: "oauth-token-multi-account",
    model: "deepseek-ai/DeepSeek-V4.1-Flash-1214",
    baseUrl: "https://api.hub.sybil.com/v1/chat/completions",
    auth: "browser-session",
    context: 262144,
    maxOutput: 64000,
    streaming: true,
    toolCalling: true,
    cooldownMs: 60 * 60 * 1000,
    cooldownReset: "sybil-budget-or-1h",
    quota: "Temporary: free until 1 Jan 2027; 5M input tokens / 24h for new accounts (first 3 days)",
    ratePerMinute: 12,
    maxConcurrent: 2,
    inputTokenQuota: 5_000_000,
    inputTokenWindowMs: 24 * 60 * 60 * 1000,
    signup: "Sign in with email or Google at sybil.com, no card",
    site: "https://sybil.com/overview",
    description: "Temporary provider: sign in with email or Google at sybil.com, no card, then import the signed-in browser session; FreeGate uses the same web-chat session instead of an API key. Free until 1 Jan 2027; 12 RPM and 2 concurrent requests per account. Web-chat path does not expose the web-only calculator, run_js or read_url tools. Remove after the free window ends.",
  },
].sort((a, b) => a.priority - b.priority);

export const PROVIDER_BY_ID = new Map(PROVIDERS.map((p) => [p.id, p]));

// FreeGate's advertised context/output never change when providers come and go.
export function sharedLimits() {
  return { context: APP_CONTEXT, maxOutput: APP_MAX_OUTPUT };
}
