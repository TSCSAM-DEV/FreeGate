// QwenWork provider protocol: device-code OAuth, account tokens, desktop model
// sessions, quota/catalog reads, and OpenAI/Anthropic chat translation.
// Implemented from the public client protocol so FreeGate can talk to
// gateway.qwenwork.ai without depending on any third-party source code.

import { createHash, randomBytes, randomUUID } from "node:crypto";
import { FIXED_MODEL, PROVIDER_BY_ID } from "./providers.js";
import { pipeSse, rewriteModelFields } from "./utils.js";

export const QWEN_GATEWAY = "https://gateway.qwenwork.ai";
export const QWEN_SITE = "https://qwenwork.ai/";
export const QWEN_DEFAULT_MODEL = "deepseek-flash";

export const QWEN_CLIENT = {
  client_id: "cc65e5fc-05bd-4f5d-a4e8-0df19aa3d75a",
  redirect_uri: "qwenwork://",
};

export const QWEN_CLIENT_HEADERS = {
  "x-qwenwork-version": "2.5.1",
  "x-qwenwork-release-version": "2.5.1-26120807",
  "x-qwenwork-build": "26120807",
  "x-qwenwork-platform": "win32",
  "x-qwenwork-arch": "x64",
  "x-qwenwork-channel": "stable",
  "x-qwenwork-app-mode": "general",
  "user-agent": "qwenwork/2.5.1",
};

const MAAS_USER_AGENT = "ai-sdk/provider-utils/4.0.33 runtime/node.js/v22.14.0";
const ANTHROPIC_VERSION = "2023-06-01";

const QWEN_PROVIDER_CATALOG = Array.isArray(PROVIDER_BY_ID.get("qwenwork")?.modelCatalog)
  ? PROVIDER_BY_ID.get("qwenwork").modelCatalog
  : [];

export const QWEN_FALLBACK_MODELS = QWEN_PROVIDER_CATALOG.map((m) => ({
  key: m.id,
  name: m.name,
  format: m.format,
  maxInputTokens: m.maxInputTokens,
  maxOutputTokens: m.maxOutputTokens || 0,
  isVl: m.vision === true,
  priceFactor: m.priceFactor,
  effort: m.effort || "",
}));

export const QWEN_ALIASES = {
  flash: "qwen3.8-flash",
  standard: "qwen3.8-flash",
  pro: "glm-5.3",
  flagship: "gpt-6.1-sol",
  "deepseek-v4.1-flash": "deepseek-flash",
  "qwen-3.8-flash": "qwen3.8-flash",
  "qwen-3.8-max": "qwen3.8-max",
  "qwen-4-max": "qwen4-max",
  "minimax-m3.1": "minimax-m3.1-flash",
  "kimi-k3.1": "kimi-k3.1-pro",
};

export function qwenModelId(requested) {
  const raw = String(requested || "").trim();
  if (!raw) return QWEN_DEFAULT_MODEL;
  const key = raw.toLowerCase();
  if (QWEN_FALLBACK_MODELS.some((m) => m.key === key)) return key;
  return QWEN_ALIASES[key] || raw;
}

export function defaultQwenFormat(id) {
  const found = QWEN_FALLBACK_MODELS.find((m) => m.key === id);
  if (found) return found.format;
  return /^(minimax-|qwen4-max$)/.test(id) ? "anthropic/messages" : "openai/chat-completions";
}

export function parseQwenCatalog(payload) {
  if (!Array.isArray(payload?.catalog)) {
    const e = new Error("QwenWork catalog unavailable");
    e.status = 502;
    throw e;
  }
  const byId = new Map();
  for (const entry of payload.catalog) {
    const id = typeof entry?.key === "string" ? entry.key : "";
    if (!entry || entry.enable === false || !id || id.length >= 200 || /\s/.test(id)) continue;
    if (byId.has(id) && !entry.frontier) continue;
    const fallback = QWEN_FALLBACK_MODELS.find((m) => m.key === id);
    const format = entry.format || defaultQwenFormat(id);
    if (!["openai/chat-completions", "anthropic/messages"].includes(format)) continue;
    const display = entry.i18n?.display_name?.en;
    const name = typeof display === "string" && display ? display : (fallback?.name || id);
    const maxInput = Number(entry.max_input_tokens) || fallback?.maxInputTokens || 0;
    const maxOutput = Number(entry.max_output_tokens) || fallback?.maxOutputTokens || 0;
    const effort = entry.model_params?.reasoning_effort ?? entry.thinking_config?.effort ?? fallback?.effort ?? "";
    const isVl = entry.is_vl ?? fallback?.isVl ?? false;
    byId.set(id, {
      id,
      name,
      format,
      maxInputTokens: maxInput,
      maxOutputTokens: maxOutput,
      supportsTools: entry.supports_tools !== false,
      reasoning: entry.is_reasoning !== false,
      vision: isVl === true,
      effort: typeof effort === "string" ? effort : "",
      toggle: entry.supports_thinking_toggle ?? ["glm-5.3", "glm-5.3-flash"].includes(id),
      priceFactor: typeof entry.price_factor === "number" ? entry.price_factor : null,
    });
  }
  if (!byId.size) {
    const e = new Error("QwenWork returned no supported models; check the account plan");
    e.status = 502;
    throw e;
  }
  return [...byId.values()];
}

function fallbackCatalog() {
  return QWEN_FALLBACK_MODELS.map((m) => ({ ...m }));
}

export function qwenModelsFromObject(catalog, fallback = false) {
  return (fallback ? fallbackCatalog() : catalog).map((m) => ({ ...m }));
}

function str(v) {
  return typeof v === "string" ? v.trim() : "";
}

function expiresAtMs(value, ttlMs) {
  const numeric = typeof value === "number" ? value : Date.parse(str(value));
  if (Number.isFinite(numeric) && numeric > 0) return numeric < 1e12 ? numeric * 1000 : numeric;
  return Date.now() + ttlMs;
}

function jwtClaims(token) {
  try {
    const part = String(token || "").split(".")[1];
    if (!part) return {};
    return JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
  } catch {
    return {};
  }
}

export function qwenIdentity(data) {
  const token = str(data?.device_token) || str(data?.token);
  if (!token) {
    const e = new Error("QwenWork did not issue an account token");
    e.status = 502;
    throw e;
  }
  const claims = jwtClaims(token);
  const refreshToken = str(data?.refresh_token);
  const expiresAt = expiresAtMs(data?.expires_at ?? claims?.exp, (Number(data?.expires_in) || 604800) * 1000);
  const uid = str(data?.user_id) || str(claims?.user_id) || str(claims?.sub);
  const email = str(claims?.email);
  const name = str(data?.user_name) || str(claims?.username) || email;
  return { token, refreshToken, expiresAt, uid, name, email };
}

function abortTimeout(timeoutMs, signal) {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error("request timed out"));
  }, timeoutMs);
  timer.unref?.();
  const onAbort = () => controller.abort(signal.reason);
  if (signal) {
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  }
  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    clear: () => {
      clearTimeout(timer);
      if (signal) signal.removeEventListener("abort", onAbort);
    },
  };
}

function parseHttpError(status, text, headers) {
  let detail = {};
  try { detail = JSON.parse(text); } catch {}
  const upstream = detail?.upstreamError && typeof detail.upstreamError === "object" ? detail.upstreamError : null;
  const nested = detail?.error && typeof detail.error === "object" ? detail.error : null;
  const code = detail?.errorCode ?? nested?.code ?? upstream?.code ?? detail?.code ?? "";
  const message = detail?.errorMessage
    || nested?.message
    || upstream?.message
    || (typeof detail?.error === "string" ? detail.error : "")
    || detail?.message
    || text.slice(0, 400)
    || `QwenWork HTTP ${status}`;
  const err = new Error(String(message));
  err.status = Number(detail?.upstreamStatus) || status;
  if (code) err.code = code;
  err.reason = String(nested?.type || upstream?.code || detail?.type || "");
  err.metadata = detail && typeof detail === "object" ? detail : null;
  err.raw = String(text || "").slice(0, 4000);
  err.headers = headers || null;
  err.stage = "upstream_response";
  return err;
}

async function qwenRequest(path, opts = {}) {
  const {
    fetchImpl = globalThis.fetch,
    gatewayBase = QWEN_GATEWAY,
    token = "",
    method = opts.body ? "POST" : "GET",
    body,
    headers = {},
    timeoutMs = 20000,
    signal,
    pollTolerant = false,
  } = opts;
  const controller = abortTimeout(timeoutMs, signal);
  let res;
  try {
    res = await fetchImpl(gatewayBase.replace(/\/+$/, "") + path, {
      method,
      redirect: "error",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        ...QWEN_CLIENT_HEADERS,
        ...(token ? { authorization: "Bearer " + token } : {}),
        ...headers,
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: controller.signal,
    });
  } catch (err) {
    controller.clear();
    if (signal?.aborted) throw err;
    const e = new Error(controller.didTimeout() ? "QwenWork request timed out" : `Cannot reach QwenWork: ${err?.message || err}`);
    e.status = 502;
    e.stage = "network";
    throw e;
  }
  controller.clear();
  if (!res.ok) {
    if (pollTolerant && [404, 502, 503, 504].includes(res.status)) {
      try { await res.body?.cancel?.(); } catch {}
      return {};
    }
    const text = await res.text().catch(() => "");
    throw parseHttpError(res.status, text, res.headers);
  }
  const text = await res.text().catch(() => "");
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    const e = new Error("QwenWork returned an invalid JSON response");
    e.status = 502;
    e.stage = "upstream_response";
    throw e;
  }
}

// ---------------------------------------------------------------------------
// OAuth device login (PKCE)
// ---------------------------------------------------------------------------

const pendingLogins = new Map();

export function startQwenLogin({ timeoutMs = 5 * 60 * 1000, gatewayBase = QWEN_GATEWAY, fetchImpl } = {}) {
  const verifier = randomBytes(48).toString("base64url");
  const nonce = randomUUID();
  const state = randomUUID();
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const callback = gatewayBase.replace(/\/+$/, "") + "/device/selectAccounts?" + new URLSearchParams({
    ...QWEN_CLIENT,
    challenge,
    challenge_method: "S256",
    nonce,
    machine_id: randomUUID(),
  }).toString();
  const url = gatewayBase.replace(/\/+$/, "") + "/users/sign-in?" + new URLSearchParams({
    biz_variant: "qoderwork",
    oauth_callback: callback,
  }).toString();
  const expiresAt = Date.now() + timeoutMs;
  const pending = { state, nonce, verifier, expiresAt, busy: false, gatewayBase, fetchImpl };
  pendingLogins.set(state, pending);
  const timer = setTimeout(() => {
    if (pendingLogins.get(state) === pending) pendingLogins.delete(state);
  }, timeoutMs);
  timer.unref?.();
  return { state, url, expiresAt, timeoutMs };
}

export async function pollQwenLogin(state, { fetchImpl } = {}) {
  const pending = pendingLogins.get(String(state || ""));
  if (!pending || pending.expiresAt <= Date.now()) {
    if (pending) pendingLogins.delete(pending.state);
    const e = new Error("Login expired. Start again.");
    e.status = 400;
    throw e;
  }
  if (pending.busy) return { done: false };
  pending.busy = true;
  try {
    const data = await qwenRequest(
      "/api/v1/deviceToken/poll?" + new URLSearchParams({
        nonce: pending.nonce,
        verifier: pending.verifier,
        challenge_method: "S256",
      }).toString(),
      { gatewayBase: pending.gatewayBase, fetchImpl: fetchImpl || pending.fetchImpl, pollTolerant: true },
    );
    if (pendingLogins.get(pending.state) !== pending) {
      const e = new Error("Login cancelled");
      e.status = 400;
      throw e;
    }
    if (!data.token && !data.device_token) return { done: false };
    const login = qwenIdentity(data);
    if (!login.uid || !/^[a-zA-Z0-9._:@+-]{1,200}$/.test(login.uid)) {
      const e = new Error("QwenWork login did not include an account identity");
      e.status = 502;
      throw e;
    }
    pendingLogins.delete(pending.state);
    return { done: true, login };
  } finally {
    pending.busy = false;
  }
}

export function cancelQwenLogin(state) {
  if (state) pendingLogins.delete(String(state));
  else pendingLogins.clear();
}

// ---------------------------------------------------------------------------
// Account tokens, quota, balance, catalog, and desktop model sessions
// ---------------------------------------------------------------------------

const renewing = new WeakMap();
const minting = new WeakMap();

export async function ensureQwenToken(account, opts = {}) {
  const now = Date.now();
  const exp = account.tokenExpires;
  if (account.token && (exp == null || Number(exp) > now + 60000)) return account.token;
  const flight = renewing.get(account);
  if (flight) {
    await flight;
    return account.token;
  }
  const task = (async () => {
    if (!account.refreshToken) {
      const e = new Error("QwenWork sign-in required");
      e.status = 401;
      account.needsRelogin = true;
      opts.save?.();
      throw e;
    }
    try {
      const data = await qwenRequest("/api/v1/deviceToken/refresh", {
        ...opts,
        method: "POST",
        body: { ...QWEN_CLIENT, target: "c", refresh_token: account.refreshToken },
      });
      const next = qwenIdentity(data);
      if (next.uid && account.uid && next.uid !== account.uid) {
        const e = new Error("QwenWork account changed; sign in again");
        e.status = 401;
        throw e;
      }
      account.token = next.token;
      if (next.refreshToken) account.refreshToken = next.refreshToken;
      account.tokenExpires = next.expiresAt;
      if (next.uid) account.uid = next.uid;
      if (next.name) account.name = next.name;
      if (next.email) account.email = next.email;
      account.needsRelogin = false;
      opts.save?.();
    } catch (err) {
      if ([400, 401, 403].includes(Number(err?.status))) {
        account.needsRelogin = true;
        opts.save?.();
      }
      throw err;
    }
  })().finally(() => renewing.delete(account));
  renewing.set(account, task);
  await task;
  return account.token;
}

async function authorizedRead(account, path, opts = {}) {
  await ensureQwenToken(account, opts);
  try {
    return await qwenRequest(path, { ...opts, token: account.token, headers: { ...(opts.headers || {}) } });
  } catch (err) {
    if (Number(err?.status) !== 401) throw err;
    account.tokenExpires = 0;
    account.session = null;
    await ensureQwenToken(account, opts);
    return qwenRequest(path, { ...opts, token: account.token, headers: { ...(opts.headers || {}) } });
  }
}

export async function fetchQwenQuota(account, opts = {}) {
  const payload = await authorizedRead(account, "/api/v1/adapter/user/account-context?include=user,plan,quota", {
    ...opts,
  });
  const data = payload?.data ?? payload;
  const plan = str(data?.plan?.name);
  const quota = data?.quota || {};
  const rawRemaining = quota.remaining ?? quota.available ?? (quota.exceeded === true ? 0 : null);
  const remaining = rawRemaining != null && Number.isFinite(Number(rawRemaining)) ? Number(rawRemaining) : null;
  const total = quota.total != null && Number.isFinite(Number(quota.total)) ? Number(quota.total) : null;
  account.plan = plan;
  account.quotaRemaining = remaining;
  account.quotaTotal = total;
  account.exceeded = quota.exceeded === true || (remaining != null && remaining <= 0);
  account.lastQuotaCheck = Date.now();
  opts.save?.();
  return { plan, remaining, total, exceeded: account.exceeded };
}

export async function fetchQwenBalance(account, opts = {}) {
  const payload = await authorizedRead(account, "/api/v1/adapter/user/balance", {
    ...opts,
  });
  const data = payload?.data ?? payload;
  const balance = {};
  for (const key of ["balance", "available", "remaining", "credits", "total", "used"]) {
    if (typeof data?.[key] === "number" && Number.isFinite(data[key])) balance[key] = data[key];
  }
  account.balance = balance;
  account.lastBalanceCheck = Date.now();
  opts.save?.();
  return balance;
}

export async function fetchQwenCatalog(account, opts = {}) {
  const payload = await authorizedRead(account, "/api/desktop/chat-modes", {
    ...opts,
  });
  const catalog = parseQwenCatalog(payload);
  account.catalog = catalog;
  account.formats = Object.fromEntries(catalog.map((m) => [m.id, m.format]));
  account.catalogChecked = Date.now();
  opts.save?.();
  return catalog;
}

export async function refreshQwenAccount(account, opts = {}) {
  const out = { quota: null, balance: null, catalog: null, errors: [] };
  try { out.quota = await fetchQwenQuota(account, opts); } catch (e) { out.errors.push(e?.message || String(e)); }
  try { out.catalog = await fetchQwenCatalog(account, opts); } catch (e) { out.errors.push(e?.message || String(e)); }
  try { out.balance = await fetchQwenBalance(account, opts); } catch (e) { out.errors.push(e?.message || String(e)); }
  return out;
}

export function safeQwenBase(raw, { allowInsecureLocal = false } = {}) {
  let u;
  try { u = new URL(raw); } catch { return ""; }
  if (u.username || u.password || u.search || u.hash) return "";
  if (u.pathname !== "/") return "";
  if (allowInsecureLocal) {
    const local = u.hostname === "127.0.0.1" || u.hostname === "localhost" || u.hostname === "[::1]";
    if (u.protocol === "http:" && local) return u.origin;
  }
  if (u.protocol !== "https:" || !/^api\d*\.qwenwork\.ai$/.test(u.hostname) || u.port) return "";
  return u.origin;
}

export async function ensureQwenSession(account, opts = {}) {
  const previous = minting.get(account);
  if (previous) return previous;
  const task = (async () => {
    const old = account.session;
    const oldBase = old?.base ? safeQwenBase(old.base, opts) : "";
    if (old && oldBase) {
      if (Number(old.expiresAt || 0) > Date.now() + 60000) return { ...old, base: oldBase };
      try {
        const res = await fetchWithTimeout(oldBase + "/v1/access-tokens/exchange", {
          method: "POST",
          redirect: "error",
          headers: buildQwenApiHeaders(old.access, old.id, false, "application/json"),
          body: JSON.stringify({ ttl_ms: 7200000 }),
          timeoutMs: 15000,
          signal: opts.signal,
          fetchImpl: opts.fetchImpl,
        });
        if (res.ok) {
          const data = await res.json().catch(() => ({}));
          if (str(data.access_token)) {
            account.session = {
              ...old,
              base: oldBase,
              access: str(data.access_token),
              expiresAt: expiresAtMs(data.expires_at_ms ?? data.expires_at, 7200000),
            };
            opts.save?.();
            return account.session;
          }
        } else {
          try { await res.body?.cancel?.(); } catch {}
        }
      } catch {}
    }
    const sessionId = old?.id || randomUUID();
    await ensureQwenToken(account, opts);
    const mint = () => qwenRequest("/api/desktop-sessions", {
      ...opts,
      method: "POST",
      token: account.token,
      body: { session_id: sessionId },
    });
    let data;
    try {
      data = await mint();
    } catch (err) {
      if (Number(err?.status) !== 401) throw err;
      account.tokenExpires = 0;
      await ensureQwenToken(account, opts);
      data = await mint();
    }
    const access = str(data.access_token);
    if (!access) {
      const e = new Error("QwenWork did not issue a model session");
      e.status = 502;
      throw e;
    }
    const base = safeQwenBase(data.base_url || "https://api1.qwenwork.ai", opts);
    if (!base) {
      const e = new Error("QwenWork returned an unexpected model endpoint");
      e.status = 502;
      throw e;
    }
    account.session = {
      id: str(data.session_id) || sessionId,
      access,
      base,
      expiresAt: expiresAtMs(data.expires_at_ms, Number(data.ttl_ms) || 7200000),
    };
    opts.save?.();
    return account.session;
  })().finally(() => minting.delete(account));
  minting.set(account, task);
  return task;
}

async function fetchWithTimeout(url, opts = {}) {
  const { timeoutMs = 20000, signal, fetchImpl = globalThis.fetch, ...init } = opts;
  const controller = abortTimeout(timeoutMs, signal);
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal });
  } finally {
    controller.clear();
  }
}

// ---------------------------------------------------------------------------
// Request translation and streaming
// ---------------------------------------------------------------------------

export function buildQwenApiHeaders(access, sessionId, messages, accept = "text/event-stream") {
  return {
    authorization: "Bearer " + access,
    "content-type": "application/json",
    accept,
    "user-agent": MAAS_USER_AGENT,
    "x-session-id": sessionId,
    ...(messages ? {
      "x-api-key": access,
      "anthropic-version": ANTHROPIC_VERSION,
    } : {}),
  };
}

function contentBlocks(content) {
  if (typeof content === "string") return content ? [{ type: "text", text: content }] : [];
  if (!Array.isArray(content)) return [];
  return content.map((block) => {
    if (typeof block === "string") return { type: "text", text: block };
    if (block?.type === "text" || block?.type === "input_text") return { type: "text", text: String(block.text ?? "") };
    if (block?.type === "image_url") {
      const url = block.image_url?.url ?? block.image_url;
      if (typeof url === "string") {
        const data = /^data:(image\/[\w.+-]+);base64,(.+)$/.exec(url);
        if (data) return { type: "image", source: { type: "base64", media_type: data[1], data: data[2] } };
        if (/^https?:\/\//.test(url)) return { type: "image", source: { type: "url", url } };
      }
    }
    const e = new Error("Unsupported content block for QwenWork Messages");
    e.status = 400;
    throw e;
  });
}

export function buildQwenMessagesRequest(chat, model, maxOutput = 0) {
  const messages = [];
  const system = [];
  for (const m of chat.messages || []) {
    let content = contentBlocks(m.content);
    if (["system", "developer"].includes(m.role)) {
      system.push(...content);
      continue;
    }
    const role = m.role === "assistant" ? "assistant" : "user";
    if (m.role === "tool") {
      content = [{
        type: "tool_result",
        tool_use_id: m.tool_call_id,
        content: content.length ? content : [{ type: "text", text: "" }],
      }];
    }
    for (const call of m.tool_calls || []) {
      let input;
      try {
        const raw = call.function?.arguments;
        input = typeof raw === "string" ? JSON.parse(raw || "{}") : (raw ?? {});
        if (!input || typeof input !== "object" || Array.isArray(input)) input = { value: input };
      } catch {
        const e = new Error("Invalid tool arguments");
        e.status = 400;
        throw e;
      }
      content.push({ type: "tool_use", id: call.id, name: call.function?.name, input });
    }
    if (!content.length) content = [{ type: "text", text: "" }];
    const last = messages[messages.length - 1];
    if (last && last.role === role) last.content.push(...content);
    else messages.push({ role, content });
  }
  let maxTokens = chat.max_tokens ?? chat.max_completion_tokens ?? 16384;
  if (maxOutput > 0 && Number(maxTokens) > maxOutput) maxTokens = maxOutput;
  const out = { model, messages, stream: true, max_tokens: maxTokens };
  if (system.length) out.system = system;
  if (chat.stop) out.stop_sequences = Array.isArray(chat.stop) ? chat.stop : [chat.stop];
  if (chat.response_format && chat.response_format.type && chat.response_format.type !== "text") {
    const e = new Error("This Messages model does not support response_format");
    e.status = 400;
    throw e;
  }
  for (const key of ["temperature", "top_p", "thinking"]) {
    if (chat[key] != null) out[key] = chat[key];
  }
  if (model === "qwen4-max" && ["low", "medium", "high"].includes(chat.reasoning_effort)) {
    out.output_config = { effort: chat.reasoning_effort };
  }
  if (Array.isArray(chat.tools) && chat.tools.length) {
    out.tools = chat.tools.map((tool) => {
      const fn = tool.function || tool;
      return {
        name: fn.name,
        description: fn.description || "",
        input_schema: fn.parameters || { type: "object", properties: {} },
      };
    });
    const choice = chat.tool_choice;
    if (choice) {
      if (typeof choice === "string") out.tool_choice = { type: choice === "required" ? "any" : choice };
      else if (choice.function?.name) out.tool_choice = { type: "tool", name: choice.function.name };
      else if (choice.type) out.tool_choice = choice;
    }
  }
  return out;
}

export function buildQwenOpenAIRequest(chat, model, maxOutput = 0) {
  const out = { ...chat, model, stream: true };
  out.stream_options = { ...(chat.stream_options || {}), include_usage: true };
  if (out.max_completion_tokens != null) {
    if (out.max_tokens == null) out.max_tokens = out.max_completion_tokens;
    delete out.max_completion_tokens;
  }
  delete out.max_output_tokens;
  if (out.max_tokens == null) out.max_tokens = 16384;
  if (maxOutput > 0 && Number(out.max_tokens) > maxOutput) out.max_tokens = maxOutput;
  return out;
}

function anthropicUsage(u) {
  if (!u || typeof u !== "object") return null;
  const n = (v) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined);
  const input = n(u.input_tokens);
  const cacheRead = n(u.cache_read_input_tokens);
  const cacheCreate = n(u.cache_creation_input_tokens);
  const output = n(u.output_tokens);
  const thinking = n(u.thinking_tokens);
  const prompt = input !== undefined || cacheRead !== undefined || cacheCreate !== undefined
    ? (input ?? 0) + (cacheRead ?? 0) + (cacheCreate ?? 0)
    : undefined;
  if (prompt === undefined && output === undefined) return null;
  return {
    ...(prompt !== undefined ? { prompt_tokens: prompt, prompt_tokens_details: { cached_tokens: cacheRead ?? 0 } } : {}),
    ...(output !== undefined ? {
      completion_tokens: output,
      ...(thinking !== undefined ? { completion_tokens_details: { reasoning_tokens: thinking } } : {}),
    } : {}),
    ...(prompt !== undefined && output !== undefined ? { total_tokens: prompt + output } : {}),
  };
}

export function createAnthropicConverter(model) {
  const id = "chatcmpl-" + randomUUID().replace(/-/g, "").slice(0, 24);
  const created = Math.floor(Date.now() / 1000);
  const usage = {};
  const tools = new Map();
  const emptyTools = new Set();
  let finished = false;
  const chunk = (delta, finishReason = null) => ({
    id,
    object: "chat.completion.chunk",
    created,
    model,
    choices: [{ index: 0, delta, finish_reason: finishReason }],
    usage: null,
  });
  const mergeUsage = (u) => {
    if (!u || typeof u !== "object") return;
    for (const [k, v] of Object.entries(u)) {
      if (typeof v === "number" && Number.isFinite(v) && v >= 0) usage[k] = v;
    }
  };
  return {
    id,
    feed(event) {
      const out = [];
      if (!event || typeof event !== "object") return out;
      switch (event.type) {
        case "message_start":
          mergeUsage(event.message?.usage);
          out.push(chunk({ role: "assistant", content: "" }));
          break;
        case "content_block_start": {
          const block = event.content_block || {};
          if (block.type === "tool_use") {
            const n = tools.size;
            tools.set(event.index, n);
            const initial = block.input && Object.keys(block.input).length ? JSON.stringify(block.input) : "";
            if (!initial) emptyTools.add(event.index);
            out.push(chunk({
              tool_calls: [{ index: n, id: block.id, type: "function", function: { name: block.name, arguments: initial } }],
            }));
          } else if (block.text) {
            out.push(chunk({ content: block.text }));
          } else if (block.thinking) {
            out.push(chunk({ reasoning_content: block.thinking, reasoning: block.thinking }));
          }
          break;
        }
        case "content_block_delta": {
          const d = event.delta || {};
          if (d.type === "text_delta") out.push(chunk({ content: d.text || "" }));
          else if (d.type === "thinking_delta") out.push(chunk({ reasoning_content: d.thinking || "", reasoning: d.thinking || "" }));
          else if (d.type === "input_json_delta" && tools.has(event.index)) {
            if (d.partial_json) emptyTools.delete(event.index);
            out.push(chunk({ tool_calls: [{ index: tools.get(event.index), function: { arguments: d.partial_json || "" } }] }));
          }
          break;
        }
        case "content_block_stop":
          if (emptyTools.delete(event.index)) {
            out.push(chunk({ tool_calls: [{ index: tools.get(event.index), function: { arguments: "{}" } }] }));
          }
          break;
        case "message_delta": {
          mergeUsage(event.usage);
          const stop = event.delta?.stop_reason;
          if (stop) {
            const map = { end_turn: "stop", stop_sequence: "stop", max_tokens: "length", tool_use: "tool_calls", refusal: "content_filter" };
            out.push(chunk({}, map[stop] || "stop"));
          }
          break;
        }
        case "message_stop":
          finished = true;
          out.push({ id, object: "chat.completion.chunk", created, model, choices: [], usage: anthropicUsage(usage) });
          break;
        case "error": {
          const e = event.error || event;
          const err = new Error("QwenWork: " + (e.message || "stream error"));
          err.code = e.code || e.type || "api_error";
          throw err;
        }
        default:
          break;
      }
      return out;
    },
    isFinished: () => finished,
  };
}

export function anthropicToOpenAI(upstream, model = FIXED_MODEL) {
  const converter = createAnthropicConverter(model);
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  const reader = upstream.getReader();
  let buffer = "";
  let finished = false;
  const queue = [];
  const processBlock = (block) => {
    const data = block.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => line.slice(5).replace(/^ /, "")).join("\n");
    if (!data.trim() || data === "[DONE]") return;
    let event;
    try { event = JSON.parse(data); } catch { throw new Error("QwenWork returned malformed SSE data"); }
    for (const chunk of converter.feed(event)) {
      queue.push(encoder.encode("data: " + JSON.stringify(chunk) + "\n\n"));
    }
  };
  return new ReadableStream({
    async pull(controller) {
      try {
        while (queue.length === 0) {
          if (finished) {
            controller.close();
            return;
          }
          const { done, value } = await reader.read();
          if (done) {
            finished = true;
            buffer += decoder.decode();
            if (buffer.trim()) processBlock(buffer);
            buffer = "";
            queue.push(encoder.encode("data: [DONE]\n\n"));
            break;
          }
          buffer += decoder.decode(value, { stream: true });
          let match;
          const boundary = /\r\n\r\n|\n\n|\r\r/;
          while ((match = boundary.exec(buffer))) {
            const block = buffer.slice(0, match.index);
            buffer = buffer.slice(match.index + match[0].length);
            processBlock(block);
          }
        }
        while (queue.length) controller.enqueue(queue.shift());
      } catch (err) {
        try { controller.error(err); } catch {}
        try { reader.cancel(err).catch(() => {}); } catch {}
      }
    },
    cancel(reason) {
      return reader.cancel(reason).catch(() => {});
    },
  });
}

export function abortableStream(body, signal) {
  if (!signal || !body) return body;
  const reader = body.getReader();
  let onAbort;
  return new ReadableStream({
    start(controller) {
      onAbort = () => {
        try { reader.cancel(signal.reason).catch(() => {}); } catch {}
        try { controller.error(signal.reason || new Error("aborted")); } catch {}
      };
      if (signal.aborted) onAbort();
      else signal.addEventListener("abort", onAbort, { once: true });
    },
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) controller.close();
        else controller.enqueue(value);
      } catch (err) {
        controller.error(err);
      }
    },
    cancel(reason) {
      signal.removeEventListener("abort", onAbort);
      return reader.cancel(reason).catch(() => {});
    },
  });
}

export async function collectOpenAIStream(upstream, responseModel = FIXED_MODEL) {
  const reader = upstream.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let id = "chatcmpl-" + randomUUID().replace(/-/g, "").slice(0, 24);
  let created = Math.floor(Date.now() / 1000);
  let content = "";
  let reasoning = "";
  let finish = "";
  let usage = null;
  const toolCalls = new Map();
  const processLine = (line) => {
    if (!line.startsWith("data:")) return;
    const payload = line.slice(5).trim();
    if (!payload || payload === "[DONE]") return;
    let obj;
    try { obj = JSON.parse(payload); } catch { return; }
    if (obj?.error) {
      const e = new Error(obj.error.message || JSON.stringify(obj.error));
      e.code = obj.error.code;
      throw e;
    }
    if (obj.id) id = obj.id;
    if (obj.created) created = obj.created;
    if (obj.usage) usage = obj.usage;
    const choice = Array.isArray(obj.choices) ? obj.choices[0] : null;
    if (!choice) return;
    const delta = choice.delta || choice.message || {};
    if (typeof delta.content === "string") content += delta.content;
    if (typeof delta.reasoning_content === "string") reasoning += delta.reasoning_content;
    else if (typeof delta.reasoning === "string") reasoning += delta.reasoning;
    for (const tc of delta.tool_calls || []) {
      const idx = Number.isInteger(tc.index) ? tc.index : toolCalls.size;
      const current = toolCalls.get(idx) || { id: "", type: "function", function: { name: "", arguments: "" } };
      if (tc.id) current.id = tc.id;
      if (tc.type) current.type = tc.type;
      if (tc.function?.name) current.function.name += tc.function.name;
      if (typeof tc.function?.arguments === "string") current.function.arguments += tc.function.arguments;
      toolCalls.set(idx, current);
    }
    if (choice.finish_reason) finish = choice.finish_reason;
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buffer.indexOf("\n")) >= 0) {
        processLine(buffer.slice(0, idx).replace(/\r$/, ""));
        buffer = buffer.slice(idx + 1);
      }
    }
    if (buffer.trim()) processLine(buffer.trim());
  } finally {
    try { await reader.cancel().catch(() => {}); } catch {}
  }
  const message = { role: "assistant", content: content || null };
  if (reasoning) message.reasoning_content = reasoning;
  if (toolCalls.size) message.tool_calls = [...toolCalls.entries()].sort((a, b) => a[0] - b[0]).map(([, tc]) => tc);
  return {
    id,
    object: "chat.completion",
    created,
    model: responseModel,
    choices: [{ index: 0, message, finish_reason: finish || (toolCalls.size ? "tool_calls" : "stop") }],
    ...(usage ? { usage } : {}),
  };
}

export function isQwenBalanceError(status, text, code) {
  const haystack = `${code || ""} ${text || ""}`.toLowerCase();
  return status === 402 || /balance_insufficient|insufficient[_ ]balance|insufficient[_ ]quota|quota[_ ]exceeded|balance is not enough|out of credits/.test(haystack);
}

function qwenErrorFromResponse(res, text) {
  const err = parseHttpError(res.status, text, res.headers);
  if (isQwenBalanceError(res.status, text, err.code)) {
    err.code = err.code || "balance_insufficient";
    err.reason = "balance_insufficient";
    err.message = `QwenWork balance_insufficient: ${err.message}`;
  }
  return err;
}

export async function sendQwenChat(account, body, opts = {}) {
  const {
    stream = false,
    signal,
    onFirstByte,
    onUsage,
    fetchImpl = globalThis.fetch,
    save,
    allowInsecureLocal = false,
    modelOverride,
    responseModel = FIXED_MODEL,
    gatewayBase = QWEN_GATEWAY,
  } = opts;
  const upstreamModel = modelOverride || qwenModelId(body.model || QWEN_DEFAULT_MODEL);
  const format = account.formats?.[upstreamModel] || defaultQwenFormat(upstreamModel);
  const isMessages = format === "anthropic/messages";
  let maxOutput = 0;
  const meta = Array.isArray(account.catalog) ? account.catalog.find((m) => m.id === upstreamModel) : null;
  if (meta?.maxOutputTokens) maxOutput = Number(meta.maxOutputTokens) || 0;
  const payload = isMessages
    ? buildQwenMessagesRequest(body, upstreamModel, maxOutput)
    : buildQwenOpenAIRequest(body, upstreamModel, maxOutput);

  let retriedAuth = false;
  for (;;) {
    const session = await ensureQwenSession(account, { fetchImpl, save, allowInsecureLocal, gatewayBase, signal });
    const endpoint = session.base + (isMessages ? "/v1/messages" : "/v1/chat/completions");
    const controller = abortTimeout(60000, signal);
    let res;
    try {
      res = await fetchImpl(endpoint, {
        method: "POST",
        redirect: "error",
        headers: buildQwenApiHeaders(session.access, session.id, isMessages),
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
    } catch (err) {
      controller.clear();
      if (signal?.aborted) throw err;
      const e = new Error(controller.didTimeout() ? "QwenWork connection timed out" : `Connection to QwenWork failed: ${err?.message || err}`);
      e.status = 502;
      e.stage = "network";
      throw e;
    }
    controller.clear();

    const contentType = String(res.headers?.get?.("content-type") || "").toLowerCase();
    const waf = res.ok && contentType.includes("text/html");
    if (!res.ok || waf) {
      const text = waf ? "" : await res.text().catch(() => "");
      try { await res.body?.cancel?.(); } catch {}
      if (waf) {
        const e = new Error("QwenWork returned an HTML WAF challenge page");
        e.status = 502;
        e.code = "waf_challenge";
        e.reason = "waf_challenge";
        e.stage = "upstream_response";
        throw e;
      }
      const err = qwenErrorFromResponse(res, text);
      if (res.status === 401 && !retriedAuth) {
        retriedAuth = true;
        if (account.session === session) account.session = null;
        account.tokenExpires = 0;
        try {
          await ensureQwenToken(account, { fetchImpl, save, gatewayBase, signal });
        } catch {
          account.needsRelogin = true;
          save?.();
          const e = new Error("QwenWork session expired; sign in again");
          e.status = 401;
          e.code = "needs_relogin";
          e.stage = "upstream_response";
          throw e;
        }
        save?.();
        continue;
      }
      if (res.status === 401) {
        account.needsRelogin = true;
        save?.();
        const e = new Error("QwenWork session expired; sign in again");
        e.status = 401;
        e.code = "needs_relogin";
        e.stage = "upstream_response";
        throw e;
      }
      if (isQwenBalanceError(res.status, text, err.code)) {
        account.quotaRemaining = 0;
        account.exceeded = true;
        save?.();
      }
      throw err;
    }

    if (res.ok && !isMessages && contentType.includes("application/json")) {
      // Defensive: some gateways ignore stream=true and answer JSON.
      const data = await res.json().catch(() => null);
      if (data && Array.isArray(data.choices)) {
        account.requests = (account.requests || 0) + 1;
        account.lastUsedAt = Date.now();
        save?.();
        return { body: { ...data, model: responseModel }, accountId: account.id, servedModel: upstreamModel, retryAfter: "" };
      }
    }

    const openaiStream = isMessages
      ? anthropicToOpenAI(abortableStream(res.body, signal), responseModel)
      : abortableStream(res.body, signal);

    if (!stream) {
      const completion = await collectOpenAIStream(openaiStream, responseModel);
      account.requests = (account.requests || 0) + 1;
      account.lastUsedAt = Date.now();
      save?.();
      return { body: completion, accountId: account.id, servedModel: upstreamModel, retryAfter: "" };
    }

    return {
      stream: true,
      response: res,
      accountId: account.id,
      servedModel: upstreamModel,
      pipe: async (clientRes) => {
        try {
          return await pipeSse(openaiStream, clientRes, {
            model: responseModel,
            signal,
            onFirstByte,
            onUsage,
            transformFrame: (obj, model) => rewriteModelFields(obj, model),
          });
        } finally {
          account.requests = (account.requests || 0) + 1;
          account.lastUsedAt = Date.now();
          save?.();
        }
      },
    };
  }
}

export function makeQwenAccount(login, meta = {}, existing = []) {
  const now = Date.now();
  return {
    id: meta.id || ("acc_" + randomBytes(8).toString("hex")),
    label: meta.label || login.name || login.email || `QwenWork ${existing.length + 1}`,
    token: login.token,
    refreshToken: login.refreshToken || "",
    tokenExpires: login.expiresAt ?? (now + 7 * 86400000),
    uid: login.uid || "",
    name: login.name || "",
    email: login.email || "",
    enabled: true,
    createdAt: now,
    lastError: "",
    lastStatus: "",
    errorKind: "",
    errorReason: "",
    needsRelogin: false,
    lastUsedAt: 0,
    lastResetAt: 0,
    cooldownUntil: 0,
    quotaRemaining: null,
    quotaTotal: null,
    exceeded: false,
    plan: "",
    credits: null,
    catalog: [],
    formats: {},
    session: null,
    inputTokenWindow: [],
    requests: 0,
    failures: 0,
    window: [],
  };
}

export function upsertQwenAccount(state, login, meta = {}) {
  const providerId = meta.providerId || "qwenwork";
  const list = state.accounts?.[providerId] || (state.accounts[providerId] = []);
  const existingIndex = login.uid ? list.findIndex((a) => a.uid === login.uid) : -1;
  if (existingIndex >= 0) {
    const old = list[existingIndex];
    Object.assign(old, {
      token: login.token,
      refreshToken: login.refreshToken || old.refreshToken || "",
      tokenExpires: login.expiresAt ?? Date.now() + 7 * 86400000,
      uid: login.uid || old.uid || "",
      name: login.name || old.name || "",
      email: login.email || old.email || "",
      label: meta.label || old.label || login.name || login.email || old.label,
      needsRelogin: false,
      enabled: true,
      lastError: "",
      lastStatus: "",
      errorKind: "",
      errorReason: "",
      cooldownUntil: 0,
      session: null,
    });
    return old;
  }
  const acc = makeQwenAccount(login, { ...meta, providerId }, list);
  list.push(acc);
  return acc;
}

export function createQwenWorkAdapter(provider, { getState, saveState, paceGate, log, fetchImpl, allowInsecureLocal = false } = {}) {
  const save = () => { if (saveState) saveState(getState()); };
  const listOf = () => getState().accounts?.[provider.id] || [];
  const hasCredits = (a) => {
    if (a?.exceeded === true) return false;
    if (a?.quotaRemaining != null && Number.isFinite(Number(a.quotaRemaining)) && Number(a.quotaRemaining) <= 0) return false;
    return true;
  };
  const usable = (a) => a && a.enabled !== false && Boolean(a.token) && !a.needsRelogin;
  const choose = (accountId) => {
    const list = listOf();
    if (accountId) return list.find((a) => a.id === accountId && Boolean(a.token)) || null;
    return list.find((a) => usable(a) && hasCredits(a) && !(Number(a.cooldownUntil || 0) > Date.now())) || null;
  };
  return {
    id: provider.id,
    async status() {
      const list = listOf();
      const now = Date.now();
      const active = list.filter((a) => usable(a) && hasCredits(a) && !(Number(a.cooldownUntil || 0) > now));
      const ready = active.length > 0;
      let note = "";
      if (!list.length) note = "Sign in or generate a QwenWork account";
      else if (!ready) note = "All QwenWork accounts are limited, cooling, or need sign-in";
      return {
        ready,
        auth: list.some((a) => Boolean(a.token)),
        accountCount: list.length,
        activeCount: active.length,
        note,
        activeRoute: active[0]?.label || "",
      };
    },
    async call(body, { stream, signal, onFirstByte, onUsage, accountId, responseModel } = {}) {
      const account = choose(accountId);
      if (!account) {
        const err = new Error("No enabled non-cooling QwenWork account. Sign in or generate an account.");
        err.status = 401;
        err.code = "no_account";
        throw err;
      }
      const release = typeof paceGate?.acquire === "function"
        ? await paceGate.acquire(provider, account.id, signal, 10000)
        : () => {};
      let released = false;
      const done = () => {
        if (released) return;
        released = true;
        try { release(); } catch {}
      };
      try {
        const result = await sendQwenChat(account, body, {
          stream: Boolean(stream),
          signal,
          onFirstByte,
          onUsage,
          fetchImpl,
          save,
          allowInsecureLocal,
          responseModel: responseModel || FIXED_MODEL,
          modelOverride: body?.model && body.model !== FIXED_MODEL ? qwenModelId(body.model) : qwenModelId(provider.model),
        });
        if (!stream) {
          done();
          return result;
        }
        return {
          ...result,
          pipe: async (clientRes) => {
            try {
              return await result.pipe(clientRes);
            } finally {
              done();
            }
          },
        };
      } catch (err) {
        done();
        throw err;
      }
    },
    async refreshAccount(accountId) {
      const account = listOf().find((a) => a.id === accountId);
      if (!account) throw new Error("Account not found");
      const out = await refreshQwenAccount(account, { fetchImpl, allowInsecureLocal, save });
      save();
      return out;
    },
    async refreshAll() {
      const out = [];
      for (const account of listOf()) {
        if (!usable(account)) continue;
        try {
          out.push({ id: account.id, ...(await refreshQwenAccount(account, { fetchImpl, allowInsecureLocal, save })) });
        } catch (err) {
          out.push({ id: account.id, errors: [err?.message || String(err)] });
        }
      }
      save();
      return out;
    },
    async verifyAccount(accountId) {
      const account = listOf().find((a) => a.id === accountId);
      if (!account) throw new Error("Account not found");
      const quota = await fetchQwenQuota(account, { fetchImpl, allowInsecureLocal, save });
      try { await fetchQwenBalance(account, { fetchImpl, allowInsecureLocal, save }); } catch {}
      try { await fetchQwenCatalog(account, { fetchImpl, allowInsecureLocal, save }); } catch {}
      save();
      return quota;
    },
  };
}
