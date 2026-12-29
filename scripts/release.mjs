import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const ROOT = join(import.meta.dirname, "..");
const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
const v = pkg.version;

const artifacts = [
  `dist/FreeGate-${v}-linux-amd64.deb`,
  `dist/FreeGate-${v}-win-x64-setup.exe`,
  `dist/FreeGate-${v}-win-x64-portable.exe`,
];

for (const step of ["test", "build:linux", "check:linux-compat", "build:win"]) {
  console.log("RUN", step);
  const result = spawnSync("npm", ["run", step], { cwd: ROOT, stdio: "inherit", shell: process.platform === "win32" });
  if (result.status !== 0) process.exit(result.status || 1);
}

let ok = true;
const lines = [];
for (const artifact of artifacts) {
  const path = join(ROOT, artifact);
  if (!existsSync(path)) {
    console.error("MISSING", artifact);
    ok = false;
    continue;
  }
  const size = statSync(path).size;
  const hash = createHash("sha256").update(readFileSync(path)).digest("hex");
  console.log("OK", artifact, (size / 1024 / 1024).toFixed(1) + " MB", hash.slice(0, 16) + "…");
  lines.push(`${hash}  ${artifact.split("/").pop()}`);
}
if (!ok) process.exit(1);
writeFileSync(join(ROOT, "dist", `FreeGate-${v}-SHA256SUMS.txt`), lines.join("\n") + "\n");
console.log("All three release artifacts are ready.");
