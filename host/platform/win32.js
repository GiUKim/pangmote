// Windows for input.js: SendInput, cursor shape and picture, hiding the system cursors, HDR
// displays, drag-and-drop and the clipboard's file list, all through koffi FFI. input.js maps
// the client's messages to the desktop and calls the functions below.
const koffi = require('koffi');
const user32 = koffi.load('user32.dll');

const MOUSEINPUT = koffi.struct('MOUSEINPUT', {
  dx: 'int32', dy: 'int32', mouseData: 'int32', dwFlags: 'uint32', time: 'uint32', dwExtraInfo: 'uintptr_t',
});
const KEYBDINPUT = koffi.struct('KEYBDINPUT', {
  wVk: 'uint16', wScan: 'uint16', dwFlags: 'uint32', time: 'uint32', dwExtraInfo: 'uintptr_t',
});
// INPUT is a tagged union; declare one layout per variant, both 40 bytes on x64.
const INPUT_M = koffi.struct('INPUT_M', { type: 'uint32', mi: MOUSEINPUT });
const INPUT_K = koffi.struct('INPUT_K', { type: 'uint32', ki: KEYBDINPUT, pad: koffi.array('uint8', 8) });
const SIZE = koffi.sizeof(INPUT_M);
if (SIZE !== koffi.sizeof(INPUT_K)) throw new Error('INPUT struct layout mismatch');

const SendMouse = user32.func('SendInput', 'uint32', ['uint32', koffi.pointer(INPUT_M), 'int']);
const SendKey = user32.func('SendInput', 'uint32', ['uint32', koffi.pointer(INPUT_K), 'int']);
const GetSystemMetrics = user32.func('GetSystemMetrics', 'int', ['int']);

// MOUSEEVENTF_* (input.js uses the same values as the vocabulary of its dry run).
const MF = { MOVE: 0x1, LD: 0x2, LU: 0x4, RD: 0x8, RU: 0x10, MD: 0x20, MU: 0x40, XD: 0x80, XU: 0x100, WHEEL: 0x800, HWHEEL: 0x1000, VDESK: 0x4000, ABS: 0x8000 };
const KF = { EXT: 0x1, UP: 0x2, SCAN: 0x8 };

// KeyboardEvent.code -> [scancode set 1, extended]
const SC = {
  Escape: [0x01], Digit1: [0x02], Digit2: [0x03], Digit3: [0x04], Digit4: [0x05], Digit5: [0x06], Digit6: [0x07],
  Digit7: [0x08], Digit8: [0x09], Digit9: [0x0a], Digit0: [0x0b], Minus: [0x0c], Equal: [0x0d], Backspace: [0x0e],
  Tab: [0x0f], KeyQ: [0x10], KeyW: [0x11], KeyE: [0x12], KeyR: [0x13], KeyT: [0x14], KeyY: [0x15], KeyU: [0x16],
  KeyI: [0x17], KeyO: [0x18], KeyP: [0x19], BracketLeft: [0x1a], BracketRight: [0x1b], Enter: [0x1c],
  ControlLeft: [0x1d], KeyA: [0x1e], KeyS: [0x1f], KeyD: [0x20], KeyF: [0x21], KeyG: [0x22], KeyH: [0x23],
  KeyJ: [0x24], KeyK: [0x25], KeyL: [0x26], Semicolon: [0x27], Quote: [0x28], Backquote: [0x29], ShiftLeft: [0x2a],
  Backslash: [0x2b], KeyZ: [0x2c], KeyX: [0x2d], KeyC: [0x2e], KeyV: [0x2f], KeyB: [0x30], KeyN: [0x31],
  KeyM: [0x32], Comma: [0x33], Period: [0x34], Slash: [0x35], ShiftRight: [0x36], NumpadMultiply: [0x37],
  AltLeft: [0x38], Space: [0x39], CapsLock: [0x3a], F1: [0x3b], F2: [0x3c], F3: [0x3d], F4: [0x3e], F5: [0x3f],
  F6: [0x40], F7: [0x41], F8: [0x42], F9: [0x43], F10: [0x44], ScrollLock: [0x46], Numpad7: [0x47],
  Numpad8: [0x48], Numpad9: [0x49], NumpadSubtract: [0x4a], Numpad4: [0x4b], Numpad5: [0x4c], Numpad6: [0x4d],
  NumpadAdd: [0x4e], Numpad1: [0x4f], Numpad2: [0x50], Numpad3: [0x51], Numpad0: [0x52], NumpadDecimal: [0x53],
  IntlBackslash: [0x56], F11: [0x57], F12: [0x58],
  NumpadEnter: [0x1c, 1], ControlRight: [0x1d, 1], NumpadDivide: [0x35, 1], AltRight: [0x38, 1], Home: [0x47, 1],
  ArrowUp: [0x48, 1], PageUp: [0x49, 1], ArrowLeft: [0x4b, 1], ArrowRight: [0x4d, 1], End: [0x4f, 1],
  ArrowDown: [0x50, 1], PageDown: [0x51, 1], Insert: [0x52, 1], Delete: [0x53, 1], MetaLeft: [0x5b, 1],
  MetaRight: [0x5c, 1], ContextMenu: [0x5d, 1],
  // Japanese and Brazilian (ABNT2) keyboards, and the numpad's '=' and ',' (Mac, some laptops).
  IntlRo: [0x73], IntlYen: [0x7d], KanaMode: [0x70], Convert: [0x79], NonConvert: [0x7b], NumpadEqual: [0x59], NumpadComma: [0x7e],
};
// Keys that are more reliable as virtual-key codes.
const VK = {
  PrintScreen: 0x2c, Pause: 0x13, NumLock: 0x90, Lang1: 0x15, Lang2: 0x19,
  AudioVolumeMute: 0xad, AudioVolumeDown: 0xae, AudioVolumeUp: 0xaf,
  MediaTrackNext: 0xb0, MediaTrackPrevious: 0xb1, MediaStop: 0xb2, MediaPlayPause: 0xb3, MediaSelect: 0xb5,
  BrowserBack: 0xa6, BrowserForward: 0xa7, BrowserRefresh: 0xa8, BrowserStop: 0xa9, BrowserSearch: 0xaa, BrowserFavorites: 0xab, BrowserHome: 0xac,
  LaunchMail: 0xb4, LaunchApp1: 0xb6, LaunchApp2: 0xb7,
  F13: 0x7c, F14: 0x7d, F15: 0x7e, F16: 0x7f, F17: 0x80, F18: 0x81, F19: 0x82, F20: 0x83, F21: 0x84, F22: 0x85, F23: 0x86, F24: 0x87,
};
// A numpad key means what the client's NumLock made of it, whatever the host's NumLock is: a digit
// goes as the numpad's digit key (it types the digit with NumLock on or off), anything else as the
// key it stood for (End, an arrow, ...), which does the same with NumLock on or off.
const NUMPAD_DIGIT = { '0': 0x60, '1': 0x61, '2': 0x62, '3': 0x63, '4': 0x64, '5': 0x65, '6': 0x66, '7': 0x67, '8': 0x68, '9': 0x69, '.': 0x6e, ',': 0x6e };
const NUMPAD_NAV = new Set(['Home', 'End', 'PageUp', 'PageDown', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Insert', 'Delete']);
// Shortcuts the host presses itself (Escape, Ctrl+C, Ctrl+V when a drag goes out or files come in)
// go as virtual keys: a program reads Ctrl+C by the key that types C in the host's layout, which on
// Dvorak or AZERTY is not where QWERTY has it (the scancode would press the wrong key there).
// The modifiers go as the plain VK_CONTROL/VK_SHIFT/VK_MENU, which every way of asking for them sees.
const SHORTCUT_VK = { Escape: 0x1b, ControlLeft: 0x11, ShiftLeft: 0x10, AltLeft: 0x12, Enter: 0x0d, Tab: 0x09 };

// Where input goes instead of SendInput while a secure desktop has the screen (host/assist.js): the
// lock screen is out of this process's reach, so the assist service's helper injects it there; a UAC
// prompt gets nothing (the sink drops it). null: SendInput as always. sink(list), list of
// { mouse: { flags, dx, dy, data } } or { key: { vk, scan, flags } }, in order.
let sink = null;
function setSink(fn) { sink = typeof fn === 'function' ? fn : null; }
function send(flags, dx = 0, dy = 0, data = 0) {
  if (sink) { sink([{ mouse: { flags, dx, dy, data } }]); return; }
  SendMouse(1, [{ type: 0, mi: { dx, dy, mouseData: data, dwFlags: flags, time: 0, dwExtraInfo: 0 } }], SIZE);
}
// Keyboard INPUTs in order: SendInput, or the sink above.
function sendKeys(list) {
  if (sink) { sink(list.map((k) => ({ key: { vk: k.ki.wVk, scan: k.ki.wScan, flags: k.ki.dwFlags } }))); return; }
  for (let i = 0; i < list.length; i += 200) { const part = list.slice(i, i + 200); SendKey(part.length, part, SIZE); }
}
const virtualDesktop = () => ({ x: GetSystemMetrics(76), y: GetSystemMetrics(77), width: GetSystemMetrics(78), height: GetSystemMetrics(79) });
// t: input.js's target(): nx, ny = the point in SendInput's 0..65535 range over the virtual desktop.
const move = (t) => send(MF.MOVE | MF.ABS | MF.VDESK, t.nx, t.ny);
const BTN = [[MF.LD, MF.LU, 0], [MF.MD, MF.MU, 0], [MF.RD, MF.RU, 0], [MF.XD, MF.XU, 1], [MF.XD, MF.XU, 2]];
const button = (b, down) => send(BTN[b][down ? 0 : 1], 0, 0, BTN[b][2]);
const wheel = (v, horizontal) => send(horizontal ? MF.HWHEEL : MF.WHEEL, 0, 0, v); // 120 per notch, positive = up / right
// shortcut: pressed by the host itself (see SHORTCUT_VK), not typed by the person at the client.
function keyOf(code, keyName, shortcut) {
  const vk = (v) => ({ vk: v, scan: 0, flags: 0 });
  if (shortcut) {
    if (SHORTCUT_VK[code]) return vk(SHORTCUT_VK[code]);
    const m = /^Key([A-Z])$/.exec(code) || /^Digit([0-9])$/.exec(code);
    if (m) return vk(m[1].charCodeAt(0)); // VK_A..VK_Z and VK_0..VK_9 are the characters' codes
  }
  if (keyName === 'HangulMode') return vk(0x15);
  if (keyName === 'HanjaMode') return vk(0x19);
  if (/^Numpad[0-9]$|^NumpadDecimal$/.test(code)) {
    if (NUMPAD_DIGIT[keyName]) return vk(NUMPAD_DIGIT[keyName]);
    if (NUMPAD_NAV.has(keyName)) code = keyName;
    else if (keyName === 'Clear') return vk(0x0c);
  }
  if (VK[code]) return vk(VK[code]);
  if (SC[code]) return { vk: 0, scan: SC[code][0], flags: KF.SCAN | (SC[code][1] ? KF.EXT : 0) };
  return null;
}
function sendKey(k, up) {
  sendKeys([{ type: 1, ki: { wVk: k.vk, wScan: k.scan, dwFlags: k.flags | (up ? KF.UP : 0), time: 0, dwExtraInfo: 0 }, pad: [0, 0, 0, 0, 0, 0, 0, 0] }]);
}
// An unassigned key (0xE8, as AutoHotkey uses it): pressed between Alt or the Windows key going down
// and up, it keeps that release from opening the program's menu bar or the Start menu.
function maskKey() {
  const k = (up) => ({ type: 1, ki: { wVk: 0xe8, wScan: 0, dwFlags: up, time: 0, dwExtraInfo: 0 }, pad: [0, 0, 0, 0, 0, 0, 0, 0] });
  sendKeys([k(0), k(KF.UP)]);
}
// Text as characters, not keys (KEYEVENTF_UNICODE, one UTF-16 unit per press): what a phone's
// keyboard typed, Hangul included, arrives as those characters whatever the host's keyboard layout
// and input method; programs read them as typed characters (WM_CHAR).
function typeText(s) {
  const list = [];
  for (let i = 0; i < s.length; i++) {
    const u = s.charCodeAt(i);
    for (const up of [0, KF.UP]) list.push({ type: 1, ki: { wVk: 0, wScan: u, dwFlags: 0x4 | up, time: 0, dwExtraInfo: 0 }, pad: [0, 0, 0, 0, 0, 0, 0, 0] });
  }
  sendKeys(list);
}

// ---- cursor shape -----------------------------------------------------------
// The client draws its own cursor (zero latency). We tell it which standard
// shape the host cursor currently has, as a CSS cursor name.
const POINT = koffi.struct('POINT', { x: 'long', y: 'long' });
const CURSORINFO = koffi.struct('CURSORINFO', { cbSize: 'uint32', flags: 'uint32', hCursor: 'uintptr_t', pt: POINT });
const GetCursorInfo = user32.func('GetCursorInfo', 'bool', [koffi.inout(koffi.pointer(CURSORINFO))]);
const LoadCursorW = user32.func('LoadCursorW', 'uintptr_t', ['uintptr_t', 'uintptr_t']);
const IDC = {
  32512: 'default', 32513: 'text', 32514: 'wait', 32515: 'crosshair', 32516: 'default', 32642: 'nwse-resize',
  32643: 'nesw-resize', 32644: 'ew-resize', 32645: 'ns-resize', 32646: 'move', 32648: 'not-allowed',
  32649: 'pointer', 32650: 'progress', 32651: 'help',
};
const cursorByHandle = new Map();
for (const [id, css] of Object.entries(IDC)) {
  const h = LoadCursorW(0, Number(id));
  if (h) cursorByHandle.set(String(h), css);
}
// App-specific cursors (Office, design tools...) have no CSS name, so their picture
// is sent instead. The cursor is drawn on black and on white; the difference gives
// the alpha, which handles colour, masked and alpha-blended cursors the same way.
const gdi32 = koffi.load('gdi32.dll');
const ICONINFO = koffi.struct('ICONINFO', { fIcon: 'int', xHotspot: 'uint32', yHotspot: 'uint32', hbmMask: 'uintptr_t', hbmColor: 'uintptr_t' });
const BITMAP = koffi.struct('BITMAP', { bmType: 'long', bmWidth: 'long', bmHeight: 'long', bmWidthBytes: 'long', bmPlanes: 'uint16', bmBitsPixel: 'uint16', bmBits: 'uintptr_t' });
const RECT = koffi.struct('RECT', { left: 'long', top: 'long', right: 'long', bottom: 'long' });
const BITMAPINFOHEADER = koffi.struct('BITMAPINFOHEADER', {
  biSize: 'uint32', biWidth: 'long', biHeight: 'long', biPlanes: 'uint16', biBitCount: 'uint16', biCompression: 'uint32',
  biSizeImage: 'uint32', biXPelsPerMeter: 'long', biYPelsPerMeter: 'long', biClrUsed: 'uint32', biClrImportant: 'uint32',
});
const GetIconInfo = user32.func('GetIconInfo', 'bool', ['uintptr_t', koffi.out(koffi.pointer(ICONINFO))]);
const GetObjectW = gdi32.func('GetObjectW', 'int', ['uintptr_t', 'int', koffi.out(koffi.pointer(BITMAP))]);
const DeleteObject = gdi32.func('DeleteObject', 'bool', ['uintptr_t']);
const GetDC = user32.func('GetDC', 'uintptr_t', ['uintptr_t']);
const ReleaseDC = user32.func('ReleaseDC', 'int', ['uintptr_t', 'uintptr_t']);
const CreateCompatibleDC = gdi32.func('CreateCompatibleDC', 'uintptr_t', ['uintptr_t']);
const DeleteDC = gdi32.func('DeleteDC', 'bool', ['uintptr_t']);
const CreateCompatibleBitmap = gdi32.func('CreateCompatibleBitmap', 'uintptr_t', ['uintptr_t', 'int', 'int']);
const SelectObject = gdi32.func('SelectObject', 'uintptr_t', ['uintptr_t', 'uintptr_t']);
const GetStockObject = gdi32.func('GetStockObject', 'uintptr_t', ['int']);
const FillRect = user32.func('FillRect', 'int', ['uintptr_t', koffi.pointer(RECT), 'uintptr_t']);
const DrawIconEx = user32.func('DrawIconEx', 'bool', ['uintptr_t', 'int', 'int', 'uintptr_t', 'int', 'int', 'uint32', 'uintptr_t', 'uint32']);
const GetDIBits = gdi32.func('GetDIBits', 'int', ['uintptr_t', 'uintptr_t', 'uint32', 'uint32', 'uint8*', koffi.inout(koffi.pointer(BITMAPINFOHEADER)), 'uint32']);

function drawCursor(h, w, hgt, white) {
  const screenDc = GetDC(0), dc = CreateCompatibleDC(screenDc), bmp = CreateCompatibleBitmap(screenDc, w, hgt);
  const old = SelectObject(dc, bmp);
  FillRect(dc, { left: 0, top: 0, right: w, bottom: hgt }, GetStockObject(white ? 0 : 4));
  DrawIconEx(dc, 0, 0, h, 0, 0, 0, 0, 3);
  SelectObject(dc, old);
  const buf = Buffer.alloc(w * hgt * 4);
  const bmi = { biSize: 40, biWidth: w, biHeight: -hgt, biPlanes: 1, biBitCount: 32, biCompression: 0, biSizeImage: 0, biXPelsPerMeter: 0, biYPelsPerMeter: 0, biClrUsed: 0, biClrImportant: 0 };
  const rows = GetDIBits(screenDc, bmp, 0, hgt, buf, bmi, 0);
  DeleteObject(bmp); DeleteDC(dc); ReleaseDC(0, screenDc);
  return rows ? buf : null;
}
// -> { width, height, hx, hy, bgra } (premultiplied BGRA) or null
function cursorBitmap(h) {
  const ii = {};
  if (!GetIconInfo(h, ii)) return null;
  const bm = {};
  const got = GetObjectW(ii.hbmMask, koffi.sizeof(BITMAP), bm);
  const colour = !!ii.hbmColor;
  if (ii.hbmMask) DeleteObject(ii.hbmMask);
  if (ii.hbmColor) DeleteObject(ii.hbmColor);
  if (!got) return null;
  const w = bm.bmWidth, hgt = colour ? bm.bmHeight : bm.bmHeight / 2;
  if (!(w > 0 && hgt > 0 && w <= 128 && hgt <= 128)) return null;
  const k = drawCursor(h, w, hgt, false), wh = drawCursor(h, w, hgt, true);
  if (!k || !wh) return null;
  const out = Buffer.alloc(w * hgt * 4);
  let visible = 0;
  for (let i = 0; i < out.length; i += 4) {
    const d = Math.max(wh[i] - k[i], wh[i + 1] - k[i + 1], wh[i + 2] - k[i + 2]);
    if (k[i] > wh[i] + 32 || k[i + 1] > wh[i + 1] + 32 || k[i + 2] > wh[i + 2] + 32) {
      // "Inverting" pixel (white on black, black on white): draw it dark and opaque.
      out[i] = out[i + 1] = out[i + 2] = 0x18; out[i + 3] = 255;
    } else {
      const a = Math.max(0, Math.min(255, 255 - d));
      out[i] = Math.min(k[i], a); out[i + 1] = Math.min(k[i + 1], a); out[i + 2] = Math.min(k[i + 2], a); out[i + 3] = a;
    }
    if (out[i + 3] > 24) visible++;
  }
  if (!visible) return null;
  return { width: w, height: hgt, hx: Math.min(ii.xHotspot, w - 1), hy: Math.min(ii.yHotspot, hgt - 1), bgra: out };
}

// Current host cursor: { key, name } for a standard cursor, { key, bitmap } for an app-specific one.
function cursorState() {
  const ci = { cbSize: koffi.sizeof(CURSORINFO), flags: 0, hCursor: 0, pt: { x: 0, y: 0 } };
  if (!GetCursorInfo(ci) || !ci.hCursor) return { key: '0', name: 'default' };
  const key = String(ci.hCursor);
  const name = cursorByHandle.get(key);
  return name ? { key, name } : { key, handle: ci.hCursor };
}

// ---- hiding the host cursor during a session --------------------------------
// Chromium always paints the cursor into captured frames, and it reads the cursor
// picture from the system. Swapping the system cursors for a transparent one
// before capture starts therefore gives cursor-free video, so the only cursor the
// remote user sees is the one their own machine draws, with no trailing copy.
// SPI_SETCURSORS reloads the user's real cursors. Handles stay the same across
// both, so cursorState() keeps working while hidden.
const CreateCursor = user32.func('CreateCursor', 'uintptr_t', ['uintptr_t', 'int', 'int', 'int', 'int', 'uint8*', 'uint8*']);
const SetSystemCursor = user32.func('SetSystemCursor', 'bool', ['uintptr_t', 'uint32']);
const SystemParametersInfoW = user32.func('SystemParametersInfoW', 'bool', ['uint32', 'uint32', 'uintptr_t', 'uint32']);
function hideCursors() {
  let ok = 0;
  for (const id of Object.keys(IDC)) {
    const h = CreateCursor(0, 0, 0, 32, 32, Buffer.alloc(128, 0xff), Buffer.alloc(128, 0x00)); // fully transparent
    if (h && SetSystemCursor(h, Number(id))) ok++; // SetSystemCursor takes ownership of h
  }
  return ok;
}
function restoreCursors() { return SystemParametersInfoW(0x0057, 0, 0, 0); }
// "Show window contents while dragging" (SPI_GETDRAGFULLWINDOWS, read only). When it is off, a
// dragged window stays put and only an outline follows the pointer until it is let go.
const SpiGetBool = user32.func('SystemParametersInfoW', 'bool', ['uint32', 'uint32', koffi.out(koffi.pointer('int32')), 'uint32']);
function dragFullWindows() { const v = [1]; return SpiGetBool(0x0026, 0, v, 0) ? !!v[0] : true; }

// Whether what is on the clipboard was marked as private: password managers put a format of one of
// these names next to a password they copy, asking clipboard tools not to keep or pass it on. Checked
// without opening the clipboard. The last two are Windows' own opt-outs of the clipboard history and
// the cloud clipboard; they carry a value (0 = keep out), and are counted by their presence alone, as
// nobody is known to set them to 1.
const RegisterClipboardFormatW = user32.func('RegisterClipboardFormatW', 'uint32', ['str16']);
const IsClipboardFormatAvailable = user32.func('IsClipboardFormatAvailable', 'bool', ['uint32']);
const PRIVATE_FORMATS = ['ExcludeClipboardContentFromMonitorProcessing', 'Clipboard Viewer Ignore', 'CanIncludeInClipboardHistory', 'CanUploadToCloudClipboard']
  .map((n) => RegisterClipboardFormatW(n)).filter(Boolean);
const clipboardPrivate = () => PRIVATE_FORMATS.some((f) => IsClipboardFormatAvailable(f));
// Changes whenever the clipboard content changes; reading it does not open the clipboard.
const GetClipboardSequenceNumber = user32.func('GetClipboardSequenceNumber', 'uint32', []);

// ---- displays in HDR mode ----------------------------------------------------------
// A display with Windows HDR switched on is captured wrong: the capture gets the desktop after
// Windows has raised SDR content to its HDR brightness and cut it off at SDR white, so everything
// comes out brighter and the light half of the tones turns plain white. Nothing in the capture
// path can undo that (the cut-off part is gone), so the host only finds such displays and says so.
// Returns [{ x, y, hdr, gain }] per active display: position on the virtual desktop in physical
// pixels, whether HDR is on, and how much brighter (in linear light) SDR content is drawn there.
const GetDisplayConfigBufferSizes = user32.func('GetDisplayConfigBufferSizes', 'long', ['uint32', koffi.out(koffi.pointer('uint32')), koffi.out(koffi.pointer('uint32'))]);
const QueryDisplayConfig = user32.func('QueryDisplayConfig', 'long', ['uint32', koffi.inout(koffi.pointer('uint32')), 'uint8*', koffi.inout(koffi.pointer('uint32')), 'uint8*', 'uintptr_t']);
const DisplayConfigGetDeviceInfo = user32.func('DisplayConfigGetDeviceInfo', 'long', ['uint8*']);
function displayColor() {
  const out = [];
  try {
    const QDC_ONLY_ACTIVE_PATHS = 2, PATH = 72, MODE = 64;
    const np = [0], nm = [0];
    if (GetDisplayConfigBufferSizes(QDC_ONLY_ACTIVE_PATHS, np, nm) !== 0) return out;
    const paths = Buffer.alloc(PATH * np[0]), modes = Buffer.alloc(MODE * nm[0]);
    if (QueryDisplayConfig(QDC_ONLY_ACTIVE_PATHS, np, paths, nm, modes, 0) !== 0) return out;
    for (let i = 0; i < np[0]; i++) {
      const p = i * PATH, mi = paths.readUInt32LE(p + 12);
      if (mi >= nm[0] || modes.readUInt32LE(mi * MODE) !== 1) continue; // 1 = source mode
      const x = modes.readInt32LE(mi * MODE + 28), y = modes.readInt32LE(mi * MODE + 32);
      // Request header: type, size, adapter (8 bytes), target id.
      const ask = (type, size) => {
        const b = Buffer.alloc(size);
        b.writeUInt32LE(type, 0); b.writeUInt32LE(size, 4);
        paths.copy(b, 8, p + 20, p + 28); b.writeUInt32LE(paths.readUInt32LE(p + 28), 16);
        return DisplayConfigGetDeviceInfo(b) === 0 ? b : null;
      };
      const color = ask(9, 32), white = ask(11, 24); // advanced colour info, SDR white level
      const hdr = !!color && (color.readUInt32LE(20) & 2) !== 0;
      out.push({ x, y, hdr, gain: hdr && white ? white.readUInt32LE(20) / 1000 : 1 });
    }
  } catch (e) { console.error('display colour', e); }
  return out;
}

// ---- something dragged out of the remote picture ------------------------------------
// While a program runs a drag-and-drop (a file from Explorer, selected text, ...), it has handed
// the mouse to a hidden window of OLE's own, of class CLIPBRDWNDCLASS. That tells a real drag from
// a text selection or a window being moved, which keep the mouse themselves.
// Returns the class of the window that has the mouse in the foreground program ('' = none).
const GUITHREADINFO = koffi.struct('GUITHREADINFO', {
  cbSize: 'uint32', flags: 'uint32', hwndActive: 'uintptr_t', hwndFocus: 'uintptr_t', hwndCapture: 'uintptr_t',
  hwndMenuOwner: 'uintptr_t', hwndMoveSize: 'uintptr_t', hwndCaret: 'uintptr_t', rcCaret: RECT,
});
const GetGUIThreadInfo = user32.func('GetGUIThreadInfo', 'bool', ['uint32', koffi.inout(koffi.pointer(GUITHREADINFO))]);
const GetClassNameW = user32.func('GetClassNameW', 'int', ['uintptr_t', 'uint8*', 'int']);
const GetWindowThreadProcessId = user32.func('GetWindowThreadProcessId', 'uint32', ['uintptr_t', 'void*']);
// The window holding the mouse in a thread (0 = the thread of the window in front) and its class.
function captureOf(thread) {
  const gi = { cbSize: koffi.sizeof(GUITHREADINFO), flags: 0, hwndActive: 0, hwndFocus: 0, hwndCapture: 0, hwndMenuOwner: 0, hwndMoveSize: 0, hwndCaret: 0, rcCaret: { left: 0, top: 0, right: 0, bottom: 0 } };
  if (!GetGUIThreadInfo(thread, gi) || !gi.hwndCapture) return null;
  const buf = Buffer.alloc(256), n = GetClassNameW(gi.hwndCapture, buf, 128);
  return { hwnd: gi.hwndCapture, cls: n > 0 ? buf.toString('utf16le', 0, n * 2) : '' };
}
// The class of the window holding the mouse in the program in front (dragOut in main.js presses
// Escape and Ctrl+C, which reach the program in front: it must be the one dragging).
function captureClass() {
  try { const c = captureOf(0); return c ? c.cls : ''; } catch { return ''; }
}
// Whether a drag-and-drop is under way. Once one is seen, the thread running it is watched rather
// than whichever program is in front: a window that comes to the front meanwhile (a notification, a
// dialog) must not make a drag that is still under way look finished, or the client would let go
// of it as an ordinary drop.
let dragThread = 0;
function dragging() {
  try {
    if (dragThread) {
      const c = captureOf(dragThread);
      if (c && c.cls === 'CLIPBRDWNDCLASS') return true;
      dragThread = 0;
    }
    const c = captureOf(0);
    if (c && c.cls === 'CLIPBRDWNDCLASS') { dragThread = GetWindowThreadProcessId(c.hwnd, null); return true; }
    return false;
  } catch { return false; }
}
// Ends the drag-and-drop under way without a drop, whatever window is in front: Escape posted to the
// window that holds the mouse in the dragging thread (OLE's drag loop reads its own thread's key
// messages). For when another program came to the front during the drag: a pressed Escape would go to
// that program instead. Not tried with real input yet; true when the messages were posted.
const PostMessageW = user32.func('PostMessageW', 'bool', ['uintptr_t', 'uint32', 'uintptr_t', 'intptr_t']);
function cancelDrag() {
  try {
    const c = dragThread ? captureOf(dragThread) : null;
    if (!c || c.cls !== 'CLIPBRDWNDCLASS') return false;
    const down = PostMessageW(c.hwnd, 0x0100, 0x1B, 0x00010001); // WM_KEYDOWN VK_ESCAPE, scan code 1
    const up = PostMessageW(c.hwnd, 0x0101, 0x1B, 0xC0010001);   // WM_KEYUP
    return !!(down && up);
  } catch { return false; }
}
// The files on the clipboard (what Ctrl+C in Explorer puts there), as full paths.
const shell32 = koffi.load('shell32.dll');
const OpenClipboard = user32.func('OpenClipboard', 'bool', ['uintptr_t']);
const CloseClipboard = user32.func('CloseClipboard', 'bool', []);
const GetClipboardData = user32.func('GetClipboardData', 'uintptr_t', ['uint32']);
const DragQueryFileW = shell32.func('DragQueryFileW', 'uint32', ['uintptr_t', 'uint32', 'uint8*', 'uint32']);
// Another program may hold the clipboard open for a moment (clipboard managers, the program that
// just copied): try again a few times, 10 ms apart, before giving up.
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
function openClipboard() {
  for (let i = 0; i < 10; i++) { if (OpenClipboard(0)) return true; pause(10); }
  return false;
}
function clipboardFiles() {
  const out = [];
  try {
    if (!openClipboard()) return out;
    try {
      const h = GetClipboardData(15); // CF_HDROP
      const n = h ? DragQueryFileW(h, 0xffffffff, null, 0) : 0;
      for (let i = 0; i < n && i < 500; i++) {
        const len = DragQueryFileW(h, i, null, 0), buf = Buffer.alloc((len + 1) * 2);
        DragQueryFileW(h, i, buf, len + 1);
        out.push(buf.toString('utf16le', 0, len * 2));
      }
    } finally { CloseClipboard(); }
  } catch (e) { console.error('clipboard files', e); }
  return out;
}
// ---- for the client app (client/shell.js): putting a dropped thing where it was let go ----
const kernel32 = koffi.load('kernel32.dll');
const GetCursorPos = user32.func('GetCursorPos', 'bool', [koffi.out(koffi.pointer(POINT))]);
const WindowFromPoint = user32.func('WindowFromPoint', 'uintptr_t', [POINT]);
const GetAncestor = user32.func('GetAncestor', 'uintptr_t', ['uintptr_t', 'uint32']);
const classOf = (hwnd) => { const buf = Buffer.alloc(256), n = GetClassNameW(hwnd, buf, 128); return n > 0 ? buf.toString('utf16le', 0, n * 2) : ''; };
// What the pointer is over: its position (physical pixels), the top-level window there and that window's class.
function underPointer() {
  const pt = { x: 0, y: 0 };
  if (!GetCursorPos(pt)) return null;
  const leaf = WindowFromPoint(pt), root = leaf ? GetAncestor(leaf, 2) || leaf : 0; // 2 = GA_ROOT
  return { x: pt.x, y: pt.y, hwnd: Number(root), cls: root ? classOf(root) : '' };
}
// ---- the frame of this host's own windows (input.js: framePress) ----------------------------------
// A press injected onto the frame of a window of the thread that injects (the host's own window: its title
// bar, its buttons, its borders) is tracked by Windows in a loop on that thread until the button goes up -
// and the release, the client's next message, can only be injected by that same thread once the loop has
// ended: remote control stopped until someone at this PC clicked (2026-11-16; reproduced in the test VM,
// with the press on the minimize button: the thread never came back by itself). So such a press is not
// injected; input.js does what it means instead. -> { hwnd, hit } or null.
const GetCurrentThreadId = kernel32.func('GetCurrentThreadId', 'uint32', []);
const SendMessageW = user32.func('SendMessageW', 'intptr_t', ['uintptr_t', 'uint32', 'uintptr_t', 'intptr_t']);
const HIT = { 2: 'caption', 3: 'menu', 8: 'min', 9: 'max', 20: 'close', 21: 'help' }; // WM_NCHITTEST codes; borders: 10-17
// Windows 11 answers that question with "title bar" over the buttons too when it is asked from here (seen on 25H2: the
// host window's minimize button pressed from the client did nothing). The title bar knows where its buttons are.
const TITLEBAR = koffi.struct('TITLEBARINFOEX', { cbSize: 'uint32', bar: koffi.array('int32', 4), state: koffi.array('uint32', 6), rect: koffi.array('int32', 24) });
const SendTitleBar = user32.func('intptr_t SendMessageW(uintptr_t, uint32, uintptr_t, _Inout_ TITLEBARINFOEX *)');
function barButton(hwnd, px, py) {
  const o = { cbSize: koffi.sizeof(TITLEBAR), bar: [0, 0, 0, 0], state: new Array(6).fill(0), rect: new Array(24).fill(0) };
  SendTitleBar(hwnd, 0x033F, 0, o); // WM_GETTITLEBARINFOEX, a call on this thread
  for (const [i, hit] of [[2, 'min'], [3, 'max'], [5, 'close']]) {
    const [l, t, r, b] = o.rect.slice(i * 4, i * 4 + 4);
    if (!(o.state[i] & 0x8001) && px >= l && px < r && py >= t && py < b) return hit; // neither invisible nor greyed out
  }
  return null;
}
function ownFrame(px, py) {
  try {
    const leaf = WindowFromPoint({ x: Math.round(px), y: Math.round(py) });
    const root = leaf ? GetAncestor(leaf, 2) || leaf : 0; // GA_ROOT
    if (!root || GetWindowThreadProcessId(root, null) !== GetCurrentThreadId()) return null;
    const code = Number(SendMessageW(root, 0x0084, 0, ((Math.round(py) & 0xffff) << 16) | (Math.round(px) & 0xffff))); // WM_NCHITTEST, a call on this thread
    if (code === 1 || code === 0 || code === -1 || code === -2) return null; // HTCLIENT, HTNOWHERE, HTTRANSPARENT, HTERROR: the page itself, injected as usual
    return { hwnd: Number(root), hit: (code === 2 && barButton(root, px, py)) || HIT[code] || (code >= 10 && code <= 17 ? 'border' : 'other') };
  } catch { return null; }
}
const RECT_F = koffi.struct('RECT_F', { left: 'long', top: 'long', right: 'long', bottom: 'long' });
const GetWindowRect = user32.func('GetWindowRect', 'bool', ['uintptr_t', koffi.out(koffi.pointer(RECT_F))]);
const SetWindowPos = user32.func('SetWindowPos', 'bool', ['uintptr_t', 'uintptr_t', 'int', 'int', 'int', 'int', 'uint32']);
const IsZoomed = user32.func('IsZoomed', 'bool', ['uintptr_t']);
const SetForegroundWindow = user32.func('SetForegroundWindow', 'bool', ['uintptr_t']);
function windowPos(hwnd) { const r = {}; return GetWindowRect(hwnd, r) ? { x: r.left, y: r.top } : null; }
// SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE
function moveWindow(hwnd, x, y) { try { return SetWindowPos(hwnd, 0, Math.round(x), Math.round(y), 0, 0, 0x0001 | 0x0004 | 0x0010); } catch { return false; } }
// What a press on the frame means, done without the loop: posted, so it runs once this thread is free again.
function frameAction(hwnd, what) {
  try {
    if (what === 'activate') return SetForegroundWindow(hwnd);
    const sc = what === 'min' ? 0xF020 : what === 'max' ? (IsZoomed(hwnd) ? 0xF120 : 0xF030) : what === 'close' ? 0xF060 : 0;
    return sc ? PostMessageW(hwnd, 0x0112, sc, 0) : false; // WM_SYSCOMMAND SC_MINIMIZE / SC_RESTORE / SC_MAXIMIZE / SC_CLOSE
  } catch { return false; }
}
// The window loop a press on the frame starts is what stops this thread; where a press got through anyway
// (one this check did not foresee), host/inputguard.js ends it from another thread.
const mainThreadId = () => GetCurrentThreadId();

// The mouse buttons held right now, numbered as the client numbers them: bit 0 primary (left),
// 1 middle, 2 secondary (right), 3 back, 4 forward. Read-only. GetAsyncKeyState reads the physical
// buttons, so with the buttons swapped for the left hand the primary one is VK_RBUTTON.
const GetAsyncKeyState = user32.func('GetAsyncKeyState', 'int16', ['int']);
function buttonsHeld() {
  const swap = GetSystemMetrics(23) !== 0; // SM_SWAPBUTTON
  const vks = [swap ? 0x02 : 0x01, 0x04, swap ? 0x01 : 0x02, 0x05, 0x06]; // VK_LBUTTON, VK_MBUTTON, VK_RBUTTON, VK_XBUTTON1, VK_XBUTTON2
  let held = 0;
  for (let b = 0; b < vks.length; b++) if (GetAsyncKeyState(vks[b]) & 0x8000) held |= 1 << b;
  return held;
}
// Whether the system holds Ctrl, Alt or a Windows key down right now (what every program sees). Read-only. The
// client app takes Keyboard Lock only when none is (client/keylock.js).
const modifiersHeld = () => [0xa2, 0xa3, 0xa4, 0xa5, 0x5b, 0x5c].some((vk) => GetAsyncKeyState(vk) & 0x8000);
// A left click at a point of the desktop; the pointer then goes back to where it was.
function clickAt(px, py) {
  const v = { x: GetSystemMetrics(76), y: GetSystemMetrics(77), w: GetSystemMetrics(78), h: GetSystemMetrics(79) };
  const go = (x, y) => send(MF.MOVE | MF.ABS | MF.VDESK, Math.round(((x - v.x) * 65535) / Math.max(1, v.w - 1)), Math.round(((y - v.y) * 65535) / Math.max(1, v.h - 1)));
  const back = { x: 0, y: 0 }, had = GetCursorPos(back);
  go(px, py);
  send(MF.LD); send(MF.LU);
  if (had) go(back.x, back.y);
}
// Files onto the clipboard, the way Explorer's "Copy" puts them there (CF_HDROP): a DROPFILES
// header followed by the paths in UTF-16, each ended by a zero and the list by one more.
function dropFilesBuffer(paths) {
  const list = Buffer.from(paths.join('\0') + '\0\0', 'utf16le'), buf = Buffer.alloc(20 + list.length);
  buf.writeUInt32LE(20, 0); // where the list starts
  buf.writeUInt32LE(1, 16); // wide characters
  list.copy(buf, 20);
  return buf;
}
const GlobalAlloc = kernel32.func('GlobalAlloc', 'uintptr_t', ['uint32', 'size_t']);
const GlobalLock = kernel32.func('GlobalLock', 'uintptr_t', ['uintptr_t']);
const GlobalUnlock = kernel32.func('GlobalUnlock', 'bool', ['uintptr_t']);
const GlobalFree = kernel32.func('GlobalFree', 'uintptr_t', ['uintptr_t']);
const RtlMoveMemory = kernel32.func('RtlMoveMemory', 'void', ['uintptr_t', 'uint8*', 'size_t']);
const EmptyClipboard = user32.func('EmptyClipboard', 'bool', []);
const SetClipboardData = user32.func('SetClipboardData', 'uintptr_t', ['uint32', 'uintptr_t']);
function setClipboardFiles(paths) {
  const buf = dropFilesBuffer(paths);
  const h = GlobalAlloc(0x42, buf.length); // movable, zeroed
  if (!h) return false;
  const mem = GlobalLock(h);
  if (!mem) { GlobalFree(h); return false; }
  RtlMoveMemory(mem, buf, buf.length);
  GlobalUnlock(h);
  if (!openClipboard()) { GlobalFree(h); return false; }
  let ok = false;
  try { EmptyClipboard(); ok = !!SetClipboardData(15, h); } finally { CloseClipboard(); } // the clipboard owns the memory now
  if (!ok) GlobalFree(h);
  return ok;
}

// ---- other programs ----------------------------------------------------------------
// Whether a program with this file name runs (Chrome Remote Desktop's remoting_desktop.exe runs only
// while one of its sessions is connected). A snapshot of the process list, read and closed at once,
// no program is started for it (tasklist, every 10 s of a session, was). Taking the snapshot took
// about 67 ms on the test PC (479 processes), so it runs on one of koffi's worker threads and the
// client's input on this thread never waits for it; reading it takes about 4 ms. PROCESSENTRY32W is
// read from a plain buffer.
const CreateToolhelp32Snapshot = kernel32.func('CreateToolhelp32Snapshot', 'intptr_t', ['uint32', 'uint32']);
const Process32FirstW = kernel32.func('Process32FirstW', 'bool', ['intptr_t', 'uint8*']);
const Process32NextW = kernel32.func('Process32NextW', 'bool', ['intptr_t', 'uint8*']);
const CloseHandle = kernel32.func('CloseHandle', 'bool', ['intptr_t']);
const P64 = koffi.sizeof('uintptr_t') === 8;
const PE_NAME = P64 ? 44 : 36, PE_SIZE = P64 ? 568 : 556; // szExeFile (260 UTF-16 units) and the struct's size
// -> Promise of true / false, or null when the list cannot be read.
function processRunning(exe) {
  return new Promise((resolve) => {
    CreateToolhelp32Snapshot.async(2, 0, (err, snap) => { // TH32CS_SNAPPROCESS
      if (err || !snap || snap === -1) return resolve(null);
      try {
        const want = String(exe).toLowerCase(), pe = Buffer.alloc(PE_SIZE);
        pe.writeUInt32LE(PE_SIZE, 0); // dwSize
        let found = false;
        for (let ok = Process32FirstW(snap, pe); ok && !found; ok = Process32NextW(snap, pe)) {
          let end = PE_NAME;
          while (end < PE_SIZE - 1 && (pe[end] || pe[end + 1])) end += 2;
          found = end - PE_NAME === want.length * 2 && pe.toString('utf16le', PE_NAME, end).toLowerCase() === want;
        }
        resolve(found);
      } catch { resolve(null); } finally { CloseHandle(snap); }
    });
  });
}

// ---- the Korean keys (한/영, 한자): what makes them do something here ------------------------------
// They act in the Korean input method of the program in front: a Korean keyboard (input locale 0x0412) must be among this
// session's, and be the one chosen for that program (host/imecheck.js). Asked only when one of them comes from the client.
const GetKeyboardLayoutList = user32.func('GetKeyboardLayoutList', 'int', ['int', 'void *']);
const GetKeyboardLayout = user32.func('GetKeyboardLayout', 'uintptr_t', ['uint32']);
const GetForegroundWindow = user32.func('GetForegroundWindow', 'uintptr_t', []);
const ClientToScreen = user32.func('ClientToScreen', 'bool', ['uintptr_t', koffi.inout(koffi.pointer(POINT))]);
const korean = (hkl) => Number(BigInt.asUintN(16, BigInt(hkl || 0))) === 0x0412; // an HKL's low word is its language
function koreanKeyboard() {
  try {
    const n = Math.min(GetKeyboardLayoutList(0, null), 64);
    const buf = Buffer.alloc(8 * Math.max(n, 1)), got = n > 0 ? GetKeyboardLayoutList(n, buf) : 0;
    let any = false;
    for (let i = 0; i < got && !any; i++) any = korean(buf.readBigUInt64LE(i * 8));
    const fg = GetForegroundWindow();
    return { any, active: !!fg && korean(GetKeyboardLayout(GetWindowThreadProcessId(fg, null))) };
  } catch { return undefined; }
}
// The text cursor (caret) of the program in front, its bottom left on the desktop (physical pixels), or null: where the
// client shows its note about these keys. Programs that draw their own cursor without a system caret have none here.
function caretAt() {
  try {
    const gi = { cbSize: koffi.sizeof(GUITHREADINFO), flags: 0, hwndActive: 0, hwndFocus: 0, hwndCapture: 0, hwndMenuOwner: 0, hwndMoveSize: 0, hwndCaret: 0, rcCaret: { left: 0, top: 0, right: 0, bottom: 0 } };
    if (!GetGUIThreadInfo(0, gi) || !gi.hwndCaret) return null;
    const pt = { x: gi.rcCaret.left, y: gi.rcCaret.bottom };
    return ClientToScreen(gi.hwndCaret, pt) ? { x: pt.x, y: pt.y } : null;
  } catch { return null; }
}
// The system caret of the program in front as a box on the desktop (physical pixels: its top left, width, height),
// or null: whether a tap from a phone put a text caret somewhere (main.js caretNow). Programs that draw their own
// caret have none here (main.js then asks UI Automation).
function caretBox() {
  try {
    const gi = { cbSize: koffi.sizeof(GUITHREADINFO), flags: 0, hwndActive: 0, hwndFocus: 0, hwndCapture: 0, hwndMenuOwner: 0, hwndMoveSize: 0, hwndCaret: 0, rcCaret: { left: 0, top: 0, right: 0, bottom: 0 } };
    if (!GetGUIThreadInfo(0, gi) || !gi.hwndCaret) return null;
    const pt = { x: gi.rcCaret.left, y: gi.rcCaret.top };
    if (!ClientToScreen(gi.hwndCaret, pt)) return null;
    return { x: pt.x, y: pt.y, w: Math.max(1, gi.rcCaret.right - gi.rcCaret.left), h: Math.max(1, gi.rcCaret.bottom - gi.rcCaret.top) };
  } catch { return null; }
}

// ---- a window of a program that runs as administrator, in front -----------------------------------------
// Windows keeps input that one program injects out of programs running at a higher integrity level (User Interface
// Privilege Isolation): Task Manager, which an administrator's account starts as administrator without asking, an
// installer, a console or an editor run "as administrator". While such a window is in front, SendInput drops ALL of it
// - moves anywhere on the screen, clicks on other windows and the taskbar, keys - and still says it sent everything
// (measured in the test VM, 2026-11-30, UAC on, the host's level being medium: the pointer did not move over Notepad
// or the desktop either, nothing was typed, and keys pressed before Task Manager came up stayed held: their releases
// were dropped, so Ctrl and Shift were still down after leaving it). From the client that was a PC that froze (the CS
// report of 2026-11-30: Task Manager opened from the client). What still works from this level, tried there on Task
// Manager and on an elevated Notepad: another window brought to the front (SetForegroundWindow, else
// SwitchToThisWindow), and WM_SYSCOMMAND SC_MINIMIZE posted to the elevated window. Never while the assist
// service's helper takes the input (the lock screen, setSink): it injects as LocalSystem.
const advapi32 = koffi.load('advapi32.dll');
const OpenProcess = kernel32.func('OpenProcess', 'intptr_t', ['uint32', 'bool', 'uint32']);
const OpenProcessToken = advapi32.func('OpenProcessToken', 'bool', ['intptr_t', 'uint32', koffi.out(koffi.pointer('intptr_t'))]);
const GetTokenInformation = advapi32.func('GetTokenInformation', 'bool', ['intptr_t', 'int', 'uint8*', 'uint32', koffi.out(koffi.pointer('uint32'))]);
const QueryFullProcessImageNameW = kernel32.func('QueryFullProcessImageNameW', 'bool', ['intptr_t', 'uint32', 'uint8*', koffi.inout(koffi.pointer('uint32'))]);
const GetWindowPid = user32.func('GetWindowThreadProcessId', 'uint32', ['uintptr_t', koffi.out(koffi.pointer('uint32'))]);
const GetWindowTextW = user32.func('GetWindowTextW', 'int', ['uintptr_t', 'uint8*', 'int']);
const SwitchToThisWindow = user32.func('SwitchToThisWindow', 'void', ['uintptr_t', 'bool']);
// The mandatory label's SID in a TokenIntegrityLevel answer: revision 1, one sub-authority, authority 16; then the level.
const LABEL_SID = Buffer.from([1, 1, 0, 0, 0, 0, 0, 16]);
// A process's integrity level (0x2000 medium, 0x3000 high: as administrator, 0x4000 system) and its program's file
// name. PROCESS_QUERY_LIMITED_INFORMATION and TOKEN_QUERY are granted on processes of higher levels too. il: null
// when it cannot be read.
function processLevel(pid) {
  const h = OpenProcess(0x1000, false, pid);
  if (!h) return { il: null, exe: '' };
  try {
    let il = null;
    const tok = [0];
    if (OpenProcessToken(h, 0x8, tok) && tok[0]) {
      try {
        const buf = Buffer.alloc(64), len = [0];
        if (GetTokenInformation(tok[0], 25, buf, buf.length, len)) { // TokenIntegrityLevel: { SID*, attributes }, the SID after it
          const at = buf.indexOf(LABEL_SID, P64 ? 8 : 4);
          if (at >= 0 && at + 12 <= len[0]) il = buf.readUInt32LE(at + 8);
        }
      } finally { CloseHandle(tok[0]); }
    }
    const name = Buffer.alloc(1040), n = [520];
    const exe = QueryFullProcessImageNameW(h, 0, name, n) ? name.toString('utf16le', 0, n[0] * 2).replace(/^.*\\/, '') : '';
    return { il, exe };
  } finally { CloseHandle(h); }
}
const levels = new Map(); // pid -> { il, exe, at }: asked again after 5 s (a pid can be used again)
function levelOf(pid) {
  const now = Date.now(), c = levels.get(pid);
  if (c && now - c.at < 5000) return c;
  let r = { il: null, exe: '' };
  try { r = processLevel(pid); } catch {}
  if (levels.size > 64) levels.clear();
  const e = { il: r.il, exe: r.exe, at: now };
  levels.set(pid, e);
  return e;
}
let ownLevel; // this process's (undefined: not read yet; null: unknown, and nothing counts as above it)
// The window's program when it runs above this one, else null.
function above(hwnd) {
  if (!hwnd) return null;
  if (ownLevel === undefined) ownLevel = levelOf(process.pid).il;
  if (ownLevel == null) return null;
  const pid = [0];
  GetWindowPid(hwnd, pid);
  if (!pid[0] || pid[0] === process.pid) return null;
  const l = levelOf(pid[0]);
  return l.il != null && l.il > ownLevel ? { hwnd: Number(hwnd), pid: pid[0], exe: l.exe } : null;
}
// Whether input sent now would be dropped: the window in front is above this program. Cheap (input.js asks for every
// message): the level is kept per process.
function frontAbove() {
  if (sink) return null;
  try { return above(GetForegroundWindow()); } catch { return null; }
}
// The same with what the client is shown: the window's title and where it is (physical pixels).
function elevatedFront() {
  const a = frontAbove();
  if (!a) return null;
  try {
    const buf = Buffer.alloc(512), n = GetWindowTextW(a.hwnd, buf, 256); // another program's window: its title is read without a message
    const r = {};
    const rect = GetWindowRect(a.hwnd, r) ? { x: r.left, y: r.top, w: r.right - r.left, h: r.bottom - r.top } : null;
    return { ...a, title: n > 0 ? buf.toString('utf16le', 0, n * 2) : '', rect };
  } catch { return { ...a, title: '', rect: null }; }
}
// A press at (px, py) while such a window is in front: the window there comes to the front, when it is not one of
// those (another program, the taskbar, the desktop), so that the press and what follows reach it, as at the PC.
// -> true when the window in front is no longer above this program.
// Windows lets a program change the window in front only on some terms (it brought up the one in front, or had the
// last input): when the elevated window came up by itself - opened at the PC, an installer's next step, a console
// started elsewhere - this program may not (the test VM: an elevated console that took the front by itself; neither
// call changed it). That window is then minimized (WM_SYSCOMMAND goes through), Windows gives the front to the next
// window, and the press goes to the one it was meant for, which a real press brings forward as usual.
const SLEEP = new Int32Array(new SharedArrayBuffer(4));
const nap = (ms) => { try { Atomics.wait(SLEEP, 0, 0, ms); } catch { const end = Date.now() + ms; while (Date.now() < end); } };
function leaveElevated(px, py) {
  try {
    const leaf = WindowFromPoint({ x: Math.round(px), y: Math.round(py) });
    const root = leaf ? GetAncestor(leaf, 2) || leaf : 0; // GA_ROOT
    if (!root || above(root)) return false;
    const front = () => GetForegroundWindow();
    if (!SetForegroundWindow(root) || above(front())) SwitchToThisWindow(root, true);
    if (!above(front())) return true;
    const a = above(front());
    if (!a || !PostMessageW(a.hwnd, 0x0112, 0xF020, 0)) return false; // WM_SYSCOMMAND SC_MINIMIZE
    for (let i = 0; i < 30 && above(front()); i++) nap(10); // at most 0.3 s, on this rare path
    if (above(front())) return false;
    SetForegroundWindow(root);
    return true;
  } catch { return false; }
}
// A press on a window of a program above this one that is not in front (behind another window): Windows drops the
// press itself (the test VM, 2026-11-30: Device Manager behind Notepad, a click on it did nothing, no window came
// forward), so the window is brought to the front, as the press would at the PC, and the press is held back.
// -> { hwnd, pid, exe } when the point is on such a window, else null.
function raiseElevated(px, py) {
  if (sink) return null;
  try {
    const leaf = WindowFromPoint({ x: Math.round(px), y: Math.round(py) });
    const root = leaf ? GetAncestor(leaf, 2) || leaf : 0; // GA_ROOT
    const a = root ? above(root) : null;
    if (!a) return null;
    if (!SetForegroundWindow(root) || Number(GetForegroundWindow()) !== Number(root)) SwitchToThisWindow(root, true);
    return a;
  } catch { return null; }
}
// The client's 최소화: that window minimized. -> true when it was asked.
function minimizeElevated() {
  try { const a = frontAbove(); return !!a && PostMessageW(a.hwnd, 0x0112, 0xF020, 0); } catch { return false; } // WM_SYSCOMMAND SC_MINIMIZE
}

// ---- Task Manager at this program's level (host/taskmgr.js) ----------------------------------------------
// Its window: by its class (TaskManagerWindow), else the first visible top-level window of a Taskmgr.exe, should a
// version of Windows name the class otherwise. above: its program runs above this one (input cannot reach it).
const FindWindowW = user32.func('FindWindowW', 'uintptr_t', ['str16', 'str16']);
const FindWindowExW = user32.func('FindWindowExW', 'uintptr_t', ['uintptr_t', 'uintptr_t', 'str16', 'str16']);
const IsWindowVisible = user32.func('IsWindowVisible', 'bool', ['uintptr_t']);
const IsIconic = user32.func('IsIconic', 'bool', ['uintptr_t']);
function taskManagerWindow() {
  try {
    let h = FindWindowW('TaskManagerWindow', null);
    if (!h) {
      for (let w = FindWindowExW(0, 0, null, null), n = 0; w && n < 4000; w = FindWindowExW(0, w, null, null), n++) {
        if (!IsWindowVisible(w)) continue;
        const pid = [0];
        GetWindowPid(w, pid);
        if (pid[0] && /^taskmgr\.exe$/i.test(levelOf(pid[0]).exe)) { h = w; break; }
      }
    }
    return h ? { hwnd: Number(h), above: !!above(h) } : null;
  } catch { return null; }
}
const taskManager = {
  find: taskManagerWindow,
  close: (hwnd) => { try { return PostMessageW(hwnd, 0x0112, 0xF060, 0); } catch { return false; } }, // WM_SYSCOMMAND SC_CLOSE
  minimize: (hwnd) => { try { return PostMessageW(hwnd, 0x0112, 0xF020, 0); } catch { return false; } }, // SC_MINIMIZE
  // A window of this level: restored when minimized, then to the front (SetForegroundWindow, else SwitchToThisWindow,
  // which Windows lets this program do where the first is refused: see leaveElevated).
  front: (hwnd) => {
    try {
      if (IsIconic(hwnd)) PostMessageW(hwnd, 0x0112, 0xF120, 0); // SC_RESTORE
      if (!SetForegroundWindow(hwnd) || Number(GetForegroundWindow()) !== Number(hwnd)) SwitchToThisWindow(hwnd, true);
      return Number(GetForegroundWindow()) === Number(hwnd);
    } catch { return false; }
  },
};

module.exports = {
  viewOnlyReason: () => '',
  frontAbove, elevatedFront, leaveElevated, raiseElevated, minimizeElevated,
  taskManager, sinking: () => !!sink,
  koreanKeyboard, caretAt, caretBox,
  hidesCursors: true,
  virtualDesktop, move, button, wheel, keyOf, sendKey, typeText, maskKey, setSink, clipboardPrivate,
  cursorState, cursorBitmap, hideCursors, restoreCursors, dragFullWindows, displayColor,
  captureClass, dragging, cancelDrag, clipboardFiles, underPointer, buttonsHeld, modifiersHeld, clickAt, dropFilesBuffer, setClipboardFiles, processRunning,
  ownFrame, windowPos, moveWindow, frameAction, mainThreadId,
  clipSeq: () => GetClipboardSequenceNumber(),
};
