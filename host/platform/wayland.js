// GNOME on Wayland: the client's input through Mutter's remote desktop session (platform/mutter.js), which main.js starts
// for a host session together with the screen cast whose pictures the host page reads (platform/pwcapture.js). X11's
// XTest (platform/linux.js) reaches only X11 programs there, so this replaces it in a GNOME Wayland session.
//
// The points: the layout's coordinates (Mutter's, physical pixels at scale 1), as input.js maps the client's
// messages; mutter.js puts each on the stream of its monitor. Keys: Linux evdev codes (linuxkeys.js, as linux.js has them), as XTest
// gets them less 8. Characters (a phone's keyboard) and the Korean keys: keysyms, which Mutter takes as such (no
// keycodes have to be lent, as on X11). The clipboard and what is dragged: through Xwayland, by a process of its own
// (host/xwl.js, below). Everything else (the pointer's shape, files dropped where the pointer is) is not there yet:
// input.js's neutral values.
'use strict';
const { EVDEV, KOREAN, KEYSYM } = require('./linuxkeys');

let session = null;
// main.js: the remote desktop session in use (null when none).
function setSession(s) { session = s; }
const live = () => (session && !session.closed ? session : null);

// ---- the clipboard and drags (host/xwl.js) -----------------------------------------------------------------------
// Started by the first call that needs it (a session's clipboard poll), ended a minute after the last session (idle(),
// from main.js) unless it hands out files, which GNOME does not keep for a program that is gone (text it does).
const T = { start: null, again: 10000 }; // release/test-xwl.js puts a process of its own here
let x = null; // { p, ready, seq, text, files, priv, drag }
let notBefore = 0, fails = 0, said = '', changes = 0, catching = false, at = null, held = 0;
function helper() {
  if (x) return x;
  if (Date.now() < notBefore) return null; // no Xwayland here, or it just went away: not asked for all the time
  const { spawn } = require('child_process');
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1', XDG_SESSION_TYPE: 'x11' };
  delete env.WAYLAND_DISPLAY;
  const p = T.start ? T.start() : spawn(process.execPath, [require('path').join(__dirname, '..', 'xwl.js')], { env, stdio: ['pipe', 'pipe', 'ignore'] });
  const me = (x = { p, ready: false, seq: 0, text: '', files: [], priv: false, drag: null, owns: '' });
  let buf = '';
  p.stdout.setEncoding('utf8');
  p.stdout.on('data', (d) => {
    const lines = (buf + d).split('\n');
    buf = lines.pop();
    for (const line of lines) {
      let m; try { m = JSON.parse(line); } catch { continue; }
      if (m.e === 'clip') { fails = 0; Object.assign(me, { ready: true, seq: ++changes, text: m.text, files: m.files, priv: m.priv }); if (m.files.join('\n') !== me.owns) me.owns = ''; }
      else if (m.e === 'drag') { me.drag = m.on ? { text: m.text, paths: m.files } : null; }
      else if ((m.e === 'fail' || m.e === 'log') && (m.why || m.s) !== said) console.error('[host] the clipboard through Xwayland: ' + (said = m.why || m.s));
    }
  });
  const gone = () => { if (x === me) { x = null; notBefore = Date.now() + T.again * 2 ** Math.min(6, fails++); catching = false; } };
  p.on('error', gone); p.on('exit', gone);
  p.stdin.on('error', () => {});
  return me;
}
const tell = (o) => { const h = helper(); if (h) h.p.stdin.write(JSON.stringify(o) + '\n'); return !!h; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// What the host puts on the clipboard is there once the helper has seen it there itself (`is`): the client's input that
// follows (a Ctrl+V) waits for that.
async function put(o, is) {
  if (!tell(o)) return false;
  const h = x;
  for (const end = Date.now() + 1500; Date.now() < end; await sleep(10)) if (h.ready && is(h)) return true;
  return false;
}
// The window that a drag comes over (xwl.js): under the pointer while the client asks whether its drag became one here
// (it has left the client's window, and this pointer stands still), and gone with the next move, so that it is never
// where the person drops something on this PC. After a release it stays LINGER ms: the release goes to GNOME by another
// way than the word to the helper, and with the window gone first, a drag let go meanwhile (the client's connection or
// focus lost) would be dropped on whatever lies there - a file was moved onto the desktop so.
const LINGER = 150;
let letGo = null; // that wait
function uncatch() {
  clearTimeout(letGo); letGo = null;
  if (!catching) return;
  catching = false;
  if (x) { x.drag = null; tell({ c: 'uncatch' }); }
}
let nudged = 0;

const rest = { v: 0, h: 0, at: 0 };
module.exports = {
  wayland: true,
  setSession,
  viewOnlyReason: () => '', // main.js starts the session; one that cannot start ends the host session with its reason
  hidesCursors: false,
  move(t) { if (!letGo) uncatch(); at = { x: Math.round(t.px), y: Math.round(t.py) }; const s = live(); if (s) s.move(at.x, at.y); },
  button(b, isDown) { const s = live(); held = isDown ? held | (1 << b) : held & ~(1 << b); if (s) s.button(b, isDown); if (!held && catching && !letGo) letGo = setTimeout(uncatch, LINGER); },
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
  // The clipboard, as Electron's own (main.js clipRead, clipWrite) cannot be read or set there without the focus.
  clipReady: () => { const h = helper(); return !!h && h.ready; }, // false: not known yet
  clipSeq: () => { const h = helper(); return h ? h.seq : 0; },
  clipText: async () => { const h = helper(); return h && h.ready && !h.priv ? h.text : ''; },
  setClipText: (s) => put({ c: 'text', s: String(s) }, (h) => h.text === String(s) && !h.files.length),
  clipboardFiles: async () => { const h = helper(); return h && h.ready && !h.priv ? h.files.slice() : []; },
  async setClipboardFiles(paths) {
    const want = paths.join('\n'), ok = await put({ c: 'files', paths }, (h) => h.files.join('\n') === want);
    if (ok && x) x.owns = want;
    return ok;
  },
  clipboardPrivate: async () => { const h = helper(); return !!h && h.priv; },
  // No session for a minute (main.js): the helper goes, unless files the host put on the clipboard are still there.
  clipIdle() { if (x && !x.owns) { const p = x.p; x = null; catching = false; try { p.stdin.end(); } catch {} } },
  // A drag of this PC's, for carrying it out to the client: seen once it is over the helper's window.
  dragging: () => !!(held && catching && x && x.drag),
  // Asked while the client waits for that answer (dragq): the window goes under the pointer, then the pointer a pixel aside
  // and back, since a drag is told of the window under it (and GTK 4 starts one at all) only as the pointer moves.
  nudge() {
    const s = live();
    if (!s || !held || !at) return;
    if (letGo) uncatch(); // the last one's
    if (!catching) { catching = tell({ c: 'catch', ...at }); return; }
    nudged ^= 1;
    s.move(at.x + nudged, at.y);
  },
  dragData: async () => { const d = catching && x && x.drag; return d ? (d.paths.length ? { paths: d.paths } : d.text ? { text: d.text } : null) : null; },
  T,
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
