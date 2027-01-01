// Minimal RFC 6455 WebSocket client for localhost Chrome DevTools Protocol.
// The bundled Node 16 runtime has no global WebSocket and FreeGate ships no
// third-party dependencies beyond undici, so this small client speaks the
// protocol over a plain TCP socket. Only ws:// (no TLS) and text frames are
// needed for CDP.

import net from "node:net";
import { createHash, randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

export function encodeClientFrame(payload, opcode = 1) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), "utf8");
  const len = data.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | opcode;
    header[1] = 0x80 | len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 0x80 | 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  const mask = randomBytes(4);
  const masked = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) masked[i] = data[i] ^ mask[i % 4];
  return Buffer.concat([header, mask, masked]);
}

export function decodeServerFrames(buffer) {
  const frames = [];
  let offset = 0;
  while (buffer.length - offset >= 2) {
    const b0 = buffer[offset];
    const b1 = buffer[offset + 1];
    const fin = (b0 & 0x80) === 0x80;
    const opcode = b0 & 0x0f;
    const masked = (b1 & 0x80) === 0x80;
    let len = b1 & 0x7f;
    let pos = offset + 2;
    if (len === 126) {
      if (buffer.length - pos < 2) break;
      len = buffer.readUInt16BE(pos);
      pos += 2;
    } else if (len === 127) {
      if (buffer.length - pos < 8) break;
      const big = buffer.readBigUInt64BE(pos);
      if (big > BigInt(64 * 1024 * 1024)) throw new Error("WebSocket frame too large");
      len = Number(big);
      pos += 8;
    }
    let mask = null;
    if (masked) {
      if (buffer.length - pos < 4) break;
      mask = buffer.subarray(pos, pos + 4);
      pos += 4;
    }
    if (buffer.length - pos < len) break;
    let payload = buffer.subarray(pos, pos + len);
    if (mask) {
      const copy = Buffer.allocUnsafe(len);
      for (let i = 0; i < len; i++) copy[i] = payload[i] ^ mask[i % 4];
      payload = copy;
    }
    frames.push({ fin, opcode, payload });
    offset = pos + len;
  }
  return { frames, rest: buffer.subarray(offset) };
}

export class MiniWebSocket extends EventEmitter {
  constructor(url, { timeoutMs = 10000 } = {}) {
    super();
    this.url = url;
    this.socket = null;
    this.buffer = Buffer.alloc(0);
    this.fragments = [];
    this.fragmentOpcode = 0;
    this.opened = false;
    this.closed = false;
    this.readyState = 0;
    this.handshake = Buffer.alloc(0);
    this.timeout = setTimeout(() => this._fail(new Error("WebSocket connect timed out")), timeoutMs);
    this.timeout.unref?.();
    this._connect();
  }

  _connect() {
    let parsed;
    try {
      parsed = new URL(this.url);
    } catch {
      return this._fail(new Error("Invalid WebSocket URL"));
    }
    if (parsed.protocol !== "ws:") return this._fail(new Error("Only ws:// WebSockets are supported"));
    const key = randomBytes(16).toString("base64");
    this._wsKey = key;
    const host = parsed.hostname.includes(":") ? `[${parsed.hostname}]` : parsed.hostname;
    const port = Number(parsed.port) || 80;
    const path = (parsed.pathname || "/") + (parsed.search || "");
    const socket = net.connect({ host: parsed.hostname, port });
    this.socket = socket;
    socket.setNoDelay(true);
    socket.on("connect", () => {
      socket.write(
        `GET ${path} HTTP/1.1\r\n` +
        `Host: ${host}:${port}\r\n` +
        "Upgrade: websocket\r\n" +
        "Connection: Upgrade\r\n" +
        `Sec-WebSocket-Key: ${key}\r\n` +
        "Sec-WebSocket-Version: 13\r\n\r\n",
      );
    });
    socket.on("data", (chunk) => this._onData(chunk));
    socket.on("error", (err) => this._fail(err));
    socket.on("close", () => this._onClose());
  }

  _onData(chunk) {
    if (!this.opened) {
      this.handshake = Buffer.concat([this.handshake, chunk]);
      const idx = this.handshake.indexOf("\r\n\r\n");
      if (idx < 0) return;
      const head = this.handshake.subarray(0, idx).toString("latin1");
      const rest = this.handshake.subarray(idx + 4);
      const lines = head.split("\r\n");
      if (!/^HTTP\/1\.1 101\b/.test(lines[0] || "")) {
        return this._fail(new Error("WebSocket handshake rejected: " + (lines[0] || "no status")));
      }
      const headers = {};
      for (const line of lines.slice(1)) {
        const at = line.indexOf(":");
        if (at > 0) headers[line.slice(0, at).trim().toLowerCase()] = line.slice(at + 1).trim();
      }
      const expected = createHash("sha1").update(this._wsKey + GUID).digest("base64");
      // The key is stored when the request is written.
      if (headers["sec-websocket-accept"] && headers["sec-websocket-accept"] !== expected) {
        return this._fail(new Error("WebSocket handshake key mismatch"));
      }
      this.opened = true;
      this.readyState = 1;
      clearTimeout(this.timeout);
      this.emit("open");
      if (rest.length) this._onData(rest);
      return;
    }
    this.buffer = Buffer.concat([this.buffer, chunk]);
    let decoded;
    try {
      decoded = decodeServerFrames(this.buffer);
    } catch (err) {
      return this._fail(err);
    }
    this.buffer = decoded.rest;
    for (const frame of decoded.frames) this._onFrame(frame);
  }

  _onFrame(frame) {
    if (frame.opcode === 0x8) {
      this._sendControl(0x8, frame.payload.subarray(0, 2));
      this._onClose();
      return;
    }
    if (frame.opcode === 0x9) {
      this._sendControl(0xa, frame.payload);
      return;
    }
    if (frame.opcode === 0xa) return;
    if (frame.opcode === 0x1 || frame.opcode === 0x2) {
      this.fragmentOpcode = frame.opcode;
      this.fragments = [frame.payload];
    } else if (frame.opcode === 0x0) {
      this.fragments.push(frame.payload);
    } else {
      return;
    }
    if (frame.fin) {
      const payload = Buffer.concat(this.fragments);
      this.fragments = [];
      const text = payload.toString("utf8");
      this.emit("message", text);
    }
  }

  _sendControl(opcode, payload) {
    if (this.socket && !this.socket.destroyed) {
      try { this.socket.write(encodeClientFrame(payload, opcode)); } catch {}
    }
  }

  _fail(err) {
    if (this.closed) return;
    clearTimeout(this.timeout);
    this.emit("error", err);
    this._onClose();
  }

  _onClose() {
    if (this.closed) return;
    this.closed = true;
    this.readyState = 3;
    clearTimeout(this.timeout);
    try { this.socket?.destroy(); } catch {}
    this.emit("close");
  }

  send(text) {
    if (!this.opened || this.closed) throw new Error("WebSocket is not open");
    this.socket.write(encodeClientFrame(text, 1));
  }

  close() {
    if (this.closed) return;
    this._sendControl(0x8, Buffer.alloc(0));
    this._onClose();
  }
}

export class CdpClient extends EventEmitter {
  constructor(ws) {
    super();
    this.ws = ws || null;
    this.nextId = 1;
    this.pending = new Map();
    this.closed = false;
    if (ws) this._bind(ws);
  }

  static async connect(url, opts = {}) {
    const ws = new MiniWebSocket(url, opts);
    await new Promise((resolve, reject) => {
      ws.once("open", resolve);
      ws.once("error", reject);
    });
    return new CdpClient(ws);
  }

  _bind(ws) {
    ws.on("message", (text) => {
      let msg;
      try { msg = JSON.parse(text); } catch { return; }
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else resolve(msg.result);
      } else if (msg.method) {
        this.emit("event", msg);
      }
    });
    ws.on("close", () => {
      this.closed = true;
      for (const { reject } of this.pending.values()) reject(new Error("CDP connection closed"));
      this.pending.clear();
      this.emit("close");
    });
    ws.on("error", () => {});
  }

  send(method, params = {}, timeoutMs = 15000) {
    if (this.closed || !this.ws) return Promise.reject(new Error("CDP connection closed"));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP command timed out: ${method}`));
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      try {
        this.ws.send(JSON.stringify({ id, method, params }));
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  close() {
    this.closed = true;
    try { this.ws?.close(); } catch {}
  }
}
