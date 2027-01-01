// Native multi-region Psiphon tunnel manager for the Proxy Network subsystem.
// Each region runs an isolated psiphon-tunnel-core child process bound to its
// own loopback SOCKS5 port. System-wide proxy/VPN settings are never touched.
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, win32 } from "node:path";
import net from "node:net";
import { inflateSync } from "node:zlib";
import { probeTunnelLocation } from "./socks.js";

export const PSIPHON_REGIONS = [
  ["AT", "Austria"], ["AU", "Australia"], ["BE", "Belgium"], ["BR", "Brazil"], ["CA", "Canada"], ["CH", "Switzerland"],
  ["DE", "Germany"], ["DK", "Denmark"], ["ES", "Spain"], ["FI", "Finland"], ["FR", "France"], ["GB", "United Kingdom"],
  ["HK", "Hong Kong"], ["IE", "Ireland"], ["IN", "India"], ["IT", "Italy"], ["JP", "Japan"], ["KR", "South Korea"],
  ["MX", "Mexico"], ["NL", "Netherlands"], ["NO", "Norway"], ["NZ", "New Zealand"], ["PL", "Poland"], ["RO", "Romania"],
  ["SE", "Sweden"], ["SG", "Singapore"], ["TR", "Turkey"], ["US", "United States"], ["ZA", "South Africa"],
];

const REGION_CODES = new Set(PSIPHON_REGIONS.map(([code]) => code));

export const PSIPHON_BINARY_URLS = {
  linux: "https://raw.githubusercontent.com/Psiphon-Labs/psiphon-tunnel-core-binaries/master/linux/psiphon-tunnel-core-x86_64",
  win32: "https://raw.githubusercontent.com/Psiphon-Labs/psiphon-tunnel-core-binaries/master/windows/psiphon-tunnel-core-i686.exe",
};

export const PSIPHON_SETUP_LINK = "https://github.com/Psiphon-Labs/psiphon-tunnel-core-binaries";

// Official Psiphon server list endpoint, as used by the official Psiphon app.
// The compressed resource is a zlib-wrapped JSON package whose data field is
// newline-separated hex-encoded server entries (the format psiphon-tunnel-core
// accepts with -serverList).
export const PSIPHON_SERVER_LIST_URLS = [
  "https://s3.amazonaws.com/psiphon/web/frh2-29ub-lhe0/server_list_compressed",
  "https://s3.amazonaws.com/psiphon/web/frh2-29ub-lhe0/server_list",
];

// Decode and sanity-check a downloaded Psiphon server list package.
export function parsePsiphonServerList(buffer) {
  let text = Buffer.isBuffer(buffer) ? buffer.toString("utf8") : String(buffer || "");
  if (!text.trimStart().startsWith("{")) {
    try {
      const raw = Buffer.isBuffer(buffer) ? buffer : Buffer.from(text, "binary");
      text = inflateSync(raw).toString("utf8");
    } catch (err) {
      throw new Error("Psiphon server list could not be decoded: " + String(err?.message || err));
    }
  }
  let pkg;
  try { pkg = JSON.parse(text); } catch { throw new Error("Psiphon server list is not valid JSON"); }
  const data = String(pkg?.data || "");
  if (!data) throw new Error("Psiphon server list payload is empty");
  const lines = data.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (!lines.length) throw new Error("Psiphon server list contains no server entries");
  for (const line of lines) {
    if (!/^[0-9a-f]+$/i.test(line) || line.length % 2 !== 0) throw new Error("Psiphon server list contains a malformed server entry");
  }
  return { text: lines.join("\n") + "\n", entries: lines.length };
}

// Public Psiphon client protocol identifiers (same values every official
// Psiphon client ships with; the network uses them to recognise clients).
const PSIPHON_CLIENT = {
  ClientVersion: "189",
  PropagationChannelId: "92AACC5BABE0944C",
  SponsorId: "1BC527D3D09985CF",
  ServerEntrySignaturePublicKey: "sHuUVTWaRyh5pZwy4UguSgkwmBe0EHtJJkoF5WrxmvA=",
};

const BINARY_NAMES = {
  win32: ["psiphon-tunnel-core.exe", "psiphon-tunnel-core-i686.exe", "psiphon-tunnel-core-windows-i686.exe", "psiphon-tunnel-core-x86_64.exe"],
  linux: ["psiphon-tunnel-core", "psiphon-tunnel-core-linux-amd64", "psiphon-tunnel-core-x86_64"],
  darwin: ["psiphon-tunnel-core", "psiphon-tunnel-core-osx-amd64"],
};

export function psiphonBinaryCandidates({ env = process.env, platform = process.platform, dataDir = "" } = {}) {
  const names = BINARY_NAMES[platform] || BINARY_NAMES.linux;
  const out = [];
  if (env.FREEGATE_PSIPHON_PATH) out.push(env.FREEGATE_PSIPHON_PATH);
  const dirs = [];
  if (dataDir) dirs.push(join(dataDir, "network", "psiphon"));
  if (env.FREEGATE_DATA_DIR) dirs.push(join(env.FREEGATE_DATA_DIR, "network", "psiphon"));
  if (env.HOME && platform !== "win32") dirs.push(join(env.HOME, ".config", "freegate", "network", "psiphon"));
  for (const dir of dirs) for (const name of names) out.push(join(dir, name));
  return out;
}

export function findPsiphonBinary({ env = process.env, platform = process.platform, exists = existsSync, dataDir = "" } = {}) {
  for (const candidate of psiphonBinaryCandidates({ env, platform, dataDir })) {
    if (candidate && exists(candidate)) return candidate;
  }
  // PATH fallback
  const suffixes = platform === "win32" ? String(env.PATHEXT || ".EXE").split(";") : [""];
  const names = (BINARY_NAMES[platform] || BINARY_NAMES.linux).flatMap((n) => (platform === "win32" && !/\.[a-z0-9]+$/i.test(n) ? suffixes.map((s) => n + s.toLowerCase()) : [n]));
  const pathValue = String(env.PATH || env.Path || "");
  for (const folder of pathValue.split(platform === "win32" ? ";" : ":").filter(Boolean)) {
    for (const name of names) {
      const full = platform === "win32" ? win32.join(folder, name) : join(folder, name);
      if (exists(full)) return full;
    }
  }
  return "";
}

export function psiphonDownloadUrl(platform = process.platform) {
  return PSIPHON_BINARY_URLS[platform] || PSIPHON_BINARY_URLS.linux;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function waitForPort(port, timeoutMs) {
  const started = Date.now();
  return new Promise((resolve) => {
    const attempt = () => {
      const socket = net.connect({ host: "127.0.0.1", port });
      let done = false;
      const finish = (ok) => {
        if (done) return;
        done = true;
        try { socket.destroy(); } catch {}
        if (ok) return resolve(true);
        if (Date.now() - started > timeoutMs) return resolve(false);
        setTimeout(attempt, 400);
      };
      socket.once("connect", () => finish(true));
      socket.once("error", () => finish(false));
      socket.setTimeout(1500, () => finish(false));
    };
    attempt();
  });
}

export function createPsiphonManager({ dataDir, platform = process.platform, env = process.env, log = null, spawnImpl = spawn, exists = existsSync, fetchImpl = globalThis.fetch } = {}) {
  const lg = typeof log === "function"
    ? { info: log, warn: log, error: log }
    : { info: log?.info?.bind(log) || (() => {}), warn: log?.warn?.bind(log) || (() => {}), error: log?.error?.bind(log) || (() => {}) };
  const runtimeDir = join(dataDir, "network", "psiphon");
  const tunnels = new Map();
  const options = { rotation: "round-robin", autoPool: false, poolSize: 4, selectedRegions: ["US", "DE"] };
  let rotationIndex = 0;
  let stickyRegion = "";

  const binaryPath = () => findPsiphonBinary({ env, platform, exists, dataDir });
  const serverListPath = join(runtimeDir, "server-list.dat");
  let serverListTask = null;

  function ensureServerList({ force = false } = {}) {
    if (!force && exists(serverListPath)) return Promise.resolve(serverListPath);
    if (serverListTask) return serverListTask;
    serverListTask = (async () => {
      let lastError = null;
      for (const url of PSIPHON_SERVER_LIST_URLS) {
        try {
          const res = await fetchImpl(url, { signal: AbortSignal.timeout(20000), headers: { "user-agent": "FreeGate-ProxyNetwork" } });
          if (!res.ok) throw new Error("HTTP " + res.status);
          const buf = Buffer.from(await res.arrayBuffer());
          const parsed = parsePsiphonServerList(buf);
          mkdirSync(runtimeDir, { recursive: true });
          writeFileSync(serverListPath, parsed.text);
          lg.info(`Psiphon server list updated (${parsed.entries} entries) from ${url}`);
          return serverListPath;
        } catch (err) {
          lastError = err;
        }
      }
      throw new Error("Psiphon server list unavailable: " + String(lastError?.message || lastError || "download failed"));
    })().finally(() => { serverListTask = null; });
    return serverListTask;
  }

  function terminate(tunnel) {
    const child = tunnel.child;
    if (!child) return;
    try {
      if (platform === "win32") spawnImpl("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
      else child.kill("SIGTERM");
    } catch {}
    tunnel.status = "stopped";
  }

  function stopSync() {
    for (const tunnel of tunnels.values()) terminate(tunnel);
    tunnels.clear();
    stickyRegion = "";
    rotationIndex = 0;
  }

  async function connectRegion(regionCode) {
    const region = String(regionCode || "").toUpperCase();
    if (!/^[A-Z]{2}$/.test(region)) throw new Error(`Invalid region code: ${region}`);
    const existing = tunnels.get(region);
    if (existing && (existing.status === "verified" || existing.status === "verifying" || existing.status === "connecting")) return existing;
    if (existing) {
      // Replace a failed/errored tunnel instead of leaking its child process.
      terminate(existing);
      tunnels.delete(region);
    }
    const binary = binaryPath();
    if (!binary) throw new Error("Psiphon client binary is not installed. Install it from Prerequisites.");
    const serverList = await ensureServerList();
    const socksPort = await freePort();
    const dir = join(runtimeDir, region);
    mkdirSync(dir, { recursive: true });
    const configPath = join(dir, "config.json");
    const config = {
      ClientPlatform: platform === "win32" ? "Windows" : "Linux",
      ClientVersion: PSIPHON_CLIENT.ClientVersion,
      PropagationChannelId: PSIPHON_CLIENT.PropagationChannelId,
      SponsorId: PSIPHON_CLIENT.SponsorId,
      ServerEntrySignaturePublicKey: PSIPHON_CLIENT.ServerEntrySignaturePublicKey,
      DataRootDirectory: dir,
      LocalSocksProxyPort: socksPort,
      DisableLocalHttpProxy: true,
      EgressRegion: region,
      EmitDiagnosticNotices: true,
    };
    writeFileSync(configPath, JSON.stringify(config, null, 2));
    try { if (platform !== "win32") chmodSync(binary, 0o755); } catch {}
    const child = spawnImpl(binary, ["-config", configPath, "-serverList", serverList], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    const tunnel = {
      region,
      status: "connecting",
      socksPort,
      socksUrl: `socks5://127.0.0.1:${socksPort}`,
      child,
      pid: child?.pid || 0,
      startedAt: Date.now(),
      lastError: "",
      latencyMs: null,
      exitIp: "",
      actualCountry: "",
      mismatch: false,
      verifiedAt: 0,
      failures: 0,
      cooldownUntil: 0,
    };
    tunnels.set(region, tunnel);
    child?.stdout?.on("data", () => {});
    child?.stderr?.on("data", () => {});
    child?.once("exit", (code) => {
      const current = tunnels.get(region);
      if (current === tunnel && tunnel.status !== "stopped") {
        tunnel.status = "error";
        tunnel.lastError = `Psiphon exited (code ${code})`;
      }
      lg.warn(`Psiphon ${region} exited (code ${code})`);
    });
    child?.once("error", (err) => {
      tunnel.status = "error";
      tunnel.lastError = String(err?.message || err);
    });
    lg.info(`Psiphon connecting ${region} on 127.0.0.1:${socksPort}`);
    const ready = await waitForPort(socksPort, 25000);
    if (!ready) {
      tunnel.status = "failed";
      tunnel.lastError = "Tunnel did not become ready in time";
      terminate(tunnel);
      throw new Error(`Psiphon ${region}: tunnel did not become ready in time`);
    }
    // A listening SOCKS port proves only that the client started. Traffic is
    // verified through the tunnel before the region is offered as an exit.
    tunnel.status = "verifying";
    lg.info(`Psiphon verifying ${region}`);
    try {
      await verifyRegion(region, { timeoutMs: 90000 });
    } catch (err) {
      throw new Error(`Psiphon ${region}: verification failed (${String(err?.message || err).slice(0, 160)})`);
    }
    return tunnel;
  }

  // Live traffic probe through the local SOCKS5 port of one tunnel: records
  // the real exit IP, GeoIP country, latency and verification timestamp.
  async function verifyRegion(regionCode, { timeoutMs = 15000, retryMs = 500 } = {}) {
    const region = String(regionCode || "").toUpperCase();
    const tunnel = tunnels.get(region);
    if (!tunnel) throw new Error("No tunnel for " + region);
    if (!tunnel.child || tunnel.child.exitCode !== null) throw new Error("Tunnel process is not running");
    tunnel.status = "verifying";
    tunnel.lastError = "";
    // The local SOCKS listener comes up before the tunnel to the Psiphon
    // network is established, so early probes get a SOCKS rejection. Retry
    // until the tunnel actually carries traffic or the deadline passes.
    const deadline = Date.now() + Math.max(1000, Number(timeoutMs) || 15000);
    let lastError = null;
    while (Date.now() < deadline) {
      if (tunnel.child.exitCode !== null) {
        lastError = new Error("Tunnel process exited");
        break;
      }
      try {
        const remaining = Math.max(1200, deadline - Date.now());
        const loc = await probeTunnelLocation(tunnel.socksUrl, { timeoutMs: Math.min(remaining, 7000) });
        tunnel.exitIp = loc.ip;
        tunnel.actualCountry = loc.country || "";
        tunnel.latencyMs = loc.ms;
        tunnel.verifiedAt = Date.now();
        tunnel.mismatch = Boolean(loc.country && loc.country.toUpperCase() !== region);
        tunnel.status = "verified";
        tunnel.lastError = "";
        lg.info(`Psiphon verified ${region}: exit ${loc.ip} (${loc.country || "?"}) ${loc.ms} ms`);
        return {
          region,
          exitIp: tunnel.exitIp,
          country: tunnel.actualCountry,
          mismatch: tunnel.mismatch,
          latencyMs: tunnel.latencyMs,
          verifiedAt: tunnel.verifiedAt,
        };
      } catch (err) {
        lastError = err;
        if (Date.now() + retryMs < deadline) await new Promise((resolve) => setTimeout(resolve, retryMs));
      }
    }
    tunnel.status = "failed";
    tunnel.latencyMs = null;
    tunnel.lastError = String(lastError?.message || lastError || "Tunnel verification timed out").slice(0, 200);
    lg.warn(`Psiphon verification failed for ${region}: ${tunnel.lastError}`);
    throw lastError || new Error("Tunnel verification timed out");
  }

  async function verifyAll(opts = {}) {
    const ids = [...tunnels.values()].filter((t) => t.child).map((t) => t.region);
    const results = await Promise.allSettled(ids.map((region) => verifyRegion(region, opts)));
    return ids.map((region, i) => ({
      region,
      ok: results[i].status === "fulfilled",
      error: results[i].status === "rejected" ? String(results[i].reason?.message || results[i].reason) : "",
    }));
  }

  async function connectRegions(regions) {
    const list = Array.isArray(regions) ? regions : options.selectedRegions;
    const unique = [...new Set(list.map((r) => String(r || "").toUpperCase()).filter((r) => /^[A-Z]{2}$/.test(r)))];
    // Establish regions concurrently so selecting several regions does not
    // multiply the tunneling wait time.
    return Promise.all(unique.map(async (region) => {
      try { await connectRegion(region); return { region, ok: true }; }
      catch (err) { return { region, ok: false, error: String(err?.message || err) }; }
    }));
  }

  function disconnectRegion(regionCode) {
    const region = String(regionCode || "").toUpperCase();
    const tunnel = tunnels.get(region);
    if (!tunnel) return false;
    terminate(tunnel);
    tunnels.delete(region);
    if (stickyRegion === region) stickyRegion = "";
    return true;
  }

  function connectedTunnels() {
    return [...tunnels.values()].filter((t) => t.status === "verified");
  }

  // Pick the next exit according to the rotation mode. Exits in cooldown
  // (recently failed) are skipped until the cooldown expires.
  function nextExit() {
    const now = Date.now();
    const usable = connectedTunnels().filter((t) => t.cooldownUntil <= now);
    if (!usable.length) return null;
    usable.sort((a, b) => a.region.localeCompare(b.region));
    if (options.rotation === "sticky") {
      if (stickyRegion) {
        const current = usable.find((t) => t.region === stickyRegion);
        if (current) return { region: current.region, socksUrl: current.socksUrl, exitIp: current.exitIp || "" };
      }
      const first = usable[0];
      stickyRegion = first.region;
      return { region: first.region, socksUrl: first.socksUrl, exitIp: first.exitIp || "" };
    }
    if (options.autoPool) {
      const best = [...usable].sort((a, b) => (a.latencyMs == null ? 999999 : a.latencyMs) - (b.latencyMs == null ? 999999 : b.latencyMs))[0];
      return { region: best.region, socksUrl: best.socksUrl, exitIp: best.exitIp || "" };
    }
    const pick = usable[rotationIndex % usable.length];
    rotationIndex += 1;
    return { region: pick.region, socksUrl: pick.socksUrl, exitIp: pick.exitIp || "" };
  }

  function markFailure(regionCode, cooldownMs = 60000) {
    const tunnel = tunnels.get(String(regionCode || "").toUpperCase());
    if (!tunnel) return false;
    tunnel.failures += 1;
    tunnel.cooldownUntil = Date.now() + Math.max(5000, cooldownMs);
    return true;
  }

  async function updateServers() {
    // Download and replace the cached server list from the official Psiphon
    // endpoint; the next tunnel start picks up the refreshed entries.
    const path = await ensureServerList({ force: true });
    return path;
  }

  function setOptions(patch = {}) {
    if (["round-robin", "sticky"].includes(patch.rotation)) {
      options.rotation = patch.rotation;
      if (patch.rotation !== "sticky") stickyRegion = "";
    }
    if (typeof patch.autoPool === "boolean") options.autoPool = patch.autoPool;
    if (Number.isFinite(Number(patch.poolSize))) options.poolSize = Math.max(1, Math.min(12, Math.round(Number(patch.poolSize))));
    if (Array.isArray(patch.selectedRegions)) {
      options.selectedRegions = [...new Set(patch.selectedRegions.map((r) => String(r || "").toUpperCase()).filter((r) => REGION_CODES.has(r)))];
    }
    return getOptions();
  }

  function getOptions() {
    return { ...options, selectedRegions: [...options.selectedRegions] };
  }

  function snapshot() {
    const binary = binaryPath();
    const regionRows = PSIPHON_REGIONS.map(([code, name]) => {
      const t = tunnels.get(code);
      return {
        code,
        name,
        status: t ? t.status : "idle",
        latencyMs: t?.latencyMs ?? null,
        exitIp: t?.exitIp || "",
        actualCountry: t?.actualCountry || "",
        mismatch: Boolean(t?.mismatch),
        verifiedAt: t?.verifiedAt || 0,
        error: t?.lastError || "",
        cooling: Boolean(t && t.cooldownUntil > Date.now()),
        selected: options.selectedRegions.includes(code),
      };
    });
    return {
      binaryInstalled: Boolean(binary),
      binaryPath: binary || "",
      downloadUrl: psiphonDownloadUrl(platform),
      setupLink: PSIPHON_SETUP_LINK,
      regions: regionRows,
      tunnels: [...tunnels.values()].map((t) => ({
        region: t.region, status: t.status, socksUrl: t.socksUrl, socksPort: t.socksPort,
        latencyMs: t.latencyMs, exitIp: t.exitIp, actualCountry: t.actualCountry || "",
        mismatch: Boolean(t.mismatch), verifiedAt: t.verifiedAt || 0,
        lastError: t.lastError, pid: t.pid, cooling: Boolean(t.cooldownUntil > Date.now()),
      })),
      connected: connectedTunnels().length,
      rotation: options.rotation,
      autoPool: options.autoPool,
      poolSize: options.poolSize,
      selectedRegions: [...options.selectedRegions],
    };
  }

  return {
    binaryPath, connectRegion, connectRegions, disconnectRegion, disconnectAll: stopSync, stopSync,
    nextExit, markFailure, setOptions, getOptions, updateServers, snapshot, connectedTunnels, verifyRegion, verifyAll,
  };
}
