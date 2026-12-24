// The lock screen of GNOME on Wayland, for a client far away.
//
// While GNOME's screen shield is up Mutter ends every remote desktop session and refuses new ones ("Session creation
// inhibited"), so the lock screen can neither be shown nor typed into from the client, as it can on X11 and through the
// assist service on Windows. But the session belongs to the person whose program this host is: logind lets its owner
// unlock it (`loginctl unlock-session`). That alone would make the access key enough to open a locked PC, so the client
// is asked for the password this person signs in to that PC with, this host has PAM check it, as a screen locker does
// (pamcheck.js, no root: pam_unix asks its own setuid helper), and only then lets the session be unlocked. Tried on
// GNOME 50 (Ubuntu 26.04): sessions are allowed again 0.2 s later.
//
// The password comes over the session's own channel (DTLS), never through the relay, goes to pamcheck.js through a pipe
// and is kept nowhere: not in a log, not in this module. Wrong ones are counted for the whole host, whoever sends them:
// after TRIES in a row it waits WAIT_MS, twice as long after each further wrong one, up to an hour.
//
// Shield and lock are two things: with the lock turned off, or before it closes, the shield is only a dark screen that a
// moved mouse lifts (wake()). Whether a password is due is logind's LockedHint, which GNOME Shell sets; what cannot be
// read counts as locked.
//
// Electron-free; everything outside in T, for release/test-waylock.js.
'use strict';
const path = require('path');
const fs = require('fs');

const SS = ['org.gnome.ScreenSaver', '/org/gnome/ScreenSaver', 'org.gnome.ScreenSaver'];
const TRIES = 5, WAIT_MS = 60e3, WAIT_MAX = 60 * 60e3, CHECK_MS = 30000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const T = {
  log: () => {},
  now: () => Date.now(),
  connect: () => require('./dbus').connect(),
  uid: () => (process.getuid ? process.getuid() : 0),
  // A system tool's output, or an error.
  run: (file, args) => new Promise((ok, no) => require('child_process').execFile(file, args, { timeout: 5000 }, (e, out) => (e ? no(e) : ok(String(out).trim())))),
  // A program started with the kernel's no-new-privileges flag gets no setuid helper: every password would be wrong.
  noNewPrivs: () => { try { return /^NoNewPrivs:\s*1/m.test(fs.readFileSync('/proc/self/status', 'utf8')); } catch { return false; } },
  // The PAM service whose rules check a password: the distribution's common ones (Debian, Ubuntu, openSUSE; Fedora, Arch).
  service: () => ['common-auth', 'system-auth', 'password-auth', 'login'].find((n) => ['/etc/pam.d/', '/usr/lib/pam.d/'].some((d) => fs.existsSync(d + n))) || '',
  // pamcheck.js as a process of its own (PAM's modules block, and call back): its answer { code } or { error }.
  check: (service, pw) => new Promise((ok) => {
    const { spawn } = require('child_process');
    const p = spawn(process.execPath, [path.join(__dirname, 'pamcheck.js')], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['pipe', 'pipe', 'ignore'] });
    let out = '';
    const timer = setTimeout(() => p.kill('SIGKILL'), CHECK_MS);
    p.stdout.on('data', (d) => { out += d; });
    p.on('error', (e) => { clearTimeout(timer); ok({ error: e.message }); });
    p.on('close', () => { clearTimeout(timer); try { ok(JSON.parse(out)); } catch { ok({ error: 'no answer from PAM' }); } });
    p.stdin.on('error', () => {});
    p.stdin.end(JSON.stringify({ service, pw }));
  }),
};

// ---- how the screen is ---------------------------------------------------------------------------------------
let busP = null;
function bus() {
  if (!busP) busP = Promise.resolve(T.connect()).catch((e) => { busP = null; throw e; });
  return busP.then((c) => { if (c.closed) { busP = null; return bus(); } return c; });
}
const shield = async () => !!(await (await bus()).call(...SS, 'GetActive'))[0];
// This person's graphical session. Not XDG_SESSION_ID: a host started at sign-in runs in the user's service manager.
async function sessionId() {
  const id = await T.run('loginctl', ['show-user', String(T.uid()), '-p', 'Display', '--value']);
  if (!/^[\w-]+$/.test(id)) throw new Error('no graphical session of this user');
  return id;
}
// { active: the shield is up (no remote desktop session is possible), locked: a password is due }
async function state() {
  let active;
  try { active = await shield(); } catch { return { active: false, locked: false }; } // no GNOME Shell to ask: nothing known to be locked
  if (!active) return { active: false, locked: false };
  let hint = '';
  try { hint = await T.run('loginctl', ['show-session', await sessionId(), '-p', 'LockedHint', '--value']); } catch {}
  return { active: true, locked: hint !== 'no' };
}
// The dark screen without a lock, lifted as a moved mouse would.
async function wake() {
  if ((await state()).locked) return false;
  await (await bus()).call(...SS, 'SetActive', 'b', [false]);
  return gone();
}
async function gone(ms = 5000) {
  for (const end = T.now() + ms; T.now() < end; await sleep(100)) if (!(await shield().catch(() => true))) return true;
  return false;
}

// fn(locked, active) at every change of the shield, for as long as the host runs (a bus that went away is asked again).
// Said once GNOME has settled whether a password is due: it locks a moment after the shield came up.
function watch(fn) {
  let last = null, on = true, seq = 0;
  const say = async () => {
    const my = ++seq;
    let s = await state();
    for (let i = 0; s.active && !s.locked && i < 10; i++) { await sleep(150); if (my !== seq) return; s = await state(); }
    const k = s.active ? (s.locked ? 'locked' : 'dark') : '';
    if (my !== seq || !on || k === last) return;
    const first = last === null;
    last = k;
    if (!first || k) fn(s.locked, s.active);
  };
  (async () => {
    while (on) {
      try {
        const c = await bus();
        await c.call('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'AddMatch', 's', [`type='signal',interface='${SS[2]}',member='ActiveChanged'`]);
        const off = c.signal((m) => { if (m.member === 'ActiveChanged' && m.interface === SS[2]) say(); });
        await say();
        while (on && !c.closed) await sleep(1000);
        off();
      } catch (e) { T.log('the lock screen cannot be watched: ' + e.message); }
      if (on) await sleep(5000);
    }
  })();
  return () => { on = false; };
}

// ---- the password ----------------------------------------------------------------------------------------------
const PAM_WRONG = new Set([7, 10, 11]); // PAM_AUTH_ERR, PAM_USER_UNKNOWN, PAM_MAXTRIES
let wrong = 0, until = 0, busy = false;
const waitSecs = () => Math.max(0, Math.ceil((until - T.now()) / 1000));

// unlock(password) -> { ok: true } or { ok: false, why, wait?, left? }: 'wrong' (left: tries before a wait), 'wait' (wait: s),
// 'busy', 'empty', 'nopam' (no way to check a password on this PC; detail), 'stuck' (accepted, but the lock stayed).
async function unlock(pw) {
  if (busy) return { ok: false, why: 'busy' };
  busy = true;
  try {
    const s = await state();
    if (!s.active) return { ok: true, how: 'open' };
    if (!s.locked) return (await wake()) ? { ok: true, how: 'dark' } : { ok: false, why: 'stuck' };
    if (waitSecs()) return { ok: false, why: 'wait', wait: waitSecs() };
    if (typeof pw !== 'string' || !pw || pw.length > 512 || pw.includes('\0')) return { ok: false, why: 'empty' };
    if (T.noNewPrivs()) return { ok: false, why: 'nopam', detail: 'no-new-privileges' };
    const service = T.service();
    if (!service) return { ok: false, why: 'nopam', detail: 'no PAM service' };
    const r = await T.check(service, pw);
    if (r.code !== 0) {
      if (!PAM_WRONG.has(r.code)) return { ok: false, why: 'nopam', detail: r.error || `PAM ${r.code}` };
      wrong++;
      if (wrong >= TRIES) { until = T.now() + Math.min(WAIT_MAX, WAIT_MS * 2 ** (wrong - TRIES)); return { ok: false, why: 'wait', wait: waitSecs(), wrong: true }; }
      return { ok: false, why: 'wrong', left: TRIES - wrong };
    }
    wrong = 0; until = 0;
    await T.run('loginctl', ['unlock-session', await sessionId()]);
    return (await gone()) ? { ok: true, how: 'password' } : { ok: false, why: 'stuck' };
  } catch (e) { return { ok: false, why: 'nopam', detail: e.message.split('\n')[0] }; } finally { busy = false; }
}

module.exports = { state, wake, watch, unlock, T, reset: () => { wrong = 0; until = 0; busy = false; busP = null; } };
