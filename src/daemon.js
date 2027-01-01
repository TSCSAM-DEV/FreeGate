// FreeGate standalone local proxy + web panel daemon (pure Node.js).
// One process serves the OpenAI-compatible endpoint and the web panel on the
// same fixed 127.0.0.1 address. No desktop window, no tray icon.

import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { createFreeGate } from "./server.js";
import { createPanelHandler } from "./panel.js";
import { loadState, saveState, dataDir, VERSION } from "./state.js";
import { shouldStartFromAutostart } from "./autostart.js";
import { acquireInstanceLock } from "./instance-lock.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, "..");
const RENDERER_ROOT = join(ROOT, "renderer");
const IS_WIN = process.platform === "win32";

export function openDefaultBrowser(url) {
  try {
    if (IS_WIN) {
      spawn("cmd.exe", ["/c", "start", "", url], { detached: true, stdio: "ignore", windowsHide: true }).unref();
      return true;
    }
    if (process.platform === "darwin") {
      spawn("open", [url], { detached: true, stdio: "ignore" }).unref();
      return true;
    }
    // Ubuntu/Linux: xdg-open resolves the user's default browser.
    spawn("xdg-open", [url], { detached: true, stdio: "ignore" }).unref();
    return true;
  } catch {
    return false;
  }
}

function openPath(path) {
  try {
    if (IS_WIN) {
      spawn("cmd.exe", ["/c", "start", "", path], { detached: true, stdio: "ignore", windowsHide: true }).unref();
      return;
    }
    if (process.platform === "darwin") {
      spawn("open", [path], { detached: true, stdio: "ignore" }).unref();
      return;
    }
    spawn("xdg-open", [path], { detached: true, stdio: "ignore" }).unref();
    return true;
  } catch { return false; }
}

function logLine(message) {
  console.log(`[${new Date().toISOString()}] ${message}`);
}

const state = loadState();

if (!shouldStartFromAutostart(process.argv, state)) {
  process.exit(0);
}

const instanceLock = acquireInstanceLock(dataDir());
if (!instanceLock) {
  logLine("FreeGate is already running; keeping the existing instance and its state.");
  if (!process.argv.includes("--autostart-check") && !process.argv.includes("--no-browser")) {
    const panelUrl = `http://127.0.0.1:${Number(state.port) || 5055}/?token=${encodeURIComponent(state.token)}`;
    openDefaultBrowser(panelUrl);
  }
  process.exit(0);
}
process.once("exit", () => instanceLock.release());

let core = null;
let exiting = false;
let restarting = false;

async function shutdown(code = 0) {
  if (exiting) return;
  exiting = true;
  try { core?.stopSync?.(); } catch {}
  setTimeout(() => process.exit(code), 80).unref?.();
}
for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"]) {
  try { process.on(sig, () => shutdown(0)); } catch {}
}
process.on("uncaughtException", (e) => logLine("Uncaught exception: " + (e?.stack || e)));
process.on("unhandledRejection", (e) => logLine("Unhandled rejection: " + (e?.stack || e || "")));

const emitListeners = new Set();
const emit = (channel, value) => {
  for (const fn of emitListeners) { try { fn({ channel, value }); } catch {} }
};

function makePanelHandler() {
  return createPanelHandler({
    getState: () => state,
    call: (action, payload) => {
      if (action === "server-control" && payload?.action === "restart") {
        setImmediate(() => restartCore().catch((e) => logLine("Restart failed: " + (e?.stack || e))));
        return Promise.resolve(true);
      }
      return core.handleIpc(action, payload);
    },
    openPath,
    openExternal: (target) => openDefaultBrowser(String(target)),
    dataDir: dataDir(),
    rendererRoot: RENDERER_ROOT,
    version: VERSION,
  });
}

async function boot({ openBrowser = true } = {}) {
  core = await createFreeGate({
    getState: () => state,
    setState: (s) => { Object.assign(state, s); },
    openExternal: (target) => {
      if (/^https?:\/\//i.test(String(target))) return openDefaultBrowser(String(target));
      return openPath(String(target));
    },
    emit,
    panel: makePanelHandler(),
  });

  const info = core.api();
  const url = info.panelUrl || `http://127.0.0.1:${info.port}/`;
  const autoUrl = `${url}?token=${encodeURIComponent(state.token)}`;
  logLine(`FreeGate ${VERSION} running`);
  logLine(`OpenAI endpoint: ${info.baseUrl}`);
  logLine(`Web panel: ${url}`);
  logLine(`Auto-login URL: ${autoUrl}`);

  if (openBrowser && !process.argv.includes("--autostart-check") && !process.argv.includes("--no-browser")) {
    try { openDefaultBrowser(autoUrl); } catch {}
  }
}

async function restartCore() {
  if (restarting) return;
  restarting = true;
  try {
    try { await core?.stop?.(); } catch {}
    core = null;
    exiting = false;
    Object.assign(state, loadState());
    await boot({ openBrowser: false });
  } finally {
    restarting = false;
  }
}

try {
  await boot();
} catch (e) {
  logLine("FreeGate startup failed: " + (e?.stack || e));
  process.exit(1);
}
