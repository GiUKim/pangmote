// A small D-Bus client for the session bus (Linux), in plain Node: enough to drive GNOME's own remote desktop API
// (platform/mutter.js) without a library or a native module. Method calls with typed arguments, their replies and
// errors, and signals; the wire format of the D-Bus specification (little-endian, version 1), authenticated with
// EXTERNAL (this user's uid). No file descriptors are passed (Node's sockets cannot), so nothing that needs them.
//
// Values: a basic type is a JS value (numbers; 64-bit ones as BigInt when read, a number or BigInt when written;
// strings; booleans), an array a JS array, a struct a JS array of its fields, a dict (a{..}) a JS object (keys made
// strings) or a Map, and a variant ['sig', value] when written, its value when read.
'use strict';
const net = require('net');

// ---- the wire format -----------------------------------------------------------------------------------
const ALIGN = { y: 1, b: 4, n: 2, q: 2, i: 4, u: 4, x: 8, t: 8, d: 8, s: 4, o: 4, g: 1, v: 1, a: 4, '(': 8, '{': 8, h: 4 };
// The complete types of a signature, one by one ('a{sv}(ii)u' -> ['a{sv}', '(ii)', 'u']).
function split(sig) {
  const out = [];
  for (let i = 0; i < sig.length;) { const e = end(sig, i); out.push(sig.slice(i, e)); i = e; }
  return out;
}
function end(sig, i) {
  const c = sig[i];
  if (c === 'a') return end(sig, i + 1);
  if (c === '(' || c === '{') {
    const close = c === '(' ? ')' : '}';
    let j = i + 1;
    while (sig[j] !== close) { if (j >= sig.length) throw new Error('bad signature ' + sig); j = end(sig, j); }
    return j + 1;
  }
  if (!ALIGN[c]) throw new Error('bad signature ' + sig);
  return i + 1;
}

class Writer {
  constructor() { this.parts = []; this.len = 0; }
  pad(n) { const p = (n - (this.len % n)) % n; if (p) this.raw(Buffer.alloc(p)); }
  raw(b) { this.parts.push(b); this.len += b.length; }
  num(fn, size, v) { const b = Buffer.alloc(size); b[fn](v, 0); this.raw(b); }
  value(t, v) {
    const c = t[0];
    this.pad(ALIGN[c]);
    switch (c) {
      case 'y': return this.raw(Buffer.from([v & 255]));
      case 'b': return this.num('writeUInt32LE', 4, v ? 1 : 0);
      case 'n': return this.num('writeInt16LE', 2, v);
      case 'q': return this.num('writeUInt16LE', 2, v);
      case 'i': case 'h': return this.num('writeInt32LE', 4, v);
      case 'u': return this.num('writeUInt32LE', 4, v >>> 0);
      case 'x': return this.num('writeBigInt64LE', 8, BigInt(v));
      case 't': return this.num('writeBigUInt64LE', 8, BigInt(v));
      case 'd': return this.num('writeDoubleLE', 8, v);
      case 's': case 'o': { const b = Buffer.from(String(v), 'utf8'); this.num('writeUInt32LE', 4, b.length); this.raw(b); return this.raw(Buffer.from([0])); }
      case 'g': { const b = Buffer.from(String(v), 'ascii'); this.raw(Buffer.from([b.length])); this.raw(b); return this.raw(Buffer.from([0])); }
      case 'v': { const [sig, val] = v; this.value('g', sig); return this.value(sig, val); }
      case '(': { const fields = split(t.slice(1, -1)); fields.forEach((f, i) => this.value(f, v[i])); return; }
      case 'a': {
        const el = t.slice(1);
        const lenAt = this.parts.length;
        this.num('writeUInt32LE', 4, 0);
        this.pad(ALIGN[el[0]]);
        const start = this.len;
        if (el[0] === '{') {
          const [kt, vt] = split(el.slice(1, -1));
          const entries = v instanceof Map ? [...v] : Object.entries(v || {});
          for (const [k, val] of entries) { this.pad(8); this.value(kt, kt === 's' || kt === 'o' ? k : Number(k)); this.value(vt, val); }
        } else for (const x of v || []) this.value(el, x);
        this.parts[lenAt].writeUInt32LE(this.len - start, 0);
        return;
      }
      default: throw new Error('cannot write ' + t);
    }
  }
  buf() { return Buffer.concat(this.parts); }
}

class Reader {
  constructor(buf, at = 0) { this.b = buf; this.at = at; }
  pad(n) { this.at += (n - (this.at % n)) % n; }
  value(t) {
    const c = t[0], b = this.b;
    this.pad(ALIGN[c]);
    let v;
    switch (c) {
      case 'y': return b[this.at++];
      case 'b': v = b.readUInt32LE(this.at) !== 0; this.at += 4; return v;
      case 'n': v = b.readInt16LE(this.at); this.at += 2; return v;
      case 'q': v = b.readUInt16LE(this.at); this.at += 2; return v;
      case 'i': case 'h': v = b.readInt32LE(this.at); this.at += 4; return v;
      case 'u': v = b.readUInt32LE(this.at); this.at += 4; return v;
      case 'x': v = b.readBigInt64LE(this.at); this.at += 8; return v;
      case 't': v = b.readBigUInt64LE(this.at); this.at += 8; return v;
      case 'd': v = b.readDoubleLE(this.at); this.at += 8; return v;
      case 's': case 'o': { const n = b.readUInt32LE(this.at); v = b.toString('utf8', this.at + 4, this.at + 4 + n); this.at += 4 + n + 1; return v; }
      case 'g': { const n = b[this.at]; v = b.toString('ascii', this.at + 1, this.at + 1 + n); this.at += 1 + n + 1; return v; }
      case 'v': { const sig = this.value('g'); return this.value(sig); }
      case '(': return split(t.slice(1, -1)).map((f) => this.value(f));
      case 'a': {
        const n = b.readUInt32LE(this.at); this.at += 4;
        const el = t.slice(1);
        this.pad(ALIGN[el[0]]);
        const stop = this.at + n;
        if (el[0] === '{') {
          const [kt, vt] = split(el.slice(1, -1));
          const out = {};
          while (this.at < stop) { this.pad(8); const k = this.value(kt); out[k] = this.value(vt); }
          return out;
        }
        const out = [];
        while (this.at < stop) out.push(this.value(el));
        return out;
      }
      default: throw new Error('cannot read ' + t);
    }
  }
}

const FIELD = { path: [1, 'o'], interface: [2, 's'], member: [3, 's'], error: [4, 's'], replySerial: [5, 'u'], destination: [6, 's'], sender: [7, 's'], signature: [8, 'g'] };
const FIELD_NAME = Object.fromEntries(Object.entries(FIELD).map(([k, [n]]) => [n, k]));
// type: 1 method call, 2 return, 3 error, 4 signal. flags: 1 no reply expected.
function encode(type, serial, fields, sig, args, flags = 0) {
  const body = new Writer();
  split(sig || '').forEach((t, i) => body.value(t, args[i]));
  const bodyBuf = body.buf();
  const h = new Writer();
  h.raw(Buffer.from(['l'.charCodeAt(0), type, flags, 1]));
  h.num('writeUInt32LE', 4, bodyBuf.length);
  h.num('writeUInt32LE', 4, serial);
  const list = [];
  for (const [k, v] of Object.entries(fields)) if (v !== undefined && FIELD[k]) list.push([FIELD[k][0], [FIELD[k][1], v]]);
  if (sig) list.push([8, ['g', sig]]);
  h.value('a(yv)', list);
  h.pad(8);
  return Buffer.concat([h.buf(), bodyBuf]);
}
// One whole message from the start of `buf`: { msg, used } or null when more bytes are needed.
function decode(buf) {
  if (buf.length < 16) return null;
  if (buf[0] !== 0x6c) throw new Error('only little-endian messages are read');
  const bodyLen = buf.readUInt32LE(4), fieldsLen = buf.readUInt32LE(12);
  const headEnd = 16 + fieldsLen + ((8 - ((16 + fieldsLen) % 8)) % 8);
  if (buf.length < headEnd + bodyLen) return null;
  const r = new Reader(buf.subarray(0, headEnd), 12);
  const fields = {};
  for (const [code, value] of r.value('a(yv)')) if (FIELD_NAME[code]) fields[FIELD_NAME[code]] = value;
  const sig = fields.signature || '';
  const body = buf.subarray(headEnd, headEnd + bodyLen);
  const br = new Reader(body);
  const args = split(sig).map((t) => br.value(t));
  return { msg: { type: buf[1], flags: buf[2], serial: buf.readUInt32LE(8), ...fields, args }, used: headEnd + bodyLen };
}

// ---- the connection --------------------------------------------------------------------------------------
// The session bus's address (DBUS_SESSION_BUS_ADDRESS, else this user's /run/user/<uid>/bus): a unix socket path
// or an abstract name.
function addressOf(env = process.env) {
  const a = env.DBUS_SESSION_BUS_ADDRESS || (process.getuid ? `unix:path=/run/user/${process.getuid()}/bus` : '');
  for (const part of a.split(';')) {
    const m = /^unix:(.*)$/.exec(part);
    if (!m) continue;
    const kv = Object.fromEntries(m[1].split(',').map((x) => { const i = x.indexOf('='); return [x.slice(0, i), decodeURIComponent(x.slice(i + 1))]; }));
    if (kv.path) return kv.path;
    if (kv.abstract) return '\0' + kv.abstract;
  }
  return '';
}

// connect({ path, timeoutMs }) -> a connection: call(), signal(), close(), name, closed.
function connect({ path = addressOf(), timeoutMs = 5000 } = {}) {
  return new Promise((resolve, reject) => {
    if (!path) return reject(new Error('no session bus'));
    const sock = net.connect(path);
    let stage = 'auth', inbuf = Buffer.alloc(0), serial = 0, done = false;
    const pending = new Map(), handlers = new Set();
    const fail = (e) => { if (!done) { done = true; reject(e); } sock.destroy(); };
    const timer = setTimeout(() => fail(new Error('the session bus did not answer')), timeoutMs);
    const conn = {
      name: '', closed: false,
      // call(dest, path, iface, member, sig, args, { noReply, timeoutMs }) -> the reply's arguments (an array).
      call(destination, path, iface, member, sig = '', args = [], opts = {}) {
        if (conn.closed) return Promise.reject(new Error('the bus connection is closed'));
        const s = ++serial;
        sock.write(encode(1, s, { path, interface: iface, member, destination }, sig, args, opts.noReply ? 1 : 0));
        if (opts.noReply) return Promise.resolve([]);
        return new Promise((ok, no) => {
          const t = setTimeout(() => { pending.delete(s); no(new Error(`${member}: no answer`)); }, opts.timeoutMs || 10000);
          pending.set(s, { ok, no, t, member });
        });
      },
      // signal(fn): every signal that arrives (subscribe with AddMatch first); returns the way to stop.
      signal(fn) { handlers.add(fn); return () => handlers.delete(fn); },
      close() { conn.closed = true; sock.destroy(); },
    };
    sock.on('connect', () => {
      const uid = process.getuid ? process.getuid() : 0;
      sock.write(Buffer.concat([Buffer.from([0]), Buffer.from(`AUTH EXTERNAL ${Buffer.from(String(uid)).toString('hex')}\r\n`)]));
    });
    sock.on('data', (d) => {
      inbuf = Buffer.concat([inbuf, d]);
      if (stage === 'auth') {
        const i = inbuf.indexOf('\r\n');
        if (i < 0) return;
        const line = inbuf.toString('ascii', 0, i);
        inbuf = inbuf.subarray(i + 2);
        if (!line.startsWith('OK ')) return fail(new Error('the session bus refused: ' + line));
        sock.write('BEGIN\r\n');
        stage = 'msgs';
        conn.call('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'Hello').then(([name]) => {
          clearTimeout(timer); conn.name = name; done = true; resolve(conn);
        }, fail);
      }
      for (;;) {
        let m;
        try { m = decode(inbuf); } catch (e) { return fail(e); }
        if (!m) return;
        inbuf = inbuf.subarray(m.used);
        const msg = m.msg;
        if ((msg.type === 2 || msg.type === 3) && pending.has(msg.replySerial)) {
          const p = pending.get(msg.replySerial);
          pending.delete(msg.replySerial); clearTimeout(p.t);
          if (msg.type === 2) p.ok(msg.args);
          else { const e = new Error(`${p.member}: ${msg.error}${msg.args && typeof msg.args[0] === 'string' ? ': ' + msg.args[0] : ''}`); e.dbus = msg.error; p.no(e); }
        } else if (msg.type === 4) for (const fn of handlers) { try { fn(msg); } catch {} }
      }
    });
    const gone = () => {
      conn.closed = true;
      for (const p of pending.values()) { clearTimeout(p.t); p.no(new Error('the bus connection is closed')); }
      pending.clear();
      if (!done) fail(new Error('could not reach the session bus'));
    };
    sock.on('error', gone);
    sock.on('close', gone);
  });
}

module.exports = { connect, addressOf, encode, decode, split, Writer, Reader };
