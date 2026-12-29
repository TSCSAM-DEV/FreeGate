// Builds Windows outputs with a bundled Node.js runtime:
//   - FreeGate-<ver>-win-x64-setup.exe      (NSIS installer)
//   - FreeGate-<ver>-win-x64-portable.exe   (portable, writes nothing to registry)
// No Electron. The app is a Node.js daemon that opens the local web panel.

import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { ensureNodeRuntime } from "./build-runtime.mjs";

const ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
const VERSION = pkg.version;
const WORK = join(ROOT, "dist", "win-build");
const APP = join(WORK, "app");
const NSIS_MAKENSIS = join(process.env.HOME, ".cache/electron-builder/nsis-3.0.4.1/nsis-3.0.4.1-1mx3n/linux/makensis");
const NSIS_STUBS = join(process.env.HOME, ".cache/electron-builder/nsis-3.0.4.1/nsis-3.0.4.1-1mx3n");

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: "utf8", ...opts });
  if (r.status !== 0) throw new Error(`${cmd} failed: ${r.stderr || r.stdout}`);
  return r.stdout;
}

rmSync(WORK, { recursive: true, force: true });
mkdirSync(APP, { recursive: true });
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
  for (const dep of Object.keys(JSON.parse(readFileSync(join(ROOT, "node_modules", "undici", "package.json"), "utf8")).dependencies || {})) {
    const depDir = join(ROOT, "node_modules", dep);
    if (existsSync(depDir)) cpSync(depDir, join(APP, "node_modules", dep), { recursive: true });
  }
}
const runtime = await ensureNodeRuntime({ platform: "win32", arch: "x64" });
mkdirSync(join(APP, "runtime", "node"), { recursive: true });
cpSync(runtime.dir, join(APP, "runtime", "node"), { recursive: true });

writeFileSync(join(APP, "FreeGate.cmd"), `@echo off\r
setlocal\r
set "ROOT=%~dp0"\r
set "FREEGATE_ROOT=%ROOT%"\r
set "FREEGATE_AUTOSTART_EXEC=%ROOT%FreeGate.cmd"\r
"%ROOT%runtime\\node\\node.exe" "%ROOT%src\\entry.cjs" %*\r
`);
writeFileSync(join(APP, "FreeGate.lnk.note"), "Shortcut points to FreeGate.cmd via NSIS installer");

// Build installer with NSIS (silent install to %LOCALAPPDATA%\\FreeGate).
const nsi = `Unicode true
!include "MUI2.nsh"
Name "FreeGate"
OutFile "${join(ROOT, "dist", `FreeGate-${VERSION}-win-x64-setup.exe`).replace(/\\/g, "/")}"
InstallDir "$LOCALAPPDATA\\FreeGate"
RequestExecutionLevel user
!define MUI_ABORTWARNING
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"
Section "Install"
  SetOutPath "$INSTDIR"
  File /r "${APP.replace(/\\/g, "/")}\\*.*"
  CreateShortCut "$SMPROGRAMS\\FreeGate.lnk" "$INSTDIR\\FreeGate.cmd" "" "$INSTDIR\\assets\\icon.ico" 0
  CreateShortCut "$DESKTOP\\FreeGate.lnk" "$INSTDIR\\FreeGate.cmd" "" "$INSTDIR\\assets\\icon.ico" 0
  WriteUninstaller "$INSTDIR\\uninstall.exe"
  ; Register per-user logon autostart (no admin required).
  WriteRegStr HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Run" "FreeGate" '"$INSTDIR\\runtime\\node\\node.exe" "$INSTDIR\\src\\entry.cjs" --autostart-check'
  ; Launch the daemon and open the browser panel after install.
  Exec '"$INSTDIR\\runtime\\node\\node.exe" "$INSTDIR\\src\\entry.cjs"'
SectionEnd
Section "Uninstall"
  Delete "$SMPROGRAMS\\FreeGate.lnk"
  Delete "$DESKTOP\\FreeGate.lnk"
  DeleteRegValue HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Run" "FreeGate"
  RMDir /r "$INSTDIR"
SectionEnd
`;
writeFileSync(join(WORK, "installer.nsi"), nsi);

const makensis = existsSync(NSIS_MAKENSIS) ? NSIS_MAKENSIS : "makensis";
if (makensis === "makensis") throw new Error("cached NSIS makensis not found");
run(makensis, [join(WORK, "installer.nsi")], { env: { ...process.env, NSISDIR: NSIS_STUBS } });
const setup = join(ROOT, "dist", `FreeGate-${VERSION}-win-x64-setup.exe`);
if (!existsSync(setup)) throw new Error("setup exe missing");

// Portable exe: self-extracting 7z SFX or a zip-to-exe. Use 7z SFX stub if available.
const sevenZip = join(process.env.HOME, ".cache/electron-builder/7zip@1.0.0/7zip-linux-x64-16wjr/bin/7zz");
const portableExe = join(ROOT, "dist", `FreeGate-${VERSION}-win-x64-portable.exe`);
const sfxDir = join(WORK, "sfx");
mkdirSync(sfxDir, { recursive: true });
cpSync(APP, join(sfxDir, "FreeGate"), { recursive: true });
writeFileSync(join(sfxDir, "run.bat"), `@echo off\r
start "" "%~dp0FreeGate\\FreeGate.cmd"\r
`);
// 7-Zip SFX stub requires Windows binary; use electron-builder's cached NSIS? Simpler: build NSIS portable exe that extracts to temp and runs.
const portableNsi = `Unicode true
Name "FreeGate Portable"
OutFile "${portableExe.replace(/\\/g, "/")}"
InstallDir "$TEMP\\FreeGatePortable"
RequestExecutionLevel user
SilentInstall silent
Section "Run"
  SetOutPath "$INSTDIR"
  File /r "${APP.replace(/\\/g, "/")}\\*.*"
  Exec '"$INSTDIR\\runtime\\node\\node.exe" "$INSTDIR\\src\\entry.cjs"'
  ; remove extraction after 30s
  InitPluginsDir
SectionEnd
`;
writeFileSync(join(WORK, "portable.nsi"), portableNsi);
run(makensis, [join(WORK, "portable.nsi")], { env: { ...process.env, NSISDIR: NSIS_STUBS } });
if (!existsSync(portableExe)) throw new Error("portable exe missing");
for (const f of [setup, portableExe]) console.log("Built", f, (statSync(f).size / 1024 / 1024).toFixed(1), "MB");
