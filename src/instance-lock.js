import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

function processExists(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}

export function acquireInstanceLock(dataDirectory) {
  mkdirSync(dataDirectory, { recursive: true, mode: 0o700 });
  const file = join(dataDirectory, "daemon.lock");
  const token = randomUUID();
  const record = JSON.stringify({ pid: process.pid, token, startedAt: Date.now() });

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      writeFileSync(file, record, { flag: "wx", mode: 0o600 });
      let released = false;
      return {
        file,
        release() {
          if (released) return;
          released = true;
          try {
            if (readFileSync(file, "utf8") === record) unlinkSync(file);
          } catch {}
        },
      };
    } catch (err) {
      if (err?.code !== "EEXIST") throw err;
      let old = "";
      let pid = 0;
      try {
        old = readFileSync(file, "utf8");
        pid = Number(JSON.parse(old)?.pid) || 0;
      } catch {}
      if (pid && processExists(pid)) return null;
      try {
        if (existsSync(file) && readFileSync(file, "utf8") === old) unlinkSync(file);
      } catch {}
    }
  }
  return null;
}
