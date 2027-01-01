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
    kind: "api-key",
    uiManager: "api-key-multi-account",
    model: "deepseek-ai/DeepSeek-V4.1-Flash-1214",
    baseUrl: "https://api.hub.sybil.com/v1",
    auth: "bearer-user-key",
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
    signup: "Sign in at sybil.com and create an API key at sybil.com/keys, no card",
    site: "https://sybil.com/keys",
    description: "Temporary provider: sign in at sybil.com, create an API key under API keys and paste it into FreeGate. Free until 1 Jan 2027; 12 RPM and 2 concurrent requests per account. Remove after the free window ends.",
  },
  {
    id: "qwenwork",
    label: "QwenWork",
    priority: 5,
    kind: "qwenwork-oauth",
    uiManager: "qwenwork-oauth",
    accountRotation: true,
    model: "deepseek-flash",
    models: [
      { id: "deepseek-flash", free: false },
      { id: "qwen3.8-flash", free: false },
      { id: "glm-5.3", free: false },
      { id: "gpt-6.1-sol", free: false },
    ],
    // Individual QwenWork models exposed through /v1/models and selectable by
    // exact id, display name or alias without changing the default fallback chain.
    modelCatalog: [
      { id: "qwen4-max", name: "Qwen4-Max", format: "anthropic/messages", maxInputTokens: 1000000, maxOutputTokens: 0, vision: true, priceFactor: 1.4, effort: "high", aliases: ["qwen-4-max"] },
      { id: "qwen3.8-max", name: "Qwen3.8-Max", format: "openai/chat-completions", maxInputTokens: 1000000, maxOutputTokens: 0, vision: true, priceFactor: 1.9, effort: "", aliases: ["qwen-3.8-max"] },
      { id: "qwen3.8-flash", name: "Qwen3.8-Flash", format: "openai/chat-completions", maxInputTokens: 1000000, maxOutputTokens: 0, vision: true, priceFactor: 0.1, effort: "low", aliases: ["standard", "qwen-3.8-flash"] },
      { id: "minimax-m4", name: "MiniMax-M4", format: "anthropic/messages", maxInputTokens: 500000, maxOutputTokens: 0, vision: false, priceFactor: 0.72, effort: "low", aliases: ["minimax-m4"] },
      { id: "deepseek-flash", name: "DeepSeek-V4.1-Flash", format: "openai/chat-completions", maxInputTokens: 1000000, maxOutputTokens: 0, vision: false, priceFactor: 0.2, effort: "high", aliases: ["deepseek-flash"] },
      { id: "glm-5.3", name: "GLM-5.3", format: "openai/chat-completions", maxInputTokens: 1000000, maxOutputTokens: 0, vision: false, priceFactor: 1.3, effort: "low", aliases: ["pro"] },
      { id: "glm-5.3-flash", name: "GLM-5.3-Flash", format: "openai/chat-completions", maxInputTokens: 1000000, maxOutputTokens: 0, vision: true, priceFactor: 0.2, effort: "high", aliases: ["glm-5.3-flash"] },
      { id: "kimi-k3.1-pro", name: "Kimi-K3.1-Pro", format: "openai/chat-completions", maxInputTokens: 1000000, maxOutputTokens: 0, vision: true, priceFactor: 2.6, effort: "high", aliases: ["kimi-k3.1"] },
      { id: "minimax-m3.1-flash", name: "MiniMax-M3.1-Flash", format: "anthropic/messages", maxInputTokens: 1000000, maxOutputTokens: 0, vision: true, priceFactor: 0.2, effort: "high", aliases: ["minimax-m3.1"] },
      { id: "gpt-6.1-sol", name: "Flagship", format: "openai/chat-completions", maxInputTokens: 1000000, maxOutputTokens: 0, vision: true, priceFactor: 1, effort: "medium", aliases: ["flagship", "gpt-6.1-sol"] },
    ],
    baseUrl: "https://gateway.qwenwork.ai",
    auth: "browser-oauth",
    context: 1000000,
    maxOutput: 64000,
    streaming: true,
    toolCalling: true,
    cooldownMs: 10 * 60 * 1000,
    cooldownReset: "balance-or-10m",
    quota: "QwenWork account quota / credits",
    ratePerMinute: 120,
    maxConcurrent: 2,
    signup: "Sign in at qwenwork.ai or generate an account in FreeGate",
    site: "https://qwenwork.ai/",
    description: "QwenWork OAuth multi-account provider. Sign in with a QwenWork account or use the built-in account generator, then FreeGate rotates accounts automatically when one is limited.",
  },
].sort((a, b) => a.priority - b.priority);

export const PROVIDER_BY_ID = new Map(PROVIDERS.map((p) => [p.id, p]));

// FreeGate's advertised context/output never change when providers come and go.
export function sharedLimits() {
  return { context: APP_CONTEXT, maxOutput: APP_MAX_OUTPUT };
}
