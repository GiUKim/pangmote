// The privacy screen's windows (Windows; curtain.js decides when). Run by main.js as a small process of its own
// (this program as Node), so that the windows go when it goes: main.js holds its stdin, and the host's end (a crash
// too) closes it, as does Node's job object, which ends a child with its parent.
//
// One black window per monitor (physical pixels, this process per-monitor DPI aware): a class of its own whose
// procedure is DefWindowProc and whose background is the black stock brush (Windows paints it; no script callback),
// layered at full alpha (a layered window made with UpdateLayeredWindow refused the exclusion on Windows 10, error 8),
// click-through (WS_EX_TRANSPARENT), no activation, not in the taskbar or Alt+Tab, topmost (set again every 250 ms: a
// program running as administrator may put its own topmost window over it, and setting ours again wins it back,
// measured in the test VMs), and left out of every capture (SetWindowDisplayAffinity WDA_EXCLUDEFROMCAPTURE, read back
// before the window is shown: a black window that the capture saw would blind the client). Measured 2026-12-21 on
// Windows 10 22H2 and Windows 11 25H2: the screens black, the desktop duplication and GDI read the desktop as it is,
// clicks reach the windows below. Not covered, by Windows' design: the Start menu, the taskbar once used, the action
// centre / quick settings, widgets and Alt+Tab's switcher are drawn above every program's window, and the lock screen
// and UAC prompts are another desktop.
//
// Lifted at the first real input at this PC: raw input (RIDEV_INPUTSINK) from the mouse, the keyboard and digitizers
// (touchpad, touch screen, pen). Input that a program injects (SendInput: the host's own, from the client) comes with
// no device (hDevice 0) and is passed over. A mouse counts once it moved a few counts (a resting sensor may report a
// count now and then), a button, the wheel, a key, a digitizer's report at once.
//
// stdin, JSON lines: { c: 'on', rects: [[x, y, w, h], ...] } (put up, or again on new monitors), { c: 'off' },
// { c: 'beat' } (main is alive; without one for 10 s the windows go). stdout, JSON lines: { e: 'ready' },
// { e: 'shown', n, aff }, { e: 'hidden', why }, { e: 'local', kind: 'mouse' | 'key' | 'touch' }, { e: 'fail', why }.
// It ends with TerminateProcess on itself (as cursor-guard.js: koffi's clean-up at exit has ended such helpers with
// 0xC0000409).
'use strict';
const koffi = require('koffi');

const user32 = koffi.load('user32.dll'), kernel32 = koffi.load('kernel32.dll'), gdi32 = koffi.load('gdi32.dll');
const U = {
  CreateWindowExW: user32.func('intptr_t CreateWindowExW(uint32_t ex, str16 cls, str16 name, uint32_t style, int x, int y, int w, int h, intptr_t parent, intptr_t menu, intptr_t inst, intptr_t param)'),
  DestroyWindow: user32.func('int DestroyWindow(intptr_t hwnd)'),
  ShowWindow: user32.func('int ShowWindow(intptr_t hwnd, int cmd)'),
  SetWindowPos: user32.func('int SetWindowPos(intptr_t hwnd, intptr_t after, int x, int y, int cx, int cy, uint32_t flags)'),
  GetWindowRect: user32.func('int GetWindowRect(intptr_t hwnd, _Out_ int32_t *rect)'),
  SetLayeredWindowAttributes: user32.func('int SetLayeredWindowAttributes(intptr_t hwnd, uint32_t key, uint8_t alpha, uint32_t flags)'),
  SetWindowDisplayAffinity: user32.func('int SetWindowDisplayAffinity(intptr_t hwnd, uint32_t aff)'),
  GetWindowDisplayAffinity: user32.func('int GetWindowDisplayAffinity(intptr_t hwnd, _Out_ uint32_t *aff)'),
  RegisterClassExW: user32.func('uint16_t RegisterClassExW(void *wc)'),
  PeekMessageW: user32.func('int PeekMessageW(void *msg, intptr_t hwnd, uint32_t min, uint32_t max, uint32_t remove)'),
  DispatchMessageW: user32.func('intptr_t DispatchMessageW(void *msg)'),
  RegisterRawInputDevices: user32.func('int RegisterRawInputDevices(void *devices, uint32_t n, uint32_t size)'),
  GetRawInputData: user32.func('uint32_t GetRawInputData(intptr_t raw, uint32_t cmd, void *data, _Inout_ uint32_t *size, uint32_t header)'),
  GetRawInputDeviceInfoW: user32.func('uint32_t GetRawInputDeviceInfoW(intptr_t dev, uint32_t cmd, void *data, _Inout_ uint32_t *size)'),
  SetProcessDpiAwarenessContext: (() => { try { return user32.func('int SetProcessDpiAwarenessContext(intptr_t ctx)'); } catch { return null; } })(),
};
const K = {
  GetModuleHandleW: kernel32.func('intptr_t GetModuleHandleW(str16 name)'),
  GetProcAddress: kernel32.func('intptr_t GetProcAddress(intptr_t mod, str name)'),
  GetLastError: kernel32.func('uint32_t GetLastError()'),
  GetCurrentProcess: kernel32.func('intptr_t GetCurrentProcess()'),
  TerminateProcess: kernel32.func('int TerminateProcess(intptr_t h, uint32_t code)'),
};
const GetStockObject = gdi32.func('intptr_t GetStockObject(int i)');

const WS_POPUP = 0x80000000;
const EX = 0x8 /* TOPMOST */ | 0x20 /* TRANSPARENT */ | 0x80 /* TOOLWINDOW */ | 0x80000 /* LAYERED */ | 0x08000000 /* NOACTIVATE */;
const HWND_TOPMOST = -1;
const SWP_NOSIZE = 0x1, SWP_NOMOVE = 0x2, SWP_NOACTIVATE = 0x10, SWP_SHOWWINDOW = 0x40, SWP_NOOWNERZORDER = 0x200;
const WDA_EXCLUDEFROMCAPTURE = 0x11;
const WM_INPUT = 0xFF;
const RIDEV_INPUTSINK = 0x100, RIDEV_REMOVE = 0x1;
const RID_INPUT = 0x10000003, HEADER = 24; // RAWINPUTHEADER on x64
const DEVICES = [[0x01, 0x02], [0x01, 0x06], [0x0D, 0x05], [0x0D, 0x04], [0x0D, 0x02]]; // mouse, keyboard, touchpad, touch screen, pen

const out = (o) => { try { process.stdout.write(JSON.stringify(o) + '\n'); } catch {} };
function end(code) {
  try { hide(''); } catch {}
  try { K.TerminateProcess(K.GetCurrentProcess(), code || 0); } catch {}
  process.exit(code || 0);
}

if (U.SetProcessDpiAwarenessContext) U.SetProcessDpiAwarenessContext(-4); // per monitor v2: the rectangles are physical pixels
const inst = K.GetModuleHandleW(null);
const CLASS = 'PangmotePrivacy';
const className = Buffer.from(CLASS + '\0', 'utf16le');
{
  const wc = Buffer.alloc(80); // WNDCLASSEXW on x64
  wc.writeUInt32LE(80, 0);
  wc.writeBigInt64LE(BigInt(K.GetProcAddress(K.GetModuleHandleW('user32.dll'), 'DefWindowProcW')), 8);
  wc.writeBigInt64LE(BigInt(inst), 24);
  wc.writeBigInt64LE(BigInt(GetStockObject(4)), 48); // BLACK_BRUSH
  wc.writeBigUInt64LE(koffi.address(className), 64);
  if (!U.RegisterClassExW(wc)) { out({ e: 'fail', why: 'class ' + K.GetLastError() }); end(1); }
}

let wins = [];      // the black windows
let sink = 0;       // a window that is never shown, for raw input
let pump = null, top = null;
let lastBeat = Date.now();
const MSG = Buffer.alloc(48);
const raw = Buffer.alloc(256), rawSize = [0];
let moved = 0, movedAt = 0, absAt = null;
// What lifted it, for the host's log: the kind of input and the device (its USB ids, or its bus), nothing typed.
let said = '';
const nameBuf = Buffer.alloc(1024), nameSize = [0];
function deviceOf(dev) {
  try {
    nameSize[0] = nameBuf.length / 2;
    const n = U.GetRawInputDeviceInfoW(dev, 0x20000007, nameBuf, nameSize); // RIDI_DEVICENAME
    if (!n || n === 0xFFFFFFFF) return '';
    const s = nameBuf.toString('utf16le', 0, Math.min(n, nameBuf.length / 2) * 2).replace(/\0[\s\S]*$/, '');
    const id = /VID_([0-9A-F]{4})&PID_([0-9A-F]{4})/i.exec(s);
    return id ? `${id[1]}:${id[2]}`.toLowerCase() : ((/^\\\\\?\\([A-Za-z]+)/.exec(s) || [])[1] || '');
  } catch { return ''; }
}

function rawInput(on) {
  const d = Buffer.alloc(16);
  let ok = 0;
  for (const [page, usage] of DEVICES) {
    d.writeUInt16LE(page, 0);
    d.writeUInt16LE(usage, 2);
    d.writeUInt32LE(on ? RIDEV_INPUTSINK : RIDEV_REMOVE, 4);
    d.writeBigInt64LE(BigInt(on ? sink : 0), 8);
    if (U.RegisterRawInputDevices(d, 1, 16)) ok++;
  }
  return ok;
}

// What a WM_INPUT says: a person at this PC, or nothing (injected, or a sensor's stray count).
function local(lParam) {
  rawSize[0] = raw.length;
  const n = U.GetRawInputData(lParam, RID_INPUT, raw, rawSize, HEADER);
  if (n === 0xFFFFFFFF || n < HEADER) return '';
  const type = raw.readUInt32LE(0);
  const device = raw.readBigUInt64LE(8);
  if (device === 0n) return ''; // injected: SendInput gives no device
  if (type === 1) { // keyboard: a key going down
    const flags = raw.readUInt16LE(HEADER + 2);
    if (flags & 1) return '';
    said = 'a key, ' + deviceOf(device);
    return 'key';
  }
  if (type === 2) { said = 'a report, ' + deviceOf(device); return 'touch'; } // a digitizer: touched, or a pen near it
  if (type !== 0) return '';
  const flags = raw.readUInt16LE(HEADER), buttons = raw.readUInt16LE(HEADER + 4);
  const dx = raw.readInt32LE(HEADER + 12), dy = raw.readInt32LE(HEADER + 16);
  if (buttons) { said = 'buttons 0x' + buttons.toString(16) + ', ' + deviceOf(device); return 'mouse'; } // a button or the wheel
  const now = Date.now();
  if (flags & 1) { // absolute (a tablet, a virtual machine's pointer): a change of place
    const was = absAt;
    absAt = [dx, dy];
    if (!was || Math.abs(dx - was[0]) + Math.abs(dy - was[1]) <= 64) return '';
    said = `absolute ${was[0]},${was[1]} -> ${dx},${dy}, ${deviceOf(device)}`;
    return 'mouse';
  }
  if (now - movedAt > 500) moved = 0;
  movedAt = now;
  moved += Math.abs(dx) + Math.abs(dy);
  if (moved < 4) return '';
  said = `moved ${moved} counts, ${deviceOf(device)}`;
  return 'mouse';
}

function pumpOnce() {
  let lifted = '';
  for (let i = 0; i < 500 && U.PeekMessageW(MSG, 0, 0, 0, 1); i++) {
    if (MSG.readUInt32LE(8) === WM_INPUT && wins.length && !lifted) lifted = local(MSG.readBigInt64LE(24));
    U.DispatchMessageW(MSG); // DefWindowProc lets go of the raw input's data
  }
  if (lifted) { hide('local'); out({ e: 'local', kind: lifted, said }); }
  if (wins.length && Date.now() - lastBeat > 10000) { hide('beat'); out({ e: 'hidden', why: 'beat' }); }
}

function hide(why) {
  clearInterval(top); top = null;
  for (const h of wins) U.DestroyWindow(h);
  const had = wins.length;
  wins = [];
  if (sink) { rawInput(false); U.DestroyWindow(sink); sink = 0; }
  moved = 0; absAt = null;
  // Keep reading messages a moment (the windows' last ones), then rest until the next 'on'.
  if (pump) { clearInterval(pump); pump = null; }
  for (let i = 0; i < 200 && U.PeekMessageW(MSG, 0, 0, 0, 1); i++) U.DispatchMessageW(MSG);
  return had;
}

function show(rects) {
  hide('');
  const list = (Array.isArray(rects) ? rects : []).filter((r) => Array.isArray(r) && r.length === 4 && r.every(Number.isFinite) && r[2] > 0 && r[3] > 0).slice(0, 16);
  if (!list.length) { out({ e: 'fail', why: 'no monitors' }); return; }
  const aff = [];
  for (const [x, y, w, h] of list) {
    const hwnd = U.CreateWindowExW(EX, CLASS, '', WS_POPUP, x, y, w, h, 0, 0, inst, 0);
    if (!hwnd) { const e = K.GetLastError(); hide(''); out({ e: 'fail', why: 'window ' + e }); return; }
    wins.push(hwnd);
    U.SetLayeredWindowAttributes(hwnd, 0, 255, 2); // LWA_ALPHA
    // Never shown unless left out of the capture: the client would see black.
    const ok = U.SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE), err = ok ? 0 : K.GetLastError();
    const a = [0];
    U.GetWindowDisplayAffinity(hwnd, a);
    if (!ok || a[0] !== WDA_EXCLUDEFROMCAPTURE) { hide(''); out({ e: 'fail', why: `affinity ${err} ${a[0]}` }); return; }
    aff.push(a[0]);
  }
  sink = U.CreateWindowExW(0x80, CLASS, '', WS_POPUP, 0, 0, 1, 1, 0, 0, inst, 0);
  if (!sink || rawInput(true) < 2) { hide(''); out({ e: 'fail', why: 'raw input ' + K.GetLastError() }); return; }
  list.forEach(([x, y, w, h], i) => {
    U.ShowWindow(wins[i], 4); // SW_SHOWNOACTIVATE
    U.SetWindowPos(wins[i], HWND_TOPMOST, x, y, w, h, SWP_NOACTIVATE | SWP_SHOWWINDOW);
  });
  const placed = wins.map((h) => { const r = [0, 0, 0, 0]; U.GetWindowRect(h, r); return [r[0], r[1], r[2] - r[0], r[3] - r[1]]; });
  lastBeat = Date.now();
  pump = setInterval(pumpOnce, 16);
  top = setInterval(() => { for (const h of wins) U.SetWindowPos(h, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOOWNERZORDER); }, 250);
  out({ e: 'shown', n: wins.length, aff, placed });
}

let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => {
  buf += d;
  if (buf.length > 1e6) end(1);
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i);
    buf = buf.slice(i + 1);
    let m;
    try { m = JSON.parse(line); } catch { continue; }
    if (!m || typeof m !== 'object') continue;
    if (m.c === 'on') show(m.rects);
    else if (m.c === 'off') { if (hide('off')) out({ e: 'hidden', why: 'off' }); }
    else if (m.c === 'beat') lastBeat = Date.now();
  }
});
process.stdin.on('end', () => end(0));
process.stdin.on('error', () => end(0));
out({ e: 'ready' });
