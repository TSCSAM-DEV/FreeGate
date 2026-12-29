import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const taskName = "FreeGate";

export function shouldStartFromAutostart(argv, state) {
  return !argv.includes("--autostart-check") || state?.autoStart === true;
}

function runSchtasks(args) {
  const result = spawnSync("schtasks", args, { encoding: "utf8", windowsHide: true });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const detail = String(result.stderr || result.stdout || "").trim();
    throw new Error(detail || `schtasks exited with code ${result.status}`);
  }
  return true;
}

function autostartCommand() {
  const explicit = process.env.FREEGATE_AUTOSTART_EXEC;
  if (explicit) return `"${explicit}" --autostart-check`;
  // Packaged runtime or plain `node src/entry.cjs`.
  if (process.env.FREEGATE_ROOT) return `"${process.execPath}" "${join(process.env.FREEGATE_ROOT, "src", "entry.cjs")}" --autostart-check`;
  return `"${process.execPath}" "${join(process.cwd(), "src", "entry.cjs")}" --autostart-check`;
}

export function enableAutostart() {
  const command = autostartCommand();
  if (process.platform === "win32") {
    return runSchtasks([
      "/Create", "/TN", taskName, "/TR", command,
      "/SC", "ONLOGON", "/F", "/RL", "LIMITED",
    ]);
  }
  const dir = join(process.env.HOME || homedir(), ".config", "autostart");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "freegate.desktop"), `[Desktop Entry]
Type=Application
Name=FreeGate
Comment=Local OpenAI-compatible proxy with browser panel
Exec=${command}
Terminal=false
Categories=Utility;
X-GNOME-Autostart-enabled=true
`, "utf8");
  return true;
}

export function disableAutostart() {
  if (process.platform === "win32") {
    const query = spawnSync("schtasks", ["/Query", "/TN", taskName], { encoding: "utf8", windowsHide: true });
    if (query.error) throw query.error;
    if (query.status !== 0) {
      const detail = String(query.stderr || query.stdout || "");
      if (/0x80070002|cannot find|not found|does not exist/i.test(detail)) return true;
      throw new Error(detail.trim() || `schtasks exited with code ${query.status}`);
    }
    return runSchtasks(["/Delete", "/TN", taskName, "/F"]);
  }
  const file = join(process.env.HOME || homedir(), ".config", "autostart", "freegate.desktop");
  if (existsSync(file)) unlinkSync(file);
  return true;
}
