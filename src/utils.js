import { timingSafeEqual } from "node:crypto";

export function safeEqual(a, b) {
  const x = Buffer.from(String(a || ""));
  const y = Buffer.from(String(b || ""));
  if (x.length !== y.length || x.length === 0) return false;
  return timingSafeEqual(x, y);
}

export function isRateLimited(status, text = "") {
  if (status === 429) return true;
  const s = String(text || "").toLowerCase();
  return (
    /quota|rate.?limit|too many requests|insufficient|exhausted|request.?limit|per.?minute|s?homage|soma|limit reached|free.?usage.?limit|daily.?limit|余额不足|配额|限流/.test(s)
  );
}

export function isUnavailable(status, text = "") {
  if (status === 401 || status === 403 || status === 408 || status >= 500) return true;
  const s = String(text || "").toLowerCase();
  return /unavailable|timeout|timed out|network|connect|offline|unauthorized/.test(s);
}

export function retryAfterMs(headers, text = "") {
  const ra = headers?.get?.("retry-after");
  if (ra) {
    const n = Number(ra);
    if (Number.isFinite(n) && n > 0) return n * 1000;
    const date = Date.parse(ra);
    if (Number.isFinite(date)) return Math.max(0, date - Date.now());
  }
  const m = String(text || "").match(/(?:retry in|reset (?:at|in)|after)\s*(\d+)\s*(s|sec|second|m|min|minute|h|hour)?/i);
  if (m) {
    const n = Number(m[1]);
    const unit = (m[2] || "s").toLowerCase();
    const mult = unit.startsWith("h") ? 3600000 : unit.startsWith("m") ? 60000 : 1000;
    return n * mult;
  }
  return 0;
}

export function readJsonBody(req, limit = 64 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const parts = [];
    let size = 0;
    let tooBig = false;
    req.on("data", (c) => {
      size += c.length;
      if (size > limit) {
        tooBig = true;
        parts.length = 0;
        return;
      }
      if (!tooBig) parts.push(c);
    });
    req.on("end", () => {
      if (tooBig) {
        const e = new Error("request body too large");
        e.status = 413;
        return reject(e);
      }
      const buf = Buffer.concat(parts);
      if (!buf.length) return resolve({});
      try {
        resolve(JSON.parse(buf.toString("utf8")));
      } catch (err) {
        const e = new Error("invalid JSON body: " + err.message);
        e.status = 400;
        reject(e);
      }
    });
    req.on("error", reject);
  });
}

export function sseError(message, status = 502) {
  return `data: ${JSON.stringify({ error: { message, type: "server_error", code: status } })}\n\ndata: [DONE]\n\n`;
}

export function jsonError(res, status, message, type = "server_error", code = null) {
  if (res.headersSent) return res.end();
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": "*",
  });
  res.end(JSON.stringify({ error: { message, type, code } }));
}

export const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, x-api-key, *",
  "Access-Control-Expose-Headers": "*",
};

export const STREAM_HEADERS = {
  "Content-Type": "text/event-stream; charset=utf-8",
  "Cache-Control": "no-cache, no-transform",
  Connection: "keep-alive",
  "X-Accel-Buffering": "no",
  ...CORS,
};

// Rewrite only the model name; upstream errors and the harness never see
// provider-specific identifiers in a successful answer.
export function rewriteModelFields(chunk, model) {
  const out = { ...chunk, model };
  if (Array.isArray(out.choices)) {
    out.choices = out.choices.map((c) => (c?.delta?.model || c?.message?.model ? { ...c } : c));
    for (const c of out.choices) {
      if (c?.delta && "model" in c.delta) delete c.delta.model;
      if (c?.message && "model" in c.message) delete c.message.model;
    }
  }
  return out;
}

// Pipe an upstream SSE stream through a model-name rewriter frame by frame,
// with a keep-alive comment so silent prefills do not trip client timeouts.
// `onUsage` receives the final usage block when the upstream sends one.
export async function pipeSse(upstreamBody, res, { model, signal, fallback, onFirstByte, onUsage, transformFrame } = {}) {
  const reader = upstreamBody.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let sent = false;
  let bytesWritten = 0;
  let usage = null;
  const beat = () => {
    if (!res.destroyed && !res.writableEnded) {
      try {
        res.write(": keep-alive\n\n");
      } catch {}
    }
  };
  const heartbeat = setInterval(beat, 15000);
  heartbeat.unref?.();
  const write = (text) => {
    if (res.destroyed || res.writableEnded) return;
    res.write(text);
    bytesWritten += text.length;
    if (!sent) {
      sent = true;
      onFirstByte?.();
    }
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, idx).replace(/\r$/, "");
        buffer = buffer.slice(idx + 1);
        if (line.startsWith("data:")) {
          const payload = line.slice(5).trim();
          if (payload === "[DONE]") {
            write("data: [DONE]\n\n");
            continue;
          }
          if (!payload) continue;
          let obj;
          try {
            obj = JSON.parse(payload);
          } catch {
            write(line + "\n");
            continue;
          }
          if (obj?.error) {
            throw new Error(obj.error.message || JSON.stringify(obj.error));
          }
          if (obj?.usage) usage = obj.usage;
          const rewritten = transformFrame ? transformFrame(obj, model) : rewriteModelFields(obj, model);
          write("data: " + JSON.stringify(rewritten) + "\n\n");
        } else if (line.trim()) {
          write(line + "\n");
        }
      }
    }
    if (buffer.trim()) {
      const line = buffer.trim();
      if (line.startsWith("data:")) {
        const payload = line.slice(5).trim();
        if (payload && payload !== "[DONE]") {
          try {
            const parsed = JSON.parse(payload);
            if (parsed?.usage) usage = parsed.usage;
            write("data: " + JSON.stringify(transformFrame ? transformFrame(parsed, model) : rewriteModelFields(parsed, model)) + "\n\n");
          } catch {
            write(line + "\n");
          }
        } else if (payload === "[DONE]") write("data: [DONE]\n\n");
      } else write(line + "\n");
    }
    if (usage) onUsage?.(usage);
    if (!sent) {
      if (fallback) {
        const text = await fallback();
        write(text);
      } else {
        write("data: [DONE]\n\n");
      }
    }
  } catch (err) {
    if (signal?.aborted) return;
    if (!sent && fallback) {
      try {
        const text = await fallback();
        write(text);
      } catch {}
    } else if (!res.destroyed && !res.writableEnded) {
      write(sseError(err.message || "upstream stream failed"));
    }
  } finally {
    clearInterval(heartbeat);
    if (!res.destroyed && !res.writableEnded) res.end();
    try {
      await reader.cancel().catch(() => {});
    } catch {}
  }
  return bytesWritten;
}
