// The channel for administrator windows (Windows hosts; from 2026-12-26): the client app and the assist service's
// LocalSystem helper (native/winassist.cpp, "administrator windows") agree on keys of their own, and the client's page
// seals the person's input with them. The host in between carries bytes it can neither read nor make: any program of
// the host's user could pose as the host, and would become administrator by answering a UAC prompt itself.
//
//   hello   "PMA1" | the app's public key for that PC (65 bytes: an uncompressed P-256 point) | a fresh one
//   answer  "PMA1" | 0 | the PC's own public key | a fresh one          (0: allowed)
//           "PMA1" | why not (WHY below)
//   keys    HKDF-SHA256( SHA-256 of the three agreements fresh-fresh, app-fresh, fresh-PC;
//                        salt = SHA-256("pangmote-admin-v1" | hello | answer) ), one per direction (INFO)
//   message AES-256-GCM, nonce = 4 zero bytes | the message's number (64 bits, little endian, from 0)
//     app -> helper  u8 type | u32 the sender's clock in ms | body    1: input, 2: still here, 3: let go of everything
//       input        u32 the context's number | records 'M' u32 flags, i32 x, i32 y, i32 data (physical pixels) and
//                    'K' u16 vk, u16 scan, u32 flags (as SendInput takes them)
//     helper -> app  1 | u8 state | u32 number | i32 x, y, w, h | u16 + title | u16 + program    what is in front (STATE)
//                    2 | u8 why | u32 number                                                    a press not taken (NO)
//
// The page (client.template.html, "administrator windows") does the sealing itself with WebCrypto; the app only makes
// the keys and keeps its own (client/adminkeys.js). The helper's side here is for the tests (release/test-admin.js) and
// the self-test's stand-in; the real one is the service's. Electron-free.
'use strict';
const crypto = require('crypto');

const MAGIC = Buffer.from('PMA1');
const PUB = 65;
const LABEL = Buffer.from('pangmote-admin-v1');
const INFO = { up: 'pangmote admin c2h', down: 'pangmote admin h2c' };
const WHY = { 1: 'untrusted', 2: 'nokey', 3: 'bad', 4: 'elevated' };
const STATE = { none: 0, elevated: 1, secure: 2, locked: 3, own: 4 };
const NO = { 1: 'context', 2: 'late', 3: 'soon', 4: 'own', 5: 'locked' };

const sha = (...parts) => { const h = crypto.createHash('sha256'); for (const p of parts) h.update(p); return h.digest(); };
const b64 = (b) => Buffer.from(b).toString('base64url');
const unb64 = (s) => Buffer.from(String(s), 'base64url');

function pair(d) {
  const e = crypto.createECDH('prime256v1');
  if (d) e.setPrivateKey(d); else e.generateKeys();
  return e;
}
// A key pair as text: { pub: 65 bytes base64url, d: the private half, 32 bytes base64url }.
function newKey() {
  const e = pair(), d = e.getPrivateKey(); // may come without its leading zeros
  return { pub: b64(e.getPublicKey()), d: b64(Buffer.concat([Buffer.alloc(32 - d.length), d])) };
}
const validPub = (s) => typeof s === 'string' && /^[A-Za-z0-9_-]{87}$/.test(s) && unb64(s)[0] === 4;
const agreed = (e, pub) => sha(e.computeSecret(pub)); // throws for a point that is not on the curve
const derive = (ikm, salt, info) => Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from(info), 32));
const keysOf = (secrets, hello, answer) => {
  const salt = sha(LABEL, hello, answer), ikm = Buffer.concat(secrets);
  return { up: derive(ikm, salt, INFO.up), down: derive(ikm, salt, INFO.down) };
};

// ---- the client app's side ------------------------------------------------------------------------------
function hello(key) {
  const own = pair(unb64(key.d)), fresh = pair();
  const bytes = Buffer.concat([MAGIC, own.getPublicKey(), fresh.getPublicKey()]);
  return { bytes, own, fresh };
}
// -> { ok: true, up, down, pc } (the two keys, and the PC's public key as text) | { ok: false, why }
function answered(h, a) {
  const b = Buffer.from(a);
  if (b.length < 5 || !b.subarray(0, 4).equals(MAGIC)) return { ok: false, why: 'bad' };
  if (b[4]) return { ok: false, why: WHY[b[4]] || 'bad' };
  if (b.length !== 5 + 2 * PUB) return { ok: false, why: 'bad' };
  const pc = b.subarray(5, 5 + PUB), fresh = b.subarray(5 + PUB);
  try {
    return { ok: true, pc: b64(pc), ...keysOf([agreed(h.fresh, fresh), agreed(h.own, fresh), agreed(h.fresh, pc)], h.bytes, b) };
  } catch { return { ok: false, why: 'bad' }; }
}

// ---- messages ---------------------------------------------------------------------------------------------
const nonce = (n) => { const b = Buffer.alloc(12); b.writeBigUInt64LE(BigInt(n), 4); return b; };
function sealer(key) {
  let n = 0;
  return (text) => { const c = crypto.createCipheriv('aes-256-gcm', key, nonce(n++)); return Buffer.concat([c.update(text), c.final(), c.getAuthTag()]); };
}
function opener(key) { // throws for a message that is not the next one
  let n = 0;
  return (msg) => {
    const d = crypto.createDecipheriv('aes-256-gcm', key, nonce(n), { authTagLength: 16 });
    d.setAuthTag(msg.subarray(msg.length - 16));
    const t = Buffer.concat([d.update(msg.subarray(0, msg.length - 16)), d.final()]);
    n++;
    return t;
  };
}
function message(type, clock, body = Buffer.alloc(0)) { const h = Buffer.alloc(5); h[0] = type; h.writeUInt32LE(clock >>> 0, 1); return Buffer.concat([h, body]); }
const mouse = (flags, x = 0, y = 0, data = 0) => { const b = Buffer.alloc(17); b[0] = 0x4d; b.writeUInt32LE(flags >>> 0, 1); b.writeInt32LE(x | 0, 5); b.writeInt32LE(y | 0, 9); b.writeInt32LE(data | 0, 13); return b; };
const key = (vk, scan, flags) => { const b = Buffer.alloc(9); b[0] = 0x4b; b.writeUInt16LE(vk & 0xffff, 1); b.writeUInt16LE(scan & 0xffff, 3); b.writeUInt32LE(flags >>> 0, 5); return b; };
const input = (clock, id, records) => { const i = Buffer.alloc(4); i.writeUInt32LE(id >>> 0, 0); return message(1, clock, Buffer.concat([i, ...records])); };
// What the helper said, read.
function said(b) {
  if (b[0] === 2) return { type: 'no', why: NO[b[1]] || '?', id: b.readUInt32LE(2) };
  if (b[0] !== 1) return { type: '?' };
  let o = 22;
  const text = () => { const n = b.readUInt16LE(o); const s = b.toString('utf8', o + 2, o + 2 + n); o += 2 + n; return s; };
  return { type: 'ctx', state: b[1], id: b.readUInt32LE(2), rect: { x: b.readInt32LE(6), y: b.readInt32LE(10), w: b.readInt32LE(14), h: b.readInt32LE(18) }, title: text(), exe: text() };
}

// ---- a stand-in for the helper (the tests) ------------------------------------------------------------------
// trusted: the public keys allowed. onInput(records) gets what the real one would inject. front({ state, title, exe, rect })
// says what is in front; the context's number changes as the helper's does.
function standIn({ trusted = [], send, onInput = () => {}, key: own = newKey() }) {
  let seal = null, open = null, ctx = { state: 0, id: 1, title: '', exe: '', rect: { x: 0, y: 0, w: 0, h: 0 } };
  const tell = () => {
    if (!seal) return;
    const t = Buffer.from(ctx.title), e = Buffer.from(ctx.exe), b = Buffer.alloc(22 + 2 + t.length + 2 + e.length);
    b[0] = 1; b[1] = ctx.state; b.writeUInt32LE(ctx.id, 2);
    [ctx.rect.x, ctx.rect.y, ctx.rect.w, ctx.rect.h].forEach((v, i) => b.writeInt32LE(v, 6 + 4 * i));
    b.writeUInt16LE(t.length, 22); t.copy(b, 24); b.writeUInt16LE(e.length, 24 + t.length); e.copy(b, 26 + t.length);
    send('e', seal(b));
  };
  return {
    pub: own.pub,
    get up() { return !!seal; },
    trust(pub) { trusted.push(pub); },
    front(c) { ctx = { rect: { x: 0, y: 0, w: 0, h: 0 }, title: '', exe: '', ...c, id: ctx.id + 1 }; tell(); },
    take(kind, bytes) {
      if (kind === 'X') { seal = open = null; return; }
      if (kind === 'H') {
        seal = open = null;
        const who = bytes.subarray(4, 4 + PUB), eph = bytes.subarray(4 + PUB);
        if (!trusted.includes(b64(who))) return send('h', Buffer.concat([MAGIC, Buffer.from([1])]));
        const me = pair(unb64(own.d)), fresh = pair();
        const ans = Buffer.concat([MAGIC, Buffer.from([0]), me.getPublicKey(), fresh.getPublicKey()]);
        const k = keysOf([agreed(fresh, eph), agreed(fresh, who), agreed(me, eph)], bytes, ans);
        seal = sealer(k.down); open = opener(k.up);
        send('h', ans);
        return tell();
      }
      if (!open) return;
      let t;
      try { t = open(bytes); } catch { seal = open = null; return send('x', Buffer.alloc(0)); }
      if (t[0] !== 1) return onInput([{ what: t[0] === 3 ? 'reset' : 'beat' }]);
      const id = t.readUInt32LE(5), out = [];
      for (let o = 9; o < t.length;) {
        if (t[o] === 0x4d) { out.push({ mouse: { flags: t.readUInt32LE(o + 1), x: t.readInt32LE(o + 5), y: t.readInt32LE(o + 9), data: t.readInt32LE(o + 13) } }); o += 17; }
        else { out.push({ key: { vk: t.readUInt16LE(o + 1), scan: t.readUInt16LE(o + 3), flags: t.readUInt32LE(o + 5) } }); o += 9; }
      }
      onInput(out, id === ctx.id);
    },
  };
}

module.exports = { PUB, STATE, WHY, NO, newKey, validPub, hello, answered, sealer, opener, message, mouse, key, input, said, standIn, b64, unb64 };
