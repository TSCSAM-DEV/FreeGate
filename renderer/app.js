const $ = (id) => document.getElementById(id);
const t = window.FreeGateI18n.t;
const tokenFromUrl = (() => {
  try { return new URLSearchParams(location.search).get("token") || ""; } catch { return ""; }
})();
async function apiFetch(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.body) headers["Content-Type"] = "application/json";
  if (tokenFromUrl) headers["x-freegate-token"] = tokenFromUrl;
  const res = await fetch(path, { ...options, headers, credentials: "same-origin" });
  return res;
}
async function openExternal(url) {
  try { await apiFetch("/api/open-external", { method: "POST", body: JSON.stringify({ url, token: tokenFromUrl }) }); } catch {}
}

const SOCIAL = [
  { label: "TG", name: "Telegram", handle: "t.me/tscsam", url: "https://t.me/tscsam", color: "#229ED9", icon: "telegram" },
  { label: "YT", name: "YouTube", handle: "youtube.com/@tscsam", url: "https://www.youtube.com/@TSCSAM", color: "#FF0000", icon: "youtube" },
  { label: "GH", name: "GitHub", handle: "github.com/TSCSAM-DEV", url: "https://github.com/TSCSAM-DEV", color: "#24292F", icon: "github" },
  { label: "WEB", name: "Website", handle: "digitkey.online", url: "https://digitkey.online", color: "#0969DA", icon: "website" },
  { label: "IG", name: "Instagram", handle: "instagram.com/tscsam.dev", url: "https://www.instagram.com/tscsam.dev", color: "#E1306C", icon: "instagram" },
];

function socialIcon(s) {
  if (s.icon === "telegram") return '<svg viewBox="0 0 24 24" fill="currentColor" width="18" height="18"><path d="M21.9 4.3 2.4 11.7c-1.3.5-1.3 1.2-.2 1.5l5 1.6 1.9 5.8c.2.7.4 1 1.1 1 .6 0 .8-.3 1.2-.7l2.3-2.3 4.8 3.5c.9.5 1.5.2 1.7-.8l3.1-14.6c.3-1.4-.5-2-1.4-1.6ZM8.7 13.9l9.6-6.1c.4-.3.8-.1.5.2l-7.8 7.1-.3 3.2-1.7-2.1 1.6-2.4Z"/></svg>';
  if (s.icon === "youtube") return '<svg viewBox="0 0 24 24" fill="currentColor" width="18" height="18"><path d="M23 7.5a3 3 0 0 0-2.1-2.1C19 4.9 12 4.9 12 4.9s-7 0-8.9.5A3 3 0 0 0 1 7.5 31 31 0 0 0 .5 12 31 31 0 0 0 1 16.5a3 3 0 0 0 2.1 2.1c1.9.5 8.9.5 8.9.5s7 0 8.9-.5a3 3 0 0 0 2.1-2.1A31 31 0 0 0 23.5 12 31 31 0 0 0 23 7.5ZM9.7 15.2V8.8l5.6 3.2-5.6 3.2Z"/></svg>';
  if (s.icon === "github") return '<svg viewBox="0 0 24 24" fill="currentColor" width="18" height="18"><path d="M12 .5a11.5 11.5 0 0 0-3.6 22.4c.6.1.8-.2.8-.5v-2c-3.1.7-3.8-1.3-3.8-1.3-.5-1.3-1.2-1.6-1.2-1.6-1-.7.1-.7.1-.7 1.1.1 1.7 1.2 1.7 1.2 1 1.7 2.6 1.2 3.2.9.1-.7.4-1.2.7-1.5-2.6-.3-5.3-1.3-5.3-5.8 0-1.3.5-2.3 1.2-3.1-.1-.3-.5-1.5.1-3.1 0 0 1-.3 3.2 1.2a11 11 0 0 1 5.8 0c2.2-1.5 3.2-1.2 3.2-1.2.6 1.6.2 2.8.1 3.1.8.8 1.2 1.8 1.2 3.1 0 4.5-2.7 5.5-5.3 5.8.4.4.8 1.1.8 2.2v3.3c0 .3.2.6.8.5A11.5 11.5 0 0 0 12 .5Z"/></svg>';
  if (s.icon === "instagram") return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="18" height="18"><rect x="2.5" y="2.5" width="19" height="19" rx="5"/><circle cx="12" cy="12" r="4.2"/><circle cx="17.7" cy="6.3" r="1" fill="currentColor" stroke="none"/></svg>';
  return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="18" height="18"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a15 15 0 0 1 0 18M12 3a15 15 0 0 0 0 18"/></svg>';
}

const state = {
  lang: "en",
  theme: "system",
  data: null,
  view: "dashboard",
  selectedProvider: null,
  providerSubView: "accounts",
  tokenVisible: true,
  quickConnect: false,
  accountFilter: { provider: "", kind: "all", search: "" },
  logPaused: false,
  logSearch: "",
  logLevel: "all",
  logProvider: "all",
  dismissedUpdate: false,
  lastErrorCount: 0,
  updating: false,
  updateStatus: "",
  busy: new Set(),
  testOutputs: new Map(),
  refreshSeq: 0,
  renderSigs: {},
  wbLoginPoll: null,
  qwLoginPoll: null,
  qwGenPoll: null,
  qwJob: null,
  qwJobLoaded: false,
  networkView: "overview",
  networkTreeOpen: true,
  netUi: null,
  qwenIpSources: { manual: ["direct"], auto: ["direct"] },
  qwenIpInit: { manual: false, auto: false },
};

function L(key, fallback) {
  const value = t(key);
  if (value !== key) return value;
  // Never leak raw dot-notation translation keys: prefer the explicit
  // fallback, then a readable label derived from the key name.
  if (typeof fallback === "string") return fallback;
  const raw = String(key ?? "");
  const tail = raw.includes(".") ? raw.split(".").pop() : raw;
  return tail.replace(/([a-z0-9])([A-Z])/g, "$1 $2");
}
function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
function eyeIcon(open) {
  return open
    ? '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg>'
    : '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/><path d="M4 4l16 16"/></svg>';
}
function mono(value, extra = "") {
  return `<code class="mono ${extra}" dir="ltr">${esc(value)}</code>`;
}

// Small inline SVG icon set (zero external dependencies).
const UI_ICON_PATHS = {
  server: '<rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 7.5h.01M7 16.5h.01"/>',
  route: '<circle cx="6" cy="6" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M8.5 6H14a4 4 0 0 1 4 4v5.5"/>',
  context: '<path d="M12 3 3 7.5 12 12l9-4.5L12 3ZM3 12l9 4.5 9-4.5M3 16.5 12 21l9-4.5"/>',
  pulse: '<path d="M3 12h4l2.5-6 4 12 2.5-6h5"/>',
  requests: '<path d="M4 12h14M13 6l6 6-6 6"/>',
  tokens: '<ellipse cx="12" cy="6" rx="7" ry="3"/><path d="M5 6v6c0 1.7 3.1 3 7 3s7-1.3 7-3V6M5 12v6c0 1.7 3.1 3 7 3s7-1.3 7-3v-6"/>',
  input: '<path d="M12 3v12M7 10l5 5 5-5M4 21h16"/>',
  fallback: '<path d="M16 3h5v5M4 20 21 3M21 16v5h-5M15 15l6 6M4 4l5 5"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  alert: '<path d="M12 3 2 20h20L12 3ZM12 10v4M12 17h.01"/>',
  arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  browser: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18M7 6.5h.01M10 6.5h.01"/>',
  terminal: '<path d="M4 17l6-5-6-5M12 19h8"/>',
  package: '<path d="M12 3 3 7.5v9L12 21l9-4.5v-9L12 3Z"/><path d="M3 7.5 12 12l9-4.5M12 12v9"/>',
  shield: '<path d="M12 3 4 6v6c0 4.5 3.4 7.8 8 9 4.6-1.2 8-4.5 8-9V6l-8-3Z"/>',
  external: '<path d="M14 4h6v6M20 4l-9 9M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4"/>',
  layers: '<path d="M12 3 3 7.5 12 12l9-4.5L12 3ZM3 12l9 4.5 9-4.5M3 16.5 12 21l9-4.5"/>',
};
function uiIcon(name) {
  return `<svg class="ui-ico" viewBox="0 0 24 24" aria-hidden="true">${UI_ICON_PATHS[name] || UI_ICON_PATHS.pulse}</svg>`;
}

function toast(msg, type = "success") {
  const stack = $("toast-stack");
  if (!stack) return;
  const item = document.createElement("div");
  item.className = "toast-item" + (type ? " " + type : "");
  const icon = type === "error"
    ? '<svg class="toast-ico" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 8v5M12 16.5h.01"/></svg>'
    : type === "success"
      ? '<svg class="toast-ico" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>'
      : "";
  item.innerHTML = icon + `<span>${esc(msg)}</span>`;
  stack.appendChild(item);
  while (stack.children.length > 4) stack.removeChild(stack.firstElementChild);
  setTimeout(() => {
    item.classList.add("leaving");
    setTimeout(() => item.remove(), 200);
  }, type === "error" ? 5200 : 3600);
}

function copyToClipboard(text, button = null) {
  const done = () => {
    toast(L("common.copied"), "success");
    if (button) flashCopied(button);
  };
  try {
    navigator.clipboard.writeText(String(text ?? "")).then(done).catch(() => toast(L("common.copyFailed"), "error"));
  } catch {
    toast(L("common.copyFailed"), "error");
  }
}
function flashCopied(button) {
  if (button.dataset.copying === "1") return;
  button.dataset.copying = "1";
  const original = button.innerHTML;
  button.classList.add("copied");
  button.innerHTML = `${uiIcon("check")}<span>${L("common.copied")}</span>`;
  setTimeout(() => {
    button.classList.remove("copied");
    button.innerHTML = original;
    delete button.dataset.copying;
  }, 1400);
}

function prefersReducedMotion() {
  return Boolean(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
}

// Play a one-shot entrance animation on a persistent container element. It is
// never tied to innerHTML re-renders, so background polling cannot replay it.
function playMotion(element, className, { stagger = false } = {}) {
  if (!element || prefersReducedMotion()) return;
  const targets = stagger ? Array.from(element.children) : [element];
  targets.forEach((node, index) => {
    if (!node) return;
    if (stagger) node.style.animationDelay = Math.min(index * 28, 150) + "ms";
    node.classList.remove(className);
    void node.offsetWidth;
    node.classList.add(className);
    node.addEventListener("animationend", () => {
      node.classList.remove(className);
      node.style.animationDelay = "";
    }, { once: true });
  });
}
async function call(action, payload, { quiet = false } = {}) {
  const r = await apiFetch("/api/action", { method: "POST", body: JSON.stringify({ action, payload, token: tokenFromUrl }) });
  const body = await r.json().catch(() => ({ ok: false, error: L("common.invalidResponse") }));
  if (!body.ok) {
    const message = body.error || L("common.requestFailed");
    if (!quiet) toast(message, "error");
    const err = new Error(message);
    err.toasted = !quiet;
    err.quiet = quiet;
    throw err;
  }
  return body.data;
}
function actionKey(prefix, ...parts) { return [prefix, ...parts].join(":"); }
function testKey(providerId, accountId, variant = "") {
  return variant ? `${providerId}:${accountId}:${variant}` : `${providerId}:${accountId}`;
}
function testVariantLabel(variant) {
  if (variant === "free") return L("api.testFree");
  if (variant === "credit") return L("api.testCredit");
  return "";
}
function toastError(err) {
  if (!err?.toasted && !err?.quiet) toast(err?.message || String(err), "error");
}
function syncBusyDom() {
  document.querySelectorAll("[data-busy-key]").forEach((el) => {
    const busy = state.busy.has(el.dataset.busyKey);
    el.disabled = busy || el.dataset.forceDisabled === "true";
    el.classList.toggle("is-busy", busy);
  });
}
function setBusy(key, on) {
  if (on) state.busy.add(key);
  else state.busy.delete(key);
  syncBusyDom();
}
async function runGuarded(key, operation, { refreshAfter = true } = {}) {
  if (state.busy.has(key)) return false;
  setBusy(key, true);
  try {
    await operation();
  } catch (err) {
    toastError(err);
  } finally {
    setBusy(key, false);
    if (refreshAfter) await refresh();
  }
  return true;
}
function statePill(s) {
  const map = {
    active: "ok", healthy: "ok", ok: "ok", running: "ok",
    limited: "warn", cooldown: "warn", untested: "warn", standby: "warn",
    "api-hold": "warn", "needs-relogin": "warn", restricted: "bad",
    down: "bad", error: "bad", unhealthy: "bad", disabled: "", unconfigured: "",
  };
  const label = L("state." + s) || s;
  return `<span class="pill ${map[s] || ""}"><span class="dot"></span><span class="pill-text">${esc(label)}</span></span>`;
}
function countdown(ms) {
  if (!ms || ms <= Date.now()) return "";
  const sec = Math.max(0, Math.ceil((ms - Date.now()) / 1000));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}
function refreshCountdowns() {
  document.querySelectorAll("[data-until]").forEach((el) => {
    const until = Number(el.dataset.until || 0);
    el.textContent = countdown(until);
  });
}
function applyPreferences(skipRender = false) {
  const html = document.documentElement;
  state.lang = "en";
  window.FreeGateI18n.setLanguage("en");
  html.lang = "en";
  html.dir = "ltr";
  document.title = L("app.title");
  const systemDark = !window.matchMedia || window.matchMedia("(prefers-color-scheme: dark)").matches;
  document.body.dataset.theme = state.theme === "system" ? (systemDark ? "dark" : "light") : state.theme;
  document.querySelectorAll("[data-i18n]").forEach((el) => {
    el.textContent = L(el.dataset.i18n);
  });
  $("log-search").placeholder = L("logs.search");
  $("toggle-quick-connect").textContent = L("endpoint.quickConnect");
  $("usage-reset").textContent = L("usage.reset");
  $("log-pause").textContent = state.logPaused ? L("logs.resume") : L("logs.pause");
  $("log-export").textContent = L("logs.export");
  $("log-clear").textContent = L("logs.clear");
  $("sidebar-server-text").textContent = L(state.serverRunning === false ? "server.stopped" : "server.running");
  $("sidebar-server-dot").className = "pulse-dot" + (state.serverRunning === false ? " stopped" : "");
  const d = state.data;
  if (d) {
    $("sidebar-port").textContent = ":" + d.port;
    if (!skipRender) renderAll();
  }
}

function openModal(title, bodyHtml, footHtml = "") {
  $("modal-title").textContent = title;
  $("modal-body").innerHTML = bodyHtml;
  $("modal-foot").innerHTML = footHtml || `<button class="btn" id="modal-ok">${L("common.close")}</button>`;
  $("modal-backdrop").classList.remove("hidden");
  const ok = $("modal-ok");
  if (ok) ok.onclick = closeModal;
}
function closeModal() {
  $("modal-backdrop").classList.add("hidden");
  const modal = $("modal");
  if (modal) modal.classList.remove("modal-wide");
}

function renderDashboard() {
  const d = state.data;
  if (!d) return;
  const active = (d.providers || []).find((p) => p.active) || (d.providers || []).find((p) => !p.disabled);
  const isDefault = Boolean(active && active.active);
  const tl = d.telemetry || {};
  const healthy = (d.providers || []).filter((p) => p.state === "active").length;
  $("nav-providers-badge").textContent = `${healthy}/${(d.providers || []).length}`;
  $("nav-error-dot").classList.toggle("hidden", state.lastErrorCount === 0);
  $("sidebar-route").textContent = active
    ? `${active.label}${isDefault ? "" : " · " + L("common.fallback")}`
    : L("common.none");

  const running = state.serverRunning !== false;
  $("kpi-grid").innerHTML = `
    <div class="kpi kpi-ok">
      <div class="kpi-head">
        <div class="kpi-label">${L("server.local")}</div>
        <div class="kpi-icon">${uiIcon("server")}</div>
      </div>
      <div class="kpi-value running"><span class="pulse-dot${running ? "" : " stopped"}"></span>${L(running ? "server.running" : "server.stopped")}</div>
      <div class="kpi-sub mono" dir="ltr">127.0.0.1:${d.port}</div>
      <div class="kpi-actions">
        <div class="seg-group">
          <button class="btn small" data-srv="start" data-busy-key="${actionKey("server", "start")}">${L("server.start")}</button>
          <button class="btn small" data-srv="stop" data-busy-key="${actionKey("server", "stop")}">${L("server.stop")}</button>
          <button class="btn small" data-srv="restart" data-busy-key="${actionKey("server", "restart")}">${L("server.restart")}</button>
        </div>
      </div>
    </div>
    <div class="kpi kpi-info">
      <div class="kpi-head">
        <div class="kpi-label">${L("server.activeRoute")}</div>
        <div class="kpi-icon">${uiIcon("route")}</div>
      </div>
      <div class="kpi-value">${esc(active ? active.label : L("common.none"))}</div>
      <div class="kpi-sub">${esc(active ? (active.activeRoute || "") : "")}</div>
    </div>
    <div class="kpi kpi-violet">
      <div class="kpi-head">
        <div class="kpi-label">${L("kpi.context")}</div>
        <div class="kpi-icon">${uiIcon("context")}</div>
      </div>
      <div class="kpi-value mono" dir="ltr">${Number(d.context || 195000).toLocaleString("en-US")}</div>
      <div class="kpi-sub">${L("kpi.contextNote")}</div>
    </div>
    <div class="kpi kpi-info">
      <div class="kpi-head">
        <div class="kpi-label">${L("kpi.telemetry")}</div>
        <div class="kpi-icon">${uiIcon("pulse")}</div>
      </div>
      <div class="kpi-value mono" dir="ltr">${tl.successes || 0} / ${tl.fallbacks || 0}</div>
      <div class="kpi-sub">${L("kpi.success")} / ${L("kpi.fallbacks")} · ${tl.avgMs || 0} ms</div>
    </div>`;
  document.querySelectorAll("[data-srv]").forEach((b) => {
    b.addEventListener("click", async () => {
      const key = actionKey("server", b.dataset.srv);
      if (state.busy.has(key)) return;
      setBusy(key, true);
      try {
        await call("server-control", { action: b.dataset.srv });
        state.serverRunning = b.dataset.srv !== "stop";
        applyPreferences();
        toast(`${L("server.local")}: ${L(state.serverRunning ? "server.running" : "server.stopped")}`);
      } catch (err) {
        toastError(err);
      } finally {
        setBusy(key, false);
      }
    });
  });

  const shownToken = state.tokenVisible ? d.token : "•".repeat(Math.min(28, d.token.length));
  const copyBtn = (value) => `<button class="btn small ghost copy-btn" data-copy="${esc(value)}" type="button">${uiIcon("copy")}<span>${L("endpoint.copy")}</span></button>`;
  $("endpoint-fields").innerHTML = `
    <div class="field-row">
      <div class="field-label">${L("endpoint.baseUrl")}</div>
      <div class="field-value">${mono(d.baseUrl)}</div>
      ${copyBtn(d.baseUrl)}
    </div>
    <div class="field-row">
      <div class="field-label">${L("endpoint.token")}</div>
      <div class="field-value">${mono(shownToken, "token-value")}</div>
      <div class="row">
        <button class="btn small ghost" id="toggle-token" type="button">${L(state.tokenVisible ? "endpoint.hide" : "endpoint.show")}</button>
        ${copyBtn(d.token)}
        <button class="btn small ghost" id="regen-token" data-busy-key="token-regenerate" type="button">${L("endpoint.regenerate")}</button>
      </div>
    </div>
    <div class="field-row">
      <div class="field-label">${L("endpoint.model")}</div>
      <div class="field-value">${mono(d.model)}</div>
      ${copyBtn(d.model)}
    </div>`;
  document.querySelectorAll("[data-copy]").forEach((b) => {
    b.addEventListener("click", () => copyToClipboard(b.dataset.copy, b));
  });
  $("toggle-token").onclick = () => { state.tokenVisible = !state.tokenVisible; renderDashboard(); };
  $("regen-token").onclick = async () => {
    if (!confirm(L("endpoint.regenerateConfirm")) || state.busy.has("token-regenerate")) return;
    setBusy("token-regenerate", true);
    try {
      const token = await call("regenerate-token");
      state.data.token = token;
      state.data.tokenMasked = token.slice(0, 4) + "••••" + token.slice(-4);
      state.tokenVisible = true;
      renderDashboard();
      toast(L("endpoint.tokenRegenerated"));
    } catch (err) {
      toastError(err);
    } finally {
      setBusy("token-regenerate", false);
    }
  };

  const clients = [
    { name: "ZCode / Cline", snippet: `OPENAI_BASE_URL=${d.baseUrl}\nOPENAI_API_KEY=${d.token}\nOPENAI_MODEL=${d.model}` },
    { name: "Cline", snippet: `API Provider: OpenAI Compatible\nBase URL: ${d.baseUrl}\nAPI Key: ${d.token}\nModel: ${d.model}` },
    { name: "Generic OpenAI", snippet: JSON.stringify({ baseURL: d.baseUrl, apiKey: d.token, model: d.model }, null, 2) },
    { name: "curl", snippet: `curl ${d.baseUrl}/chat/completions \\\n  -H "Authorization: Bearer ${d.token}" \\\n  -H "Content-Type: application/json" \\\n  -d '{"model":"${d.model}","messages":[{"role":"user","content":"hi"}]}'` },
  ];
  $("quick-connect").innerHTML = clients.map((c) => `
    <div class="qc-box">
      <div class="qc-head"><span>${esc(c.name)}</span><button class="btn small ghost copy-btn" data-qc-copy="${esc(c.snippet)}" type="button">${uiIcon("copy")}<span>${L("endpoint.copy")}</span></button></div>
      <pre class="mono" dir="ltr">${esc(c.snippet)}</pre>
    </div>`).join("");
  $("quick-connect").classList.toggle("hidden", !state.quickConnect);
  document.querySelectorAll("[data-qc-copy]").forEach((b) => {
    b.addEventListener("click", () => copyToClipboard(b.dataset.qcCopy, b));
  });

  $("failover-chain").innerHTML = `<div class="chain">${(d.providers || []).map((p) => {
    const accounts = p.accounts || [];
    const ready = accounts.filter((a) => a.state === "active" || a.state === "standby").length;
    const total = accounts.length;
    const pct = total ? Math.round((ready / total) * 100) : 0;
    const barClass = !total || ready === 0 ? "is-empty" : (ready < total ? "is-low" : "");
    const summary = `${ready}/${total} ${L("providers.accounts")}`;
    const disabled = Boolean(p.disabled);
    return `
      <div class="chain-hop ${p.active ? "is-active" : ""} ${disabled ? "is-disabled" : ""}" data-goto="${p.id}">
        <span class="chain-step mono" dir="ltr">#${p.priority}</span>
        <span class="chain-avatar provider-logo provider-logo-${esc(p.id)}">${esc(providerGlyph(p))}</span>
        <div class="chain-main">
          <div class="chain-title">${esc(p.label)} ${p.active ? `<span class="pill ok">${L("providers.default")}</span>` : ""}</div>
          <div class="chain-sub">
            <span class="chain-meta">${esc(summary)}</span>
            <span class="health-bar ${barClass}" title="${esc(summary)}"><span style="--w:${pct}"></span></span>
          </div>
        </div>
        <div class="chain-side">
          <div class="chain-countdown mono" data-until="${p.cooldownUntil || 0}">${countdown(p.cooldownUntil)}</div>
          ${statePill(p.state)}
        </div>
        <div class="chain-actions">
          ${p.state === "limited" ? `<button class="btn small" data-reset="${p.id}" data-busy-key="${actionKey("reset-provider", p.id)}" type="button">${L("chain.resetCooldown")}</button>` : ""}
        </div>
      </div>`;
  }).join("")}</div>`;
  $("failover-chain").querySelectorAll("[data-goto]").forEach((el) => {
    el.addEventListener("click", (e) => {
      if (e.target.closest("[data-reset]")) return;
      openProviderWorkspace(el.dataset.goto);
    });
  });
  $("failover-chain").querySelectorAll("[data-reset]").forEach((b) => {
    b.addEventListener("click", async (e) => {
      e.stopPropagation();
      const key = actionKey("reset-provider", b.dataset.reset);
      await runGuarded(key, async () => { await call("reset-cooldown", { id: b.dataset.reset }); });
    });
  });
}

function accountKind(a) {
  if (a.enabled === false) return "disabled";
  const s = String(a.state || "");
  if (["active", "standby", "healthy", "ok"].includes(s)) return "active";
  return "limited";
}

function accountQuotaValue(a) {
  for (const raw of [a.creditAvailable, a.credits, a.quotaRemaining]) {
    if (raw != null && Number.isFinite(Number(raw))) return Number(raw);
  }
  return null;
}

function quotaBarHtml(value, max) {
  if (value == null || !Number.isFinite(Number(value))) return "";
  const v = Number(value);
  const ratio = max > 0 ? Math.max(0, Math.min(1, v / max)) : 0;
  const cls = v <= 0 ? "zero" : ratio < 0.25 ? "low" : "";
  return `<span class="quota-bar ${cls}"><span style="--w:${Math.round(ratio * 100)}"></span></span>`;
}

function applyAccountFilters() {
  document.querySelectorAll("[data-acct-toolbar]").forEach((bar) => {
    const scope = bar.parentElement || document;
    const filter = state.accountFilter || { kind: "all", search: "" };
    const kind = filter.kind || "all";
    const q = String(filter.search || "").trim().toLowerCase();
    scope.querySelectorAll("[data-acct-row]").forEach((row) => {
      const matchKind = kind === "all" || row.dataset.acctKind === kind;
      const matchSearch = !q || String(row.dataset.acctSearch || "").includes(q);
      row.classList.toggle("hidden", !(matchKind && matchSearch));
    });
    bar.querySelectorAll("[data-acct-filter]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.acctFilter === kind);
    });
  });
}

function accountTable(p, opts = {}) {
  const accounts = p.accounts || [];
  if (!accounts.length) {
    return `<div class="empty-state">${esc(opts.empty || L("state.unconfigured"))}</div>`;
  }
  const kinds = accounts.map(accountKind);
  const counts = {
    all: accounts.length,
    active: kinds.filter((k) => k === "active").length,
    limited: kinds.filter((k) => k === "limited").length,
    disabled: kinds.filter((k) => k === "disabled").length,
  };
  const filter = state.accountFilter && state.accountFilter.provider === p.id
    ? state.accountFilter
    : { provider: p.id, kind: "all", search: "" };
  const quotaValues = accounts.map(accountQuotaValue).filter((n) => n != null);
  const maxQuota = quotaValues.length ? Math.max(...quotaValues) : 0;
  const poolTotal = quotaValues.reduce((sum, n) => sum + n, 0);
  const filters = [["all", "accounts.filterAll"], ["active", "accounts.filterActive"], ["limited", "accounts.filterLimited"], ["disabled", "accounts.filterDisabled"]];
  const toolbar = `
    <div class="acct-toolbar" data-acct-toolbar>
      <div class="acct-search-wrap">
        ${uiIcon("search")}
        <input type="search" data-acct-search placeholder="${esc(L("accounts.search"))}" value="${esc(filter.search || "")}" autocomplete="off" aria-label="${esc(L("accounts.search"))}">
      </div>
      <div class="acct-filters">
        ${filters.map(([k, key]) => `<button type="button" class="acct-filter ${filter.kind === k ? "active" : ""}" data-acct-filter="${k}">${esc(L(key))} <span class="cnt">${counts[k]}</span></button>`).join("")}
      </div>
      ${quotaValues.length ? `<div class="acct-pool-summary"><span>${esc(L("accounts.poolQuota"))}</span><strong class="mono" dir="ltr">${esc(poolTotal.toLocaleString("en-US", { maximumFractionDigits: 4 }))}</strong></div>` : ""}
    </div>`;
  return `${toolbar}<div class="table-wrap"><table class="data-table">
    <thead><tr>
      <th>${L("api.label")}</th>
      ${opts.showKeys ? `<th>${L("api.masked")}</th>` : ""}
      <th>${L("logs.level")}</th>
      ${opts.showPacing ? `<th>${L("api.rpm")}</th>` : ""}
      ${opts.showCredits ? `<th>${L("oauth.credits")}</th>` : ""}
      <th>${L("api.remaining")}</th>
      <th>${L("api.lastError")}</th>
      <th></th>
    </tr></thead><tbody>
    ${accounts.map((a, idx) => {
      const kind = kinds[idx];
      const tags = [];
      if (a.activeModel) tags.push(`<span class="acct-meta-tag">${esc(L("providers.activeModel"))} <code class="mono" dir="ltr">${esc(a.activeModel)}</code></span>`);
      if (a.cooldownUntil) tags.push(`<span class="acct-meta-tag"><span class="chain-countdown mono" data-until="${a.cooldownUntil}">${countdown(a.cooldownUntil)}</span></span>`);
      if (Array.isArray(a.out) && a.out.length) tags.push(`<span class="acct-meta-tag mono" dir="ltr">${esc(a.out.map((o) => `${o.model}${o.until ? " until " + new Date(o.until).toLocaleTimeString() : ""}`).join(" · "))}</span>`);
      if (a.email && a.email !== a.label) tags.push(`<span class="acct-meta-tag mono" dir="ltr">${esc(a.email)}</span>`);
      const warn = a.errorReason && a.state !== "restricted"
        ? `<div class="acct-warn-inline">${uiIcon("alert")}<span>${esc(a.errorReason)}</span></div>` : "";
      const creditRaw = a.creditAvailable != null ? a.creditAvailable : (a.credits != null ? a.credits : null);
      const creditNum = creditRaw != null && Number.isFinite(Number(creditRaw)) ? Number(creditRaw) : null;
      const creditText = a.creditAvailable != null
        ? `${a.creditAvailable} / ${a.creditTotal ?? a.creditAvailable}`
        : (a.credits != null ? `${a.credits}${a.creditTotal ? " / " + a.creditTotal : ""}` : "—");
      const quotaNum = a.quotaRemaining != null && Number.isFinite(Number(a.quotaRemaining)) ? Number(a.quotaRemaining) : null;
      return `<tr data-acct-row data-acct-kind="${kind}" data-acct-search="${esc([a.label, a.id, a.email, a.name].filter(Boolean).join(" ").toLowerCase())}">
      <td class="acct-label-cell"><strong>${esc(a.label)}</strong><div class="muted mono acct-id" dir="ltr">${esc(a.id)}</div></td>
      ${opts.showKeys ? `<td>${mono(a.keyMasked || (a.token ? a.token.slice(0, 6) + "••••" + a.token.slice(-4) : "—"))}</td>` : ""}
      <td>${statePill(a.state)}${warn}${tags.length ? `<div class="acct-meta-tags">${tags.join("")}</div>` : ""}</td>
      ${opts.showPacing ? `<td class="mono">${p.ratePerMinute || "—"} RPM</td>` : ""}
      ${opts.showCredits ? `<td><div class="quota-cell"><div class="quota-line"><span class="quota-num mono" dir="ltr">${esc(creditText)}</span>${a.plan ? `<span class="quota-plan">${esc(a.plan)}</span>` : ""}</div>${creditNum != null ? quotaBarHtml(creditNum, maxQuota) : ""}</div></td>` : ""}
      <td><div class="quota-cell"><div class="quota-line"><span class="quota-num mono" dir="ltr">${a.quotaRemaining != null ? esc(String(a.quotaRemaining)) : "—"}</span></div>${quotaNum != null ? quotaBarHtml(quotaNum, maxQuota) : ""}</div></td>
      <td class="muted last-error-cell" title="${esc(a.lastError || "")}">${esc(a.lastError || "—")}</td>
      <td><div class="table-actions">
        ${p.id === "workbuddy" ? `
          <button class="btn small" data-test-acc="${p.id}:${a.id}:free" data-busy-key="${actionKey("test", p.id, a.id, "free")}">${L("api.testFree")}</button>
          <button class="btn small" data-test-acc="${p.id}:${a.id}:credit" data-busy-key="${actionKey("test", p.id, a.id, "credit")}" title="${L("api.testCreditHint")}">${L("api.testCredit")}</button>
        ` : `<button class="btn small" data-test-acc="${p.id}:${a.id}" data-busy-key="${actionKey("test", p.id, a.id)}">${L("api.test")}</button>`}
        <button class="btn small" data-toggle-acc="${p.id}:${a.id}:${a.enabled}" data-busy-key="${actionKey("toggle", p.id, a.id)}">${a.enabled ? L("api.disable") : L("api.enable")}</button>
        ${a.cooldownUntil ? `<button class="btn small" data-reset-acc="${p.id}:${a.id}" data-busy-key="${actionKey("reset-account", p.id, a.id)}">${L("chain.resetCooldown")}</button>` : ""}
        <button class="btn small danger" data-del-acc="${p.id}:${a.id}" data-busy-key="${actionKey("delete", p.id, a.id)}">${L("api.delete")}</button>
      </div>${p.id === "workbuddy"
        ? `${testOutputHtml(p.id, a.id, "free")}${testOutputHtml(p.id, a.id, "credit")}`
        : testOutputHtml(p.id, a.id)}</td>
    </tr>`;
    }).join("")}
    </tbody></table></div>`;
}

function testOutputHtml(providerId, accountId, variant = "") {
  const key = testKey(providerId, accountId, variant);
  const entry = state.testOutputs.get(key);
  const ok = entry?.ok;
  const cls = ok === true ? "test-ok" : ok === false ? "test-bad" : "muted";
  return `<div class="small-text mono test-output ${cls}" data-test-out="${esc(key)}" dir="auto">${esc(entry?.text || "")}</div>`;
}

function updateTestOutputDom(providerId, accountId, variant = "") {
  const key = testKey(providerId, accountId, variant);
  document.querySelectorAll("[data-test-out]").forEach((el) => {
    if (el.dataset.testOut !== key) return;
    const entry = state.testOutputs.get(key);
    const ok = entry?.ok;
    el.textContent = entry?.text || "";
    el.className = "small-text mono test-output " + (ok === true ? "test-ok" : ok === false ? "test-bad" : "muted");
    el.style.color = ok === true ? "var(--accent)" : ok === false ? "var(--danger)" : "";
  });
}

function providerGlyph(p) {
  const map = { workbuddy: "WB", megaseek: "MS", "100milionseek": "100", sybil: "SY", qwenwork: "QW" };
  return map[p.id] || String(p.label || "FG").slice(0, 2).toUpperCase();
}

function providerTypeKey(p) {
  if (p.uiManager === "qwenwork-oauth") return "provider.type.oauthBrowser";
  if (p.uiManager === "oauth-multi-account") return "provider.type.browserPool";
  return "provider.type.apiKey";
}

function navIcon(name) {
  if (name === "users") return '<svg viewBox="0 0 24 24" class="ico"><circle cx="9" cy="8" r="4"/><path d="M2 21c0-4 3-6 7-6 2.2 0 4 .5 5.3 1.5M16 4.5a3.5 3.5 0 0 1 0 7M18 21c0-3-1.7-5-4.5-5.6"/></svg>';
  if (name === "layers") return '<svg viewBox="0 0 24 24" class="ico"><path d="M12 3 3 7l9 4 9-4-9-4ZM3 12l9 4 9-4M3 17l9 4 9-4"/></svg>';
  if (name === "sliders") return '<svg viewBox="0 0 24 24" class="ico"><path d="M4 7h9M17 7h3M4 12h3M11 12h9M4 17h6M14 17h6"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="12" cy="17" r="2"/></svg>';
  if (name === "userplus") return '<svg viewBox="0 0 24 24" class="ico"><circle cx="9" cy="8" r="4"/><path d="M2 21c0-4 3-6 7-6 2.2 0 4 .5 5.3 1.5M19 8v8M15 12h8"/></svg>';
  if (name === "zap") return '<svg viewBox="0 0 24 24" class="ico"><path d="M13 2 4 14h6l-1 8 9-12h-6l1-8Z"/></svg>';
  if (name === "mail") return '<svg viewBox="0 0 24 24" class="ico"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/></svg>';
  return '<svg viewBox="0 0 24 24" class="ico"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.6 1.6 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.6 1.6 0 0 0-1.8-.3 1.6 1.6 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.6 1.6 0 0 0-1-1.5 1.6 1.6 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.6 1.6 0 0 0 .3-1.8 1.6 1.6 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.6 1.6 0 0 0 1.5-1 1.6 1.6 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.6 1.6 0 0 0 1.8.3H9a1.6 1.6 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.6 1.6 0 0 0 1 1.5 1.6 1.6 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.6 1.6 0 0 0-.3 1.8V9a1.6 1.6 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.6 1.6 0 0 0-1.5 1Z"/></svg>';
}

function providerNavGroups(p) {
  const groups = [{
    label: "provider.nav.pool",
    items: [
      { id: "accounts", label: "provider.nav.accounts", icon: "users" },
      { id: "models", label: "provider.nav.models", icon: "layers" },
      { id: "settings", label: "provider.nav.settings", icon: "sliders" },
    ],
  }];
  if (p.uiManager === "qwenwork-oauth") {
    groups.push({
      label: "provider.nav.generation",
      items: [
        { id: "manual", label: "provider.nav.manual", icon: "userplus" },
        { id: "autogen", label: "provider.nav.autogen", icon: "zap" },
        { id: "email", label: "provider.nav.email", icon: "mail" },
      ],
    });
  }
  return groups;
}

const TEMP_TF_PROVIDER_CHOICES = [
  ["outlook", "outlook.com"],
  ["hotmail", "hotmail.com"],
  ["gmail", "gmail.com"],
  ["high.edu.pl", "high.edu.pl"],
];

function cloudflareMailDomains(mail) {
  const cf = mail?.cloudflare || {};
  if (Array.isArray(cf.domains) && cf.domains.length) return cf.domains;
  return cf.domain ? [cf.domain] : [];
}

function mailOptions(selected, { allowManual = true, mail = null, tempTfProviders = null } = {}) {
  const tfProviders = Array.isArray(tempTfProviders)
    ? tempTfProviders
    : (Array.isArray(mail?.tempTfProviders) ? mail.tempTfProviders : TEMP_TF_PROVIDER_CHOICES.map(([id]) => id));
  const domains = cloudflareMailDomains(mail);
  const tfLabel = tfProviders.length ? `${L("qwenwork.mail.temptf")} (${tfProviders.join(", ")})` : L("qwenwork.mail.temptf");
  const cloudLabel = `${L("qwenwork.mail.cloudflare")}${domains.length ? " " + L("qwenwork.email.domainCount").replace("{count}", domains.length) : ""}`;
  const lolLabel = `${L("qwenwork.mail.tempmailLol")}${mail && mail.tempmailLolKeySet === false ? " " + L("qwenwork.email.apiKeyNeeded") : ""}`;
  const opts = [
    ["temptf", tfLabel],
    ["tempmail_lol", lolLabel],
    ["cloudflare", cloudLabel],
  ];
  if (allowManual) opts.push(["manual", L("qwenwork.mail.manual")]);
  return opts.map(([value, label]) => `<option value="${value}" ${value === selected ? "selected" : ""}>${esc(label)}</option>`).join("");
}

function domainSelectHtml(id, selected, mail) {
  const domains = cloudflareMailDomains(mail);
  const current = domains.includes(selected) ? selected : "";
  const options = [
    `<option value="">${esc(L("qwenwork.mail.rotateAll").replace("{count}", domains.length))}</option>`,
    ...domains.map((domain) => `<option value="${esc(domain)}" ${domain === current ? "selected" : ""}>${esc(domain)}</option>`),
  ];
  return `<select id="${id}">${options.join("")}</select>`;
}

function qwenControllerStatusClass(status) {
  if (["running", "starting", "completed"].includes(status)) return "ok";
  if (["paused", "interrupted"].includes(status)) return "warn";
  if (status === "failed") return "bad";
  return "";
}

function qwenControllerPanelHtml(job, expectedMode = "auto") {
  const status = job?.status || "idle";
  const mode = job?.mode || job?.options?.mode || expectedMode;
  const stats = job?.stats || { added: 0, attempts: 0, activeSlots: 0, failed: 0 };
  const active = Boolean(job) && ["starting", "running", "paused"].includes(status);
  const running = Boolean(job) && ["starting", "running"].includes(status);
  const paused = status === "paused";
  const interrupted = status === "interrupted" && mode === "auto";
  const canResume = paused || interrupted;
  const canPause = running && mode !== "manual";
  const attemptLimit = Number(job?.attemptLimit || 0);
  const target = Number(job?.target || 0);
  const completed = Number(stats.attempts || 0);
  const added = Number(stats.added || 0);
  let progressLabel = L("qwenwork.progress.idle");
  let done = 0;
  let total = 0;
  if (job) {
    if (mode === "manual") {
      done = completed;
      total = attemptLimit;
      progressLabel = L("qwenwork.progress.manual").replace("{done}", done).replace("{total}", total);
    } else if (job.runMode === "attempts") {
      done = completed;
      total = attemptLimit;
      progressLabel = L("qwenwork.progress.attempts").replace("{done}", done).replace("{total}", total);
    } else {
      done = added;
      total = target;
      progressLabel = L("qwenwork.progress.goal").replace("{done}", done).replace("{total}", total);
    }
  }
  const pct = total > 0 ? Math.max(0, Math.min(100, Math.round((done / total) * 100))) : 0;
  const showTransport = expectedMode !== "manual";
  const attempts = (job?.attempts || []).slice(-8).reverse().map((a) => `
    <div class="attempt-row">
      <span class="mono" dir="ltr">#${Number(a.index) + 1}</span>
      <span class="pill ${a.status === "complete" ? "ok" : a.status === "failed" ? "bad" : a.status === "paused" || a.status === "interrupted" ? "warn" : ""}">${esc(L("qwenwork.attempt." + a.status) || a.status)}</span>
      ${a.exitLabel ? `<span class="attempt-exit">${esc(a.exitLabel)}</span>` : ""}
      <span class="attempt-email mono" dir="ltr">${esc(a.email || "—")}</span>
      <span class="attempt-error">${esc(a.error || (a.status === "complete" ? L("qwenwork.attempt.added") : ""))}</span>
    </div>`).join("");
  const logs = (job?.logs || []).slice(-80).map((l) => `
    <div class="log-line"><span class="log-time mono" dir="ltr">${esc(new Date(l.at).toLocaleTimeString("en-GB", { hour12: false }))}</span><span class="log-text" dir="auto">${esc(l.text).replace(/^#(\d+):/, '<span class="log-slot">#$1</span>:')}</span></div>`).join("");
  return `
    <div class="controller-top">
      <div class="row">
        <span class="pill ${qwenControllerStatusClass(status)}"><span class="dot"></span>${esc(L("qwenwork.status." + status) || status)}</span>
        ${job?.id ? `<code class="mono small-text" dir="ltr">${esc(job.id)}</code>` : ""}
        ${job?.mode ? `<span class="muted small-text">${esc(L(job.mode === "manual" ? "qwenwork.modeManual" : "qwenwork.modeAuto"))}</span>` : ""}
      </div>
      <div class="row controller-controls">
        ${showTransport ? `<button class="btn small" data-qw-ctrl="pause" ${canPause ? "" : "hidden"} type="button">${L("qwenwork.pause")}</button>` : ""}
        ${showTransport ? `<button class="btn small" data-qw-ctrl="resume" ${canResume ? "" : "hidden"} type="button">${L("qwenwork.resume")}</button>` : ""}
        ${showTransport ? `<button class="btn small danger" data-qw-ctrl="stop" ${active && job ? "" : "hidden"} type="button">${L("qwenwork.stop")}</button>` : ""}
        <button class="btn small ghost" data-qw-ctrl="reset" ${!active && job ? "" : "hidden"} type="button">${L("qwenwork.reset")}</button>
      </div>
    </div>
    ${job?.reason ? `<div class="controller-reason">${esc(job.reason)}</div>` : ""}
    ${job?.error ? `<div class="controller-error">${esc(job.error)}</div>` : ""}
    <div class="controller-stats">
      <div class="controller-stat stat-added"><span>${L("qwenwork.stats.added")}</span><strong class="mono" dir="ltr">${stats.added || 0}</strong></div>
      <div class="controller-stat stat-attempts"><span>${L("qwenwork.stats.attempts")}</span><strong class="mono" dir="ltr">${completed}${attemptLimit ? ` / ${attemptLimit}` : ""}</strong></div>
      <div class="controller-stat stat-slots"><span>${L("qwenwork.stats.activeSlots")}</span><strong class="mono" dir="ltr">${stats.activeSlots || 0}</strong></div>
      <div class="controller-stat stat-failed"><span>${L("qwenwork.stats.failed")}</span><strong class="mono" dir="ltr">${stats.failed || 0}</strong></div>
    </div>
    <div class="progress-wrap">
      <div class="progress-label"><span>${esc(progressLabel)}</span><strong class="mono" dir="ltr">${pct}%</strong></div>
      <div class="progress-bar"><div style="--w:${pct}"></div></div>
    </div>
    <div class="controller-grid">
      <div class="controller-block">
        <div class="block-title">${L("qwenwork.recentAttempts")}</div>
        <div class="attempt-list">${attempts || `<div class="empty-mini">${L("qwenwork.noAttempts")}</div>`}</div>
      </div>
      <div class="controller-block">
        <div class="block-title">${L("qwenwork.jobLogs")}</div>
        <div class="log-list">${logs || `<div class="empty-mini">${L("qwenwork.noLogs")}</div>`}</div>
      </div>
    </div>`;
}

function qwenAccountsHtml(p) {
  return `
    <div class="manager-section">
      <div class="card-head">
        <div>
          <h3>${L("qwenwork.accountsTitle")}</h3>
          <p class="muted small-text">${L("qwenwork.hint")}</p>
        </div>
        <div class="row">
          ${p.site ? `<button class="btn small" data-open="${p.site}" type="button">${L("api.openSite")}</button>` : ""}
          <button class="btn small" data-qw-refresh-all="1" data-busy-key="${actionKey("qw-refresh-all", p.id)}" type="button">${L("qwenwork.refreshAll")}</button>
          <button class="btn primary small" data-qw-login="1" data-busy-key="${actionKey("qw-login", p.id)}" type="button">${L("qwenwork.add")}</button>
        </div>
      </div>
      ${accountTable(p, { showCredits: true })}
      <div class="row account-status-row">
        <span class="muted small-text">${L("qwenwork.service")}</span>
        ${statePill(p.state)}
        <span class="muted mono small-text" id="qw-login-note"></span>
      </div>
    </div>`;
}

function modelTier(priceFactor) {
  const f = priceFactor == null ? null : Number(priceFactor);
  if (f == null || !Number.isFinite(f)) return "";
  if (f <= 0.25) return "low";
  if (f <= 0.9) return "medium";
  return "high";
}

function modelChainPillsHtml(models) {
  const arrow = `<span class="chain-arrow" aria-hidden="true">${uiIcon("arrow")}</span>`;
  return models.map((m) => `<span class="chain-pill ${m.free ? "free" : ""}">${esc(m.id || m)}${m.free ? ` · ${esc(L("providers.freeSuffix"))}` : ""}</span>`).join(arrow);
}

function availableModelsHtml(p) {
  const models = Array.isArray(p.modelCatalog) ? p.modelCatalog : [];
  if (!models.length) return "";
  return `<div class="available-models">
    <div class="model-catalog">
      ${models.map((m) => {
        const tier = modelTier(m.priceFactor);
        return `<div class="model-catalog-item">
          <div class="model-catalog-meta">
            <code class="mono" dir="ltr">${esc(m.id)}</code>
            <div class="model-meta-row">
              ${tier ? `<span class="tier-badge ${tier}">${esc(L("providers.tier." + tier))}</span>` : ""}
              ${m.priceFactor != null ? `<span class="model-factor-pill">${esc(L("providers.priceFactor"))} ${esc(m.priceFactor)}</span>` : ""}
              ${m.effort ? `<span class="model-info-text">${esc(L("providers.effortLabel"))}: ${esc(m.effort)}</span>` : ""}
            </div>
            <span class="model-info-text">${esc(m.name || "")}</span>
          </div>
          <button class="btn small ghost copy-btn" data-copy-model="${esc(m.id)}" type="button">${uiIcon("copy")}<span>${L("endpoint.copy")}</span></button>
        </div>`;
      }).join("")}
    </div>
  </div>`;
}

function managerHtml(p) {
  if (p.uiManager === "qwenwork-oauth") return qwenAccountsHtml(p);
  if (p.uiManager === "oauth-multi-account") {
    return `
      <div class="manager-section">
        <div class="card-head">
          <div>
            <h3>${L("oauth.title")}</h3>
            <p class="muted small-text">${L("oauth.loginHint")}</p>
          </div>
          <div class="row">
            ${p.site ? `<button class="btn small" data-open="${p.site}" type="button">${L("api.openSite")}</button>` : ""}
            <button class="btn primary small" data-wb-login="1" data-busy-key="${actionKey("wb-login", p.id)}" type="button">${L("oauth.add")}</button>
          </div>
        </div>
        ${accountTable(p, { showCredits: true })}
        <div class="row account-status-row">
          <span class="muted small-text">${L("oauth.service")}</span>
          ${statePill(p.state)}
          <button class="btn small" data-restart-adapter="${p.id}" data-busy-key="${actionKey("restart", p.id)}" type="button">${L("oauth.restart")}</button>
          <span class="muted mono small-text" id="wb-login-note"></span>
        </div>
      </div>`;
  }
  return `
    <div class="manager-section">
      <div class="card-head">
        <div>
          <h3>${L("api.title")}</h3>
          <p class="muted small-text">${L("api.signInHint")} ${L("api.sticky")}</p>
        </div>
        <div class="row">
          ${p.site ? `<button class="btn small" data-open="${p.site}" type="button">${L("api.openSite")}</button>` : ""}
          <button class="btn primary small" data-add-key="${p.id}" type="button">${L("api.add")}</button>
        </div>
      </div>
      ${accountTable(p, { showKeys: true, showPacing: true })}
    </div>`;
}

function providerSettingsHtml(p) {
  const models = Array.isArray(p.models) ? p.models : [];
  return `
    <div class="card provider-panel">
      <div class="card-head">
        <div>
          <h2>${L("provider.settingsTitle")}</h2>
          <p class="muted small-text">${L("provider.settingsHint")}</p>
        </div>
      </div>
      <div class="settings-meta-grid">
        <div class="meta-card"><span class="meta-label">${L("provider.priority")}</span><span class="meta-value mono" dir="ltr">#${p.priority}</span></div>
        <div class="meta-card"><span class="meta-label">${L("provider.typeLabel")}</span><span class="meta-value">${esc(L(providerTypeKey(p)))}</span></div>
        <div class="meta-card"><span class="meta-label">${L("provider.statusLabel")}</span><span class="meta-value">${statePill(p.state)}</span></div>
        <div class="meta-card"><span class="meta-label">${L("provider.defaultLabel")}</span><span class="meta-value">${p.active ? L("providers.default") : "—"}</span></div>
        ${p.baseUrl ? `<div class="meta-card wide"><span class="meta-label">${L("provider.baseUrl")}</span><span class="meta-value"><code class="mono" dir="ltr">${esc(p.baseUrl)}</code><button class="btn small ghost copy-btn" data-copy-base="${esc(p.baseUrl)}" type="button">${uiIcon("copy")}<span>${L("endpoint.copy")}</span></button></span></div>` : ""}
        ${models.length ? `<div class="meta-card wide"><span class="meta-label">${L("provider.modelsLabel")}</span><span class="meta-value"><span class="chain-pills">${modelChainPillsHtml(models)}</span></span></div>` : ""}
      </div>
      <div class="form-actions">
        ${!p.disabled && !p.active ? `<button class="btn small" data-set-default="${p.id}" data-busy-key="${actionKey("set-default", p.id)}" type="button">${L("providers.setDefault")}</button>` : ""}
        ${p.state === "limited" ? `<button class="btn small" data-reset="${p.id}" data-busy-key="${actionKey("reset-provider", p.id)}" type="button">${L("chain.resetCooldown")}</button>` : ""}
        ${p.uiManager === "oauth-multi-account" ? `<button class="btn small" data-restart-adapter="${p.id}" data-busy-key="${actionKey("restart", p.id)}" type="button">${L("oauth.restart")}</button>` : ""}
        ${p.site ? `<button class="btn small" data-open="${p.site}" type="button">${L("api.openSite")}</button>` : ""}
      </div>
    </div>`;
}

function qwenManualHtml(p, cfg, mailCfg, controller) {
  const m = cfg.manual || {};
  const mail = cfg.mail || {};
  const auto = m.autoCredentials !== false;
  const mailProvider = m.mailProvider || mail.provider || "temptf";
  const proxyOn = Boolean(m.proxy);
  const disabledField = auto ? "disabled" : "";
  if (!state.qwenIpInit) state.qwenIpInit = { manual: false, auto: false };
  if (!state.qwenIpSources) state.qwenIpSources = { manual: [], auto: [] };
  if (!state.qwenIpInit.manual) {
    state.qwenIpSources.manual = Array.isArray(m.ipSources) && m.ipSources.length ? [...m.ipSources] : ["direct"];
    state.qwenIpInit.manual = true;
  }
  return `
    <div class="card provider-panel qw-page qwen-config-card">
      <div class="card-head">
        <div>
          <h2>${L("qwenwork.manual.title")}</h2>
          <p class="muted small-text">${L("qwenwork.manual.hint")}</p>
        </div>
        <span class="pill ${auto ? "ok" : ""}">${esc(L(auto ? "qwenwork.manual.autoBadge" : "qwenwork.manual.manualBadge"))}</span>
      </div>
      <div class="form-grid qwen-form">
        <label class="form-field">
          <span>${L("qwenwork.manual.count")}</span>
          <input id="qw-manual-count" type="number" min="1" max="20" value="${Number(m.count) || 1}">
        </label>
        <label class="form-field">
          <span>${L("qwenwork.concurrency")}</span>
          <input id="qw-manual-concurrency" type="number" min="1" max="5" value="${Number(m.concurrency) || 1}">
        </label>
        <label class="form-field">
          <span>${L("qwenwork.timeoutMinutes")}</span>
          <input id="qw-manual-timeout" type="number" min="1" max="30" value="${Number(m.timeoutMinutes) || 15}">
        </label>
        <label class="form-field form-field-span2">
          <span>${L("qwenwork.manual.emailSource")}</span>
          <select id="qw-manual-mail">${mailOptions(mailProvider, { allowManual: false, mail, tempTfProviders: mail.tempTfProviders })}</select>
        </label>
        <label class="form-field ${mailProvider === "cloudflare" ? "" : "hidden"}" data-qw-domain-field>
          <span>${L("qwenwork.manual.mailDomain")}</span>
          ${domainSelectHtml("qw-manual-domain", m.domain || "", mail)}
        </label>
        <div class="form-field form-field-wide">
          <span>${L("qwenwork.ipSource")}</span>
          ${ipSourcePillsHtml("manual")}
          <span class="muted small-text">${L("qwenwork.ips.hint")}</span>
        </div>
        <div class="form-field form-field-wide toggle-card">
          <label class="switch"><input id="qw-manual-auto-credentials" type="checkbox" ${auto ? "checked" : ""}><span></span></label>
          <div>
            <strong>${L("qwenwork.manual.autoCredentials")}</strong>
            <span class="muted small-text">${L("qwenwork.manual.autoCredentialsHint")}</span>
          </div>
        </div>
        <label class="form-field ${auto ? "is-disabled" : ""}">
          <span>${L("qwenwork.manual.email")}</span>
          <input id="qw-manual-email" type="email" dir="ltr" autocomplete="off" placeholder="name@example.com" ${disabledField}>
        </label>
        <label class="form-field ${auto ? "is-disabled" : ""}">
          <span>${L("qwenwork.password")}</span>
          <input id="qw-manual-password" type="password" dir="ltr" autocomplete="new-password" placeholder="${L("qwenwork.passwordHint")}" ${disabledField}>
        </label>
        <label class="form-field">
          <span>${L("qwenwork.name")}</span>
          <input id="qw-manual-name" type="text" dir="auto" autocomplete="off">
        </label>
        <div class="form-field form-field-wide checkbox-row">
          <label class="row small-text"><input id="qw-manual-require-credits" type="checkbox" ${m.requireCredits !== false ? "checked" : ""}> ${L("qwenwork.requireCredits")}</label>
          <label class="row small-text"><input id="qw-manual-headless" type="checkbox" ${m.headless ? "checked" : ""}> ${L("qwenwork.headless")}</label>
        </div>
      </div>
      <div class="form-actions">
        <button class="btn primary" data-qw-start-manual="1" type="button">${L("qwenwork.manual.start")}</button>
        <button class="btn danger" data-qw-stop="1" type="button">${L("qwenwork.stopAll")}</button>
        <span class="muted small-text">${L("qwenwork.captchaHint")}</span>
      </div>
    </div>
    <div class="card provider-panel qwen-controller-card">
      <div class="controller-panel" id="qw-controller-status" data-qw-mode="manual">${qwenControllerPanelHtml(controller, "manual")}</div>
    </div>`;
}

function qwenAutoHtml(p, cfg, mailCfg, controller) {
  const a = cfg.auto || {};
  const mail = cfg.mail || {};
  const runMode = a.runMode === "attempts" ? "attempts" : "goal";
  const mailProvider = a.mailProvider || mail.provider || "temptf";
  const proxyOn = Boolean(a.proxy);
  if (!state.qwenIpInit) state.qwenIpInit = { manual: false, auto: false };
  if (!state.qwenIpSources) state.qwenIpSources = { manual: [], auto: [] };
  if (!state.qwenIpInit.auto) {
    state.qwenIpSources.auto = Array.isArray(a.ipSources) && a.ipSources.length ? [...a.ipSources] : ["direct"];
    state.qwenIpInit.auto = true;
  }
  return `
    <div class="card provider-panel qw-page qwen-config-card">
      <div class="card-head">
        <div>
          <h2>${L("qwenwork.autogen.title")}</h2>
          <p class="muted small-text">${L("qwenwork.autogen.hint")}</p>
        </div>
        <span class="pill">${esc(L("qwenwork.autogen.eyebrow"))}</span>
      </div>
      <div class="form-grid qwen-form">
        <label class="form-field">
          <span>${L("qwenwork.autogen.runMode")}</span>
          <select id="qw-auto-run-mode">
            <option value="goal" ${runMode === "goal" ? "selected" : ""}>${L("qwenwork.autogen.modeGoal")}</option>
            <option value="attempts" ${runMode === "attempts" ? "selected" : ""}>${L("qwenwork.autogen.modeAttempts")}</option>
          </select>
        </label>
        <label class="form-field">
          <span>${L("qwenwork.autogen.target")}</span>
          <input id="qw-auto-target" type="number" min="1" max="1000" value="${Number(a.target) || 5}">
        </label>
        <label class="form-field">
          <span>${L("qwenwork.autogen.attemptLimit")}</span>
          <input id="qw-auto-attempt-limit" type="number" min="1" max="10000" value="${Number(a.attemptLimit) || 30}">
        </label>
        <label class="form-field">
          <span>${L("qwenwork.concurrency")}</span>
          <input id="qw-auto-concurrency" type="number" min="1" max="5" value="${Number(a.concurrency) || 2}">
        </label>
        <label class="form-field">
          <span>${L("qwenwork.autogen.cooldown")}</span>
          <input id="qw-auto-cooldown" type="number" min="0" max="3600" value="${Number(a.cooldownSec) || 0}">
        </label>
        <label class="form-field">
          <span>${L("qwenwork.autogen.failureLimit")}</span>
          <input id="qw-auto-failure-limit" type="number" min="1" max="100" value="${Number(a.failureLimit) || 5}">
        </label>
        <label class="form-field">
          <span>${L("qwenwork.timeoutMinutes")}</span>
          <input id="qw-auto-timeout" type="number" min="1" max="30" value="${Number(a.timeoutMinutes) || 15}">
        </label>
        <label class="form-field form-field-span2">
          <span>${L("qwenwork.manual.emailSource")}</span>
          <select id="qw-auto-mail">${mailOptions(mailProvider, { allowManual: false, mail, tempTfProviders: mail.tempTfProviders })}</select>
        </label>
        <label class="form-field ${mailProvider === "cloudflare" ? "" : "hidden"}" data-qw-domain-field>
          <span>${L("qwenwork.manual.mailDomain")}</span>
          ${domainSelectHtml("qw-auto-domain", a.domain || "", mail)}
        </label>
        <div class="form-field form-field-wide">
          <span>${L("qwenwork.ipSource")}</span>
          ${ipSourcePillsHtml("auto")}
          <span class="muted small-text">${L("qwenwork.ips.hint")}</span>
        </div>
        <div class="form-field form-field-wide checkbox-row">
          <label class="row small-text"><input id="qw-auto-require-credits" type="checkbox" ${a.requireCredits !== false ? "checked" : ""}> ${L("qwenwork.requireCredits")}</label>
          <label class="row small-text"><input id="qw-auto-headless" type="checkbox" ${a.headless ? "checked" : ""}> ${L("qwenwork.headless")}</label>
        </div>
      </div>
      <div class="form-actions">
        <button class="btn primary" data-qw-start-auto="1" type="button">${L("qwenwork.autogen.start")}</button>
        <span class="muted small-text">${L("qwenwork.autogen.startHint")}</span>
      </div>
    </div>
    <div class="card provider-panel qwen-controller-card">
      <div class="controller-panel" id="qw-controller-status" data-qw-mode="auto">${qwenControllerPanelHtml(controller, "auto")}</div>
    </div>`;
}

function qwenEmailSetupHtml(p, cfg) {
  const mail = cfg.mail || {};
  const cf = mail.cloudflare || {};
  const selectedTfProviders = Array.isArray(mail.tempTfProviders) && mail.tempTfProviders.length
    ? mail.tempTfProviders
    : TEMP_TF_PROVIDER_CHOICES.map(([id]) => id);
  const cfDomains = cloudflareMailDomains(mail);
  return `
    <div class="card provider-panel qw-page">
      <div class="card-head">
        <div>
          <h2>${L("qwenwork.email.title")}</h2>
          <p class="muted small-text">${L("qwenwork.email.hint")}</p>
        </div>
      </div>
      <div class="form-grid qwen-form">
        <label class="form-field">
          <span>${L("qwenwork.email.defaultProvider")}</span>
          <select id="qw-email-provider">${mailOptions(mail.provider || "temptf", { allowManual: true, mail, tempTfProviders: selectedTfProviders })}</select>
        </label>
      </div>
      <div class="setup-section">
        <h3>${L("qwenwork.email.temptfTitle")}</h3>
        <p class="muted small-text">${L("qwenwork.email.temptfHint")}</p>
        <div class="form-field form-field-wide">
          <span>${L("qwenwork.email.tempTfProviders")}</span>
          <div class="provider-check-grid">
            ${TEMP_TF_PROVIDER_CHOICES.map(([id, label]) => `<label class="check-chip"><input type="checkbox" data-qw-temptf-provider value="${esc(id)}" ${selectedTfProviders.includes(id) ? "checked" : ""}> ${esc(label)}</label>`).join("")}
          </div>
          <span class="muted small-text">${L("qwenwork.email.tempTfProvidersHint")}</span>
        </div>
      </div>
      <div class="setup-section">
        <h3>${L("qwenwork.email.tempmailTitle")}</h3>
        <p class="muted small-text">${L("qwenwork.email.tempmailHint")}</p>
        <div class="form-grid qwen-form">
          <label class="form-field form-field-wide">
            <span>${L("qwenwork.email.apiKey")}</span>
            <div class="key-input-row">
              <input id="qw-email-tempmail-key" type="password" class="mono" dir="ltr" autocomplete="off" placeholder="${mail.tempmailLolKeySet ? esc(L("qwenwork.email.savedKeyPlaceholder")) : "tm_..."}">
              <button class="icon-btn key-eye" type="button" data-toggle-secret="qw-email-tempmail-key" title="${L("api.showKey")}" aria-label="${L("api.showKey")}">${eyeIcon(false)}</button>
            </div>
            <span class="muted small-text">${esc(L(mail.tempmailLolKeySet ? "qwenwork.email.keySaved" : "qwenwork.email.keyNotSaved"))}</span>
          </label>
          ${mail.tempmailLolKeySet ? `<label class="row small-text form-field-wide"><input id="qw-email-tempmail-clear" type="checkbox"> ${L("qwenwork.email.clearSavedKey")}</label>` : ""}
        </div>
      </div>
      <div class="setup-section">
        <h3>${L("qwenwork.email.cloudflareTitle")}</h3>
        <p class="muted small-text">${L("qwenwork.email.cloudflareHint")}</p>
        <div class="form-grid qwen-form">
          <label class="form-field form-field-wide">
            <span>${L("qwenwork.email.inboxUrl")}</span>
            <input id="qw-email-cf-url" type="url" dir="ltr" value="${esc(cf.inboxUrl || "")}" placeholder="https://mail.example.workers.dev/inbox">
          </label>
          <label class="form-field">
            <span>${L("qwenwork.email.inboxSecret")}</span>
            <div class="key-input-row">
              <input id="qw-email-cf-secret" type="password" class="mono" dir="ltr" autocomplete="off" placeholder="${cf.secretSet ? esc(L("qwenwork.email.savedKeyPlaceholder")) : esc(L("qwenwork.email.secretPlaceholder"))}">
              <button class="icon-btn key-eye" type="button" data-toggle-secret="qw-email-cf-secret" title="${L("api.showKey")}" aria-label="${L("api.showKey")}">${eyeIcon(false)}</button>
            </div>
            <span class="muted small-text">${esc(L(cf.secretSet ? "qwenwork.email.keySaved" : "qwenwork.email.keyNotSaved"))}</span>
          </label>
          <label class="form-field form-field-wide">
            <span>${L("qwenwork.email.cfDomains")}</span>
            <input id="qw-email-cf-domains" type="text" dir="ltr" value="${esc(cfDomains.join(", "))}" placeholder="example.com, mail2.example.com">
            <span class="muted small-text">${L("qwenwork.email.cfDomainsHint")}</span>
          </label>
          ${cf.secretSet ? `<label class="row small-text form-field-wide"><input id="qw-email-cf-clear" type="checkbox"> ${L("qwenwork.email.clearSavedSecret")}</label>` : ""}
        </div>
      </div>
      <div class="form-actions">
        <button class="btn primary" data-qw-email-save="1" type="button">${L("common.save")}</button>
        <span id="qw-email-note" class="muted small-text"></span>
      </div>
    </div>`;
}


function renderProviders() {
  const providers = state.data?.providers || [];
  const validTestKeys = new Set();
  for (const provider of providers) {
    for (const account of provider.accounts || []) {
      validTestKeys.add(testKey(provider.id, account.id));
      if (provider.id === "workbuddy") {
        validTestKeys.add(testKey(provider.id, account.id, "free"));
        validTestKeys.add(testKey(provider.id, account.id, "credit"));
      }
    }
  }
  for (const key of [...state.testOutputs.keys()]) {
    if (!validTestKeys.has(key)) state.testOutputs.delete(key);
  }
  const grid = $("provider-grid");
  if (!grid) return;
  grid.innerHTML = providers.map((p) => {
    const accounts = p.accounts || [];
    const models = Array.isArray(p.modelCatalog) ? p.modelCatalog : (Array.isArray(p.models) ? p.models : []);
    return `
      <article class="provider-card ${p.disabled ? "is-disabled" : ""} ${p.active ? "is-default" : ""}" data-provider-open="${p.id}">
        <div class="provider-card-top">
          <div class="provider-logo provider-logo-${esc(p.id)}">${esc(providerGlyph(p))}</div>
          <div class="provider-card-title">
            <div class="provider-card-name">${esc(p.label)} ${p.active ? `<span class="pl-default">${L("providers.default")}</span>` : ""}</div>
            <div class="provider-card-type">${esc(L(providerTypeKey(p)))} · <span class="mono" dir="ltr">#${p.priority}</span></div>
          </div>
          <button class="pl-switch ${p.disabled ? "" : "on"}" data-chain-toggle="${p.id}" data-busy-key="${actionKey("provider-toggle", p.id)}" title="${L("providers.enabled")}" aria-pressed="${p.disabled ? "false" : "true"}" type="button"><span></span></button>
        </div>
        <p class="provider-card-desc">${esc(p.description || p.note || L("provider.cardHint"))}</p>
        <div class="provider-card-stats">
          <div class="provider-card-stat"><span>${L("providers.accountsLabel")}</span><strong class="mono" dir="ltr">${accounts.length}</strong></div>
          <div class="provider-card-stat"><span>${L("provider.statusLabel")}</span>${statePill(p.state)}</div>
          <div class="provider-card-stat"><span>${L("provider.modelsLabel")}</span><strong class="mono" dir="ltr">${models.length}</strong></div>
        </div>
        <div class="provider-card-foot">
          <span class="muted small-text provider-card-route">${esc(p.activeRoute || (p.disabled ? L("state.disabled") : L("provider.autoRoute")))}</span>
          <button class="btn primary small" data-provider-open="${p.id}" type="button">${L("provider.open")}</button>
        </div>
      </article>`;
  }).join("");
}

function renderProviderWorkspace() {
  const providers = state.data?.providers || [];
  const p = providers.find((x) => x.id === state.selectedProvider);
  if (!p) {
    if (state.view === "provider") {
      state.view = "providers";
      updateShellVisibility();
    }
    return;
  }
  const allowed = p.uiManager === "qwenwork-oauth"
    ? ["accounts", "models", "settings", "manual", "autogen", "email"]
    : ["accounts", "models", "settings"];
  if (!allowed.includes(state.providerSubView)) state.providerSubView = "accounts";

  $("provider-side-logo").textContent = providerGlyph(p);
  $("provider-side-logo").className = `provider-logo provider-logo-${p.id}`;
  $("provider-side-name").textContent = p.label;
  $("provider-side-type").textContent = L(providerTypeKey(p));

  const nav = $("provider-nav");
  nav.innerHTML = providerNavGroups(p).map((group) => `
    <div class="nav-group-label">${esc(L(group.label))}</div>
    ${group.items.map((item) => `
      <button class="nav-item provider-nav-item ${state.providerSubView === item.id ? "active" : ""}" data-provider-nav="${item.id}" type="button">
        ${navIcon(item.icon)}
        <span>${esc(L(item.label))}</span>
      </button>`).join("")}`).join("");

  const routing = $("provider-routing-card");
  routing.innerHTML = `
    <div class="eyebrow">${L("provider.routing")}</div>
    <div class="routing-row"><span>${L("provider.priority")}</span><strong class="mono" dir="ltr">#${p.priority}</strong></div>
    <div class="routing-row"><span>${L("provider.statusLabel")}</span>${statePill(p.state)}</div>
    <div class="routing-row"><span>${L("provider.route")}</span><strong class="routing-route">${esc(p.activeRoute || L("provider.autoRoute"))}</strong></div>`;
  const toggle = $("provider-enable-toggle");
  toggle.classList.toggle("on", !p.disabled);
  toggle.setAttribute("aria-pressed", p.disabled ? "false" : "true");
  toggle.title = L("provider.enabled");
  const disableBtn = $("provider-disable-btn");
  disableBtn.textContent = p.disabled ? L("provider.enable") : L("provider.disable");
  disableBtn.classList.toggle("danger", !p.disabled);
  disableBtn.classList.toggle("primary", Boolean(p.disabled));

  const head = $("provider-workspace-head");
  head.innerHTML = `
    <div class="workspace-head-main">
      <div class="provider-logo provider-logo-${p.id} workspace-logo">${esc(providerGlyph(p))}</div>
      <div>
        <div class="eyebrow">${L("provider.workspace")} · <span class="mono" dir="ltr">#${p.priority}</span></div>
        <h1>${esc(p.label)}</h1>
        <p class="subtitle">${esc(p.description || p.note || L("provider.workspaceHint"))}</p>
      </div>
    </div>
    <div class="row workspace-head-actions">
      ${p.active ? `<span class="pill ok">${L("providers.default")}</span>` : ""}
      ${p.disabled ? `<span class="pill">${L("state.disabled")}</span>` : statePill(p.state)}
      ${!p.disabled && !p.active ? `<button class="btn small" data-set-default="${p.id}" data-busy-key="${actionKey("set-default", p.id)}" type="button">${L("providers.setDefault")}</button>` : ""}
      ${p.state === "limited" ? `<button class="btn small" data-reset="${p.id}" data-busy-key="${actionKey("reset-provider", p.id)}" type="button">${L("chain.resetCooldown")}</button>` : ""}
    </div>`;

  const main = $("provider-workspace-main");
  const workspaceKey = `${p.id}:${state.providerSubView}`;
  const sameView = main.dataset.workspaceKey === workspaceKey;
  const draft = sameView && ["manual", "autogen"].includes(state.providerSubView) ? captureQwenFormDraft(main) : null;
  const qw = state.data?.qwenworkGenerator || { config: {}, controller: null };
  const cfg = qw.config || {};
  const controller = qw.controller || null;
  if (state.providerSubView === "accounts") {
    main.innerHTML = `<div class="card provider-panel">${managerHtml(p)}</div>`;
  } else if (state.providerSubView === "models") {
    const models = Array.isArray(p.models) ? p.models : [];
    main.innerHTML = `
      <div class="card provider-panel">
        <div class="card-head">
          <div>
            <h2>${L("providers.availableModels")}</h2>
            <p class="muted small-text">${L("providers.availableModelsHint")}</p>
          </div>
        </div>
        ${models.length ? `<div class="model-chain settings-model-chain"><div class="eyebrow">${esc(L("providers.modelChain"))}</div><div class="chain-pills" style="margin-top:6px">${modelChainPillsHtml(models)}</div></div>` : ""}
        ${availableModelsHtml(p) || `<div class="empty-state">${L("providers.noModels")}</div>`}
      </div>`;
  } else if (state.providerSubView === "settings") {
    main.innerHTML = providerSettingsHtml(p);
  } else if (state.providerSubView === "manual") {
    main.innerHTML = qwenManualHtml(p, cfg, cfg.mail || {}, controller);
  } else if (state.providerSubView === "autogen") {
    main.innerHTML = qwenAutoHtml(p, cfg, cfg.mail || {}, controller);
  } else if (state.providerSubView === "email") {
    main.innerHTML = qwenEmailSetupHtml(p, cfg);
  }
  main.dataset.workspaceKey = workspaceKey;
  if (draft) applyQwenFormDraft(main, draft);
  syncProviderWorkspaceFields();
  updateQwenRuntimeDom();
  syncBusyDom();
  applyAccountFilters();
  refreshCountdowns();
}

function captureQwenFormDraft(root) {
  const draft = {};
  root.querySelectorAll("input[id], select[id]").forEach((el) => {
    if (el.type === "checkbox" || el.type === "radio") draft[el.id] = { checked: el.checked };
    else draft[el.id] = { value: el.value };
  });
  return draft;
}

function applyQwenFormDraft(root, draft) {
  for (const [id, data] of Object.entries(draft || {})) {
    const el = root.querySelector("#" + CSS.escape(id));
    if (!el) continue;
    if ("checked" in data) el.checked = data.checked;
    else if ("value" in data) el.value = data.value;
  }
}

function syncProviderWorkspaceFields() {
  ["qw-manual-mail", "qw-auto-mail", "qw-email-provider"].forEach((id) => {
    const el = $(id);
    if (el) el.title = el.options[el.selectedIndex]?.text || "";
  });
  const autoCred = $("qw-manual-auto-credentials");
  if (autoCred) {
    const on = autoCred.checked;
    ["qw-manual-email", "qw-manual-password"].forEach((id) => {
      const el = $(id);
      if (!el) return;
      el.disabled = on;
      const field = el.closest(".form-field");
      if (field) field.classList.toggle("is-disabled", on);
    });
  }
  const manualIp = $("qw-manual-ip-source");
  if (manualIp) {
    const field = manualIp.closest(".form-grid")?.querySelector("[data-qw-proxy-field]");
    if (field) field.classList.toggle("hidden", manualIp.value !== "proxy");
  }
  const autoIp = $("qw-auto-ip-source");
  if (autoIp) {
    const field = autoIp.closest(".form-grid")?.querySelector("[data-qw-proxy-field]");
    if (field) field.classList.toggle("hidden", autoIp.value !== "proxy");
  }
  const autoMode = $("qw-auto-run-mode");
  if (autoMode) {
    const target = $("qw-auto-target");
    if (target) {
      const attemptsMode = autoMode.value === "attempts";
      target.disabled = attemptsMode;
      const field = target.closest(".form-field");
      if (field) field.classList.toggle("is-disabled", attemptsMode);
    }
  }
  const manualMail = $("qw-manual-mail");
  if (manualMail) {
    const field = manualMail.closest(".form-grid")?.querySelector("[data-qw-domain-field]");
    if (field) field.classList.toggle("hidden", manualMail.value !== "cloudflare");
  }
  const autoMail = $("qw-auto-mail");
  if (autoMail) {
    const field = autoMail.closest(".form-grid")?.querySelector("[data-qw-domain-field]");
    if (field) field.classList.toggle("hidden", autoMail.value !== "cloudflare");
  }
}

function updateQwenRuntimeDom() {
  const controller = state.data?.qwenworkGenerator?.controller || null;
  document.querySelectorAll("#qw-controller-status").forEach((wrap) => {
    wrap.innerHTML = qwenControllerPanelHtml(controller, wrap.dataset.qwMode || "auto");
  });
  updateQwenFormControls();
}

function updateQwenFormControls() {
  const qw = state.data?.qwenworkGenerator || {};
  const controller = qw.controller || null;
  const active = qw.active === true || Boolean(controller && ["starting", "running", "paused"].includes(controller.status));
  document.querySelectorAll("[data-qw-start-auto],[data-qw-start-manual]").forEach((b) => { b.disabled = active; });
  document.querySelectorAll("[data-qw-stop]").forEach((b) => { b.disabled = !active; });
}


function testOutputSummary(r, variant = "") {
  const prefix = testVariantLabel(variant) ? `${testVariantLabel(variant)} — ` : "";
  // Multi-model providers report every model in the chain, so the user can
  // see which model is currently serving and which one failed. For the
  // provider-wide test every account is tested one by one.
  const accounts = Array.isArray(r.accounts) && r.accounts.length ? r.accounts : null;
  if (accounts) {
    const head = r.ok ? `${L("providers.testOk")} (${r.ms} ms)` : `${L("providers.testFail")} (${r.ms} ms)`;
    const parts = accounts.map((a) => {
      const ms = Array.isArray(a.models) && a.models.length ? a.models : null;
      const modelsText = ms
        ? ms.map((m) => `${m.limited ? "LIMITED" : m.ok ? "OK" : "FAIL"} ${m.model}${m.free ? " (free)" : ""}${m.readOnly && m.detail ? ` — ${m.detail}` : m.ok ? "" : ` (${m.status || ""} ${m.detail || ""})`}`).join(" → ")
        : "";
      const chosen = a.selectedModel ? ` — ${L("providers.testSelected")}: ${a.selectedModel}` : "";
      const skipped = a.paidModelsSkipped ? ` — ${L("providers.testPaidSkipped")}` : "";
      return `${a.label}: ${modelsText}${chosen}${skipped}`;
    });
    return `${prefix}${head} | ${parts.join(" | ")}`;
  }
  const models = Array.isArray(r.models) && r.models.length ? r.models : null;
  const head = r.ok ? `${L("providers.testOk")} (${r.ms} ms)` : `${L("providers.testFail")} (${r.ms} ms)`;
  if (!models) return r.ok ? `${prefix}${head} — ${r.detail || ""}` : `${prefix}${head} — ${r.stage || ""}: ${r.detail || ""}`;
  const lines = models.map((m, i) => {
    const tag = m.ok ? "OK" : "FAIL";
    const state = m.ok ? "" : ` — ${m.status || ""} ${m.detail || ""}`;
    return `${i + 1}. ${tag} ${m.model}${m.free ? " (free)" : ""}${state}`;
  });
  const chosen = r.selectedModel ? ` — ${L("providers.testSelected")}: ${r.selectedModel}` : "";
  return `${prefix}${head}${chosen} | ${lines.join(" | ")}`;
}

function updateShellVisibility() {
  const providerMode = state.view === "provider";
  const globalShell = $("global-shell");
  const providerShell = $("provider-shell");
  if (globalShell) globalShell.classList.toggle("hidden", providerMode);
  if (providerShell) providerShell.classList.toggle("hidden", !providerMode);
}

function openProviderWorkspace(providerId) {
  if (!providerId) return;
  state.selectedProvider = providerId;
  state.providerSubView = "accounts";
  state.accountFilter = { provider: providerId, kind: "all", search: "" };
  state.view = "provider";
  updateShellVisibility();
  renderProviderWorkspace();
  const wrap = document.querySelector("#provider-shell .content-wrap");
  if (wrap) wrap.scrollTop = 0;
  playMotion(document.querySelector("#provider-shell .provider-content"), "anim-enter-right");
  playMotion(document.getElementById("provider-sidebar"), "anim-sidebar");
}

function switchProviderSubView(subView) {
  if (!subView) return;
  const changed = state.providerSubView !== subView;
  state.providerSubView = subView;
  state.accountFilter = { provider: state.selectedProvider, kind: "all", search: "" };
  renderProviderWorkspace();
  const wrap = document.querySelector("#provider-shell .content-wrap");
  if (wrap) wrap.scrollTop = 0;
  if (changed) playMotion(document.getElementById("provider-workspace-main"), "anim-enter-up");
}

async function toggleProviderEnabled(providerId, enabled) {
  const key = actionKey("provider-toggle", providerId);
  await runGuarded(key, async () => {
    await call("set-provider-enabled", { providerId, enabled });
  });
}

async function startQwenLoginFlow() {
  const key = actionKey("qw-login", "qwenwork");
  if (state.busy.has(key)) return;
  setBusy(key, true);
  try {
    const info = await call("qwenwork-login");
    const note = $("qw-login-note");
    if (note) note.textContent = L("qwenwork.loginStarted");
    openExternal(info.url);
    if (state.qwLoginPoll) clearInterval(state.qwLoginPoll);
    let polling = false;
    state.qwLoginPoll = setInterval(async () => {
      if (polling) return;
      polling = true;
      try {
        const body = await call("qwenwork-login-status", { state: info.state }, { quiet: true });
        if (body?.done) {
          clearInterval(state.qwLoginPoll);
          state.qwLoginPoll = null;
          toast(L("qwenwork.loginComplete"));
          await refresh();
          return;
        }
        if (body?.error) {
          clearInterval(state.qwLoginPoll);
          state.qwLoginPoll = null;
          toast(L("qwenwork.loginFailed") + " — " + body.error);
          await refresh();
        }
      } catch (err) {
        if (/expired|start again|cancelled/i.test(String(err?.message || ""))) {
          clearInterval(state.qwLoginPoll);
          state.qwLoginPoll = null;
          toast(L("qwenwork.loginFailed") + " — " + err.message);
        }
      } finally { polling = false; }
    }, 1800);
  } catch (e) {
    toastError(e);
  } finally {
    setBusy(key, false);
  }
}

async function startWorkbuddyLoginFlow() {
  const key = actionKey("wb-login", "workbuddy");
  if (state.busy.has(key)) return;
  setBusy(key, true);
  try {
    const info = await call("workbuddy-login");
    const note = $("wb-login-note");
    if (note) note.textContent = info.url;
    openExternal(info.url);
    if (state.wbLoginPoll) clearInterval(state.wbLoginPoll);
    let polling = false;
    state.wbLoginPoll = setInterval(async () => {
      if (polling) return;
      polling = true;
      try {
        const res = await fetch(info.statusUrl);
        const body = await res.json();
        if (body.done) {
          clearInterval(state.wbLoginPoll);
          state.wbLoginPoll = null;
          toast(L("oauth.signInComplete"));
          await refresh();
          return;
        }
        if (body.error) {
          clearInterval(state.wbLoginPoll);
          state.wbLoginPoll = null;
          toast(L("oauth.signInFailed") + " — " + body.error);
          await refresh();
        }
      } catch {}
      finally { polling = false; }
    }, 1800);
  } catch (e) {
    toastError(e);
  } finally {
    setBusy(key, false);
  }
}

async function handleAccountTestButton(btn) {
  const [pid, aid, variant = ""] = btn.dataset.testAcc.split(":");
  const key = actionKey("test", pid, aid, ...(variant ? [variant] : []));
  if (state.busy.has(key)) return;
  const outKey = testKey(pid, aid, variant);
  const label = testVariantLabel(variant);
  state.testOutputs.set(outKey, { text: label ? `${label} — ${L("providers.testing")}` : L("providers.testing"), ok: null });
  setBusy(key, true);
  updateTestOutputDom(pid, aid, variant);
  try {
    const payload = { providerId: pid, accountId: aid, ...(variant ? { mode: variant } : {}) };
    const r = await call("test-provider", payload);
    state.testOutputs.set(outKey, { text: testOutputSummary(r, variant), ok: r.ok });
  } catch (err) {
    state.testOutputs.set(outKey, { text: String(err?.message || L("common.requestFailed")), ok: false });
    toastError(err);
  } finally {
    setBusy(key, false);
    updateTestOutputDom(pid, aid, variant);
    await refresh();
  }
}

async function startManualSignup() {
  const key = "qw-manual-start";
  if (state.busy.has(key)) return;
  setBusy(key, true);
  try {
    const autoCredentials = $("qw-manual-auto-credentials")?.checked !== false;
    const ipSources = Array.isArray(state.qwenIpSources?.manual) && state.qwenIpSources.manual.length ? [...state.qwenIpSources.manual] : ["direct"];
    const manualMailProvider = $("qw-manual-mail")?.value || "temptf";
    const payload = {
      mode: "manual",
      count: Number($("qw-manual-count")?.value || 1),
      concurrency: Number($("qw-manual-concurrency")?.value || 1),
      timeoutMinutes: Number($("qw-manual-timeout")?.value || 15),
      mailProvider: manualMailProvider,
      domain: manualMailProvider === "cloudflare" ? ($("qw-manual-domain")?.value || "") : "",
      autoCredentials,
      email: autoCredentials ? "" : ($("qw-manual-email")?.value.trim() || ""),
      password: autoCredentials ? "" : ($("qw-manual-password")?.value || ""),
      name: $("qw-manual-name")?.value.trim() || "",
      proxy: "",
      ipSources,
      headless: Boolean($("qw-manual-headless")?.checked),
      requireCredits: $("qw-manual-require-credits")?.checked !== false,
    };
    await call("qwenwork-generate-start", payload);
    const pwd = $("qw-manual-password");
    if (pwd) pwd.value = "";
    toast(L("qwenwork.started"));
    await refresh();
  } catch (e) {
    toastError(e);
  } finally {
    setBusy(key, false);
    updateQwenFormControls();
  }
}

async function startAutoGenerate() {
  const key = "qw-auto-start";
  if (state.busy.has(key)) return;
  setBusy(key, true);
  try {
    const ipSources = Array.isArray(state.qwenIpSources?.auto) && state.qwenIpSources.auto.length ? [...state.qwenIpSources.auto] : ["direct"];
    const runMode = $("qw-auto-run-mode")?.value === "attempts" ? "attempts" : "goal";
    const autoMailProvider = $("qw-auto-mail")?.value || "temptf";
    const payload = {
      mode: "auto",
      runMode,
      target: Number($("qw-auto-target")?.value || 1),
      attemptLimit: Number($("qw-auto-attempt-limit")?.value || 30),
      concurrency: Number($("qw-auto-concurrency")?.value || 2),
      cooldownSec: Number($("qw-auto-cooldown")?.value || 0),
      failureLimit: Number($("qw-auto-failure-limit")?.value || 5),
      timeoutMinutes: Number($("qw-auto-timeout")?.value || 15),
      mailProvider: autoMailProvider,
      domain: autoMailProvider === "cloudflare" ? ($("qw-auto-domain")?.value || "") : "",
      proxy: "",
      ipSources,
      autoCredentials: true,
      headless: Boolean($("qw-auto-headless")?.checked),
      requireCredits: $("qw-auto-require-credits")?.checked !== false,
    };
    await call("qwenwork-generate-start", payload);
    toast(L("qwenwork.started"));
    await refresh();
  } catch (e) {
    toastError(e);
  } finally {
    setBusy(key, false);
    updateQwenFormControls();
  }
}

async function controlQwenGenerator(action) {
  const key = "qw-ctrl-" + action;
  if (state.busy.has(key)) return;
  setBusy(key, true);
  try {
    if (action === "pause") await call("qwenwork-generator-pause");
    else if (action === "resume") await call("qwenwork-generator-resume");
    else if (action === "stop") await call("qwenwork-generator-stop");
    else if (action === "reset") await call("qwenwork-generator-reset");
    toast(L("qwenwork.ctrl." + action + "Done"));
    await refresh();
  } catch (e) {
    toastError(e);
  } finally {
    setBusy(key, false);
    updateQwenFormControls();
  }
}

async function saveQwenEmailSetup() {
  const key = "qw-email-save";
  if (state.busy.has(key)) return;
  setBusy(key, true);
  try {
    const payload = {
      provider: $("qw-email-provider")?.value || "temptf",
      tempTfProviders: [...document.querySelectorAll("[data-qw-temptf-provider]:checked")].map((el) => el.value),
      clearTempMailLolKey: Boolean($("qw-email-tempmail-clear")?.checked),
      cloudflare: {
        inboxUrl: $("qw-email-cf-url")?.value.trim() || "",
        clearSecret: Boolean($("qw-email-cf-clear")?.checked),
        domains: $("qw-email-cf-domains")?.value.trim() || "",
      },
    };
    const tempKey = $("qw-email-tempmail-key")?.value.trim() || "";
    if (tempKey) payload.tempmailLolApiKey = tempKey;
    const cfSecret = $("qw-email-cf-secret")?.value.trim() || "";
    if (cfSecret) payload.cloudflare.secret = cfSecret;
    await call("qwenwork-generator-save-email", payload);
    toast(L("qwenwork.email.saved"));
    await refresh();
  } catch (e) {
    toastError(e);
  } finally {
    setBusy(key, false);
  }
}

function bindProviderEvents() {
  const grid = $("provider-grid");
  if (grid && !grid.dataset.bound) {
    grid.dataset.bound = "1";
    grid.addEventListener("click", async (e) => {
      const toggle = e.target.closest("[data-chain-toggle]");
      if (toggle) {
        e.stopPropagation();
        const nextEnabled = toggle.getAttribute("aria-pressed") !== "true";
        await toggleProviderEnabled(toggle.dataset.chainToggle, nextEnabled);
        return;
      }
      const open = e.target.closest("[data-provider-open]");
      if (open) openProviderWorkspace(open.dataset.providerOpen);
    });
  }

  $("provider-back")?.addEventListener("click", () => switchView("providers"));
  $("provider-enable-toggle")?.addEventListener("click", async () => {
    const p = (state.data?.providers || []).find((x) => x.id === state.selectedProvider);
    if (p) await toggleProviderEnabled(p.id, Boolean(p.disabled));
  });
  $("provider-disable-btn")?.addEventListener("click", async () => {
    const p = (state.data?.providers || []).find((x) => x.id === state.selectedProvider);
    if (p) await toggleProviderEnabled(p.id, Boolean(p.disabled));
  });

  const nav = $("provider-nav");
  if (nav && !nav.dataset.bound) {
    nav.dataset.bound = "1";
    nav.addEventListener("click", (e) => {
      const item = e.target.closest("[data-provider-nav]");
      if (item) switchProviderSubView(item.dataset.providerNav);
    });
  }

  const main = $("provider-workspace-main");
  if (main && !main.dataset.bound) {
    main.dataset.bound = "1";
    main.addEventListener("change", (e) => {
      if (["qw-manual-auto-credentials", "qw-manual-ip-source", "qw-manual-mail", "qw-auto-ip-source", "qw-auto-mail", "qw-auto-run-mode", "qw-email-provider"].includes(e.target.id)) {
        syncProviderWorkspaceFields();
      }
    });
    main.addEventListener("input", (e) => {
      const search = e.target.closest("[data-acct-search]");
      if (!search) return;
      state.accountFilter = {
        provider: state.selectedProvider,
        kind: state.accountFilter?.kind || "all",
        search: search.value,
      };
      applyAccountFilters();
    });
    main.addEventListener("click", async (e) => {
      const open = e.target.closest("[data-open]");
      if (open) { e.preventDefault(); openExternal(open.dataset.open); return; }
      const copyModel = e.target.closest("[data-copy-model]");
      if (copyModel) {
        copyToClipboard(copyModel.dataset.copyModel, copyModel);
        return;
      }
      const copyBase = e.target.closest("[data-copy-base]");
      if (copyBase) {
        copyToClipboard(copyBase.dataset.copyBase, copyBase);
        return;
      }
      const acctFilter = e.target.closest("[data-acct-filter]");
      if (acctFilter) {
        state.accountFilter = {
          provider: state.selectedProvider,
          kind: acctFilter.dataset.acctFilter || "all",
          search: state.accountFilter?.search || "",
        };
        applyAccountFilters();
        return;
      }
      const secretToggle = e.target.closest("[data-toggle-secret]");
      if (secretToggle) {
        const input = $(secretToggle.dataset.toggleSecret);
        if (!input) return;
        const show = input.type === "password";
        input.type = show ? "text" : "password";
        secretToggle.innerHTML = eyeIcon(show);
        return;
      }
      const testAcc = e.target.closest("[data-test-acc]");
      if (testAcc) { await handleAccountTestButton(testAcc); return; }
      const reset = e.target.closest("[data-reset]");
      if (reset) {
        const key = actionKey("reset-provider", reset.dataset.reset);
        await runGuarded(key, async () => { await call("reset-cooldown", { id: reset.dataset.reset }); });
        return;
      }
      const setDefault = e.target.closest("[data-set-default]");
      if (setDefault) {
        const key = actionKey("set-default", setDefault.dataset.setDefault);
        await runGuarded(key, async () => {
          await call("set-default-provider", { providerId: setDefault.dataset.setDefault });
          toast(L("providers.defaultSet"));
        });
        return;
      }
      const restart = e.target.closest("[data-restart-adapter]");
      if (restart) {
        const key = actionKey("restart", restart.dataset.restartAdapter);
        await runGuarded(key, async () => {
          await call("restart-adapter", { providerId: restart.dataset.restartAdapter });
          toast(L("oauth.restartDone"));
        });
        return;
      }
      const toggleAcc = e.target.closest("[data-toggle-acc]");
      if (toggleAcc) {
        const [pid, aid, enabled] = toggleAcc.dataset.toggleAcc.split(":");
        const key = actionKey("toggle", pid, aid);
        await runGuarded(key, async () => {
          await call("update-account", { providerId: pid, accountId: aid, enabled: enabled !== "true" });
        });
        return;
      }
      const resetAcc = e.target.closest("[data-reset-acc]");
      if (resetAcc) {
        const [pid, aid] = resetAcc.dataset.resetAcc.split(":");
        const key = actionKey("reset-account", pid, aid);
        await runGuarded(key, async () => {
          await call("update-account", { providerId: pid, accountId: aid, cooldownUntil: 0 });
        });
        return;
      }
      const delAcc = e.target.closest("[data-del-acc]");
      if (delAcc) {
        const [pid, aid] = delAcc.dataset.delAcc.split(":");
        const key = actionKey("delete", pid, aid);
        await runGuarded(key, async () => {
          await call("remove-account", { providerId: pid, accountId: aid });
          state.testOutputs.delete(testKey(pid, aid));
          state.testOutputs.delete(testKey(pid, aid, "free"));
          state.testOutputs.delete(testKey(pid, aid, "credit"));
        });
        return;
      }
      const addKey = e.target.closest("[data-add-key]");
      if (addKey) { showAddKeyModal(addKey.dataset.addKey); return; }
      const wbLogin = e.target.closest("[data-wb-login]");
      if (wbLogin) { await startWorkbuddyLoginFlow(); return; }
      const qwLogin = e.target.closest("[data-qw-login]");
      if (qwLogin) { await startQwenLoginFlow(); return; }
      const qwRefresh = e.target.closest("[data-qw-refresh-all]");
      if (qwRefresh) {
        const key = actionKey("qw-refresh-all", "qwenwork");
        await runGuarded(key, async () => {
          await call("qwenwork-refresh", {});
          toast(L("qwenwork.refreshed"));
        });
        return;
      }
      const startManual = e.target.closest("[data-qw-start-manual]");
      if (startManual) { await startManualSignup(); return; }
      const startAuto = e.target.closest("[data-qw-start-auto]");
      if (startAuto) { await startAutoGenerate(); return; }
      const stopBtn = e.target.closest("[data-qw-stop]");
      if (stopBtn) { await controlQwenGenerator("stop"); return; }
      const ctrl = e.target.closest("[data-qw-ctrl]");
      if (ctrl) { await controlQwenGenerator(ctrl.dataset.qwCtrl); return; }
      const emailSave = e.target.closest("[data-qw-email-save]");
      if (emailSave) { await saveQwenEmailSetup(); return; }
    });
  }
}

function showAddKeyModal(providerId) {
  const isSybil = providerId === "sybil";
  openModal(L("api.add"), `
    ${isSybil ? `<p class="muted small-text">${L("sybil.keyHint")}</p>` : ""}
    <div class="field-list">
      <label class="field-label">${L("api.label")}</label>
      <input type="text" id="m-label" placeholder="Account 1" dir="auto">
      <label class="field-label">${L("api.key")}</label>
      <div class="key-input-row">
        <input type="password" id="m-key" class="mono" dir="ltr" placeholder="${isSybil ? "sn4_..." : "sk-..."}" autocomplete="off" spellcheck="false">
        <button class="icon-btn key-eye" id="m-key-eye" type="button" title="${L("api.showKey")}" aria-label="${L("api.showKey")}">${eyeIcon(false)}</button>
      </div>
    </div>`,
    `<button class="btn" id="modal-cancel">${L("common.cancel")}</button><button class="btn primary" id="modal-save">${L("common.save")}</button>`);
  $("modal-cancel").onclick = closeModal;
  $("m-key-eye").onclick = () => {
    const input = $("m-key");
    const show = input.type === "password";
    input.type = show ? "text" : "password";
    $("m-key-eye").innerHTML = eyeIcon(show);
    $("m-key-eye").title = L(show ? "api.hideKey" : "api.showKey");
    input.focus();
  };
  $("modal-save").onclick = async () => {
    let saving = false;
    if ($("modal-save")?.disabled) return;
    const token = $("m-key").value.trim();
    if (!token) return toast(L("api.keyRequired"));
    saving = true;
    $("modal-save").disabled = true;
    try {
      await call("add-account", { providerId, token, label: $("m-label").value.trim() });
      closeModal();
      await refresh();
      toast(L("api.keySaved"));
    } catch (err) {
      toastError(err);
    } finally {
      saving = false;
      const btn = $("modal-save");
      if (btn) btn.disabled = false;
    }
  };
}

function logAction(l) {
  if (l.type === "incoming") return L("logs.incoming");
  if (l.type === "attempt") return L("logs.attempt");
  if (l.type === "route") return L("logs.route");
  if (l.type === "success") return L("logs.success");
  if (l.type === "recover") return L("logs.recover");
  if (l.failed || l.type === "attempt_error") return L("logs.attemptError");
  return String(l.level || "INFO").toUpperCase();
}

function logBadge(l) {
  if (l.failed || l.type === "attempt_error" || l.level === "error") return "bad";
  if (l.fallback || l.level === "warn" || l.type === "route") return "warn";
  if (l.type === "success" || l.type === "incoming") return "ok";
  return "";
}

function filteredLogs() {
  let list = state.data?.logs || [];
  if (state.logSearch) {
    const q = state.logSearch.toLowerCase();
    list = list.filter((l) => JSON.stringify(l).toLowerCase().includes(q));
  }
  if (state.logLevel === "errors") list = list.filter((l) => l.level === "error" || l.failed || l.type === "attempt_error");
  else if (state.logLevel === "failovers") list = list.filter((l) => l.fallback);
  else if (state.logLevel === "requests") list = list.filter((l) => l.type === "incoming" || l.type === "route" || l.type === "success");
  if (state.logProvider !== "all") {
    const p = (state.data?.providers || []).find((x) => x.id === state.logProvider);
    list = list.filter((l) => p && (String(l.providerId || "") === p.id || String(l.provider || "").includes(p.label) || String(l.candidates || "").includes(p.id)));
  }
  return list;
}

function renderLogs() {
  const providers = state.data?.providers || [];
  const all = state.data?.logs || [];
  $("log-provider").innerHTML = `<option value="all">${L("logs.all")}</option>` +
    providers.map((p) => `<option value="${p.id}">${esc(p.label)}</option>`).join("");
  $("log-provider").value = state.logProvider;
  const rows = filteredLogs();
  const requests = all.filter((l) => l.type === "incoming").length;
  const routed = all.filter((l) => l.type === "route").length;
  const errors = all.filter((l) => l.failed || l.type === "attempt_error").length;
  const summary = L("logs.summary")
    .replace("{shown}", rows.length)
    .replace("{total}", all.length)
    .replace("{requests}", requests)
    .replace("{routes}", routed)
    .replace("{errors}", errors);
  $("log-summary").innerHTML = `${esc(summary)} <span class="row" style="display:inline-flex;margin-inline-start:10px">` +
    `<span class="pill ok">${L("logs.success")}</span>` +
    `<span class="pill warn">${L("logs.route")}</span>` +
    `<span class="pill bad">${L("logs.attemptError")}</span></span>`;
  $("log-rows").innerHTML = rows.length ? rows.map((l) => {
    const time = new Date(l.at).toLocaleTimeString("en-GB", { hour12: false });
    const route = l.provider
      ? (l.account && l.account !== l.provider ? `${l.provider} / ${l.account}` : l.provider)
      : (l.candidates?.length ? l.candidates.join(" → ") : "—");
    let detail = l.message || "";
    if (l.error) detail = l.error;
    else if (l.type === "incoming") detail = `${l.endpoint || ""} · model ${l.model || ""} · ${l.stream ? "stream" : "json"}${l.tools ? " · tools" : ""}`;
    else if (l.type === "route") detail = `upstream: ${l.upstreamModel || ""}${l.fallback ? " · after failover" : ""}`;
    else if (l.type === "success") detail = `${l.usage?.total_tokens ? `tokens ${l.usage.total_tokens} · ` : ""}${l.reason || "answered"}`;
    else if (l.reason) detail = l.reason;
    const tone = l.failed || l.type === "attempt_error" || l.level === "error" ? "bad"
      : (l.fallback || l.level === "warn" || l.type === "route") ? "warn"
        : (l.type === "success" || l.type === "incoming") ? "ok" : "info";
    return `<tr data-log-id="${l.id}" class="log-tone-${tone}">
      <td class="log-time mono" dir="ltr">${esc(time)}</td>
      <td class="mono" dir="ltr" title="${esc(l.requestId || "")}">${esc(l.requestId || "—")}</td>
      <td><span class="pill ${logBadge(l)}">${esc(logAction(l))}</span></td>
      <td class="log-route-cell" title="${esc(route)}"><strong>${esc(route)}</strong></td>
      <td class="mono" dir="ltr">${esc(l.status || "")}</td>
      <td class="mono" dir="ltr">${l.ms != null ? l.ms + " ms" : "—"}</td>
      <td class="log-message" title="${esc(detail)}">${esc(detail)}</td>
    </tr>`;
  }).join("") : `<tr><td colspan="7" class="muted">${L("logs.noEntries")}</td></tr>`;
  if (!state.logPaused) {
    const wrap = document.querySelector(".log-table-wrap");
    if (wrap) wrap.scrollTop = wrap.scrollHeight;
  }
  document.querySelectorAll("[data-log-id]").forEach((tr) => {
    tr.addEventListener("click", () => {
      const entry = (state.data?.logs || []).find((x) => x.id === tr.dataset.logId);
      if (entry) openModal(L("logs.details"), `<pre class="detail-pre mono" dir="ltr">${esc(JSON.stringify(entry, null, 2))}</pre>`);
    });
  });
}

function fmtNum(n) {
  return Number(n || 0).toLocaleString("en-US");
}

const USAGE_CHART_COLORS = ["var(--chart-1)", "var(--chart-2)", "var(--chart-3)", "var(--chart-4)", "var(--chart-5)", "var(--chart-6)"];

function latencyTone(ms) {
  const v = Number(ms);
  if (!Number.isFinite(v)) return "mid";
  if (v <= 12000) return "fast";
  if (v <= 30000) return "mid";
  return "slow";
}

function renderUsage() {
  const u = state.data?.usage;
  if (!u) return;
  const tot = u.totals || {};
  const avgMs = tot.requests ? Math.round((tot.totalMs || 0) / tot.requests) : 0;
  const successRate = tot.requests ? Math.round((tot.successes / tot.requests) * 100) : 0;
  const inputShare = tot.totalTokens ? Math.round((tot.promptTokens / tot.totalTokens) * 100) : 0;
  $("usage-kpis").innerHTML = `
    <div class="kpi kpi-info">
      <div class="kpi-head">
        <div class="kpi-label">${L("usage.requests")}</div>
        <div class="kpi-icon">${uiIcon("requests")}</div>
      </div>
      <div class="kpi-value mono" dir="ltr">${fmtNum(tot.requests)}</div>
      <div class="kpi-sub">${fmtNum(tot.successes)} ${L("usage.successes")} · ${fmtNum(tot.failures)} ${L("usage.failures")}</div>
      <div class="kpi-meter"><span style="--w:${successRate}"></span></div>
      <div class="kpi-sub">${L("usage.successRate")} ${successRate}%</div>
    </div>
    <div class="kpi kpi-violet">
      <div class="kpi-head">
        <div class="kpi-label">${L("usage.totalTokens")}</div>
        <div class="kpi-icon">${uiIcon("tokens")}</div>
      </div>
      <div class="kpi-value mono" dir="ltr">${fmtNum(tot.totalTokens)}</div>
      <div class="kpi-sub">${fmtNum(tot.promptTokens)} ${L("usage.inputShort")} · ${fmtNum(tot.completionTokens)} ${L("usage.outputShort")}</div>
      <div class="kpi-meter split"><span style="width:${inputShare}%;background:var(--info)"></span><span style="width:${100 - inputShare}%;background:var(--violet)"></span></div>
      <div class="kpi-sub">${L("usage.inputShare")} ${inputShare}%</div>
    </div>
    <div class="kpi kpi-ok">
      <div class="kpi-head">
        <div class="kpi-label">${L("usage.promptTokens")}</div>
        <div class="kpi-icon">${uiIcon("input")}</div>
      </div>
      <div class="kpi-value mono" dir="ltr">${fmtNum(tot.promptTokens)}</div>
      <div class="kpi-sub">${L("usage.completionTokens")}: ${fmtNum(tot.completionTokens)}</div>
    </div>
    <div class="kpi kpi-warn">
      <div class="kpi-head">
        <div class="kpi-label">${L("usage.fallbacks")}</div>
        <div class="kpi-icon">${uiIcon("fallback")}</div>
      </div>
      <div class="kpi-value mono" dir="ltr">${fmtNum(tot.fallbacks)}</div>
      <div class="kpi-sub">${L("usage.avgLatency")}: ${avgMs} ms</div>
    </div>`;

  const allProvs = u.providers || [];
  const provs = allProvs.filter((p) => (p.requests || 0) > 0 || (p.totalTokens || 0) > 0);
  const totalTok = allProvs.reduce((s, p) => s + (p.totalTokens || 0), 0);
  const maxAvg = Math.max(1, ...allProvs.map((p) => (p.requests ? Math.round((p.totalMs || 0) / p.requests) : 0)));
  const colorOf = (i) => USAGE_CHART_COLORS[i % USAGE_CHART_COLORS.length];
  const telemetryEl = $("usage-telemetry");
  if (telemetryEl) {
    if (!provs.length) {
      telemetryEl.innerHTML = "";
    } else {
      const segments = allProvs.map((p, i) => ({ p, i }))
        .filter(({ p }) => (p.totalTokens || 0) > 0)
        .map(({ p, i }) => {
          const pct = totalTok ? ((p.totalTokens || 0) / totalTok) * 100 : 0;
          return `<span style="width:${pct.toFixed(2)}%;background:${colorOf(i)}" title="${esc(p.label)}: ${pct.toFixed(1)}%"></span>`;
        }).join("");
      const legend = provs.map((p) => {
        const i = allProvs.indexOf(p);
        const pct = totalTok ? ((p.totalTokens || 0) / totalTok) * 100 : 0;
        return `<span class="legend-item"><span class="legend-dot" style="background:${colorOf(i)}"></span>${esc(p.label)} <span class="legend-pct mono" dir="ltr">${pct.toFixed(1)}%</span></span>`;
      }).join("");
      const bars = provs.map((p) => {
        const reqs = p.requests || 0;
        const okPct = reqs ? ((p.successes || 0) / reqs) * 100 : 0;
        const failPct = reqs ? ((p.failures || 0) / reqs) * 100 : 0;
        const avg = reqs ? Math.round((p.totalMs || 0) / reqs) : 0;
        const tone = latencyTone(avg);
        return `<div class="req-row">
          <span class="req-name" title="${esc(p.label)}">${esc(p.label)}</span>
          <div class="req-bar" title="${esc(p.label)}">
            <span class="seg-ok" style="width:${okPct.toFixed(1)}%"></span>
            <span class="seg-fail" style="width:${failPct.toFixed(1)}%"></span>
          </div>
          <span class="req-meta"><span class="mono" dir="ltr">${fmtNum(reqs)}</span> · ${L("usage.fbShort")} <span class="mono" dir="ltr">${fmtNum(p.fallbacks)}</span> · <span class="lat-text-${tone}">${avg} ms</span></span>
        </div>`;
      }).join("");
      telemetryEl.innerHTML = `
        <div class="card">
          <div class="card-head">
            <div>
              <h2>${L("usage.telemetryTitle")}</h2>
              <p class="muted small-text">${L("usage.telemetryHint")}</p>
            </div>
          </div>
          <div class="telemetry-row">
            <div class="telemetry-panel">
              <div class="telemetry-title">${L("usage.tokenShare")}</div>
              <div class="stack-bar">${segments || `<span style="width:100%;background:var(--bg-surface-3)"></span>`}</div>
              <div class="legend">${legend}</div>
            </div>
            <div class="telemetry-panel">
              <div class="telemetry-title">${L("usage.reqBreakdown")}</div>
              <div class="req-bars">${bars}</div>
              <div class="telemetry-legend-row">
                <span><span class="legend-dot" style="background:var(--accent)"></span>${L("usage.successes")}</span>
                <span><span class="legend-dot" style="background:var(--warn)"></span>${L("usage.fallbacks")}</span>
                <span><span class="legend-dot" style="background:var(--danger)"></span>${L("usage.failures")}</span>
              </div>
            </div>
          </div>
        </div>`;
    }
  }

  $("usage-providers").innerHTML = `<table class="data-table">
    <thead><tr>
      <th>${L("usage.provider")}</th>
      <th>${L("usage.requests")}</th>
      <th>${L("usage.successes")}</th>
      <th>${L("usage.failures")}</th>
      <th>${L("usage.fallbacks")}</th>
      <th>${L("usage.promptTokens")}</th>
      <th>${L("usage.completionTokens")}</th>
      <th>${L("usage.totalTokens")}</th>
      <th>${L("usage.avgLatency")}</th>
    </tr></thead><tbody>
    ${allProvs.map((p, pi) => {
      const avg = p.requests ? Math.round((p.totalMs || 0) / p.requests) : 0;
      const tone = latencyTone(avg);
      const tokenShare = totalTok ? Math.min(100, ((p.totalTokens || 0) / totalTok) * 100) : 0;
      const dot = `<span class="legend-dot" style="background:${colorOf(pi)};display:inline-block;margin-inline-end:6px"></span>`;
      return `<tr class="usage-provider-row">
      <td>${dot}<strong>${esc(p.label)}</strong></td>
      <td class="mono">${fmtNum(p.requests)}</td>
      <td class="mono">${fmtNum(p.successes)}</td>
      <td class="mono">${fmtNum(p.failures)}</td>
      <td class="mono">${fmtNum(p.fallbacks)}</td>
      <td class="mono">${fmtNum(p.promptTokens)}</td>
      <td class="mono">${fmtNum(p.completionTokens)}</td>
      <td class="mono"><strong>${fmtNum(p.totalTokens)}</strong><span class="mini-bar"><span style="--w:${tokenShare.toFixed(1)}"></span></span><span class="muted" style="font-size:10px">${tokenShare.toFixed(1)}%</span></td>
      <td class="mono"><span class="lat-text-${tone}">${avg} ms</span><span class="mini-bar lat-${tone}"><span style="--w:${Math.round(Math.min(100, (avg / maxAvg) * 100))}"></span></span></td>
    </tr>
    ${(p.accounts || []).map((a) => {
      const aAvg = a.requests ? Math.round((a.totalMs || 0) / a.requests) : 0;
      const aTone = latencyTone(aAvg);
      return `<tr class="usage-account-row">
      <td><span class="usage-branch">└</span> ${esc(a.label)}</td>
      <td class="mono">${fmtNum(a.requests)}</td>
      <td class="mono">${fmtNum(a.successes)}</td>
      <td class="mono">${fmtNum(a.failures)}</td>
      <td class="mono">${fmtNum(a.fallbacks)}</td>
      <td class="mono">${fmtNum(a.promptTokens)}</td>
      <td class="mono">${fmtNum(a.completionTokens)}</td>
      <td class="mono">${fmtNum(a.totalTokens)}</td>
      <td class="mono"><span class="lat-text-${aTone}">${aAvg} ms</span></td>
    </tr>`;
    }).join("")}`;
    }).join("")}
    </tbody></table>`;

  $("usage-since").textContent = u.startedAt ? L("usage.since").replace("{date}", new Date(u.startedAt).toLocaleString("en-GB")) : "";
  const history = u.history || [];
  $("usage-history").innerHTML = history.length ? `<table class="data-table">
    <thead><tr>
      <th>${L("usage.time")}</th>
      <th>${L("logs.requestId")}</th>
      <th>${L("usage.route")}</th>
      <th>${L("usage.tokens")}</th>
      <th>${L("usage.attempts")}</th>
      <th>${L("usage.status")}</th>
      <th>${L("logs.latency")}</th>
    </tr></thead><tbody>
    ${history.slice(0, 60).map((h) => {
      const route = h.provider ? `${h.provider}${h.account && h.account !== h.provider ? " / " + h.account : ""}` : "—";
      const attempts = (h.attempts || []).map((a) => `${a.provider}${a.account ? " / " + a.account : ""}${a.ok ? "" : " (" + a.status + ")"}`).join(" → ");
      const okStatus = Number(h.status) === 200;
      const latTone = latencyTone(Number(h.ms) || 0);
      return `<tr>
        <td class="mono">${esc(new Date(h.at).toLocaleTimeString("en-GB", { hour12: false }))}</td>
        <td class="mono">${esc(h.requestId)}</td>
        <td><strong>${esc(route)}</strong>${h.fallback ? ` <span class="pill warn">${L("common.fallback")}</span>` : ""}</td>
        <td class="mono">${fmtNum(h.totalTokens)}${h.totalTokens ? ` <span class="muted">(${fmtNum(h.promptTokens)}/${fmtNum(h.completionTokens)})</span>` : ""}</td>
        <td class="muted small-text">${esc(attempts || "—")}</td>
        <td class="mono"><span class="status-pill ${okStatus ? "ok" : "bad"}">${esc(h.status)}</span></td>
        <td class="mono"><span class="lat-text-${latTone}">${h.ms} ms</span></td>
      </tr>`;
    }).join("")}
    </tbody></table>` : `<div class="empty-state">${L("usage.noHistory")}</div>`;
}

function bindUsageEvents() {
  $("usage-reset").onclick = async () => {
    if (!confirm(L("usage.resetConfirm"))) return;
    await runGuarded("usage-reset", async () => { await call("reset-usage"); });
  };
}

function renderSettings() {
  const d = state.data;
  $("settings-content").innerHTML = `
    <div class="card">
      <div class="card-head"><h2>${L("settings.appearance")}</h2></div>
      <div class="setting-row">
        <div><div class="setting-title">${L("settings.theme")}</div></div>
        <div class="segmented" id="theme-seg">
          <button class="${state.theme === "dark" ? "active" : ""}" data-theme-opt="dark">${L("settings.dark")}</button>
          <button class="${state.theme === "light" ? "active" : ""}" data-theme-opt="light">${L("settings.light")}</button>
          <button class="${state.theme === "system" ? "active" : ""}" data-theme-opt="system">${L("settings.system")}</button>
        </div>
      </div>
    </div>

    <div class="card">
      <div class="card-head"><h2>${L("settings.server")}</h2></div>
      <div class="setting-row">
        <div><div class="setting-title">${L("settings.port")}</div><div class="setting-desc mono" dir="ltr">127.0.0.1:${d.port}</div></div>
        <div class="row">
          <input type="number" id="set-port" min="1024" max="65535" value="${d.port}" class="mono" dir="ltr">
          <button class="btn small primary" id="apply-port">${L("settings.apply")}</button>
        </div>
      </div>
      <div class="setting-row">
        <div><div class="setting-title">${L("settings.autostart")}</div></div>
        <label class="switch"><input type="checkbox" id="set-autostart" ${d.autoStart ? "checked" : ""}><span></span></label>
      </div>
      <div class="setting-row">
        <div><div class="setting-title">${L("settings.tray")}</div><div class="setting-desc">${L("settings.trayHint")}</div></div>
        <label class="switch"><input type="checkbox" id="set-tray" ${d.minimizeToTray !== false ? "checked" : ""}><span></span></label>
      </div>
    </div>

    <div class="card">
      <div class="card-head"><h2>${L("settings.updates")}</h2></div>
      <div class="setting-row">
        <div><div class="setting-title">${L("settings.autoUpdate")}</div><div class="setting-desc">${L("settings.autoUpdateHint")}</div></div>
        <label class="switch"><input type="checkbox" id="set-auto-update" ${d.updateCheck ? "checked" : ""}><span></span></label>
      </div>
      <div class="setting-row">
        <div><div class="setting-title">${L("settings.updateCheck")}</div><div class="muted small-text" id="set-update-result"></div></div>
        <button class="btn small" id="set-check-now">${L("settings.checkNow")}</button>
      </div>
      <div class="setting-row">
        <div><div class="setting-title">${L("settings.openData")}</div><div class="setting-desc mono" dir="ltr">${esc(d.dataDir || "")}</div></div>
        <button class="btn small" id="set-open-data">${L("settings.openData")}</button>
      </div>
    </div>`;

  document.querySelectorAll("[data-theme-opt]").forEach((b) => {
    b.addEventListener("click", async () => {
      const theme = b.dataset.themeOpt;
      try {
        await call("set-preferences", { theme });
        state.theme = theme;
        applyPreferences();
      } catch (err) {
        toastError(err);
      }
    });
  });
  $("apply-port").onclick = async () => {
    try {
      await call("set-port", { port: Number($("set-port").value) });
      await refresh();
      toast(L("settings.portUpdated"));
    } catch (err) {
      toastError(err);
    }
  };
  $("set-autostart").onchange = async (e) => {
    const enabled = e.target.checked;
    try {
      await call("set-autostart", { enabled });
      await refresh();
      toast(L("settings.autostartUpdated"));
    } catch (err) {
      e.target.checked = state.data?.autoStart === true;
      toastError(err);
    }
  };
  $("set-tray").onchange = async (e) => {
    try {
      await call("set-preferences", { minimizeToTray: e.target.checked });
      await refresh();
    } catch (err) {
      e.target.checked = state.data?.minimizeToTray !== false;
      toastError(err);
    }
  };
  $("set-auto-update").onchange = async (e) => {
    try {
      await call("set-update-check", { enabled: e.target.checked });
      await refresh();
    } catch (err) {
      e.target.checked = state.data?.updateCheck !== false;
      toastError(err);
    }
  };
  $("set-check-now").onclick = async () => {
    if (state.busy.has("update-check-now")) return;
    setBusy("update-check-now", true);
    try {
      const info = await call("check-update");
      $("set-update-result").textContent = info.available ? `${L("about.newVersion")} ${info.version}` : (info.error || L("about.upToDate"));
      if (info.available) { state.data.update = info; renderUpdateBanner(); }
    } catch (err) {
      toastError(err);
    } finally {
      setBusy("update-check-now", false);
    }
  };
  $("set-open-data").onclick = () => call("open-data-folder").catch(toastError);
}

const ABOUT_CAPABILITIES = [
  { icon: "route", titleKey: "about.cap.endpointTitle", descKey: "about.cap.endpointDesc" },
  { icon: "shield", titleKey: "about.cap.routingTitle", descKey: "about.cap.routingDesc" },
  { icon: "layers", titleKey: "about.cap.poolTitle", descKey: "about.cap.poolDesc" },
  { icon: "browser", titleKey: "about.cap.generatorTitle", descKey: "about.cap.generatorDesc" },
];

function aboutRuntimeInfo(d, pre) {
  const runtime = pre.runtime || {};
  const os = pre.os || {};
  const nodeItem = (pre.items || []).find((item) => item.id === "node-runtime") || {};
  const active = (d.providers || []).find((p) => p.active) || (d.providers || []).find((p) => !p.disabled);
  const nodeVersion = runtime.nodeVersion || nodeItem.version || "";
  const nodePath = runtime.nodePath || nodeItem.path || "";
  const osText = os.name || [pre.platform, os.version].filter(Boolean).join(" ");
  const platformArch = [os.platform || runtime.platform || "", os.arch || runtime.arch || ""].filter(Boolean).join(" ");
  const themeResolved = document.body.dataset.theme || "";
  const route = active ? `${active.label}${active.activeRoute && active.activeRoute !== active.label ? " / " + active.activeRoute : ""}` : L("common.none");
  const sysInfo = [
    `${L("app.name")} v${d.version || ""}`,
    `Node.js ${nodeVersion}${nodePath ? ` (${nodePath})` : ""}`,
    `${osText} · ${platformArch}`.trim(),
    `Endpoint: ${d.baseUrl || ""}`,
    `Route: ${route}`,
    `Theme: ${state.theme || "system"} (${themeResolved})`,
    `Package manager: ${pre.packageManager || "—"}`,
  ].join("\n");
  return { nodeVersion, nodePath, osText, platformArch, sysInfo, route };
}

function renderAbout() {
  const d = state.data;
  if (!d) return;
  const pre = d.prerequisites || {};
  const info = aboutRuntimeInfo(d, pre);
  const running = state.serverRunning !== false;
  $("about-content").innerHTML = `
    <div class="card about-hero">
      <div class="about-hero-main">
        <div class="about-logo" aria-hidden="true">
          <svg viewBox="0 0 32 32">
            <defs><linearGradient id="fg-about-grad" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#2ea043"/><stop offset="100%" stop-color="#3fb950"/></linearGradient></defs>
            <rect x="1" y="1" width="30" height="30" rx="8" fill="url(#fg-about-grad)"/>
            <path d="M9 23V11.5C9 8.5 11.2 6.5 14 6.5H23V10H14.5C13.2 10 12.5 10.7 12.5 12V13H21V16.5H12.5V23H9Z" fill="#fff"/>
            <path d="M17.5 16.5H21V23H17.5V16.5Z" fill="#fff" opacity="0.65"/>
          </svg>
        </div>
        <div class="about-hero-text">
          <div class="eyebrow">${esc(L("about.heroEyebrow"))}</div>
          <h2 class="about-title">${esc(L("app.name"))} <span class="pill ok mono" dir="ltr">v${esc(d.version)}</span></h2>
          <p class="about-desc">${esc(L("about.description"))}</p>
        </div>
      </div>
      <div class="about-hero-side">
        <div class="about-status"><span class="pulse-dot${running ? "" : " stopped"}"></span><span>${esc(L(running ? "server.running" : "server.stopped"))}</span><span class="muted mono" dir="ltr">127.0.0.1:${esc(String(d.port))}</span></div>
        <div class="about-actions">
          <button class="btn small" id="about-check-updates" type="button">${uiIcon("pulse")}<span>${esc(L("about.checkUpdates"))}</span></button>
          <button class="btn small" data-open="https://github.com/TSCSAM-DEV/FreeGate" type="button">${uiIcon("external")}<span>${esc(L("about.repo"))}</span></button>
          <button class="btn small ghost copy-btn" id="about-copy-sysinfo" type="button">${uiIcon("copy")}<span>${esc(L("about.copySysInfo"))}</span></button>
        </div>
      </div>
    </div>

    <div class="about-grid">
      <div class="card about-card">
        <div class="card-head">
          <div><h2>${esc(L("about.runtimeTitle"))}</h2><p class="muted small-text">${esc(L("about.runtimeHint"))}</p></div>
          <div class="kpi-icon">${uiIcon("terminal")}</div>
        </div>
        <div class="about-rows">
          <div class="about-row"><span class="about-row-label">${esc(L("about.appVersion"))}</span><span class="about-row-value"><span class="about-chip mono" dir="ltr">${esc(d.version || "")}</span></span></div>
          <div class="about-row"><span class="about-row-label">${esc(L("about.nodeRuntime"))}</span><span class="about-row-value"><span class="about-chip mono" dir="ltr">${esc(info.nodeVersion || "—")}</span></span></div>
          <div class="about-row"><span class="about-row-label">${esc(L("about.nodePath"))}</span><span class="about-row-value about-row-path mono" dir="ltr">${esc(info.nodePath || "—")}</span></div>
          <div class="about-row"><span class="about-row-label">${esc(L("about.osArch"))}</span><span class="about-row-value">${esc(info.osText || "—")} <span class="about-chip mono" dir="ltr">${esc(info.platformArch)}</span></span></div>
          <div class="about-row"><span class="about-row-label">${esc(L("about.endpoint"))}</span><span class="about-row-value about-row-path mono" dir="ltr">${esc(d.baseUrl || "")}</span></div>
          <div class="about-row"><span class="about-row-label">${esc(L("about.pkgManager"))}</span><span class="about-row-value"><span class="about-chip mono" dir="ltr">${esc(pre.packageManager || "—")}</span></span></div>
          <div class="about-row"><span class="about-row-label">${esc(L("about.themeMode"))}</span><span class="about-row-value">${esc(state.theme || "system")} <span class="muted">·</span> <span class="about-chip mono" dir="ltr">${esc(document.body.dataset.theme || "")}</span></span></div>
        </div>
      </div>
      <div class="card about-card">
        <div class="card-head">
          <div><h2>${esc(L("about.capabilitiesTitle"))}</h2><p class="muted small-text">${esc(L("about.capabilitiesHint"))}</p></div>
          <div class="kpi-icon">${uiIcon("shield")}</div>
        </div>
        <div class="cap-list">
          ${ABOUT_CAPABILITIES.map((c) => `<div class="cap-item"><div class="cap-icon">${uiIcon(c.icon)}</div><div><div class="cap-title">${esc(L(c.titleKey))}</div><div class="cap-desc">${esc(L(c.descKey))}</div></div></div>`).join("")}
        </div>
      </div>
    </div>

    <div class="card about-community">
      <div class="card-head">
        <div><h2>${esc(L("about.community"))}</h2><p class="muted small-text">${esc(L("about.communityHint"))}</p></div>
      </div>
      <div class="social-grid">
        ${SOCIAL.map((s) => `
          <a class="social-card" href="#" data-open="${esc(s.url)}" style="--brand:${s.color}">
            <span class="social-badge">${socialIcon(s)}</span>
            <span class="social-info">
              <span class="social-name">${esc(s.name)}</span>
              <span class="social-handle mono" dir="ltr">${esc(s.handle)}</span>
            </span>
            <span class="social-arrow">${uiIcon("external")}</span>
          </a>`).join("")}
      </div>
    </div>`;
  $("about-content").querySelectorAll("[data-open]").forEach((b) => {
    b.addEventListener("click", (e) => { e.preventDefault(); openExternal(b.dataset.open); });
  });
  const checkBtn = $("about-check-updates");
  if (checkBtn) checkBtn.onclick = async () => {
    if (checkBtn.disabled) return;
    checkBtn.disabled = true;
    try {
      const info2 = await call("check-update");
      if (info2.available) {
        state.data.update = info2;
        renderUpdateBanner();
        toast(`${L("about.newVersion")} ${info2.version}`);
      } else {
        toast(info2.error || L("about.upToDate"), info2.error ? "error" : "success");
      }
    } catch (err) {
      toastError(err);
    } finally {
      checkBtn.disabled = false;
    }
  };
  const copyBtn = $("about-copy-sysinfo");
  if (copyBtn) copyBtn.onclick = () => copyToClipboard(info.sysInfo, copyBtn);
}

const PREREQ_CATEGORY_ICONS = {
  "Core": "server",
  "Browser & Automation": "browser",
  "System Tools": "terminal",
  "Provider Runtime": "package",
};
const PREREQ_CATEGORY_KEYS = {
  "Core": "prereq.category.core",
  "Browser & Automation": "prereq.category.browser",
  "System Tools": "prereq.category.system",
};
const PREREQ_STATUS_FALLBACKS = {
  "prereq.statusInstalled": "Installed",
  "prereq.statusMissing": "Missing",
  "prereq.statusOutdated": "Outdated",
  "prereq.statusError": "Error",
  "prereq.statusInstalling": "Installing...",
};

function prereqStatusMeta(item, installingId, failedId) {
  if (item.id === installingId) return { cls: "info", key: "prereq.statusInstalling" };
  if (!item.installed && item.id === failedId) return { cls: "bad", key: "prereq.statusError" };
  if (item.status === "outdated") return { cls: "warn", key: "prereq.statusOutdated" };
  if (item.installed) return { cls: "ok", key: "prereq.statusInstalled" };
  if (item.status === "error") return { cls: "bad", key: "prereq.statusError" };
  return { cls: "bad", key: "prereq.statusMissing" };
}

function renderPrerequisites() {
  const root = $("prerequisites-content");
  if (!root) return;
  const status = state.data?.prerequisites || { items: [] };
  const items = Array.isArray(status.items) ? status.items : [];
  const job = status.job;
  const installingId = status.active ? (job?.current || "") : "";
  const failedId = job?.status === "failed" ? (job.current || "") : "";

  // Toast once when an installation job finishes while the panel is open.
  if (job?.id) {
    const prev = state.prereqJobPeek;
    if (prev && prev.id === job.id && prev.status !== job.status) {
      if (job.status === "complete") toast(L("prereq.installDone", "Prerequisite installation completed"), "success");
      else if (job.status === "failed") toast(job.error || L("prereq.installError", "Prerequisite installation failed"), "error");
    }
    state.prereqJobPeek = { id: job.id, status: job.status };
  }

  const total = items.length;
  const installedCount = items.filter((item) => item.installed).length;
  const missingRequired = items.filter((item) => item.required && !item.installed).length;
  const optionalMissing = items.filter((item) => !item.required && !item.installed).length;
  const missingInstallable = items.filter((item) => !item.installed && item.canInstall);
  const pct = total ? Math.round((installedCount / total) * 100) : 0;
  const platformText = status.platform === "windows" ? "Windows"
    : status.platform === "linux" ? "Linux"
      : status.platform === "darwin" ? "macOS"
        : (status.platform || "—");
  const installerRaw = status.packageManager || "";
  const installerText = installerRaw === "chrome-installer" ? "Chrome installer"
    : (installerRaw && installerRaw !== "unavailable" ? installerRaw : L("common.none", "None"));
  const osText = status.os?.name || "";

  const mainItems = items.filter((item) => item.category !== "System Tools");
  const helperItems = items.filter((item) => item.category === "System Tools");

  const renderItem = (item) => {
    const meta = prereqStatusMeta(item, installingId, failedId);
    const installed = Boolean(item.installed);
    const name = item.name || L(item.labelKey, item.id);
    const descText = item.detailKey ? L(item.detailKey, "") : "";
    const usedBy = Array.isArray(item.usedBy) && item.usedBy.length
      ? `<div class="prereq-usedby">${item.usedBy.map((u) => `<span class="prereq-chip">${esc(u)}</span>`).join("")}</div>` : "";
    const bits = [];
    if (item.browserName) bits.push(esc(item.browserName));
    if (item.version) bits.push(esc(String(item.version)));
    if (item.binaryPath || item.path) bits.push(esc(item.binaryPath || item.path));
    const pathLine = bits.length ? `<div class="prereq-path mono" dir="ltr">${bits.join(" · ")}</div>` : "";
    const reqBadge = item.required
      ? `<span class="pill ok">${esc(L("prereq.badgeRequired", "Required"))}</span>`
      : `<span class="pill">${esc(L("prereq.badgeOptional", "Optional"))}</span>`;
    const actions = [];
    if (!installed && item.canInstall) {
      actions.push(`<button class="btn primary small" data-prereq-install="${esc(item.id)}" data-busy-key="prereq:${esc(item.id)}" data-force-disabled="${status.active ? "true" : "false"}" type="button">${esc(L("prereq.install", "Install"))}</button>`);
    }
    if (item.manualCommand) {
      actions.push(`<button class="btn ghost small copy-btn" data-copy-command="${esc(item.manualCommand)}" type="button">${uiIcon("copy")}<span>${esc(L("prereq.copyCommand", "Copy command"))}</span></button>`);
    }
    const statusLabel = L(meta.key, PREREQ_STATUS_FALLBACKS[meta.key] || "Installed");
    return `<div class="prereq-card ${installed ? "is-installed" : ""} ${item.id === installingId ? "is-installing" : ""}" data-prereq-id="${esc(item.id)}">
      <div class="prereq-icon">${uiIcon(PREREQ_CATEGORY_ICONS[item.category] || "package")}</div>
      <div class="prereq-main">
        <div class="prereq-head"><strong class="prereq-name">${esc(name)}</strong>${reqBadge}</div>
        ${descText ? `<div class="prereq-desc">${esc(descText)}</div>` : ""}
        ${usedBy}
        ${pathLine}
      </div>
      <div class="prereq-side">
        <span class="pill ${meta.cls}"><span class="dot"></span><span class="pill-text">${esc(statusLabel)}</span></span>
        ${actions.length ? `<div class="prereq-actions">${actions.join("")}</div>` : ""}
      </div>
    </div>`;
  };

  const mainSection = mainItems.length ? `
    <div class="prereq-group">
      <div class="prereq-group-head"><span class="eyebrow">${esc(L("prereq.mainTitle", "Required core & browser"))}</span><span class="prereq-group-count mono" dir="ltr">${mainItems.filter((i) => i.installed).length}/${mainItems.length}</span></div>
      <div class="prereq-cards">${mainItems.map(renderItem).join("")}</div>
    </div>` : "";
  const helpersSection = helperItems.length ? `
    <div class="prereq-group prereq-helpers">
      <div class="prereq-group-head">
        <div><span class="eyebrow">${esc(L("prereq.helpersTitle", "System helpers"))}</span><div class="muted small-text">${esc(L("prereq.helpersHint", ""))}</div></div>
        <span class="prereq-group-count mono" dir="ltr">${helperItems.filter((i) => i.installed).length}/${helperItems.length}</span>
      </div>
      <div class="prereq-cards">${helperItems.map(renderItem).join("")}</div>
    </div>` : "";

  const logs = Array.isArray(job?.logs) ? job.logs : [];
  const showConsole = Boolean(job) && (job.status === "running" || logs.length > 0) && state.prereqHiddenJobId !== job.id;
  const jobTone = job?.status === "failed" ? "bad" : job?.status === "complete" ? "ok" : "info";
  const jobKey = job?.status === "complete" ? "completed" : job?.status;
  const jobLabel = job ? L("qwenwork.status." + jobKey, job.status) : "";
  const consoleHtml = showConsole ? `
    <div class="card prereq-console-card">
      <div class="controller-top">
        <div class="row">
          <span class="eyebrow">${esc(L("prereq.installLog", "Installation console"))}</span>
          <span class="pill ${jobTone}"><span class="dot"></span><span class="pill-text">${esc(jobLabel)}</span></span>
          <code class="mono small-text" dir="ltr">${esc(job.id)}</code>
        </div>
        <div class="row">
          <button class="btn small ghost copy-btn" data-copy-log="1" type="button">${uiIcon("copy")}<span>${esc(L("prereq.copyLog", "Copy log"))}</span></button>
          ${job.status !== "running" ? `<button class="btn small ghost" data-clear-log="1" type="button">${esc(L("prereq.clearLog", "Clear"))}</button>` : ""}
        </div>
      </div>
      ${job.error ? `<div class="controller-error">${esc(job.error)}</div>` : ""}
      <div class="prereq-terminal" data-prereq-terminal>
        ${logs.length
          ? logs.map((line) => `<div class="log-line"><span class="log-text" dir="auto">${esc(line)}</span></div>`).join("")
          : `<div class="empty-mini">${esc(L("prereq.noLogs", "No installer output yet"))}</div>`}
      </div>
    </div>` : "";

  const readyBanner = !missingInstallable.length && missingRequired === 0 && !status.active
    ? `<div class="prereq-ready-banner">${uiIcon("check")}<span>${esc(L("prereq.allReady", "All required and installable prerequisites are verified and ready"))}</span></div>`
    : "";

  root.innerHTML = `
    <div class="prereq-toolbar">
      <div class="row prereq-toolbar-actions">
        <button class="btn small" data-prereq-refresh="1" data-busy-key="prereq-refresh" type="button">${uiIcon("pulse")}<span>${esc(L("prereq.refresh", "Check again"))}</span></button>
        <button class="btn primary small" data-prereq-install-all="1" data-busy-key="prereq-all" data-force-disabled="${!missingInstallable.length || status.active ? "true" : "false"}" type="button">${esc(L("prereq.installAll", "Install all missing items"))}</button>
      </div>
    </div>

    <div class="kpi-grid prereq-kpis">
      <div class="kpi kpi-ok">
        <div class="kpi-head"><div class="kpi-label">${esc(L("prereq.readyKpi", "Ready"))}</div><div class="kpi-icon">${uiIcon("check")}</div></div>
        <div class="kpi-value mono" dir="ltr">${installedCount} / ${total}</div>
        <div class="kpi-meter"><span style="--w:${pct}"></span></div>
        <div class="kpi-sub">${esc(L("prereq.readySub", "Verified prerequisites"))}</div>
      </div>
      <div class="kpi ${missingRequired ? "kpi-bad" : "kpi-ok"}">
        <div class="kpi-head"><div class="kpi-label">${esc(L("prereq.missingRequired", "Missing required"))}</div><div class="kpi-icon">${uiIcon("alert")}</div></div>
        <div class="kpi-value mono" dir="ltr">${missingRequired}</div>
        <div class="kpi-sub">${esc(L(missingRequired ? "prereq.missingRequiredBad" : "prereq.missingRequiredOk", ""))}</div>
      </div>
      <div class="kpi kpi-warn">
        <div class="kpi-head"><div class="kpi-label">${esc(L("prereq.optionalTools", "Optional / feature tools"))}</div><div class="kpi-icon">${uiIcon("package")}</div></div>
        <div class="kpi-value mono" dir="ltr">${optionalMissing}</div>
        <div class="kpi-sub">${esc(L("prereq.optionalToolsSub", "Needed by specific features only"))}</div>
      </div>
      <div class="kpi kpi-info">
        <div class="kpi-head"><div class="kpi-label">${esc(L("prereq.platformLabel", "Platform & installer"))}</div><div class="kpi-icon">${uiIcon("terminal")}</div></div>
        <div class="kpi-value prereq-env-value">${esc(platformText)}</div>
        <div class="kpi-sub"><span class="about-chip mono" dir="ltr">${esc(installerText)}</span>${osText ? ` <span class="prereq-os-text">${esc(osText)}</span>` : ""}</div>
      </div>
    </div>

    ${readyBanner}
    ${consoleHtml}

    <div class="card prereq-groups-card">
      ${mainSection}
      ${helpersSection}
    </div>`;

  // Auto-scroll the installation console to the newest output.
  const terminal = root.querySelector("[data-prereq-terminal]");
  if (terminal) terminal.scrollTop = terminal.scrollHeight;

  const applyPrereqSnapshot = (snap) => {
    state.data.prerequisites = snap;
    const jobNow = snap?.job;
    if (jobNow?.id) state.prereqJobPeek = { id: jobNow.id, status: jobNow.status };
    renderPrerequisites();
    syncBusyDom();
    if (jobNow?.status === "running") toast(L("prereq.installStarted", "Prerequisite installation started"));
    else if (jobNow?.status === "complete") toast(L("prereq.installDone", "Prerequisite installation completed"), "success");
    else if (jobNow?.status === "failed") toast(jobNow.error || L("prereq.installError", "Prerequisite installation failed"), "error");
  };
  root.querySelectorAll("[data-prereq-refresh]").forEach((button) => button.addEventListener("click", async () => {
    await runGuarded("prereq-refresh", async () => {
      state.data.prerequisites = await call("prerequisites-status");
      renderPrerequisites();
      syncBusyDom();
    }, { refreshAfter: false });
  }));
  root.querySelectorAll("[data-prereq-install]").forEach((button) => button.addEventListener("click", async () => {
    const key = button.dataset.busyKey;
    await runGuarded(key, async () => {
      applyPrereqSnapshot(await call("prerequisites-install", { id: button.dataset.prereqInstall }));
    }, { refreshAfter: false });
  }));
  root.querySelector("[data-prereq-install-all]")?.addEventListener("click", async (event) => {
    const key = event.currentTarget.dataset.busyKey;
    await runGuarded(key, async () => {
      applyPrereqSnapshot(await call("prerequisites-install-all"));
    }, { refreshAfter: false });
  });
  root.querySelectorAll("[data-copy-command]").forEach((button) => button.addEventListener("click", () => copyToClipboard(button.dataset.copyCommand, button)));
  root.querySelector("[data-copy-log]")?.addEventListener("click", (event) => {
    copyToClipboard((job?.logs || []).join("\n"), event.currentTarget);
  });
  root.querySelector("[data-clear-log]")?.addEventListener("click", () => {
    if (job?.id) state.prereqHiddenJobId = job.id;
    renderPrerequisites();
  });
}

function renderUpdateBanner() {
  const info = state.data?.update;
  const card = $("update-banner");
  if (!card) return;
  if (!info?.available) {
    card.classList.remove("is-update");
    const version = state.data?.version || "";
    $("update-title").innerHTML = `<span class="pill ok mono" dir="ltr">v${esc(version)}</span><span>${esc(L("update.upToDate"))}</span>`;
    $("update-notes").textContent = state.updateStatus || "";
    const btn = $("update-download");
    btn.className = "btn small ghost";
    btn.textContent = state.updating ? L("update.installing") : L("settings.checkNow");
    btn.disabled = state.updating;
    btn.onclick = async () => {
      const r = await call("check-update");
      state.data.update = r;
      renderUpdateBanner();
      if (!r?.available) toast(r?.error || L("about.upToDate"));
    };
    $("update-dismiss").classList.add("hidden");
    card.classList.remove("hidden");
    return;
  }
  card.classList.add("is-update");
  $("update-title").innerHTML = `<span>${esc(L("update.banner"))}</span><span class="pill ok mono" dir="ltr">v${esc(info.version || "")}</span>`;
  $("update-notes").textContent = state.updateStatus || info.notes || "";
  const dl = $("update-download");
  dl.className = "btn small primary";
  dl.textContent = state.updating ? L("update.installing") : L("update.install");
  dl.disabled = state.updating;
  dl.onclick = () => installUpdate(info);
  $("update-dismiss").textContent = L("update.dismiss");
  $("update-dismiss").classList.remove("hidden");
  $("update-dismiss").onclick = () => { card.classList.add("hidden"); };
  card.classList.remove("hidden");
}

async function installUpdate(info) {
  const url = info?.pageUrl || info?.downloadUrl || "https://github.com/TSCSAM-DEV/FreeGate/releases/latest";
  await openExternal(url);
  toast(L("update.pageOpened"));
}

function renderSigsNow() {
  const d = state.data;
  const providers = d.providers || [];
  return {
    dashboard: JSON.stringify({
      port: d.port, baseUrl: d.baseUrl, token: d.token, model: d.model, context: d.context,
      telemetry: d.telemetry, serverRunning: state.serverRunning, lang: state.lang,
      lastErrorCount: state.lastErrorCount,
      tokenVisible: state.tokenVisible, quickConnect: state.quickConnect,
      providers: providers.map((p) => ({
        id: p.id, priority: p.priority, label: p.label, state: p.state,
        active: p.active, disabled: p.disabled, activeRoute: p.activeRoute,
        cooldownUntil: p.cooldownUntil, accounts: (p.accounts || []).length,
      })),
    }),
    providers: JSON.stringify({ providers, lang: state.lang }),
    providerWorkspace: JSON.stringify({
      providers,
      selected: state.selectedProvider,
      subView: state.providerSubView,
      config: d.qwenworkGenerator?.config || null,
      lang: state.lang,
    }),
    logs: JSON.stringify({ logs: d.logs, search: state.logSearch, level: state.logLevel, provider: state.logProvider, lang: state.lang }),
    usage: JSON.stringify({ usage: d.usage, lang: state.lang }),
    prerequisites: JSON.stringify({ prerequisites: d.prerequisites, lang: state.lang }),
    settings: JSON.stringify({
      port: d.port, autoStart: d.autoStart, minimizeToTray: d.minimizeToTray,
      updateCheck: d.updateCheck, dataDir: d.dataDir, lang: state.lang, theme: state.theme,
    }),
    about: JSON.stringify({ version: d.version, lang: state.lang, theme: state.theme, running: state.serverRunning }),
    network: JSON.stringify({ network: d.network, view: state.networkView, deploying: Boolean(state.netUi?.deploying), log: state.netUi?.deployLog || null }),
    topStrip: JSON.stringify({
      running: state.serverRunning, port: d.port, exit: d.network?.preferredExit || "direct",
      exits: (d.network?.exits || []).map((e) => ({ id: e.id, name: e.name, type: e.type })),
      providers: (d.providers || []).map((p) => ({ id: p.id, label: p.label, state: p.state, active: p.active, disabled: p.disabled })),
    }),
    update: JSON.stringify({ update: d.update, status: state.updateStatus, updating: state.updating, lang: state.lang, version: d.version }),
  };
}

function renderAll() {
  if (!state.data) return;
  applyPreferences(true);
  const sigs = renderSigsNow();
  const changed = (name) => state.renderSigs[name] !== sigs[name];
  bindUsageEvents();
  if (changed("dashboard")) { renderDashboard(); state.renderSigs.dashboard = sigs.dashboard; }
  if (changed("providers")) { renderProviders(); state.renderSigs.providers = sigs.providers; }
  if (changed("providerWorkspace")) { renderProviderWorkspace(); state.renderSigs.providerWorkspace = sigs.providerWorkspace; }
  else if (state.view === "provider") updateQwenRuntimeDom();
  if (changed("logs")) { renderLogs(); state.renderSigs.logs = sigs.logs; }
  if (changed("usage")) { renderUsage(); state.renderSigs.usage = sigs.usage; }
  if (changed("prerequisites")) { renderPrerequisites(); state.renderSigs.prerequisites = sigs.prerequisites; }
  if (changed("settings")) { renderSettings(); state.renderSigs.settings = sigs.settings; }
  if (changed("about")) { renderAbout(); state.renderSigs.about = sigs.about; }
  if (changed("network")) { renderNetwork(); state.renderSigs.network = sigs.network; }
  if (changed("topStrip")) { renderTopStrip(); state.renderSigs.topStrip = sigs.topStrip; }
  if (changed("update")) { renderUpdateBanner(); state.renderSigs.update = sigs.update; }
  refreshCountdowns();
  syncBusyDom();
}

function switchView(view, opts = {}) {
  const from = state.view;
  state.view = view;
  document.querySelectorAll("#sidebar .nav-item").forEach((b) => {
    const netChild = Boolean(b.dataset.networkView);
    const active = netChild ? (view === "network" && b.dataset.networkView === state.networkView) : b.dataset.view === view;
    b.classList.toggle("active", active);
  });
  document.querySelectorAll(".view").forEach((v) => v.classList.toggle("active", v.id === "view-" + view));
  updateShellVisibility();
  if (view === "network") renderNetwork();
  if (from === view) return;
  const section = document.getElementById("view-" + view);
  const enter = opts.enter || (from === "provider" ? "left" : "up");
  if (enter === "left") playMotion(section, "anim-enter-left");
  else if (enter === "right") playMotion(section, "anim-enter-right");
  else playMotion(section, "anim-enter-up");
  if (view === "dashboard") playMotion($("kpi-grid"), "anim-enter-up", { stagger: true });
  if (view === "providers") playMotion($("provider-grid"), "anim-enter-up", { stagger: true });
  if (from === "provider") playMotion($("sidebar"), "anim-sidebar");
}

async function refresh(opts = {}) {
  const seq = ++state.refreshSeq;
  try {
    const prevErrors = (state.data?.logs || []).filter((l) => l.level === "error" || l.failed).length;
    const data = await call("get-state", undefined, { quiet: opts.quiet === true });
    // A later refresh was started while this one was in flight. Dropping the
    // older reply prevents a stale snapshot from resurrecting deleted rows or
    // showing an old provider list.
    if (seq !== state.refreshSeq) return false;
    state.data = data;
    state.lang = "en";
    state.theme = state.data.theme || "system";
    const nowErrors = (state.data.logs || []).filter((l) => l.level === "error" || l.failed).length;
    if (nowErrors > prevErrors) state.lastErrorCount += nowErrors - prevErrors;
    renderAll();
    return true;
  } catch (e) {
    if (seq === state.refreshSeq) console.error(e);
    return false;
  }
}

function bindShell() {
  document.querySelectorAll("#sidebar .nav-item").forEach((b) => {
    if (b.dataset.navToggle || b.dataset.networkView) return;
    b.addEventListener("click", () => switchView(b.dataset.view));
  });
  bindProviderEvents();
  bindNetworkEvents();
  updateShellVisibility();
  $("toggle-quick-connect").onclick = () => { state.quickConnect = !state.quickConnect; renderDashboard(); };
  $("modal-close").onclick = closeModal;
  $("modal-backdrop").addEventListener("click", (e) => { if (e.target.id === "modal-backdrop") closeModal(); });
  $("log-search").addEventListener("input", (e) => { state.logSearch = e.target.value.trim().toLowerCase(); renderLogs(); });
  $("log-level").addEventListener("change", (e) => { state.logLevel = e.target.value; renderLogs(); });
  $("log-provider").addEventListener("change", (e) => { state.logProvider = e.target.value; renderLogs(); });
  $("log-pause").onclick = () => { state.logPaused = !state.logPaused; applyPreferences(true); };
  $("log-export").onclick = async () => {
    const blob = new Blob([JSON.stringify(state.data?.logs || [], null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "freegate-logs.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  $("log-clear").onclick = async () => {
    await runGuarded("log-clear", async () => { await call("clear-logs"); });
  };

  let refreshTimer = null;
  const scheduleRefresh = () => {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
      refresh({ quiet: true });
      refreshCountdowns();
    }, 150);
  };
  setInterval(() => { if (!document.hidden) scheduleRefresh(); }, 2500);
  const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
  // Apply preference changes from another tab/refresh.
  window.addEventListener("storage", scheduleRefresh);
}

bindShell();
refresh();

/* ==========================================================================
   Proxy Network views, top status strip and multi-source IP pills
   ========================================================================== */
const NETWORK_TABS = [
  ["overview", "network.tab.overview", "Overview"],
  ["psiphon", "network.tab.psiphon", "Psiphon"],
  ["relays", "network.tab.relays", "Relays"],
  ["proxies", "network.tab.proxies", "Proxies"],
];
const NET_EXIT_ICON = { direct: "route", psiphon: "shield", relay: "external", proxy: "browser" };

function netSnapshot() {
  return state.data?.network || null;
}

function exitKeyOf(exit) {
  if (exit.type === "relay" || exit.type === "proxy") return `${exit.type}:${exit.id}`;
  return exit.id || exit.type;
}

function preferredExitLabel(net) {
  const preferred = net?.preferredExit || "direct";
  if (preferred === "direct") return L("network.exit.direct", "Direct connection");
  if (preferred === "psiphon") return L("network.tab.psiphon", "Psiphon");
  const found = (net?.exits || []).find((e) => exitKeyOf(e) === preferred);
  return found ? found.name || preferred : preferred;
}

function renderTopStrip() {
  const el = $("top-strip");
  const d = state.data;
  if (!el || !d) return;
  const running = state.serverRunning !== false;
  const providers = d.providers || [];
  const active = providers.find((p) => p.active) || providers.find((p) => !p.disabled);
  const net = d.network || {};
  el.innerHTML = `
    <div class="top-strip-left">
      <span class="strip-status"><span class="pulse-dot${running ? "" : " stopped"}"></span>${esc(L(running ? "server.running" : "server.stopped", running ? "Running" : "Stopped"))}</span>
      <span class="mono muted small-text" dir="ltr">:${esc(String(d.port || ""))}</span>
      <span class="strip-sep"></span>
      <button class="btn small ghost" data-strip-srv="start" ${running ? "disabled" : ""} type="button">${esc(L("server.start", "Start"))}</button>
      <button class="btn small ghost" data-strip-srv="stop" ${running ? "" : "disabled"} type="button">${esc(L("server.stop", "Stop"))}</button>
      <button class="btn small ghost" data-strip-srv="restart" type="button">${esc(L("server.restart", "Restart"))}</button>
    </div>
    <div class="top-strip-right">
      ${active ? `<span class="strip-chip"><span class="dot"></span>${esc(active.label)}${active.active ? ` · ${esc(L("providers.default", "Default"))}` : ""}</span>` : ""}
      <span class="strip-chip">${esc(L("network.exit.label", "Exit"))}: ${esc(preferredExitLabel(net))}</span>
    </div>`;
}

async function stripServerControl(action) {
  const key = actionKey("server", action);
  if (state.busy.has(key)) return;
  setBusy(key, true);
  try {
    await call("server-control", { action });
    state.serverRunning = action !== "stop";
    applyPreferences();
    toast(`${L("server.local", "Local server")}: ${L(state.serverRunning ? "server.running" : "server.stopped", state.serverRunning ? "Running" : "Stopped")}`);
  } catch (err) {
    toastError(err);
  } finally {
    setBusy(key, false);
  }
}

function setNetworkView(view) {
  const tab = NETWORK_TABS.some(([id]) => id === view) ? view : "overview";
  state.networkView = tab;
  if (state.view !== "network") {
    switchView("network");
  } else {
    renderNetwork();
    playMotion($("network-content"), "anim-enter-up");
  }
  document.querySelectorAll("#sidebar .nav-item").forEach((b) => {
    const child = b.dataset.networkView;
    if (child) b.classList.toggle("active", tab === child);
  });
}

async function networkAction(op, payload = {}, { key = "", quiet = false } = {}) {
  const run = async () => {
    const result = await call("network-action", { op, ...payload });
    const snapshot = result && result.network ? result.network : result;
    if (snapshot && Array.isArray(snapshot.exits)) {
      state.data.network = snapshot;
      state.renderSigs.network = "";
    }
    if (state.view === "network") renderNetwork();
    renderTopStrip();
    return result;
  };
  if (!key) return run();
  let out;
  await runGuarded(key, async () => { out = await run(); });
  return out;
}

function netExitCardHtml(e, preferred) {
  const key = exitKeyOf(e);
  const used = preferred === key;
  const test = e.test;
  const enabled = e.enabled !== false;
  const ready = enabled && e.ready !== false;
  const testText = test
    ? (test.ok ? `• ${esc(test.ip || "")} · ${test.ms != null ? test.ms + " ms" : ""}` : `• ${esc(test.error || L("network.test.failed", "Test failed"))}`)
    : `• ${esc(L("network.test.untested", "Not tested"))}`;
  const statusText = e.type === "direct" ? L("network.exit.direct", "Direct connection")
    : e.type === "psiphon" ? (e.connected ? L("network.psiphon.connected").replace("{count}", e.connected) : L("network.status.notRunning", "Not running"))
      : e.endpoint || "";
  const cfgView = e.type === "relay" ? "relays" : e.type === "proxy" ? "proxies" : e.type === "psiphon" ? "psiphon" : "";
  const extraBadge = e.region ? ` <span class="type-tag" dir="ltr">${esc(e.region)}</span>` : "";
  const actions = [];
  if (!used) {
    actions.push(ready
      ? `<button class="btn small" data-net-action="set-preferred" data-exit="${esc(key)}" type="button">${esc(L("network.exit.use", "Use this exit"))}</button>`
      : `<button class="btn small" disabled type="button" title="${esc(L("network.exit.notReady", "Enable or configure this exit first"))}">${esc(L("network.exit.use", "Use this exit"))}</button>`);
  }
  actions.push(`<button class="btn small ghost" data-net-test="${esc(key)}" type="button">${esc(L("network.test.title", "Test"))}</button>`);
  if (cfgView && e.type !== "direct") {
    actions.push(`<button class="btn small ghost" data-net-goto="${cfgView}" type="button">${esc(L("network.exit.configure", "Configure"))}</button>`);
  }
  if (e.type === "relay" || e.type === "proxy") {
    actions.push(`<button class="btn small ghost" data-net-action="${e.type}-toggle" data-id="${esc(e.id)}" data-enabled="${enabled ? "1" : ""}" type="button">${esc(enabled ? L("api.disable", "Disable") : L("api.enable", "Enable"))}</button>`);
    actions.push(`<button class="btn small ghost danger" data-net-action="${e.type}-remove" data-id="${esc(e.id)}" type="button">${esc(L("api.delete", "Delete"))}</button>`);
  }
  return `<div class="net-exit ${used ? "is-used" : ""} ${ready ? "" : "is-off"}">
    <div class="net-exit-icon">${uiIcon(NET_EXIT_ICON[e.type] || "route")}</div>
    <div class="net-exit-info">
      <div class="net-exit-name">${esc(e.name || e.id)} <span class="type-tag">${esc(e.type)}</span>${extraBadge}${enabled ? "" : ` <span class="pill">${esc(L("state.disabled", "Disabled"))}</span>`}${used ? ` <span class="pill ok">${esc(L("network.exit.inUse", "IN USE"))}</span>` : ""}</div>
      <div class="net-exit-meta"><span class="mono" dir="ltr">${esc(statusText)}</span><span>${testText}</span></div>
    </div>
    <div class="net-exit-actions">${actions.join("")}</div>
  </div>`;
}

function networkOverviewHtml(net) {
  const ps = net.psiphon || {};
  const preferred = net.preferredExit || "direct";
  const opts = [
    `<option value="direct" ${preferred === "direct" ? "selected" : ""}>${esc(L("network.exit.direct", "Direct connection"))}</option>`,
    `<option value="psiphon" ${preferred === "psiphon" ? "selected" : ""}>${esc(L("network.tab.psiphon", "Psiphon"))}${ps.connected ? ` (${ps.connected})` : ""}</option>`,
    ...(net.relays || []).map((r) => `<option value="relay:${esc(r.id)}" ${preferred === "relay:" + r.id ? "selected" : ""}>${esc(L("network.tab.relays", "Relays"))} · ${esc(r.name)}</option>`),
    ...(net.proxies || []).map((p) => `<option value="proxy:${esc(p.id)}" ${preferred === "proxy:" + p.id ? "selected" : ""}>${esc(L("network.tab.proxies", "Proxies"))} · ${esc(p.name)}</option>`),
  ].join("");
  const policy = net.policy || {};
  return `
    <div class="card">
      <div class="card-head">
        <div><h2>${esc(L("network.overview.preferredTitle", "Preferred exit"))}</h2><p class="muted small-text">${esc(L("network.overview.preferredHint", "The default exit route for consumers that use the Proxy Network."))}</p></div>
      </div>
      <div class="net-form-row">
        <label class="form-field" style="flex:1 1 260px">
          <span>${esc(L("network.overview.preferredLabel", "Default route"))}</span>
          <select id="net-preferred">${opts}</select>
        </label>
        <button class="btn primary small" data-net-action="apply-preferred" type="button">${esc(L("common.save", "Save"))}</button>
      </div>
      <details class="net-policy" style="margin-top:12px">
        <summary class="eyebrow" style="cursor:pointer">${esc(L("network.overview.advanced", "Advanced routing policy"))}</summary>
        <div class="net-form-row">
          <label class="form-field"><span>${esc(L("network.overview.order", "Fallback order"))}</span><input id="net-policy-order" type="text" dir="ltr" value="${esc((policy.order || []).join(", "))}" placeholder="psiphon, relays, proxies, direct"></label>
          <label class="form-field"><span>${esc(L("network.overview.healthTimeout", "Health timeout (ms)"))}</span><input id="net-policy-timeout" type="number" min="2000" max="60000" value="${Number(policy.healthTimeoutMs) || 10000}"></label>
          <label class="row small-text checkbox-row" style="align-self:center"><input id="net-policy-retry" type="checkbox" ${policy.retryOnBurn !== false ? "checked" : ""}> ${esc(L("network.overview.retryOnBurn", "Retry another exit after a burned or rate-limited IP"))}</label>
          <button class="btn small" data-net-action="apply-policy" type="button">${esc(L("common.save", "Save"))}</button>
        </div>
      </details>
    </div>

    <div class="card">
      <div class="card-head">
        <div><h2>${esc(L("network.overview.exitsTitle", "Unified exits"))}</h2><p class="muted small-text">${esc(L("network.overview.exitsHint", "Every configured exit route in one place."))}</p></div>
        <div class="row">
          <button class="btn small" data-net-goto="proxies" type="button">${esc(L("network.overview.addRoute", "+ Add route"))}</button>
          <button class="btn small" data-net-goto="relays" type="button">${esc(L("network.overview.addRelay", "+ Add relay"))}</button>
          <button class="btn small" data-net-goto="psiphon" type="button">${esc(L("network.overview.setupPsiphon", "Psiphon setup"))}</button>
        </div>
      </div>
      <div class="net-exits">${(net.exits || []).map((e) => netExitCardHtml(e, preferred)).join("")}</div>
    </div>`;
}

function psiphonLatencyTone(ms) {
  const v = Number(ms);
  if (!Number.isFinite(v)) return "mid";
  if (v <= 300) return "fast";
  if (v <= 700) return "mid";
  return "slow";
}

function networkPsiphonHtml(net) {
  const ps = net.psiphon || {};
  const regions = ps.regions || [];
  const tunnels = ps.tunnels || [];
  const connected = Number(ps.connected || 0);
  const busy = tunnels.some((t) => t.status === "connecting" || t.status === "verifying");
  const selectedCount = (ps.selectedRegions || []).length;
  const statusText = connected > 0
    ? L("network.psiphon.connected").replace("{count}", String(connected))
    : busy ? L("network.psiphon.connecting", "Connecting") : L("network.status.notRunning", "Not running");
  const statusTone = connected > 0 ? "ok" : busy ? "info" : "";
  const connectDisabled = busy || (!selectedCount && !ps.autoPool);
  const disconnectDisabled = tunnels.length === 0;
  const binaryWarn = ps.binaryInstalled ? "" : `<div class="net-warn" style="margin-bottom:12px">
      ${esc(L("network.psiphon.binaryMissing", "The Psiphon client binary is not installed. Install it from Prerequisites to enable Psiphon tunnels."))}
      <div class="row" style="margin-top:8px">
        <button class="btn small primary" data-net-goto="prerequisites" type="button">${esc(L("network.psiphon.openPrereq", "Open Prerequisites"))}</button>
        <button class="btn small ghost copy-btn" data-copy-command="${esc(ps.downloadUrl || "")}" type="button">${uiIcon("copy")}<span>${esc(L("prereq.copyCommand", "Copy command"))}</span></button>
      </div>
    </div>`;
  const regionChips = regions.map((r) => {
    const st = r.status || "idle";
    const stateClass = st === "verified" ? "online" : st === "verifying" ? "verifying" : st === "connecting" ? "connecting" : st === "failed" ? "failed" : "";
    const stateText = st === "verified"
      ? (r.latencyMs ? String(r.latencyMs) + " ms" : L("network.psiphon.verifiedShort", "verified"))
      : st === "connecting" ? L("network.psiphon.connecting", "Connecting")
        : st === "verifying" ? L("network.psiphon.verifying", "Verifying")
          : st === "failed" ? L("network.psiphon.failedShort", "Error")
            : r.name;
    const title = `${r.name}${r.exitIp ? " · " + r.exitIp : ""}${r.actualCountry ? " (" + r.actualCountry + ")" : ""}${r.latencyMs ? " · " + r.latencyMs + " ms" : ""}${r.error ? " · " + r.error : ""}`;
    return `<button type="button" class="region-chip ${r.selected ? "selected" : ""} ${stateClass}" data-net-region="${esc(r.code)}" title="${esc(title)}">
      <span><span class="rc-dot"></span> ${esc(r.code)}</span><span class="muted">${esc(stateText)}</span>
      <span class="rc-mark">${r.selected ? "✓" : ""}</span>
    </button>`;
  }).join("");
  const tunnelRows = tunnels.map((t) => {
    const meta = regions.find((r) => r.code === t.region) || {};
    const st = t.status;
    const tone = st === "verified" ? "ok" : st === "failed" ? "bad" : "info";
    const stLabel = st === "verified" ? L("network.psiphon.verified", "Verified")
      : st === "failed" ? L("network.psiphon.failed", "Failed")
        : st === "verifying" ? L("network.psiphon.verifying", "Verifying")
          : st === "connecting" ? L("network.psiphon.connecting", "Connecting")
            : st;
    const latTone = psiphonLatencyTone(t.latencyMs);
    return `<div class="net-exit">
      <div class="net-exit-icon">${uiIcon("shield")}</div>
      <div class="net-exit-info">
        <div class="net-exit-name">${esc(t.region)} <span class="muted" style="font-weight:500">${esc(meta.name || "")}</span>
          <span class="pill ${tone}"><span class="dot"></span><span class="pill-text">${esc(stLabel)}</span></span>
          ${t.mismatch ? `<span class="pill warn">${esc(L("network.psiphon.mismatch", "Exit"))}: ${esc(t.actualCountry || "?")}</span>` : ""}
          ${t.cooling ? `<span class="pill warn">${esc(L("network.psiphon.cooling", "cooling"))}</span>` : ""}
        </div>
        <div class="net-exit-meta">
          <span class="mono" dir="ltr">${esc(t.socksUrl)}</span>
          ${t.exitIp ? `<span class="prereq-chip mono" dir="ltr">${esc(t.exitIp)}</span>` : ""}
          ${t.actualCountry ? `<span class="prereq-chip">${esc(L("network.psiphon.country", "Country"))}: ${esc(t.actualCountry)}</span>` : ""}
          ${t.latencyMs != null ? `<span class="lat-text-${latTone} mono" dir="ltr">${esc(String(t.latencyMs))} ms</span>` : ""}
          ${t.lastError ? `<span class="muted">${esc(t.lastError)}</span>` : ""}
        </div>
      </div>
      <div class="net-exit-actions">
        <button class="btn small" data-net-verify-region="${esc(t.region)}" type="button">${esc(L("network.psiphon.test", "Test"))}</button>
        <button class="btn small ghost" data-net-action="psiphon-disconnect-one" data-region="${esc(t.region)}" type="button">${esc(L("network.psiphon.disconnectOne", "Disconnect"))}</button>
      </div>
    </div>`;
  }).join("");
  return `
    ${binaryWarn}
    <div class="card">
      <div class="card-head">
        <div><h2>${esc(L("network.psiphon.title", "Psiphon multi-region tunnels"))}</h2><p class="muted small-text">${esc(L("network.psiphon.hint", "Isolated gateway-only tunnels; each region runs its own local SOCKS5 port and never changes system proxy settings."))}</p></div>
        <span class="pill ${statusTone}"><span class="dot"></span><span class="pill-text">${esc(statusText)}</span></span>
      </div>
      <div class="row" style="margin-bottom:12px">
        <button class="btn primary small" data-net-action="psiphon-connect" type="button" ${connectDisabled ? "disabled" : ""}>${esc(L("network.psiphon.connect", "Connect"))}</button>
        <button class="btn small" data-net-action="psiphon-disconnect" type="button" ${disconnectDisabled ? "disabled" : ""}>${esc(L("network.psiphon.disconnect", "Disconnect"))}</button>
        <button class="btn small ghost" data-net-action="psiphon-update-servers" type="button">${esc(L("network.psiphon.updateServers", "Update servers"))}</button>
        <span class="muted small-text">${esc(L("network.psiphon.selected", "Selected"))}: <strong class="mono" dir="ltr">${selectedCount}</strong></span>
        <span class="spacer"></span>
        <button class="btn small ghost" data-net-region-all="1" type="button">${esc(L("network.psiphon.selectAll", "Select all"))}</button>
        <button class="btn small ghost" data-net-region-all="0" type="button">${esc(L("network.psiphon.deselectAll", "Deselect all"))}</button>
      </div>
      <div class="net-section-title">${esc(L("network.psiphon.regions", "Regions"))}</div>
      <div class="region-grid">${regionChips}</div>
    </div>

    <div class="card">
      <div class="card-head"><div><h2>${esc(L("network.psiphon.rotationTitle", "Rotation mode"))}</h2></div></div>
      <div class="net-mode-cards">
        <button type="button" class="net-mode-card ${ps.rotation !== "sticky" ? "active" : ""}" data-net-action="psiphon-rotation" data-value="round-robin">
          <span class="mode-radio ${ps.rotation !== "sticky" ? "on" : ""}"></span>
          <span class="mode-text"><strong>${esc(L("network.psiphon.rotation.takeTurns", "Take turns"))}</strong>
          <span>${esc(L("network.psiphon.rotation.takeTurnsHint", "Each request or generator attempt rotates to the next connected region."))}</span></span>
        </button>
        <button type="button" class="net-mode-card ${ps.rotation === "sticky" ? "active" : ""}" data-net-action="psiphon-rotation" data-value="sticky">
          <span class="mode-radio ${ps.rotation === "sticky" ? "on" : ""}"></span>
          <span class="mode-text"><strong>${esc(L("network.psiphon.rotation.sticky", "Stay on one region"))}</strong>
          <span>${esc(L("network.psiphon.rotation.stickyHint", "Sticky session until switched or the region fails."))}</span></span>
        </button>
      </div>
    </div>

    <div class="card">
      <div class="net-subpanel">
        <div class="row" style="justify-content:space-between">
          <div><strong>${esc(L("network.psiphon.autoPoolTitle", "Smart Auto-Pool"))}</strong><div class="net-note">${esc(L("network.psiphon.autoPoolHint", "Walk shuffled regions, keep lowest-latency active exits plus a warm standby bench, and skip burned or failing subnets."))}</div></div>
          <span class="pill ${ps.autoPool ? "ok" : ""}"><span class="dot"></span><span class="pill-text">${esc(ps.autoPool ? L("network.psiphon.on", "On") : L("network.psiphon.off", "Off"))}</span></span>
        </div>
        <div class="row" style="margin-top:10px;gap:16px">
          <label class="row small-text" style="gap:8px"><input id="net-psiphon-autopool" type="checkbox" ${ps.autoPool ? "checked" : ""} data-net-autopool="1"> ${esc(L("network.psiphon.waveMode", "Wave mode (shuffled region walk)"))}</label>
          <label class="row small-text" style="gap:6px"><span>${esc(L("network.psiphon.standbyBench", "Standby bench"))}</span><input id="net-psiphon-pool-size" type="number" min="1" max="12" style="width:72px" value="${Number(ps.poolSize) || 4}" data-net-pool-size="1"></label>
        </div>
      </div>
    </div>

    <div class="card">
      <div class="card-head">
        <div><h2>${esc(L("network.psiphon.tunnels", "Live tunnels"))}</h2><p class="muted small-text">${esc(L("network.psiphon.tunnelsHint", "A region becomes an exit only after a live SOCKS5 probe confirms its real exit IP."))}</p></div>
        <button class="btn small" data-net-action="psiphon-verify-all" data-busy-key="net-verify-all" type="button" ${tunnels.length ? "" : "disabled"}>${esc(L("network.psiphon.testAll", "Test all"))}</button>
      </div>
      ${tunnelRows ? `<div class="net-exits">${tunnelRows}</div>` : `<div class="empty-state">${esc(L("network.psiphon.noTunnels", "No active tunnels. Select regions and press Connect."))}</div>`}
    </div>`;
}

function networkRelaysHtml(net) {
  const relays = net.relays || [];
  const preferred = net.preferredExit || "direct";
  const relayRows = relays.map((r) => netExitCardHtml({ ...r, type: "relay", name: r.name, endpoint: r.url }, preferred)).join("");
  return `
    <div class="card">
      <div class="card-head">
        <div><h2>${esc(L("relays.deployTitle", "Deploy a Relay"))}</h2><p class="muted small-text">${esc(L("relays.deployHint", "Deploy the bundled relay to Vercel, one project per region, with your API token. Relays forward HTTP and streaming requests; browser traffic is routed through the relay with request interception."))}</p></div>
        <div class="row">
          <button class="btn primary" data-relay-modal-open="1" type="button">${esc(L("relays.deployVercel", "Deploy Vercel Relay"))}</button>
        </div>
      </div>
      <p class="net-note">${esc(L("relays.otherPlatforms", "Cloudflare Workers, Netlify and Deno Deploy adapters can plug into the same relay contract."))}</p>
    </div>

    <div class="card">
      <div class="card-head">
        <div><h2>${esc(L("network.relays.manualTitle", "Add an existing relay"))}</h2><p class="muted small-text">${esc(L("network.relays.manualHint", "Use any already-deployed relay URL with its access token."))}</p></div>
      </div>
      <div class="net-form-row">
        <label class="form-field"><span>${esc(L("network.relays.name", "Name"))}</span><input id="net-relay-name" type="text" placeholder="My relay" autocomplete="off"></label>
        <label class="form-field" style="flex:2 1 240px"><span>${esc(L("network.relays.url", "Relay URL"))}</span><input id="net-relay-url" type="text" dir="ltr" placeholder="https://my-relay.vercel.app/api/relay" autocomplete="off" spellcheck="false"></label>
        <label class="form-field"><span>${esc(L("network.relays.accessToken", "Access token"))}</span><input id="net-relay-access" type="password" class="mono" dir="ltr" autocomplete="new-password" data-lpignore="true" name="freegate_relay_token"></label>
        <button class="btn small" data-net-action="add-relay" type="button">${esc(L("network.overview.addRelay", "+ Add relay"))}</button>
      </div>
    </div>

    <div class="card">
      <div class="card-head">
        <div><h2>${esc(L("network.relays.listTitle", "Relays"))}</h2><p class="muted small-text">${esc(L("network.relays.capabilityNote", "Relay exits forward HTTP requests and stream responses for API calls and the browser generator. WebSocket upgrades stay direct."))}</p></div>
      </div>
      ${relayRows || `<div class="empty-state">${esc(L("network.relays.empty", "No relays configured yet."))}</div>`}
    </div>`;
}

function networkProxiesHtml(net) {
  const proxies = net.proxies || [];
  const preferred = net.preferredExit || "direct";
  const rows = proxies.map((p) => netExitCardHtml({ ...p, type: "proxy", name: p.name, endpoint: p.url }, preferred)).join("");
  return `
    <div class="card">
      <div class="card-head">
        <div><h2>${esc(L("network.proxies.addTitle", "Add a custom proxy"))}</h2><p class="muted small-text">${esc(L("network.proxies.addHint", "HTTP, HTTPS or SOCKS5 proxy URLs (credentials not supported in the URL)."))}</p></div>
      </div>
      <div class="net-form-row">
        <label class="form-field"><span>${esc(L("network.proxies.name", "Name"))}</span><input id="net-proxy-name" type="text" placeholder="My proxy"></label>
        <label class="form-field" style="flex:2 1 260px"><span>${esc(L("network.proxies.url", "Proxy URL"))}</span><input id="net-proxy-url" type="text" dir="ltr" placeholder="http://host:port or socks5://host:port"></label>
        <button class="btn small" data-net-action="add-proxy" type="button">${esc(L("network.proxies.add", "+ Add proxy"))}</button>
      </div>
    </div>
    <div class="card">
      <div class="card-head"><div><h2>${esc(L("network.proxies.listTitle", "Custom proxies"))}</h2></div></div>
      ${rows || `<div class="empty-state">${esc(L("network.proxies.empty", "No custom proxies configured yet."))}</div>`}
    </div>`;
}

function renderNetwork() {
  const tabsEl = $("network-tabs");
  const content = $("network-content");
  if (!tabsEl || !content) return;
  const net = netSnapshot();
  if (!net) return;
  const ps = net.psiphon || {};
  const counts = {
    overview: (net.exits || []).length,
    psiphon: ps.connected || 0,
    relays: (net.relays || []).length,
    proxies: (net.proxies || []).length,
  };
  tabsEl.innerHTML = "";
  tabsEl.style.display = "none";
  const view = state.networkView || "overview";
  const draft = captureQwenFormDraft(content);
  content.innerHTML = view === "psiphon" ? networkPsiphonHtml(net)
    : view === "relays" ? networkRelaysHtml(net)
      : view === "proxies" ? networkProxiesHtml(net)
        : networkOverviewHtml(net);
  applyQwenFormDraft(content, draft);
  syncBusyDom();
}

function ipSourceCounts() {
  const net = state.data?.network || {};
  const ps = net.psiphon || {};
  return {
    direct: 1,
    psiphon: Number(ps.connected || 0),
    relays: (net.relays || []).filter((r) => r.enabled !== false && r.tokenSet !== false).length,
    proxies: (net.proxies || []).filter((p) => p.enabled !== false).length,
  };
}

function ipSourcePillsHtml(mode) {
  const counts = ipSourceCounts();
  const selected = Array.isArray(state.qwenIpSources?.[mode]) ? state.qwenIpSources[mode] : [];
  const off = L("qwenwork.ips.off", "off");
  const active = L("qwenwork.ips.active", "active");
  const ready = L("qwenwork.ips.ready", "ready");
  const pills = [
    ["direct", L("qwenwork.ips.direct", "Direct IP"), "", true],
    ["psiphon", L("qwenwork.ips.psiphon", "Psiphon"), counts.psiphon ? `${counts.psiphon} ${active}` : off, true],
    ["relays", L("qwenwork.ips.relays", "Vercel Relays"), counts.relays ? `${counts.relays} ${ready}` : "0", true],
    ["proxies", L("qwenwork.ips.proxies", "Custom Proxies"), String(counts.proxies), true],
  ];
  return `<div class="ip-pills" data-ip-pills="${mode}">${pills.map(([id, label, countText]) => {
    const on = selected.includes(id);
    const available = id === "direct" || counts[id] > 0;
    return `<button type="button" class="ip-pill ${on ? "active" : ""} ${available ? "" : "muted"}" data-ip-source="${mode}:${id}" title="${esc(available ? label : label + " — " + L("qwenwork.ips.configureHint", "configure in Proxy Network"))}"><span class="ip-dot"></span>${esc(label)}${countText ? ` <span class="ip-count" dir="ltr">(${esc(countText)})</span>` : ""}</button>`;
  }).join("")}</div>`;
}

async function handleNetworkClick(target) {
  const tab = target.closest("[data-network-tab]");
  if (tab) { setNetworkView(tab.dataset.networkTab); return true; }
  const goto = target.closest("[data-net-goto]");
  if (goto) { switchView(goto.dataset.netGoto); return true; }
  const regionBtn = target.closest("[data-net-region]");
  if (regionBtn) {
    const net = netSnapshot(); const ps = net?.psiphon || {};
    const selected = new Set(ps.selectedRegions || []);
    const code = regionBtn.dataset.netRegion;
    if (selected.has(code)) selected.delete(code); else selected.add(code);
    await networkAction("psiphon-options", { options: { selectedRegions: [...selected] } }, { key: "net-region-" + code });
    return true;
  }
  const regionAll = target.closest("[data-net-region-all]");
  if (regionAll) {
    const net = netSnapshot(); const ps = net?.psiphon || {};
    const all = regionAll.dataset.netRegionAll === "1";
    const list = all ? (ps.regions || []).map((r) => r.code) : [];
    await networkAction("psiphon-options", { options: { selectedRegions: list } }, { key: "net-region-all" });
    return true;
  }
  const verifyRegionBtn = target.closest("[data-net-verify-region]");
  if (verifyRegionBtn) {
    const region = verifyRegionBtn.dataset.netVerifyRegion;
    await runGuarded("net-verify-" + region, async () => {
      await networkAction("psiphon-verify", { region });
      toast(`${region} ${L("network.psiphon.testDone", "tunnel verified")}`, "success");
    });
    return true;
  }
  const test = target.closest("[data-net-test]");
  if (test) {
    const id = test.dataset.netTest;
    await runGuarded("net-test-" + id, async () => {
      await networkAction("test-exit", { id });
      toast(L("network.test.done", "Exit test finished"), "success");
    });
    return true;
  }
  const action = target.closest("[data-net-action]");
  if (!action) return false;
  const op = action.dataset.netAction;
  if (op === "apply-preferred") {
    const value = $("net-preferred")?.value || "direct";
    await runGuarded("net-preferred", async () => { await networkAction("set-preferred", { exit: value }); toast(L("network.overview.preferredSaved", "Preferred exit saved")); });
    return true;
  }
  if (op === "apply-policy") {
    const order = String($("net-policy-order")?.value || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
    const retryOnBurn = Boolean($("net-policy-retry")?.checked);
    const healthTimeoutMs = Number($("net-policy-timeout")?.value || 10000);
    await runGuarded("net-policy", async () => { await networkAction("set-policy", { policy: { order, retryOnBurn, healthTimeoutMs } }); toast(L("network.overview.policySaved", "Routing policy saved")); });
    return true;
  }
  if (op === "set-preferred") {
    await runGuarded("net-preferred", async () => { await networkAction("set-preferred", { exit: action.dataset.exit || "direct" }); });
    return true;
  }
  if (op === "psiphon-connect") {
    await runGuarded("net-psiphon-connect", async () => { await networkAction("psiphon-connect", {}); });
    return true;
  }
  if (op === "psiphon-disconnect") {
    await runGuarded("net-psiphon-disconnect", async () => { await networkAction("psiphon-disconnect", {}); });
    return true;
  }
  if (op === "psiphon-disconnect-one") {
    await runGuarded("net-psiphon-one", async () => { await networkAction("psiphon-disconnect", { region: action.dataset.region }); });
    return true;
  }
  if (op === "psiphon-update-servers") {
    await runGuarded("net-psiphon-update", async () => { await networkAction("psiphon-update-servers", {}); toast(L("network.psiphon.serversUpdated", "Server list refresh queued")); });
    return true;
  }
  if (op === "psiphon-verify-all") {
    await runGuarded("net-verify-all", async () => {
      await networkAction("psiphon-verify-all", {});
      toast(L("network.psiphon.testAllDone", "Tunnel verification finished"));
    });
    return true;
  }
  if (op === "psiphon-rotation") {
    await networkAction("psiphon-options", { options: { rotation: action.dataset.value } }, { key: "net-rotation" });
    return true;
  }
  if (op === "quick-add-proxy") {
    const url = $("net-quick-proxy-url")?.value.trim(); const name = $("net-quick-proxy-name")?.value.trim();
    if (!url) { toast(L("network.proxies.urlRequired", "Enter a proxy URL"), "error"); return true; }
    await runGuarded("net-quick-proxy", async () => { await networkAction("proxy-add", { url, name }); toast(L("network.proxies.added", "Proxy added")); });
    return true;
  }
  if (op === "add-proxy") {
    const url = $("net-proxy-url")?.value.trim(); const name = $("net-proxy-name")?.value.trim();
    if (!url) { toast(L("network.proxies.urlRequired", "Enter a proxy URL"), "error"); return true; }
    await runGuarded("net-add-proxy", async () => { await networkAction("proxy-add", { url, name }); toast(L("network.proxies.added", "Proxy added")); });
    return true;
  }
  if (op === "add-relay") {
    const url = $("net-relay-url")?.value.trim(); const token = $("net-relay-access")?.value.trim(); const name = $("net-relay-name")?.value.trim();
    if (!url || !token) { toast(L("network.relays.urlTokenRequired", "Relay URL and access token are required"), "error"); return true; }
    await runGuarded("net-add-relay", async () => { await networkAction("relay-add", { url, token, name }); toast(L("network.relays.added", "Relay added")); });
    return true;
  }
  if (op === "deploy-relay") {
    const token = $("net-relay-token")?.value.trim();
    if (!token) { toast(L("network.relays.tokenRequired", "Enter your Vercel API token"), "error"); return true; }
    const platform = $("net-relay-platform")?.value || "vercel";
    const name = $("net-relay-project")?.value.trim() || "";
    state.netUi = { ...(state.netUi || {}), deploying: true, deployLog: [L("network.relays.deploying", "Deploying...")] };
    renderNetwork();
    try {
      const result = await call("network-action", { op: "relay-deploy", platform, token, name }, );
      const snapshot = result && result.network ? result.network : result;
      if (snapshot && Array.isArray(snapshot.exits)) { state.data.network = snapshot; state.renderSigs.network = ""; }
      state.netUi = { deploying: false, deployLog: [L("network.relays.deployed", "Relay deployed and registered")] };
      toast(L("network.relays.deployed", "Relay deployed and registered"), "success");
    } catch (err) {
      state.netUi = { deploying: false, deployLog: [String(err?.message || err)] };
      toastError(err);
    }
    if (state.view === "network") renderNetwork();
    renderTopStrip();
    return true;
  }
  if (op === "relay-toggle" || op === "proxy-toggle") {
    const enabled = !action.dataset.enabled;
    await networkAction(op, { id: action.dataset.id, enabled }, { key: "net-toggle-" + action.dataset.id });
    return true;
  }
  if (op === "relay-remove" || op === "proxy-remove") {
    await runGuarded("net-remove-" + action.dataset.id, async () => { await networkAction(op, { id: action.dataset.id }); toast(L("common.done", "Done")); });
    return true;
  }
  return false;
}

function bindNetworkEvents() {
  document.addEventListener("click", async (e) => {
    const target = e.target;
    if (!(target instanceof Element)) return;
    if (target.closest("#network-tabs, #network-content")) {
      const handled = await handleNetworkClick(target).catch((err) => { toastError(err); return true; });
      if (handled) return;
    }
    const strip = target.closest("[data-strip-srv]");
    if (strip) { await stripServerControl(strip.dataset.stripSrv); return; }
    const treeToggle = target.closest("[data-nav-toggle='network']");
    if (treeToggle) {
      state.networkTreeOpen = !state.networkTreeOpen;
      const tree = $("nav-network-tree");
      if (tree) tree.classList.toggle("hidden", !state.networkTreeOpen);
      treeToggle.setAttribute("aria-expanded", state.networkTreeOpen ? "true" : "false");
      return;
    }
    const netSub = target.closest("[data-network-view]");
    if (netSub) {
      e.preventDefault();
      state.networkView = netSub.dataset.networkView;
      if (state.view !== "network") switchView("network");
      else renderNetwork();
      document.querySelectorAll("#sidebar .nav-item").forEach((b) => {
        if (b.dataset.networkView) b.classList.toggle("active", b.dataset.networkView === state.networkView);
      });
      return;
    }
  });
  document.addEventListener("change", async (e) => {
    const target = e.target;
    if (!(target instanceof Element)) return;
    if (target.matches("[data-net-autopool]")) {
      await networkAction("psiphon-options", { options: { autoPool: target.checked } }, { key: "net-autopool" });
      return;
    }
    if (target.matches("[data-net-pool-size]")) {
      await networkAction("psiphon-options", { options: { poolSize: Number(target.value || 4) } }, { key: "net-pool-size" });
    }
  });
  document.addEventListener("click", async (e) => {
    const target = e.target;
    if (!(target instanceof Element)) return;
    const pill = target.closest("[data-ip-source]");
    if (!pill) return;
    e.preventDefault();
    const [mode, source] = String(pill.dataset.ipSource || "").split(":");
    if (!state.qwenIpSources) state.qwenIpSources = { manual: [], auto: [] };
    const list = new Set(Array.isArray(state.qwenIpSources[mode]) ? state.qwenIpSources[mode] : []);
    if (list.has(source)) list.delete(source); else list.add(source);
    state.qwenIpSources[mode] = [...list];
    const container = pill.closest("[data-ip-pills]");
    if (container) container.outerHTML = ipSourcePillsHtml(mode);
  }, true);
}

/* ==========================================================================
   Deploy Vercel Relay modal (multi-region, token options, live progress)
   ========================================================================== */
function networkRelayRegions() {
  const net = netSnapshot() || {};
  if (Array.isArray(net.vercelRegions) && net.vercelRegions.length) return net.vercelRegions;
  return [
    { code: "fra1", name: "Frankfurt" }, { code: "iad1", name: "Washington, D.C." },
    { code: "sfo1", name: "San Francisco" }, { code: "lhr1", name: "London" },
  ];
}

function relayDeployModalBody(net) {
  const regions = networkRelayRegions();
  const savedHint = net.vercelTokenHint || "";
  return `
  <div class="relay-modal">
    <p class="net-note">${esc(L("relay.modal.guide", "The Vercel Hobby plan is free. Each ticked region becomes its own project pinned to that region and uses that region's outbound IP pool. Create a token under Account Settings -> Tokens."))}
      <button class="btn small ghost" type="button" data-open="https://vercel.com/account/tokens">${esc(L("relay.modal.getToken", "Get a token"))}</button></p>
    <div class="form-field" style="margin-top:10px">
      <span>${esc(L("relay.modal.token", "Vercel API token"))}</span>
      <input id="relay-modal-token" type="password" class="mono" dir="ltr" autocomplete="new-password" data-lpignore="true" spellcheck="false" autocapitalize="off" name="vercel_deploy_token" placeholder="${savedHint ? esc(L("relay.modal.savedPlaceholder", "Saved token ending in ") + savedHint) : "vcp_..."}">
      <div class="row" style="gap:12px;margin-top:6px">
        <label class="row small-text" style="gap:6px;font-weight:500"><input id="relay-modal-remember" type="checkbox" ${net.vercelTokenSaved ? "checked" : ""}> ${esc(L("relay.modal.remember", "Remember this token on this computer (encrypted, local only)"))}</label>
        <button class="btn small" type="button" data-relay-plan="1">${esc(L("relay.modal.checkPlan", "Check my plan"))}</button>
        ${net.vercelTokenSaved ? `<button class="btn small ghost" type="button" data-relay-forget="1">${esc(L("relay.modal.forget", "Forget saved token"))}</button>` : ""}
      </div>
      <div id="relay-plan-result" class="muted small-text" style="margin-top:4px"></div>
    </div>
    <label class="form-field" style="margin-top:10px">
      <span>${esc(L("relay.modal.projectName", "Project name (optional, lowercase and hyphens)"))}</span>
      <input id="relay-modal-project" type="text" dir="ltr" placeholder="freegate-relay" autocomplete="off" spellcheck="false">
    </label>
    <div class="form-field" style="margin-top:10px">
      <span>${esc(L("relay.modal.regions", "Regions"))} <span class="muted" id="relay-region-count"></span></span>
      <div class="row" style="gap:6px;margin:4px 0 6px">
        <button class="btn small ghost" type="button" data-relay-region-all="1">${esc(L("relay.modal.selectAll", "Select all"))}</button>
        <button class="btn small ghost" type="button" data-relay-region-all="0">${esc(L("relay.modal.clear", "Clear"))}</button>
      </div>
      <div class="relay-region-grid" id="relay-region-grid">
        ${regions.map((r) => `<label class="relay-region-row"><input type="checkbox" data-relay-region="${esc(r.code)}" ${r.code === "fra1" ? "checked" : ""}><span class="relay-region-text"><strong>${esc(r.name)}</strong> <span class="mono muted" dir="ltr">(${esc(r.code)})</span></span></label>`).join("")}
      </div>
    </div>
    <label class="form-field" style="margin-top:10px">
      <span>${esc(L("relay.modal.runtime", "Function runtime"))}</span>
      <select id="relay-modal-runtime">
        <option value="bun">${esc(L("relay.modal.runtime.bun", "Bun (recommended)"))}</option>
        <option value="node">${esc(L("relay.modal.runtime.node", "Node.js"))}</option>
      </select>
    </label>
    <div id="relay-deploy-progress" class="net-console hidden" style="margin-top:10px"></div>
  </div>`;
}

function openRelayDeployModal() {
  const net = netSnapshot() || {};
  openModal(L("relay.modal.title", "Deploy Vercel Relay"), relayDeployModalBody(net),
    `<button class="btn" id="relay-modal-close" type="button">${esc(L("common.cancel", "Cancel"))}</button><button class="btn primary" id="relay-modal-deploy" type="button">${esc(L("relay.modal.deploy", "Deploy Vercel Relay"))}</button>`);
  const modal = $("modal");
  if (modal) modal.classList.add("modal-wide");
  const updateCount = () => {
    const count = document.querySelectorAll("[data-relay-region]:checked").length;
    const el = $("relay-region-count");
    if (el) el.textContent = `· ${count} ${L("relay.modal.selected", "selected")}`;
  };
  updateCount();
  document.querySelectorAll("#modal [data-open]").forEach((b) => {
    b.addEventListener("click", (e) => { e.preventDefault(); openExternal(b.dataset.open); });
  });
  document.querySelectorAll("#modal [data-relay-region]").forEach((box) => box.addEventListener("change", updateCount));
  document.querySelectorAll("#modal [data-relay-region-all]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const on = btn.dataset.relayRegionAll === "1";
      document.querySelectorAll("#modal [data-relay-region]").forEach((box) => { box.checked = on; });
      updateCount();
    });
  });
  $("relay-modal-close").onclick = () => closeModal();
  const planBtn = document.querySelector("#modal [data-relay-plan]");
  const planResult = $("relay-plan-result");
  if (planBtn) planBtn.onclick = async () => {
    const token = $("relay-modal-token")?.value.trim() || "";
    if (!token && !net.vercelTokenSaved) { toast(L("network.relays.tokenRequired", "Enter your Vercel API token"), "error"); return; }
    planBtn.disabled = true;
    if (planResult) planResult.textContent = L("relay.modal.checking", "Checking plan...");
    try {
      const res = await call("network-action", { op: "relay-plan", token, useSaved: !token });
      const account = res?.account || {};
      if (planResult) planResult.textContent = `${L("relay.modal.planLabel", "Plan")}: ${account.plan || "hobby"} · ${account.username || ""}${account.email ? " · " + account.email : ""}`;
      toast(L("relay.modal.planOk", "Token valid"), "success");
    } catch (err) {
      if (planResult) planResult.textContent = String(err?.message || err);
      toastError(err);
    } finally {
      planBtn.disabled = false;
    }
  };
  const forgetBtn = document.querySelector("#modal [data-relay-forget]");
  if (forgetBtn) forgetBtn.onclick = async () => {
    try {
      await call("network-action", { op: "token-forget" });
      const snap = await call("get-state", undefined, { quiet: true });
      if (snap?.network) state.data.network = snap.network;
      toast(L("relay.modal.forgot", "Saved token removed"));
      openRelayDeployModal();
    } catch (err) { toastError(err); }
  };
  const deployBtn = $("relay-modal-deploy");
  if (deployBtn) deployBtn.onclick = async () => {
    const token = $("relay-modal-token")?.value.trim() || "";
    const remember = Boolean($("relay-modal-remember")?.checked);
    const name = $("relay-modal-project")?.value.trim() || "";
    const runtime = $("relay-modal-runtime")?.value || "bun";
    const regions = [...document.querySelectorAll("[data-relay-region]:checked")].map((i) => i.dataset.relayRegion);
    if (!token && !net.vercelTokenSaved) { toast(L("network.relays.tokenRequired", "Enter your Vercel API token"), "error"); return; }
    if (!regions.length) { toast(L("relay.modal.regionsRequired", "Select at least one region"), "error"); return; }
    deployBtn.disabled = true;
    const progress = $("relay-deploy-progress");
    if (progress) progress.classList.remove("hidden");
    const lines = [];
    const addLine = (text) => { lines.push(text); if (progress) { progress.textContent = lines.join("\n"); progress.scrollTop = progress.scrollHeight; } };
    let done = 0;
    let ok = 0;
    for (const region of regions) {
      const info = networkRelayRegions().find((r) => r.code === region);
      addLine(`${L("relay.modal.deploying", "Deploying")} ${done + 1}/${regions.length}: ${info ? info.name : region} (${region})...`);
      try {
        const result = await call("network-action", { op: "relay-deploy", platform: "vercel", token, remember: token ? remember : undefined, name, runtime, regions: [region] });
        const snap = result?.network || result;
        if (snap && Array.isArray(snap.exits)) { state.data.network = snap; state.renderSigs.network = ""; }
        const item = (result?.results || [])[0];
        if (item && item.ok) {
          ok += 1;
          const ipText = item.test?.ok ? ` · exit ${item.test.ip}${item.test.ms != null ? " · " + item.test.ms + " ms" : ""}` : item.test?.error ? ` · test: ${item.test.error}` : "";
          addLine(`  ✓ ${region}: ${item.url}${ipText}`);
        } else {
          addLine(`  ✗ ${region}: ${item?.error || "failed"}`);
        }
      } catch (err) {
        addLine(`  ✗ ${region}: ${String(err?.message || err)}`);
      }
      done += 1;
    }
    try { await refresh(); } catch {}
    state.renderSigs.network = "";
    if (state.view === "network") renderNetwork();
    renderTopStrip();
    deployBtn.disabled = false;
    if (ok > 0) toast(`${ok}/${regions.length} ${L("relay.modal.deployedToast", "relay(s) deployed and registered")}`, "success");
  };
}

document.addEventListener("click", (e) => {
  const target = e.target;
  if (!(target instanceof Element)) return;
  if (target.closest("[data-relay-modal-open]")) {
    e.preventDefault();
    openRelayDeployModal();
  }
});
