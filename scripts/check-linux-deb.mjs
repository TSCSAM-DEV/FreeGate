// Verifies the built Linux .deb is self-contained and meets the GLIBC 2.17
// baseline (Ubuntu 18.04+) using the bundled Node 16 runtime.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const ROOT = join(import.meta.dirname, "..");
const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
const deb = join(ROOT, "dist", `FreeGate-${pkg.version}-linux-amd64.deb`);
if (!existsSync(deb)) throw new Error("Missing " + deb);

const list = spawnSync("dpkg-deb", ["-c", deb], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
if (list.status !== 0) throw new Error("dpkg-deb -c failed");
const text = list.stdout;
for (const needed of ["opt/freegate/runtime/node/bin/node", "opt/freegate/src/entry.cjs", "opt/freegate/src/daemon.js", "opt/freegate/renderer/index.html", "opt/freegate/renderer/login.html", "usr/bin/freegate", "etc/xdg/autostart/freegate.desktop"]) {
  if (!text.includes(needed)) throw new Error("Package is missing " + needed);
}
if (/electron/i.test(text)) throw new Error("Package still contains Electron files");

const tmp = join(ROOT, "dist", "check-deb");
spawnSync("rm", ["-rf", tmp]);
spawnSync("mkdir", ["-p", tmp]);
const ex = spawnSync("dpkg-deb", ["-x", deb, tmp], { encoding: "utf8" });
if (ex.status !== 0) throw new Error("dpkg-deb -x failed");
const node = join(tmp, "opt/freegate/runtime/node/bin/node");
const objdump = spawnSync("objdump", ["-T", node], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
const versions = [...objdump.stdout.matchAll(/GLIBC_(\d+(?:\.\d+)+)/g)].map((m) => m[1]);
const sorted = versions.sort((a, b) => {
  const x = a.split(".").map(Number); const y = b.split(".").map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0);
  return 0;
});
const max = sorted.at(-1) || "0";
console.log("Bundled Node runtime GLIBC:", max);
if (max !== "2.17" && sorted.some((v) => Number(v) > 2.17)) {
  // Compare numeric minor/patch properly
  const cmp = (a, b) => { const x = a.split(".").map(Number); const y = b.split(".").map(Number); for (let i = 0; i < Math.max(x.length, y.length); i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0); } return 0; };
  if (cmp(max, "2.17") > 0) throw new Error(`Bundled Node requires GLIBC ${max}; baseline is 2.17`);
}
const size = statSync(deb).size;
console.log(`Linux package verified: ${deb} (${(size / 1024 / 1024).toFixed(1)} MB)`);
