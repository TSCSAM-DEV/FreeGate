import { randomUUID } from "node:crypto";

const MAX = 400;

export function createLogger(emit) {
  const entries = [];
  function log(level, message, extra = {}) {
    const entry = {
      id: randomUUID(),
      at: new Date().toISOString(),
      level,
      message,
      ...extra,
    };
    entries.push(entry);
    if (entries.length > MAX) entries.shift();
    try {
      emit?.("log", entry);
    } catch {}
    return entry;
  }
  return {
    entries,
    info: (m, x) => log("info", m, x),
    warn: (m, x) => log("warn", m, x),
    error: (m, x) => log("error", m, x),
    request: (id, provider, ms, extra = {}) => {
      const parts = String(provider || "").split(" / ");
      const prov = parts[0] || "";
      const acc = parts[1] || "";
      return log(extra.failed ? "error" : extra.fallback ? "warn" : "info",
        extra.failed ? "Request failed" : extra.fallback ? "Fallback" : "Request", {
          requestId: id,
          providerId: extra.providerId || "",
          provider: prov || provider,
          account: acc || extra.account || "",
          ms,
          ...extra,
        });
    },
    list: () => entries.slice(),
    clear: () => {
      entries.length = 0;
      emit?.("logs", []);
    },
  };
}
