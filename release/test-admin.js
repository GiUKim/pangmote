// The channel for administrator windows (Windows hosts): the service's own program (host/bin/winassist.exe, the
// committed file) against the client app's side (host/adminchan.js). The program runs as `winassist.exe dry`: a pipe of
// its own, keys in a folder of the test's, what would be injected is printed and nothing is, what is in front is what the
// test says. So no input reaches this PC, and no administrator rights are needed. Elsewhere than on Windows only the
// JavaScript side runs, against its own stand-in.
//   node release/test-admin.js
'use strict';
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const chan = require('../host/adminchan');

let failed = 0;
const check = (name, ok, info) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : '  ' + JSON.stringify(info)}`); if (!ok) failed++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 3000) => { for (const end = Date.now() + ms; Date.now() < end;) { const v = f(); if (v) return v; await sleep(10); } return f(); };
const MF = { MOVE: 1, LD: 2, LU: 4, WHEEL: 0x800 };

(async () => {
  // ---- the JavaScript side on its own
  {
    const key = chan.newKey(), got = [], sent = [];
    let c = null;
    const h = chan.standIn({ trusted: [key.pub], send: (k, b) => sent.push([k, b]), onInput: (l, fresh) => got.push([l, fresh]) });
    const hi = chan.hello(key);
    h.take('H', hi.bytes);
    const a = chan.answered(hi, sent[0][1]);
    c = { seal: chan.sealer(a.up), open: chan.opener(a.down) };
    const first = chan.said(c.open(sent[1][1]));
    h.front({ state: 1, title: '설치', exe: 'setup.exe', rect: { x: -5, y: 6, w: 7, h: 8 } });
    const ctx = chan.said(c.open(sent[2][1]));
    h.take('E', c.seal(chan.input(5, ctx.id, [chan.mouse(MF.LD, 3, -4), chan.key(1, 2, 3)])));
    check('the two sides agree, and what is said and sent arrives as it was', a.ok && a.pc === h.pub && first.state === 0 && ctx.title === '설치' && ctx.exe === 'setup.exe' && ctx.rect.x === -5
      && got.length === 1 && got[0][1] === true && got[0][0][0].mouse.y === -4 && got[0][0][1].key.flags === 3, { a: a.ok, first, ctx, got });
    const other = chan.hello(chan.newKey());
    sent.length = 0; h.take('H', other.bytes);
    check('an app that is not allowed is told so', chan.answered(other, sent[0][1]).why === 'untrusted', sent.length);
  }
  if (process.platform !== 'win32') { console.log(failed ? `\n${failed} FAILED` : '\nALL PASS (the service itself only on Windows)'); process.exit(failed ? 1 : 0); }

  // ---- the service's program
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pangmote-admin-'));
  const exe = path.join(dir, 'winassist.exe');
  fs.copyFileSync(path.join(__dirname, '..', 'host', 'bin', 'winassist.exe'), exe);
  const PIPE = `\\\\.\\pipe\\pangmote-test-admin-${process.pid}`;
  const sid = (/S-1-[\d-]+/.exec(spawnSync(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8' }).stdout) || [''])[0];
  const key = chan.newKey(), stranger = chan.newKey();
  const list = (lines) => fs.writeFileSync(path.join(dir, 'trusted.txt'), ['pangmote-trusted 1', 'host x', ...lines, ''].join('\n'));
  list([`${sid} ${key.pub} 내 노트북`, `S-1-5-21-1-2-3-1001 ${stranger.pub} 다른 계정의 기기`]);

  const p = spawn(exe, ['dry', PIPE], { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
  let printed = [], rest = '';
  p.stdout.on('data', (d) => { const l = (rest + d).split(/\r?\n/); rest = l.pop(); printed.push(...l); });
  let s = null;
  for (let i = 0; i < 100 && !s; i++) s = await new Promise((r) => { const c = net.connect(PIPE, () => r(c)); c.on('error', () => setTimeout(() => r(null), 50)); });
  if (!s) { check('the helper opened its pipe', false); process.exit(1); }
  let buf = Buffer.alloc(0), msgs = [], closed = false;
  s.on('error', () => {}); s.on('close', () => { closed = true; });
  s.on('data', (d) => {
    buf = Buffer.concat([buf, d]);
    for (;;) {
      if (buf[0] === 0x53) { if (buf.length < 2) return; buf = buf.subarray(2); continue; }
      if (buf.length < 3) return;
      const n = buf.readUInt16LE(1);
      if (buf.length < 3 + n) return;
      msgs.push([String.fromCharCode(buf[0]), Buffer.from(buf.subarray(3, 3 + n))]);
      buf = buf.subarray(3 + n);
    }
  });
  const post = (tag, body = Buffer.alloc(0)) => { const h = Buffer.alloc(3); h[0] = tag.charCodeAt(0); h.writeUInt16LE(body.length, 1); s.write(Buffer.concat([h, body])); };
  const front = (state, pid = 0, title = '') => p.stdin.write(`ctx ${state} ${pid} ${title}\n`);
  let c = null, heard = [];
  const t0 = Date.now(), clock = () => Date.now() - t0;
  async function open(k = key) {
    msgs = [];
    const hi = chan.hello(k);
    post('H', hi.bytes);
    const m = await until(() => msgs.find((x) => x[0] === 'h'));
    const a = chan.answered(hi, m ? m[1] : Buffer.alloc(0));
    if (a.ok) { c = { seal: chan.sealer(a.up), open: chan.opener(a.down), n: 0 }; heard = []; }
    return a;
  }
  const hear = () => { for (; c.n < msgs.length; c.n++) if (msgs[c.n][0] === 'e') heard.push(chan.said(c.open(msgs[c.n][1]))); return heard; };
  const last = (t) => [...hear()].reverse().find((x) => x.type === t);
  const ctxIs = (state, title) => until(() => { const x = last('ctx'); return x && x.state === state && (title === undefined || x.title === title) ? x : null; });
  const press = async (id, recs, at = clock()) => { printed = []; heard.length = 0; post('E', c.seal(chan.input(at, id, recs))); await until(() => printed.length >= recs.length || last('no'), 700); await sleep(20); return { got: printed.slice(), no: last('no') }; };

  try {
    let a = await open(stranger);
    check('an app allowed for another account of the PC is refused', !a.ok && a.why === 'untrusted', a);
    a = await open(chan.newKey());
    check('an app nobody allowed is refused', !a.ok && a.why === 'untrusted', a);
    post('E', Buffer.alloc(40)); // nothing is up: ignored
    a = await open();
    check('an allowed app gets a channel; the PC made itself a key', a.ok && chan.validPub(a.pc) && fs.statSync(path.join(dir, 'admin.key')).size === 96, a);
    const pc = a.pc;
    let x = await ctxIs(0);
    check('it is told at once that nothing special is in front', !!x, heard);

    let r = await press(12345, [chan.mouse(MF.MOVE, 0, 0), chan.mouse(MF.LD)]);
    check('an ordinary window in front takes a press whatever its number says (the host could do the same)', r.got.length === 2 && /^mouse c001 0 0 0$/.test(r.got[0]) && r.got[1] === 'mouse 2 0 0 0', r);
    await press(1, [chan.mouse(MF.LU)]);

    front(1, 4711, '설치 - 시험'); x = await ctxIs(1, '설치 - 시험');
    check('a program running as administrator in front is told, with its title', !!x && x.id > 0, heard);
    const setup = x.id;
    r = await press(setup, [chan.key(0, 0x1e, 8), chan.key(0, 0x1e, 10)]);
    check('a key with its number goes in', r.got.join() === 'key 0 1e 8,key 0 1e a', r);
    r = await press(setup - 1, [chan.mouse(MF.LD)]);
    check('a press meant for what was in front before does not', !r.got.length && r.no && r.no.why === 'context', r);
    r = await press(setup - 1, [chan.mouse(MF.LU)]);
    check('a release always goes', r.got.length === 1, r);
    front(1, 4711, '설치 - 다음 단계'); x = await ctxIs(1, '설치 - 다음 단계');
    check('the same program\'s next window keeps the number', !!x && x.id === setup, x);

    front(2); x = await ctxIs(2);
    r = await press(x.id, [chan.key(0, 0x1c, 8)]);
    check('a UAC prompt takes nothing in its first moment', !r.got.length && r.no && r.no.why === 'soon', r);
    r = await press(setup, [chan.key(0, 0x1c, 8)]);
    check('nor ever what was meant for the window before it', !r.got.length && r.no && r.no.why === 'context', r);
    await sleep(450);
    r = await press(x.id, [chan.key(0, 0x1c, 8), chan.key(0, 0x1c, 10)]);
    check('then a press with its number goes in', r.got.length === 2, r);
    const uac = x.id;
    front(0); await ctxIs(0); front(2); x = await ctxIs(2); await sleep(450);
    r = await press(uac, [chan.key(0, 0x1c, 8)]);
    check('the next prompt is another one', x.id !== uac && !r.got.length && r.no && r.no.why === 'context', r);

    front(3); x = await ctxIs(3);
    r = await press(x.id, [chan.key(0, 0x1c, 8)]);
    check('never while the PC is locked', !r.got.length && r.no && r.no.why === 'locked', r);
    front(4, 99, 'Pangmote'); x = await ctxIs(4);
    r = await press(x.id, [chan.mouse(MF.LD)]);
    check('never into Pangmote\'s own programs', !r.got.length && r.no && r.no.why === 'own', r);

    front(1, 5000, 'X'); x = await ctxIs(1, 'X');
    r = await press(x.id, [chan.mouse(MF.WHEEL, 0, 0, -120)], clock() - 5000);
    check('a press that comes 5 s late is dropped', !r.got.length && r.no && r.no.why === 'late', r);
    r = await press(x.id, [chan.mouse(MF.WHEEL, 0, 0, -120)]);
    check('the next one in time is not', r.got.join() === 'mouse 800 0 0 -120', r);

    await press(x.id, [chan.mouse(MF.LD), chan.key(0x10, 0, 0)]);
    printed = []; post('E', c.seal(chan.message(3, clock()))); await until(() => printed.length >= 4);
    check('"let go" releases what is held, with a key without a meaning first', printed.join() === 'key e8 0 0,key e8 0 2,key 10 0 2,mouse 4 0 0 0', printed);
    await press(x.id, [chan.mouse(MF.LD)]);
    printed = []; post('X'); await until(() => printed.length >= 3);
    check('and so does the client leaving', printed.includes('mouse 4 0 0 0'), printed);
    printed = []; post('E', c.seal(chan.input(clock(), x.id, [chan.mouse(MF.LD)]))); await sleep(150);
    check('after that nothing goes in', !printed.length, printed);

    a = await open(); await ctxIs(1);
    check('the PC keeps its key', a.ok && a.pc === pc, a);
    const m1 = c.seal(chan.input(clock(), last('ctx').id, [chan.key(0x41, 0, 0)]));
    printed = []; post('E', m1); await until(() => printed.length);
    const once = printed.length;
    printed = []; msgs = msgs.slice(0, c.n); post('E', m1); await until(() => msgs.some((q) => q[0] === 'x'));
    check('a message sent again ends the channel', once === 1 && msgs.some((q) => q[0] === 'x') && !printed.some((l) => l === 'key 41 0 0') && printed.includes('key 41 0 2'), { once, printed });
    a = await open(); await ctxIs(1);
    const bad = c.seal(chan.input(clock(), last('ctx').id, [chan.key(0x41, 0, 0)])); bad[6] ^= 1;
    printed = []; post('E', bad); await until(() => msgs.some((q) => q[0] === 'x'));
    check('and so does a changed one', !printed.length && msgs.some((q) => q[0] === 'x'), printed);
    const hi = chan.hello(key); hi.bytes[120] ^= 1; msgs = []; post('H', hi.bytes);
    const m = await until(() => msgs.find((q) => q[0] === 'h'));
    check('a hello with a point that is not on the curve is refused', !!m && m[1][4] === 3, m && m[1][4]);
    list([]); a = await open();
    check('taken off the list, the app is refused at its next hello', !a.ok && a.why === 'untrusted', a);
    list([`${sid} ${key.pub} 내 노트북`]); a = await open(); await ctxIs(1);
    await press(last('ctx').id, [chan.key(0x42, 0, 0)]);
    printed = []; s.destroy(); await until(() => p.exitCode !== null, 4000);
    check('the host gone, everything is let go and the helper ends', printed.includes('key 42 0 2') && p.exitCode === 0, { printed, code: p.exitCode });
    check('its log holds no title', !/설치|시험/.test(fs.readFileSync(path.join(dir, 'assist.log'), 'utf8')));
  } finally {
    if (p.exitCode === null) p.kill();
    await sleep(100);
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  }
  console.log(failed ? `\n${failed} FAILED` : '\nALL PASS');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
