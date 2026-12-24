// The clipboard of a GNOME Wayland session, and what is dragged there, for platform/wayland.js: a process of its own
// (this program as Node) on Xwayland, GNOME's X server for X11 programs.
//
// A Wayland program may read or set the clipboard only while its window has the focus, which a host working in the
// background never has. But GNOME (Mutter) shares the clipboard with the X11 programs of the session both ways, whether
// one of them has the focus or not, and a drag of a Wayland program that comes over an X11 window reaches it as an XDND
// drag. So this process is an X11 program: it watches CLIPBOARD, hands out what the host gives it, and puts a small
// see-through window under the pointer when the host wants to know whether something is being dragged there. It reads the
// drag as any drop target would and never takes the drop; the host ends the drag (main.js dragOut).
//
// A process of its own because Xlib ends the process it is in when its X server goes away (Xwayland may crash or be
// restarted, which must not take the host along), and because GNOME may take a moment to start Xwayland.
//
// Lines of JSON. From the host: { c: 'text', s }, { c: 'files', paths }, { c: 'catch', x, y }, { c: 'uncatch' }. To it:
//   { e: 'ready' } | { e: 'fail', why }
//   { e: 'clip', seq, text, files, priv }  what is on the clipboard now (priv: a password manager's; then nothing of it)
//   { e: 'drag', text, files } | { e: 'drag', on: false }  something dragged is over the window; it left
// Its end of stdin (the host's end) ends it.
'use strict';
const url = require('url');
const lx = require('./platform/linux').internals; // its X connection and how it reads and answers (XDG_SESSION_TYPE=x11 here)
const { koffi, readUL, writeUL, SR, SN, CM, UL } = lx;

const say = (o) => { try { process.stdout.write(JSON.stringify(o) + '\n'); } catch {} };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TEXT_MAX = 1 << 20, CATCH = 24; // CATCH: the window's size

const x = lx.open();
if (!x || !x.fixes) { say({ e: 'fail', why: lx.why() || 'the X server has no XFixes extension' }); process.exit(1); }
const atom = (name) => x.f.XInternAtom(x.dpy, name, 0);
const A = { ...x.atoms, GNOME: atom('x-special/gnome-copied-files'), HINT: atom('x-kde-passwordManagerHint'), TEXT: atom('TEXT'), CLIP: atom('PANGMOTE_CLIP'), DRAG: atom('PANGMOTE_DRAG') };
x.requestor = x.f.XCreateSimpleWindow(x.dpy, x.root, -10, -10, 1, 1, 0, 0, 0);

// ---- reading a selection ------------------------------------------------------------------------------------
// One target of it, as a buffer (format 8) or numbers (format 32); null when its owner has none or does not answer. In
// pieces (INCR) when the owner sends it so: each piece is a new value of the property, asked for by deleting the last.
async function read(selection, target, prop, ms = 1500) {
  x.f.XConvertSelection(x.dpy, selection, target, prop, x.requestor, 0);
  x.f.XFlush(x.dpy);
  for (const end = Date.now() + ms; Date.now() < end; await sleep(5)) {
    lx.pump();
    const i = lx.answers.findIndex((a) => a.requestor === x.requestor && a.target === target && (a.property === prop || !a.property));
    if (i < 0) continue;
    if (!lx.answers.splice(i, 1)[0].property) return null;
    const r = lx.readProperty(x, x.requestor, prop, TEXT_MAX, true);
    if (!r || r.type !== A.INCR) return r && r.data;
    const parts = [];
    let size = 0;
    for (let last = Date.now(); Date.now() - last < ms;) {
      x.f.XFlush(x.dpy);
      await sleep(3);
      const p = lx.readProperty(x, x.requestor, prop, TEXT_MAX, true);
      if (!p) continue;
      if (!Buffer.isBuffer(p.data) || !p.data.length) return Buffer.concat(parts); // the end: an empty piece
      size += p.data.length;
      if (size <= 4 * TEXT_MAX) parts.push(p.data); // longer: read to its end, not kept
      last = Date.now();
    }
    return null;
  }
  return null;
}
// What a selection holds: { files } (local ones), { text }, { priv } or {}.
async function content(selection, prop) {
  const t = await read(selection, A.TARGETS, prop, 800), offered = new Set(Array.isArray(t) ? t : []);
  if (offered.has(A.HINT)) return { priv: true };
  for (const target of [A.URI_LIST, A.GNOME]) {
    if (!offered.has(target)) continue;
    const d = await read(selection, target, prop), files = Buffer.isBuffer(d) ? lx.fileList(d.toString('utf8')) : [];
    if (files.length) return { files };
  }
  for (const target of [A.UTF8_STRING, A.TEXT_UTF8, A.TEXT_PLAIN, A.STRING]) {
    if (!offered.has(target)) continue;
    const d = await read(selection, target, prop);
    if (Buffer.isBuffer(d)) return { text: d.toString(target === A.STRING ? 'latin1' : 'utf8') };
  }
  return {};
}

// ---- the clipboard ----------------------------------------------------------------------------------------------
let own = null; // what this process hands out: Map target -> { type, data }
function take(offers) {
  own = new Map(offers.map(([target, data, type]) => [target, { type: type || target, data: Buffer.from(data, 'utf8') }]));
  x.f.XSetSelectionOwner(x.dpy, A.CLIPBOARD, x.requestor, 0);
  x.f.XFlush(x.dpy);
}
const setText = (s) => take([[A.UTF8_STRING, s], [A.TEXT_UTF8, s], [A.TEXT_PLAIN, s], [A.TEXT, s, A.UTF8_STRING], [A.STRING, s]]);
function setFiles(paths) {
  const uris = paths.map((p) => url.pathToFileURL(p).href);
  take([[A.URI_LIST, uris.join('\r\n') + '\r\n'], [A.GNOME, ['copy', ...uris].join('\n')]]);
}
// Another program asks for what we have (SelectionRequest).
function answer(ev) {
  const requestor = readUL(ev, SR.requestor), target = readUL(ev, SR.target), time = readUL(ev, SR.time);
  let property = readUL(ev, SR.property) || target;
  lx.guarded(() => {
    const o = own && own.get(target);
    if (own && target === A.TARGETS) {
      const list = [A.TARGETS, ...own.keys()], b = Buffer.alloc(list.length * UL);
      list.forEach((a, i) => writeUL(b, i * UL, a));
      x.f.XChangeProperty(x.dpy, requestor, property, A.ATOM, 32, 0, b, list.length);
    } else if (o) x.f.XChangeProperty(x.dpy, requestor, property, o.type, 8, 0, o.data, o.data.length);
    else property = 0;
    const reply = Buffer.alloc(24 * UL);
    reply.writeInt32LE(31, 0); // SelectionNotify
    writeUL(reply, SN.requestor, requestor); writeUL(reply, SN.selection, A.CLIPBOARD); writeUL(reply, SN.target, target);
    writeUL(reply, SN.property, property); writeUL(reply, SN.time, time);
    x.f.XSendEvent(x.dpy, requestor, 0, 0, reply);
  }, null);
}

// ---- the window under the pointer -------------------------------------------------------------------------------
// See-through (a 32-bit visual, every pixel zero), above everything, never with the focus (override-redirect).
const VisualInfo = koffi.struct('XwlVisualInfo', { visual: 'void *', visualid: 'unsigned long', screen: 'int', depth: 'int', class: 'int', red: 'unsigned long', green: 'unsigned long', blue: 'unsigned long', colormap_size: 'int', bits_per_rgb: 'int' });
const Attributes = koffi.struct('XwlSetWindowAttributes', {
  background_pixmap: 'unsigned long', background_pixel: 'unsigned long', border_pixmap: 'unsigned long', border_pixel: 'unsigned long', bit_gravity: 'int', win_gravity: 'int',
  backing_store: 'int', backing_planes: 'unsigned long', backing_pixel: 'unsigned long', save_under: 'int', event_mask: 'long', do_not_propagate_mask: 'long',
  override_redirect: 'int', colormap: 'unsigned long', cursor: 'unsigned long',
});
let catcher = 0, wf = null, caught = null; // caught: the drag over it: { src }
function makeCatcher() {
  const l = koffi.load('libX11.so.6');
  wf = {
    match: l.func('int XMatchVisualInfo(void *dpy, int screen, int depth, int cls, _Out_ XwlVisualInfo *info)'),
    colormap: l.func('unsigned long XCreateColormap(void *dpy, unsigned long w, void *visual, int alloc)'),
    create: l.func('unsigned long XCreateWindow(void *dpy, unsigned long parent, int x, int y, unsigned int w, unsigned int h, unsigned int border, int depth, unsigned int cls, void *visual, unsigned long mask, const XwlSetWindowAttributes *attrs)'),
    move: l.func('int XMoveWindow(void *dpy, unsigned long w, int x, int y)'),
    map: l.func('int XMapRaised(void *dpy, unsigned long w)'),
    unmap: l.func('int XUnmapWindow(void *dpy, unsigned long w)'),
  };
  const info = {};
  if (!wf.match(x.dpy, x.f.XDefaultScreen(x.dpy), 32, 4 /* TrueColor */, info)) throw new Error('no 32-bit visual');
  const attrs = { background_pixmap: 0, background_pixel: 0, border_pixmap: 0, border_pixel: 0, bit_gravity: 0, win_gravity: 0, backing_store: 0, backing_planes: 0, backing_pixel: 0, save_under: 0,
    event_mask: 0, do_not_propagate_mask: 0, override_redirect: 1, colormap: wf.colormap(x.dpy, x.root, info.visual, 0), cursor: 0 };
  catcher = wf.create(x.dpy, x.root, 0, 0, CATCH, CATCH, 0, 32, 1, info.visual, (1 << 1) | (1 << 3) | (1 << 9) | (1 << 13), attrs); // back and border pixel, override-redirect, colormap
  const v = Buffer.alloc(UL);
  writeUL(v, 0, 5);
  x.f.XChangeProperty(x.dpy, catcher, A.XdndAware, A.ATOM, 32, 0, v, 1);
}
function catchAt(px, py) {
  if (!catcher) makeCatcher();
  wf.move(x.dpy, catcher, Math.round(px) - CATCH / 2, Math.round(py) - CATCH / 2);
  wf.map(x.dpy, catcher);
  x.f.XFlush(x.dpy);
}
function uncatch() {
  if (!catcher) return;
  wf.unmap(x.dpy, catcher);
  x.f.XFlush(x.dpy);
  left();
}
const left = () => { const c = caught; caught = null; if (c && c.known) say({ e: 'drag', on: false }); };
function dragMessage(ev) {
  const type = readUL(ev, CM.type), l = [0, 1, 2, 3, 4].map((i) => readUL(ev, CM.l + i * UL));
  const back = (t, rest) => lx.guarded(() => lx.sendClient(x, l[0], l[0], t, [catcher, ...rest]), null);
  if (type === A.XdndEnter) {
    const mine = (caught = { src: l[0], known: false });
    content(A.XdndSelection, A.DRAG).then((c) => { if (caught !== mine) return; mine.known = true; say({ e: 'drag', on: true, text: (c.text || '').slice(0, TEXT_MAX), files: c.files || [] }); });
  } else if (type === A.XdndPosition) { const ok = !!(caught && caught.known); back(A.XdndStatus, [ok ? 1 : 0, 0, 0, ok ? A.XdndActionCopy : 0]); } // taken once it is known what it carries
  else if (type === A.XdndLeave) left();
  else if (type === A.XdndDrop) { back(A.XdndFinished, [1, A.XdndActionCopy, 0, 0]); left(); } // let go there after all: taken (what it carried is known), nothing is moved
}

// ---- events, and the host ------------------------------------------------------------------------------------------
lx.setHook((type, ev) => {
  if (type === 30 && readUL(ev, SR.owner) === x.requestor) { answer(ev); return true; }
  if (type === 29) { own = null; return true; } // SelectionClear: another program copied something
  if (type === 33 && catcher && readUL(ev, CM.window) === catcher) { dragMessage(ev); return true; }
  return false;
});
let told = -1, reading = false;
async function look() {
  const seq = lx.clipSeq();
  if (reading || seq === told) return;
  reading = true;
  try {
    await sleep(told < 0 ? 0 : 60); // a program may take the clipboard several times for one copy
    const now = lx.clipSeq();
    const c = own ? (own.has(A.URI_LIST) ? { files: lx.fileList(own.get(A.URI_LIST).data.toString('utf8')) } : { text: own.get(A.UTF8_STRING).data.toString('utf8') }) : await content(A.CLIPBOARD, A.CLIP);
    told = now;
    say({ e: 'clip', seq: now, priv: !!c.priv, text: (c.text || '').slice(0, TEXT_MAX), files: c.files || [] });
  } finally { reading = false; }
}
let rest = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => {
  const lines = (rest + d).split('\n');
  rest = lines.pop();
  for (const line of lines) try {
    const m = JSON.parse(line);
    if (m.c === 'text' && typeof m.s === 'string') setText(m.s);
    else if (m.c === 'files' && Array.isArray(m.paths) && m.paths.length) setFiles(m.paths);
    else if (m.c === 'catch') catchAt(Number(m.x) || 0, Number(m.y) || 0);
    else if (m.c === 'uncatch') uncatch();
  } catch (e) { say({ e: 'log', s: String(e.message).split('\n')[0] }); }
});
process.stdin.on('end', () => setTimeout(() => process.exit(0), 400)); // what was set last is still handed to GNOME, which keeps a text
say({ e: 'ready' });
setInterval(() => { lx.pump(); look(); }, 20);
