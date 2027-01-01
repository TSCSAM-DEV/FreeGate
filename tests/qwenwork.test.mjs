import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { PROVIDERS, PROVIDER_BY_ID, FIXED_MODEL } from "../src/providers.js";
import { normalizeState } from "../src/state.js";
import {
  QWEN_GATEWAY,
  QWEN_CLIENT,
  anthropicToOpenAI,
  buildQwenApiHeaders,
  buildQwenMessagesRequest,
  buildQwenOpenAIRequest,
  collectOpenAIStream,
  createQwenWorkAdapter,
  defaultQwenFormat,
  ensureQwenSession,
  ensureQwenToken,
  fetchQwenBalance,
  fetchQwenCatalog,
  fetchQwenQuota,
  isQwenBalanceError,
  makeQwenAccount,
  parseQwenCatalog,
  pollQwenLogin,
  qwenIdentity,
  qwenModelId,
  safeQwenBase,
  sendQwenChat,
  startQwenLogin,
  upsertQwenAccount,
} from "../src/qwenwork.js";
import { PaceGate } from "../src/accounts.js";
import { createRouter } from "../src/router.js";
import { sanitizeForPanel } from "../src/panel.js";
import { createPrerequisiteManager, detectPrerequisites, findExecutable } from "../src/prerequisites.js";
import { acquireInstanceLock } from "../src/instance-lock.js";
import {
  allocateCloudflareEmail,
  allocateTempTfEmail,
  checkCloudflareInbox,
  checkTempMailLolInbox,
  checkTempTfInbox,
  createQwenWorkGenerator,
  createTempMailLolInbox,
  extractTrustedVerifyLink,
  extractVerificationCode,
  findBrowserPath,
  isPositiveQuota,
  pageDriverScript,
  parseTempTfMessages,
  signupBrowserArgs,
  validateGeneratorOptions,
  verifyCapturedQuota,
} from "../src/qwenwork-generator.js";
import { createFakeDom, el, runDriver } from "./helpers/fake-dom.mjs";
import { decodeServerFrames, encodeClientFrame } from "../src/mini-ws.js";

function sseResponse(frames, headers = {}) {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      for (const frame of frames) controller.enqueue(encoder.encode(frame));
      controller.close();
    },
  });
  return new Response(stream, { status: 200, headers: { "Content-Type": "text/event-stream", ...headers } });
}

function jsonResponse(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json", ...headers } });
}

function jwt(payload) {
  const enc = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  return `${enc({ alg: "HS256" })}.${enc(payload)}.sig`;
}

test("QwenWork provider entry is registered with the shared fixed-model mapping", () => {
  const p = PROVIDER_BY_ID.get("qwenwork");
  assert.ok(p);
  assert.equal(p.priority, 5);
  assert.equal(p.uiManager, "qwenwork-oauth");
  assert.equal(p.accountRotation, true);
  assert.equal(p.model, "deepseek-flash");
  assert.equal(p.baseUrl, QWEN_GATEWAY);
  assert.equal(p.site, "https://qwenwork.ai/");
  assert.equal(p.streaming, true);
  assert.equal(p.toolCalling, true);
  assert.equal(qwenModelId(FIXED_MODEL), "deepseek-flash");
  assert.equal(qwenModelId("qwen-4-max"), "qwen4-max");
  assert.equal(qwenModelId("minimax-m3.1"), "minimax-m3.1-flash");
  assert.equal(defaultQwenFormat("minimax-m4"), "anthropic/messages");
  assert.equal(defaultQwenFormat("qwen4-max"), "anthropic/messages");
  assert.equal(defaultQwenFormat("deepseek-flash"), "openai/chat-completions");
  assert.equal(PROVIDERS.filter((x) => x.priority === 5).length, 1);
});

test("catalog parsing skips disabled models and replaces duplicates only with frontier entries", () => {
  const catalog = parseQwenCatalog({
    catalog: [
      { key: "chat", enable: true, max_input_tokens: 1000 },
      { key: "chat", frontier: true, max_input_tokens: 64000, is_vl: true, price_factor: 0.2 },
      { key: "hidden", enable: false },
      { key: "messages", format: "anthropic/messages", max_input_tokens: 32000 },
      { key: "bad/format", format: "unknown/format" },
    ],
  });
  assert.equal(catalog.length, 2);
  assert.deepEqual(catalog.find((m) => m.id === "chat"), {
    id: "chat", name: "chat", format: "openai/chat-completions", maxInputTokens: 64000,
    maxOutputTokens: 0, supportsTools: true, reasoning: true, vision: true, effort: "",
    toggle: false, priceFactor: 0.2,
  });
  assert.equal(catalog.find((m) => m.id === "messages").format, "anthropic/messages");
  assert.equal(catalog.find((m) => m.id === "messages").name, "messages");
  assert.throws(() => parseQwenCatalog({ catalog: [] }), /no supported models/i);
  assert.throws(() => parseQwenCatalog({}), /catalog unavailable/i);
});

test("PKCE login URL carries a valid verifier challenge and polls the device token", async () => {
  const started = startQwenLogin();
  const loginUrl = new URL(started.url);
  assert.equal(loginUrl.origin + loginUrl.pathname, QWEN_GATEWAY + "/users/sign-in");
  assert.equal(loginUrl.searchParams.get("biz_variant"), "qoderwork");
  const callback = new URL(loginUrl.searchParams.get("oauth_callback"));
  assert.equal(callback.origin + callback.pathname, QWEN_GATEWAY + "/device/selectAccounts");
  assert.equal(callback.searchParams.get("client_id"), QWEN_CLIENT.client_id);
  assert.equal(callback.searchParams.get("redirect_uri"), "qwenwork://");
  assert.equal(callback.searchParams.get("challenge_method"), "S256");
  assert.match(callback.searchParams.get("challenge"), /^[A-Za-z0-9_-]{40,}$/);
  assert.match(callback.searchParams.get("nonce"), /^[0-9a-f-]{36}$/);
  assert.match(callback.searchParams.get("machine_id"), /^[0-9a-f-]{36}$/);

  let polledUrl = "";
  const token = jwt({ user_id: "u-1", username: "Alice", email: "alice@example.com", exp: Math.floor(Date.now() / 1000) + 3600 });
  const fetchMock = async (input) => {
    polledUrl = String(input);
    return jsonResponse({ device_token: token, refresh_token: "refresh-abc12345", expires_in: 3600 });
  };
  const done = await pollQwenLogin(started.state, { fetchImpl: fetchMock });
  assert.equal(done.done, true);
  assert.equal(done.login.uid, "u-1");
  assert.equal(done.login.name, "Alice");
  assert.equal(done.login.email, "alice@example.com");
  assert.equal(done.login.refreshToken, "refresh-abc12345");
  assert.match(polledUrl, /\/api\/v1\/deviceToken\/poll\?/);
  assert.match(polledUrl, /nonce=/);
  assert.match(polledUrl, /verifier=/);
  assert.match(polledUrl, /challenge_method=S256/);
});

test("device poll tolerates pending 404/502/503/504 and returns the captured identity", async () => {
  const started = startQwenLogin();
  const responses = [
    jsonResponse({ error: "pending" }, 404),
    jsonResponse({ error: "pending" }, 502),
    jsonResponse({ error: "pending" }, 503),
    jsonResponse({ error: "pending" }, 504),
    jsonResponse({ user_id: "u-2", user_name: "Bob", token: "device-token-123456", refresh_token: "refresh-token-123456", expires_in: 7200 }),
  ];
  const fetchMock = async () => responses.shift();
  for (let i = 0; i < 4; i++) assert.deepEqual(await pollQwenLogin(started.state, { fetchImpl: fetchMock }), { done: false });
  const done = await pollQwenLogin(started.state, { fetchImpl: fetchMock });
  assert.equal(done.done, true);
  assert.equal(done.login.uid, "u-2");
  assert.equal(done.login.name, "Bob");
  assert.equal(done.login.token, "device-token-123456");
  assert.equal(done.login.refreshToken, "refresh-token-123456");
  const duration = done.login.expiresAt - Date.now();
  assert.ok(duration > 7100000 && duration <= 7200000);
});

test("identity parsing reads JWT claims and treats numeric expiry as seconds", () => {
  const token = jwt({ sub: "uid-jwt", username: "JwtUser", email: "jwt@example.com" });
  const id = qwenIdentity({ token, refresh_token: "r", expires_at: 2000000000, user_id: "uid-explicit" });
  assert.equal(id.uid, "uid-explicit");
  assert.equal(id.email, "jwt@example.com");
  assert.equal(id.expiresAt, 2000000000000);
  assert.throws(() => qwenIdentity({ refresh_token: "x" }), /did not issue/i);
});

test("token refresh updates credentials and marks the account for re-login on 401", async () => {
  const account = makeQwenAccount({ token: "device-old12345", refreshToken: "refresh-old12345", expiresAt: 0, uid: "u1", name: "Old" });
  let body = null;
  const fetchMock = async (input, init) => {
    assert.match(String(input), /\/api\/v1\/deviceToken\/refresh$/);
    body = JSON.parse(init.body);
    return jsonResponse({ device_token: "device-new12345", refresh_token: "refresh-new12345", expires_in: 3600 });
  };
  const token = await ensureQwenToken(account, { fetchImpl: fetchMock });
  assert.equal(token, "device-new12345");
  assert.equal(account.refreshToken, "refresh-new12345");
  assert.equal(account.needsRelogin, false);
  assert.equal(body.client_id, QWEN_CLIENT.client_id);
  assert.equal(body.target, "c");
  assert.equal(body.refresh_token, "refresh-old12345");
  assert.ok(account.tokenExpires > Date.now());

  let saves = 0;
  const bad = makeQwenAccount({ token: "device-old12345", refreshToken: "refresh-bad12345", expiresAt: 0, uid: "u1" });
  await assert.rejects(() => ensureQwenToken(bad, { fetchImpl: async () => jsonResponse({ error: { message: "invalid" } }, 401), save: () => { saves += 1; } }), /invalid/i);
  assert.equal(bad.needsRelogin, true);
  assert.equal(saves, 1);

  const expired = makeQwenAccount({ token: "device-old12345", refreshToken: "refresh-expired12345", expiresAt: 0, uid: "u1" });
  const expiredErr = await ensureQwenToken(expired, {
    fetchImpl: async () => jsonResponse({
      errorCode: "INVALID_REFRESH_TOKEN",
      errorMessage: "refresh token is invalid",
      upstreamStatus: 400,
      upstreamError: { code: "invalid_grant", message: "The provided authorization grant is invalid" },
    }, 400),
  }).catch((e) => e);
  assert.equal(expiredErr.status, 400);
  assert.equal(expiredErr.code, "INVALID_REFRESH_TOKEN");
  assert.equal(expiredErr.message, "refresh token is invalid");
  assert.equal(expired.needsRelogin, true);
});

test("quota, balance, and catalog reads use account token and desktop headers", async () => {
  const account = makeQwenAccount({ token: "device-acct12345", refreshToken: "refresh-acct12345", expiresAt: Date.now() + 3600000, uid: "u1" });
  const seen = [];
  const fetchMock = async (input, init) => {
    const url = String(input);
    seen.push({ url, headers: init.headers });
    if (url.includes("/account-context")) return jsonResponse({ data: { plan: { name: "Example plan" }, quota: { remaining: 42, total: 200 } } });
    if (url.includes("/balance")) return jsonResponse({ data: { balance: 75, token: "private" } });
    if (url.includes("/chat-modes")) return jsonResponse({ catalog: [{ key: "chat", enable: true, max_input_tokens: 1000 }] });
    return jsonResponse({}, 404);
  };
  const quota = await fetchQwenQuota(account, { fetchImpl: fetchMock });
  assert.deepEqual(quota, { plan: "Example plan", remaining: 42, total: 200, exceeded: false });
  assert.equal(account.plan, "Example plan");
  assert.equal(account.quotaRemaining, 42);
  assert.equal(account.quotaTotal, 200);
  const balance = await fetchQwenBalance(account, { fetchImpl: fetchMock });
  assert.deepEqual(balance, { balance: 75 });
  const catalog = await fetchQwenCatalog(account, { fetchImpl: fetchMock });
  assert.equal(catalog[0].id, "chat");
  assert.equal(account.formats.chat, "openai/chat-completions");
  for (const call of seen) {
    assert.equal(call.headers.authorization, "Bearer device-acct12345");
    assert.equal(call.headers["user-agent"], "qwenwork/2.5.1");
    assert.equal(call.headers["x-qwenwork-version"], "2.5.1");
    assert.equal(call.headers["x-qwenwork-app-mode"], "general");
  }
});

test("safeQwenBase only accepts https qwenwork API origins", () => {
  assert.equal(safeQwenBase("https://api1.qwenwork.ai/"), "https://api1.qwenwork.ai");
  assert.equal(safeQwenBase("https://api.qwenwork.ai"), "https://api.qwenwork.ai");
  assert.equal(safeQwenBase("http://api1.qwenwork.ai"), "");
  assert.equal(safeQwenBase("https://api1.qwenwork.ai.evil.com"), "");
  assert.equal(safeQwenBase("https://evil.com"), "");
  assert.equal(safeQwenBase("https://api1.qwenwork.ai/path"), "");
  assert.equal(safeQwenBase("https://user:pass@api1.qwenwork.ai"), "");
  assert.equal(safeQwenBase("https://api1.qwenwork.ai:444"), "");
  assert.equal(safeQwenBase("http://127.0.0.1:9999", { allowInsecureLocal: true }), "http://127.0.0.1:9999");
});

test("desktop sessions are minted once, coalesced, and re-exchanged before expiry", async () => {
  const account = makeQwenAccount({ token: "device-acct12345", refreshToken: "refresh-acct12345", expiresAt: Date.now() + 3600000, uid: "u-1" });
  let mintCount = 0;
  let exchangeCount = 0;
  let mintBody = null;
  let mintHeaders = null;
  const fetchMock = async (input, init) => {
    const url = String(input);
    if (url.endsWith("/api/desktop-sessions")) {
      mintCount += 1;
      mintBody = JSON.parse(init.body);
      mintHeaders = init.headers;
      await new Promise((r) => setTimeout(r, 15));
      return jsonResponse({
        access_token: "maas-session-token-1",
        session_id: "sess-1",
        base_url: "https://api2.qwenwork.ai",
        ttl_ms: 7200000,
      });
    }
    if (url === "https://api2.qwenwork.ai/v1/access-tokens/exchange") {
      exchangeCount += 1;
      assert.equal(init.headers["x-session-id"], "sess-1");
      assert.equal(init.headers.authorization, "Bearer maas-session-token-1");
      return jsonResponse({ access_token: "maas-session-token-2", expires_at_ms: Date.now() + 7200000 });
    }
    return jsonResponse({}, 404);
  };
  const [a, b] = await Promise.all([
    ensureQwenSession(account, { fetchImpl: fetchMock }),
    ensureQwenSession(account, { fetchImpl: fetchMock }),
  ]);
  assert.equal(mintCount, 1);
  assert.equal(a.id, "sess-1");
  assert.equal(a.base, "https://api2.qwenwork.ai");
  assert.equal(a.access, "maas-session-token-1");
  assert.strictEqual(a, b);
  assert.match(mintBody.session_id, /^[0-9a-f-]{36}$/);
  assert.equal(mintHeaders["x-qwenwork-version"], "2.5.1");
  assert.equal(mintHeaders["x-qwenwork-app-mode"], "general");
  assert.equal(mintHeaders["x-qwenwork-user-id"], undefined);

  account.session.expiresAt = Date.now() + 1000;
  const renewed = await ensureQwenSession(account, { fetchImpl: fetchMock });
  assert.equal(exchangeCount, 1);
  assert.equal(renewed.access, "maas-session-token-2");
  assert.equal(mintCount, 1);

  account.session = null;
  const evil = await ensureQwenSession(account, {
    fetchImpl: async (input) => {
      if (String(input).endsWith("/api/desktop-sessions")) {
        return jsonResponse({ access_token: "maas-bad-token-1", session_id: "s", base_url: "https://evil.example" });
      }
      return jsonResponse({}, 404);
    },
  }).catch((e) => e);
  assert.match(String(evil.message), /unexpected model endpoint/i);
});

test("OpenAI request normalization forces streaming and caps output tokens", () => {
  const body = buildQwenOpenAIRequest({
    model: FIXED_MODEL,
    messages: [{ role: "user", content: "hi" }],
    max_completion_tokens: 999999,
    stream: false,
  }, "deepseek-flash", 64000);
  assert.equal(body.model, "deepseek-flash");
  assert.equal(body.stream, true);
  assert.equal(body.max_tokens, 64000);
  assert.equal(body.max_completion_tokens, undefined);
  assert.equal(body.stream_options.include_usage, true);
  const defaults = buildQwenOpenAIRequest({ messages: [] }, "deepseek-flash");
  assert.equal(defaults.max_tokens, 16384);
});

test("Anthropic message conversion maps system, tool results, tool calls, images, and effort", () => {
  const req = buildQwenMessagesRequest({
    model: "qwen4-max",
    messages: [
      { role: "system", content: "be terse" },
      { role: "user", content: "hello" },
      { role: "assistant", content: "calling", tool_calls: [{ id: "call_1", type: "function", function: { name: "weather", arguments: '{"city":"Paris"}' } }] },
      { role: "tool", tool_call_id: "call_1", content: "sunny" },
      { role: "user", content: [{ type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } }] },
      { role: "user", content: "same role merged" },
    ],
    tools: [{ type: "function", function: { name: "weather", description: "Weather", parameters: { type: "object" } } }],
    tool_choice: { type: "function", function: { name: "weather" } },
    stop: ["END"],
    reasoning_effort: "high",
    max_tokens: 500,
  }, "qwen4-max", 64000);
  assert.equal(req.model, "qwen4-max");
  assert.equal(req.stream, true);
  assert.deepEqual(req.system, [{ type: "text", text: "be terse" }]);
  assert.equal(req.messages[0].role, "user");
  assert.equal(req.messages[0].content[0].text, "hello");
  assert.equal(req.messages[1].role, "assistant");
  assert.deepEqual(req.messages[1].content[1], { type: "tool_use", id: "call_1", name: "weather", input: { city: "Paris" } });
  assert.deepEqual(req.messages[2].content[0], {
    type: "tool_result", tool_use_id: "call_1", content: [{ type: "text", text: "sunny" }],
  });
  // The tool result, the image, and the following user text share one user turn.
  assert.deepEqual(req.messages[2].content[1], {
    type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" },
  });
  assert.deepEqual(req.messages[2].content[2], { type: "text", text: "same role merged" });
  assert.deepEqual(req.stop_sequences, ["END"]);
  assert.deepEqual(req.output_config, { effort: "high" });
  assert.equal(req.max_tokens, 500);
  assert.equal(req.tools[0].input_schema.type, "object");
  assert.deepEqual(req.tool_choice, { type: "tool", name: "weather" });
  assert.throws(() => buildQwenMessagesRequest({
    messages: [{ role: "user", content: "hi" }], response_format: { type: "json_object" },
  }, "qwen4-max"), /response_format/);
});

test("Anthropic SSE converts text, thinking, tool calls, stop reason, and usage to OpenAI chunks", async () => {
  const frames = [
    'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1","usage":{"input_tokens":10,"cache_read_input_tokens":5,"cache_creation_input_tokens":2}}}\n\n',
    'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":"plan "}}\n\n',
    'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"more"}}\n\n',
    'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
    'event: content_block_start\ndata: {"type":"content_block_start","index":1,"content_block":{"type":"text","text":""}}\n\n',
    'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"Hello"}}\n\n',
    'event: content_block_start\ndata: {"type":"content_block_start","index":2,"content_block":{"type":"tool_use","id":"toolu_1","name":"lookup","input":{}}}\n\n',
    'event: content_block_stop\ndata: {"type":"content_block_stop","index":2}\n\n',
    'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":7,"thinking_tokens":3}}\n\n',
    'event: message_stop\ndata: {"type":"message_stop"}\n\n',
  ];
  const upstream = sseResponse(frames).body;
  const converted = anthropicToOpenAI(upstream, FIXED_MODEL);
  const reader = converted.getReader();
  const decoder = new TextDecoder();
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    text += decoder.decode(value, { stream: true });
  }
  const payloads = text.split("\n\n").map((b) => b.replace(/^data:\s*/, "")).filter(Boolean);
  const objects = payloads.filter((p) => p !== "[DONE]").map((p) => JSON.parse(p));
  assert.equal(payloads[payloads.length - 1], "[DONE]");
  const first = objects[0];
  assert.equal(first.object, "chat.completion.chunk");
  assert.equal(first.model, FIXED_MODEL);
  assert.match(first.id, /^chatcmpl-/);
  assert.equal(first.choices[0].delta.role, "assistant");
  assert.ok(objects.some((o) => o.choices[0]?.delta?.reasoning_content === "plan "));
  assert.ok(objects.some((o) => o.choices[0]?.delta?.reasoning_content === "more"));
  assert.ok(objects.some((o) => o.choices[0]?.delta?.content === "Hello"));
  const toolStart = objects.find((o) => o.choices[0]?.delta?.tool_calls);
  assert.equal(toolStart.choices[0].delta.tool_calls[0].id, "toolu_1");
  assert.equal(toolStart.choices[0].delta.tool_calls[0].function.name, "lookup");
  const argsEnd = objects.filter((o) => o.choices[0]?.delta?.tool_calls).pop();
  assert.equal(argsEnd.choices[0].delta.tool_calls[0].function.arguments, "{}");
  const finish = objects.find((o) => o.choices[0]?.finish_reason);
  assert.equal(finish.choices[0].finish_reason, "tool_calls");
  const usage = objects.find((o) => o.choices.length === 0);
  assert.deepEqual(usage.usage, {
    prompt_tokens: 17,
    prompt_tokens_details: { cached_tokens: 5 },
    completion_tokens: 7,
    completion_tokens_details: { reasoning_tokens: 3 },
    total_tokens: 24,
  });
});

test("OpenAI SSE is aggregated into a non-stream completion", async () => {
  const upstream = sseResponse([
    'data: {"id":"chat","choices":[{"index":0,"delta":{"role":"assistant","content":"Chat "}}]}\n\n',
    'data: {"id":"chat","choices":[{"index":0,"delta":{"content":"answer","reasoning_content":"think"},"finish_reason":"stop"}],"usage":{"prompt_tokens":2,"completion_tokens":3,"total_tokens":5}}\n\n',
    "data: [DONE]\n\n",
  ]).body;
  const completion = await collectOpenAIStream(upstream);
  assert.equal(completion.object, "chat.completion");
  assert.equal(completion.model, FIXED_MODEL);
  assert.equal(completion.choices[0].message.content, "Chat answer");
  assert.equal(completion.choices[0].message.reasoning_content, "think");
  assert.equal(completion.choices[0].finish_reason, "stop");
  assert.deepEqual(completion.usage, { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 });
});

test("Qwen chat request sends session headers, parses OpenAI SSE, and supports Anthropic models", async () => {
  const account = makeQwenAccount({
    token: "device-acct12345", refreshToken: "refresh-acct12345", expiresAt: Date.now() + 3600000,
    uid: "u-1", formats: { "deepseek-flash": "openai/chat-completions", "qwen4-max": "anthropic/messages" },
  });
  const calls = [];
  const fetchImpl = async (input, init) => {
    const url = String(input);
    if (url.endsWith("/api/desktop-sessions")) {
      return jsonResponse({ access_token: "maas-token-123456", session_id: "session-xyz", base_url: "https://api1.qwenwork.ai", ttl_ms: 7200000 });
    }
    calls.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    if (url.endsWith("/v1/chat/completions")) {
      return sseResponse([
        'data: {"id":"chat","choices":[{"index":0,"delta":{"content":"ok"},"finish_reason":"stop"}],"usage":{"prompt_tokens":1,"completion_tokens":1,"total_tokens":2}}\n\n',
        "data: [DONE]\n\n",
      ]);
    }
    if (url.endsWith("/v1/messages")) {
      return sseResponse([
        'event: message_start\ndata: {"type":"message_start","message":{"id":"msg","usage":{"input_tokens":3}}}\n\n',
        'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hello"}}\n\n',
        'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":2}}\n\n',
        'event: message_stop\ndata: {"type":"message_stop"}\n\n',
      ]);
    }
    return jsonResponse({}, 404);
  };
  const result = await sendQwenChat(account, {
    model: FIXED_MODEL, messages: [{ role: "user", content: "hi" }], max_tokens: 100000,
  }, { stream: false, fetchImpl });
  assert.equal(result.body.model, FIXED_MODEL);
  assert.equal(result.body.choices[0].message.content, "ok");
  assert.equal(result.servedModel, "deepseek-flash");
  assert.equal(calls[0].url, "https://api1.qwenwork.ai/v1/chat/completions");
  assert.equal(calls[0].headers.authorization, "Bearer maas-token-123456");
  assert.equal(calls[0].headers["x-session-id"], "session-xyz");
  assert.equal(calls[0].headers.accept, "text/event-stream");
  assert.equal(calls[0].headers["user-agent"], "ai-sdk/provider-utils/4.0.33 runtime/node.js/v22.14.0");
  assert.equal(calls[0].headers["x-session-affinity"], undefined);
  assert.equal(Object.keys(calls[0].headers).some((key) => key.toLowerCase().startsWith("x-mm-")), false);
  assert.equal(calls[0].headers["x-api-key"], undefined);
  assert.equal(calls[0].body.model, "deepseek-flash");
  assert.equal(calls[0].body.max_tokens, 100000);
  assert.equal(calls[0].body.stream, true);

  const anthropic = await sendQwenChat(account, {
    model: "qwen4-max", messages: [{ role: "system", content: "sys" }, { role: "user", content: "hi" }], max_tokens: 50,
  }, { stream: false, fetchImpl, responseModel: "qwen4-max" });
  assert.equal(anthropic.body.model, "qwen4-max");
  assert.equal(anthropic.body.choices[0].message.content, "Hello");
  assert.equal(calls[1].url, "https://api1.qwenwork.ai/v1/messages");
  assert.equal(calls[1].headers["x-api-key"], "maas-token-123456");
  assert.equal(calls[1].headers["anthropic-version"], "2023-06-01");
  assert.equal(calls[1].headers["user-agent"], "ai-sdk/provider-utils/4.0.33 runtime/node.js/v22.14.0");
  assert.equal(calls[1].headers["anthropic-beta"], undefined);
  assert.equal(Object.keys(calls[1].headers).some((key) => key.toLowerCase().startsWith("x-mm-")), false);
  assert.deepEqual(calls[1].body.system, [{ type: "text", text: "sys" }]);
  assert.equal(calls[1].body.max_tokens, 50);
});

test("Qwen chat retries once after a 401 by refreshing token and reminting the session", async () => {
  const account = makeQwenAccount({
    token: "device-old12345", refreshToken: "refresh-old12345", expiresAt: Date.now() + 3600000,
    uid: "u-1", formats: { "deepseek-flash": "openai/chat-completions" },
  });
  let mint = 0;
  let refresh = 0;
  let chat = 0;
  const fetchImpl = async (input) => {
    const url = String(input);
    if (url.endsWith("/api/v1/deviceToken/refresh")) {
      refresh += 1;
      return jsonResponse({ device_token: "device-new12345", refresh_token: "refresh-new12345", expires_in: 3600 });
    }
    if (url.endsWith("/api/desktop-sessions")) {
      mint += 1;
      return jsonResponse({ access_token: `maas-token-${mint}`, session_id: `s-${mint}`, base_url: "https://api1.qwenwork.ai" });
    }
    chat += 1;
    if (chat === 1) return jsonResponse({ error: { message: "unauthorized" } }, 401);
    return sseResponse(['data: {"id":"c","choices":[{"index":0,"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n', "data: [DONE]\n\n"]);
  };
  const result = await sendQwenChat(account, { model: FIXED_MODEL, messages: [{ role: "user", content: "hi" }] }, { stream: false, fetchImpl });
  assert.equal(result.body.choices[0].message.content, "ok");
  assert.equal(refresh, 1);
  assert.equal(mint, 2);
  assert.equal(chat, 2);
  assert.equal(account.token, "device-new12345");
  assert.equal(account.session.access, "maas-token-2");
});

test("Qwen balance, rate-limit, WAF, and expired-auth errors are surfaced distinctly", async () => {
  const account = makeQwenAccount({
    token: "device-acct12345", refreshToken: "refresh-acct12345", expiresAt: Date.now() + 3600000,
    uid: "u-1", formats: { "deepseek-flash": "openai/chat-completions" },
  });
  const mint = async () => jsonResponse({ access_token: "maas-token-123456", session_id: "s", base_url: "https://api1.qwenwork.ai" });

  const balanceErr = await sendQwenChat(account, { model: FIXED_MODEL, messages: [{ role: "user", content: "hi" }] }, {
    fetchImpl: async (input) => String(input).endsWith("/api/desktop-sessions")
      ? mint()
      : jsonResponse({ error: { code: "balance_insufficient", message: "Balance is not enough" } }, 402),
  }).catch((e) => e);
  assert.equal(balanceErr.status, 402);
  assert.equal(balanceErr.code, "balance_insufficient");
  assert.equal(account.exceeded, true);
  assert.equal(account.quotaRemaining, 0);
  assert.equal(isQwenBalanceError(402, "", "balance_insufficient"), true);
  assert.equal(isQwenBalanceError(429, "quota_exceeded", ""), true);
  assert.equal(isQwenBalanceError(429, JSON.stringify({
    error: { code: "balance_insufficient", message: "insufficient balance", type: "insufficient_quota" },
  }), "balance_insufficient"), true);
  assert.equal(isQwenBalanceError(400, "bad", ""), false);

  const quotaAccount = makeQwenAccount({
    token: "device-acct12345", refreshToken: "refresh-acct12345", expiresAt: Date.now() + 3600000,
    uid: "u-1", formats: { "deepseek-flash": "openai/chat-completions" },
  });
  const quotaErr = await sendQwenChat(quotaAccount, { model: FIXED_MODEL, messages: [{ role: "user", content: "hi" }] }, {
    fetchImpl: async (input) => String(input).endsWith("/api/desktop-sessions")
      ? mint()
      : jsonResponse({ error: { code: "balance_insufficient", message: "insufficient balance", type: "insufficient_quota" } }, 429),
  }).catch((e) => e);
  assert.equal(quotaErr.status, 429);
  assert.equal(quotaErr.code, "balance_insufficient");
  assert.match(quotaErr.message, /insufficient balance/i);
  assert.equal(quotaAccount.exceeded, true);
  assert.equal(quotaAccount.quotaRemaining, 0);

  const rateErr = await sendQwenChat(account, { model: FIXED_MODEL, messages: [{ role: "user", content: "hi" }] }, {
    fetchImpl: async (input) => String(input).endsWith("/api/desktop-sessions")
      ? mint()
      : jsonResponse({ error: { message: "Too many requests" } }, 429, { "Retry-After": "30" }),
  }).catch((e) => e);
  assert.equal(rateErr.status, 429);

  const wafErr = await sendQwenChat(account, { model: FIXED_MODEL, messages: [{ role: "user", content: "hi" }] }, {
    fetchImpl: async (input) => String(input).endsWith("/api/desktop-sessions")
      ? mint()
      : new Response("<html>challenge</html>", { status: 200, headers: { "Content-Type": "text/html" } }),
  }).catch((e) => e);
  assert.equal(wafErr.code, "waf_challenge");
  assert.equal(wafErr.status, 502);

  const relogin = makeQwenAccount({
    token: "device-acct12345", refreshToken: "", expiresAt: Date.now() + 3600000,
    uid: "u-1", formats: { "deepseek-flash": "openai/chat/completions" },
  });
  const authErr = await sendQwenChat(relogin, { model: FIXED_MODEL, messages: [{ role: "user", content: "hi" }] }, {
    fetchImpl: async (input) => String(input).endsWith("/api/desktop-sessions")
      ? jsonResponse({ access_token: "maas-token-123456", session_id: "s", base_url: "https://api1.qwenwork.ai" })
      : jsonResponse({ error: { message: "unauthorized" } }, 401),
  }).catch((e) => e);
  assert.equal(authErr.status, 401);
  assert.match(authErr.message, /sign in again/i);
  assert.equal(relogin.needsRelogin, true);
});

test("QwenWork adapter rotates to the second account when the first is out of balance", async () => {
  const provider = PROVIDER_BY_ID.get("qwenwork");
  const state = normalizeState({
    accounts: {
      qwenwork: [
        makeQwenAccount({ token: "device-one12345", refreshToken: "refresh-one12345", expiresAt: Date.now() + 3600000, uid: "u1", name: "One" }, { id: "acc_one", label: "One" }),
        makeQwenAccount({ token: "device-two12345", refreshToken: "refresh-two12345", expiresAt: Date.now() + 3600000, uid: "u2", name: "Two" }, { id: "acc_two", label: "Two" }),
      ],
    },
  });
  for (const a of state.accounts.qwenwork) a.formats = { "deepseek-flash": "openai/chat/completions" };
  let chats = 0;
  const fetchImpl = async (input, init) => {
    const url = String(input);
    if (url.endsWith("/api/desktop-sessions")) {
      const uid = init.headers.authorization.endsWith("device-one12345") ? "u1" : "u2";
      return jsonResponse({ access_token: `maas-${uid}-token`, session_id: `s-${uid}`, base_url: "https://api1.qwenwork.ai" });
    }
    chats += 1;
    if (chats === 1) return jsonResponse({ error: { code: "balance_insufficient", message: "out of credits" } }, 402);
    return sseResponse(['data: {"id":"c","choices":[{"index":0,"delta":{"content":"second"},"finish_reason":"stop"}]}\n\n', "data: [DONE]\n\n"]);
  };
  const adapter = createQwenWorkAdapter(provider, {
    getState: () => state,
    saveState: () => {},
    paceGate: new PaceGate(),
    fetchImpl,
  });
  const first = await adapter.call({ model: "deepseek-flash", messages: [{ role: "user", content: "hi" }] }, { stream: false, accountId: "acc_one" }).catch((e) => e);
  assert.equal(first.status, 402);
  state.accounts.qwenwork[0].cooldownUntil = Date.now() + 600000;
  const second = await adapter.call({ model: "deepseek-flash", messages: [{ role: "user", content: "hi" }] }, { stream: false, accountId: "acc_two" });
  assert.equal(second.body.choices[0].message.content, "second");
  const without = await adapter.call({ model: "deepseek-flash", messages: [{ role: "user", content: "hi" }] }, { stream: false });
  // acc_one is in cooldown after the 402, so the adapter naturally picks acc_two.
  assert.equal(without.accountId, "acc_two");
});

test("QwenWork integration: router tries the next account after a balance error", async () => {
  const { createFreeGate } = await import("../src/server.js");
  const previousDir = process.env.FREEGATE_DATA_DIR;
  const previousFetch = globalThis.fetch;
  const dir = mkdtempSync(join(tmpdir(), "fg-qwen-"));
  process.env.FREEGATE_DATA_DIR = dir;
  let core = null;
  try {
    const state = normalizeState({
      port: 5900 + Math.floor(Math.random() * 80),
      disabledProviders: PROVIDERS.filter((p) => p.id !== "qwenwork").map((p) => p.id),
      accounts: {
        qwenwork: [
          makeQwenAccount({ token: "device-one12345", refreshToken: "refresh-one12345", expiresAt: Date.now() + 3600000, uid: "u1", name: "One" }, { id: "acc_one", label: "One" }),
          makeQwenAccount({ token: "device-two12345", refreshToken: "refresh-two12345", expiresAt: Date.now() + 3600000, uid: "u2", name: "Two" }, { id: "acc_two", label: "Two" }),
        ],
      },
    });
    for (const a of state.accounts.qwenwork) a.formats = { "deepseek-flash": "openai/chat/completions" };
    let live = state;
    let chats = 0;
    globalThis.fetch = async (input, init = {}) => {
      const url = String(input?.url || input);
      if (url.endsWith("/api/desktop-sessions")) {
        const uid = init.headers?.authorization?.endsWith("device-one12345") ? "u1" : "u2";
        return jsonResponse({ access_token: `maas-${uid}-token`, session_id: `s-${uid}`, base_url: "https://api1.qwenwork.ai" });
      }
      if (url === "https://api1.qwenwork.ai/v1/chat/completions") {
        chats += 1;
        if (chats === 1) return jsonResponse({ error: { code: "balance_insufficient", message: "out of credits" } }, 402);
        return sseResponse([
          'data: {"id":"chat","choices":[{"index":0,"delta":{"content":"routed"},"finish_reason":"stop"}],"usage":{"prompt_tokens":1,"completion_tokens":1,"total_tokens":2}}\n\n',
          "data: [DONE]\n\n",
        ]);
      }
      return previousFetch(input, init);
    };
    core = await createFreeGate({ getState: () => live, setState: (n) => { live = n; } });
    const port = core.api().port;
    const res = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + live.token },
      body: JSON.stringify({ model: FIXED_MODEL, messages: [{ role: "user", content: "hi" }] }),
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.model, FIXED_MODEL);
    assert.equal(body.choices[0].message.content, "routed");
    assert.equal(chats, 2);
    assert.equal(live.accounts.qwenwork[0].exceeded, true);
    assert.equal(live.accounts.qwenwork[0].quotaRemaining, 0);
    assert.ok(Number(live.accounts.qwenwork[0].cooldownUntil) > Date.now());
  } finally {
    try { await core?.stop(); } catch {}
    globalThis.fetch = previousFetch;
    if (previousDir === undefined) delete process.env.FREEGATE_DATA_DIR;
    else process.env.FREEGATE_DATA_DIR = previousDir;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("QwenWork account test is read-only and never sends a chat request", async () => {
  const { createFreeGate } = await import("../src/server.js");
  const previousDir = process.env.FREEGATE_DATA_DIR;
  const previousFetch = globalThis.fetch;
  const dir = mkdtempSync(join(tmpdir(), "fg-qwen-test-"));
  process.env.FREEGATE_DATA_DIR = dir;
  let core = null;
  const requests = [];
  try {
    const state = normalizeState({
      port: 6000 + Math.floor(Math.random() * 100),
      disabledProviders: PROVIDERS.filter((p) => p.id !== "qwenwork").map((p) => p.id),
      accounts: {
        qwenwork: [makeQwenAccount({
          token: "device-test12345", refreshToken: "refresh-test12345", expiresAt: Date.now() + 3600000,
          uid: "test-user", name: "Test User",
        }, { id: "acc_test", label: "Test" })],
      },
    });
    let live = state;
    let remaining = 123;
    const fetchImpl = async (input, init = {}) => {
      const url = String(input?.url || input);
      requests.push({ url, method: init.method || "GET" });
      if (url.endsWith("/api/v1/adapter/user/account-context?include=user,plan,quota")) {
        return jsonResponse({ data: { plan: { name: "Free" }, quota: { remaining, total: 500 } } });
      }
      if (url.endsWith("/api/desktop/chat-modes")) return jsonResponse({ catalog: [{ key: "deepseek-flash", enable: true }] });
      if (url.endsWith("/api/v1/adapter/user/balance")) return jsonResponse({ data: { balance: 123 } });
      return previousFetch(input, init);
    };
    globalThis.fetch = fetchImpl;
    core = await createFreeGate({ getState: () => live, setState: (next) => { live = next; } });
    const prereq = await core.handleIpc("prerequisites-status");
    assert.ok(prereq.items.some((item) => item.id === "node-runtime" && item.installed));
    assert.equal(core.api().prerequisites.items.length, prereq.items.length);
    const result = await core.runLiveTest("qwenwork", "acc_test");
    assert.equal(result.ok, true);
    assert.equal(result.selectedModel, "");
    assert.equal(result.models[0].readOnly, true);
    assert.equal(result.models[0].model, "Read-only account check");
    assert.match(result.models[0].detail, /123 credits remain/);
    assert.equal(live.accounts.qwenwork[0].quotaRemaining, 123);
    assert.equal(live.accounts.qwenwork[0].plan, "Free");
    remaining = 0;
    const limited = await core.runLiveTest("qwenwork", "acc_test");
    assert.equal(limited.ok, false);
    assert.equal(limited.accounts[0].models[0].limited, true);
    assert.match(limited.accounts[0].models[0].detail, /access limited/i);
    assert.match(limited.accounts[0].models[0].detail, /balance_insufficient/);
    assert.equal(live.accounts.qwenwork[0].exceeded, true);
    assert.equal(live.accounts.qwenwork[0].errorReason, "Insufficient credits");
    assert.ok(requests.length >= 6);
    assert.ok(requests.every((request) => request.method === "GET"));
    assert.equal(requests.some((request) => request.url.includes("desktop-sessions")), false);
    assert.equal(requests.some((request) => request.url.includes("/v1/chat/completions")), false);
  } finally {
    try { await core?.stop(); } catch {}
    globalThis.fetch = previousFetch;
    if (previousDir === undefined) delete process.env.FREEGATE_DATA_DIR;
    else process.env.FREEGATE_DATA_DIR = previousDir;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("QwenWork cooldown recheck refreshes exhausted quota without sending a completion", async () => {
  const { createFreeGate } = await import("../src/server.js");
  const previousDir = process.env.FREEGATE_DATA_DIR;
  const previousFetch = globalThis.fetch;
  const dir = mkdtempSync(join(tmpdir(), "fg-qwen-recheck-"));
  process.env.FREEGATE_DATA_DIR = dir;
  let core = null;
  let completions = 0;
  try {
    const state = normalizeState({
      port: 6200 + Math.floor(Math.random() * 100),
      disabledProviders: PROVIDERS.filter((p) => p.id !== "qwenwork").map((p) => p.id),
      accounts: {
        qwenwork: [{
          ...makeQwenAccount({
            token: "device-empty12345", refreshToken: "refresh-empty12345", expiresAt: Date.now() + 3600000,
            uid: "empty-user", name: "Empty",
          }, { id: "acc_empty_recheck", label: "Empty" }),
          quotaRemaining: 0,
          exceeded: true,
          cooldownUntil: Date.now() + 600000,
          lastStatus: "error",
          lastError: "balance insufficient",
        }],
      },
    });
    let live = state;
    globalThis.fetch = async (input) => {
      const url = String(input?.url || input);
      if (url.endsWith("/api/v1/adapter/user/account-context?include=user,plan,quota")) {
        return jsonResponse({ data: { plan: { name: "Free" }, quota: { remaining: 0, total: 500 } } });
      }
      if (url.endsWith("/api/desktop/chat-modes")) return jsonResponse({ data: [] });
      if (url.endsWith("/api/v1/adapter/user/balance")) return jsonResponse({ data: { balance: 0 } });
      if (url.endsWith("/api/desktop-sessions")) {
        return jsonResponse({ access_token: "maas-empty-token", session_id: "session-empty", base_url: "https://api1.qwenwork.ai" });
      }
      if (url.endsWith("/v1/chat/completions")) completions += 1;
      return previousFetch(input);
    };
    core = await createFreeGate({ getState: () => live, setState: (next) => { live = next; } });
    await core.recheckCooled();
    assert.equal(completions, 0);
    assert.equal(live.accounts.qwenwork[0].quotaRemaining, 0);
    assert.equal(live.accounts.qwenwork[0].exceeded, true);
  } finally {
    try { await core?.stop(); } catch {}
    globalThis.fetch = previousFetch;
    if (previousDir === undefined) delete process.env.FREEGATE_DATA_DIR;
    else process.env.FREEGATE_DATA_DIR = previousDir;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("QwenWork cooldown recheck recovers a cooled account read-only and never sends a model probe", async () => {
  const { createFreeGate } = await import("../src/server.js");
  const previousDir = process.env.FREEGATE_DATA_DIR;
  const previousFetch = globalThis.fetch;
  const dir = mkdtempSync(join(tmpdir(), "fg-qwen-recheck-ro-"));
  process.env.FREEGATE_DATA_DIR = dir;
  let core = null;
  let completions = 0;
  let sessions = 0;
  let reads = 0;
  try {
    const state = normalizeState({
      port: 6300 + Math.floor(Math.random() * 100),
      disabledProviders: PROVIDERS.filter((p) => p.id !== "qwenwork").map((p) => p.id),
      accounts: {
        qwenwork: [{
          ...makeQwenAccount({
            token: "device-cool12345", refreshToken: "refresh-cool12345", expiresAt: Date.now() + 3600000,
            uid: "cool-user", name: "Cool",
          }, { id: "acc_cool_recheck", label: "Cool" }),
          quotaRemaining: 100,
          exceeded: false,
          cooldownUntil: Date.now() + 600000,
          lastStatus: "error",
          lastError: "QwenWork upstream HTTP 502",
          errorKind: "transient",
        }],
      },
    });
    let live = state;
    globalThis.fetch = async (input) => {
      const url = String(input?.url || input);
      if (url.endsWith("/api/v1/adapter/user/account-context?include=user,plan,quota")) {
        reads += 1;
        return jsonResponse({ data: { plan: { name: "Free" }, quota: { remaining: 100, total: 500 } } });
      }
      if (url.endsWith("/api/desktop/chat-modes")) return jsonResponse({ data: [] });
      if (url.endsWith("/api/v1/adapter/user/balance")) return jsonResponse({ data: { balance: 100 } });
      if (url.endsWith("/api/desktop-sessions")) {
        sessions += 1;
        return jsonResponse({ access_token: "maas-cool-token", session_id: "session-cool", base_url: "https://api1.qwenwork.ai" });
      }
      if (url.endsWith("/v1/chat/completions")) { completions += 1; return jsonResponse({}); }
      return previousFetch(input);
    };
    core = await createFreeGate({ getState: () => live, setState: (next) => { live = next; } });
    await core.recheckCooled();
    assert.ok(reads >= 1, "the recheck must refresh quota read-only");
    assert.equal(completions, 0, "a QwenWork recheck must never send a chat completion");
    assert.equal(sessions, 0, "a QwenWork recheck must never mint a desktop model session");
    const acc = live.accounts.qwenwork[0];
    assert.equal(acc.lastStatus, "ok");
    assert.equal(acc.lastError, "");
    assert.equal(acc.cooldownUntil, 0);
    assert.equal(acc.quotaRemaining, 100);
  } finally {
    try { await core?.stop(); } catch {}
    globalThis.fetch = previousFetch;
    if (previousDir === undefined) delete process.env.FREEGATE_DATA_DIR;
    else process.env.FREEGATE_DATA_DIR = previousDir;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("QwenWork cooldown recheck trusts the refreshed quota instead of a stale positive balance", async () => {
  const { createFreeGate } = await import("../src/server.js");
  const previousDir = process.env.FREEGATE_DATA_DIR;
  const previousFetch = globalThis.fetch;
  const dir = mkdtempSync(join(tmpdir(), "fg-qwen-recheck-stale-"));
  process.env.FREEGATE_DATA_DIR = dir;
  let core = null;
  let completions = 0;
  let sessions = 0;
  try {
    const cooldownUntil = Date.now() + 600000;
    const state = normalizeState({
      port: 6400 + Math.floor(Math.random() * 100),
      disabledProviders: PROVIDERS.filter((p) => p.id !== "qwenwork").map((p) => p.id),
      accounts: {
        qwenwork: [{
          ...makeQwenAccount({
            token: "device-stale12345", refreshToken: "refresh-stale12345", expiresAt: Date.now() + 3600000,
            uid: "stale-user", name: "Stale",
          }, { id: "acc_stale_recheck", label: "Stale" }),
          quotaRemaining: 50,
          exceeded: false,
          cooldownUntil,
          lastStatus: "error",
          lastError: "balance_insufficient",
        }],
      },
    });
    let live = state;
    globalThis.fetch = async (input) => {
      const url = String(input?.url || input);
      if (url.endsWith("/api/v1/adapter/user/account-context?include=user,plan,quota")) {
        return jsonResponse({ data: { plan: { name: "Free" }, quota: { remaining: 0, total: 500, exceeded: true } } });
      }
      if (url.endsWith("/api/desktop/chat-modes")) return jsonResponse({ data: [] });
      if (url.endsWith("/api/v1/adapter/user/balance")) return jsonResponse({ data: { balance: 0 } });
      if (url.endsWith("/api/desktop-sessions")) {
        sessions += 1;
        return jsonResponse({ access_token: "maas-stale-token", session_id: "session-stale", base_url: "https://api1.qwenwork.ai" });
      }
      if (url.endsWith("/v1/chat/completions")) { completions += 1; return jsonResponse({}); }
      return previousFetch(input);
    };
    core = await createFreeGate({ getState: () => live, setState: (next) => { live = next; } });
    await core.recheckCooled();
    assert.equal(completions, 0, "a zero-credit account must never be probed with a model request");
    assert.equal(sessions, 0, "a zero-credit account must never get a desktop model session");
    const acc = live.accounts.qwenwork[0];
    assert.equal(acc.quotaRemaining, 0);
    assert.equal(acc.exceeded, true);
    assert.equal(acc.cooldownUntil, cooldownUntil, "an account that is still limited keeps its cooldown");
  } finally {
    try { await core?.stop(); } catch {}
    globalThis.fetch = previousFetch;
    if (previousDir === undefined) delete process.env.FREEGATE_DATA_DIR;
    else process.env.FREEGATE_DATA_DIR = previousDir;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("router tries a usable QwenWork account before one marked out of quota", async () => {
  const state = normalizeState({
    disabledProviders: PROVIDERS.filter((p) => p.id !== "qwenwork").map((p) => p.id),
    accounts: {
      qwenwork: [
        { ...makeQwenAccount({ token: "device-empty12345", refreshToken: "refresh-empty12345", expiresAt: Date.now() + 3600000, uid: "empty" }, { id: "acc_empty", label: "Empty" }), quotaRemaining: 0, exceeded: true },
        { ...makeQwenAccount({ token: "device-good12345", refreshToken: "refresh-good12345", expiresAt: Date.now() + 3600000, uid: "good" }, { id: "acc_good", label: "Good" }), quotaRemaining: 20, exceeded: false },
      ],
    },
  });
  const called = [];
  const adapter = {
    async status() { return { ready: true, auth: true, accountCount: 2 }; },
    async call(_body, { accountId }) {
      called.push(accountId);
      return {
        accountId,
        body: { id: "chat", choices: [{ message: { content: "ok" }, finish_reason: "stop" }] },
      };
    },
  };
  const noop = () => {};
  const router = createRouter({
    adapters: new Map([["qwenwork", adapter]]),
    getState: () => state,
    saveState: noop,
    paceGate: new PaceGate(),
    log: { info: noop, warn: noop, request: noop },
    emit: noop,
  });
  const server = createServer((req, res) => router.handleChat(req, res));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const port = server.address().port;
    const response = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: FIXED_MODEL, messages: [{ role: "user", content: "hi" }] }),
    });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).choices[0].message.content, "ok");
    assert.deepEqual(called, ["acc_good"]);
    const qwen = (await router.snapshot()).find((p) => p.id === "qwenwork");
    assert.equal(qwen.accounts.find((a) => a.id === "acc_empty").state, "limited");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("panel sanitization strips QwenWork refresh tokens and session access tokens", () => {
  const state = normalizeState({
    token: "fg-local-secret-token-123456",
    accounts: {
      qwenwork: [{
        ...makeQwenAccount({ token: "device-account-secret-123456", refreshToken: "refresh-account-secret-123456", expiresAt: Date.now(), uid: "u1" }),
        session: { id: "s1", access: "maas-session-secret-123456", base: "https://api1.qwenwork.ai", expiresAt: Date.now() },
        lastError: "failed with device-account-secret-123456 and refresh-account-secret-123456",
      }],
    },
  });
  const clean = sanitizeForPanel({
    providers: [{
      id: "qwenwork",
      accounts: [{
        id: state.accounts.qwenwork[0].id,
        label: "Qwen",
        token: state.accounts.qwenwork[0].token,
        refreshToken: state.accounts.qwenwork[0].refreshToken,
        session: state.accounts.qwenwork[0].session,
        lastError: state.accounts.qwenwork[0].lastError,
        uid: "u1",
      }],
    }],
    logs: [{ message: "token device-account-secret-123456 refresh-account-secret-123456 maas-session-secret-123456" }],
  }, state);
  const account = clean.providers[0].accounts[0];
  assert.equal(account.token, undefined);
  assert.equal(account.refreshToken, undefined);
  assert.equal(account.session, undefined);
  assert.equal(account.uid, undefined);
  assert.match(account.keyMasked, /^de/);
  const serialized = JSON.stringify(clean);
  for (const secret of ["device-account-secret-123456", "refresh-account-secret-123456", "maas-session-secret-123456"]) {
    assert.equal(serialized.includes(secret), false, `leaked ${secret}`);
  }
});

test("QwenWork accounts upsert by uid and preserve unrelated providers", () => {
  const state = normalizeState({ accounts: { megaseek: [{ id: "m1", token: "key" }] } });
  const first = upsertQwenAccount(state, { token: "device-a12345678", refreshToken: "refresh-a12345678", expiresAt: Date.now() + 3600000, uid: "u1", name: "A", email: "a@example.com" });
  assert.equal(state.accounts.qwenwork.length, 1);
  assert.equal(state.accounts.megaseek.length, 1);
  const again = upsertQwenAccount(state, { token: "device-b12345678", refreshToken: "refresh-b12345678", expiresAt: Date.now() + 3600000, uid: "u1", name: "A2" });
  assert.equal(again.id, first.id);
  assert.equal(state.accounts.qwenwork.length, 1);
  assert.equal(again.token, "device-b12345678");
  assert.equal(again.name, "A2");
  assert.equal(again.enabled, true);
});

test("verification code and trusted link extraction ignore untrusted hosts", () => {
  assert.equal(extractVerificationCode({ subject: "Your verification code", body: "<p>Your code is <b>482913</b></p>" }), "482913");
  assert.equal(extractVerificationCode({ subject: "Login code", body: "Code: 123456" }), "123456");
  assert.equal(extractVerificationCode({ subject: "Hello", body: "No code 12345 here" }), "");
  assert.equal(
    extractTrustedVerifyLink({ body: "Verify: https://qwenwork.ai/verify-email?token=abc123." }),
    "https://qwenwork.ai/verify-email?token=abc123",
  );
  assert.equal(extractTrustedVerifyLink({ body: "https://qwenwork.ai.evil.com/verify?token=1" }), "");
  assert.equal(extractTrustedVerifyLink({ body: "https://evil.com/verify?token=1" }), "");
  assert.equal(extractTrustedVerifyLink({ body: "http://qwenwork.ai/verify?token=1" }), "");
});

test("temp.tf allocation and inbox parsing use the expected API shape", async () => {
  const seen = [];
  const fetchImpl = async (input, init = {}) => {
    seen.push({ url: String(input), init });
    if (String(input).includes("/account?")) return jsonResponse({ email: "demo@outlook.com" });
    return jsonResponse({
      data: [
        { id: "1", from: "old@qwenwork.ai", subject: "Old", date: "2026-01-01T00:00:00Z", body: "111111" },
        { id: "2", from: "no-reply@qwenwork.ai", subject: "Verify your email", date: "2026-01-02T00:00:00Z", body: "<p>Your code is 765432</p>" },
      ],
      totalReceived: 2,
    });
  };
  assert.equal(await allocateTempTfEmail(fetchImpl), "demo@outlook.com");
  assert.match(seen[0].url, /^https:\/\/temp\.tf\/api\/account\?dot=1&plus=1&providers=outlook,hotmail,gmail,high\.edu\.pl$/);
  assert.equal(seen[0].init.headers.origin, "https://temp.tf");
  assert.equal(await allocateTempTfEmail(fetchImpl, { providers: ["high.edu.pl"] }), "demo@outlook.com");
  assert.match(seen[1].url, /^https:\/\/temp\.tf\/api\/account\?dot=1&plus=1&providers=high\.edu\.pl$/);
  const msg = await checkTempTfInbox(fetchImpl, "demo@outlook.com", { since: Date.parse("2026-01-01T12:00:00Z") });
  assert.equal(msg.id, "2");
  assert.equal(extractVerificationCode(msg), "765432");
  assert.equal(seen[2].init.method, "POST");
  assert.deepEqual(JSON.parse(seen[2].init.body), { email: "demo@outlook.com", wait: false });
  const parsed = parseTempTfMessages({ data: [{ id: "a", date: "2026-01-01T00:00:00Z" }, { id: "b", date: "2026-01-03T00:00:00Z" }] });
  assert.deepEqual(parsed.map((m) => m.id), ["b", "a"]);
});

test("signup driver asks for a real click on the terms checkbox, then submits once", () => {
  const roleBox = el("button", { role: "checkbox", "aria-checked": "false", "data-state": "unchecked", id: "_r_8_" }, {
    rect: { x: 411, y: 660, width: 16, height: 16 },
  });
  const nativeBox = el("input", { type: "checkbox" }, { rect: { x: 395, y: 660, width: 16, height: 16 }, style: { opacity: "0" } });
  // The real page wraps the widget in an empty div inside the label, so the
  // terms wording is only visible on the label itself.
  const wrapper = el("div", { "data-slot": "checkbox-wrapper" }, {
    rect: { x: 411, y: 660, width: 16, height: 16 },
    children: [roleBox, nativeBox],
  });
  const label = el("label", { for: "_r_8_" }, {
    rect: { x: 411, y: 660, width: 414, height: 32 },
    children: [wrapper, el("span", {}, { text: "I have read and agree to the QwenWork Terms of Service and Privacy Policy." })],
  });
  const email = el("input", { type: "email", name: "email", id: "international-auth-email", placeholder: "Enter your email" }, {
    rect: { x: 411, y: 500, width: 400, height: 44 },
  });
  const submit = el("button", { type: "submit" }, { text: "Continue with email", rect: { x: 411, y: 560, width: 400, height: 44 } });
  const body = el("div", {}, {
    text: "Welcome to QwenWork Continue with email If this email isn't registered, a QwenWork account will be created automatically.",
    children: [email, submit, label],
  });
  const dom = createFakeDom({ body });
  const values = { email: "person@example.com", password: "", name: "" };
  const apply = (result) => {
    if (!result?.click) return;
    dom.document.elementFromPoint(result.click.x, result.click.y)?.click();
  };

  const first = runDriver(dom, pageDriverScript(values, {}));
  assert.equal(first.action, "terms_checked", "the terms box must be ticked before any submit");
  assert.equal(email.value, "person@example.com", "the email is filled in the same pass");
  assert.equal(roleBox.getAttribute("aria-checked"), "false", "the driver must not fake the click itself");
  assert.equal(submit.clicks, 0);

  // A second pass without the click landing must still refuse to submit.
  const retry = runDriver(dom, pageDriverScript(values, first.state));
  assert.equal(retry.action, "terms_checked");
  assert.equal(submit.clicks, 0, "never submit while the terms box is unchecked");
  apply(first);
  assert.equal(roleBox.getAttribute("aria-checked"), "true");
  assert.equal(nativeBox.checked, true);

  const second = runDriver(dom, pageDriverScript(values, first.state));
  assert.equal(second.action, "submitted");
  assert.equal(second.state.submittedForm, true);
  apply(second);
  assert.equal(submit.clicks, 1);

  const third = runDriver(dom, pageDriverScript(values, second.state));
  assert.equal(third.action, "idle");
  assert.equal(submit.clicks, 1, "the form must not be submitted twice");
});

test("signup driver picks the personal onboarding option, never the business one", () => {
  const personalRadio = el("input", { type: "radio", name: "usage" }, { rect: { x: 420, y: 300, width: 16, height: 16 } });
  const businessRadio = el("input", { type: "radio", name: "usage" }, { rect: { x: 620, y: 300, width: 16, height: 16 } });
  const personalCard = el("div", { class: "card personal" }, {
    rect: { x: 410, y: 290, width: 180, height: 80 },
    children: [personalRadio, el("span", {}, { text: "For personal use" })],
  });
  const businessCard = el("div", { class: "card business" }, {
    rect: { x: 610, y: 290, width: 180, height: 80 },
    children: [businessRadio, el("span", {}, { text: "For business use" })],
  });
  // The wrapper text also starts with the personal wording, which is the trap:
  // clicking its centre would land between the two cards.
  const wrapper = el("div", { class: "options" }, {
    rect: { x: 410, y: 290, width: 380, height: 80 },
    children: [personalCard, businessCard],
  });
  const next = el("button", { type: "submit" }, { text: "Continue", rect: { x: 410, y: 400, width: 380, height: 44 } });
  const body = el("div", {}, { text: "How will you use QwenWork? Choose how you'd like to get started", children: [wrapper, next] });
  const dom = createFakeDom({ body, url: "https://qwenwork.ai/signin?onboarding=1" });
  const apply = (result) => {
    if (!result?.click) return;
    dom.document.elementFromPoint(result.click.x, result.click.y)?.click();
  };

  const first = runDriver(dom, pageDriverScript({ email: "person@example.com" }, {}));
  assert.equal(first.action, "onboarding_personal");
  const inside = (box, point) => point.x >= box.rect.x && point.x <= box.rect.x + box.rect.width
    && point.y >= box.rect.y && point.y <= box.rect.y + box.rect.height;
  assert.ok(inside(personalCard, first.click), "the click must land inside the personal card");
  assert.equal(inside(businessCard, first.click), false, "the business card must never be clicked");
  assert.equal(next.clicks, 0, "no continue before the personal option is chosen");
  apply(first);
  assert.equal(personalRadio.checked, true);
  assert.equal(businessRadio.checked, false);

  const second = runDriver(dom, pageDriverScript({ email: "person@example.com" }, first.state));
  assert.equal(second.action, "onboarding_next");
  assert.equal(second.state.onboardingSteps, 1);
  apply(second);
  assert.equal(next.clicks, 1);
});

test("signup driver uses the real radio-button option shape, not its inner text", () => {
  const personalOption = el("button", { role: "radio", "aria-checked": "false", type: "button" }, {
    rect: { x: 423, y: 237, width: 390, height: 96 },
    children: [el("span", { id: "international-auth-purpose-personal" }, { text: "For personal use", rect: { x: 472, y: 254, width: 233, height: 20 } }),
      el("span", {}, { text: "Work on your own tasks and projects.", rect: { x: 472, y: 274, width: 233, height: 20 } })],
  });
  const businessOption = el("button", { role: "radio", "aria-checked": "false", type: "button" }, {
    rect: { x: 423, y: 345, width: 390, height: 96 },
    children: [el("span", { id: "international-auth-purpose-business" }, { text: "For business use", rect: { x: 472, y: 362, width: 289, height: 20 } }),
      el("span", {}, { text: "Create an organization to work with your team.", rect: { x: 472, y: 382, width: 289, height: 20 } })],
  });
  const group = el("div", { role: "radiogroup" }, { rect: { x: 423, y: 237, width: 390, height: 204 }, children: [personalOption, businessOption] });
  const next = el("button", { type: "submit" }, { text: "Continue", rect: { x: 423, y: 460, width: 390, height: 44 } });
  const body = el("div", {}, { text: "How will you use QwenWork? Choose how you'd like to get started.", children: [group, next] });
  const dom = createFakeDom({ body, url: "https://qwenwork.ai/signin?onboarding=1" });
  const apply = (result) => {
    if (!result?.click) return;
    const hit = dom.document.elementFromPoint(result.click.x, result.click.y);
    hit?.click();
    return hit;
  };

  const first = runDriver(dom, pageDriverScript({ email: "person@example.com" }, {}));
  assert.equal(first.action, "onboarding_personal");
  const hit = apply(first);
  const ancestors = (node) => { const out = []; let n = node; while (n) { out.push(n); n = n.parentElement; } return out; };
  assert.ok(ancestors(hit).includes(personalOption), "the click must land inside the personal option");
  assert.equal(ancestors(hit).includes(businessOption), false, "the business option must never be clicked");
  assert.equal(personalOption.getAttribute("aria-checked"), "true");
  assert.equal(businessOption.getAttribute("aria-checked"), "false");
  assert.equal(next.clicks, 0);

  const second = runDriver(dom, pageDriverScript({ email: "person@example.com" }, first.state));
  assert.equal(second.action, "onboarding_next");
  apply(second);
  assert.equal(next.clicks, 1);
});

test("signup driver never continues a purpose page without a selected personal option", () => {
  const businessOption = el("button", { role: "radio", "aria-checked": "true", type: "button" }, {
    rect: { x: 423, y: 345, width: 390, height: 96 },
    children: [el("span", {}, { text: "For business use", rect: { x: 472, y: 362, width: 289, height: 20 } })],
  });
  const next = el("button", { type: "submit" }, { text: "Continue", rect: { x: 423, y: 460, width: 390, height: 44 } });
  const body = el("div", {}, {
    text: "How will you use QwenWork? Choose how you'd like to get started. For business use Create an organization to work with your team.",
    children: [el("div", { role: "radiogroup" }, { rect: { x: 423, y: 345, width: 390, height: 96 }, children: [businessOption] }), next],
  });
  const dom = createFakeDom({ body, url: "https://qwenwork.ai/signin?onboarding=1" });
  const result = runDriver(dom, pageDriverScript({ email: "person@example.com" }, {}));
  assert.equal(result.action, "onboarding_blocked");
  assert.equal(next.clicks, 0, "continue must not be pressed while only business is selected");
});

test("signup driver continues other onboarding steps that have no purpose question", () => {
  const next = el("button", { type: "submit" }, { text: "Continue", rect: { x: 423, y: 460, width: 390, height: 44 } });
  const body = el("div", {}, { text: "Tell us about your work", children: [next] });
  const dom = createFakeDom({ body, url: "https://qwenwork.ai/signin?onboarding=1" });
  const result = runDriver(dom, pageDriverScript({ email: "person@example.com" }, {}));
  assert.equal(result.action, "onboarding_next");
});

test("signup driver switches back to personal when business is already selected", () => {
  const personalRadio = el("input", { type: "radio", name: "usage" }, { rect: { x: 420, y: 300, width: 16, height: 16 } });
  const businessRadio = el("input", { type: "radio", name: "usage", checked: "true" }, { rect: { x: 620, y: 300, width: 16, height: 16 } });
  const personalCard = el("div", {}, { rect: { x: 410, y: 290, width: 180, height: 80 }, children: [personalRadio, el("span", {}, { text: "For personal use" })] });
  const businessCard = el("div", {}, { rect: { x: 610, y: 290, width: 180, height: 80 }, children: [businessRadio, el("span", {}, { text: "For business use" })] });
  const next = el("button", { type: "submit" }, { text: "Continue", rect: { x: 410, y: 400, width: 380, height: 44 } });
  const body = el("div", {}, { text: "How will you use QwenWork?", children: [el("div", {}, { rect: { x: 410, y: 290, width: 380, height: 80 }, children: [personalCard, businessCard] }), next] });
  const dom = createFakeDom({ body, url: "https://qwenwork.ai/signin?onboarding=1" });
  const result = runDriver(dom, pageDriverScript({ email: "person@example.com" }, {}));
  assert.equal(result.action, "onboarding_personal");
  dom.document.elementFromPoint(result.click.x, result.click.y)?.click();
  assert.equal(personalRadio.checked, true);
  assert.equal(businessRadio.checked, false);
});

test("signup driver ignores hidden captcha markup and reports only a visible captcha", () => {
  const email = el("input", { type: "email", name: "email" }, { rect: { x: 411, y: 500, width: 400, height: 44 } });
  const submit = el("button", { type: "submit" }, { text: "Continue with email", rect: { x: 411, y: 560, width: 400, height: 44 } });
  const hiddenPopup = el("div", { id: "aliyunCaptcha-window-popup", class: "aliyunCaptcha-hidden" }, {
    rect: { x: 0, y: 0, width: 0, height: 0 }, style: { display: "none", opacity: "0" },
  });
  const hiddenMask = el("div", { id: "aliyunCaptcha-mask", class: "aliyunCaptcha-hidden" }, {
    rect: { x: 0, y: 0, width: 0, height: 0 }, style: { display: "none", opacity: "0" },
  });
  const hiddenFrame = el("iframe", { src: "" }, { rect: { x: 0, y: 0, width: 0, height: 0 }, style: { display: "none" } });
  const body = el("div", {}, { text: "Welcome to QwenWork Continue with email", children: [email, submit, hiddenPopup, hiddenMask, hiddenFrame] });
  const dom = createFakeDom({ body });
  const first = runDriver(dom, pageDriverScript({ email: "person@example.com" }, {}));
  assert.notEqual(first.action, "captcha", "hidden captcha markup must not block the form");
  assert.equal(first.action, "filled");
  const second = runDriver(dom, pageDriverScript({ email: "person@example.com" }, first.state));
  assert.equal(second.action, "submitted");

  const visiblePopup = el("div", { id: "aliyunCaptcha-window-popup" }, { rect: { x: 400, y: 300, width: 420, height: 320 } });
  const captchaDom = createFakeDom({ body: el("div", {}, { text: "Welcome to QwenWork", children: [email, submit, visiblePopup] }) });
  const captcha = runDriver(captchaDom, pageDriverScript({ email: "person@example.com" }, {}));
  assert.equal(captcha.action, "captcha");
  assert.equal(captcha.click, undefined, "nothing may be clicked while a captcha is on screen");
});

test("signup driver waits for a visible captcha iframe before waiting for the user", () => {
  const email = el("input", { type: "email", name: "email" }, { rect: { x: 411, y: 500, width: 400, height: 44 } });
  const frame = el("iframe", { src: "https://challenges.example.com/captcha" }, { rect: { x: 300, y: 200, width: 300, height: 200 } });
  const body = el("div", {}, { text: "Welcome to QwenWork", children: [email, frame] });
  const result = runDriver(createFakeDom({ body }), pageDriverScript({ email: "person@example.com" }, {}));
  assert.equal(result.action, "captcha");
});

test("signup browser flags hide the automation signal the captcha rejects", () => {
  const args = signupBrowserArgs({ profileDir: "/tmp/profile" });
  assert.ok(args.includes("--disable-blink-features=AutomationControlled"));
  assert.ok(args.includes("--remote-debugging-port=0"));
  assert.ok(args.includes("--user-data-dir=/tmp/profile"));
  assert.equal(args.includes("--headless=new"), false);
  assert.equal(args.some((a) => a.startsWith("--proxy-server=")), false);

  const proxied = signupBrowserArgs({ profileDir: "/tmp/profile", proxy: "socks5://127.0.0.1:1080", headless: true });
  assert.ok(proxied.includes("--proxy-server=socks5://127.0.0.1:1080"));
  assert.ok(proxied.includes("--headless=new"));
  assert.ok(proxied.includes("--disable-blink-features=AutomationControlled"));
});

test("generator options validate bounds and browser discovery honours env overrides", () => {
  const opts = validateGeneratorOptions({ count: 2, concurrency: 1, mode: "auto" });
  assert.equal(opts.mode, "auto");
  assert.equal(opts.runMode, "goal");
  assert.equal(opts.count, 2);
  assert.equal(opts.target, 2);
  assert.equal(opts.attemptLimit, 10);
  assert.equal(opts.timeoutMinutes, 5);
  assert.equal(opts.mailProvider, "temptf");
  assert.equal(opts.autoCredentials, true);
  assert.equal(opts.requireCredits, true);
  assert.equal(opts.headless, false);
  assert.throws(() => validateGeneratorOptions({ count: 0 }), /Target/);
  assert.throws(() => validateGeneratorOptions({ target: 1001 }), /Target/);
  assert.throws(() => validateGeneratorOptions({ concurrency: 6 }), /Concurrency/);
  assert.throws(() => validateGeneratorOptions({ timeoutMinutes: 31 }), /Timeout/);
  assert.throws(() => validateGeneratorOptions({ attemptLimit: 0 }), /Max attempts/);
  assert.throws(() => validateGeneratorOptions({ attemptLimit: 10001 }), /Max attempts/);
  assert.throws(() => validateGeneratorOptions({ cooldownSec: 3601 }), /Slot cooldown/);
  assert.throws(() => validateGeneratorOptions({ failureLimit: 101 }), /Consecutive failure/);
  assert.throws(() => validateGeneratorOptions({ mailProvider: "nope" }), /Email source/);
  assert.throws(() => validateGeneratorOptions({ domain: "not a domain" }), /Mail domain/);
  assert.throws(() => validateGeneratorOptions({ email: "nope" }), /Email/);
  assert.throws(() => validateGeneratorOptions({ password: "x".repeat(201) }), /Password/);
  assert.throws(() => validateGeneratorOptions({ proxy: "ftp://127.0.0.1:21" }), /Proxy URL/);
  assert.throws(() => validateGeneratorOptions({ proxy: "http://user:pass@127.0.0.1:8080" }), /credentials/);
  assert.equal(validateGeneratorOptions({ proxy: "socks5://127.0.0.1:1080" }).proxy, "socks5://127.0.0.1:1080");
  assert.equal(validateGeneratorOptions({ mode: "weird" }).mode, "auto");
  assert.throws(() => validateGeneratorOptions({ mode: "manual", email: "" }), /email/i);
  assert.throws(() => validateGeneratorOptions({ mode: "manual", email: "user@example.com", count: 2 }), /one account/i);
  assert.equal(validateGeneratorOptions({ mode: "manual", email: "user@example.com" }).count, 1);
  const batch = validateGeneratorOptions({ mode: "manual", autoCredentials: true, count: 20, concurrency: 5 });
  assert.equal(batch.count, 20);
  assert.equal(batch.attemptLimit, 20);
  assert.equal(batch.runMode, "attempts");
  assert.throws(() => validateGeneratorOptions({ mode: "manual", autoCredentials: true, count: 21 }), /Count/);
  assert.equal(findBrowserPath({ env: { FREEGATE_BROWSER_PATH: "/custom/chrome" }, exists: (p) => p === "/custom/chrome" }), "/custom/chrome");
  assert.equal(findBrowserPath({ env: {}, platform: "linux", exists: () => false }), "");
});

test("TempMail.lol v3 helpers allocate an inbox and parse messages", async () => {
  const seen = [];
  const fetchImpl = async (url, init = {}) => {
    seen.push({ url: String(url), init });
    if (String(url).endsWith("/inboxes")) {
      return jsonResponse({ address: "inbox@tempmail.lol", token: "inbox-token-1" });
    }
    return jsonResponse({
      emails: [
        { id: "m1", from: "no-reply@qwenwork.ai", subject: "Verify", date: "2026-01-02T00:00:00Z", body: "<p>Your code is 654321</p>" },
      ],
    });
  };
  const inbox = await createTempMailLolInbox(fetchImpl, { apiKey: "tm-key-123" });
  assert.deepEqual(inbox, { email: "inbox@tempmail.lol", token: "inbox-token-1" });
  assert.equal(seen[0].url, "https://api.tempmail.lol/v3/inboxes");
  assert.equal(seen[0].init.method, "POST");
  assert.equal(JSON.parse(seen[0].init.body).toString(), "[object Object]");
  assert.equal(seen[0].init.headers.authorization, "Bearer tm-key-123");
  const msg = await checkTempMailLolInbox(fetchImpl, inbox.token, { apiKey: "tm-key-123" });
  assert.equal(seen[1].url, "https://api.tempmail.lol/v3/inboxes/inbox-token-1/emails");
  assert.equal(extractVerificationCode(msg), "654321");
  await assert.rejects(() => createTempMailLolInbox(fetchImpl, {}), /Save a TempMail\.lol API key first/);
});

test("Cloudflare Mail Worker helper builds the inbox request and reads a code", async () => {
  assert.match(allocateCloudflareEmail("mail.example.com"), /^signup-[0-9a-f]{10}@mail\.example\.com$/);
  assert.throws(() => allocateCloudflareEmail("bad domain"), /not configured/);
  let seenUrl = "";
  let seenHeaders = {};
  const fetchImpl = async (url, init = {}) => {
    seenUrl = String(url);
    seenHeaders = init.headers || {};
    return jsonResponse({ to: "x@mail.example.com", from: "no-reply@qwenwork.ai", subject: "Code", code: "112233", ts: "2026-01-01T00:00:00Z" });
  };
  const msg = await checkCloudflareInbox(fetchImpl, {
    inboxUrl: "https://mail.example.workers.dev/inbox",
    secret: "worker-secret",
    email: "x@mail.example.com",
    since: 12345,
  });
  const u = new URL(seenUrl);
  assert.equal(u.origin + u.pathname, "https://mail.example.workers.dev/inbox");
  assert.equal(u.searchParams.get("to"), "x@mail.example.com");
  assert.equal(u.searchParams.get("kind"), "code");
  assert.equal(u.searchParams.get("k"), "worker-secret");
  assert.equal(seenHeaders["x-inbox-secret"], "worker-secret");
  assert.equal(msg.code, "112233");
  const none = await checkCloudflareInbox(async () => jsonResponse({ error: "none" }), {
    inboxUrl: "https://mail.example.workers.dev/inbox", secret: "worker-secret", email: "x@mail.example.com",
  });
  assert.equal(none, null);
});

test("generator configuration persists non-secret settings and keeps mail secrets private", () => {
  const dir = mkdtempSync(join(tmpdir(), "fg-qwen-config-"));
  try {
    const generator = createQwenWorkGenerator({
      getState: () => normalizeState({}),
      saveState: () => {},
      dataDir: dir,
      platform: "linux",
      env: {},
      exists: () => false,
    });
    let config = generator.getConfig();
    assert.equal(config.auto.target, 5);
    assert.equal(config.mail.tempmailLolKeySet, false);
    config = generator.saveConfig({
      auto: { target: 7, attemptLimit: 20, runMode: "attempts", concurrency: 3, cooldownSec: 12, failureLimit: 4 },
      manual: { count: 3, concurrency: 2, autoCredentials: false, mailProvider: "temptf" },
    });
    assert.equal(config.auto.target, 7);
    assert.equal(config.auto.attemptLimit, 20);
    assert.equal(config.auto.runMode, "attempts");
    assert.equal(config.auto.concurrency, 3);
    assert.equal(config.auto.cooldownSec, 12);
    assert.equal(config.manual.count, 3);
    assert.equal(config.manual.autoCredentials, false);
    const mail = generator.saveEmailConfig({
      provider: "cloudflare",
      domain: "mail.example.com",
      tempTfProviders: ["outlook", "high.edu.pl"],
      tempmailLolApiKey: "tm-secret-key-123",
      cloudflare: {
        inboxUrl: "https://mail.example.workers.dev/inbox",
        secret: "cf-secret-987",
        domains: "mail.example.com, mail2.example.com",
      },
    });
    assert.equal(mail.tempmailLolKeySet, true);
    assert.equal(mail.cloudflare.secretSet, true);
    assert.deepEqual(mail.cloudflare.domains, ["mail.example.com", "mail2.example.com"]);
    assert.deepEqual(mail.tempTfProviders, ["outlook", "high.edu.pl"]);
    assert.throws(
      () => generator.saveEmailConfig({ tempTfProviders: [] }),
      /Select at least one temp\.tf email provider/,
    );
    assert.throws(
      () => generator.saveEmailConfig({ cloudflare: { domains: "mail.example.com, bad domain" } }),
      /Mail domain is invalid/,
    );
    const publicState = generator.publicState();
    assert.equal(JSON.stringify(publicState).includes("tm-secret-key-123"), false);
    assert.equal(JSON.stringify(publicState).includes("cf-secret-987"), false);
    const reloaded = createQwenWorkGenerator({
      getState: () => normalizeState({}),
      saveState: () => {},
      dataDir: dir,
      platform: "linux",
      env: {},
      exists: () => false,
    });
    const cfg2 = reloaded.getConfig();
    assert.equal(cfg2.auto.target, 7);
    assert.equal(cfg2.mail.provider, "cloudflare");
    assert.equal(cfg2.mail.tempmailLolKeySet, true);
    assert.equal(cfg2.mail.cloudflare.secretSet, true);
    assert.equal(cfg2.mail.cloudflare.inboxUrl, "https://mail.example.workers.dev/inbox");
    assert.deepEqual(cfg2.mail.cloudflare.domains, ["mail.example.com", "mail2.example.com"]);
    assert.deepEqual(cfg2.mail.tempTfProviders, ["outlook", "high.edu.pl"]);
    assert.equal(cfg2.manual.mailProvider, "cloudflare");
    const cleared = reloaded.saveEmailConfig({ clearTempMailLolKey: true, cloudflare: { clearSecret: true } });
    assert.equal(cleared.tempmailLolKeySet, false);
    assert.equal(cleared.cloudflare.secretSet, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("generator start preflights email source credentials and invalid control actions report cleanly", () => {
  const dir = mkdtempSync(join(tmpdir(), "fg-qwen-preflight-"));
  try {
    const generator = createQwenWorkGenerator({
      getState: () => normalizeState({}),
      saveState: () => {},
      dataDir: dir,
      platform: "linux",
      env: {},
      exists: (path) => path === "/usr/bin/google-chrome",
    });
    assert.equal(generator.browser(), "/usr/bin/google-chrome");
    assert.throws(
      () => generator.start({ mode: "auto", mailProvider: "tempmail_lol", target: 1, attemptLimit: 1 }),
      /Save a TempMail\.lol API key first/,
    );
    assert.throws(
      () => generator.start({ mode: "auto", mailProvider: "cloudflare", target: 1, attemptLimit: 1 }),
      /Save Cloudflare inbox URL/,
    );
    assert.throws(() => generator.pause(), /No running generator/);
    assert.throws(() => generator.resume(), /No paused or interrupted/);
    assert.equal(generator.reset(), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an interrupted controller is restored as resumable without relaunching work", () => {
  const dir = mkdtempSync(join(tmpdir(), "fg-qwen-recover-"));
  try {
    writeFileSync(join(dir, "qwenwork-generator.json"), JSON.stringify({
      version: 1,
      config: { auto: { target: 9, runMode: "goal" }, manual: {}, mail: {} },
      controller: {
        id: "qwg_recover", status: "running", mode: "auto", runMode: "goal",
        target: 9, attemptLimit: 18, generated: 2, failed: 1, completedAttempts: 3,
        logs: [], attempts: [{ index: 0, status: "complete", email: "a@example.com" }],
        options: { mode: "auto", runMode: "goal", target: 9, attemptLimit: 18 },
        createdAt: 1000, startedAt: 1100,
      },
    }));
    const generator = createQwenWorkGenerator({
      getState: () => normalizeState({}),
      saveState: () => {},
      dataDir: dir,
      platform: "linux",
      env: {},
      exists: () => false,
    });
    const st = generator.publicState();
    assert.equal(st.active, false);
    assert.equal(st.controller.status, "interrupted");
    assert.match(st.controller.reason, /restart/i);
    assert.equal(st.controller.generated, 2);
    assert.equal(st.config.auto.target, 9);
    assert.equal(generator.reset(), true);
    assert.equal(generator.publicState().controller, null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("QwenWork generator discovers an installed system browser by default", () => {
  const generator = createQwenWorkGenerator({
    getState: () => normalizeState({}),
    saveState: () => {},
    dataDir: join(tmpdir(), "fg-qwen-browser-discovery"),
    platform: "linux",
    env: {},
    exists: (path) => path === "/usr/bin/google-chrome",
  });
  assert.equal(generator.browser(), "/usr/bin/google-chrome");
});

test("QwenWork generator points missing-browser users to Prerequisites", () => {
  const generator = createQwenWorkGenerator({
    getState: () => normalizeState({}),
    saveState: () => {},
    dataDir: join(tmpdir(), "fg-qwen-no-browser"),
    platform: "linux",
    env: {},
    exists: () => false,
  });
  assert.throws(() => generator.start({}), /Prerequisites panel/i);
});

test("QwenWork generator detects a browser installed after startup", () => {
  let installed = false;
  const generator = createQwenWorkGenerator({
    getState: () => normalizeState({}),
    saveState: () => {},
    dataDir: join(tmpdir(), "fg-qwen-browser-late"),
    platform: "linux",
    env: {},
    exists: (path) => installed && path === "/usr/bin/chromium",
  });
  assert.equal(generator.browser(), "");
  installed = true;
  assert.equal(generator.browser(), "/usr/bin/chromium");
});

test("prerequisite detection reports bundled runtime and Windows installer capability", () => {
  const status = detectPrerequisites({
    platform: "win32",
    env: { PATH: "C:\\Tools", PATHEXT: ".EXE;.CMD" },
    exists: (path) => path === "C:\\Tools\\winget.exe",
    nodeVersion: "16.20.2",
    nodePath: "C:\\FreeGate\\runtime\\node.exe",
    browserPath: "",
  });
  assert.equal(status.platform, "windows");
  assert.equal(status.packageManager, "winget");
  assert.equal(status.items.find((item) => item.id === "node-runtime").installed, true);
  assert.equal(status.items.find((item) => item.id === "qwenwork-browser").canInstall, true);
  assert.equal(findExecutable("winget", {
    platform: "win32",
    env: { PATH: "C:\\Tools", PATHEXT: ".EXE" },
    exists: (path) => path === "C:\\Tools\\winget.exe",
  }), "C:\\Tools\\winget.exe");
});

test("prerequisite metadata lists every real runtime dependency with status and manual commands", () => {
  const linuxEnv = { PATH: "/usr/bin:/bin" };
  const linuxExists = (p) => ["/usr/bin/apt-get", "/usr/bin/pkexec", "/usr/bin/xdg-open"].includes(p);
  const missing = detectPrerequisites({
    platform: "linux",
    env: linuxEnv,
    exists: linuxExists,
    nodeVersion: "16.20.2",
    nodePath: "/opt/freegate/runtime/node/bin/node",
    browserPath: "",
  });
  const byId = Object.fromEntries(missing.items.map((item) => [item.id, item]));
  assert.deepEqual(Object.keys(byId).sort(), ["node-runtime", "privilege-prompt", "psiphon-client", "qwenwork-browser", "system-package-manager", "url-opener"]);
  assert.equal(byId["node-runtime"].category, "Core");
  assert.equal(byId["node-runtime"].required, true);
  assert.equal(byId["node-runtime"].status, "installed");
  assert.equal(byId["node-runtime"].minVersion, "16.0.0");
  assert.equal(byId["node-runtime"].binaryPath, "/opt/freegate/runtime/node/bin/node");
  assert.equal(byId["qwenwork-browser"].category, "Browser & Automation");
  assert.equal(byId["qwenwork-browser"].status, "missing");
  assert.equal(byId["qwenwork-browser"].installable, true);
  assert.equal(byId["qwenwork-browser"].installStrategy, "apt-get");
  assert.match(byId["qwenwork-browser"].manualCommand, /apt-get install -y chromium/);
  assert.ok(Array.isArray(byId["qwenwork-browser"].usedBy) && byId["qwenwork-browser"].usedBy.includes("Browser sign-in & generator"));
  assert.equal(byId["system-package-manager"].installed, true);
  assert.equal(byId["privilege-prompt"].installed, true);
  assert.equal(byId["url-opener"].installed, true);
  assert.ok(missing.os && typeof missing.os.name === "string");
  assert.equal(missing.runtime.nodeVersion, "16.20.2");

  const noPkexec = detectPrerequisites({
    platform: "linux",
    env: linuxEnv,
    exists: (p) => p === "/usr/bin/apt-get",
    nodeVersion: "16.20.2",
    nodePath: "/opt/freegate/runtime/node/bin/node",
    browserPath: "",
  });
  const browserNoPk = noPkexec.items.find((item) => item.id === "qwenwork-browser");
  assert.equal(browserNoPk.installable, false);
  assert.match(browserNoPk.manualCommand, /apt-get install -y chromium/);
  assert.equal(noPkexec.items.find((item) => item.id === "privilege-prompt").status, "missing");

  const ready = detectPrerequisites({
    platform: "linux",
    env: linuxEnv,
    exists: linuxExists,
    nodeVersion: "16.20.2",
    nodePath: "/opt/freegate/runtime/node/bin/node",
    browserPath: "/usr/bin/chromium",
  });
  const readyBrowser = ready.items.find((item) => item.id === "qwenwork-browser");
  assert.equal(readyBrowser.installed, true);
  assert.equal(readyBrowser.status, "installed");
  assert.equal(readyBrowser.manualCommand, "");
});

test("prerequisite install streams installer output into the job log", async () => {
  let browserReady = false;
  const manager = createPrerequisiteManager({
    platform: "win32",
    env: { PATH: "C:\\Tools", PATHEXT: ".EXE" },
    packageManager: { name: "winget", path: "C:\\Tools\\winget.exe" },
    detect: () => ({
      platform: "windows",
      packageManager: "winget",
      items: [
        { id: "node-runtime", installed: true, canInstall: false },
        { id: "qwenwork-browser", name: "Chrome / Chromium / Edge", installed: browserReady, canInstall: !browserReady, path: browserReady ? "C:\\Chrome\\chrome.exe" : "" },
      ],
    }),
    run: async (command, args, options) => {
      options?.onOutput?.("Downloading Google Chrome...");
      options?.onOutput?.("Successfully installed");
      browserReady = true;
      return { output: "ok", code: 0 };
    },
  });
  manager.install("qwenwork-browser");
  for (let i = 0; i < 40 && manager.status().active; i++) await new Promise((resolve) => setTimeout(resolve, 5));
  const done = manager.status();
  assert.equal(done.job.status, "complete");
  assert.ok(done.job.logs.some((line) => line.includes("winget")));
  assert.ok(done.job.logs.includes("Downloading Google Chrome..."));
  assert.ok(done.job.logs.includes("Successfully installed"));
});

test("Windows prerequisite detection returns Windows tools and no Linux binaries", () => {
  const winEnv = {
    PROGRAMFILES: "C:\\Program Files",
    "PROGRAMFILES(X86)": "C:\\Program Files (x86)",
    LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local",
    PATH: "C:\\Tools;C:\\Windows\\System32",
    PATHEXT: ".EXE;.CMD",
  };
  const chromePath = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
  const wingetPath = "C:\\Tools\\winget.exe";
  const powershellPath = "C:\\Tools\\powershell.exe";
  const winExists = (p) => [chromePath, wingetPath, powershellPath].includes(p);
  const status = detectPrerequisites({
    platform: "win32",
    env: winEnv,
    exists: winExists,
    nodeVersion: "16.20.2",
    nodePath: "C:\\FreeGate\\runtime\\node\\node.exe",
  });
  assert.equal(status.platform, "windows");
  assert.equal(status.packageManager, "winget");
  assert.deepEqual(status.items.map((item) => item.id).sort(), ["node-runtime", "powershell", "psiphon-client", "qwenwork-browser", "winget"]);
  const serialized = JSON.stringify(status.items);
  assert.equal(/apt-get|pkexec|xdg-open/.test(serialized), false);
  const browser = status.items.find((item) => item.id === "qwenwork-browser");
  assert.equal(browser.name, "Chromium-based Browser (Chrome, Chromium, or Edge)");
  assert.equal(browser.installed, true);
  assert.equal(browser.binaryPath, chromePath);
  assert.equal(browser.browserName, "Google Chrome");
  assert.equal(browser.manualCommand, "");
  assert.equal(status.items.find((item) => item.id === "winget").installed, true);
  assert.equal(status.items.find((item) => item.id === "winget").binaryPath, wingetPath);
  assert.equal(status.items.find((item) => item.id === "powershell").installed, true);
  assert.equal(status.items.find((item) => item.id === "powershell").binaryPath, powershellPath);
});

test("Windows browser install strategy falls back from winget to the Chrome installer", () => {
  const winEnv = { PROGRAMFILES: "C:\\Program Files", PATH: "", PATHEXT: ".EXE" };
  const noWinget = detectPrerequisites({
    platform: "win32",
    env: winEnv,
    exists: () => false,
    nodeVersion: "16.20.2",
    nodePath: "C:\\FreeGate\\runtime\\node\\node.exe",
  });
  assert.equal(noWinget.packageManager, "chrome-installer");
  const browser1 = noWinget.items.find((item) => item.id === "qwenwork-browser");
  assert.equal(browser1.installed, false);
  assert.equal(browser1.installable, true);
  assert.equal(browser1.installStrategy, "chrome-installer");
  assert.match(browser1.manualCommand, /ChromeStandaloneSetup64\.exe/);
  const winget1 = noWinget.items.find((item) => item.id === "winget");
  assert.equal(winget1.installed, false);
  assert.equal(winget1.manualCommand, "https://aka.ms/getwinget");

  const withWinget = detectPrerequisites({
    platform: "win32",
    env: { ...winEnv, PATH: "C:\\Tools" },
    exists: (p) => p === "C:\\Tools\\winget.exe",
    nodeVersion: "16.20.2",
    nodePath: "C:\\FreeGate\\runtime\\node\\node.exe",
  });
  const browser2 = withWinget.items.find((item) => item.id === "qwenwork-browser");
  assert.equal(browser2.installable, true);
  assert.equal(browser2.installStrategy, "winget");
  assert.match(browser2.manualCommand, /winget install --id Google\.Chrome -e/);
});

test("Linux browser detection uses PATH and snap locations and reports the product name", () => {
  const found = detectPrerequisites({
    platform: "linux",
    env: { PATH: "/usr/local/bin:/usr/bin" },
    exists: (p) => p === "/usr/bin/google-chrome-stable",
    nodeVersion: "16.20.2",
    nodePath: "/opt/freegate/runtime/node/bin/node",
  });
  const browser = found.items.find((item) => item.id === "qwenwork-browser");
  assert.equal(browser.installed, true);
  assert.equal(browser.binaryPath, "/usr/bin/google-chrome-stable");
  assert.equal(browser.browserName, "Google Chrome");

  const snap = detectPrerequisites({
    platform: "linux",
    env: { PATH: "" },
    exists: (p) => p === "/snap/bin/chromium",
    nodeVersion: "16.20.2",
    nodePath: "/opt/freegate/runtime/node/bin/node",
  });
  const snapBrowser = snap.items.find((item) => item.id === "qwenwork-browser");
  assert.equal(snapBrowser.installed, true);
  assert.equal(snapBrowser.binaryPath, "/snap/bin/chromium");
  assert.equal(snapBrowser.browserName, "Chromium");
});

test("prerequisite install logs use human-readable names instead of internal ids", async () => {
  const manager = createPrerequisiteManager({
    platform: "linux",
    env: { PATH: "/usr/bin" },
    detect: () => ({
      platform: "linux",
      packageManager: "apt-get",
      items: [{
        id: "qwenwork-browser",
        name: "Chromium-based Browser (Chrome, Chromium, or Edge)",
        installed: true,
        canInstall: false,
        binaryPath: "/usr/bin/google-chrome",
      }],
    }),
  });
  manager.install("qwenwork-browser");
  for (let i = 0; i < 40 && manager.status().active; i++) await new Promise((resolve) => setTimeout(resolve, 5));
  const job = manager.status().job;
  assert.equal(job.status, "complete");
  assert.equal(job.logs.length, 1);
  assert.equal(job.logs[0], "Chromium-based Browser (Chrome, Chromium, or Edge) is already installed (/usr/bin/google-chrome)");
  assert.equal(job.logs.join("\n").includes("qwenwork-browser"), false);
});

test("prerequisite labels exist in the English dictionary for both platforms and no raw keys leak", async () => {
  const vm = await import("node:vm");
  const { readFileSync } = await import("node:fs");
  const ctx = { window: {} };
  vm.runInNewContext(readFileSync(new URL("../renderer/i18n.js", import.meta.url), "utf8"), ctx);
  const dict = ctx.window.FreeGateI18n.DICT.en;
  const linux = detectPrerequisites({
    platform: "linux",
    env: { PATH: "/usr/bin" },
    exists: (p) => p === "/usr/bin/apt-get",
    nodeVersion: "16.20.2",
    nodePath: "/opt/freegate/runtime/node/bin/node",
  });
  const win = detectPrerequisites({
    platform: "win32",
    env: { PROGRAMFILES: "C:\\Program Files", PATH: "", PATHEXT: ".EXE" },
    exists: () => false,
    nodeVersion: "16.20.2",
    nodePath: "C:\\FreeGate\\runtime\\node\\node.exe",
  });
  for (const status of [linux, win]) {
    for (const item of status.items) {
      for (const key of [item.labelKey, item.detailKey, item.featureKey]) {
        assert.equal(typeof dict[key], "string", `missing i18n key ${key}`);
      }
    }
  }
  const app = readFileSync(new URL("../renderer/app.js", import.meta.url), "utf8");
  const html = readFileSync(new URL("../renderer/index.html", import.meta.url), "utf8");
  const literalKeys = new Set();
  for (const m of app.matchAll(/\bL\(\s*"([^"]+)"\s*[,)]/g)) literalKeys.add(m[1]);
  for (const m of html.matchAll(/data-i18n="([^"]+)"/g)) literalKeys.add(m[1]);
  const missing = [...literalKeys].filter((key) => typeof dict[key] !== "string");
  assert.deepEqual(missing, []);
  for (const key of [
    "qwenwork.status.completed", "qwenwork.status.running", "qwenwork.status.failed", "qwenwork.status.paused",
    "qwenwork.status.stopped", "qwenwork.status.interrupted", "qwenwork.status.cancelled", "qwenwork.status.starting",
    "providers.tier.low", "providers.tier.medium", "providers.tier.high",
    "state.active", "state.standby", "state.limited", "state.restricted", "state.api-hold", "state.needs-relogin",
    "state.cooldown", "state.disabled", "state.error", "state.unconfigured", "state.down", "state.no-token",
    "state.healthy", "state.unhealthy", "state.untested", "state.ok", "state.running",
  ]) assert.equal(typeof dict[key], "string", `missing i18n key ${key}`);
});

test("prerequisite install-all installs missing components and reports completion", async () => {
  let browserReady = false;
  const commands = [];
  const manager = createPrerequisiteManager({
    platform: "win32",
    env: { PATH: "C:\\Tools", PATHEXT: ".EXE" },
    packageManager: { name: "winget", path: "C:\\Tools\\winget.exe" },
    detect: () => ({
      platform: "windows",
      packageManager: "winget",
      items: [
        { id: "node-runtime", installed: true, canInstall: false },
        { id: "qwenwork-browser", installed: browserReady, canInstall: !browserReady, path: browserReady ? "C:\\Chrome\\chrome.exe" : "" },
      ],
    }),
    run: async (command, args) => {
      commands.push({ command, args });
      browserReady = true;
      return { output: "installed", code: 0 };
    },
  });
  const started = manager.installAll();
  assert.equal(started.active, true);
  for (let i = 0; i < 40 && manager.status().active; i++) await new Promise((resolve) => setTimeout(resolve, 5));
  const done = manager.status();
  assert.equal(done.active, false);
  assert.equal(done.job.status, "complete");
  assert.equal(done.items.find((item) => item.id === "qwenwork-browser").installed, true);
  assert.equal(commands.length, 1);
  assert.equal(commands[0].command, "C:\\Tools\\winget.exe");
  assert.deepEqual(commands[0].args.slice(0, 3), ["install", "--id", "Google.Chrome"]);
});

test("Windows browser fallback uses the official standalone installer without retaining it", async () => {
  let browserReady = false;
  let fetched = "";
  let installedBytes = "";
  let installerPath = "";
  const manager = createPrerequisiteManager({
    platform: "win32",
    env: { PATH: "", PATHEXT: ".EXE;.CMD" },
    packageManager: null,
    detect: () => ({
      platform: "windows",
      packageManager: "chrome-installer",
      items: [
        { id: "node-runtime", installed: true, canInstall: false },
        { id: "qwenwork-browser", installed: browserReady, canInstall: !browserReady },
      ],
    }),
    fetchImpl: async (url) => {
      fetched = String(url);
      return new Response(Buffer.from("signed-installer-fixture"), { status: 200 });
    },
    run: async (command, args) => {
      installerPath = command;
      assert.deepEqual(args, ["/silent", "/install"]);
      installedBytes = await (await import("node:fs/promises")).readFile(command, "utf8");
      browserReady = true;
      return { output: "ok", code: 0 };
    },
  });
  manager.install("qwenwork-browser");
  for (let i = 0; i < 40 && manager.status().active; i++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(fetched, "https://dl.google.com/dl/chrome/install/ChromeStandaloneSetup64.exe");
  assert.match(installerPath, /ChromeStandaloneSetup64\.exe$/);
  assert.equal(installedBytes, "signed-installer-fixture");
  assert.equal(existsSync(installerPath), false);
  assert.equal(manager.status().job.status, "complete");
});

test("daemon instance lock rejects a second owner and recovers a stale lock", () => {
  const dir = mkdtempSync(join(tmpdir(), "fg-lock-"));
  try {
    const first = acquireInstanceLock(dir);
    assert.ok(first);
    assert.equal(acquireInstanceLock(dir), null);
    first.release();
    assert.equal(existsSync(first.file), false);
    writeFileSync(first.file, JSON.stringify({ pid: 2147483647, token: "stale" }));
    const recovered = acquireInstanceLock(dir);
    assert.ok(recovered);
    recovered.release();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("captured quota must be a verified positive number and is reread once", async () => {
  assert.equal(isPositiveQuota({ remaining: 5, exceeded: false }), true);
  assert.equal(isPositiveQuota({ quotaRemaining: 5, exceeded: false }), true);
  assert.equal(isPositiveQuota({ remaining: 0, exceeded: false }), false);
  assert.equal(isPositiveQuota({ remaining: null, exceeded: false }), false);
  assert.equal(isPositiveQuota({ remaining: 5, exceeded: true }), false);

  let reads = 0;
  const first = await verifyCapturedQuota({ remaining: 0, exceeded: false }, async () => {
    reads += 1;
    return { remaining: 3, exceeded: false };
  }, { retryDelayMs: 0 });
  assert.deepEqual(first, { ok: true, retried: true });
  assert.equal(reads, 1);

  let failedReads = 0;
  const result = await verifyCapturedQuota(null, async () => {
    failedReads += 1;
    return null;
  }, { retryDelayMs: 0 });
  assert.deepEqual(result, { ok: false, retried: true });
  assert.equal(failedReads, 1);

  const staleStateIsNotProof = await verifyCapturedQuota(null, async () => null, { retryDelayMs: 0 });
  assert.deepEqual(staleStateIsNotProof, { ok: false, retried: true });

  let noRetry = 0;
  const skipped = await verifyCapturedQuota(null, async () => { noRetry += 1; }, { requireCredits: false, retryDelayMs: 0 });
  assert.deepEqual(skipped, { ok: true, retried: false });
  assert.equal(noRetry, 0);
});

test("mini WebSocket frame codec encodes masked client frames and decodes server frames", () => {
  const encoded = encodeClientFrame("hello");
  assert.equal(encoded[0], 0x81);
  assert.equal(encoded[1], 0x85);
  const decoded = decodeServerFrames(Buffer.concat([
    Buffer.from([0x81, 0x05]), Buffer.from("hello"),
  ]));
  assert.equal(decoded.frames[0].payload.toString(), "hello");
  assert.equal(decoded.rest.length, 0);
  const partial = decodeServerFrames(Buffer.from([0x81, 0x05, 0x68]));
  assert.equal(partial.frames.length, 0);
  assert.equal(partial.rest.length, 3);
});

test("buildQwenApiHeaders matches the MaaS request profile", () => {
  const openai = buildQwenApiHeaders("maas-token", "session-1", false);
  assert.equal(openai["x-api-key"], undefined);
  assert.equal(openai["user-agent"], "ai-sdk/provider-utils/4.0.33 runtime/node.js/v22.14.0");
  assert.equal(openai["x-session-id"], "session-1");
  assert.equal(openai.accept, "text/event-stream");
  assert.equal(Object.keys(openai).some((key) => key.toLowerCase().startsWith("x-mm-")), false);
  assert.equal(openai["x-session-affinity"], undefined);
  const exchange = buildQwenApiHeaders("maas-token", "session-1", false, "application/json");
  assert.equal(exchange.accept, "application/json");
  const anthropic = buildQwenApiHeaders("maas-token", "session-1", true);
  assert.equal(anthropic["x-api-key"], "maas-token");
  assert.equal(anthropic["anthropic-version"], "2023-06-01");
  assert.equal(anthropic["anthropic-beta"], undefined);
  assert.equal(anthropic["user-agent"], "ai-sdk/provider-utils/4.0.33 runtime/node.js/v22.14.0");
});

test("proxy network stores exits, preferred route and never leaks relay tokens", async () => {
  const { createNetworkModule } = await import("../src/network/index.js");
  const dir = mkdtempSync(join(tmpdir(), "fg-net-"));
  try {
    const net = createNetworkModule({ dataDir: dir, platform: "linux", env: { PATH: "" }, log: () => {} });
    let snap = net.snapshot();
    assert.equal(snap.preferredExit, "direct");
    assert.ok(snap.exits.some((e) => e.id === "direct"));
    assert.equal(snap.relays.length, 0);
    snap = await net.action("proxy-add", { url: "socks5://127.0.0.1:1080", name: "Local socks" });
    assert.equal(snap.proxies.length, 1);
    const proxyId = snap.proxies[0].id;
    snap = await net.action("set-preferred", { exit: "proxy:" + proxyId });
    assert.equal(snap.preferredExit, "proxy:" + proxyId);
    const picked = await net.pickExit("proxies");
    assert.equal(picked.type, "proxy");
    assert.equal(picked.proxyUrl, "socks5://127.0.0.1:1080");
    snap = await net.action("relay-add", { url: "https://relay.example.com/api/relay", token: "secret-token-123456", name: "Test relay" });
    assert.equal(snap.relays.length, 1);
    assert.equal(JSON.stringify(snap).includes("secret-token-123456"), false);
    assert.equal(snap.relays[0].tokenSet, true);
    assert.equal(snap.relays[0].tokenHint, "3456");
    const relayId = snap.relays[0].id;
    snap = await net.action("relay-toggle", { id: relayId, enabled: false });
    assert.equal(snap.relays[0].enabled, false);
    snap = await net.action("relay-remove", { id: relayId });
    assert.equal(snap.relays.length, 0);
    snap = await net.action("proxy-remove", { id: proxyId });
    assert.equal(snap.proxies.length, 0);
    await net.action("set-preferred", { exit: "direct" });
    await assert.rejects(() => net.action("set-preferred", { exit: "relay:nope" }));
    await net.stop();
    const again = createNetworkModule({ dataDir: dir, platform: "linux", env: { PATH: "" }, log: () => {} });
    assert.equal(again.snapshot().preferredExit, "direct");
    await again.stop();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("relay forwarding uses the FreeGate relay contract headers", async () => {
  const { relayFetch, VERCEL_RELAY_TEMPLATE, normalizeRelayUrl, relayPlatformIds } = await import("../src/network/relays.js");
  let seen = null;
  const fetchImpl = async (url, init) => {
    seen = { url: String(url), init };
    return new Response(JSON.stringify({ ip: "203.0.113.9" }), { status: 200, headers: { "content-type": "application/json", "x-fg-relay-runtime": "vercel" } });
  };
  const res = await relayFetch({ id: "r1", url: "https://relay.example.com/api/relay", token: "tok-abc" }, {
    url: "https://api.example.com/v1/test?a=1", method: "GET", headers: { authorization: "Bearer x", host: "drop-me" }, fetchImpl,
  });
  assert.ok(seen.url.startsWith("https://relay.example.com/api/relay?__fgcb="), "relay request must carry a cache-busting query");
  assert.equal(seen.init.headers["x-fg-relay-token"], "tok-abc");
  assert.equal(seen.init.headers["x-fg-target"], "https://api.example.com/v1/test?a=1");
  assert.equal(seen.init.headers["authorization"], "Bearer x");
  assert.equal(seen.init.headers["host"], undefined);
  assert.equal((await res.json()).ip, "203.0.113.9");
  assert.equal(typeof VERCEL_RELAY_TEMPLATE, "string");
  assert.ok(VERCEL_RELAY_TEMPLATE.includes("x-fg-relay-token"));
  assert.ok(VERCEL_RELAY_TEMPLATE.includes("x-fg-target"));
  assert.ok(VERCEL_RELAY_TEMPLATE.includes('res.setHeader("cache-control", "no-store")'), "relay template must forbid edge caching");
  assert.ok(VERCEL_RELAY_TEMPLATE.includes("createGunzip") && VERCEL_RELAY_TEMPLATE.includes("createBrotliDecompress"), "relay template must decode upstream compression before stripping its headers");
  assert.ok(VERCEL_RELAY_TEMPLATE.includes('headers["accept-encoding"] = "identity"'), "relay template must ask upstream for an identity body");
  assert.equal(normalizeRelayUrl("relay.example.com/api/relay"), "https://relay.example.com/api/relay");
  assert.ok(relayPlatformIds().includes("vercel"));
});

test("relay bridge answers CONNECT with an explicit diagnostic", async () => {
  const net = await import("node:net");
  const { createRelayBridge } = await import("../src/network/proxy-bridge.js");
  const bridge = createRelayBridge({ getRelay: () => null, log: () => {} });
  const port = await bridge.start();
  try {
    const reply = await new Promise((resolve, reject) => {
      const socket = net.connect({ host: "127.0.0.1", port }, () => {
        socket.write("CONNECT example.com:443 HTTP/1.1\r\nHost: example.com:443\r\n\r\n");
      });
      let text = "";
      socket.setEncoding("utf8");
      socket.on("data", (c) => { text += c; });
      socket.on("end", () => resolve(text));
      socket.on("error", reject);
      socket.on("close", () => resolve(text));
    });
    assert.match(reply, /502/);
    assert.match(reply, /CONNECT/);
    assert.equal(bridge.diagnostics().connectDenied, 1);
  } finally {
    await bridge.stop();
  }
});

test("Psiphon server list package parsing and refresh", async () => {
  const { deflateSync } = await import("node:zlib");
  const { parsePsiphonServerList, createPsiphonManager } = await import("../src/network/psiphon.js");
  const entry = Buffer.from('0 0 0 0 {"ipAddress":"203.0.113.7","region":"DE"}').toString("hex");
  const pkg = JSON.stringify({ data: entry, signature: "x", signingPublicKeyDigest: "y" });
  const parsed = parsePsiphonServerList(deflateSync(Buffer.from(pkg)));
  assert.equal(parsed.entries, 1);
  assert.equal(parsed.text, entry + "\n");
  assert.throws(() => parsePsiphonServerList(Buffer.from("not json")), /server list/i);
  assert.throws(() => parsePsiphonServerList(JSON.stringify({ data: "zz" })), /malformed/i);
  const dir = mkdtempSync(join(tmpdir(), "fg-psi-list-"));
  try {
    let calls = 0;
    const fetchImpl = async (url) => { calls += 1; assert.match(String(url), /psiphon.*server_list/); return new Response(Buffer.from(pkg)); };
    const mgr = createPsiphonManager({ dataDir: dir, platform: "linux", env: { PATH: "" }, exists: () => false, log: () => {}, fetchImpl });
    await mgr.updateServers();
    const { readFileSync } = await import("node:fs");
    assert.equal(readFileSync(join(dir, "network", "psiphon", "server-list.dat"), "utf8"), entry + "\n");
    assert.equal(calls, 1);
    await mgr.updateServers();
    assert.equal(calls, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Psiphon manager reports a missing client and keeps region options", async () => {
  const { createPsiphonManager } = await import("../src/network/psiphon.js");
  const dir = mkdtempSync(join(tmpdir(), "fg-psi-"));
  try {
    const mgr = createPsiphonManager({ dataDir: dir, platform: "linux", env: { PATH: "" }, exists: () => false, log: () => {} });
    const snap = mgr.snapshot();
    assert.equal(snap.binaryInstalled, false);
    assert.ok(Array.isArray(snap.regions) && snap.regions.length > 20);
    assert.ok(snap.regions.some((r) => r.code === "US"));
    mgr.setOptions({ selectedRegions: ["us", "de", "xx", "US"], rotation: "sticky", autoPool: true, poolSize: 99 });
    const opts = mgr.getOptions();
    assert.deepEqual(opts.selectedRegions, ["US", "DE"]);
    assert.equal(opts.rotation, "sticky");
    assert.equal(opts.poolSize, 12);
    assert.equal(mgr.nextExit(), null);
    await assert.rejects(() => mgr.connectRegion("US"), /not installed/i);
    await assert.rejects(() => mgr.verifyRegion("US"), /No tunnel/i);
    mgr.stopSync();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("generator options accept multi-source ipSources and drop unknown sources", async () => {
  const { validateGeneratorOptions } = await import("../src/qwenwork-generator.js");
  const opts = validateGeneratorOptions({ mode: "auto", target: 2, ipSources: ["direct", "psiphon", "bogus", "Relays"] });
  assert.deepEqual(opts.ipSources, ["direct", "psiphon", "relays"]);
  const legacy = validateGeneratorOptions({ mode: "auto", target: 2 });
  assert.deepEqual(legacy.ipSources, []);
});

test("relay token storage is encrypted, hides the secret and can be forgotten", async () => {
  const { createNetworkModule } = await import("../src/network/index.js");
  const { readFileSync } = await import("node:fs");
  const dir = mkdtempSync(join(tmpdir(), "fg-token-"));
  try {
    const net = createNetworkModule({ dataDir: dir, platform: "linux", env: { PATH: "" }, log: () => {} });
    let snap = await net.action("token-save", { token: "vcp_example_secret_9876", remember: true });
    assert.equal(snap.vercelTokenSaved, true);
    assert.equal(snap.vercelTokenHint, "9876");
    assert.equal(JSON.stringify(snap).includes("vcp_example_secret_9876"), false);
    const onDisk = readFileSync(join(dir, "network", "config.json"), "utf8");
    assert.equal(onDisk.includes("vcp_example_secret_9876"), false);
    snap = await net.action("token-forget", {});
    assert.equal(snap.vercelTokenSaved, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Vercel plan check reads the account and masks the email", async () => {
  const { vercelAccountInfo } = await import("../src/network/relays.js");
  const fetchImpl = async (url, init) => {
    assert.match(String(url), /api\.vercel\.com\/v2\/user$/);
    assert.equal(init.headers.authorization, "Bearer tok-test");
    return new Response(JSON.stringify({ user: { username: "sam", email: "sam@example.com", name: "Sam", version: "hobby" } }), { status: 200 });
  };
  const info = await vercelAccountInfo({ token: "tok-test", fetchImpl });
  assert.equal(info.username, "sam");
  assert.equal(info.email, "s***@example.com");
  assert.equal(info.plan, "hobby");
});

test("Vercel relay deploy pins the region and runtime in the deployment request", async () => {
  const { RELAY_PLATFORMS } = await import("../src/network/relays.js");
  const calls = [];
  let polls = 0;
  const fetchImpl = async (url, init = {}) => {
    const link = String(url);
    calls.push({ link, method: init.method || "GET", body: init.body ? JSON.parse(init.body) : null });
    if (link.includes("/v10/projects") && !link.includes("/env")) return new Response(JSON.stringify({ id: "prj_1" }), { status: 200 });
    if (link.includes("/env")) return new Response(JSON.stringify({ created: true }), { status: 200 });
    if (link.endsWith("/v13/deployments") && init.method === "POST") return new Response(JSON.stringify({ id: "dpl_1" }), { status: 200 });
    if (link.includes("/v13/deployments/dpl_1")) {
      polls += 1;
      return new Response(JSON.stringify({ readyState: polls > 1 ? "READY" : "BUILDING", url: "relay-fra1.vercel.app" }), { status: 200 });
    }
    return new Response("{}", { status: 200 });
  };
  const result = await RELAY_PLATFORMS.vercel.deploy({
    token: "tok", relayToken: "relay-token", name: "freegate-relay", region: "fra1", runtime: "bun", fetchImpl, pollMs: 1, timeoutMs: 5000,
  });
  assert.equal(result.region, "fra1");
  assert.equal(result.runtime, "bun");
  assert.equal(result.url, "https://relay-fra1.vercel.app/api/relay");
  const deployCall = calls.find((c) => c.link.endsWith("/v13/deployments") && c.method === "POST");
  assert.deepEqual(deployCall.body.regions, ["fra1"]);
  const files = Object.fromEntries(deployCall.body.files.map((f) => [f.file, f.data]));
  assert.ok(files["api/relay.js"].includes("x-fg-relay-token"));
  assert.ok(files["vercel.json"].includes("bunVersion"));
  const projectCall = calls.find((c) => c.link.includes("/v10/projects") && !c.link.includes("/env"));
  assert.equal(projectCall.body.name, "freegate-relay-fra1");
});

test("browser relay interception fulfils page requests through the relay", async () => {
  const { EventEmitter } = await import("node:events");
  const { attachRelayInterception } = await import("../src/network/browser-relay.js");
  const cdp = new EventEmitter();
  const sent = [];
  cdp.send = async (method, params) => { sent.push({ method, params }); return {}; };
  cdp.removeListener = EventEmitter.prototype.removeListener.bind(cdp);
  const fetchImpl = async (url, init) => {
    assert.ok(String(url).startsWith("https://relay.example.com/api/relay?__fgcb="));
    assert.equal(init.headers["x-fg-relay-token"], "relay-tok");
    assert.equal(init.headers["x-fg-target"], "https://qwenwork.ai/api/me");
    assert.equal(init.headers.cookie, "a=b");
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json", "set-cookie": "sid=1; Path=/" } });
  };
  const handle = await attachRelayInterception(cdp, { relay: { id: "r1", url: "https://relay.example.com/api/relay", token: "relay-tok" }, fetchImpl });
  assert.ok(sent.some((s) => s.method === "Fetch.enable"));
  cdp.emit("event", { method: "Fetch.requestPaused", params: { requestId: "req-1", request: { url: "https://qwenwork.ai/api/me", method: "GET", headers: { cookie: "a=b", host: "qwenwork.ai" } } } });
  for (let i = 0; i < 40 && !sent.some((s) => s.method === "Fetch.fulfillRequest"); i++) await new Promise((r) => setTimeout(r, 5));
  const fulfilled = sent.find((s) => s.method === "Fetch.fulfillRequest");
  assert.ok(fulfilled);
  assert.equal(fulfilled.params.responseCode, 200);
  assert.equal(Buffer.from(fulfilled.params.body, "base64").toString("utf8"), JSON.stringify({ ok: true }));
  assert.ok(fulfilled.params.responseHeaders.some((h) => h.name.toLowerCase() === "set-cookie" && h.value.includes("sid=1")));
  assert.equal(handle.stats().served, 1);
  // Out-of-scope third-party hosts pass through directly instead of being relayed.
  cdp.emit("event", { method: "Fetch.requestPaused", params: { requestId: "req-2", request: { url: "https://g.alicdn.com/chunk.js", method: "GET", headers: {} } } });
  for (let i = 0; i < 40 && !sent.some((s) => s.method === "Fetch.continueRequest" && s.params.requestId === "req-2"); i++) await new Promise((r) => setTimeout(r, 5));
  assert.ok(sent.some((s) => s.method === "Fetch.continueRequest" && s.params.requestId === "req-2"));
  assert.equal(handle.stats().served, 1);
  await handle.detach();
  assert.ok(sent.some((s) => s.method === "Fetch.disable"));
});
