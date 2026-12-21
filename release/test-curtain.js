#!/usr/bin/env node
// The privacy screen (host/curtain.js): who may turn it on, when it goes, what the helper is told; with a stand-in for the
// helper and a clock of its own. Plain Node, no Electron.
//
// --real (Windows): also the real helper (host/curtain-win.js) as main.js starts it: two small black windows near the
// top of the primary monitor for a few seconds, over a white window of this test; checked that Windows reads the white through them
// (left out of the capture), that they are click-through, topmost and not activated, that a beat missing lifts them and
// that they go with the helper's stdin. --inject (with --real; CI, a test PC): input injected as the host does it
// (SendInput) does not lift them. Never on the person's PC with --inject.
'use strict';
const path = require('path');
const C = require('../host/curtain');

let pass = 0, fail = 0;
function check(name, ok, detail) {
  if (ok) { pass++; console.log('PASS  ' + name); } else { fail++; console.log('FAIL  ' + name + (detail ? '\n      ' + detail : '')); }
}
const tick = () => new Promise((r) => setImmediate(r));

// ---- a clock of its own ------------------------------------------------------------------------------------------
let now = 0, seq = 0;
const timers = new Map();
Object.assign(C.T, {
  setTimeout: (f, ms) => { const id = ++seq; timers.set(id, { at: now + ms, f }); return id; },
  clearTimeout: (id) => { timers.delete(id); },
  setInterval: (f, ms) => { const id = ++seq; timers.set(id, { at: now + ms, f, every: ms }); return id; },
  clearInterval: (id) => { timers.delete(id); },
  log: () => {},
});
async function advance(ms) {
  const end = now + ms;
  for (;;) {
    let next = null;
    for (const [id, t] of timers) if (t.at <= end && (!next || t.at < next[1].at)) next = [id, t];
    if (!next) break;
    const [id, t] = next;
    now = t.at;
    if (t.every) t.at += t.every; else timers.delete(id);
    t.f();
    await tick();
  }
  now = end;
}

let helpers = [], cursors = [], changes = [], allowed = true, live = true, rects = [{ x: 0, y: 0, width: 1920, height: 1080 }, { x: 1920, y: 0, width: 1280, height: 1024 }];
Object.assign(C.T, {
  platform: 'win32', release: () => '10.0.19045',
  spawn: () => { const h = C.standIn(); helpers.push(h); return h; },
  rects: () => rects, cursors: (on) => cursors.push(on), allowed: () => allowed, live: () => live,
});
C.onChange((o) => changes.push({ on: o.on, why: o.why, owner: o.who && o.who.owner }));
const A = { owner: 'pk:A', via: 'key', name: 'A (키)' }, B = { owner: 'dev:0123456789abcdef', via: 'device', dev: '0123456789abcdef', name: 'B' };
const last = () => helpers[helpers.length - 1];
const reset = async () => { C.stop(); await tick(); await tick(); helpers = []; cursors = []; changes = []; allowed = true; live = true; };

(async () => {
  // Which PCs can have it.
  {
    const r = [];
    for (const [p, v] of [['win32', '10.0.19045'], ['win32', '10.0.26200'], ['win32', '10.0.18363'], ['win32', '6.3.9600'], ['linux', '6.8.0'], ['darwin', '24.0.0']]) {
      Object.assign(C.T, { platform: p, release: () => v });
      r.push(C.unsupported());
    }
    Object.assign(C.T, { platform: 'win32', release: () => '10.0.19045' });
    check('which PCs can have it: Windows 10 2004 (19041) and later; older Windows "old"; Linux and macOS "os" for now', JSON.stringify(r) === JSON.stringify(['', '', 'old', 'old', 'os', 'os']), JSON.stringify(r));
  }
  // Refused: a one-time code's session, a phone's QR pairing, not allowed here, no session, a page without its own key.
  {
    const out = [];
    out.push((await C.set(true, { ...A, via: 'code' })).why);
    out.push((await C.set(true, { ...A, via: 'qr' })).why);
    allowed = false; out.push((await C.set(true, A)).why); allowed = true;
    live = false; out.push((await C.set(true, A)).why); live = true;
    out.push((await C.set(true, { via: 'key', owner: '' })).why);
    check('refused for a one-time code, a QR pairing, when not allowed at the PC, without a session, and for a page without its own key: nothing started',
      JSON.stringify(out) === JSON.stringify(['via', 'via', 'denied', 'nosession', 'via']) && helpers.length === 0 && !C.isOn() && changes.length === 0, JSON.stringify({ out, helpers: helpers.length }));
  }
  // On: the helper gets every monitor, the cursors are hidden, one change is told; asked again by the same session: nothing more.
  {
    const r = await C.set(true, A);
    const h = last();
    const on = h && h.calls.find((c) => c.c === 'on');
    const again = await C.set(true, A);
    check('on: every monitor to the helper (physical rectangles), the cursors hidden, the change told once; asked again: nothing more',
      r.ok && r.on && on && JSON.stringify(on.rects) === JSON.stringify([[0, 0, 1920, 1080], [1920, 0, 1280, 1024]]) && JSON.stringify(cursors) === '[true]'
      && changes.length === 1 && changes[0].on && changes[0].owner === 'pk:A' && again.ok && h.calls.filter((c) => c.c === 'on').length === 1 && C.isOn(),
      JSON.stringify({ r, calls: h && h.calls, cursors, changes }));
    // Beats while on.
    await advance(C.BEAT_MS * 3 + 10);
    const beats = h.calls.filter((c) => c.c === 'beat').length;
    // A real input at the PC lifts it.
    h.local('key');
    await tick();
    await advance(C.BEAT_MS * 3);
    const beatsAfter = h.calls.filter((c) => c.c === 'beat').length;
    check('beats go to the helper while on (every 2 s) and stop after; a key at the PC lifts it: told as "local", the cursors back',
      beats === 3 && beatsAfter === 3 && !C.isOn() && changes.length === 2 && !changes[1].on && changes[1].why === 'local' && JSON.stringify(cursors) === '[true,false]',
      JSON.stringify({ beats, beatsAfter, changes, cursors }));
    // The helper ends a while after it went, and the next time a new one starts.
    await advance(C.IDLE_MS + 10);
    const killed = h.calls.some((c) => c.c === 'kill');
    await C.set(true, A);
    check('the helper ends two minutes after the curtain went; turned on again, a new one starts', killed && helpers.length === 2 && C.isOn(), JSON.stringify({ killed, helpers: helpers.length }));
    const r2 = await C.set(false, A);
    check('off from the client: told as "remote"; asked off again: nothing', r2.ok && !r2.on && r2.why === 'remote' && changes[changes.length - 1].why === 'remote' && (await C.set(false, A)).why === '', JSON.stringify({ r2, changes }));
  }
  await reset();
  // The session's end.
  {
    await C.set(true, A);
    C.ended(A, true);
    const deliberate = !C.isOn() && changes[changes.length - 1].why === 'end';
    await C.set(true, A);
    C.ended(A, false);
    const kept = C.isOn() && C.state().grace;
    await advance(C.GRACE_MS - 1000);
    C.session(A); // its client comes back
    await advance(5000);
    const back = C.isOn() && !C.state().grace;
    C.ended(A, false);
    await advance(C.GRACE_MS + 10);
    const gone = !C.isOn() && changes[changes.length - 1].why === 'end';
    check('its session ended on purpose: off at once; lost: kept a minute, kept when its client comes back, off when it does not',
      deliberate && kept && back && gone, JSON.stringify({ deliberate, kept, back, gone, changes }));
    await C.set(true, A);
    C.ended(A, false);
    C.session(B); // someone else's session
    const other = !C.isOn() && changes[changes.length - 1].why === 'other';
    await C.set(true, A);
    C.session({ ...A, via: 'code' });
    const code = !C.isOn() && changes[changes.length - 1].why === 'other';
    await C.set(true, B);
    C.session({ ...B });
    const sameDev = C.isOn();
    C.ended(A, false); // an end that is not its own
    const notOwn = !C.isOn() && changes[changes.length - 1].why === 'end';
    check('anyone else\'s session ends it at once (another page, a one-time code on the same page\'s key); a device\'s own session keeps it; an end of another session ends it',
      other && code && sameDev && notOwn, JSON.stringify({ other, code, sameDev, notOwn }));
  }
  await reset();
  // What goes wrong.
  {
    // The helper cannot put the windows up (affinity refused): failed, nothing told, cursors back.
    C.T.spawn = () => { const h = C.standIn(); helpers.push(h); const send = h.send; h.send = (o) => { if (o.c === 'on') { h.calls.push(o); setImmediate(() => h.fail('affinity 8 0')); } else send(o); }; return h; };
    const r = await C.set(true, A);
    const failed = !r.ok && r.why === 'failed' && !C.isOn() && changes.length === 0 && JSON.stringify(cursors) === '[true,false]';
    // It does not answer.
    C.T.spawn = () => { const h = C.standIn(); helpers.push(h); h.send = (o) => h.calls.push(o); return h; };
    await reset();
    C.T.spawn = () => { const h = C.standIn(); helpers.push(h); h.send = (o) => h.calls.push(o); return h; };
    const p = C.set(true, A);
    await advance(C.SHOW_WAIT_MS + 10);
    const r2 = await p;
    const silent = !r2.ok && r2.why === 'failed' && !C.isOn() && changes.length === 0;
    C.T.spawn = () => { const h = C.standIn(); helpers.push(h); return h; };
    await reset();
    // It ends while the windows are up (they go with it).
    await C.set(true, A);
    last().exit(3);
    await tick();
    const ended = !C.isOn() && changes[changes.length - 1].why === 'helper';
    // It says this process stopped beating (it lifted the windows itself).
    await C.set(true, A);
    last().say({ e: 'hidden', why: 'beat' });
    const stall = !C.isOn() && changes[changes.length - 1].why === 'stall';
    check('the helper cannot put the windows up (the capture exclusion refused): failed, nothing told, the cursors back; it does not answer: failed after 6 s; it ends: off as "helper"; it lifted them for want of a beat: off as "stall"',
      failed && silent && ended && stall, JSON.stringify({ failed, silent, ended, stall, r, r2, changes }));
  }
  await reset();
  // The monitors change while on: put up again on the new ones; no monitors: refused.
  {
    await C.set(true, A);
    rects = [{ x: -1280, y: 0, width: 1280, height: 1024 }];
    C.displays();
    const ons = last().calls.filter((c) => c.c === 'on');
    rects = [];
    await C.set(false, A);
    const none = await C.set(true, A);
    rects = [{ x: 0, y: 0, width: 1920, height: 1080 }];
    check('the monitors change while on: the helper gets the new ones; none at all: refused', ons.length === 2 && JSON.stringify(ons[1].rects) === '[[-1280,0,1280,1024]]' && !none.ok && none.why === 'failed', JSON.stringify({ ons, none }));
  }
  await reset();
  // The host page goes away, the host quits.
  {
    await C.set(true, A);
    C.lift('gone');
    const gone = !C.isOn() && changes[changes.length - 1].why === 'gone';
    await C.set(true, A);
    const h = last();
    C.stop();
    await tick();
    check('the host page went away: off as "gone"; the host quits: off and the helper ended', gone && !C.isOn() && h.calls.some((c) => c.c === 'kill'), JSON.stringify({ gone, calls: h.calls }));
  }

  if (process.argv.includes('--real')) await real(process.argv.includes('--inject'));
  console.log(fail ? `\n${fail} FAILED, ${pass} passed` : `\nALL PASS (${pass})`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

// ---- the real helper (Windows) -------------------------------------------------------------------------------------
async function real(inject) {
  if (process.platform !== 'win32') { console.log('INFO  --real: Windows only, skipped'); return; }
  const koffi = require(require.resolve('koffi', { paths: [path.join(__dirname, '..', 'host')] }));
  const user32 = koffi.load('user32.dll'), gdi32 = koffi.load('gdi32.dll'), kernel32 = koffi.load('kernel32.dll');
  const U = {
    FindWindowExW: user32.func('intptr_t FindWindowExW(intptr_t parent, intptr_t after, str16 cls, str16 name)'),
    GetWindowLongPtrW: user32.func('intptr_t GetWindowLongPtrW(intptr_t hwnd, int i)'),
    IsWindowVisible: user32.func('int IsWindowVisible(intptr_t hwnd)'),
    GetForegroundWindow: user32.func('intptr_t GetForegroundWindow()'),
    GetWindowRect: user32.func('int GetWindowRect(intptr_t hwnd, _Out_ int32_t *rect)'),
    WindowFromPoint: user32.func('intptr_t WindowFromPoint(int64_t pt)'),
    GetAncestor: user32.func('intptr_t GetAncestor(intptr_t hwnd, uint32_t flags)'),
    CreateWindowExW: user32.func('intptr_t CreateWindowExW(uint32_t ex, str16 cls, str16 name, uint32_t style, int x, int y, int w, int h, intptr_t parent, intptr_t menu, intptr_t inst, intptr_t param)'),
    DestroyWindow: user32.func('int DestroyWindow(intptr_t hwnd)'),
    ShowWindow: user32.func('int ShowWindow(intptr_t hwnd, int cmd)'),
    SetWindowPos: user32.func('int SetWindowPos(intptr_t hwnd, intptr_t after, int x, int y, int cx, int cy, uint32_t flags)'),
    RegisterClassExW: user32.func('uint16_t RegisterClassExW(void *wc)'),
    PeekMessageW: user32.func('int PeekMessageW(void *msg, intptr_t hwnd, uint32_t min, uint32_t max, uint32_t remove)'),
    DispatchMessageW: user32.func('intptr_t DispatchMessageW(void *msg)'),
    GetDC: user32.func('intptr_t GetDC(intptr_t hwnd)'),
    ReleaseDC: user32.func('int ReleaseDC(intptr_t hwnd, intptr_t hdc)'),
    GetPixel: gdi32.func('uint32_t GetPixel(intptr_t hdc, int x, int y)'),
    SendInput: user32.func('uint32_t SendInput(uint32_t n, void *inputs, int size)'),
    SetProcessDpiAwarenessContext: user32.func('int SetProcessDpiAwarenessContext(intptr_t ctx)'),
    GetStockObject: gdi32.func('intptr_t GetStockObject(int i)'),
    GetModuleHandleW: kernel32.func('intptr_t GetModuleHandleW(str16 name)'),
    GetLastError: kernel32.func('uint32_t GetLastError()'),
    GetProcAddress: kernel32.func('intptr_t GetProcAddress(intptr_t mod, str name)'),
  };
  U.SetProcessDpiAwarenessContext(-4);
  const MSG = Buffer.alloc(48);
  const pump = (ms) => new Promise((res) => { const end = Date.now() + ms; const t = setInterval(() => { while (U.PeekMessageW(MSG, 0, 0, 0, 1)) U.DispatchMessageW(MSG); if (Date.now() >= end) { clearInterval(t); res(); } }, 10); });
  // A white window of this test where the black ones go: Windows' screen read (GDI, which honours the exclusion as the
  // desktop duplication does) must find white there while they are up.
  const inst = U.GetModuleHandleW(null);
  const cls = Buffer.from('PangmoteCurtainTestWhite\0', 'utf16le');
  const wc = Buffer.alloc(80);
  wc.writeUInt32LE(80, 0);
  wc.writeBigInt64LE(BigInt(U.GetProcAddress(U.GetModuleHandleW('user32.dll'), 'DefWindowProcW')), 8);
  wc.writeBigInt64LE(BigInt(inst), 24);
  wc.writeBigInt64LE(BigInt(U.GetStockObject(0)), 48); // WHITE_BRUSH
  wc.writeBigUInt64LE(koffi.address(cls), 64);
  const atom = U.RegisterClassExW(wc), atomErr = atom ? 0 : U.GetLastError();
  // Away from the desktop's icons (top left) and the taskbar: the middle of the top of the primary monitor's area.
  const X = 400, Y = 160, W = 96, H = 96;
  const white = U.CreateWindowExW(0x8 | 0x80 | 0x08000000, 'PangmoteCurtainTestWhite', '', 0x80000000, X, Y, W * 2 + 16, H, 0, 0, inst, 0);
  const createErr = white ? 0 : U.GetLastError();
  U.ShowWindow(white, 4);
  U.SetWindowPos(white, -1, X, Y, W * 2 + 16, H, 0x10 | 0x40);
  await pump(400);
  const wr = [0, 0, 0, 0]; U.GetWindowRect(white, wr);
  const whiteState = { atom, atomErr, createErr, visible: U.IsWindowVisible(white), rect: wr };
  const screenAt = (x, y) => { const dc = U.GetDC(0); const c = U.GetPixel(dc, x, y); U.ReleaseDC(0, dc); return c; };
  const before = screenAt(X + W / 2, Y + H / 2);

  const { spawn } = require('child_process');
  const helper = spawn(process.execPath, [path.join(__dirname, '..', 'host', 'curtain-win.js')], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, NODE_PATH: path.join(__dirname, '..', 'host', 'node_modules') } });
  const msgs = [];
  let buf = '', errs = '';
  helper.stdout.setEncoding('utf8');
  helper.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { try { msgs.push(JSON.parse(buf.slice(0, i))); } catch {} buf = buf.slice(i + 1); } });
  helper.stderr.on('data', (d) => { errs += d; });
  const exited = new Promise((r) => helper.on('exit', r));
  const waitFor = async (pred, ms) => { const end = Date.now() + ms; while (Date.now() < end) { const m = msgs.find(pred); if (m) return m; await pump(30); } return null; };
  const send = (o) => helper.stdin.write(JSON.stringify(o) + '\n');
  const ready = await waitFor((m) => m.e === 'ready', 8000);
  const fg = U.GetForegroundWindow();
  send({ c: 'on', rects: [[X, Y, W, H], [X + W + 16, Y, W, H]] });
  const shown = await waitFor((m) => m.e === 'shown', 5000);
  await pump(300);
  const wins = [];
  for (let h = U.FindWindowExW(0, 0, 'PangmotePrivacy', null); h; h = U.FindWindowExW(0, h, 'PangmotePrivacy', null)) if (U.IsWindowVisible(h)) wins.push(h);
  const ex = wins.map((h) => Number(U.GetWindowLongPtrW(h, -20)));
  const needEx = 0x8 | 0x20 | 0x80 | 0x80000 | 0x08000000;
  const during = screenAt(X + W / 2, Y + H / 2);
  const pt = (BigInt(Y + H / 2) << 32n) | BigInt(X + W / 2);
  const under = U.GetAncestor(U.WindowFromPoint(pt), 2);
  check('the real helper: two black windows where asked (physical pixels), topmost, click-through, layered, not activated, not in the taskbar; left out of the capture (the white below is what Windows reads); the window under the point is the one below; the window in front did not change',
    ready && shown && shown.n === 2 && JSON.stringify(shown.aff) === '[17,17]' && JSON.stringify(shown.placed) === JSON.stringify([[X, Y, W, H], [X + W + 16, Y, W, H]])
    && wins.length === 2 && ex.every((e) => (e & needEx) === needEx) && before === 0xFFFFFF && during === 0xFFFFFF && Number(under) === Number(white) && Number(U.GetForegroundWindow()) === Number(fg),
    JSON.stringify({ ready: !!ready, shown, wins: wins.length, ex: ex.map((e) => e.toString(16)), before: before.toString(16), during: during.toString(16), under: Number(under), white: Number(white), whiteState, errs: errs.slice(0, 300) }));
  if (inject) {
    // Input as the host injects it: a relative move there and back, and Shift pressed and let go.
    const inp = Buffer.alloc(40 * 4);
    const mouse = (o, dx, dy) => { inp.writeUInt32LE(0, o); inp.writeInt32LE(dx, o + 8); inp.writeInt32LE(dy, o + 12); inp.writeUInt32LE(0x1, o + 20); };
    const key = (o, up) => { inp.writeUInt32LE(1, o); inp.writeUInt16LE(0x10, o + 8); inp.writeUInt32LE(up ? 2 : 0, o + 12); };
    mouse(0, 40, 0); mouse(40, -40, 0); key(80, false); key(120, true);
    const n = U.SendInput(4, inp, 40);
    send({ c: 'beat' });
    await pump(800);
    const lifted = msgs.find((m) => m.e === 'local');
    check('input injected as the host does it (SendInput: a move, Shift) does not lift them', n === 4 && !lifted && wins.every((h) => U.IsWindowVisible(h)), JSON.stringify({ n, lifted }));
  }
  // No beat for 10 s: the helper lifts them itself.
  const beatGone = await waitFor((m) => m.e === 'hidden' && m.why === 'beat', 13000);
  const afterBeat = wins.filter((h) => U.IsWindowVisible(h)).length;
  // Up again, then the helper's stdin closes (the host ended): it ends, and its windows with it.
  send({ c: 'on', rects: [[X, Y, W, H]] });
  const again = await waitFor((m) => m.e === 'shown' && m !== shown, 5000);
  helper.stdin.end();
  const code = await Promise.race([exited, new Promise((r) => setTimeout(() => r('timeout'), 5000))]);
  await pump(200);
  const left = U.FindWindowExW(0, 0, 'PangmotePrivacy', null);
  check('no beat for 10 s: the helper lifts them itself; its stdin closed (the host ended): it ends and its windows go',
    beatGone && afterBeat === 0 && again && code !== 'timeout' && !left, JSON.stringify({ beatGone: !!beatGone, afterBeat, again: !!again, code, left: Number(left) }));
  U.DestroyWindow(white);
}
