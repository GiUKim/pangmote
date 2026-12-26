// What Windows' SendInput wants for a key or a mouse button: used by the host (platform/win32.js) and, as text, by the
// client's page (client.template.html, "administrator windows"), which seals such input for the assist service itself.
// build-client.js puts this file into the page; keep it free of Node's and the browser's own things.
'use strict';
const WINKEYS = (() => {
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

const BTN = [[MF.LD, MF.LU, 0], [MF.MD, MF.MU, 0], [MF.RD, MF.RU, 0], [MF.XD, MF.XU, 1], [MF.XD, MF.XU, 2]];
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
// Text as characters (KEYEVENTF_UNICODE), one UTF-16 unit per press: [vk, scan, flags] each.
const typed = (s) => Array.from({ length: s.length * 2 }, (_, i) => ({ vk: 0, scan: s.charCodeAt(i >> 1), flags: 0x4 | (i & 1 ? KF.UP : 0) }));
return { MF, KF, BTN, keyOf, typed };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = WINKEYS;
