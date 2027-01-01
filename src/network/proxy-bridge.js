// Local HTTP proxy bridge for relay exits. Serverless relays can forward
// HTTP requests (method, headers, status, body, streaming) but cannot carry
// raw TCP tunnels such as CONNECT / WebSocket, so CONNECT is answered with an
// explicit diagnostic instead of failing silently.
import { createServer } from "node:http";
import { relayFetch } from "./relays.js";

const MAX_BODY = 16 * 1024 * 1024;

export function createRelayBridge({ getRelay, log = () => {} } = {}) {
  let server = null;
  let port = 0;
  const diagnostics = { forwarded: 0, connectDenied: 0, errors: 0, lastError: "", lastConnectDeniedAt: 0 };

  async function handle(req, res) {
    const relay = typeof getRelay === "function" ? getRelay() : getRelay;
    if (req.method === "CONNECT") {
      diagnostics.connectDenied += 1;
      diagnostics.lastConnectDeniedAt = Date.now();
      diagnostics.lastError = "CONNECT tunnels are not supported by HTTP relays";
      log("relay bridge: CONNECT denied (relays forward HTTP only; use Psiphon or a SOCKS/HTTP proxy for HTTPS tunnels)");
      res.writeHead(502, { "content-type": "text/plain; charset=utf-8", connection: "close" });
      res.end("FreeGate relay bridge: serverless relays forward HTTP requests only and cannot tunnel raw CONNECT (HTTPS/WebSocket). Use Psiphon or a SOCKS/HTTP proxy for those destinations.\n");
      return;
    }
    let target;
    try {
      target = new URL(String(req.url || ""));
      if (target.protocol !== "http:" && target.protocol !== "https:") throw new Error("bad scheme");
    } catch {
      res.writeHead(400, { "content-type": "text/plain; charset=utf-8" });
      res.end("Absolute http(s) request URL expected");
      return;
    }
    if (!relay) {
      res.writeHead(503, { "content-type": "text/plain; charset=utf-8" });
      res.end("No relay is selected for the bridge");
      return;
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > MAX_BODY) {
        res.writeHead(413, { "content-type": "text/plain; charset=utf-8" });
        res.end("Request body too large for the relay bridge");
        return;
      }
      chunks.push(chunk);
    }
    const body = chunks.length ? Buffer.concat(chunks) : undefined;
    const headers = {};
    for (const [key, value] of Object.entries(req.headers)) {
      if (/^(host|connection|keep-alive|proxy-.*|te|trailer|transfer-encoding|upgrade|content-length|accept-encoding)$/i.test(key)) continue;
      if (value === undefined) continue;
      headers[key] = Array.isArray(value) ? value.join(", ") : value;
    }
    try {
      const upstream = await relayFetch(relay, { url: target.href, method: req.method, headers, body });
      const outHeaders = {};
      upstream.headers.forEach((value, key) => {
        if (/^(transfer-encoding|content-encoding|connection|content-length|keep-alive)$/i.test(key)) return;
        outHeaders[key] = value;
      });
      res.writeHead(upstream.status, outHeaders);
      if (upstream.body) {
        const reader = upstream.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!res.write(value)) {
            await new Promise((resolve) => res.once("drain", resolve));
          }
        }
      }
      res.end();
      diagnostics.forwarded += 1;
    } catch (err) {
      diagnostics.errors += 1;
      diagnostics.lastError = String(err?.message || err);
      log("relay bridge forward error: " + diagnostics.lastError);
      if (!res.headersSent) res.writeHead(502, { "content-type": "text/plain; charset=utf-8" });
      try { res.end("Relay bridge error: " + diagnostics.lastError); } catch {}
    }
  }

  return {
    async start() {
      if (server && port) return port;
      server = createServer((req, res) => {
        handle(req, res).catch(() => { try { res.destroy(); } catch {} });
      });
      server.on("connect", (req, clientSocket) => {
        diagnostics.connectDenied += 1;
        diagnostics.lastConnectDeniedAt = Date.now();
        diagnostics.lastError = "CONNECT tunnels are not supported by HTTP relays";
        log("relay bridge: CONNECT denied (relays forward HTTP only; use Psiphon or a SOCKS/HTTP proxy for HTTPS tunnels)");
        try {
          clientSocket.write("HTTP/1.1 502 Bad Gateway\r\nContent-Type: text/plain; charset=utf-8\r\nConnection: close\r\n\r\nFreeGate relay bridge: serverless relays forward HTTP requests only and cannot tunnel raw CONNECT (HTTPS/WebSocket). Use Psiphon or a SOCKS/HTTP proxy for those destinations.\n");
        } catch {}
        try { clientSocket.end(); } catch {}
        setTimeout(() => { try { clientSocket.destroy(); } catch {} }, 50).unref?.();
      });
      await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
      });
      port = server.address().port;
      return port;
    },
    stop() {
      return new Promise((resolve) => {
        if (!server) return resolve();
        const current = server;
        server = null;
        port = 0;
        try { current.close(() => resolve()); } catch { resolve(); }
        try { current.closeAllConnections?.(); } catch {}
      });
    },
    url() { return port ? `http://127.0.0.1:${port}` : ""; },
    diagnostics() { return { ...diagnostics }; },
    get port() { return port; },
  };
}
