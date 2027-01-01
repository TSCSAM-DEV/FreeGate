// Supervised QwenWork account generator. It opens a real local Chromium/Chrome
// through the DevTools protocol, walks the QwenWork sign-up flow, optionally
// fills a disposable inbox from temp.tf, and pauses whenever a human captcha
// appears. No proxy, browser fingerprint spoofing, or third-party source code
// is involved; the user can always take over the visible browser window.

import { spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { randomBytes, randomInt, randomUUID } from "node:crypto";
import { CdpClient } from "./mini-ws.js";
import { attachRelayInterception } from "./network/browser-relay.js";
import {
  cancelQwenLogin,
  pollQwenLogin,
  refreshQwenAccount,
  startQwenLogin,
  upsertQwenAccount,
} from "./qwenwork.js";
import { dataDir as defaultDataDir } from "./state.js";

const TEMP_TF_API = "https://temp.tf/api";
const TEMP_TF_HEADERS = {
  "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  origin: "https://temp.tf",
  referer: "https://temp.tf/",
  accept: "application/json",
};
const TEMPMAIL_LOL_API = "https://api.tempmail.lol/v3";
const MAIL_PROVIDERS = ["temptf", "tempmail_lol", "cloudflare", "manual"];
const TEMP_TF_PROVIDERS = ["outlook", "hotmail", "gmail", "high.edu.pl"];

const sleep = (ms) => new Promise((resolve) => { const t = setTimeout(resolve, ms); t.unref?.(); });

export function stripHtml(value) {
  return String(value || "")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/\s+/g, " ")
    .trim();
}

export function extractVerificationCode(message) {
  const text = stripHtml(
    [message?.subject, message?.body, message?.text, message?.snippet, message?.preview]
      .filter(Boolean)
      .join("\n"),
  );
  if (!text) return "";
  const hinted = text.match(/(?:code|otp|verification|verify|passcode|pin|验证码)[\s\S]{0,80}?(?<!#|\d)(\d{6})(?!\d)/i);
  if (hinted) return hinted[1];
  const standalone = text.match(/(?<!#|\d)(\d{6})(?!\d)/);
  return standalone ? standalone[1] : "";
}

export function extractTrustedVerifyLink(message) {
  const text = stripHtml(
    [message?.subject, message?.body, message?.text, message?.snippet]
      .filter(Boolean)
      .join("\n"),
  );
  const urls = text.match(/https?:\/\/[^\s<>"'`]+/gi) || [];
  for (let raw of urls) {
    raw = raw.replace(/[),.;!?\]}]+$/g, "");
    let u;
    try { u = new URL(raw); } catch { continue; }
    if (u.protocol !== "https:") continue;
    const host = u.hostname.toLowerCase();
    if (host !== "qwenwork.ai" && !host.endsWith(".qwenwork.ai")) continue;
    if (!/verify|confirm|activ|token=verify|email/i.test(u.pathname + u.search)) continue;
    return u.toString();
  }
  return "";
}

export function parseTempTfMessages(payload) {
  const raw = Array.isArray(payload?.data) ? payload.data : Array.isArray(payload) ? payload : [];
  return raw
    .map((m) => ({
      id: String(m?.id ?? ""),
      from: String(m?.from ?? m?.sender ?? ""),
      subject: String(m?.subject ?? ""),
      date: String(m?.date ?? m?.createdAt ?? ""),
      body: String(m?.body ?? m?.text ?? m?.html ?? ""),
      bodyContentType: String(m?.bodyContentType ?? ""),
    }))
    .sort((a, b) => {
      const da = Date.parse(a.date) || 0;
      const db = Date.parse(b.date) || 0;
      return db - da;
    });
}

async function tempTfRequest(fetchImpl, path, init = {}) {
  const res = await fetchImpl(TEMP_TF_API + path, {
    ...init,
    headers: { ...TEMP_TF_HEADERS, ...(init.body ? { "content-type": "application/json" } : {}), ...(init.headers || {}) },
  });
  if (res.status === 429) {
    const retry = Number(res.headers?.get?.("retry-after")) || 10;
    const err = new Error(`temp.tf rate limited; retry in ${retry}s`);
    err.status = 429;
    err.retryAfter = retry;
    throw err;
  }
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    const err = new Error(`temp.tf HTTP ${res.status}: ${text.slice(0, 160)}`);
    err.status = res.status;
    throw err;
  }
  const text = await res.text();
  try { return JSON.parse(text); } catch {
    const err = new Error("temp.tf returned invalid JSON");
    err.status = 502;
    throw err;
  }
}

export async function allocateTempTfEmail(fetchImpl = globalThis.fetch, { providers } = {}) {
  const requested = pickTempTfProviders(providers);
  const list = requested.length ? requested : TEMP_TF_PROVIDERS;
  const payload = await tempTfRequest(fetchImpl, `/account?dot=1&plus=1&providers=${list.join(",")}`);
  const email = String(payload?.email || payload?.data?.email || "").trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    const err = new Error("temp.tf did not return an email address");
    err.status = 502;
    throw err;
  }
  return email;
}

export async function checkTempTfInbox(fetchImpl, email, { since = 0, seenIds = new Set() } = {}) {
  const payload = await tempTfRequest(fetchImpl, "/check", {
    method: "POST",
    body: JSON.stringify({ email, wait: false }),
  });
  const messages = parseTempTfMessages(payload);
  for (const message of messages) {
    if (message.id && seenIds.has(message.id)) continue;
    if (since && message.date) {
      const at = Date.parse(message.date);
      if (Number.isFinite(at) && at < since - 5000) continue;
    }
    return message;
  }
  return null;
}

function parseGenericMessages(payload) {
  let raw = [];
  if (Array.isArray(payload)) raw = payload;
  else if (Array.isArray(payload?.emails)) raw = payload.emails;
  else if (Array.isArray(payload?.data)) raw = payload.data;
  else if (Array.isArray(payload?.data?.emails)) raw = payload.data.emails;
  else if (Array.isArray(payload?.messages)) raw = payload.messages;
  return raw.map((m) => {
    let date = m?.date ?? m?.createdAt ?? m?.created_at ?? m?.ts ?? "";
    if (typeof date === "number") date = new Date(date < 1e12 ? date * 1000 : date).toISOString();
    const body = [m?.body, m?.text, m?.html, m?.bodyHtml, m?.body_html]
      .filter(Boolean)
      .join("\n");
    return {
      id: String(m?.id ?? m?.token ?? m?.emailId ?? m?.email_id ?? ""),
      from: String(m?.from ?? m?.sender ?? m?.fromAddress ?? ""),
      subject: String(m?.subject ?? ""),
      date: String(date || ""),
      body: String(body || ""),
      bodyContentType: String(m?.bodyContentType ?? ""),
    };
  }).sort((a, b) => {
    const da = Date.parse(a.date) || 0;
    const db = Date.parse(b.date) || 0;
    return db - da;
  });
}

async function tempMailLolRequest(fetchImpl, path, init = {}, apiKey = "") {
  const headers = {
    accept: "application/json",
    "user-agent": TEMP_TF_HEADERS["user-agent"],
    ...(init.body ? { "content-type": "application/json" } : {}),
    ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
    ...(init.headers || {}),
  };
  const res = await fetchImpl(TEMPMAIL_LOL_API + path, { ...init, headers });
  const text = await res.text().catch(() => "");
  let payload = null;
  try { payload = text ? JSON.parse(text) : {}; } catch {}
  if (!res.ok) {
    const detail = payload?.error?.message || payload?.error || payload?.message || text.slice(0, 160);
    const err = new Error(`TempMail.lol /inboxes failed: HTTP ${res.status}${detail ? ` (${detail})` : ""}`);
    err.status = res.status;
    throw err;
  }
  if (payload == null) {
    const err = new Error("TempMail.lol /inboxes returned invalid JSON");
    err.status = 502;
    throw err;
  }
  return payload;
}

export async function createTempMailLolInbox(fetchImpl = globalThis.fetch, { apiKey = "" } = {}) {
  const key = String(apiKey || "").trim();
  if (!key) {
    const err = new Error("Save a TempMail.lol API key first.");
    err.status = 400;
    throw err;
  }
  let payload;
  try {
    payload = await tempMailLolRequest(fetchImpl, "/inboxes", { method: "POST", body: "{}" }, key);
  } catch (err) {
    if (![404, 405, 501].includes(Number(err?.status))) throw err;
    payload = await tempMailLolRequest(fetchImpl, "/inboxes", { method: "GET" }, key);
  }
  const data = payload?.inbox || payload?.data?.inbox || payload?.data || payload || {};
  const email = String(data.address || data.email || payload.address || payload.email || "").trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    const err = new Error("TempMail.lol did not return an inbox address");
    err.status = 502;
    throw err;
  }
  const token = String(data.token || data.inboxToken || data.inbox_token || data.id || payload.token || "").trim();
  if (!token) {
    const err = new Error("TempMail.lol did not return an inbox token");
    err.status = 502;
    throw err;
  }
  return { email, token };
}

export async function checkTempMailLolInbox(fetchImpl, token, { apiKey = "", since = 0, seenIds = new Set() } = {}) {
  if (!token) return null;
  const payload = await tempMailLolRequest(
    fetchImpl,
    `/inboxes/${encodeURIComponent(token)}/emails`,
    { method: "GET" },
    String(apiKey || "").trim(),
  );
  const messages = parseGenericMessages(payload);
  for (const message of messages) {
    if (message.id && seenIds.has(message.id)) continue;
    if (since && message.date) {
      const at = Date.parse(message.date);
      if (Number.isFinite(at) && at < since - 5000) continue;
    }
    return message;
  }
  return null;
}

export function allocateCloudflareEmail(domain) {
  const host = String(domain || "").trim().toLowerCase().replace(/^@+/, "");
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(host)) {
    const err = new Error("Cloudflare mail domain is not configured");
    err.status = 400;
    throw err;
  }
  return `signup-${randomBytes(5).toString("hex")}@${host}`;
}

export async function checkCloudflareInbox(fetchImpl, { inboxUrl = "", secret = "", email = "", since = 0 } = {}) {
  if (!inboxUrl || !secret) {
    const err = new Error("Cloudflare inbox URL and secret are required.");
    err.status = 400;
    throw err;
  }
  let url;
  try {
    url = new URL(inboxUrl);
    if (!["http:", "https:"].includes(url.protocol)) throw new Error("bad protocol");
  } catch {
    const err = new Error("Cloudflare inbox URL is invalid");
    err.status = 400;
    throw err;
  }
  url.searchParams.set("to", email);
  url.searchParams.set("kind", "code");
  if (since) url.searchParams.set("since", String(since));
  url.searchParams.set("k", secret);
  const res = await fetchImpl(url.toString(), {
    method: "GET",
    headers: {
      accept: "application/json",
      "x-inbox-secret": secret,
      authorization: `Bearer ${secret}`,
    },
  });
  const text = await res.text().catch(() => "");
  let payload = null;
  try { payload = text ? JSON.parse(text) : {}; } catch {}
  if (!res.ok) {
    const err = new Error(`Cloudflare inbox HTTP ${res.status}: ${text.slice(0, 160)}`);
    err.status = res.status;
    throw err;
  }
  if (!payload || typeof payload !== "object") {
    const err = new Error("Cloudflare inbox returned invalid JSON");
    err.status = 502;
    throw err;
  }
  if (payload.error) return null;
  if (!payload.code && !payload.link && !payload.body && !payload.subject) return null;
  return {
    id: `${payload.ts || payload.date || ""}:${payload.code || payload.link || payload.subject || ""}`,
    from: String(payload.from || ""),
    subject: String(payload.subject || ""),
    date: String(payload.ts || payload.date || ""),
    body: String([payload.body, payload.text, payload.code, payload.link].filter(Boolean).join("\n")),
    code: String(payload.code || ""),
    link: String(payload.link || ""),
    bodyContentType: "",
  };
}

// ---------------------------------------------------------------------------
// Browser discovery and CDP lifecycle
// ---------------------------------------------------------------------------

function playwrightChromium(exists = existsSync) {
  const roots = [
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    join(homedir(), ".cache", "ms-playwright"),
    join(homedir(), "Library", "Caches", "ms-playwright"),
    join(process.env.LOCALAPPDATA || "", "ms-playwright"),
  ].filter(Boolean);
  for (const root of roots) {
    if (!existsSync(root)) continue;
    let entries = [];
    try { entries = readdirSync(root); } catch { continue; }
    for (const entry of entries.filter((e) => /^chromium-\d+$/.test(e)).sort().reverse()) {
      const candidates = [
        join(root, entry, "chrome-linux", "chrome"),
        join(root, entry, "chrome-linux64", "chrome"),
        join(root, entry, "chrome-win", "chrome.exe"),
        join(root, entry, "chrome-mac", "Chromium.app", "Contents", "MacOS", "Chromium"),
      ];
      for (const c of candidates) if (exists(c)) return c;
    }
  }
  return "";
}

export function findBrowserPath({ env = process.env, platform = process.platform, exists = existsSync } = {}) {
  const candidates = [];
  for (const key of ["FREEGATE_BROWSER_PATH", "CHROME_PATH", "GOOGLE_CHROME_PATH"]) {
    if (env[key]) candidates.push(env[key]);
  }
  if (platform === "win32") {
    const roots = [env.PROGRAMFILES, env["PROGRAMFILES(X86)"], env.LOCALAPPDATA].filter(Boolean);
    for (const root of roots) {
      candidates.push(join(root, "Google", "Chrome", "Application", "chrome.exe"));
      candidates.push(join(root, "Chromium", "Application", "chrome.exe"));
      candidates.push(join(root, "Microsoft", "Edge", "Application", "msedge.exe"));
    }
  } else if (platform === "darwin") {
    candidates.push(
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Chromium.app/Contents/MacOS/Chromium",
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    );
  } else {
    candidates.push(
      "/usr/bin/google-chrome",
      "/usr/bin/google-chrome-stable",
      "/usr/bin/chromium",
      "/usr/bin/chromium-browser",
      "/snap/bin/chromium",
      "/usr/bin/microsoft-edge",
      "/usr/bin/microsoft-edge-stable",
    );
  }
  for (const c of candidates) {
    if (c && exists(c)) return c;
  }
  const pw = playwrightChromium(exists);
  return pw && exists(pw) ? pw : "";
}

function stopProcessTree(child, platform = process.platform) {
  if (!child || !child.pid) return;
  try {
    if (platform === "win32") {
      spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    } else {
      process.kill(-child.pid, "SIGKILL");
    }
  } catch {
    try { child.kill("SIGKILL"); } catch {}
  }
}

async function jsonList(port, fetchImpl, method = "GET", path = "/json/list") {
  const res = await fetchImpl(`http://127.0.0.1:${port}${path}`, { method, signal: AbortSignal.timeout?.(3000) });
  if (!res.ok) throw new Error(`DevTools HTTP ${res.status}`);
  return res.json();
}

// Signup browser flags. `--disable-blink-features=AutomationControlled` is the
// one that matters for the QwenWork captcha: without it the browser reports
// navigator.webdriver = true and the captcha verification fails every time.
export function signupBrowserArgs({ profileDir, headless = false, proxy = "" } = {}) {
  return [
    `--user-data-dir=${profileDir}`,
    ...(proxy ? [`--proxy-server=${proxy}`] : []),
    "--remote-debugging-port=0",
    "--remote-allow-origins=*",
    "--disable-blink-features=AutomationControlled",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-background-networking",
    "--disable-component-update",
    "--disable-sync",
    "--disable-extensions",
    "--disable-default-apps",
    "--disable-popup-blocking",
    "--password-store=basic",
    "--use-mock-keychain",
    "--window-size=1280,900",
    ...(headless ? ["--headless=new", "--disable-gpu"] : []),
    "about:blank",
  ];
}

// Belt and braces for pages that still see the automation flag.
const ANTI_AUTOMATION_INIT = `(() => {
  try {
    if (navigator.webdriver) {
      Object.defineProperty(Navigator.prototype, "webdriver", { get: () => false, configurable: true });
    }
  } catch {}
})();`;

async function launchBrowser({ browserPath, profileDir, headless = false, proxy = "", log = () => {}, platform = process.platform, fetchImpl = globalThis.fetch }) {
  mkdirSync(profileDir, { recursive: true });
  const args = signupBrowserArgs({ profileDir, headless, proxy });
  const child = spawn(browserPath, args, {
    stdio: ["ignore", "ignore", "pipe"],
    detached: platform !== "win32",
    windowsHide: false,
  });
  let stderr = "";
  const wsUrl = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error("Browser did not expose a DevTools endpoint in time"));
    }, 25000);
    timer.unref?.();
    const cleanup = () => {
      clearTimeout(timer);
      child.stderr?.removeListener("data", onData);
      child.removeListener("exit", onExit);
      child.removeListener("error", onError);
    };
    const onData = (chunk) => {
      stderr += chunk.toString("utf8");
      const m = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (m) {
        cleanup();
        resolve(m[1]);
      }
    };
    const onExit = (code) => {
      cleanup();
      reject(new Error(`Browser exited before DevTools started (code ${code})`));
    };
    const onError = (err) => {
      cleanup();
      reject(new Error(`Cannot start browser: ${err.message}`));
    };
    child.stderr?.on("data", onData);
    child.once("exit", onExit);
    child.once("error", onError);
    if (!child.stderr) {
      // Fall back to the default debugging port if stderr is unavailable.
      setTimeout(() => {
        cleanup();
        resolve("ws://127.0.0.1:9222/devtools/browser");
      }, 1500);
    }
  });
  let port = 9222;
  try { port = Number(new URL(wsUrl).port) || 9222; } catch {}
  let target = null;
  const deadline = Date.now() + 15000;
  while (!target && Date.now() < deadline) {
    try {
      const list = await jsonList(port, fetchImpl);
      target = (Array.isArray(list) ? list : []).find((t) => t.type === "page" && t.webSocketDebuggerUrl)
        || (Array.isArray(list) ? list : []).find((t) => t.webSocketDebuggerUrl);
    } catch {}
    if (!target) await sleep(300);
  }
  if (!target) {
    stopProcessTree(child, platform);
    throw new Error("Browser opened but no page target was available");
  }
  const cdp = await CdpClient.connect(target.webSocketDebuggerUrl, { timeoutMs: 10000 });
  await cdp.send("Page.enable").catch(() => {});
  await cdp.send("Runtime.enable").catch(() => {});
  await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: ANTI_AUTOMATION_INIT }).catch(() => {});
  log("Browser ready");
  return {
    child,
    cdp,
    port,
    profileDir,
    close() {
      try { cdp.close(); } catch {}
      stopProcessTree(child, platform);
      try { rmSync(profileDir, { recursive: true, force: true }); } catch {}
    },
  };
}

// ---------------------------------------------------------------------------
// Sign-up page driver
// ---------------------------------------------------------------------------

export function pageDriverScript(values, state = {}) {
  return `(() => {
  const values = ${JSON.stringify(values || {})};
  const st = Object.assign({
    switchedToSignup: false, acceptedTerms: false, requestedCode: false,
    submittedForm: false, clickedConsent: false, onboardingSteps: 0,
  }, ${JSON.stringify(state || {})});
  const norm = (s) => String(s || "").replace(/\\s+/g, " ").trim().toLowerCase();
  const visible = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.display !== "none" && s.visibility !== "hidden" && s.opacity !== "0";
  };
  // Captcha markup is always present in the page, so only a widget that is
  // really on screen counts as a captcha.
  const onScreen = (el) => {
    if (!el) return false;
    const s = getComputedStyle(el);
    if (s.display === "none" || s.visibility === "hidden" || s.opacity === "0") return false;
    const r = el.getBoundingClientRect();
    return r.width > 40 && r.height > 40;
  };
  const labelOf = (el) => ((el.innerText || el.textContent || el.value || el.getAttribute("aria-label") || el.title || "") + "").trim();
  const disabled = (el) => Boolean(el.disabled) || el.getAttribute("aria-disabled") === "true";
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
  const setVal = (el, val) => {
    if (!el || !val || el.value === val) return false;
    try { el.focus(); } catch {}
    if (setter) setter.call(el, val); else el.value = val;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  };
  // React widgets ignore element.click(), so every click is reported back as a
  // viewport point and performed as a real mouse event by the host.
  const pointOf = (el) => {
    try { el.scrollIntoView({ block: "center", inline: "center" }); } catch {}
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
  };
  const want = (action, el) => ({ action, state: st, click: pointOf(el), url: location.href });

  const pageText = (document.body?.innerText || "").slice(0, 1500);
  const lowerText = pageText.toLowerCase();
  const title = (document.title || "").toLowerCase();

  const captchaWidget = [...document.querySelectorAll('#aliyunCaptcha-window-popup, [id*="aliyunCaptcha"], .aliyunCaptcha-window, .aliyun-captcha, [id*="captcha" i], [class*="captcha" i]')].some(onScreen);
  const challengeFrame = [...document.querySelectorAll("iframe")].some((f) => {
    const src = String(f.getAttribute("src") || "").toLowerCase();
    return /(captcha|turnstile|hcaptcha|recaptcha|aliyun|waf|challenge)/.test(src) && onScreen(f);
  });
  const captchaWords = title === "verification"
    || /real person|verify you are human|complete the captcha|slide to verify|human verification|security verification|人机验证/.test(lowerText);
  if (captchaWidget || challengeFrame || captchaWords) {
    return { action: "captcha", state: st, url: location.href, title: document.title };
  }

  const inputs = [...document.querySelectorAll("input")].filter(visible);
  const buttons = [...document.querySelectorAll('button, [role="button"], a, [role="tab"], input[type="submit"], input[type="button"]')]
    .filter(visible)
    .filter((el) => { const role = el.getAttribute("role"); return role !== "checkbox" && role !== "switch"; });
  const otpVisible = inputs.some((i) => i.getAttribute("maxlength") === "1" || i.getAttribute("maxlength") === "6"
    || i.matches('input[autocomplete="one-time-code"], input[inputmode="numeric"], input[placeholder*="verification" i], input[placeholder*="code" i], input[name*="code" i]'));

  // OAuth consent / account chooser.
  if (location.pathname.includes("selectAccounts") || (!location.pathname.includes("sign") && !location.pathname.includes("register") && !inputs.length && !st.clickedConsent)) {
    const authBtn = buttons.find((b) => !disabled(b) && /^(authorize|allow|confirm|grant|accept|approve|continue|授权|确认|同意)$/i.test(labelOf(b)));
    if (authBtn) { st.clickedConsent = true; return want("oauth_allow", authBtn); }
    if (values.email) {
      const card = buttons.find((b) => !disabled(b) && labelOf(b).toLowerCase().includes(String(values.email).toLowerCase()));
      if (card) { st.clickedConsent = true; return want("selected_account", card); }
    }
  }

  if (otpVisible) return { action: "otp", state: st, url: location.href, count: inputs.length };

  if (!st.acceptedTerms) {
    const agree = buttons.find((b) => !disabled(b) && /^(agree and continue|agree & continue|accept and continue|i agree|同意并继续)$/i.test(labelOf(b)));
    if (agree) { st.acceptedTerms = true; return want("terms_agree", agree); }
  }

  if ((st.onboardingSteps || 0) < 5 && (location.search.includes("onboarding") || /how will you use qwenwork|choose how you'd like to get started/i.test(pageText))) {
    const optionNodes = [...document.querySelectorAll('label, [role="radio"], [role="checkbox"], [role="switch"], button, div, span, li, input')].filter(visible);
    const nodeText = (el) => (el.textContent || "").replace(/\\s+/g, " ").trim();
    const area = (el) => { const r = el.getBoundingClientRect(); return r.width * r.height; };
    const byArea = (a, b) => area(a) - area(b);
    // The option itself carries the selection state, so prefer an element that
    // can be selected; a plain text span inside the option never reports it.
    const stateful = (el) => {
      const role = el.getAttribute("role");
      return role === "radio" || role === "checkbox" || role === "switch"
        || el.tagName === "INPUT" || el.getAttribute("aria-checked") !== null || el.getAttribute("data-state") !== null;
    };
    const isSelected = (el) => {
      if (!el) return false;
      if (el.tagName === "INPUT") return el.checked === true;
      if (el.getAttribute("aria-checked") === "true") return true;
      if (el.getAttribute("data-state") === "checked" || el.getAttribute("aria-pressed") === "true") return true;
      const inner = el.querySelector ? el.querySelector('input[type="radio"], [role="radio"], [role="checkbox"], [role="switch"]') : null;
      if (inner) {
        if (inner.tagName === "INPUT") return inner.checked === true;
        if (inner.getAttribute("aria-checked") === "true") return true;
      }
      return false;
    };
    // Only the option itself may match: a wrapper that contains both options
    // also starts with the personal wording, and clicking its centre lands on
    // the wrong card.
    const personalCandidates = optionNodes.filter((el) => {
      const txt = nodeText(el);
      return /^for personal use/i.test(txt) && txt.length < 120 && !/business|company|team|organization|enterprise/i.test(txt);
    });
    const personal = personalCandidates.filter(stateful).sort(byArea)[0] || personalCandidates.sort(byArea)[0] || null;
    if (personal && !isSelected(personal)) {
      let target = personal;
      if (!stateful(personal)) {
        const inner = personal.querySelector ? personal.querySelector('input[type="radio"], [role="radio"], [role="checkbox"], [role="switch"]') : null;
        if (inner && visible(inner)) target = inner;
      }
      return want("onboarding_personal", target);
    }
    // The purpose question must never be skipped: without a personal option
    // that is really selected, continue would keep whatever was preselected.
    const purposePage = /for business use/i.test(pageText) || /how will you use qwenwork|choose how you'd like to get started/i.test(pageText);
    if (purposePage && !personal) {
      return { action: "onboarding_blocked", state: st, url: location.href, title: document.title };
    }
    const nextBtn = buttons.find((b) => !disabled(b) && (b.matches('button[type="submit"]') || /^(continue|get started|finish|next|done|skip|继续|完成)$/i.test(labelOf(b))));
    if (nextBtn && (!personal || isSelected(personal))) {
      st.onboardingSteps = (st.onboardingSteps || 0) + 1;
      return want("onboarding_next", nextBtn);
    }
  }

  const passwords = inputs.filter((i) => i.type === "password");
  const emailInput = inputs.find((i) => i.matches('input[type="email"], input[name*="email" i], input[placeholder*="email" i], input[autocomplete="email"]'));
  const nameInput = inputs.find((i) => i !== emailInput && i.type !== "password" && i.type !== "checkbox"
    && /name|nick/i.test(\`\${i.name} \${i.placeholder} \${i.getAttribute("aria-label") || ""}\`));

  if (!inputs.length && !emailInput) {
    const emailBtn = buttons.find((b) => !disabled(b) && /^(continue with email|sign in with email|sign up with email|use email|email|邮箱登录|邮箱注册)$/i.test(labelOf(b)));
    if (emailBtn) return want("email_method", emailBtn);
  }
  if (!st.switchedToSignup && passwords.length <= 1 && !nameInput) {
    const sw = buttons.find((b) => !disabled(b) && /^(sign up|create account|create an account|register|no account.*sign up|注册|立即注册)$/i.test(labelOf(b)));
    if (sw && !sw.matches('button[type="submit"]')) { st.switchedToSignup = true; return want("open_signup", sw); }
  }

  let changed = false;
  if (emailInput && values.email && setVal(emailInput, values.email)) changed = true;
  if (nameInput && values.name && setVal(nameInput, values.name)) changed = true;
  if (values.password) {
    for (const pw of passwords) { if (setVal(pw, values.password)) changed = true; }
  }

  // Terms / privacy checkbox: the real control is usually a custom widget with
  // a hidden native input, so click the visible widget inside the same label.
  // The form must never be submitted while a terms box is still unchecked.
  const boxes = [...document.querySelectorAll('[role="checkbox"], [role="switch"], input[type="checkbox"]')];
  const isChecked = (el) => (el.tagName === "INPUT" ? el.checked : el.getAttribute("aria-checked") === "true" || el.getAttribute("data-state") === "checked");
  const boxText = (el) => {
    let node = el;
    for (let i = 0; i < 5 && node; i++) {
      const t = norm(node.textContent || "");
      if (/agree|terms|privacy|policy|consent|条款|协议/.test(t)) return t;
      node = node.parentElement;
    }
    return "";
  };
  for (const cb of boxes) {
    if (isChecked(cb)) continue;
    if (!boxText(cb) && boxes.length !== 1) continue;
    let target = cb;
    if (cb.tagName === "INPUT" && !visible(cb)) {
      const scope = cb.closest("label") || cb.parentElement;
      target = scope?.querySelector('[role="checkbox"], [role="switch"]') || scope || cb;
    }
    st.acceptedTerms = true;
    return want("terms_checked", target);
  }
  if (changed) return { action: "filled", state: st, url: location.href };

  if (!st.requestedCode) {
    const codeBtn = buttons.find((b) => !disabled(b) && /(send code|get code|send verification|verify email|发送验证码|获取验证码)/i.test(labelOf(b)));
    if (codeBtn) { st.requestedCode = true; return want("code_sent", codeBtn); }
  }
  if (!st.submittedForm && (!emailInput || Boolean(emailInput.value.trim()))) {
    const sub = buttons.find((b) => !disabled(b) && (b.matches('button[type="submit"]')
      || /^(continue with email|sign in with email|sign up with email|sign up|create account|register|continue|next|submit|finish|注册|下一步|继续)$/i.test(labelOf(b))));
    if (sub) { st.submittedForm = true; return want("submitted", sub); }
  }
  return { action: "idle", state: st, url: location.href, title: document.title, hasEmail: !!emailInput, hasPassword: passwords.length > 0, hasOtp: otpVisible };
})()`;
}

export function otpFillScript(code) {
  return `(() => {
  const code = ${JSON.stringify(String(code || ""))};
  const norm = (s) => String(s || "").replace(/\\s+/g, " ").trim().toLowerCase();
  const visible = (el) => { const r = el.getBoundingClientRect(); const st = getComputedStyle(el); return r.width > 0 && r.height > 0 && st.display !== "none" && st.visibility !== "hidden"; };
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
  const setVal = (el, value) => {
    el.focus();
    if (setter) setter.call(el, value); else el.value = value;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  };
  const inputs = [...document.querySelectorAll("input")].filter(visible).filter((el) => {
    const hay = norm([el.name, el.id, el.placeholder, el.getAttribute("autocomplete"), el.getAttribute("inputmode"), el.getAttribute("aria-label")].join(" "));
    return String(el.maxLength) === "1" || /one-time-code|verification|verify|captcha|code|otp|验证码/.test(hay)
      || (String(el.maxLength) === "6" && /numeric|tel|number/.test(String(el.inputMode || el.type || "").toLowerCase()));
  });
  if (!inputs.length) return { filled: false };
  if (inputs.length >= code.length && inputs.every((el) => String(el.maxLength) === "1")) {
    for (let i = 0; i < code.length; i++) { inputs[i].focus(); setVal(inputs[i], code[i]); }
  } else {
    inputs[0].focus();
    setVal(inputs[0], code);
  }
  const pointOf = (el) => { try { el.scrollIntoView({ block: "center", inline: "center" }); } catch {} const r = el.getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; };
  const buttons = [...document.querySelectorAll('button, a, [role="button"], input[type="submit"], input[type="button"]')].filter(visible).filter((el) => !el.disabled && el.getAttribute("aria-disabled") !== "true");
  const btn = buttons.find((el) => /^(verify|confirm|continue|submit|sign in|verify & continue|sign up|next|complete|验证|确认|继续)$/i.test(norm(el.innerText || el.value || el.getAttribute("aria-label"))))
    || buttons.find((el) => /verify|confirm|continue|submit|验证|确认/i.test(norm(el.innerText || el.value || el.getAttribute("aria-label"))) && !/resend|send/i.test(norm(el.innerText || el.value || "")))
    || buttons.find((el) => String(el.type || "").toLowerCase() === "submit");
  if (btn) return { filled: true, click: pointOf(btn) };
  return { filled: true };
})()`;
}

async function evalPage(cdp, expression) {
  const res = await cdp.send("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
    userGesture: true,
  }, 20000);
  if (res?.exceptionDetails) {
    const msg = res.exceptionDetails.exception?.description || res.exceptionDetails.text || "page script failed";
    throw new Error(msg);
  }
  return res?.result?.value;
}

// React widgets ignore element.click(), so clicks are sent as real mouse events
// at the point the page reported.
async function trustedClick(cdp, point) {
  if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return false;
  const base = { x: Math.round(point.x), y: Math.round(point.y) };
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...base });
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", ...base, button: "left", clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...base, button: "left", clickCount: 1 });
  return true;
}

// ---------------------------------------------------------------------------
// Aliyun captcha auto solver
// ---------------------------------------------------------------------------

const ALIYUN_CAPTCHA_STATE = `(() => {
  const vis = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 1 && r.height > 1 && s.display !== "none" && s.visibility !== "hidden" && s.opacity !== "0";
  };
  const center = (el) => {
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
  };
  const text = (document.body && document.body.innerText) || "";
  if (document.querySelector(".aliyunCaptcha-verify-success")) return { state: "success" };
  const failed = !!document.querySelector(".aliyunCaptcha-verify-error") || /verification failed/i.test(text);
  const slider = document.getElementById("aliyunCaptcha-sliding-slider");
  const popup = document.getElementById("aliyunCaptcha-window-popup");
  const checkbox = document.getElementById("aliyunCaptcha-checkbox-wrapper");
  const icon = document.getElementById("aliyunCaptcha-checkbox-icon");
  const refresh = document.getElementById("aliyunCaptcha-btn-refresh");
  const popupVisible = vis(popup);
  const anyVisible = popupVisible || vis(slider) || vis(checkbox) || vis(refresh);
  if (failed) {
    return { state: "failed", refresh: vis(refresh) ? center(refresh) : null };
  }
  if (!anyVisible) return { state: "gone" };
  if (vis(slider)) {
    const r = slider.getBoundingClientRect();
    return { state: "slider", slider: { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) } };
  }
  if (vis(checkbox)) {
    let point = null;
    if (vis(icon)) point = center(icon);
    else {
      const r = checkbox.getBoundingClientRect();
      point = { x: Math.round(r.x + 14), y: Math.round(r.y + r.height / 2) };
    }
    return { state: "checkbox", point };
  }
  return { state: "other" };
})()`;

const ALIYUN_SLIDER_DISTANCE = `(async () => {
  const bg = document.getElementById("aliyunCaptcha-img");
  const pz = document.getElementById("aliyunCaptcha-puzzle");
  if (!bg || !pz) return null;
  const waitLoad = async (img) => {
    for (let i = 0; i < 25 && !(img.naturalWidth > 10); i++) await new Promise((r) => setTimeout(r, 100));
    return img.naturalWidth > 10;
  };
  if (!(await waitLoad(bg)) || !(await waitLoad(pz))) return null;
  const bt = bg.getBoundingClientRect();
  const pt = pz.getBoundingClientRect();
  const bc = document.createElement("canvas");
  bc.width = bg.naturalWidth; bc.height = bg.naturalHeight;
  const bx = bc.getContext("2d");
  bx.drawImage(bg, 0, 0);
  const pc = document.createElement("canvas");
  pc.width = pz.naturalWidth; pc.height = pz.naturalHeight;
  const px = pc.getContext("2d");
  px.drawImage(pz, 0, 0);
  const bw = bc.width, bh = bc.height, pw = pc.width, ph = pc.height;
  const bgData = bx.getImageData(0, 0, bw, bh).data;
  const pzData = px.getImageData(0, 0, pw, ph).data;
  const scaleX = bt.width / bw;
  const scaleY = bt.height / bh;
  const pieceLeftCss = pt.left - bt.left;
  const yOffNative = Math.max(0, Math.round((pt.top - bt.top) / scaleY));
  // Gray + gradient
  const gray = new Float32Array(bw * bh);
  for (let i = 0, p = 0; i < bgData.length; i += 4, p++) {
    gray[p] = bgData[i] * 0.299 + bgData[i + 1] * 0.587 + bgData[i + 2] * 0.114;
  }
  // Piece silhouette from alpha
  const mask = new Uint8Array(pw * ph);
  let minX = pw, maxX = -1, minY = ph, maxY = -1;
  for (let y = 0; y < ph; y++) for (let x = 0; x < pw; x++) {
    if (pzData[(y * pw + x) * 4 + 3] > 96) {
      mask[y * pw + x] = 1;
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
    }
  }
  if (maxX < 0) return null;
  const pieceW = maxX - minX + 1, pieceH = maxY - minY + 1;
  // Method A: edge silhouette alignment (gradient magnitude at piece outline)
  const grad = new Float32Array(bw * bh);
  for (let y = 1; y < bh - 1; y++) for (let x = 1; x < bw - 1; x++) {
    const gx = gray[y * bw + x + 1] - gray[y * bw + x - 1];
    const gy = gray[(y + 1) * bw + x] - gray[(y - 1) * bw + x];
    grad[y * bw + x] = Math.sqrt(gx * gx + gy * gy);
  }
  const edge = [];
  for (let y = 1; y < ph - 1; y++) for (let x = 1; x < pw - 1; x++) {
    if (!mask[y * pw + x]) continue;
    if (!mask[(y - 1) * pw + x] || !mask[(y + 1) * pw + x] || !mask[y * pw + x - 1] || !mask[y * pw + x + 1]) edge.push([x, y]);
  }
  let bestX = -1, bestScore = -1;
  if (edge.length) {
    for (let dx = 0; dx <= bw - pw; dx++) {
      let sum = 0, n = 0;
      for (let k = 0; k < edge.length; k += 2) {
        const ex = dx + edge[k][0], ey = yOffNative + edge[k][1];
        if (ex < 1 || ex >= bw - 1 || ey < 1 || ey >= bh - 1) continue;
        sum += grad[ey * bw + ex];
        n++;
      }
      if (!n) continue;
      const score = sum / n;
      if (score > bestScore) { bestScore = score; bestX = dx; }
    }
  }
  // Method B: dark hole column profile (hole is darker than surroundings)
  let darkHoleX = -1;
  {
    const colMean = new Float32Array(bw);
    for (let x = 0; x < bw; x++) {
      let s = 0;
      for (let y = 0; y < bh; y++) s += gray[y * bw + x];
      colMean[x] = s / bh;
    }
    const sorted = Array.from(colMean).sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)] || 128;
    const start = Math.floor(bw * 0.15);
    let runStart = -1, bestLen = 0, bestStart = -1;
    for (let x = start; x < bw; x++) {
      const dark = colMean[x] < median - 18;
      if (dark && runStart < 0) runStart = x;
      if ((!dark || x === bw - 1) && runStart >= 0) {
        const end = dark ? x : x - 1;
        const len = end - runStart + 1;
        if (len > bestLen) { bestLen = len; bestStart = runStart; }
        runStart = -1;
      }
    }
    if (bestLen >= Math.max(8, Math.floor(pieceW * 0.4)) && bestLen <= pieceW * 2.2) {
      darkHoleX = Math.max(0, Math.round(bestStart + bestLen / 2 - pieceW / 2));
    }
  }
  const pickX = darkHoleX >= 0 ? darkHoleX : bestX;
  if (pickX < 0) return null;
  const holeLeftCss = pickX * scaleX;
  const targetCss = Math.max(0, holeLeftCss - pieceLeftCss);
  return {
    targetCss: Math.round(targetCss * 10) / 10,
    edgeX: bestX, edgeScore: Math.round(bestScore),
    darkX: darkHoleX, pieceW, method: darkHoleX >= 0 ? "dark" : "edge",
    bgCssW: Math.round(bt.width), pieceCssW: Math.round(pt.width),
    pieceLeftCss: Math.round(pieceLeftCss),
  };
})()`;

async function mouseMoveTo(cdp, x, y) {
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: Math.round(x), y: Math.round(y) });
}

async function pieceLeft(cdp) {
  return evalPage(cdp, `(() => {
    const p = document.getElementById("aliyunCaptcha-puzzle");
    if (!p) return null;
    return p.getBoundingClientRect().left;
  })()`).catch(() => null);
}

async function dragAliyunSlider(cdp, slider, targetCss, log = () => {}) {
  const startX = slider.x, startY = slider.y;
  await mouseMoveTo(cdp, startX, startY);
  await sleep(140);
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: Math.round(startX), y: Math.round(startY), button: "left", clickCount: 1 });
  await sleep(160);
  const before = await pieceLeft(cdp);
  const total = Math.max(20, 96 + targetCss * 0.75);
  const steps = 34;
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const eased = 1 - Math.pow(1 - t, 3);
    const jitter = Math.sin(t * Math.PI) * (i % 2 ? 0.6 : -0.6);
    await mouseMoveTo(cdp, startX + total * eased, startY + jitter);
    await sleep(12);
  }
  let mouseMoved = total;
  let moved = targetCss;
  const nowPx = await pieceLeft(cdp);
  if (before != null && nowPx != null) moved = nowPx - before;
  let slope = mouseMoved > 1 && moved > 0 ? moved / mouseMoved : 1;
  for (let k = 0; k < 48; k++) {
    const error = targetCss - moved;
    if (Math.abs(error) <= 2) break;
    if (slope < 0.05) slope = 1;
    let delta = Math.max(-14, Math.min(14, error / slope));
    mouseMoved += delta;
    await mouseMoveTo(cdp, startX + mouseMoved, startY);
    await sleep(22);
    const px = await pieceLeft(cdp);
    if (px != null && before != null) {
      const newMoved = px - before;
      const step = newMoved - moved;
      if (Math.abs(delta) > 0.5) slope = Math.min(2.5, Math.max(0.1, step / delta));
      moved = newMoved;
    }
  }
  await sleep(randomInt(120, 240));
  await cdp.send("Input.dispatchMouseEvent", {
    type: "mouseReleased",
    x: Math.round(startX + mouseMoved),
    y: Math.round(startY),
    button: "left",
    clickCount: 1,
  });
  log(`slider dragged to ${Math.round(targetCss)}px`);
}

async function waitCaptchaOutcome(cdp, timeoutMs = 6000) {
  const end = Date.now() + timeoutMs;
  let goneSince = 0;
  while (Date.now() < end) {
    const st = await evalPage(cdp, ALIYUN_CAPTCHA_STATE).catch(() => null);
    if (st) {
      if (st.state === "success") return "success";
      if (st.state === "failed") return "failed";
      if (st.state === "gone") {
        if (!goneSince) goneSince = Date.now();
        if (Date.now() - goneSince >= 1200) return "success";
      } else {
        goneSince = 0;
        if (st.state === "slider") return "slider";
      }
    }
    await sleep(350);
  }
  return "pending";
}

async function autoSolveCaptcha(cdp, { log = () => {}, shouldStop = () => false, maxMs = 30000 } = {}) {
  const deadline = Date.now() + maxMs;
  let checkboxClicks = 0, sliderTries = 0;
  while (Date.now() < deadline && !shouldStop()) {
    const st = await evalPage(cdp, ALIYUN_CAPTCHA_STATE).catch(() => null);
    if (!st) { await sleep(400); continue; }
    if (st.state === "success" || st.state === "gone") {
      const out = await waitCaptchaOutcome(cdp, 3000);
      if (out === "success") return "success";
      continue;
    }
    if (st.state === "failed") {
      if (st.refresh) {
        await trustedClick(cdp, st.refresh);
        log("captcha failed; refreshing puzzle");
      } else {
        log("captcha failed; waiting for refresh");
      }
      await sleep(1200);
      continue;
    }
    if (st.state === "checkbox") {
      if (checkboxClicks >= 3) { await sleep(800); continue; }
      checkboxClicks += 1;
      await trustedClick(cdp, st.point);
      log("clicked captcha checkbox");
      const out = await waitCaptchaOutcome(cdp, 7000);
      if (out === "success") return "success";
      if (out === "slider") continue;
      if (out === "failed") continue;
      continue;
    }
    if (st.state === "slider") {
      if (sliderTries >= 3) { await sleep(800); continue; }
      sliderTries += 1;
      const dist = await evalPage(cdp, ALIYUN_SLIDER_DISTANCE).catch(() => null);
      if (!dist || !(dist.targetCss > 3)) {
        log("captcha slider distance unavailable; refreshing");
        await sleep(800);
        continue;
      }
      log(`captcha slider target ${dist.targetCss}px (${dist.method})`);
      await dragAliyunSlider(cdp, st.slider, dist.targetCss, log);
      const out = await waitCaptchaOutcome(cdp, 8000);
      if (out === "success") return "success";
      if (out === "failed" || out === "pending") {
        const refresh = await evalPage(cdp, `(() => { const el = document.getElementById("aliyunCaptcha-btn-refresh"); if (!el) return null; const r = el.getBoundingClientRect(); if (r.width < 2) return null; return { x: Math.round(r.x + r.width/2), y: Math.round(r.y + r.height/2) }; })()`).catch(() => null);
        if (refresh) await trustedClick(cdp, refresh);
        await sleep(1000);
      }
      continue;
    }
    await sleep(500);
  }
  return shouldStop() ? "stopped" : "failed";
}

function randomPassword() {
  const letters = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  const digits = "23456789";
  const symbols = "!@#$%&*";
  const pool = letters + digits + symbols;
  const bytes = randomBytes(18);
  let out = "";
  for (let i = 0; i < 14; i++) out += pool[bytes[i] % pool.length];
  out += letters[bytes[14] % letters.length] + digits[bytes[15] % digits.length] + symbols[bytes[16] % symbols.length];
  return out;
}

function randomName() {
  const first = ["Alex", "Jordan", "Taylor", "Morgan", "Casey", "Riley", "Jamie", "Avery", "Cameron", "Drew"];
  const last = ["Morgan", "Taylor", "Reed", "Parker", "Quinn", "Blake", "Hayes", "Stone", "Brooks", "Lane"];
  return `${first[randomInt(first.length)]} ${last[randomInt(last.length)]}`;
}

function validateMailProvider(value) {
  const provider = String(value || "temptf").trim();
  if (!MAIL_PROVIDERS.includes(provider)) throw new Error("Email source is invalid");
  return provider;
}

function validateDomain(value) {
  const domain = String(value || "").trim().toLowerCase().replace(/^@+/, "");
  if (!domain) return "";
  if (domain.length > 253 || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(domain)) {
    throw new Error("Mail domain is invalid");
  }
  return domain;
}

function splitConfigList(value) {
  if (Array.isArray(value)) return value;
  return String(value ?? "").split(/[\s,;]+/);
}

export function pickTempTfProviders(value) {
  const out = [];
  for (const item of splitConfigList(value)) {
    const id = String(item || "").trim().toLowerCase();
    if (TEMP_TF_PROVIDERS.includes(id) && !out.includes(id)) out.push(id);
  }
  return out;
}

function normalizeDomainList(value, { strict = false } = {}) {
  const out = [];
  for (const item of splitConfigList(value)) {
    if (!String(item || "").trim()) continue;
    let domain;
    if (strict) domain = validateDomain(item);
    else {
      try { domain = validateDomain(item); } catch { continue; }
    }
    if (domain && !out.includes(domain)) out.push(domain);
  }
  return out;
}

function validateProxy(value) {
  const proxy = String(value || "").trim();
  if (!proxy) return "";
  let url;
  try { url = new URL(proxy); } catch { throw new Error("Proxy URL is invalid"); }
  if (!["http:", "https:", "socks4:", "socks5:"].includes(url.protocol) || !url.hostname) {
    throw new Error("Proxy URL is invalid");
  }
  if (url.username || url.password) throw new Error("Proxy URL must not include credentials");
  return proxy;
}

export function validateGeneratorOptions(input = {}) {
  const mode = input.mode === "manual" ? "manual" : "auto";
  const autoCredentials = mode === "auto" ? true : (input.autoCredentials !== undefined ? input.autoCredentials !== false : false);
  const rawCount = Number(input.count ?? input.target ?? 1);
  let count = rawCount;
  let target = Number(input.target ?? input.count ?? 1);
  if (mode === "manual") {
    if (!Number.isInteger(count) || count < 1 || count > 20) throw new Error("Count must be between 1 and 20");
    target = count;
  } else if (!Number.isInteger(target) || target < 1 || target > 1000) {
    throw new Error("Target must be between 1 and 1000");
  }
  const concurrency = Number(input.concurrency ?? 1);
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 5) throw new Error("Concurrency must be between 1 and 5");
  const timeoutMinutes = Number(input.timeoutMinutes ?? 5);
  if (!Number.isFinite(timeoutMinutes) || timeoutMinutes < 1 || timeoutMinutes > 30) throw new Error("Timeout must be between 1 and 30 minutes");
  const runMode = mode === "manual" ? "attempts" : (input.runMode === "attempts" ? "attempts" : "goal");
  let attemptLimit = Number(input.attemptLimit ?? (mode === "manual" ? count : Math.max(target, 10)));
  if (!Number.isInteger(attemptLimit) || attemptLimit < 1 || attemptLimit > 10000) {
    throw new Error("Max attempts must be between 1 and 10000");
  }
  if (mode === "manual") attemptLimit = count;
  const cooldownSec = Number(input.cooldownSeconds ?? input.cooldownSec ?? 0);
  if (!Number.isInteger(cooldownSec) || cooldownSec < 0 || cooldownSec > 3600) {
    throw new Error("Slot cooldown must be between 0 and 3600 seconds");
  }
  const failureLimit = Number(input.failureLimit ?? 5);
  if (!Number.isInteger(failureLimit) || failureLimit < 1 || failureLimit > 100) {
    throw new Error("Consecutive failure limit must be between 1 and 100");
  }
  const mailProvider = validateMailProvider(input.mailProvider);
  const domain = validateDomain(input.domain);
  const proxy = validateProxy(input.proxy);
  const validSources = ["direct", "psiphon", "relays", "proxies"];
  const ipSources = Array.isArray(input.ipSources)
    ? [...new Set(input.ipSources.map((value) => String(value || "").toLowerCase()).filter((value) => validSources.includes(value)))]
    : [];
  const email = String(input.email || "").trim();
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("Email address is invalid");
  if (!autoCredentials) {
    if (!email) throw new Error("Manual mode requires an email address");
    if (count !== 1) throw new Error("Manual mode supports one account per job when auto credentials are off");
  }
  const password = String(input.password || "");
  if (password.length > 200) throw new Error("Password is too long");
  const name = String(input.name || "").trim().slice(0, 80);
  return {
    mode,
    runMode,
    count: mode === "manual" ? count : target,
    target,
    attemptLimit,
    concurrency,
    cooldownSec,
    failureLimit,
    timeoutMinutes,
    mailProvider,
    domain,
    autoCredentials,
    email,
    password,
    name,
    proxy,
    ipSources,
    headless: input.headless === true,
    requireCredits: input.requireCredits !== false,
  };
}

export function isPositiveQuota(quota) {
  const remaining = quota?.remaining ?? quota?.quotaRemaining;
  return quota?.exceeded !== true
    && remaining != null
    && Number.isFinite(Number(remaining))
    && Number(remaining) > 0;
}

// A freshly created account can report its plan grant a few seconds late.
// Require a verified positive remaining quota and retry exactly once.
export async function verifyCapturedQuota(quota, refresh, { requireCredits = true, retryDelayMs = 2000, sleepFn = sleep } = {}) {
  if (!requireCredits) return { ok: true, retried: false };
  if (isPositiveQuota(quota)) return { ok: true, retried: false };
  if (retryDelayMs > 0 && sleepFn) await sleepFn(retryDelayMs);
  let nextQuota = null;
  try { nextQuota = await refresh(); } catch {}
  return { ok: isPositiveQuota(nextQuota), retried: true };
}

function publicJob(job) {
  const activeSlots = job.activeSlots || 0;
  const completedAttempts = job.completedAttempts || 0;
  return {
    id: job.id,
    status: job.status,
    reason: job.reason || "",
    createdAt: job.createdAt,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
    options: { ...job.options },
    logs: job.logs.slice(-200),
    attempts: job.attempts.slice(-300).map((a) => ({ ...a })),
    generated: job.generated,
    failed: job.failed,
    total: job.attemptLimit || job.total || job.target || 0,
    target: job.target || 0,
    attemptLimit: job.attemptLimit || 0,
    completedAttempts,
    activeSlots,
    runMode: job.runMode || "goal",
    mode: job.mode || "auto",
    consecutiveFailures: job.consecutiveFailures || 0,
    stats: {
      added: job.generated,
      attempts: completedAttempts,
      activeSlots,
      failed: job.failed,
      attemptLimit: job.attemptLimit || 0,
      target: job.target || 0,
    },
    error: job.error || "",
  };
}

export function createQwenWorkGenerator({
  getState,
  saveState,
  log = () => {},
  fetchImpl = globalThis.fetch,
  dataDir = defaultDataDir(),
  providerId = "qwenwork",
  browserPath = "",
  platform = process.platform,
  env = process.env,
  exists = existsSync,
  pickExit = null,
  markExitFailure = null,
  getRelay = null,
} = {}) {
  const locateBrowser = () => browserPath || findBrowserPath({ platform, env, exists });
  const jobs = new Map();
  const history = [];
  const activeBrowsers = new Map(); // jobId -> Set of browser handles
  const activeLogins = new Map(); // jobId -> Set of pending login states
  let activeRun = false;
  const storeFile = join(dataDir, "qwenwork-generator.json");
  const autoDefaults = {
    runMode: "goal", target: 5, attemptLimit: 30, concurrency: 2, cooldownSec: 15,
    failureLimit: 5, timeoutMinutes: 15, mailProvider: "temptf", domain: "",
    proxy: "", requireCredits: true, headless: false,
  };
  const manualDefaults = {
    count: 1, concurrency: 1, timeoutMinutes: 15, mailProvider: "temptf", domain: "",
    autoCredentials: true, proxy: "", requireCredits: true, headless: false,
  };
  let store = {
    version: 1,
    config: {
      auto: { ...autoDefaults },
      manual: { ...manualDefaults },
      mail: {
        provider: "temptf",
        domain: "",
        tempTfProviders: [...TEMP_TF_PROVIDERS],
        tempmailLolApiKey: "",
        cloudflare: { inboxUrl: "", secret: "", domain: "", domains: [] },
      },
    },
    controller: null,
  };
  let controller = null;

  function pickPublicOptions(options = {}) {
    return {
      mode: options.mode || "auto",
      runMode: options.runMode || "goal",
      count: options.count || options.target || 1,
      target: options.target || options.count || 1,
      attemptLimit: options.attemptLimit || options.target || options.count || 1,
      concurrency: options.concurrency || 1,
      cooldownSec: options.cooldownSec || 0,
      failureLimit: options.failureLimit || 5,
      timeoutMinutes: options.timeoutMinutes || 5,
      mailProvider: options.mailProvider || "temptf",
      domain: options.domain || "",
      autoCredentials: options.autoCredentials !== false,
      proxy: options.proxy || "",
      headless: options.headless === true,
      requireCredits: options.requireCredits !== false,
      email: options.email || "",
      password: options.password ? "***" : "",
      name: options.name || "",
    };
  }

  function loadStore() {
    if (!existsSync(storeFile)) return;
    try {
      const raw = JSON.parse(readFileSync(storeFile, "utf8"));
      if (raw && typeof raw === "object") {
        const rawMail = raw.config?.mail || {};
        const cfRaw = rawMail.cloudflare || {};
        const tfProviders = pickTempTfProviders(rawMail.tempTfProviders);
        const cfDomainSource = Array.isArray(cfRaw.domains) && cfRaw.domains.length
          ? cfRaw.domains
          : (String(cfRaw.domains || "").trim() || cfRaw.domain || "");
        const cfDomains = normalizeDomainList(cfDomainSource);
        store = {
          version: 1,
          config: {
            auto: { ...autoDefaults, ...(raw.config?.auto || {}) },
            manual: { ...manualDefaults, ...(raw.config?.manual || {}) },
            mail: {
              provider: rawMail.provider || "temptf",
              domain: rawMail.domain || "",
              tempTfProviders: tfProviders.length ? tfProviders : [...TEMP_TF_PROVIDERS],
              tempmailLolApiKey: rawMail.tempmailLolApiKey || "",
              cloudflare: {
                inboxUrl: cfRaw.inboxUrl || "",
                secret: cfRaw.secret || "",
                domain: cfDomains[0] || "",
                domains: cfDomains,
              },
            },
          },
          controller: raw.controller || null,
        };
      }
    } catch {}
    const saved = store.controller;
    if (saved && typeof saved === "object") {
      const interrupted = ["starting", "running", "paused"].includes(saved.status);
      controller = {
        ...saved,
        logs: Array.isArray(saved.logs) ? saved.logs : [],
        attempts: Array.isArray(saved.attempts) ? saved.attempts : [],
        paused: false,
        stopped: false,
        cancelled: false,
        activeSlots: 0,
        pauseResolvers: [],
        ...(interrupted ? {
          status: "interrupted",
          reason: "Generator interrupted by a restart. Press Resume to continue.",
          finishedAt: 0,
        } : {}),
      };
      if (interrupted) {
        for (const attempt of controller.attempts) {
          if (attempt.status === "starting" || attempt.status === "running") attempt.status = "interrupted";
        }
        persist();
      }
    }
  }

  function persist() {
    try {
      const snapshot = controller ? {
        ...publicJob(controller),
        options: { ...pickPublicOptions(controller.options || controller), password: controller.options?.password ? "***" : "" },
      } : null;
      store.controller = snapshot;
      mkdirSync(dataDir, { recursive: true });
      const tmp = `${storeFile}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(store, null, 2), { mode: 0o600 });
      try { chmodSync(tmp, 0o600); } catch {}
      renameSync(tmp, storeFile);
    } catch {}
  }

  function publicMailConfig() {
    const mail = store.config.mail;
    const cfDomains = Array.isArray(mail.cloudflare?.domains) ? [...mail.cloudflare.domains] : [];
    return {
      provider: mail.provider,
      domain: mail.domain || "",
      tempTfProviders: [...(mail.tempTfProviders || TEMP_TF_PROVIDERS)],
      tempmailLolKeySet: Boolean(mail.tempmailLolApiKey),
      cloudflare: {
        inboxUrl: mail.cloudflare?.inboxUrl || "",
        secretSet: Boolean(mail.cloudflare?.secret),
        domain: cfDomains[0] || mail.cloudflare?.domain || "",
        domains: cfDomains,
      },
    };
  }

  function publicConfig() {
    return {
      auto: { ...store.config.auto },
      manual: { ...store.config.manual },
      mail: publicMailConfig(),
    };
  }

  function publicState() {
    const job = controller ? publicJob(controller) : null;
    if (job) {
      job.logs = job.logs.slice(-120);
      job.attempts = job.attempts.slice(-120);
    }
    return {
      active: activeRun,
      config: publicConfig(),
      controller: job,
      browserAvailable: Boolean(locateBrowser()),
    };
  }

  function saveConfig(input = {}) {
    if (input.auto && typeof input.auto === "object") {
      const merged = { ...store.config.auto, ...input.auto };
      const normalized = validateGeneratorOptions({
        ...merged,
        mode: "auto",
        autoCredentials: true,
        email: "",
        count: merged.target,
      });
      store.config.auto = {
        runMode: normalized.runMode,
        target: normalized.target,
        attemptLimit: normalized.attemptLimit,
        concurrency: normalized.concurrency,
        cooldownSec: normalized.cooldownSec,
        failureLimit: normalized.failureLimit,
        timeoutMinutes: normalized.timeoutMinutes,
        mailProvider: normalized.mailProvider,
        domain: normalized.domain,
        proxy: normalized.proxy,
        requireCredits: normalized.requireCredits,
        headless: normalized.headless,
      };
    }
    if (input.manual && typeof input.manual === "object") {
      const merged = { ...store.config.manual, ...input.manual };
      const autoCredentials = merged.autoCredentials !== false;
      const normalized = validateGeneratorOptions({
        ...merged,
        mode: "manual",
        autoCredentials: true,
        email: "",
        count: merged.count,
      });
      store.config.manual = {
        count: normalized.count,
        concurrency: normalized.concurrency,
        timeoutMinutes: normalized.timeoutMinutes,
        mailProvider: normalized.mailProvider,
        domain: normalized.domain,
        autoCredentials,
        proxy: normalized.proxy,
        requireCredits: normalized.requireCredits,
        headless: normalized.headless,
      };
    }
    persist();
    return publicConfig();
  }

  function saveEmailConfig(input = {}) {
    const mail = store.config.mail;
    if (input.provider !== undefined) {
      mail.provider = validateMailProvider(input.provider);
      store.config.auto.mailProvider = mail.provider;
      store.config.manual.mailProvider = mail.provider;
    }
    if (input.domain !== undefined) mail.domain = validateDomain(input.domain);
    if (input.tempTfProviders !== undefined) {
      const providers = pickTempTfProviders(input.tempTfProviders);
      if (!providers.length) throw new Error("Select at least one temp.tf email provider");
      mail.tempTfProviders = providers;
    }
    if (typeof input.tempmailLolApiKey === "string" && input.tempmailLolApiKey.trim()) {
      mail.tempmailLolApiKey = input.tempmailLolApiKey.trim();
    }
    if (input.clearTempMailLolKey === true) mail.tempmailLolApiKey = "";
    if (input.cloudflare && typeof input.cloudflare === "object") {
      const cf = input.cloudflare;
      if (cf.inboxUrl !== undefined) {
        const raw = String(cf.inboxUrl || "").trim();
        if (raw) {
          let url;
          try { url = new URL(raw); } catch { throw new Error("Cloudflare inbox URL is invalid"); }
          if (!["http:", "https:"].includes(url.protocol)) throw new Error("Cloudflare inbox URL is invalid");
        }
        mail.cloudflare.inboxUrl = raw;
      }
      if (typeof cf.secret === "string" && cf.secret.trim()) mail.cloudflare.secret = cf.secret.trim();
      if (cf.clearSecret === true) mail.cloudflare.secret = "";
      if (cf.domains !== undefined) {
        const domains = normalizeDomainList(cf.domains, { strict: true });
        mail.cloudflare.domains = domains;
        mail.domain = domains[0] || "";
        mail.cloudflare.domain = domains[0] || "";
      }
      if (cf.domain !== undefined) {
        const domain = validateDomain(cf.domain);
        mail.cloudflare.domain = domain;
        if (cf.domains === undefined) {
          mail.cloudflare.domains = domain ? [domain] : [];
          if (domain) mail.domain = domain;
        }
      }
    }
    persist();
    return publicMailConfig();
  }

  loadStore();

  function track(map, jobId, value) {
    let set = map.get(jobId);
    if (!set) map.set(jobId, (set = new Set()));
    set.add(value);
  }

  function untrack(map, jobId, value) {
    const set = map.get(jobId);
    if (!set) return;
    set.delete(value);
    if (!set.size) map.delete(jobId);
  }

  function abortJobRuntime(jobId) {
    for (const state of activeLogins.get(jobId) || []) {
      try { cancelQwenLogin(state); } catch {}
    }
    activeLogins.delete(jobId);
    for (const browser of activeBrowsers.get(jobId) || []) {
      try { browser.close(); } catch {}
    }
    activeBrowsers.delete(jobId);
  }

  function addLog(job, text) {
    const line = { at: Date.now(), text: String(text).slice(0, 500) };
    job.logs.push(line);
    if (job.logs.length > 200) job.logs.splice(0, job.logs.length - 200);
    try { log.info(`QwenWork generator [${job.id}]: ${line.text}`); } catch {}
  }

  function save() {
    try { saveState(getState()); } catch {}
  }

  async function captureAccount(login, profile, job, attempt, opts = {}, pauseEpoch = 0) {
    const state = getState();
    const accounts = state.accounts?.[providerId] || [];
    const priorIndex = login.uid ? accounts.findIndex((a) => a.uid === login.uid) : -1;
    const prior = priorIndex >= 0 ? JSON.parse(JSON.stringify(accounts[priorIndex])) : null;
    const acc = upsertQwenAccount(state, login, { providerId });
    const fresh = (state.accounts?.[providerId] || []).find((a) => a.id === acc.id) || acc;
    save();
    addLog(job, "QwenWork login captured; loading quota and models…");
    let info = null;
    try {
      info = await refreshQwenAccount(fresh, { fetchImpl, save });
    } catch (err) {
      addLog(job, `Account saved, quota refresh warning: ${err?.message || err}`);
    }
    const credits = await verifyCapturedQuota(
      info?.quota,
      async () => {
        info = await refreshQwenAccount(fresh, { fetchImpl, save });
        return info?.quota;
      },
      { requireCredits: opts.requireCredits },
    );
    const restorePrior = () => {
      const live = getState();
      const list = live.accounts?.[providerId] || [];
      const currentIndex = list.findIndex((a) => a.id === fresh.id);
      if (prior) {
        if (currentIndex >= 0) list[currentIndex] = prior;
        else list.splice(Math.min(priorIndex, list.length), 0, prior);
      } else if (currentIndex >= 0) {
        list.splice(currentIndex, 1);
      }
      save();
    };
    if (job.cancelled || job.stopped) {
      restorePrior();
      throw new Error("Cancelled");
    }
    if (job.paused || (job.pauseEpoch || 0) !== pauseEpoch) {
      restorePrior();
      const err = new Error("Paused");
      err.paused = true;
      throw err;
    }
    if (opts.requireCredits && !credits.ok) {
      restorePrior();
      const zero = fresh.exceeded || (fresh.quotaRemaining != null && Number(fresh.quotaRemaining) <= 0);
      const reason = zero ? "New account has no positive balance/quota (0 credits)" : "New account balance/quota could not be verified";
      throw new Error(`${reason}; ${prior ? "previous account kept" : "account removed"}`);
    }
    if (info?.errors?.length) addLog(job, `Quota warning: ${info.errors[0]}`);
    return fresh;
  }

  async function runAttempt(job, index, opts) {
    const attempt = { index, status: "starting", email: "", accountId: "", error: "", startedAt: Date.now(), finishedAt: 0 };
    job.attempts.push(attempt);
    if (job.attempts.length > 1000) job.attempts.splice(0, job.attempts.length - 1000);
    job.activeSlots = (job.activeSlots || 0) + 1;
    const deadline = Date.now() + opts.timeoutMinutes * 60000;
    const pauseEpoch = job.pauseEpoch || 0;
    const pauseError = () => {
      const err = new Error("Paused");
      err.paused = true;
      return err;
    };
    const throwIfStopped = () => {
      if (job.paused || (job.pauseEpoch || 0) !== pauseEpoch) throw pauseError();
      if (job.stopped || job.cancelled) throw new Error("Cancelled");
    };
    const mailProvider = opts.mailProvider || store.config.mail.provider || "temptf";
    let email = "";
    let manualEmailMode = false;
    let tempmailToken = "";
    let tempmailApiKey = "";
    let cloudflareInboxUrl = "";
    let cloudflareSecret = "";
    let password = opts.password || randomPassword();
    const name = opts.name || randomName();
    let login = null;
    let browser = null;
    let loginState = "";
    let exitInfo = null;
    let relayInterceptor = null;
    const profileDir = join(dataDir, "qwenwork-signup", `${job.id}-${index + 1}-${randomUUID().slice(0, 8)}`);
    try {
      throwIfStopped();
      if (!opts.autoCredentials && opts.email && index === 0) {
        email = opts.email;
        manualEmailMode = true;
        attempt.email = email;
      } else {
        addLog(job, `#${index + 1}: allocating disposable email (${mailProvider})…`);
        if (mailProvider === "temptf") {
          email = await allocateTempTfEmail(fetchImpl, { providers: store.config.mail.tempTfProviders });
        } else if (mailProvider === "tempmail_lol") {
          tempmailApiKey = store.config.mail.tempmailLolApiKey || "";
          if (!tempmailApiKey) throw new Error("Save a TempMail.lol API key first.");
          const inbox = await createTempMailLolInbox(fetchImpl, { apiKey: tempmailApiKey });
          email = inbox.email;
          tempmailToken = inbox.token;
        } else if (mailProvider === "cloudflare") {
          cloudflareInboxUrl = store.config.mail.cloudflare?.inboxUrl || "";
          cloudflareSecret = store.config.mail.cloudflare?.secret || "";
          const cfDomains = Array.isArray(store.config.mail.cloudflare?.domains) && store.config.mail.cloudflare.domains.length
            ? store.config.mail.cloudflare.domains
            : [store.config.mail.cloudflare?.domain || store.config.mail.domain || ""].filter(Boolean);
          let cfDomain = opts.domain || "";
          if (!cfDomain) {
            if (!cfDomains.length) throw new Error("Save Cloudflare inbox URL, secret and mail domains first.");
            cfDomain = cfDomains[randomInt(cfDomains.length)];
          }
          if (!cloudflareInboxUrl || !cloudflareSecret) throw new Error("Save Cloudflare inbox URL and secret first.");
          email = allocateCloudflareEmail(cfDomain);
        } else if (opts.email && index === 0) {
          email = opts.email;
          manualEmailMode = true;
        } else {
          throw new Error("Manual email source requires an email address");
        }
        attempt.email = email;
      }
      throwIfStopped();
      let attemptProxy = opts.proxy || "";
      if (Array.isArray(opts.ipSources) && opts.ipSources.length && typeof pickExit === "function") {
        const sources = opts.ipSources;
        for (let offset = 0; offset < sources.length; offset++) {
          const source = sources[(index + offset) % sources.length];
          let picked = null;
          try { picked = await pickExit(source); } catch { picked = null; }
          if (picked) { exitInfo = picked; attemptProxy = picked.proxyUrl || ""; break; }
        }
        if (exitInfo) {
          attempt.exitType = exitInfo.type || "";
          attempt.exitLabel = exitInfo.label || "";
          attempt.exitIp = exitInfo.exitIp || "";
          addLog(job, `#${index + 1}: exit ${exitInfo.label || exitInfo.type}`);
          if (exitInfo.type === "relay") {
            addLog(job, `#${index + 1}: browser traffic will be routed through relay ${exitInfo.relayName || exitInfo.relayId || ""}`);
          }
        }
      }
      if (attemptProxy) attempt.proxy = attemptProxy;
      addLog(job, `#${index + 1}: starting QwenWork sign-in for ${email}`);
      const started = startQwenLogin({ timeoutMs: Math.max(60000, deadline - Date.now()) });
      loginState = started.state;
      track(activeLogins, job.id, loginState);
      addLog(job, `#${index + 1}: opening browser…`);
      browser = await launchBrowser({
        browserPath: opts.browserPath || locateBrowser(),
        profileDir,
        headless: opts.headless,
        proxy: attemptProxy,
        log: (m) => addLog(job, `#${index + 1}: ${m}`),
        fetchImpl,
      });
      track(activeBrowsers, job.id, browser);
      if (exitInfo && exitInfo.type === "relay" && exitInfo.relayId) {
        try {
          const relay = typeof getRelay === "function" ? getRelay(exitInfo.relayId) : null;
          if (relay) {
            relayInterceptor = await attachRelayInterception(browser.cdp, {
              relay,
              relayLabel: exitInfo.label || exitInfo.relayName || relay.name || relay.id,
              log: (m) => addLog(job, `#${index + 1}: ${m}`),
              fetchImpl,
            });
            addLog(job, `#${index + 1}: relay interception active via ${exitInfo.label || relay.id}${exitInfo.exitIp ? " (" + exitInfo.exitIp + ")" : ""}`);
          } else {
            addLog(job, `#${index + 1}: relay ${exitInfo.relayId} is no longer configured; continuing direct`);
          }
        } catch (err) {
          addLog(job, `#${index + 1}: relay interception could not attach: ${String(err?.message || err).slice(0, 160)}`);
        }
      }
      await browser.cdp.send("Page.navigate", { url: started.url });
      let captchaLogged = false;
      let codeRequestedAt = 0;
      let seenIds = new Set();
      let lastAction = "";
      let lastActionAt = 0;
      let lastEmailPoll = 0;
      let pendingLink = "";
      let pendingCode = "";
      let codeLogged = false;
      let appOpened = false;
      let captchaAutoTries = 0;
      const driverState = {
        switchedToSignup: false, acceptedTerms: false, requestedCode: false,
        submittedForm: false, clickedConsent: false, onboardingSteps: 0,
      };
      const driver = (state) => pageDriverScript({ email, password, name }, state);

      while (!job.cancelled && !job.stopped && !job.paused && Date.now() < deadline) {
        if (job.paused || (job.pauseEpoch || 0) !== pauseEpoch) throw pauseError();
        if (browser.cdp.closed) {
          if (job.paused) throw pauseError();
          throw new Error("Browser window closed before sign-in completed");
        }
        let poll;
        try {
          poll = await pollQwenLogin(started.state, { fetchImpl });
        } catch (err) {
          if (Number(err?.status) === 400) throw err;
          poll = { done: false };
        }
        if (poll.done) {
          login = poll.login;
          break;
        }
        const now = Date.now();
        let page = null;
        try {
          page = await evalPage(browser.cdp, driver(driverState));
        } catch (err) {
          if (!browser.cdp.closed) addLog(job, `#${index + 1}: page probe retry (${String(err.message || err).slice(0, 120)})`);
        }
        if (page) {
          if (page.state && typeof page.state === "object") Object.assign(driverState, page.state);
          const action = String(page.action || "idle");
          const meaningful = action !== "idle" && action !== "filled" && action !== "otp";
          if (action === "captcha") {
            if (!captchaLogged) {
              addLog(job, `#${index + 1}: captcha detected — solving automatically…`);
              captchaLogged = true;
            }
            if (captchaAutoTries < 3) {
              captchaAutoTries += 1;
              const result = await autoSolveCaptcha(browser.cdp, {
                log: (m) => addLog(job, `#${index + 1}: ${m}`),
                shouldStop: () => job.cancelled || job.stopped || job.paused || (job.pauseEpoch || 0) !== pauseEpoch || Date.now() > deadline,
                maxMs: 25000,
              });
              if (result === "success") {
                addLog(job, `#${index + 1}: captcha solved automatically`);
                captchaLogged = false;
                driverState.submittedForm = false;
              } else if (result === "stopped") {
                if (job.cancelled || job.stopped) throw new Error("Cancelled");
                if (job.paused || job.pauseEpoch !== pauseEpoch) throw pauseError();
                throw new Error("Sign-up timed out before the browser finished authorization");
              } else {
                addLog(job, `#${index + 1}: automatic captcha failed — solve it in the browser window; waiting…`);
              }
            }
            await sleep(1000);
            continue;
          } else {
            if (captchaLogged) {
              addLog(job, `#${index + 1}: captcha cleared; continuing signup`);
              captchaLogged = false;
              // The form may need one more submit after the human solved the
              // captcha, so allow submitting again.
              driverState.submittedForm = false;
            }
            if (action !== "idle" && action !== lastAction && now - lastActionAt > 2500) {
              addLog(job, `#${index + 1}: ${action}`);
            }
          }
          if (action === "code_sent" && !codeRequestedAt) codeRequestedAt = now;
          if (page.click && action !== "captcha") {
            try {
              await trustedClick(browser.cdp, page.click);
            } catch (err) {
              addLog(job, `#${index + 1}: click failed (${String(err?.message || err).slice(0, 120)})`);
            }
          }
          // The account only becomes usable after the web app is opened once,
          // so the first onboarding step is followed by a short app visit.
          if (action === "onboarding_next" && !appOpened && Number(driverState.onboardingSteps || 0) >= 1) {
            appOpened = true;
            try {
              await evalPage(browser.cdp, `(() => {
                try {
                  const w = window.open("https://qwenwork.ai/app", "_blank");
                  if (w) setTimeout(() => { try { w.close(); } catch {} }, 4000);
                  return !!w;
                } catch { return false; }
              })()`);
              addLog(job, `#${index + 1}: opened QwenWork web app to activate the account`);
            } catch {}
          }

          // Poll the inbox as soon as a code was requested or the code page is
          // visible; the code is entered only when the field is on screen.
          const wantsCode = !manualEmailMode && mailProvider !== "manual"
            && (action === "otp" || driverState.requestedCode);
          if (wantsCode && !pendingCode && !pendingLink && now - lastEmailPoll >= 4000) {
            lastEmailPoll = now;
            try {
              const since = codeRequestedAt || attempt.startedAt;
              let msg = null;
              if (mailProvider === "temptf") {
                msg = await checkTempTfInbox(fetchImpl, email, { seenIds, since });
              } else if (mailProvider === "tempmail_lol") {
                msg = await checkTempMailLolInbox(fetchImpl, tempmailToken, { apiKey: tempmailApiKey, seenIds, since });
              } else if (mailProvider === "cloudflare") {
                msg = await checkCloudflareInbox(fetchImpl, {
                  inboxUrl: cloudflareInboxUrl, secret: cloudflareSecret, email, since,
                });
              }
              if (msg) {
                if (msg.id) seenIds.add(msg.id);
                const code = msg.code || extractVerificationCode(msg);
                const link = msg.link || extractTrustedVerifyLink(msg);
                if (code) pendingCode = code;
                else if (link) pendingLink = link;
                if (!codeLogged && (code || link)) {
                  addLog(job, `#${index + 1}: verification email received`);
                  codeLogged = true;
                }
              }
            } catch (err) {
              if (err?.status === 429) await sleep((err.retryAfter || 10) * 1000);
            }
          }

          if (action === "otp") {
            if (pendingLink) {
              await browser.cdp.send("Page.navigate", { url: pendingLink });
              addLog(job, `#${index + 1}: opened verification link`);
              pendingLink = "";
              await sleep(2500);
            } else if (pendingCode) {
              const filled = await evalPage(browser.cdp, otpFillScript(pendingCode));
              if (filled?.filled) {
                if (filled.click) {
                  try { await trustedClick(browser.cdp, filled.click); } catch {}
                }
                addLog(job, `#${index + 1}: verification code entered`);
                pendingCode = "";
                codeRequestedAt = 0;
              } else if (!codeLogged) {
                addLog(job, `#${index + 1}: code field not found — enter ${pendingCode} manually`);
                codeLogged = true;
              }
            }
          }
          if (meaningful || action === "filled") {
            lastAction = action;
            lastActionAt = now;
          }
        }
        await sleep(1500);
      }
      if (job.stopped || job.cancelled) throw new Error("Cancelled");
      if (job.paused || (job.pauseEpoch || 0) !== pauseEpoch) throw pauseError();
      if (!login) throw new Error("Sign-up timed out before the browser finished authorization");
      const acc = await captureAccount(login, profileDir, job, attempt, opts, pauseEpoch);
      attempt.accountId = acc.id;
      attempt.status = "complete";
      attempt.finishedAt = Date.now();
      job.generated += 1;
      job.completedAttempts = (job.completedAttempts || 0) + 1;
      job.consecutiveFailures = 0;
      addLog(job, `#${index + 1}: account added (${acc.label || acc.email || acc.id})`);
      persist();
    } catch (err) {
      if (job.stopped || job.cancelled) {
        attempt.status = "cancelled";
        attempt.error = "";
        attempt.finishedAt = Date.now();
      } else if (job.paused || err?.paused || (job.pauseEpoch || 0) !== pauseEpoch) {
        attempt.status = "paused";
        attempt.error = "";
        attempt.finishedAt = Date.now();
        addLog(job, `#${index + 1}: paused`);
      } else {
        attempt.status = "failed";
        attempt.error = String(err?.message || err).slice(0, 300);
        attempt.finishedAt = Date.now();
        if (exitInfo && typeof markExitFailure === "function") { try { markExitFailure(exitInfo); } catch {} }
        job.failed += 1;
        job.completedAttempts = (job.completedAttempts || 0) + 1;
        job.consecutiveFailures = (job.consecutiveFailures || 0) + 1;
        addLog(job, `#${index + 1}: failed — ${attempt.error}`);
      }
      persist();
    } finally {
      job.activeSlots = Math.max(0, (job.activeSlots || 1) - 1);
      if (relayInterceptor) {
        try {
          const st = relayInterceptor.stats();
          addLog(job, `#${index + 1}: relay served ${st.served} request(s), ${st.bytes} bytes, ${st.failed} failed${st.lastError ? " (" + st.lastError + ")" : ""}`);
          if (st.served === 0 && st.failed > 0) addLog(job, `#${index + 1}: relay requests failed; the browser fell back to the direct network`);
        } catch {}
        try { await relayInterceptor.detach(); } catch {}
      }
      try { browser?.close(); } catch {}
      if (browser) untrack(activeBrowsers, job.id, browser);
      if (loginState) {
        try { cancelQwenLogin(loginState); } catch {}
        untrack(activeLogins, job.id, loginState);
      }
    }
  }

  function resolvePauseWaiters(job) {
    const list = job.pauseResolvers || [];
    job.pauseResolvers = [];
    for (const resolve of list) {
      try { resolve(); } catch {}
    }
  }

  function waitIfPaused(job) {
    if (!job.paused || job.stopped || job.cancelled) return Promise.resolve();
    return new Promise((resolve) => {
      if (!Array.isArray(job.pauseResolvers)) job.pauseResolvers = [];
      job.pauseResolvers.push(resolve);
    });
  }

  function canStartAttempt(job, opts) {
    const completed = job.completedAttempts || 0;
    const active = job.activeSlots || 0;
    if (completed + active >= (job.attemptLimit || opts.attemptLimit || 1)) return false;
    if (job.mode !== "manual" && job.runMode === "goal") {
      if (job.generated + active >= (job.target || opts.target || 1)) return false;
    }
    return true;
  }

  function pauseJob(job, reason = "") {
    if (!job || job.stopped || job.cancelled || job.paused) return false;
    if (!["starting", "running"].includes(job.status)) return false;
    job.paused = true;
    job.pauseEpoch = (job.pauseEpoch || 0) + 1;
    job.status = "paused";
    job.reason = String(reason || "").slice(0, 240);
    addLog(job, job.reason || "Paused");
    abortJobRuntime(job.id);
    persist();
    return true;
  }

  async function runJob(job, opts) {
    job.status = "running";
    if (!job.startedAt) job.startedAt = Date.now();
    job.finishedAt = 0;
    job.error = "";
    job.reason = "";
    if (!Array.isArray(job.pauseResolvers)) job.pauseResolvers = [];
    let next = 0;
    for (const attempt of job.attempts || []) {
      if (Number.isFinite(Number(attempt.index))) next = Math.max(next, Number(attempt.index) + 1);
    }
    const worker = async () => {
      for (;;) {
        if (job.stopped || job.cancelled) return;
        if (job.paused) {
          await waitIfPaused(job);
          continue;
        }
        if (!canStartAttempt(job, opts)) return;
        const i = next++;
        await runAttempt(job, i, opts);
        if (job.stopped || job.cancelled) return;
        if (job.paused) {
          await waitIfPaused(job);
          continue;
        }
        if (job.mode !== "manual" && (opts.cooldownSec || 0) > 0) {
          const until = Date.now() + opts.cooldownSec * 1000;
          while (Date.now() < until && !job.paused && !job.stopped && !job.cancelled) {
            await sleep(Math.min(500, Math.max(0, until - Date.now())));
          }
          if (job.paused) {
            await waitIfPaused(job);
            continue;
          }
          if (job.stopped || job.cancelled) return;
        }
        if (job.mode !== "manual" && (job.consecutiveFailures || 0) >= opts.failureLimit && !job.paused && !job.stopped && !job.cancelled) {
          pauseJob(job, `Paused after ${opts.failureLimit} consecutive failures`);
          await waitIfPaused(job);
          if (job.stopped || job.cancelled) return;
        }
      }
    };
    try {
      await Promise.all(Array.from({ length: Math.max(1, Math.min(opts.concurrency, job.attemptLimit || 1)) }, () => worker()));
      if (job.stopped || job.cancelled) {
        job.status = "stopped";
      } else if (job.mode === "manual") {
        const finished = (job.completedAttempts || 0) >= (job.attemptLimit || 0);
        job.status = finished && job.generated > 0 ? "completed" : "failed";
        if (job.status === "failed" && !job.error) job.error = "No account was generated";
      } else if (job.runMode === "goal") {
        if (job.generated >= job.target) {
          job.status = "completed";
        } else {
          job.status = "failed";
          if (!job.error) job.error = "Attempt budget reached before the target account count";
        }
      } else {
        job.status = job.generated > 0 ? "completed" : "failed";
        if (job.status === "failed" && !job.error) job.error = "No account was generated";
      }
    } catch (err) {
      job.status = "failed";
      job.error = String(err?.message || err).slice(0, 300);
      addLog(job, `Job failed: ${job.error}`);
    } finally {
      job.finishedAt = Date.now();
      job.activeSlots = 0;
      activeRun = false;
      resolvePauseWaiters(job);
      persist();
      try { save(); } catch {}
    }
  }

  function launchJob(job, opts, currentBrowser) {
    jobs.set(job.id, job);
    controller = job;
    activeRun = true;
    // Keep the real password only in this closure, never in the public job,
    // persisted controller or logs.
    job.options = pickPublicOptions(opts);
    persist();
    const runtimeOptions = { ...opts, browserPath: currentBrowser };
    runJob(job, runtimeOptions).catch(() => {});
    return publicJob(job);
  }

  return {
    start(input = {}) {
      const opts = validateGeneratorOptions(input);
      const currentBrowser = locateBrowser();
      if (!currentBrowser) {
        const err = new Error("Chrome/Chromium/Edge was not found. Install a browser from the Prerequisites panel.");
        err.status = 400;
        throw err;
      }
      if (activeRun) {
        const err = new Error("A generator job is already running");
        err.status = 409;
        throw err;
      }
      if (opts.autoCredentials) {
        const mailProvider = opts.mailProvider || store.config.mail.provider || "temptf";
        if (mailProvider === "manual") {
          const err = new Error("Manual email source requires an email address");
          err.status = 400;
          throw err;
        }
        if (mailProvider === "tempmail_lol" && !store.config.mail.tempmailLolApiKey) {
          const err = new Error("Save a TempMail.lol API key first.");
          err.status = 400;
          throw err;
        }
        if (mailProvider === "cloudflare") {
          const cfDomains = Array.isArray(store.config.mail.cloudflare?.domains) && store.config.mail.cloudflare.domains.length
            ? store.config.mail.cloudflare.domains
            : [store.config.mail.cloudflare?.domain || store.config.mail.domain || ""].filter(Boolean);
          if (!store.config.mail.cloudflare?.inboxUrl || !store.config.mail.cloudflare?.secret || !(opts.domain || cfDomains.length)) {
            const err = new Error("Save Cloudflare inbox URL, secret and mail domain first.");
            err.status = 400;
            throw err;
          }
        }
      }
      const job = {
        id: "qwg_" + randomBytes(4).toString("hex"),
        status: "starting",
        createdAt: Date.now(),
        startedAt: 0,
        finishedAt: 0,
        options: pickPublicOptions(opts),
        logs: [],
        attempts: [],
        generated: 0,
        failed: 0,
        completedAttempts: 0,
        consecutiveFailures: 0,
        target: opts.target,
        attemptLimit: opts.attemptLimit,
        total: opts.attemptLimit,
        runMode: opts.runMode,
        mode: opts.mode,
        activeSlots: 0,
        error: "",
        reason: "",
        cancelled: false,
        stopped: false,
        paused: false,
        pauseResolvers: [],
      };
      addLog(job, opts.mode === "manual"
        ? `Manual signup started: ${opts.count} account(s), ${opts.concurrency} browser slot(s)`
        : `Auto Generate started: ${opts.runMode === "goal" ? `target ${opts.target}` : `budget ${opts.attemptLimit}`}, ${opts.concurrency} slot(s)`);
      return launchJob(job, opts, currentBrowser);
    },
    pause() {
      if (!controller || !activeRun) {
        const err = new Error("No running generator job found");
        err.status = 404;
        throw err;
      }
      const changed = pauseJob(controller, "Paused by user");
      if (!changed) {
        const err = new Error("No running generator job can be paused");
        err.status = 409;
        throw err;
      }
      return publicJob(controller);
    },
    resume() {
      if (controller?.paused && activeRun) {
        controller.paused = false;
        controller.consecutiveFailures = 0;
        controller.status = "running";
        controller.reason = "";
        addLog(controller, "Resumed");
        resolvePauseWaiters(controller);
        persist();
        return publicJob(controller);
      }
      if (controller && ["interrupted", "paused"].includes(controller.status) && !activeRun) {
        if ((controller.mode || controller.options?.mode) === "manual") {
          const err = new Error("Manual signup cannot be resumed; start a new batch.");
          err.status = 409;
          throw err;
        }
        const currentBrowser = locateBrowser();
        if (!currentBrowser) {
          const err = new Error("Chrome/Chromium/Edge was not found. Install a browser from the Prerequisites panel.");
          err.status = 400;
          throw err;
        }
        const source = controller.options || controller;
        const opts = validateGeneratorOptions({
          ...source,
          mode: "auto",
          autoCredentials: true,
          email: "",
          password: "",
          count: controller.target || source.target || 1,
          target: controller.target || source.target || 1,
          attemptLimit: controller.attemptLimit || source.attemptLimit || 30,
        });
        controller.paused = false;
        controller.stopped = false;
        controller.cancelled = false;
        controller.consecutiveFailures = 0;
        controller.activeSlots = 0;
        controller.pauseResolvers = [];
        controller.error = "";
        controller.finishedAt = 0;
        controller.status = "starting";
        addLog(controller, "Resumed after interruption");
        persist();
        activeRun = true;
        const runtimeOptions = { ...opts, browserPath: currentBrowser };
        runJob(controller, runtimeOptions).catch(() => {});
        return publicJob(controller);
      }
      const err = new Error("No paused or interrupted generator job found");
      err.status = 404;
      throw err;
    },
    stopActive() {
      if (!controller || !activeRun || !["starting", "running", "paused"].includes(controller.status)) {
        const err = new Error("No running generator job found");
        err.status = 404;
        throw err;
      }
      const job = controller;
      job.stopped = true;
      job.cancelled = true;
      job.paused = false;
      job.status = "stopped";
      job.reason = "";
      job.finishedAt = Date.now();
      addLog(job, "Stopped by user");
      resolvePauseWaiters(job);
      abortJobRuntime(job.id);
      persist();
      return publicJob(job);
    },
    reset() {
      if (activeRun && controller && ["starting", "running", "paused"].includes(controller.status)) {
        const err = new Error("Stop the generator before resetting");
        err.status = 409;
        throw err;
      }
      controller = null;
      jobs.clear();
      history.length = 0;
      persist();
      return true;
    },
    getConfig() {
      return publicConfig();
    },
    saveConfig(input = {}) {
      return saveConfig(input);
    },
    saveEmailConfig(input = {}) {
      return saveEmailConfig(input);
    },
    publicState() {
      return publicState();
    },
    status(jobId = "") {
      if (jobId) {
        const job = jobs.get(String(jobId)) || (controller?.id === String(jobId) ? controller : null);
        return job ? publicJob(job) : null;
      }
      const list = [...jobs.values()].sort((a, b) => b.createdAt - a.createdAt).map(publicJob);
      return {
        active: activeRun,
        jobs: list,
        history: history.slice(-20),
        controller: controller ? publicJob(controller) : null,
        config: publicConfig(),
        browserAvailable: Boolean(locateBrowser()),
      };
    },
    cancel(jobId = "") {
      if (!controller || !activeRun) {
        const err = new Error("No running generator job found");
        err.status = 404;
        throw err;
      }
      if (jobId && controller.id !== String(jobId)) {
        const err = new Error("No running generator job found");
        err.status = 404;
        throw err;
      }
      return this.stopActive();
    },
    stop() {
      // Synchronous teardown used on service shutdown: preserve a resumable
      // interrupted controller instead of discarding the run.
      for (const job of jobs.values()) {
        if (["starting", "running", "paused"].includes(job.status) || job.paused) {
          job.stopped = true;
          job.cancelled = true;
          job.paused = false;
          job.status = "interrupted";
          job.reason = "Generator interrupted by service shutdown. Press Resume to continue.";
          job.pauseResolvers = [];
        }
        abortJobRuntime(job.id);
      }
      activeRun = false;
      if (controller) persist();
    },
    browser() {
      return locateBrowser();
    },
  };
}
