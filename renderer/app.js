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
  tokenVisible: false,
  quickConnect: false,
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
};

function L(key) { return t(key); }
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
function toast(msg) {
  const el = $("toast");
  el.textContent = String(msg || "");
  el.classList.remove("hidden");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.add("hidden"), 4200);
}
async function call(action, payload, { quiet = false } = {}) {
  const r = await apiFetch("/api/action", { method: "POST", body: JSON.stringify({ action, payload, token: tokenFromUrl }) });
  const body = await r.json().catch(() => ({ ok: false, error: L("common.invalidResponse") }));
  if (!body.ok) {
    const message = body.error || L("common.requestFailed");
    if (!quiet) toast(message);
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
  if (!err?.toasted && !err?.quiet) toast(err?.message || String(err));
}
function syncBusyDom() {
  document.querySelectorAll("[data-busy-key]").forEach((el) => {
    const busy = state.busy.has(el.dataset.busyKey);
    el.disabled = busy;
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
  return `<span class="pill ${map[s] || ""}"><span class="dot"></span>${esc(label)}</span>`;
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
  const lang = (state.data?.language || state.lang) === "fa" ? "fa" : "en";
  state.lang = lang;
  window.FreeGateI18n.setLanguage(lang);
  html.lang = lang;
  html.dir = lang === "fa" ? "rtl" : "ltr";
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
function closeModal() { $("modal-backdrop").classList.add("hidden"); }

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

  $("kpi-grid").innerHTML = `
    <div class="kpi">
      <div class="kpi-label">${L("server.local")}</div>
      <div class="kpi-value">${L(state.serverRunning === false ? "server.stopped" : "server.running")}</div>
      <div class="kpi-sub mono" dir="ltr">127.0.0.1:${d.port}</div>
      <div class="kpi-actions">
        <button class="btn small" data-srv="start" data-busy-key="${actionKey("server", "start")}">${L("server.start")}</button>
        <button class="btn small" data-srv="stop" data-busy-key="${actionKey("server", "stop")}">${L("server.stop")}</button>
        <button class="btn small" data-srv="restart" data-busy-key="${actionKey("server", "restart")}">${L("server.restart")}</button>
      </div>
    </div>
    <div class="kpi">
      <div class="kpi-label">${L("server.activeRoute")}</div>
      <div class="kpi-value">${esc(active ? active.label : L("common.none"))}</div>
      <div class="kpi-sub">${esc(active ? (active.activeRoute || "") : "")}</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">${L("kpi.context")}</div>
      <div class="kpi-value mono" dir="ltr">${Number(d.context || 195000).toLocaleString("en-US")}</div>
      <div class="kpi-sub">${L("kpi.contextNote")}</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">${L("kpi.telemetry")}</div>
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
  $("endpoint-fields").innerHTML = `
    <div class="field-row">
      <div class="field-label">${L("endpoint.baseUrl")}</div>
      <div class="field-value">${mono(d.baseUrl)}</div>
      <button class="btn small" data-copy="${esc(d.baseUrl)}">${L("endpoint.copy")}</button>
    </div>
    <div class="field-row">
      <div class="field-label">${L("endpoint.token")}</div>
      <div class="field-value">${mono(shownToken)}</div>
      <div class="row">
        <button class="btn small" id="toggle-token">${L(state.tokenVisible ? "endpoint.hide" : "endpoint.show")}</button>
        <button class="btn small" data-copy="${esc(d.token)}">${L("endpoint.copy")}</button>
        <button class="btn small" id="regen-token" data-busy-key="token-regenerate">${L("endpoint.regenerate")}</button>
      </div>
    </div>
    <div class="field-row">
      <div class="field-label">${L("endpoint.model")}</div>
      <div class="field-value">${mono(d.model)}</div>
      <button class="btn small" data-copy="${esc(d.model)}">${L("endpoint.copy")}</button>
    </div>`;
  document.querySelectorAll("[data-copy]").forEach((b) => {
    b.addEventListener("click", () => {
      navigator.clipboard.writeText(b.dataset.copy).then(() => toast(L("common.copied")));
    });
  });
  $("toggle-token").onclick = () => { state.tokenVisible = !state.tokenVisible; renderDashboard(); };
  $("regen-token").onclick = async () => {
    if (!confirm(L("endpoint.regenerateConfirm")) || state.busy.has("token-regenerate")) return;
    setBusy("token-regenerate", true);
    try {
      const token = await call("regenerate-token");
      state.data.token = token;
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
      <div class="qc-head"><span>${esc(c.name)}</span><button class="btn small" data-qc-copy="${esc(c.snippet)}">${L("endpoint.copy")}</button></div>
      <pre class="mono" dir="ltr">${esc(c.snippet)}</pre>
    </div>`).join("");
  $("quick-connect").classList.toggle("hidden", !state.quickConnect);
  document.querySelectorAll("[data-qc-copy]").forEach((b) => {
    b.addEventListener("click", () => navigator.clipboard.writeText(b.dataset.qcCopy).then(() => toast(L("common.copied"))));
  });

  $("failover-chain").innerHTML = (d.providers || []).map((p) => {
    const ready = (p.accounts || []).filter((a) => a.state === "active" || a.state === "standby").length;
    let summary = "";
    if (p.uiManager === "oauth-multi-account") summary = `${ready}/${(p.accounts || []).length} ${L("providers.accounts")}`;
    else summary = `${ready}/${(p.accounts || []).length} ${L("providers.accounts")}`;
    return `
      <div class="chain-row" data-goto="${p.id}">
        <span class="chain-priority mono">#${p.priority}</span>
        <div>
          <div class="chain-name">${esc(p.label)} ${p.active ? `<span class="pill ok">${L("providers.default")}</span>` : ""}</div>
          <div class="chain-meta">${esc(summary)}</div>
        </div>
        <div class="chain-countdown mono" data-until="${p.cooldownUntil || 0}">${countdown(p.cooldownUntil)}</div>
        ${statePill(p.state)}
        <div class="row">
          ${p.state === "limited" ? `<button class="btn small" data-reset="${p.id}" data-busy-key="${actionKey("reset-provider", p.id)}">${L("chain.resetCooldown")}</button>` : ""}
        </div>
      </div>`;
  }).join("");
  $("failover-chain").querySelectorAll("[data-goto]").forEach((el) => {
    el.addEventListener("click", (e) => {
      if (e.target.closest("[data-reset]")) return;
      state.selectedProvider = el.dataset.goto;
      switchView("providers");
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

function accountTable(p, opts = {}) {
  const accounts = p.accounts || [];
  if (!accounts.length) {
    return `<div class="empty-state">${esc(opts.empty || L("state.unconfigured"))}</div>`;
  }
  return `<div class="table-wrap"><table class="data-table">
    <thead><tr>
      <th>${L("api.label")}</th>
      ${opts.showKeys ? `<th>${L("api.masked")}</th>` : ""}
      ${opts.showSession ? `<th>${L("sybil.session")}</th>` : ""}
      <th>${L("logs.level")}</th>
      ${opts.showPacing ? `<th>${L("api.rpm")}</th>` : ""}
      ${opts.showCredits ? `<th>${L("oauth.credits")}</th>` : ""}
      <th>${L("api.remaining")}</th>
      <th>${L("api.lastError")}</th>
      <th></th>
    </tr></thead><tbody>
    ${accounts.map((a) => `<tr>
      <td><strong>${esc(a.label)}</strong><div class="muted mono" dir="ltr">${esc(a.id)}</div></td>
      ${opts.showKeys ? `<td>${mono(a.keyMasked || (a.token ? a.token.slice(0, 6) + "••••" + a.token.slice(-4) : "—"))}</td>` : ""}
      ${opts.showSession ? `<td><div class="row">${a.needsRelogin || !a.oauth
        ? `<button class="btn small" data-sybil-relogin="${a.id}" data-busy-key="${actionKey("sybil-relogin", a.id)}">${L("sybil.relogin")}</button>`
        : `<span class="pill ok">${L("sybil.signedIn")}</span>${a.sessionBrowser ? `<span class="muted small-text">${esc(a.sessionBrowser)}</span>` : ""}`}
        <button class="btn small" data-sybil-signout="${a.id}" data-busy-key="${actionKey("sybil-signout", a.id)}">${L("sybil.signOut")}</button></div></td>` : ""}
      <td>${statePill(a.state)}${a.errorReason && a.state !== "restricted" ? `<div class="muted small-text">${esc(a.errorReason)}</div>` : ""}${a.cooldownUntil ? `<div class="chain-countdown mono" data-until="${a.cooldownUntil}">${countdown(a.cooldownUntil)}</div>` : ""}${a.activeModel ? `<div class="muted small-text">${esc(L("providers.activeModel"))}: <code class="mono" dir="ltr">${esc(a.activeModel)}</code></div>` : ""}${Array.isArray(a.out) && a.out.length ? `<div class="muted small-text mono" dir="ltr">${esc(a.out.map((o) => `${o.model}${o.until ? " until " + new Date(o.until).toLocaleTimeString() : ""}`).join(" · "))}</div>` : ""}</td>
      ${opts.showPacing ? `<td class="mono">${p.ratePerMinute || "—"} RPM</td>` : ""}
      ${opts.showCredits ? `<td class="mono">${a.creditAvailable != null ? `${a.creditAvailable} / ${a.creditTotal ?? a.creditAvailable}` : (a.credits != null ? `${a.credits}${a.creditTotal ? " / " + a.creditTotal : ""}` : "—")}${a.plan ? ` <span class="muted">${esc(a.plan)}</span>` : ""}</td>` : ""}
      <td class="mono">${a.quotaRemaining ?? "—"}</td>
      <td class="muted last-error-cell" title="${esc(a.lastError || "")}">${esc(a.lastError || "—")}</td>
      <td><div class="table-actions">
        ${p.id === "workbuddy" ? `
          <button class="btn small" data-test-acc="${p.id}:${a.id}:free" data-busy-key="${actionKey("test", p.id, a.id, "free")}">${L("api.testFree")}</button>
          <button class="btn small" data-test-acc="${p.id}:${a.id}:credit" data-busy-key="${actionKey("test", p.id, a.id, "credit")}" title="${L("api.testCreditHint")}">${L("api.testCredit")}</button>
        ` : `<button class="btn small" data-test-acc="${p.id}:${a.id}" data-busy-key="${actionKey("test", p.id, a.id)}">${L("api.test")}</button>`}
        <button class="btn small" data-toggle-acc="${p.id}:${a.id}:${a.enabled}" data-busy-key="${actionKey("toggle", p.id, a.id)}">${a.enabled ? L("state.disabled") : L("state.active")}</button>
        ${a.cooldownUntil ? `<button class="btn small" data-reset-acc="${p.id}:${a.id}" data-busy-key="${actionKey("reset-account", p.id, a.id)}">${L("chain.resetCooldown")}</button>` : ""}
        <button class="btn small danger" data-del-acc="${p.id}:${a.id}" data-busy-key="${actionKey("delete", p.id, a.id)}">${L("api.delete")}</button>
      </div>${p.id === "workbuddy"
        ? `${testOutputHtml(p.id, a.id, "free")}${testOutputHtml(p.id, a.id, "credit")}`
        : testOutputHtml(p.id, a.id)}</td>
    </tr>`).join("")}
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

function managerHtml(p) {
  if (p.uiManager === "oauth-multi-account") {
    return `
      <div class="manager-section">
        <div class="card-head">
          <h3>${L("oauth.title")}</h3>
          <div class="row">
            ${p.site ? `<button class="btn small" data-open="${p.site}">${L("api.openSite")}</button>` : ""}
            <button class="btn primary small" data-wb-login="1" data-busy-key="${actionKey("wb-login", p.id)}">${L("oauth.add")}</button>
          </div>
        </div>
        <p class="muted small-text">${L("oauth.loginHint")}</p>
        ${accountTable(p, { showCredits: true })}
        <div class="row" style="margin-top:14px">
          <span class="muted small-text">${L("oauth.service")}</span>
          ${statePill(p.state)}
          <button class="btn small" data-restart-adapter="${p.id}" data-busy-key="${actionKey("restart", p.id)}">${L("oauth.restart")}</button>
          <span class="muted mono small-text" id="wb-login-note"></span>
        </div>
      </div>`;
  }

  if (p.uiManager === "oauth-token-multi-account") {
    return `
      <div class="manager-section">
        <div class="card-head">
          <h3>${L("sybil.title")}</h3>
          <div class="row">
            ${p.site ? `<button class="btn small" data-open="${p.site}">${L("api.openSite")}</button>` : ""}
            <button class="btn primary small" data-sybil-add="1" data-busy-key="${actionKey("sybil-add", p.id)}">${L("sybil.add")}</button>
          </div>
        </div>
        <p class="muted small-text">${L("sybil.importHint")}</p>
        ${accountTable(p, { showPacing: true, showSession: true })}
      </div>`;
  }

  // Generic api-key-multi-account manager
  return `
    <div class="manager-section">
      <div class="card-head">
        <h3>${L("api.title")}</h3>
        <div class="row">
          ${p.site ? `<button class="btn small" data-open="${p.site}">${L("api.openSite")}</button>` : ""}
          <button class="btn primary small" data-add-key="${p.id}">${L("api.add")}</button>
        </div>
      </div>
      <p class="muted small-text">${L("api.signInHint")} ${L("api.sticky")}</p>
      ${accountTable(p, { showKeys: true, showPacing: true })}
    </div>`;
}

function renderProviders() {
  const providers = state.data?.providers || [];
  // Drop remembered test outputs for deleted accounts so stale text can never
  // appear again under a new row.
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
  if (!state.selectedProvider || !providers.some((p) => p.id === state.selectedProvider)) {
    state.selectedProvider = providers[0]?.id || null;
  }
  $("provider-list").innerHTML = providers.map((p) => `
    <div class="provider-list-item ${p.id === state.selectedProvider ? "selected" : ""} ${p.active ? "is-default" : ""}" data-select="${p.id}">
      <span class="pl-rank mono">#${p.priority}</span>
      <div class="pl-main">
        <div class="pl-name">${esc(p.label)} ${p.active ? `<span class="pl-default">${L("providers.default")}</span>` : ""}</div>
        <div class="pl-meta">${esc(p.uiManager)} · ${p.accounts?.length ? p.accounts.length + " " + L("providers.accounts") : ""}</div>
      </div>
      <span class="dot" style="color:${p.state === "active" ? "var(--accent)" : p.state === "limited" ? "var(--warn)" : "var(--muted)"}"></span>
      <button class="pl-switch ${p.disabled ? "" : "on"}" data-chain-toggle="${p.id}" data-busy-key="${actionKey("provider-toggle", p.id)}" title="${L("providers.enabled")}" aria-pressed="${p.disabled ? "false" : "true"}"><span></span></button>
    </div>`).join("");

  const p = providers.find((x) => x.id === state.selectedProvider);
  if (!p) { $("provider-detail").innerHTML = ""; return; }
  $("provider-detail").innerHTML = `
    <div class="card">
      <div class="card-head">
        <div>
          <h2>${p.priority}. ${esc(p.label)}</h2>
          <div class="row" style="margin-top:6px">${statePill(p.state)}${p.active ? `<span class="pill ok">${L("providers.default")}</span>` : ""}</div>
        </div>
        <div class="row">
          ${!p.disabled && !p.active ? `<button class="btn small" data-set-default="${p.id}" data-busy-key="${actionKey("set-default", p.id)}">${L("providers.setDefault")}</button>` : ""}
          ${p.state === "limited" ? `<button class="btn small" data-reset="${p.id}" data-busy-key="${actionKey("reset-provider", p.id)}">${L("chain.resetCooldown")}</button>` : ""}
        </div>
      </div>
      ${p.description ? `<div class="muted small-text">${esc(p.description)}</div>` : ""}
      ${p.note ? `<div class="muted small-text">${esc(p.note)}</div>` : ""}
      ${Array.isArray(p.models) && p.models.length > 1 ? `<div class="muted small-text model-chain">${esc(L("providers.modelChain"))}: ${p.models.map((m) => `<code class="mono" dir="ltr">${esc(m.id)}${m.free ? " (free)" : ""}</code>`).join(" → ")}</div>` : ""}
      ${managerHtml(p)}
    </div>`;
  bindProviderEvents();
  syncBusyDom();
  refreshCountdowns();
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
        ? ms.map((m) => `${m.ok ? "OK" : "FAIL"} ${m.model}${m.free ? " (free)" : ""}${m.ok ? "" : ` (${m.status || ""} ${m.detail || ""})`}`).join(" → ")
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

function bindProviderEvents() {
  const providers = state.data?.providers || [];
  const p = providers.find((x) => x.id === state.selectedProvider);
  const providerList = $("provider-list");
  const providerDetail = $("provider-detail");
  if (!providerDetail) return;
  providerList?.querySelectorAll("[data-select]").forEach((el) => {
    el.addEventListener("click", (e) => {
      if (e.target.closest("[data-chain-toggle]")) return;
      state.selectedProvider = el.dataset.select;
      renderProviders();
    });
  });
  providerList?.querySelectorAll("[data-chain-toggle]").forEach((cb) => {
    cb.addEventListener("click", async (e) => {
      e.stopPropagation();
      const nextEnabled = cb.getAttribute("aria-pressed") !== "true";
      const key = actionKey("provider-toggle", cb.dataset.chainToggle);
      await runGuarded(key, async () => {
        await call("set-provider-enabled", { providerId: cb.dataset.chainToggle, enabled: nextEnabled });
      });
    });
  });
  providerDetail.querySelectorAll("[data-open]").forEach((a) => {
    a.addEventListener("click", (e) => { e.preventDefault(); openExternal(a.dataset.open); });
  });
  providerDetail.querySelectorAll("[data-reset]").forEach((b) => {
    b.addEventListener("click", async () => {
      const key = actionKey("reset-provider", b.dataset.reset);
      await runGuarded(key, async () => { await call("reset-cooldown", { id: b.dataset.reset }); });
    });
  });
  providerDetail.querySelectorAll("[data-set-default]").forEach((b) => {
    b.addEventListener("click", async () => {
      const key = actionKey("set-default", b.dataset.setDefault);
      await runGuarded(key, async () => {
        await call("set-default-provider", { providerId: b.dataset.setDefault });
        toast(L("providers.defaultSet"));
      });
    });
  });
  providerDetail.querySelectorAll("[data-restart-adapter]").forEach((b) => {
    b.addEventListener("click", async () => {
      const key = actionKey("restart", b.dataset.restartAdapter);
      await runGuarded(key, async () => {
        await call("restart-adapter", { providerId: b.dataset.restartAdapter });
        toast(L("oauth.restartDone"));
      });
    });
  });
  providerDetail.querySelectorAll("[data-test-acc]").forEach((b) => {
    b.addEventListener("click", async () => {
      const [pid, aid, variant = ""] = b.dataset.testAcc.split(":");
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
    });
  });
  providerDetail.querySelectorAll("[data-toggle-acc]").forEach((b) => {
    b.addEventListener("click", async () => {
      const [pid, aid, enabled] = b.dataset.toggleAcc.split(":");
      const key = actionKey("toggle", pid, aid);
      await runGuarded(key, async () => {
        await call("update-account", { providerId: pid, accountId: aid, enabled: enabled !== "true" });
      });
    });
  });
  providerDetail.querySelectorAll("[data-reset-acc]").forEach((b) => {
    b.addEventListener("click", async () => {
      const [pid, aid] = b.dataset.resetAcc.split(":");
      const key = actionKey("reset-account", pid, aid);
      await runGuarded(key, async () => {
        await call("update-account", { providerId: pid, accountId: aid, cooldownUntil: 0 });
      });
    });
  });
  providerDetail.querySelectorAll("[data-del-acc]").forEach((b) => {
    b.addEventListener("click", async () => {
      const [pid, aid] = b.dataset.delAcc.split(":");
      const key = actionKey("delete", pid, aid);
      await runGuarded(key, async () => {
        await call("remove-account", { providerId: pid, accountId: aid });
        state.testOutputs.delete(testKey(pid, aid));
        state.testOutputs.delete(testKey(pid, aid, "free"));
        state.testOutputs.delete(testKey(pid, aid, "credit"));
      });
    });
  });
  providerDetail.querySelectorAll("[data-add-key]").forEach((b) => {
    b.addEventListener("click", () => showAddKeyModal(b.dataset.addKey));
  });

  function waitForSybilLogin(waitId) {
    toast(L("sybil.waitingBrowser"));
    return new Promise((resolve) => {
      let stopped = false;
      let timer = null;
      const deadline = Date.now() + 6 * 60 * 1000;
      const finish = () => {
        if (stopped) return;
        stopped = true;
        if (timer) clearTimeout(timer);
        resolve();
      };
      const poll = async () => {
        if (stopped) return;
        if (Date.now() > deadline) {
          toast(L("sybil.loginTimeout"));
          finish();
          return;
        }
        let st;
        try {
          st = await call("sybil-login-status", { id: waitId }, { quiet: true });
        } catch {
          if (!stopped) timer = setTimeout(poll, 1500);
          return;
        }
        if (stopped) return;
        if (st?.status === "done") {
          toast(L("sybil.imported") + (st.label ? " — " + st.label : ""));
          await refresh();
          finish();
        } else if (st?.status === "cancelled" || st?.status === "expired") {
          if (st.reason === "already_added") toast(L("sybil.duplicate") + (st.label ? " — " + st.label : ""));
          else toast(st.reason === "timeout" ? L("sybil.loginTimeout") : L("sybil.loginCancelled"));
          finish();
        } else {
          timer = setTimeout(poll, 1500);
        }
      };
      poll().catch(() => {
        if (!stopped) timer = setTimeout(poll, 1500);
      });
    });
  }

  async function sybilImportFlow(accountId) {
    const key = actionKey("sybil-relogin", accountId);
    if (state.busy.has(key)) return;
    setBusy(key, true);
    try {
      try {
        const res = await call("sybil-import", { accountId });
        toast(L("sybil.imported") + (res?.label ? " — " + res.label : ""));
        await refresh();
        return;
      } catch (autoErr) {
        if (/already added/i.test(autoErr?.message || "") || /account not found/i.test(autoErr?.message || "")) {
          await refresh();
          return;
        }
        // Not signed in in the browser: open the waiting tab that launches
        // sybil.com. The session is imported automatically after login, and the
        // wait stops if the user closes the Sybil tab or the waiting tab.
        let started;
        try {
          started = await call("sybil-login-open", { accountId });
        } catch (openErr) {
          toastError(openErr);
          showSybilCookieModal(accountId, openErr.message);
          return;
        }
        await waitForSybilLogin(started.id);
      }
    } finally {
      setBusy(key, false);
    }
  }
  function showSybilCookieModal(accountId, reason = "") {
    openModal(L("sybil.importManual"), `
      <div class="field-list">
        ${reason ? `<p class="muted small-text" style="color:var(--danger)">${esc(reason)}</p>` : ""}
        <p class="muted small-text">${L("sybil.cookieHint")}</p>
        <label class="field-label">${L("sybil.cookieLabel")}</label>
        <input type="password" id="m-cookie" class="mono" dir="ltr" placeholder="${"__Host-sybilx-session=..."}" autocomplete="off" spellcheck="false">
      </div>`,
      `<button class="btn" id="modal-cancel">${L("common.cancel")}</button><button class="btn primary" id="modal-save">${L("common.save")}</button>`);
    $("modal-cancel").onclick = closeModal;
    let saving = false;
    $("modal-save").onclick = async () => {
      if (saving) return;
      const cookie = $("m-cookie").value.trim();
      if (!cookie) return toast(L("sybil.cookieLabel") + " " + L("common.required"));
      const btn = $("modal-save");
      saving = true;
      if (btn) btn.disabled = true;
      try {
        const res = await call("sybil-import", { accountId, cookie });
        closeModal();
        toast(L("sybil.imported") + (res?.label ? " — " + res.label : ""));
        await refresh();
      } catch (err) {
        toastError(err);
      } finally {
        saving = false;
        const current = $("modal-save");
        if (current) current.disabled = false;
      }
    };
  }
  providerDetail.querySelectorAll("[data-sybil-add]").forEach((b) => {
    b.addEventListener("click", async () => {
      const key = actionKey("sybil-add", p?.id || state.selectedProvider || "");
      if (state.busy.has(key)) return;
      setBusy(key, true);
      try {
        // The account is created only after a real browser session exists; if
        // the browser is not signed in, the waiting tab handles login first.
        const res = await call("sybil-add");
        if (res?.done) {
          toast(L("sybil.imported") + (res.label ? " — " + res.label : ""));
          await refresh();
        } else if (res?.pending) {
          await waitForSybilLogin(res.id);
        }
      } catch (err) {
        toastError(err);
      } finally {
        setBusy(key, false);
      }
    });
  });
  providerDetail.querySelectorAll("[data-sybil-relogin]").forEach((b) => {
    b.addEventListener("click", () => sybilImportFlow(b.dataset.sybilRelogin));
  });
  providerDetail.querySelectorAll("[data-sybil-signout]").forEach((b) => {
    b.addEventListener("click", async () => {
      const key = actionKey("sybil-signout", b.dataset.sybilSignout);
      await runGuarded(key, async () => {
        await call("sybil-sign-out", { accountId: b.dataset.sybilSignout });
      });
    });
  });
  const wb = providerDetail.querySelector("[data-wb-login]");
  if (wb) wb.addEventListener("click", async () => {
    const key = actionKey("wb-login", p?.id || "workbuddy");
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
  });
}

function showAddKeyModal(providerId) {
  openModal(L("api.add"), `
    <div class="field-list">
      <label class="field-label">${L("api.label")}</label>
      <input type="text" id="m-label" placeholder="Account 1" dir="auto">
      <label class="field-label">${L("api.key")}</label>
      <div class="key-input-row">
        <input type="password" id="m-key" class="mono" dir="ltr" placeholder="sk-..." autocomplete="off" spellcheck="false">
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
    return `<tr data-log-id="${l.id}" class="${l.type === "route" || l.type === "success" ? "log-route-hit" : ""}">
      <td class="log-time mono" dir="ltr">${esc(time)}</td>
      <td class="mono" dir="ltr">${esc(l.requestId || "—")}</td>
      <td><span class="pill ${logBadge(l)}">${esc(logAction(l))}</span></td>
      <td class="log-route-cell"><strong>${esc(route)}</strong></td>
      <td class="mono" dir="ltr">${esc(l.status || "")}</td>
      <td class="mono" dir="ltr">${l.ms != null ? l.ms + " ms" : "—"}</td>
      <td class="log-message">${esc(detail)}</td>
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

function renderUsage() {
  const u = state.data?.usage;
  if (!u) return;
  const tot = u.totals || {};
  const avgMs = tot.requests ? Math.round((tot.totalMs || 0) / tot.requests) : 0;
  $("usage-kpis").innerHTML = `
    <div class="kpi">
      <div class="kpi-label">${L("usage.requests")}</div>
      <div class="kpi-value mono" dir="ltr">${fmtNum(tot.requests)}</div>
      <div class="kpi-sub">${fmtNum(tot.successes)} ${L("usage.successes")} · ${fmtNum(tot.failures)} ${L("usage.failures")}</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">${L("usage.totalTokens")}</div>
      <div class="kpi-value mono" dir="ltr">${fmtNum(tot.totalTokens)}</div>
      <div class="kpi-sub">${fmtNum(tot.promptTokens)} / ${fmtNum(tot.completionTokens)}</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">${L("usage.promptTokens")}</div>
      <div class="kpi-value mono" dir="ltr">${fmtNum(tot.promptTokens)}</div>
      <div class="kpi-sub">${L("usage.completionTokens")}: ${fmtNum(tot.completionTokens)}</div>
    </div>
    <div class="kpi">
      <div class="kpi-label">${L("usage.fallbacks")}</div>
      <div class="kpi-value mono" dir="ltr">${fmtNum(tot.fallbacks)}</div>
      <div class="kpi-sub">${L("usage.avgLatency")}: ${avgMs} ms</div>
    </div>`;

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
    ${(u.providers || []).map((p) => `<tr class="usage-provider-row">
      <td><strong>${esc(p.label)}</strong></td>
      <td class="mono">${fmtNum(p.requests)}</td>
      <td class="mono">${fmtNum(p.successes)}</td>
      <td class="mono">${fmtNum(p.failures)}</td>
      <td class="mono">${fmtNum(p.fallbacks)}</td>
      <td class="mono">${fmtNum(p.promptTokens)}</td>
      <td class="mono">${fmtNum(p.completionTokens)}</td>
      <td class="mono"><strong>${fmtNum(p.totalTokens)}</strong></td>
      <td class="mono">${p.requests ? Math.round((p.totalMs || 0) / p.requests) : 0} ms</td>
    </tr>
    ${(p.accounts || []).map((a) => `<tr class="usage-account-row">
      <td><span class="usage-branch">↳</span> ${esc(a.label)}</td>
      <td class="mono">${fmtNum(a.requests)}</td>
      <td class="mono">${fmtNum(a.successes)}</td>
      <td class="mono">${fmtNum(a.failures)}</td>
      <td class="mono">${fmtNum(a.fallbacks)}</td>
      <td class="mono">${fmtNum(a.promptTokens)}</td>
      <td class="mono">${fmtNum(a.completionTokens)}</td>
      <td class="mono">${fmtNum(a.totalTokens)}</td>
      <td class="mono">${a.requests ? Math.round((a.totalMs || 0) / a.requests) : 0} ms</td>
    </tr>`).join("")}`).join("")}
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
      return `<tr>
        <td class="mono">${esc(new Date(h.at).toLocaleTimeString("en-GB", { hour12: false }))}</td>
        <td class="mono">${esc(h.requestId)}</td>
        <td><strong>${esc(route)}</strong>${h.fallback ? ` <span class="pill warn">${L("common.fallback")}</span>` : ""}</td>
        <td class="mono">${fmtNum(h.totalTokens)}${h.totalTokens ? ` <span class="muted">(${fmtNum(h.promptTokens)}/${fmtNum(h.completionTokens)})</span>` : ""}</td>
        <td class="muted small-text">${esc(attempts || "—")}</td>
        <td class="mono">${esc(h.status)}</td>
        <td class="mono">${h.ms} ms</td>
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
        <div><div class="setting-title">${L("settings.language")}</div></div>
        <div class="segmented" id="lang-seg">
          <button class="${state.lang === "en" ? "active" : ""}" data-lang-opt="en">${L("settings.english")}</button>
          <button class="${state.lang === "fa" ? "active" : ""}" data-lang-opt="fa">${L("settings.persian")}</button>
        </div>
      </div>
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

  document.querySelectorAll("[data-lang-opt]").forEach((b) => {
    b.addEventListener("click", async () => {
      const lang = b.dataset.langOpt === "fa" ? "fa" : "en";
      try {
        await call("set-preferences", { language: lang });
        state.lang = lang;
        if (state.data) state.data.language = lang;
        applyPreferences();
      } catch (err) {
        toastError(err);
      }
    });
  });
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

function renderAbout() {
  const d = state.data;
  $("about-content").innerHTML = `
    <div class="card">
      <div class="card-head"><h2>${L("about.title")}</h2><span class="pill ok mono" dir="ltr">v${esc(d.version)}</span></div>
      <p>${L("about.description")}</p>
    </div>
    <div class="card developer-card">
      <div class="card-head"><h2>${L("about.community")}</h2></div>
      <div class="developer-list">
        ${SOCIAL.map((s) => `
          <a class="developer-row" href="#" data-open="${s.url}">
            <span class="developer-avatar" style="background:${s.color}">${socialIcon(s)}</span>
            <span class="developer-info">
              <span class="developer-name">${esc(s.name)}</span>
              <span class="developer-handle mono" dir="ltr">${esc(s.handle)}</span>
            </span>
            <span class="developer-chevron">›</span>
          </a>`).join("")}
      </div>
    </div>`;
  $("about-content").querySelectorAll("[data-open]").forEach((b) => {
    b.addEventListener("click", (e) => { e.preventDefault(); openExternal(b.dataset.open); });
  });
}

function renderUpdateBanner() {
  const info = state.data?.update;
  const card = $("update-banner");
  if (!card) return;
  if (!info?.available) {
    $("update-title").textContent = L("update.upToDate");
    $("update-notes").textContent = state.updateStatus || (state.data?.version ? `v${state.data.version}` : "");
    $("update-download").textContent = state.updating ? L("update.installing") : L("settings.checkNow");
    $("update-download").disabled = state.updating;
    $("update-download").onclick = async () => {
      const r = await call("check-update");
      state.data.update = r;
      renderUpdateBanner();
    };
    $("update-dismiss").classList.add("hidden");
    card.classList.remove("hidden");
    return;
  }
  $("update-title").textContent = `${L("update.banner")} ${info.version}`;
  $("update-notes").textContent = state.updateStatus || info.notes || "";
  $("update-download").textContent = state.updating ? L("update.installing") : L("update.install");
  $("update-download").disabled = state.updating;
  $("update-download").onclick = () => installUpdate(info);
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
    logs: JSON.stringify({ logs: d.logs, search: state.logSearch, level: state.logLevel, provider: state.logProvider, lang: state.lang }),
    usage: JSON.stringify({ usage: d.usage, lang: state.lang }),
    settings: JSON.stringify({
      port: d.port, autoStart: d.autoStart, minimizeToTray: d.minimizeToTray,
      updateCheck: d.updateCheck, dataDir: d.dataDir, lang: state.lang, theme: state.theme,
    }),
    about: JSON.stringify({ version: d.version, lang: state.lang }),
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
  if (changed("logs")) { renderLogs(); state.renderSigs.logs = sigs.logs; }
  if (changed("usage")) { renderUsage(); state.renderSigs.usage = sigs.usage; }
  if (changed("settings")) { renderSettings(); state.renderSigs.settings = sigs.settings; }
  if (changed("about")) { renderAbout(); state.renderSigs.about = sigs.about; }
  if (changed("update")) { renderUpdateBanner(); state.renderSigs.update = sigs.update; }
  refreshCountdowns();
  syncBusyDom();
}

function switchView(view) {
  state.view = view;
  document.querySelectorAll(".nav-item").forEach((b) => b.classList.toggle("active", b.dataset.view === view));
  document.querySelectorAll(".view").forEach((v) => v.classList.toggle("active", v.id === "view-" + view));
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
    state.lang = state.data.language === "fa" ? "fa" : "en";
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
  document.querySelectorAll(".nav-item").forEach((b) => b.addEventListener("click", () => switchView(b.dataset.view)));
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
