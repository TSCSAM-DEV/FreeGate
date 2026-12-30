// Runtime compatibility shims for the bundled Node.js 16 runtime. On modern
// Node.js every global below already exists, so this file is a no-op. Nothing
// in the vendored WorkBuddy proxy is changed: the shims are installed before
// the child process loads its entry script.
"use strict";

const webStreams = ["ReadableStream", "WritableStream", "TransformStream", "TextDecoderStream", "TextEncoderStream", "ByteLengthQueuingStrategy", "CountQueuingStrategy"];
try {
  const web = require("node:stream/web");
  for (const key of webStreams) {
    if (!globalThis[key] && web[key]) globalThis[key] = web[key];
  }
} catch {}

const fetchGlobals = ["fetch", "Headers", "Request", "Response", "FormData", "File"];
if (fetchGlobals.some((key) => typeof globalThis[key] !== "function")) {
  const undici = require("undici");
  for (const key of fetchGlobals) {
    if (!globalThis[key] && undici[key]) globalThis[key] = undici[key];
  }
}
// Node 16 has global AbortController but no AbortSignal.timeout; undici's
// fetch rejects immediately when passed one, so provide the standard helper.
if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout !== "function") {
  AbortSignal.timeout = function timeout(ms) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error("The operation timed out")), ms);
    timer.unref?.();
    const signal = controller.signal;
    if (typeof signal.addEventListener === "function") {
      signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
    }
    return signal;
  };
}

if (typeof AbortSignal !== "undefined" && typeof AbortSignal.any !== "function") {
  AbortSignal.any = function any(signals) {
    const controller = new AbortController();
    const list = Array.from(signals || []);
    for (const signal of list) {
      if (signal && signal.aborted) {
        controller.abort(signal.reason);
        return controller.signal;
      }
    }
    const listeners = [];
    const cleanup = () => {
      for (const [signal, fn] of listeners) {
        try { signal.removeEventListener("abort", fn); } catch {}
      }
    };
    for (const signal of list) {
      if (!signal || typeof signal.addEventListener !== "function") continue;
      const fn = () => {
        cleanup();
        controller.abort(signal.reason);
      };
      listeners.push([signal, fn]);
      signal.addEventListener("abort", fn, { once: true });
    }
    return controller.signal;
  };
}
