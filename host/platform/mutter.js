// GNOME on Wayland: the screen and the input through Mutter's own remote desktop API, on the session bus
// (org.gnome.Mutter.RemoteDesktop and org.gnome.Mutter.ScreenCast, as gnome-remote-desktop uses them). A program of the
// signed-in user may use it without a dialog: seen 2026-12-01 on GNOME 46 (Ubuntu 24.04, a headless Wayland session),
// where a remote desktop session with a screen cast of the monitor gave a PipeWire stream of its picture, and the
// pointer, a click and a key sent through it reached the desktop; GNOME shows its "screen is shared" indicator
// meanwhile. X11 has platform/linux.js (XTest) instead; this is for a Wayland session, where X11 programs reach nothing.
//
// One remote desktop session per host session: start() records every monitor (RecordMonitor by its connector, from
// DisplayConfig) and waits for their PipeWire streams' node ids, which the host page reads the pictures from
// (platform/pwcapture.js); the input goes through the same session (Notify*). Monitor coordinates: Mutter's layout
// scaled to physical pixels (logical x,y × scale; mode w,h are already physical), so hit-testing matches the picture.
'use strict';
const dbus = require('../dbus');

const RD = 'org.gnome.Mutter.RemoteDesktop', SC = 'org.gnome.Mutter.ScreenCast', DC = 'org.gnome.Mutter.DisplayConfig';
const BTN = { 0: 0x110, 1: 0x112, 2: 0x111, 3: 0x113, 4: 0x114 }; // the page's buttons (left, middle, right, back, forward) -> evdev

let busP = null;
function bus() {
  if (!busP) busP = dbus.connect().then((c) => c, (e) => { busP = null; throw e; });
  return busP.then((c) => { if (c.closed) { busP = null; return bus(); } return c; });
}

// Whether this is a session Mutter's API can drive: GNOME's compositor answering on the session bus.
async function available() {
  try {
    const c = await bus();
    const has = async (n) => (await c.call('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'NameHasOwner', 's', [n]))[0];
    return (await has(RD)) && (await has(SC)) && (await has(DC));
  } catch { return false; }
}

// The monitors as Mutter lays them out: [{ connector, x, y, w, h, scale, primary }] (physical pixels).
async function layout() {
  const c = await bus();
  const [, monitors, logical] = await c.call(DC, '/org/gnome/Mutter/DisplayConfig', DC, 'GetCurrentState');
  const modeOf = new Map();
  for (const [spec, modes] of monitors) {
    const cur = modes.find((m) => m[6] && m[6]['is-current']) || modes.find((m) => m[6] && m[6]['is-preferred']) || modes[0];
    if (cur) modeOf.set(spec[0], { w: cur[1], h: cur[2] });
  }
  const out = [];
  for (const [x, y, scale, , primary, specs] of logical) {
    const s = Number(scale) > 0 ? Number(scale) : 1;
    for (const spec of specs) {
      const m = modeOf.get(spec[0]);
      // Logical x,y × scale -> physical, matching mode w,h and the PipeWire picture (scale ≠ 1 was untested and mixed
      // the two: hit-testing and NotifyPointerMotionAbsolute used logical offsets against physical sizes).
      if (m) out.push({ connector: spec[0], x: Math.round(x * s), y: Math.round(y * s), w: m.w, h: m.h, scale: s, primary: !!primary });
    }
  }
  return out;
}

async function removeMatches(c, rules) {
  for (const r of rules || []) {
    try { await c.call('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'RemoveMatch', 's', [r]); } catch {}
  }
}

// A remote desktop session with a screen cast of every monitor. opts.cursor: 'hidden' (default: the client draws
// its own pointer), 'embedded' (painted into the picture) or 'metadata'.
async function start(opts = {}) {
  const c = await bus();
  const mons = opts.monitors || (await layout());
  if (!mons.length) throw new Error('no monitors in Mutter\'s layout');
  let rdPath = '', scPath = '', rules = [], off = () => {}, resolveAll = () => {};
  try {
    [rdPath] = await c.call(RD, '/org/gnome/Mutter/RemoteDesktop', RD, 'CreateSession');
    const [sessionId] = await c.call(RD, rdPath, 'org.freedesktop.DBus.Properties', 'Get', 'ss', [RD + '.Session', 'SessionId']);
    [scPath] = await c.call(SC, '/org/gnome/Mutter/ScreenCast', SC, 'CreateSession', 'a{sv}', [{ 'remote-desktop-session-id': ['s', sessionId] }]);
    const cursorMode = { hidden: 0, embedded: 1, metadata: 2 }[opts.cursor || 'hidden'];
    const streams = [];
    for (const m of mons) {
      const [path] = await c.call(SC, scPath, SC + '.Session', 'RecordMonitor', 'sa{sv}', [m.connector, { 'cursor-mode': ['u', cursorMode] }]);
      streams.push({ ...m, path, node: 0 });
    }
    rules = [
      `type='signal',interface='${SC}.Stream',member='PipeWireStreamAdded'`,
      `type='signal',interface='${RD}.Session',member='Closed',path='${rdPath}'`,
    ];
    for (const r of rules) await c.call('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'AddMatch', 's', [r]);
    const s = { rdPath, scPath, streams, closed: false, onClosed: null, rules };
    const allIn = new Promise((r) => (resolveAll = r));
    off = c.signal((msg) => {
      if (msg.member === 'PipeWireStreamAdded') {
        const st = streams.find((x) => x.path === msg.path);
        if (st) { st.node = msg.args[0]; if (streams.every((x) => x.node)) resolveAll(); }
      } else if (msg.member === 'Closed' && msg.path === rdPath) {
        s.closed = true;
        if (s.onClosed) s.onClosed();
      }
    });
    await c.call(RD, rdPath, RD + '.Session', 'Start');
    const ok = await Promise.race([allIn.then(() => true), new Promise((r) => setTimeout(() => r(false), opts.timeoutMs || 5000))]);
    if (!ok) throw new Error('Mutter gave no PipeWire stream for ' + streams.filter((x) => !x.node).map((x) => x.connector).join(', '));
    // The input: one-way calls (no answer is waited for: a move must not wait for the compositor).
    const send = (member, sig, args) => { if (!s.closed && !c.closed) c.call(RD, rdPath, RD + '.Session', member, sig, args, { noReply: true }).catch(() => {}); };
    const where = (px, py) => streams.find((x) => px >= x.x && py >= x.y && px < x.x + x.w && py < x.y + x.h)
      || streams.reduce((best, x) => { const d = Math.hypot(Math.max(x.x - px, 0, px - (x.x + x.w - 1)), Math.max(x.y - py, 0, py - (x.y + x.h - 1))); return !best || d < best.d ? { x, d } : best; }, null).x;
    Object.assign(s, {
      // A point of the layout: on the stream of the monitor it is on (the nearest one at the edge).
      move(px, py) { const st = where(px, py); send('NotifyPointerMotionAbsolute', 'sdd', [st.path, Math.min(Math.max(px - st.x, 0), st.w - 1), Math.min(Math.max(py - st.y, 0), st.h - 1)]); },
      button(b, down) { const code = BTN[b]; if (code) send('NotifyPointerButton', 'ib', [code, !!down]); },
      // steps: whole notches (positive: down / right), axis 0 vertical, 1 horizontal.
      wheel(axis, steps) { if (steps) send('NotifyPointerAxisDiscrete', 'ui', [axis, steps]); },
      key(evdev, down) { send('NotifyKeyboardKeycode', 'ub', [evdev, !!down]); },
      keysym(sym, down) { send('NotifyKeyboardKeysym', 'ub', [sym, !!down]); },
      async stop() {
        off();
        s.closed = true;
        await removeMatches(c, s.rules);
        await stopSession(c, rdPath).catch(() => {});
      },
    });
    return s;
  } catch (e) {
    // Any failure after CreateSession left Mutter's "screen is shared" sessions alive (and AddMatch rules on the
    // long-lived bus): tear them down before the error reaches the caller.
    try { off(); } catch {}
    await removeMatches(c, rules);
    if (rdPath) await stopSession(c, rdPath).catch(() => {});
    throw e;
  }
}
function stopSession(c, rdPath) { return c.call(RD, rdPath, RD + '.Session', 'Stop'); }

module.exports = { available, layout, start, BTN };
