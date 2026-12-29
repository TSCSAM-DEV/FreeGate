// Builds a single self-contained Debian package for Linux (x64) with a bundled
// Node 16 runtime (GLIBC 2.17 baseline, Ubuntu 18.04+). No Electron.
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync, chmodSync } from "node:fs";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { ensureNodeRuntime } from "./build-runtime.mjs";

const ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
const VERSION = pkg.version;
const WORK = join(ROOT, "dist", "linux-build");
const PKG = join(WORK, "freegate");
const OUT = join(ROOT, "dist", `FreeGate-${VERSION}-linux-amd64.deb`);

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: "utf8", ...opts });
  if (r.status !== 0) throw new Error(`${cmd} failed: ${r.stderr || r.stdout}`);
  return r.stdout;
}

rmSync(WORK, { recursive: true, force: true });
mkdirSync(join(PKG, "opt", "freegate"), { recursive: true });
mkdirSync(join(PKG, "usr", "bin"), { recursive: true });
mkdirSync(join(PKG, "etc", "xdg", "autostart"), { recursive: true });
mkdirSync(join(PKG, "DEBIAN"), { recursive: true });

const APP = join(PKG, "opt", "freegate");
cpSync(join(ROOT, "src"), join(APP, "src"), { recursive: true });
cpSync(join(ROOT, "renderer"), join(APP, "renderer"), { recursive: true });
cpSync(join(ROOT, "vendor"), join(APP, "vendor"), {
    recursive: true,
    filter: (src) => !/[\\/]vendor[\\/]workbuddy-proxy[\\/]dist(?:[\\/]|$)/.test(src),
  });
cpSync(join(ROOT, "assets"), join(APP, "assets"), { recursive: true });
cpSync(join(ROOT, "package.json"), join(APP, "package.json"));
if (existsSync(join(ROOT, "node_modules", "undici"))) {
  mkdirSync(join(APP, "node_modules"), { recursive: true });
  cpSync(join(ROOT, "node_modules", "undici"), join(APP, "node_modules", "undici"), { recursive: true });
  const undiciPkg = JSON.parse(readFileSync(join(ROOT, "node_modules", "undici", "package.json"), "utf8"));
  for (const dep of Object.keys(undiciPkg.dependencies || {})) {
    const depDir = join(ROOT, "node_modules", dep);
    if (existsSync(depDir)) cpSync(depDir, join(APP, "node_modules", dep), { recursive: true });
  }
}
cpSync(join(ROOT, "scripts", "launch.sh"), join(APP, "launch.sh"));
chmodSync(join(APP, "launch.sh"), 0o755);

const runtime = await ensureNodeRuntime({ platform: "linux", arch: "x64" });
mkdirSync(join(APP, "runtime", "node", "bin"), { recursive: true });
cpSync(runtime.nodeBin, join(APP, "runtime", "node", "bin", "node"));
chmodSync(join(APP, "runtime", "node", "bin", "node"), 0o755);

// Persistent launcher on PATH.
const launcher = `#!/bin/sh
exec /opt/freegate/launch.sh "$@"
`;
writeFileSync(join(PKG, "usr", "bin", "freegate"), launcher, { mode: 0o755 });

// Autostart entry (per-user XDG session; the daemon checks saved preference).
writeFileSync(join(PKG, "etc", "xdg", "autostart", "freegate.desktop"), `[Desktop Entry]
Type=Application
Name=FreeGate
Comment=Local OpenAI-compatible proxy with browser panel
Exec=/opt/freegate/launch.sh --autostart-check
Terminal=false
Categories=Utility;
X-GNOME-Autostart-enabled=true
`);

// App icon and desktop launcher.
mkdirSync(join(PKG, "usr", "share", "applications"), { recursive: true });
mkdirSync(join(PKG, "usr", "share", "icons", "hicolor", "256x256", "apps"), { recursive: true });
cpSync(join(ROOT, "assets", "icon-256.png"), join(PKG, "usr", "share", "icons", "hicolor", "256x256", "apps", "freegate.png"));
writeFileSync(join(PKG, "usr", "share", "applications", "freegate.desktop"), `[Desktop Entry]
Type=Application
Name=FreeGate
Comment=Local OpenAI-compatible proxy with browser panel
Exec=/opt/freegate/launch.sh
Icon=freegate
Terminal=false
Categories=Utility;
`);

const installedSize = Number(run("du", ["-sk", APP]).split(/\s+/)[0]);
writeFileSync(join(PKG, "DEBIAN", "control"), `Package: freegate
Version: ${VERSION}
Section: utils
Priority: optional
Architecture: amd64
Installed-Size: ${installedSize}
Maintainer: TSCSAM <TSCSAM-DEV@users.noreply.github.com>
Description: Local OpenAI-compatible proxy with a local web panel.
 Bundles its own Node.js runtime and serves the proxy and Persian RTL panel
 on 127.0.0.1 with English and Persian web panel. No Electron, no desktop window.
`);

writeFileSync(join(PKG, "DEBIAN", "postinst"), `#!/bin/sh
set -e
if command -v update-desktop-database >/dev/null 2>&1; then update-desktop-database /usr/share/applications || true; fi
if command -v gtk-update-icon-cache >/dev/null 2>&1; then gtk-update-icon-cache -f /usr/share/icons/hicolor || true; fi
# Preserve existing user preference: do not enable autostart unconditionally.
exit 0
`, { mode: 0o755 });
writeFileSync(join(PKG, "DEBIAN", "postrm"), `#!/bin/sh
set -e
if [ "$1" = "purge" ] || [ "$1" = "remove" ]; then
  rm -f /etc/xdg/autostart/freegate.desktop
  rm -f /usr/share/applications/freegate.desktop
  rm -f /usr/share/icons/hicolor/256x256/apps/freegate.png
fi
exit 0
`, { mode: 0o755 });

run("dpkg-deb", ["--build", "--root-owner-group", PKG, OUT]);
if (!existsSync(OUT) || statSync(OUT).size === 0) throw new Error("deb output missing");
console.log("Built", OUT, (statSync(OUT).size / 1024 / 1024).toFixed(1), "MB");
