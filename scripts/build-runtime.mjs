// Downloads and extracts a pinned Node.js runtime for the target OS/architecture.
// Used by build scripts so the released package is self-contained.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync, copyFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";

const NODE_VERSION = "16.20.2";
const CACHE_DIR = join(process.env.HOME || tmpdir(), ".cache", "freegate-node");

function download(url, out) {
  const res = spawnSync("curl", ["-fsSL", "--retry", "2", "-o", out, url], { encoding: "utf8" });
  if (res.status !== 0) throw new Error(`download failed: ${url}\n${res.stderr}`);
}

export async function ensureNodeRuntime({ platform, arch = "x64" }) {
  const key = platform === "win32" ? `win-${arch}` : `linux-${arch}`;
  const dir = join(CACHE_DIR, `node-${NODE_VERSION}-${key}`);
  const nodeBin = platform === "win32" ? join(dir, "node.exe") : join(dir, "bin", "node");
  if (existsSync(nodeBin)) return { dir, nodeBin };
  mkdirSync(CACHE_DIR, { recursive: true });
  const base = `https://nodejs.org/dist/v${NODE_VERSION}`;
  if (platform === "win32") {
    const name = `node-v${NODE_VERSION}-win-${arch}.zip`;
    const zip = join(CACHE_DIR, name);
    if (!existsSync(zip)) download(`${base}/${name}`, zip);
    mkdirSync(dir, { recursive: true });
    const r = spawnSync("unzip", ["-q", "-o", zip, "-d", dir], { encoding: "utf8" });
    if (r.status !== 0) throw new Error("unzip failed: " + r.stderr);
    const inner = join(dir, `node-v${NODE_VERSION}-win-${arch}`, "node.exe");
    if (!existsSync(inner)) throw new Error("node.exe missing after extraction");
    copyFileSync(inner, nodeBin);
    for (const f of readdirSync(join(dir, `node-v${NODE_VERSION}-win-${arch}`))) {
      if (f.endsWith(".dll") || f.endsWith(".exe")) {
        const src = join(dir, `node-v${NODE_VERSION}-win-${arch}`, f);
        const dst = join(dir, f);
        if (src !== dst && statSync(src).isFile()) copyFileSync(src, dst);
      }
    }
    return { dir, nodeBin };
  }
  const name = `node-v${NODE_VERSION}-linux-${arch}.tar.xz`;
  const tar = join(CACHE_DIR, name);
  if (!existsSync(tar)) download(`${base}/${name}`, tar);
  mkdirSync(dir, { recursive: true });
  const r = spawnSync("tar", ["-xJf", tar, "-C", dir, "--strip-components=1"], { encoding: "utf8" });
  if (r.status !== 0) throw new Error("tar failed: " + r.stderr);
  try { chmodSync(nodeBin, 0o755); } catch {}
  return { dir, nodeBin };
}
