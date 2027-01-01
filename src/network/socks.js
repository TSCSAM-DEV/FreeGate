// Minimal SOCKS5 dialing and HTTP-over-socket helpers for the Proxy Network
// subsystem. Each Psiphon tunnel exposes a local SOCKS5 port, and custom
// proxies may speak SOCKS5 as well; these helpers let FreeGate test exits and
// measure latency without any third-party dependency.
import net from "node:net";
import tls from "node:tls";

export function parseProxyUrl(raw) {
  try {
    const u = new URL(String(raw || "").trim());
    const scheme = u.protocol.replace(":", "").toLowerCase();
    if (!["http", "https", "socks5", "socks5h", "socks4", "socks4a"].includes(scheme)) return null;
    if (!u.hostname || !u.port) return null;
    return {
      scheme,
      host: u.hostname,
      port: Number(u.port),
      username: u.username ? decodeURIComponent(u.username) : "",
      password: u.password ? decodeURIComponent(u.password) : "",
      url: u.href,
    };
  } catch {
    return null;
  }
}

function buildSocks5Connect(host, port) {
  const portBuf = Buffer.from([(port >> 8) & 0xff, port & 0xff]);
  let addr;
  if (net.isIPv4(host)) {
    addr = Buffer.concat([Buffer.from([0x01]), Buffer.from(host.split(".").map(Number))]);
  } else {
    const name = Buffer.from(String(host), "utf8");
    addr = Buffer.concat([Buffer.from([0x03, name.length]), name]);
  }
  return Buffer.concat([Buffer.from([0x05, 0x01, 0x00]), addr, portBuf]);
}

// Dial target host:port through a SOCKS5 proxy (with optional user/password
// authentication). Resolves with the connected socket positioned for
// application data exchange.
export function socks5Connect({ proxyHost, proxyPort, username = "", password = "", host, port, timeoutMs = 12000 }) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: proxyHost, port: Number(proxyPort) });
    let settled = false;
    let stage = "greeting";
    let buffer = Buffer.alloc(0);
    let onData = null;
    const cleanupTimer = () => clearTimeout(timer);
    const fail = (err) => {
      if (settled) return;
      settled = true;
      cleanupTimer();
      if (onData) socket.removeListener("data", onData);
      try { socket.destroy(); } catch {}
      reject(err instanceof Error ? err : new Error(String(err)));
    };
    const timer = setTimeout(() => fail(new Error("SOCKS5 connect timed out")), timeoutMs);
    timer.unref?.();
    const finish = () => {
      if (settled) return;
      settled = true;
      cleanupTimer();
      socket.removeListener("data", onData);
      socket.removeListener("close", onClose);
      if (buffer.length) {
        try { socket.unshift(buffer); } catch {}
      }
      resolve(socket);
    };
    const onClose = () => fail(new Error("SOCKS5 proxy closed the connection"));
    const send = (buf) => {
      try { socket.write(buf); } catch (err) { fail(err); }
    };
    onData = (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      try {
        if (stage === "greeting") {
          if (buffer.length < 2) return;
          const method = buffer[1];
          buffer = buffer.slice(2);
          if (method === 0x02) {
            if (!username) return fail(new Error("SOCKS5 proxy requires authentication"));
            const u = Buffer.from(username, "utf8");
            const p = Buffer.from(password, "utf8");
            const auth = Buffer.concat([Buffer.from([0x01, u.length]), u, Buffer.from([p.length]), p]);
            stage = "auth";
            send(auth);
            return;
          }
          if (method !== 0x00) return fail(new Error("SOCKS5 authentication method rejected"));
          stage = "connect";
          send(buildSocks5Connect(host, port));
        } else if (stage === "auth") {
          if (buffer.length < 2) return;
          const status = buffer[1];
          buffer = buffer.slice(2);
          if (status !== 0x00) return fail(new Error("SOCKS5 authentication failed"));
          stage = "connect";
          send(buildSocks5Connect(host, port));
        } else if (stage === "connect") {
          if (buffer.length < 4) return;
          const rep = buffer[1];
          if (rep !== 0x00) return fail(new Error(`SOCKS5 connect rejected (code ${rep})`));
          const atyp = buffer[3];
          let need;
          if (atyp === 0x01) need = 10;
          else if (atyp === 0x04) need = 22;
          else if (atyp === 0x03) {
            if (buffer.length < 5) return;
            need = 5 + buffer[4] + 2;
          } else return fail(new Error("SOCKS5 reply had an unknown address type"));
          if (buffer.length < need) return;
          buffer = buffer.slice(need);
          finish();
        }
      } catch (err) { fail(err); }
    };
    socket.once("error", fail);
    socket.once("close", onClose);
    socket.on("data", onData);
    const methods = username ? [0x00, 0x02] : [0x00];
    send(Buffer.from([0x05, methods.length, ...methods]));
  });
}

function decodeChunked(body) {
  let out = "";
  let rest = body;
  for (;;) {
    const lineEnd = rest.indexOf("\r\n");
    if (lineEnd < 0) break;
    const size = parseInt(rest.slice(0, lineEnd).split(";")[0].trim(), 16);
    if (!Number.isFinite(size) || size <= 0) break;
    rest = rest.slice(lineEnd + 2);
    out += rest.slice(0, size);
    rest = rest.slice(size + 2);
  }
  return out;
}

// Send one HTTP/1.0 request over an already-connected socket (optionally
// wrapping the socket in TLS) and collect the response. Responses are small
// (JSON probes), so the body is capped at maxBytes.
export function httpOverSocket(socket, urlString, { method = "GET", headers = {}, body = null, timeoutMs = 15000, maxBytes = 131072 } = {}) {
  return new Promise((resolve, reject) => {
    const target = new URL(urlString);
    const secure = target.protocol === "https:";
    const host = target.hostname;
    let stream = socket;
    let settled = false;
    let buf = Buffer.alloc(0);
    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { stream.destroy(); } catch {}
      try { socket.destroy(); } catch {}
      if (err) reject(err); else resolve(value);
    };
    const parseResponse = () => {
      const text = buf.toString("utf8");
      const idx = text.indexOf("\r\n\r\n");
      if (idx < 0) return finish(new Error("Proxy response did not contain a valid HTTP header"));
      const head = text.slice(0, idx).split("\r\n");
      const status = Number(head[0].split(" ")[1]) || 0;
      const respHeaders = {};
      for (const line of head.slice(1)) {
        const i = line.indexOf(":");
        if (i > 0) respHeaders[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
      }
      let bodyText = text.slice(idx + 4);
      if (/chunked/i.test(respHeaders["transfer-encoding"] || "")) bodyText = decodeChunked(bodyText);
      finish(null, { status, headers: respHeaders, body: bodyText });
    };
    const timer = setTimeout(() => finish(new Error("HTTP request through proxy timed out")), timeoutMs);
    timer.unref?.();
    if (secure) {
      stream = tls.connect({ socket, servername: host, rejectUnauthorized: true });
    }
    stream.on("data", (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (buf.length > maxBytes) finish(new Error("Response through proxy was too large"));
    });
    stream.on("end", () => { if (!settled) parseResponse(); });
    stream.on("close", () => { if (!settled) parseResponse(); });
    stream.on("error", (err) => finish(err));
    const path = `${target.pathname || "/"}${target.search || ""}`;
    const lines = [
      `${method} ${path} HTTP/1.0`,
      `Host: ${target.host}`,
      "User-Agent: FreeGate-ProxyNetwork",
      "Accept: */*",
      "Connection: close",
    ];
    const payload = body == null ? null : Buffer.isBuffer(body) ? body : Buffer.from(String(body));
    for (const [k, v] of Object.entries(headers || {})) {
      if (/^(host|content-length|connection|transfer-encoding)$/i.test(k)) continue;
      lines.push(`${k}: ${v}`);
    }
    if (payload) lines.push(`Content-Length: ${payload.length}`);
    try {
      stream.write(lines.join("\r\n") + "\r\n\r\n");
      if (payload) stream.write(payload);
    } catch (err) {
      finish(err);
    }
  });
}

// Connect through a socks5 URL and fetch a small JSON/text endpoint. Used to
// verify a tunnel and read its observed exit IP.
export async function socksHttpGet(socksUrl, url = "https://api.ipify.org/?format=json", { timeoutMs = 15000 } = {}) {
  const parsed = parseProxyUrl(socksUrl);
  if (!parsed || !parsed.scheme.startsWith("socks5")) throw new Error("A socks5 proxy URL is required");
  const target = new URL(url);
  const secure = target.protocol === "https:";
  const socket = await socks5Connect({
    proxyHost: parsed.host,
    proxyPort: parsed.port,
    username: parsed.username,
    password: parsed.password,
    host: target.hostname,
    port: Number(target.port) || (secure ? 443 : 80),
    timeoutMs,
  });
  const started = Date.now();
  const res = await httpOverSocket(socket, url, { timeoutMs });
  return { status: res.status, body: res.body, ms: Date.now() - started };
}

export async function probeSocksExit(socksUrl, { timeoutMs = 15000, url = "https://api.ipify.org/?format=json" } = {}) {
  const res = await socksHttpGet(socksUrl, url, { timeoutMs });
  let ip = "";
  try {
    const parsed = JSON.parse(res.body);
    ip = String(parsed.ip || parsed.origin || "").trim();
  } catch {
    ip = String(res.body || "").trim();
  }
  if (!ip) throw new Error(`Exit check returned HTTP ${res.status} without an IP`);
  const clean = ip.split(",")[0].trim();
  return { ip: clean, ms: res.ms, status: res.status };
}

// Geo/exit probe used to verify a Psiphon tunnel through its own SOCKS5 port.
// Tries several lightweight endpoints until one answers with an IP and (when
// available) the country reported for that exit.
export async function probeTunnelLocation(socksUrl, { timeoutMs = 15000 } = {}) {
  const targets = [
    {
      url: "https://ipwho.is/",
      parse: (text) => {
        const json = JSON.parse(text);
        return { ip: json.ip || "", country: json.country_code || "" };
      },
    },
    {
      url: "https://ipinfo.io/json",
      parse: (text) => {
        const json = JSON.parse(text);
        return { ip: json.ip || "", country: json.country || "" };
      },
    },
    {
      url: "https://www.cloudflare.com/cdn-cgi/trace",
      parse: (text) => {
        const map = {};
        for (const line of String(text || "").split("\n")) {
          const i = line.indexOf("=");
          if (i > 0) map[line.slice(0, i)] = line.slice(i + 1).trim();
        }
        return { ip: map.ip || "", country: map.loc || "" };
      },
    },
    {
      url: "https://api.ipify.org/?format=json",
      parse: (text) => ({ ip: JSON.parse(text).ip || "", country: "" }),
    },
  ];
  let lastError = null;
  for (const target of targets) {
    try {
      const res = await socksHttpGet(socksUrl, target.url, { timeoutMs });
      if (res.status >= 200 && res.status < 300) {
        const info = target.parse(res.body) || {};
        if (info.ip) {
          return {
            ip: String(info.ip).trim(),
            country: String(info.country || "").trim().toUpperCase(),
            ms: res.ms,
            source: target.url,
          };
        }
      }
      lastError = new Error(`HTTP ${res.status} from ${target.url}`);
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError || new Error("Tunnel verification probe failed");
}
