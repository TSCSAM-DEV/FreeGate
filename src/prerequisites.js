import { execFileSync, spawn } from "node:child_process";
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { dirname, join, win32 } from "node:path";
import { arch as osArch, release as osRelease, tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { dataDir as defaultDataDir } from "./state.js";
import { findPsiphonBinary, psiphonDownloadUrl } from "./network/psiphon.js";

const CHROME_INSTALLER_URL = "https://dl.google.com/dl/chrome/install/ChromeStandaloneSetup64.exe";
const INSTALL_TIMEOUT_MS = 15 * 60 * 1000;
const MAX_LOG_CHARS = 12000;
const NODE_MIN_VERSION = "16.0.0";
const WINGET_LINK = "https://aka.ms/getwinget";
const CATEGORY = {
  core: "Core",
  browser: "Browser & Automation",
  system: "System Tools",
};

export function findExecutable(name, { env = process.env, platform = process.platform, exists = existsSync } = {}) {
  const suffixes = platform === "win32"
    ? String(env.PATHEXT || ".EXE;.CMD;.BAT").split(";")
    : [""];
  const names = platform === "win32" && !/\.[a-z0-9]+$/i.test(name)
    ? suffixes.map((suffix) => name + suffix.toLowerCase())
    : [name];
  const pathValue = String(env.PATH || env.Path || "");
  const pathDelimiter = platform === "win32" ? ";" : ":";
  for (const folder of pathValue.split(pathDelimiter).filter(Boolean)) {
    for (const candidate of names) {
      const full = platform === "win32" ? win32.join(folder, candidate) : join(folder, candidate);
      if (exists(full)) return full;
    }
  }
  return "";
}

export function compareVersions(a, b) {
  const pa = String(a || "").replace(/^v/i, "").split(".").map((n) => parseInt(n, 10) || 0);
  const pb = String(b || "").replace(/^v/i, "").split(".").map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const x = pa[i] || 0;
    const y = pb[i] || 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}

function readLinuxRelease() {
  try {
    const text = readFileSync("/etc/os-release", "utf8");
    const values = Object.fromEntries(text.split(/\r?\n/).map((line) => {
      const i = line.indexOf("=");
      return i < 0 ? ["", ""] : [line.slice(0, i), line.slice(i + 1).replace(/^['"]|['"]$/g, "")];
    }));
    return { name: values.PRETTY_NAME || values.NAME || "", version: values.VERSION_ID || "" };
  } catch {
    return {};
  }
}

export function detectOs({ platform = process.platform } = {}) {
  if (platform === "win32") return { name: "Windows", version: osRelease(), platform: "win32", arch: osArch() };
  if (platform === "linux") {
    const rel = readLinuxRelease();
    return { name: rel.name || "Linux", version: rel.version || osRelease(), platform: "linux", arch: osArch() };
  }
  if (platform === "darwin") return { name: "macOS", version: osRelease(), platform: "darwin", arch: osArch() };
  return { name: platform, version: osRelease(), platform, arch: osArch() };
}

// ---------------------------------------------------------------------------
// Cached binary version probing (used for the browser and system node).
// ---------------------------------------------------------------------------
const VERSION_CACHE = new Map();

function probeTextVersion(text) {
  const m = String(text || "").match(/(\d+\.\d+(?:\.\d+){0,3})/);
  return m ? m[1] : "";
}

function windowsBrowserFolderVersion(binaryPath) {
  try {
    const dir = dirname(binaryPath);
    const versions = readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && /^\d+\.\d+\.\d+\.\d+$/.test(entry.name))
      .map((entry) => entry.name);
    if (!versions.length) return "";
    versions.sort((a, b) => compareVersions(b, a));
    return versions[0];
  } catch { return ""; }
}

function windowsFileVersion(binaryPath) {
  if (process.platform !== "win32") return "";
  try {
    const out = execFileSync("powershell.exe", [
      "-NoProfile", "-NonInteractive", "-Command",
      `(Get-Item '${String(binaryPath).replace(/'/g, "''")}').VersionInfo.ProductVersion`,
    ], { encoding: "utf8", timeout: 5000, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
    return probeTextVersion(out);
  } catch { return ""; }
}

export function binaryVersion(binaryPath, { platform = process.platform, kind = "generic" } = {}) {
  if (!binaryPath) return "";
  const cacheKey = `${kind}:${binaryPath}`;
  if (VERSION_CACHE.has(cacheKey)) return VERSION_CACHE.get(cacheKey);
  let version = "";
  if (platform === process.platform) {
    if (platform === "win32" && kind === "browser") {
      version = windowsBrowserFolderVersion(binaryPath) || windowsFileVersion(binaryPath);
    } else {
      try {
        const out = execFileSync(binaryPath, ["--version"], { encoding: "utf8", timeout: 2500, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
        version = probeTextVersion(out);
      } catch {}
    }
  }
  VERSION_CACHE.set(cacheKey, version);
  return version;
}

export function clearVersionCache() {
  VERSION_CACHE.clear();
}

// ---------------------------------------------------------------------------
// Chromium-based browser discovery (prerequisites checker).
// ---------------------------------------------------------------------------
export function identifyBrowserName(binaryPath) {
  const p = String(binaryPath || "").toLowerCase();
  if (/msedge|microsoft[\\/ ]edge|microsoft-edge/.test(p)) return "Microsoft Edge";
  if (/google-chrome|google[\\/]chrome|com\.google\.chrome|google chrome/.test(p)) return "Google Chrome";
  if (/chromium/.test(p)) return "Chromium";
  return "Chromium-based browser";
}

function windowsAppPath(exeName) {
  if (process.platform !== "win32") return "";
  for (const hive of ["HKLM", "HKCU"]) {
    try {
      const out = execFileSync("reg.exe", ["query", `${hive}\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\${exeName}`, "/ve"], { encoding: "utf8", timeout: 3000, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
      const m = String(out).match(/REG_(?:EXPAND_)?SZ\s+(.+)\s*$/m);
      if (m) {
        const raw = m[1].trim().replace(/^"(.*)"$/, "$1");
        if (raw) return raw;
      }
    } catch {}
  }
  return "";
}

export function findBrowserCandidate({ env = process.env, platform = process.platform, exists = existsSync } = {}) {
  const candidates = [];
  const push = (path, name) => { if (path) candidates.push({ path, name: name || identifyBrowserName(path) }); };
  for (const key of ["FREEGATE_BROWSER_PATH", "CHROME_PATH", "GOOGLE_CHROME_PATH"]) {
    if (env[key]) push(env[key], identifyBrowserName(env[key]));
  }
  if (platform === "win32") {
    const roots = [env.PROGRAMFILES, env["PROGRAMFILES(X86)"], env.LOCALAPPDATA].filter(Boolean);
    for (const root of roots) {
      push(win32.join(root, "Google", "Chrome", "Application", "chrome.exe"), "Google Chrome");
      push(win32.join(root, "Microsoft", "Edge", "Application", "msedge.exe"), "Microsoft Edge");
      push(win32.join(root, "Chromium", "Application", "chrome.exe"), "Chromium");
    }
    for (const [exe, name] of [["chrome.exe", "Google Chrome"], ["msedge.exe", "Microsoft Edge"]]) {
      const fromRegistry = windowsAppPath(exe);
      if (fromRegistry) push(fromRegistry, name);
    }
    for (const [bin, name] of [["chrome", "Google Chrome"], ["msedge", "Microsoft Edge"], ["chromium", "Chromium"]]) {
      const fromPath = findExecutable(bin, { env, platform, exists });
      if (fromPath) push(fromPath, name);
    }
  } else if (platform === "darwin") {
    push("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "Google Chrome");
    push("/Applications/Chromium.app/Contents/MacOS/Chromium", "Chromium");
    push("/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge", "Microsoft Edge");
  } else {
    for (const [bin, name] of [
      ["google-chrome", "Google Chrome"], ["google-chrome-stable", "Google Chrome"],
      ["chromium", "Chromium"], ["chromium-browser", "Chromium"],
      ["microsoft-edge", "Microsoft Edge"], ["microsoft-edge-stable", "Microsoft Edge"],
    ]) {
      const fromPath = findExecutable(bin, { env, platform, exists });
      if (fromPath) push(fromPath, name);
    }
    const home = String(env.HOME || "");
    const fixed = [
      ["/usr/bin/google-chrome", "Google Chrome"], ["/usr/bin/google-chrome-stable", "Google Chrome"],
      ["/usr/local/bin/google-chrome", "Google Chrome"], ["/opt/google/chrome/chrome", "Google Chrome"],
      ["/usr/bin/chromium", "Chromium"], ["/usr/bin/chromium-browser", "Chromium"],
      ["/usr/local/bin/chromium", "Chromium"], ["/snap/bin/chromium", "Chromium"],
      ["/usr/bin/microsoft-edge", "Microsoft Edge"], ["/usr/bin/microsoft-edge-stable", "Microsoft Edge"],
      ["/var/lib/flatpak/exports/bin/com.google.Chrome", "Google Chrome"],
      ["/var/lib/flatpak/exports/bin/org.chromium.Chromium", "Chromium"],
      ["/var/lib/flatpak/exports/bin/com.microsoft.Edge", "Microsoft Edge"],
    ];
    if (home) {
      for (const [rel, name] of [
        [".local/share/flatpak/exports/bin/com.google.Chrome", "Google Chrome"],
        [".local/share/flatpak/exports/bin/org.chromium.Chromium", "Chromium"],
        [".local/share/flatpak/exports/bin/com.microsoft.Edge", "Microsoft Edge"],
      ]) fixed.push([join(home, rel), name]);
    }
    for (const [path, name] of fixed) push(path, name);
  }
  for (const candidate of candidates) {
    if (!candidate.path || !exists(candidate.path)) continue;
    return { path: candidate.path, name: candidate.name, version: binaryVersion(candidate.path, { platform, kind: "browser" }) };
  }
  return { path: "", name: "", version: "" };
}

function resolveNodeRuntime({ env, platform, exists, nodeVersion, nodePath }) {
  if (nodePath || nodeVersion) return { path: nodePath || "", version: nodeVersion || "" };
  const candidates = [];
  const root = String(env.FREEGATE_ROOT || "").trim();
  if (root) {
    candidates.push(platform === "win32"
      ? win32.join(root, "runtime", "node", "node.exe")
      : join(root, "runtime", "node", "bin", "node"));
  }
  candidates.push(process.execPath);
  for (const candidate of candidates) {
    if (candidate && exists(candidate)) {
      const version = candidate === process.execPath ? process.versions.node : binaryVersion(candidate, { platform, kind: "node" });
      if (version || candidate === process.execPath) return { path: candidate, version };
    }
  }
  const systemNode = findExecutable("node", { env, platform, exists });
  if (systemNode) return { path: systemNode, version: binaryVersion(systemNode, { platform, kind: "node" }) };
  return { path: "", version: "" };
}

function browserInstallCommand({ platform, packageManager, linuxInfo }) {
  if (platform === "win32") {
    return packageManager?.name === "winget"
      ? "winget install --id Google.Chrome -e --accept-package-agreements --accept-source-agreements"
      : `Download and run ${CHROME_INSTALLER_URL}`;
  }
  if (platform === "linux" && packageManager) {
    const pkg = linuxPackage({ ...linuxInfo, manager: packageManager.name });
    if (!pkg) return "";
    if (packageManager.name === "apt-get") return `sudo apt-get update && sudo apt-get install -y ${pkg}`;
    if (packageManager.name === "dnf") return `sudo dnf install -y ${pkg}`;
    if (packageManager.name === "pacman") return `sudo pacman -Sy --noconfirm ${pkg}`;
    if (packageManager.name === "zypper") return `sudo zypper --non-interactive install ${pkg}`;
    if (packageManager.name === "apk") return `sudo apk add ${pkg}`;
  }
  return "";
}

export function detectPrerequisites({
  platform = process.platform,
  env = process.env,
  exists = existsSync,
  nodeVersion,
  nodePath,
  browserPath,
  browserName,
  browserVersion,
  packageManager = findPackageManager({ env, platform, exists }),
  dataDir = "",
  psiphonBinary,
} = {}) {
  const windows = platform === "win32";
  const linux = platform === "linux";
  const os = detectOs({ platform });
  const node = resolveNodeRuntime({ env, platform, exists, nodeVersion, nodePath });
  const resolvedNodeVersion = node.version || "";
  const resolvedNodePath = node.path || "";
  const browser = browserPath !== undefined
    ? {
      path: browserPath || "",
      name: browserName || identifyBrowserName(browserPath),
      version: browserVersion || (browserPath ? binaryVersion(browserPath, { platform, kind: "browser" }) : ""),
    }
    : findBrowserCandidate({ env, platform, exists });
  const resolvedDataDir = dataDir || defaultDataDir();
  const psiphonPath = psiphonBinary !== undefined ? psiphonBinary : findPsiphonBinary({ env, platform, exists, dataDir: resolvedDataDir });
  const pkexecPath = linux ? findExecutable("pkexec", { env, platform, exists }) : "";
  const sudoPath = linux ? findExecutable("sudo", { env, platform, exists }) : "";
  const openerPath = linux ? findExecutable("xdg-open", { env, platform, exists }) : "";
  const wingetPath = windows && packageManager?.name === "winget" ? packageManager.path : "";
  const powershellPath = windows ? (findExecutable("pwsh", { env, platform, exists }) || findExecutable("powershell", { env, platform, exists })) : "";
  const canElevate = windows || (typeof process.getuid === "function" && process.getuid() === 0) || Boolean(pkexecPath);
  const browserCanInstall = windows || (Boolean(packageManager) && canElevate);
  const linuxInfo = linux ? readLinuxPlatform() : {};
  const nodeInstalled = Boolean(resolvedNodeVersion && resolvedNodePath);
  const nodeOutdated = nodeInstalled && compareVersions(resolvedNodeVersion, NODE_MIN_VERSION) < 0;

  const items = [
    {
      id: "node-runtime",
      name: "Node.js runtime",
      labelKey: "prereq.nodeRuntime",
      detailKey: "prereq.nodeRuntimeDetail",
      category: CATEGORY.core,
      required: true,
      usedBy: ["Core application", "WorkBuddy"],
      installed: nodeInstalled,
      status: !nodeInstalled ? "missing" : nodeOutdated ? "outdated" : "installed",
      version: resolvedNodeVersion,
      minVersion: NODE_MIN_VERSION,
      featureKey: "prereq.coreFeature",
      path: resolvedNodePath,
      binaryPath: resolvedNodePath,
      canInstall: false,
      installable: false,
      installStrategy: "bundled",
      manualCommand: "",
    },
    {
      id: "qwenwork-browser",
      name: "Chromium-based Browser (Chrome, Chromium, or Edge)",
      labelKey: "prereq.browser",
      detailKey: "prereq.browserDetail",
      category: CATEGORY.browser,
      required: false,
      usedBy: ["Browser sign-in & generator"],
      installed: Boolean(browser.path),
      status: browser.path ? "installed" : "missing",
      version: browser.version || "",
      browserName: browser.path ? browser.name : "",
      featureKey: "prereq.qwenFeature",
      path: browser.path || "",
      binaryPath: browser.path || "",
      canInstall: !browser.path && browserCanInstall,
      installable: !browser.path && browserCanInstall,
      installStrategy: windows
        ? (wingetPath ? "winget" : "chrome-installer")
        : (packageManager ? packageManager.name : ""),
      manualCommand: browser.path ? "" : browserInstallCommand({ platform, packageManager, linuxInfo }),
    },
  ];

  items.push({
    id: "psiphon-client",
    name: "Psiphon client",
    labelKey: "prereq.psiphon",
    detailKey: "prereq.psiphonDetail",
    category: CATEGORY.system,
    required: false,
    usedBy: ["Proxy Network"],
    installed: Boolean(psiphonPath),
    status: psiphonPath ? "installed" : "missing",
    version: "",
    featureKey: "prereq.systemToolFeature",
    path: psiphonPath || "",
    binaryPath: psiphonPath || "",
    canInstall: !psiphonPath,
    installable: !psiphonPath,
    installStrategy: "download",
    manualCommand: psiphonPath ? "" : psiphonDownloadUrl(platform),
  });

  if (linux) {
    items.push(
      {
        id: "system-package-manager",
        name: packageManager ? packageManager.name : "System package manager",
        labelKey: "prereq.pkgMgr",
        detailKey: "prereq.pkgMgrDetail",
        category: CATEGORY.system,
        required: false,
        usedBy: ["System utility"],
        installed: Boolean(packageManager),
        status: packageManager ? "installed" : "missing",
        version: packageManager ? packageManager.name : "",
        featureKey: "prereq.systemToolFeature",
        path: packageManager ? packageManager.path : "",
        binaryPath: packageManager ? packageManager.path : "",
        canInstall: false,
        installable: false,
        installStrategy: "",
        manualCommand: "",
      },
      {
        id: "privilege-prompt",
        name: pkexecPath ? "pkexec" : sudoPath ? "sudo" : "pkexec / sudo",
        labelKey: "prereq.pkexec",
        detailKey: "prereq.pkexecDetail",
        category: CATEGORY.system,
        required: false,
        usedBy: ["System utility"],
        installed: Boolean(pkexecPath || sudoPath),
        status: pkexecPath || sudoPath ? "installed" : "missing",
        version: "",
        featureKey: "prereq.systemToolFeature",
        path: pkexecPath || sudoPath || "",
        binaryPath: pkexecPath || sudoPath || "",
        canInstall: false,
        installable: false,
        installStrategy: "",
        manualCommand: pkexecPath || sudoPath ? "" : "sudo apt-get install -y pkexec",
      },
      {
        id: "url-opener",
        name: "xdg-open",
        labelKey: "prereq.urlOpener",
        detailKey: "prereq.urlOpenerDetail",
        category: CATEGORY.system,
        required: false,
        usedBy: ["System utility"],
        installed: Boolean(openerPath),
        status: openerPath ? "installed" : "missing",
        version: "",
        featureKey: "prereq.systemToolFeature",
        path: openerPath || "",
        binaryPath: openerPath || "",
        canInstall: false,
        installable: false,
        installStrategy: "",
        manualCommand: openerPath ? "" : "sudo apt-get install -y xdg-utils",
      },
    );
  }

  if (windows) {
    items.push(
      {
        id: "winget",
        name: "Windows Package Manager (winget)",
        labelKey: "prereq.winget",
        detailKey: "prereq.wingetDetail",
        category: CATEGORY.system,
        required: false,
        usedBy: ["System utility"],
        installed: Boolean(wingetPath),
        status: wingetPath ? "installed" : "missing",
        version: wingetPath ? binaryVersion(wingetPath, { platform, kind: "tool" }) : "",
        featureKey: "prereq.systemToolFeature",
        path: wingetPath || "",
        binaryPath: wingetPath || "",
        canInstall: false,
        installable: false,
        installStrategy: "",
        manualCommand: wingetPath ? "" : WINGET_LINK,
      },
      {
        id: "powershell",
        name: "PowerShell",
        labelKey: "prereq.powershell",
        detailKey: "prereq.powershellDetail",
        category: CATEGORY.system,
        required: false,
        usedBy: ["System utility"],
        installed: Boolean(powershellPath),
        status: powershellPath ? "installed" : "missing",
        version: powershellPath ? binaryVersion(powershellPath, { platform, kind: "tool" }) : "",
        featureKey: "prereq.systemToolFeature",
        path: powershellPath || "",
        binaryPath: powershellPath || "",
        canInstall: false,
        installable: false,
        installStrategy: "",
        manualCommand: "",
      },
    );
  }

  return {
    platform: windows ? "windows" : linux ? "linux" : platform,
    packageManager: packageManager ? packageManager.name : windows ? "chrome-installer" : "unavailable",
    os,
    runtime: {
      nodeVersion: resolvedNodeVersion,
      nodePath: resolvedNodePath,
      arch: os.arch,
      platform: os.platform,
    },
    items,
  };
}

export function findPackageManager({ env = process.env, platform = process.platform, exists = existsSync } = {}) {
  if (platform === "win32") {
    const path = findExecutable("winget", { env, platform, exists });
    return path ? { name: "winget", path } : null;
  }
  if (platform !== "linux") return null;
  for (const name of ["apt-get", "dnf", "pacman", "zypper", "apk"]) {
    const path = findExecutable(name, { env, platform, exists });
    if (path) return { name, path };
  }
  return null;
}

function runCommand(command, args, { timeoutMs = INSTALL_TIMEOUT_MS, env = process.env, onOutput = null } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true, env });
    let output = "";
    let lineBuffer = "";
    let settled = false;
    const emitLines = (text) => {
      if (typeof onOutput !== "function") return;
      lineBuffer += text;
      const lines = lineBuffer.split(/\r?\n/);
      lineBuffer = lines.pop() || "";
      for (const line of lines) {
        const trimmed = line.trim();
        if (trimmed) onOutput(trimmed);
      }
    };
    const append = (chunk) => {
      const text = chunk.toString("utf8");
      output = (output + text).slice(-MAX_LOG_CHARS);
      emitLines(text);
    };
    child.stdout?.on("data", append);
    child.stderr?.on("data", append);
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { child.kill("SIGTERM"); } catch {}
      const err = new Error(`Installer timed out after ${Math.round(timeoutMs / 60000)} minutes`);
      err.output = output;
      reject(err);
    }, timeoutMs);
    timer.unref?.();
    child.once("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      err.output = output;
      reject(err);
    });
    child.once("close", (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (lineBuffer.trim() && typeof onOutput === "function") onOutput(lineBuffer.trim());
      lineBuffer = "";
      if (code === 0) resolve({ output, code });
      else {
        const err = new Error(`Installer exited with ${signal || `code ${code}`}`);
        err.output = output;
        err.code = code;
        reject(err);
      }
    });
  });
}

function linuxPackage(platformInfo = {}) {
  const family = `${platformInfo.id || ""} ${platformInfo.idLike || ""}`.toLowerCase();
  switch (platformInfo.manager) {
    case "apt-get": return /ubuntu|mint|pop|elementary/.test(family) ? "chromium-browser" : "chromium";
    case "dnf": return "chromium";
    case "pacman": return "chromium";
    case "zypper": return "chromium";
    case "apk": return "chromium";
    default: return "";
  }
}

function readLinuxPlatform() {
  if (process.platform !== "linux") return {};
  try {
    const text = readFileSync("/etc/os-release", "utf8");
    const values = Object.fromEntries(text.split(/\r?\n/).map((line) => {
      const i = line.indexOf("=");
      return i < 0 ? ["", ""] : [line.slice(0, i), line.slice(i + 1).replace(/^['"]|['"]$/g, "")];
    }));
    return { id: values.ID, idLike: values.ID_LIKE };
  } catch { return {}; }
}

function elevatedLinuxCommand(manager, args) {
  if (typeof process.getuid === "function" && process.getuid() === 0) return { command: manager.path, args };
  const pkexec = findExecutable("pkexec");
  if (!pkexec) {
    const err = new Error("Install an authentication agent providing pkexec, or run FreeGate with a desktop privilege prompt available.");
    err.code = "missing_pkexec";
    throw err;
  }
  return { command: pkexec, args: [manager.path, ...args] };
}

async function installLinuxBrowser(manager, { run = runCommand } = {}) {
  const info = readLinuxPlatform();
  const pkg = linuxPackage({ ...info, manager: manager.name });
  if (!pkg) throw new Error("No supported Linux browser package was found for this package manager");
  const direct = manager.name === "apt-get"
    ? [{ command: manager.path, args: ["update"] }, { command: manager.path, args: ["install", "-y", pkg] }]
    : manager.name === "dnf"
      ? [{ command: manager.path, args: ["install", "-y", pkg] }]
      : manager.name === "pacman"
        ? [{ command: manager.path, args: ["-Sy", "--noconfirm", pkg] }]
        : manager.name === "apk"
          ? [{ command: manager.path, args: ["add", pkg] }]
          : [{ command: manager.path, args: ["--non-interactive", "install", pkg] }];
  for (const step of direct) {
    const elevated = elevatedLinuxCommand({ path: step.command }, step.args);
    await run(elevated.command, elevated.args);
  }
}

async function downloadChromeInstaller(fetchImpl = globalThis.fetch) {
  const response = await fetchImpl(CHROME_INSTALLER_URL, { redirect: "follow", signal: AbortSignal.timeout(120000) });
  let finalHost = "";
  try { finalHost = new URL(response.url || CHROME_INSTALLER_URL).hostname.toLowerCase(); } catch {}
  if (!response.ok || finalHost !== "dl.google.com") {
    await response.body?.cancel?.().catch(() => {});
    throw new Error(`Chrome installer download failed (HTTP ${response.status || 0})`);
  }
  const dir = join(tmpdir(), `freegate-chrome-${randomUUID()}`);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "ChromeStandaloneSetup64.exe");
  let fd = -1;
  try {
    const reader = response.body?.getReader?.();
    if (!reader) throw new Error("Chrome installer response had no body");
    fd = openSync(file, "w", 0o600);
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = Buffer.from(value);
      size += chunk.length;
      if (size > 250 * 1024 * 1024) throw new Error("Chrome installer exceeded the size limit");
      let offset = 0;
      while (offset < chunk.length) offset += writeSync(fd, chunk, offset, chunk.length - offset);
    }
    closeSync(fd);
    fd = -1;
    return { dir, file };
  } catch (err) {
    if (fd >= 0) { try { closeSync(fd); } catch {} }
    rmSync(dir, { recursive: true, force: true });
    throw err;
  }
}

async function installWindowsBrowser(manager, { run = runCommand, fetchImpl = globalThis.fetch } = {}) {
  if (manager?.name === "winget" && manager.path) {
    await run(manager.path, [
      "install", "--id", "Google.Chrome", "--exact", "--silent",
      "--accept-package-agreements", "--accept-source-agreements", "--disable-interactivity",
    ]);
    return;
  }
  const installer = await downloadChromeInstaller(fetchImpl);
  try {
    await run(installer.file, ["/silent", "/install"]);
  } finally {
    rmSync(installer.dir, { recursive: true, force: true });
  }
}

async function installPsiphonBinary({ dataDir = defaultDataDir(), platform = process.platform, fetchImpl = globalThis.fetch, log = () => {} } = {}) {
  const url = psiphonDownloadUrl(platform);
  log(`Downloading Psiphon client from ${url}`);
  const response = await fetchImpl(url, { redirect: "follow", signal: AbortSignal.timeout(180000) });
  if (!response.ok) throw new Error(`Psiphon client download failed (HTTP ${response.status})`);
  const dir = join(dataDir, "network", "psiphon");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, platform === "win32" ? "psiphon-tunnel-core.exe" : "psiphon-tunnel-core");
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length < 1024 * 1024) throw new Error("Psiphon client download was unexpectedly small");
  writeFileSync(file, buffer);
  if (platform !== "win32") { try { chmodSync(file, 0o755); } catch {} }
  log(`Psiphon client saved (${buffer.length} bytes)`);
  return file;
}

export function createPrerequisiteManager({
  platform = process.platform,
  env = process.env,
  run = runCommand,
  fetchImpl = globalThis.fetch,
  packageManager,
  dataDir = "",
  detect = () => detectPrerequisites({ platform, env, dataDir }),
} = {}) {
  let job = null;
  let active = false;

  function snapshot() {
    return { ...detect(), job: job ? { ...job, logs: [...job.logs] } : null, active };
  }

  function log(text) {
    if (!job) return;
    for (const line of String(text).split(/\r?\n/)) {
      const clean = line.trim();
      if (!clean) continue;
      job.logs.push(clean.slice(0, 400));
    }
    if (job.logs.length > 220) job.logs.splice(0, job.logs.length - 220);
  }

  function logRun(command, args) {
    log(`$ ${[command, ...(args || [])].join(" ")}`);
    return run(command, args, { onOutput: (line) => log(line) });
  }

  async function installOne(id) {
    const before = detect();
    const item = before.items.find((entry) => entry.id === id);
    if (!item) throw new Error("Unknown prerequisite");
    if (item.installed) return;
    if (!item.canInstall) throw new Error("No supported installer is available for this prerequisite");
    if (!["qwenwork-browser", "psiphon-client"].includes(id)) throw new Error("This prerequisite is bundled and cannot be installed separately");
    log(`Installing ${item.name || id}…`);
    const manager = packageManager || findPackageManager({ env, platform });
    try {
      if (id === "psiphon-client") await installPsiphonBinary({ dataDir: dataDir || defaultDataDir(), platform, fetchImpl, log });
      else if (platform === "win32") await installWindowsBrowser(manager, { run: logRun, fetchImpl });
      else if (platform === "linux" && manager) await installLinuxBrowser(manager, { run: logRun });
      else throw new Error("No supported operating-system package manager was found");
    } catch (err) {
      if (item.manualCommand) log(`Run manually if needed: ${item.manualCommand}`);
      throw err;
    }
    const after = detect();
    if (!after.items.find((entry) => entry.id === id)?.installed) {
      if (item.manualCommand) log(`Run manually if needed: ${item.manualCommand}`);
      throw new Error("The installer completed, but the component was not detected. Restart FreeGate or refresh the prerequisite list.");
    }
    log(`Installed ${item.name || id}: ${after.items.find((entry) => entry.id === id)?.path || "ready"}`);
  }

  function start(ids) {
    if (active) {
      const err = new Error("A prerequisite installation is already running");
      err.status = 409;
      throw err;
    }
    const list = Array.isArray(ids) ? [...new Set(ids.map(String))] : [String(ids || "")];
    if (!list.length || list.some((id) => !["qwenwork-browser", "psiphon-client"].includes(id))) {
      const err = new Error("Select a supported prerequisite to install");
      err.status = 400;
      throw err;
    }
    job = { id: "pre_" + randomUUID().slice(0, 8), status: "running", current: list[0], ids: list, startedAt: Date.now(), finishedAt: 0, error: "", logs: [] };
    active = true;
    void (async () => {
      try {
        for (const id of list) {
          job.current = id;
          const current = detect().items.find((entry) => entry.id === id);
          if (current?.installed) {
            log(`${current.name || "Prerequisite"} is already installed${current.binaryPath || current.path ? ` (${current.binaryPath || current.path})` : ""}`);
            continue;
          }
          await installOne(id);
        }
        job.status = "complete";
      } catch (err) {
        job.status = "failed";
        job.error = String(err?.message || err).slice(0, 500);
        if (err?.output) log(String(err.output).slice(-1800));
        log(job.error);
      } finally {
        job.finishedAt = Date.now();
        active = false;
      }
    })();
    return snapshot();
  }

  return {
    status: snapshot,
    install(id) { return start([id]); },
    installAll() {
      const missing = detect().items.filter((item) => !item.installed && item.canInstall).map((item) => item.id);
      if (!missing.length) return snapshot();
      return start(missing);
    },
  };
}
