// The Android app's own cryptography against Node's: the check of a release's signature (Ed25519.java) and this phone's
// half of the channel for administrator windows (AdminChan.java, against host/adminchan.js). Needs a JDK; the two classes
// use nothing of Android. A few seconds.   node android/test-java.js
'use strict';
const { spawn, spawnSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const chan = require('../host/adminchan');

const bin = (n) => (process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin', n) : n);
const src = path.join(__dirname, 'app', 'src', 'main', 'java', 'kr', 'pangmote', 'app');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-java-'));
let failed = 0, n = 0;
const check = (name, ok, extra) => { n++; if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  - ' + extra : ''}`); };
(async () => {
  const c = spawnSync(bin('javac'), ['-d', dir, path.join(src, 'Ed25519.java'), path.join(src, 'AdminChan.java'), path.join(__dirname, 'test', 'JavaCheck.java')], { encoding: 'utf8' });
  if (c.error || c.status) { console.log('FAIL  javac: ' + (c.error ? c.error.message : c.stderr)); process.exit(1); }
  const j = spawn(bin('java'), ['-cp', dir, 'kr.pangmote.app.JavaCheck'], { stdio: ['pipe', 'pipe', 'inherit'] });
  let text = ''; const waiting = [];
  j.stdout.on('data', (d) => { text += d; for (let i; (i = text.indexOf('\n')) >= 0; text = text.slice(i + 1)) waiting.shift()(text.slice(0, i).trim()); });
  const ask = (...w) => new Promise((r) => { waiting.push(r); j.stdin.write(w.join(' ') + '\n'); });
  const b = (x) => Buffer.from(x).toString('base64');

  // Signatures: RFC 8032's first three test vectors, then random ones of Node's, whole and changed.
  const rfc = [
    ['d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a', '', 'e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b'],
    ['3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c', '72', '92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00'],
    ['fc51cd8e6218a1a38da47ed00230f0580816ed13ba3303ac5deb911548908025', 'af82', '6291d657deec24024827e69c3abe01a30ce548a284743a445e3680d7db5ac3ac18ff9b538d16f290ae67f760984dc6594a7c15e9716ed28dc027beceea1ec40a'],
  ].map((v) => v.map((h) => Buffer.from(h, 'hex')));
  let ok = true;
  for (const [k, m, s] of rfc) ok = ok && (await ask('sig', b(k), b(m), b(s))) === 'true';
  check('the standard\'s own signatures are taken', ok);
  let good = 0, bad = 0;
  for (let i = 0; i < 30; i++) {
    const k = crypto.generateKeyPairSync('ed25519'), pub = k.publicKey.export({ format: 'der', type: 'spki' }), m = crypto.randomBytes(200 + i), s = crypto.sign(null, m, k.privateKey);
    if ((await ask('sig', b(pub), b(m), b(s))) === 'true') good++;
    const m2 = Buffer.from(m), s2 = Buffer.from(s); m2[i] ^= 1; s2[i * 2] ^= 4;
    const other = crypto.generateKeyPairSync('ed25519').publicKey.export({ format: 'der', type: 'spki' });
    for (const [x, y, z] of [[pub, m2, s], [pub, m, s2], [other, m, s], [pub, m, s.subarray(0, 63)], [pub.subarray(0, 40), m, s]]) if ((await ask('sig', b(x), b(y), b(z))) === 'true') bad++;
  }
  check('Node\'s are taken, none with a changed message, signature or key', good === 30 && bad === 0, `${good} of 30 taken, ${bad} wrong ones`);
  const big = Buffer.concat([rfc[0][2].subarray(0, 32), Buffer.from([...rfc[0][2].subarray(32)])]);
  { let v = 0n; for (let i = 31; i >= 0; i--) v = (v << 8n) | BigInt(big[32 + i]); v += (1n << 252n) + 27742317777372353535851937790883648493n; for (let i = 0; i < 32; i++) { big[32 + i] = Number(v & 255n); v >>= 8n; } }
  check('a signature with its number written another way (s + L) is not taken', (await ask('sig', b(rfc[0][0]), b(rfc[0][1]), b(big))) === 'false');

  // The channel: the app's half in Java, the helper's in JavaScript (as release/test-admin.js has it).
  let fine = 0;
  for (let i = 0; i < 40; i++) {
    const [pub, d] = (await ask('key')).split(' ');
    const again = await ask('key', pub, d);
    const said = [], got = [];
    const helper = chan.standIn({ trusted: [pub], send: (k, x) => said.push([k, x]), onInput: (l) => got.push(...l) });
    helper.take('H', Buffer.from(await ask('hello'), 'base64'));
    const [res, up, down, pc] = (await ask('answer', b(said[0][1]))).split(' ');
    if (res !== 'ok') continue;
    const front = chan.said(chan.opener(Buffer.from(down, 'base64'))(said[1][1]));
    helper.take('E', chan.sealer(Buffer.from(up, 'base64'))(chan.input(1, 1, [chan.key(0, 30, 8)])));
    if (chan.validPub(pub) && again === `${pub} ${d}` && pc === helper.pub && front.type === 'ctx' && got.length === 1 && got[0].key.scan === 30) fine++;
  }
  check('forty channels between the app\'s half and the helper\'s: the same keys, both directions, the PC\'s own key told', fine === 40, `${fine} of 40`);
  const [pub] = (await ask('key')).split(' ');
  const refuse = async (trusted, change = (x) => x) => { let a = null; const h = chan.standIn({ trusted, send: (k, x) => { if (k === 'h') a = x; } }); h.take('H', Buffer.from(await ask('hello'), 'base64')); return ask('answer', b(change(a))); };
  const flip = (at) => (x) => { const y = Buffer.from(x); y[at] ^= 1; return y; };
  const r = [await refuse([]), await refuse([pub], flip(20)), await refuse([pub], flip(100)), await refuse([pub], (x) => x.subarray(0, 100)), await refuse([pub], flip(0))];
  check('a phone not allowed is told so; a point that is not on the curve, a short answer or another protocol is refused', r[0] === 'no untrusted' && r.slice(1).every((x) => x === 'no bad'), r.join(', '));

  j.stdin.end();
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  console.log(failed ? `\n${failed} FAILED (of ${n})` : `\nALL PASS (${n})`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log('FAIL  ' + (e && e.stack || e)); process.exit(1); });
