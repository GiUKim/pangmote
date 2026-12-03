// GNOME on Wayland: the client's input through Mutter's remote desktop session (platform/mutter.js), which main.js starts
// for a host session together with the screen cast whose pictures the host page reads (platform/pwcapture.js). X11's
// XTest (platform/linux.js) reaches only X11 programs there, so this replaces it in a GNOME Wayland session.
//
// The points: the layout's coordinates (Mutter's, physical pixels: logical × scale), as input.js maps the client's
// messages; mutter.js puts each on the stream of its monitor. Keys: Linux evdev codes (linuxkeys.js, as linux.js has them), as XTest
// gets them less 8. Characters (a phone's keyboard) and the Korean keys: keysyms, which Mutter takes as such (no
// keycodes have to be lent, as on X11). Everything else (the pointer's shape, drags, the clipboard, dropped files)
// is not there yet: input.js's neutral values.
'use strict';
const { EVDEV, KOREAN, KEYSYM } = require('./linuxkeys');

let session = null;
// main.js: the remote desktop session in use (null when none).
function setSession(s) { session = s; }
const live = () => (session && !session.closed ? session : null);

const rest = { v: 0, h: 0, at: 0 };
module.exports = {
  wayland: true,
  setSession,
  viewOnlyReason: () => '', // main.js starts the session; one that cannot start ends the host session with its reason
  hidesCursors: false,
  move(t) { const s = live(); if (s) s.move(Math.round(t.px), Math.round(t.py)); },
  button(b, isDown) { const s = live(); if (s) s.button(b, isDown); },
  // v: the client's wheel, 120 a notch, positive up (as on Windows); Mutter's steps are positive down and right.
  wheel(v, horizontal) {
    const s = live();
    if (!s) return;
    const k = horizontal ? 'h' : 'v', now = Date.now();
    if (now - rest.at > 1000 || Math.sign(rest[k]) === -Math.sign(v)) rest[k] = 0;
    rest.at = now;
    rest[k] += v;
    const n = Math.trunc(rest[k] / 120);
    rest[k] -= n * 120;
    if (n) s.wheel(horizontal ? 1 : 0, Math.max(-20, Math.min(20, horizontal ? n : -n)));
  },
  keyOf(code, keyName) { const ev = KOREAN[keyName] ? KOREAN[keyName][1] - 8 : EVDEV[code]; return ev || null; },
  sendKey(ev, up) { const s = live(); if (s) s.key(ev, !up); },
  // The Korean keys by what they mean: their keysym, pressed and let go (input.js drops their release).
  koreanKey(keyName) { const s = live(), k = KOREAN[keyName]; if (!s || !k) return null; s.keysym(k[0], true); s.keysym(k[0], false); return null; },
  typeText(text) {
    const s = live();
    if (!s) return;
    for (const ch of String(text)) {
      const cp = ch.codePointAt(0);
      const sym = KEYSYM[ch] || (cp < 0x20 || cp === 0x7f ? 0 : (cp <= 0x7e || (cp >= 0xa0 && cp <= 0xff)) ? cp : 0x1000000 + cp);
      if (sym) { s.keysym(sym, true); s.keysym(sym, false); }
    }
  },
};
