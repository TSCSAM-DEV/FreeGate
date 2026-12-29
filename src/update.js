import { release as osRelease } from "node:os";
import { RELEASE_API, saveState, VERSION } from "./state.js";

function versionParts(v) {
  return String(v || "0").replace(/^v/i, "").split(/[.-]/).map((n) => Number.parseInt(n, 10) || 0);
}

export function isNewer(remote, current = VERSION) {
  const a = versionParts(remote);
  const b = versionParts(current);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] || 0;
    const y = b[i] || 0;
    if (x > y) return true;
    if (x < y) return false;
  }
  return false;
}

export async function checkUpdate({ getState, log, emit, force = false, assetForPlatform } = {}) {
  const state = getState();
  if (!state.updateCheck && !force) return null;
  const interval = 3 * 60 * 60 * 1000;
  if (!force && Date.now() - (state.lastUpdateCheck || 0) < interval) return state.updateInfo;

  try {
    const res = await fetch(RELEASE_API, {
      headers: { Accept: "application/vnd.github+json", "User-Agent": "FreeGate/" + VERSION },
      signal: AbortSignal.timeout(12000),
    });
    if (!res.ok) throw new Error("GitHub HTTP " + res.status);
    const data = await res.json();
    const tag = String(data.tag_name || "");
    const newer = isNewer(tag, VERSION);
    const asset = assetForPlatform ? assetForPlatform(data.assets || []) : null;
    const info = newer
      ? {
          available: true,
          version: tag,
          notes: String(data.body || "").slice(0, 4000),
          pageUrl: data.html_url || "https://github.com/TSCSAM-DEV/FreeGate/releases/latest",
          downloadUrl: asset?.browser_download_url || "",
          assetName: asset?.name || "",
        }
      : { available: false, version: tag, notes: "", pageUrl: "", downloadUrl: "" };
    // Write into the live state object too, so the running daemon and the
    // panel see the new version immediately instead of only after a restart.
    const current = getState();
    current.lastUpdateCheck = Date.now();
    current.updateInfo = info;
    saveState(current);
    emit?.("update", info);
    log?.info(newer ? `New version ${tag} available on GitHub` : "Update check: up to date");
    return info;
  } catch (e) {
    // GitHub being unreachable must never interrupt normal operation.
    log?.warn("GitHub update check failed: " + (e?.message || e));
    const current = getState();
    current.lastUpdateCheck = Date.now();
    saveState(current);
    return null;
  }
}

function currentSystemVersion() {
  try {
    if (typeof process.getSystemVersion === "function") return process.getSystemVersion();
  } catch {}
  return osRelease();
}

function windowsRuntime(systemVersion) {
  const major = Number.parseInt(String(systemVersion || "").split(".")[0], 10);
  return major > 0 && major < 10 ? "legacy" : "modern";
}

export function pickAssetFor(assets = [], platform = process.platform, arch = process.arch, systemVersion = currentSystemVersion()) {
  const list = (assets || []).filter((a) => a?.browser_download_url && typeof a.name === "string");
  const normalizedArch = platform === "linux" && arch === "x64" ? "amd64" : arch;
  let ranked;
  if (platform === "win32") {
    const setupSuffix = `-win-${normalizedArch}-setup.exe`.toLowerCase();
    const portableSuffix = `-win-${normalizedArch}-portable.exe`.toLowerCase();
    const legacyRuntime = windowsRuntime(systemVersion) === "legacy";
    ranked = list.map((a) => {
      const name = a.name.toLowerCase();
      if (name.endsWith(setupSuffix)) return { a, score: 0 };
      if (name.endsWith(portableSuffix)) return { a, score: 1 };
      return { a, score: 99 };
    });
  } else if (platform === "linux") {
    const suffix = `-linux-${normalizedArch}.deb`.toLowerCase();
    ranked = list.map((a) => ({ a, score: a.name.toLowerCase().endsWith(suffix) ? 0 : 99 }));
  } else {
    return null;
  }
  ranked.sort((x, y) => x.score - y.score);
  return ranked[0]?.score < 99 ? ranked[0].a : null;
}

// pickAsset is kept for callers that pass the assets array directly.
export function pickAsset(assets = []) {
  return pickAssetFor(assets);
}
