'use strict';
// A small TURN client (RFC 8656, over UDP or TCP), to see whether the TURN server does what Pangmote needs of it: a place for
// each of two PCs, what one sends reaching the other, and no way to anywhere else. Used by watch.js and
// release/test-turn.js; Pangmote itself uses the browser engine's.
//
//   node relay/turncheck.js [--from=https://relay.pangmote.com/turn]     asks for a name and password and tries them
const crypto = require('crypto');
const dgram = require('dgram');
const net = require('net');

const COOKIE = 0x2112a442;
const T = { USERNAME: 0x0006, INTEGRITY: 0x0008, ERROR: 0x0009, PEER: 0x0012, DATA: 0x0013, REALM: 0x0014, NONCE: 0x0015, RELAYED: 0x0016, TRANSPORT: 0x0019, LIFETIME: 0x000d };
const attr = (type, value) => {
  const h = Buffer.alloc(4);
  h.writeUInt16BE(type, 0); h.writeUInt16BE(value.length, 2);
  return Buffer.concat([h, value, Buffer.alloc((4 - (value.length % 4)) % 4)]);
};
function address(ip, port) { // XOR-PEER-ADDRESS, IPv4
  const b = Buffer.alloc(8);
  b[1] = 1;
  b.writeUInt16BE(port ^ (COOKIE >>> 16), 2);
  b.writeUInt32BE((ip.split('.').reduce((n, x) => n * 256 + Number(x), 0) ^ COOKIE) >>> 0, 4);
  return b;
}
function readAddress(b) {
  const n = (b.readUInt32BE(4) ^ COOKIE) >>> 0;
  return { ip: [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.'), port: b.readUInt16BE(2) ^ (COOKIE >>> 16) };
}
function parse(b) {
  const m = { type: b.readUInt16BE(0), id: b.toString('hex', 8, 20), at: {} };
  for (let i = 20; i + 4 <= 20 + b.readUInt16BE(2);) {
    const len = b.readUInt16BE(i + 2);
    m.at[b.readUInt16BE(i)] = b.subarray(i + 4, i + 4 + len);
    i += 4 + len + ((4 - (len % 4)) % 4);
  }
  if (m.at[T.ERROR]) m.error = m.at[T.ERROR][2] * 100 + m.at[T.ERROR][3];
  return m;
}

// One client of the server at `url` (turn:host:port?transport=udp|tcp) with a name and password.
class Client {
  constructor(url, username, credential, timeout = 6000) {
    const u = /^turn:([^:?]+)(?::(\d+))?(?:\?transport=(udp|tcp))?$/.exec(url);
    if (!u) throw new Error(`no TURN address: ${url}`);
    Object.assign(this, { host: u[1], port: Number(u[2] || 3478), tcp: u[3] === 'tcp', username, credential, timeout, waiting: new Map(), got: [], onData: null, realm: null, nonce: null });
  }
  open() {
    return new Promise((resolve, reject) => {
      const fail = (e) => { for (const w of this.waiting.values()) w.no(e); this.waiting.clear(); reject(e); };
      if (!this.tcp) {
        this.sock = dgram.createSocket('udp4');
        this.sock.on('message', (b) => this.take(b)); this.sock.on('error', fail);
        this.write = (b) => this.sock.send(b, this.port, this.host);
        return resolve(this);
      }
      let rest = Buffer.alloc(0);
      this.sock = net.connect({ host: this.host, port: this.port, family: 4 }, () => { this.sock.setTimeout(0); resolve(this); });
      this.sock.setTimeout(this.timeout, () => this.sock.destroy(new Error('no answer to the TCP connection')));
      this.sock.on('error', fail); this.sock.on('close', () => fail(new Error('the server closed the connection')));
      this.sock.on('data', (d) => {
        rest = Buffer.concat([rest, d]);
        while (rest.length >= 20 && rest.length >= 20 + rest.readUInt16BE(2)) { const n = 20 + rest.readUInt16BE(2); this.take(rest.subarray(0, n)); rest = rest.subarray(n); }
      });
      this.write = (b) => this.sock.write(b);
    });
  }
  close() { try { this.tcp ? this.sock.destroy() : this.sock.close(); } catch {} }
  take(b) {
    if (b.length < 20 || b[0] > 3) return;
    const m = parse(b), w = this.waiting.get(m.id);
    if (w) { this.waiting.delete(m.id); w.yes(m); } else if (m.type === 0x0017 && m.at[T.DATA]) { this.got.push(m.at[T.DATA].toString()); if (this.onData) this.onData(); }
  }
  message(type, attrs, sign) {
    const id = crypto.randomBytes(12);
    const body = Buffer.concat([...attrs, ...(sign ? [attr(T.USERNAME, Buffer.from(this.username)), attr(T.REALM, this.realm), attr(T.NONCE, this.nonce)] : [])]);
    const head = Buffer.alloc(20);
    head.writeUInt16BE(type, 0); head.writeUInt16BE(body.length + (sign ? 24 : 0), 2); head.writeUInt32BE(COOKIE, 4); id.copy(head, 8);
    let all = Buffer.concat([head, body]);
    if (sign) {
      const key = crypto.createHash('md5').update(`${this.username}:${this.realm}:${this.credential}`).digest(); // the standard's long-term key
      all = Buffer.concat([all, attr(T.INTEGRITY, crypto.createHmac('sha1', key).update(all).digest())]);
    }
    return { id: id.toString('hex'), all };
  }
  async ask(type, attrs) {
    for (let round = 0; ; round++) {
      const m = this.message(type, attrs, !!this.nonce);
      const r = await new Promise((yes, no) => {
        const again = this.tcp ? 0 : setInterval(() => this.write(m.all), 700);
        const end = setTimeout(() => { this.waiting.delete(m.id); clearInterval(again); no(new Error('no answer')); }, this.timeout);
        const done = (f) => (x) => { clearTimeout(end); clearInterval(again); f(x); };
        this.waiting.set(m.id, { yes: done(yes), no: done(no) });
        this.write(m.all);
      });
      if ((r.error === 401 || r.error === 438) && round < 2 && r.at[T.NONCE] && !(r.error === 401 && this.nonce)) { this.realm = r.at[T.REALM] || this.realm; this.nonce = r.at[T.NONCE]; continue; }
      return r;
    }
  }
  // -> { ip, port } of the place on the server, or an error with `code`.
  async allocate() {
    const r = await this.ask(0x0003, [attr(T.TRANSPORT, Buffer.from([17, 0, 0, 0]))]);
    if (r.error) throw Object.assign(new Error(`no place (${r.error})`), { code: r.error });
    this.lifetime = r.at[T.LIFETIME] ? r.at[T.LIFETIME].readUInt32BE(0) : 0;
    return (this.place = readAddress(r.at[T.RELAYED]));
  }
  // May this client talk to that address? -> 0, or the server's refusal (403).
  async permit(ip, port) { return (await this.ask(0x0008, [attr(T.PEER, address(ip, port))])).error || 0; }
  async refresh(seconds) { const b = Buffer.alloc(4); b.writeUInt32BE(seconds, 0); return (await this.ask(0x0004, [attr(T.LIFETIME, b)])).error || 0; }
  send(ip, port, text) { this.write(this.message(0x0016, [attr(T.PEER, address(ip, port)), attr(T.DATA, Buffer.from(text))], false).all); }
  async hears(text, ms = 4000) {
    const until = Date.now() + ms;
    while (Date.now() < until) { if (this.got.includes(text)) return true; await new Promise((r) => { this.onData = r; setTimeout(r, 100); }); }
    return false;
  }
}

// What is wrong with one address of the server, in words; an empty list when nothing is.
async function check(url, username, credential, outside = '192.0.2.1') { // TEST-NET: nobody's
  const wrong = [], a = new Client(url, username, credential), b = new Client(url, username, credential);
  try {
    await a.open(); await b.open();
    const pa = await a.allocate(), pb = await b.allocate();
    if (await a.permit(pb.ip, pb.port) || await b.permit(pa.ip, pa.port)) wrong.push('its two clients may not talk to each other');
    const word = crypto.randomBytes(8).toString('hex');
    for (let i = 0; i < 3 && !a.got.includes(word); i++) { a.send(pb.ip, pb.port, word); if (await b.hears(word, 1500)) break; }
    if (!b.got.includes(word)) wrong.push('what one sends does not reach the other');
    if (await a.permit(outside, 9) !== 403) wrong.push('it lets a client reach an address outside');
    await a.refresh(0); await b.refresh(0);
  } catch (e) { wrong.push(e.message); } finally { a.close(); b.close(); }
  return wrong;
}
module.exports = { Client, check };

if (require.main === module) (async () => {
  const a = process.argv.find((x) => x.startsWith('--from='));
  const res = await fetch(a ? a.slice(7) : 'https://relay.pangmote.com/turn', { headers: { Origin: 'null' } });
  const got = await res.json();
  if (!got.ok) { console.log(`HTTP ${res.status}: ${got.why}`); process.exit(1); }
  let bad = 0;
  for (const s of got.ice) for (const url of [].concat(s.urls)) {
    const t = Date.now(), wrong = await check(url, s.username, s.credential);
    console.log(`${url}: ${wrong.length ? wrong.join('; ') : 'ok'} (${Date.now() - t} ms)`);
    bad += wrong.length;
  }
  process.exit(bad ? 1 : 0);
})().catch((e) => { console.log(e.message); process.exit(1); });
