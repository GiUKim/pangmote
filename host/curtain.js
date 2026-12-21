// The privacy screen (프라이버시 보호; the user's wish, 2026-12-21): while a client controls this PC it may cover every
// monitor here with black, as if they were off, and still see the desktop itself. Windows only for now (10 2004 and later):
// curtain-win.js, a small process of its own, puts a black window over each monitor that Windows leaves out of every
// capture (WDA_EXCLUDEFROMCAPTURE), click-through, topmost, and lifts it at the first real mouse move or key press at
// this PC (raw input from a device; what the host injects has none). Linux waits for a test on real screens (gamma).
//
// The rules (agreed with the user the same day):
//   - Only a session on the access key or a device token: never a one-time code's (a helper must not hide what they do)
//     nor a phone's QR pairing.
//   - Only when the person allowed it at this PC (config `curtainAllow`, off by default; main.js refuses to turn it on
//     during a remote session and for a moment after).
//   - Anyone at this PC lifts it with the mouse or the keyboard, as a screen saver.
//   - It ends with its session: at once when the client closed it or the host ended it; after `GRACE_MS` when the
//     connection was lost (the same client coming back keeps it), at once when someone else's session begins.
//   - Every change goes into the access log (main.js).
//
// This module decides; main.js wires it to the helper process (T.spawn), the monitors (T.rects), the system cursors
// (T.cursors: hidden while on, else the pointer would move over the black) and the logs (onChange). Electron-free:
// release/test-curtain.js runs it under plain Node with stand-ins.
'use strict';
const os = require('os');

const GRACE_MS = 60e3;     // a lost connection: the same client usually comes back within this
const BEAT_MS = 2000;      // main -> helper while on; the helper lifts the curtain after 10 s without one
const SHOW_WAIT_MS = 6000; // the helper's answer to 'on'
const IDLE_MS = 120e3;     // the helper ends this long after the curtain went
const VIAS = new Set(['key', 'device']);
const MIN_BUILD = 19041;   // Windows 10 2004: WDA_EXCLUDEFROMCAPTURE

const T = {
  platform: process.platform,
  release: () => os.release(),
  setTimeout: (f, ms) => setTimeout(f, ms),
  clearTimeout: (t) => clearTimeout(t),
  setInterval: (f, ms) => setInterval(f, ms),
  clearInterval: (t) => clearInterval(t),
  spawn: null,             // () => { send(o), onMessage(fn), onExit(fn), kill() }: the helper (main.js)
  rects: () => [],         // the monitors, physical pixels: [{ x, y, width, height }]
  cursors: () => {},       // (hide: boolean)
  allowed: () => false,    // the person here allowed it (config curtainAllow)
  live: () => false,       // a session is on
  log: (s) => console.log('[host] privacy screen: ' + s),
};

// Whether this PC can have it at all: '' = yes, else why not.
function unsupported() {
  if (T.platform !== 'win32') return 'os';
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(String(T.release() || ''));
  if (!m || Number(m[1]) < 10 || Number(m[3]) < MIN_BUILD) return 'old';
  return '';
}

const st = {
  on: false,          // the windows are up (or coming up)
  shown: false,       // the helper said they are up (and the change was told: an end is told only after it)
  who: null,          // the session that turned it on: { owner, via, dev, name, relay }
  grace: null,        // timer: its session is gone, waiting for it to come back
  beat: null,         // timer: heartbeat to the helper
  idle: null,         // timer: the helper ends
  helper: null,
  waiting: null,      // { resolve, timer } while the helper puts the windows up
  report: null,       // the helper's last word that they are up: { n, aff, placed } (--curtain-check reads it)
  listeners: [],
};
const emit = (o) => { for (const f of st.listeners) try { f(o); } catch (e) { console.error('curtain listener', e); } };

function helper() {
  if (st.helper) return st.helper;
  if (!T.spawn) return null;
  let h;
  try { h = T.spawn(); } catch (e) { T.log('the helper did not start: ' + e.message); return null; }
  st.helper = h;
  h.onMessage((m) => fromHelper(h, m));
  h.onExit((code) => {
    if (st.helper !== h) return;
    st.helper = null;
    if (st.waiting) settle({ ok: false, on: false, why: 'failed' });
    if (st.on) lift('helper', `the helper ended (${code})`);
  });
  return h;
}
function settle(r) {
  const w = st.waiting;
  if (!w) return;
  st.waiting = null;
  T.clearTimeout(w.timer);
  w.resolve(r);
}
function fromHelper(h, m) {
  if (st.helper !== h || !m || typeof m !== 'object') return;
  if (m.e === 'shown') {
    if (!st.on) { h.send({ c: 'off' }); return; } // turned off meanwhile
    T.log(`on: ${m.n} monitor(s) covered`);
    st.report = { n: m.n, aff: m.aff, placed: m.placed };
    if (!st.shown) { st.shown = true; emit({ on: true, why: '', who: st.who }); }
    settle({ ok: true, on: true, why: '' });
  } else if (m.e === 'fail') {
    T.log('the windows could not be put up: ' + String(m.why || '?'));
    if (!st.on) return;
    const who = st.who, told = st.shown;
    st.on = st.shown = false;
    st.who = null;
    stopBeat();
    T.cursors(false);
    settle({ ok: false, on: false, why: 'failed' });
    if (told) emit({ on: false, why: 'failed', who });
    idleLater();
  } else if (m.e === 'local') {
    if (st.on) lift('local', `lifted by ${m.kind === 'key' ? 'a key' : m.kind === 'touch' ? 'a touch' : 'the mouse'} at this PC${m.said ? ' (' + String(m.said).slice(0, 80) + ')' : ''}`);
  } else if (m.e === 'hidden' && m.why === 'beat') {
    if (st.on) lift('stall', 'lifted by the helper: this process did not answer for 10 s');
  }
}
function stopBeat() { T.clearInterval(st.beat); st.beat = null; }
function idleLater() {
  T.clearTimeout(st.idle);
  st.idle = T.setTimeout(() => { st.idle = null; if (!st.on && st.helper) { const h = st.helper; st.helper = null; try { h.kill(); } catch {} } }, IDLE_MS);
}

// Takes the windows down. why: 'remote' (the client), 'local' (input at this PC), 'end' (its session ended), 'other'
// (someone else's session began), 'setting' (not allowed any more), 'gone' (the host page went away), 'helper', 'stall'.
function lift(why, note) {
  if (!st.on) return false;
  const who = st.who, told = st.shown;
  st.on = st.shown = false;
  st.who = null;
  T.clearTimeout(st.grace); st.grace = null;
  stopBeat();
  if (st.helper) try { st.helper.send({ c: 'off' }); } catch {}
  T.cursors(false);
  settle({ ok: false, on: false, why });
  T.log('off: ' + (note || why));
  if (told) emit({ on: false, why, who });
  idleLater();
  return true;
}

// The client asks. who: { owner ('dev:<id>' or 'pk:<page key>'), via (the route's kind), dev, name, relay }.
function set(on, who) {
  who = who || {};
  if (!on) return Promise.resolve(lift('remote') ? { ok: true, on: false, why: 'remote' } : { ok: true, on: false, why: '' });
  const no = unsupported() || (!VIAS.has(who.via) ? 'via' : !T.allowed() ? 'denied' : !T.live() ? 'nosession' : !who.owner ? 'via' : '');
  if (no) return Promise.resolve({ ok: false, on: st.on, why: no });
  if (st.on) {
    if (st.who && st.who.owner === who.owner) return Promise.resolve({ ok: true, on: true, why: '' });
    lift('other');
  }
  const h = helper();
  if (!h) return Promise.resolve({ ok: false, on: false, why: 'failed' });
  const rects = T.rects();
  if (!rects.length) return Promise.resolve({ ok: false, on: false, why: 'failed' });
  st.on = true;
  st.shown = false;
  st.who = { owner: String(who.owner), via: who.via, dev: who.dev, name: who.name, relay: who.relay };
  T.clearTimeout(st.idle); st.idle = null;
  T.cursors(true);
  const p = new Promise((resolve) => { st.waiting = { resolve, timer: T.setTimeout(() => { if (st.on) lift('failed', 'the helper did not answer'); settle({ ok: false, on: false, why: 'failed' }); }, SHOW_WAIT_MS) }; });
  h.send({ c: 'on', rects: rects.map((r) => [r.x, r.y, r.width, r.height]) });
  stopBeat();
  st.beat = T.setInterval(() => { if (st.helper) try { st.helper.send({ c: 'beat' }); } catch {} }, BEAT_MS);
  return p;
}

// A session begins (its hello was taken): the curtain stays only for the session that turned it on, coming back.
function session(who) {
  if (!st.on) return;
  who = who || {};
  if (st.who && who.owner && who.owner === st.who.owner && VIAS.has(who.via)) {
    if (st.grace) { T.clearTimeout(st.grace); st.grace = null; T.log('its client came back'); }
    return;
  }
  lift('other', 'another session began');
}
// Its session ended: deliberately (the client closed it, the host ended it) -> at once; lost -> after GRACE_MS.
function ended(who, deliberate) {
  if (!st.on || st.grace) return;
  who = who || {};
  if (deliberate || !st.who || who.owner !== st.who.owner) { lift('end', 'its session ended'); return; }
  T.log(`its session was lost: kept for ${GRACE_MS / 1000} s for the client to come back`);
  st.grace = T.setTimeout(() => { st.grace = null; lift('end', 'its client did not come back'); }, GRACE_MS);
}
// The monitors changed: the windows are put up again on the new ones.
function displays() {
  if (!st.on || !st.helper) return;
  const rects = T.rects();
  if (rects.length) st.helper.send({ c: 'on', rects: rects.map((r) => [r.x, r.y, r.width, r.height]) });
}
// The helper ends with this process (its stdin closes); main calls this on quit too.
function stop() {
  lift('gone');
  T.clearTimeout(st.idle); st.idle = null;
  const h = st.helper;
  st.helper = null;
  if (h) try { h.kill(); } catch {}
}

// A stand-in for the helper (isolated runs, release/test-curtain.js): it answers as the real one would and records what
// it was told; local(kind), fail(why), exit(code) act out the helper's side.
function standIn(calls) {
  let onMsg = () => {}, onExit = () => {}, up = false, alive = true;
  const h = {
    calls: calls || [],
    send(o) {
      if (!alive) return;
      h.calls.push(o);
      if (o.c === 'on') { up = true; setImmediate(() => alive && onMsg({ e: 'shown', n: o.rects.length, aff: o.rects.map(() => 0x11) })); }
      if (o.c === 'off' && up) { up = false; setImmediate(() => alive && onMsg({ e: 'hidden', why: 'off' })); }
    },
    onMessage(fn) { onMsg = fn; },
    onExit(fn) { onExit = fn; },
    kill() { if (alive) { alive = false; up = false; h.calls.push({ c: 'kill' }); setImmediate(() => onExit(null)); } },
    local(kind) { if (alive && up) { up = false; onMsg({ e: 'local', kind: kind || 'mouse' }); } },
    fail(why) { if (alive) { up = false; onMsg({ e: 'fail', why: why || 'test' }); } },
    say(m) { if (alive) onMsg(m); },
    exit(code) { if (alive) { alive = false; up = false; onExit(code == null ? 1 : code); } },
    up: () => up,
  };
  return h;
}

module.exports = {
  standIn,
  T, GRACE_MS, BEAT_MS, SHOW_WAIT_MS, IDLE_MS, MIN_BUILD, VIAS,
  unsupported, set, session, ended, displays, lift, stop,
  isOn: () => st.on,
  state: () => ({ on: st.on, owner: st.who ? st.who.owner : '', grace: !!st.grace, helper: !!st.helper, report: st.report }),
  onChange: (fn) => { st.listeners.push(fn); },
};
