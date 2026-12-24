// The lock screen of GNOME on Wayland (host/waylock.js) in plain Node with stand-ins for the session bus, logind and PAM:
// what counts as locked, what a client's password does, how often it may be tried, that the password is written nowhere,
// and what the watch says. With --real=<password file> on a Linux PC it also asks PAM for real (never prints the password).
//   node release/test-waylock.js
'use strict';
const fs = require('fs');
const path = require('path');
const W = require('../host/waylock');

let failed = 0, passed = 0;
const ok = (name, cond, extra) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  (' + extra + ')' : ''}`); if (cond) passed++; else failed++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const j = JSON.stringify;

// ---- a GNOME of our own: the shield, the lock, and who may lift it -------------------------------------------------
const g = { shield: false, hint: 'no', ran: [], set: [], subs: new Set(), checked: [], pam: 7, busUp: true, sticky: false, now: 1e6 };
const tell = (on) => { g.shield = on; for (const f of g.subs) f({ interface: 'org.gnome.ScreenSaver', member: 'ActiveChanged', args: [on] }); };
const conn = () => ({
  closed: false,
  call: async (dest, p, iface, member, sig, args) => {
    if (member === 'GetActive') { if (!g.busUp) throw new Error('no such name'); return [g.shield]; }
    if (member === 'SetActive') { g.set.push(args[0]); if (g.hint === 'no') tell(args[0]); return []; }
    if (member === 'AddMatch') return [];
    throw new Error('unexpected ' + member);
  },
  signal: (f) => { g.subs.add(f); return () => g.subs.delete(f); },
});
const logged = [];
Object.assign(W.T, {
  log: (s) => logged.push(s),
  now: () => g.now,
  connect: () => conn(),
  uid: () => 1000,
  run: async (file, args) => {
    g.ran.push([file, ...args].join(' '));
    if (args[0] === 'show-user') return g.session === undefined ? '4' : g.session;
    if (args[0] === 'show-session') { if (g.hint === 'error') throw new Error('no'); return g.hint; }
    if (args[0] === 'unlock-session') { if (!g.sticky) { g.hint = 'no'; tell(false); } return ''; }
    throw new Error('unexpected ' + args[0]);
  },
  noNewPrivs: () => !!g.nnp,
  service: () => (g.service === undefined ? 'common-auth' : g.service),
  check: async (service, pw) => { g.checked.push([service, pw]); return g.pam === 'error' ? { error: 'no libpam' } : { code: pw === 'right-one' ? 0 : g.pam }; },
});
const lock = () => { g.hint = 'yes'; tell(true); g.ran.length = 0; g.checked.length = 0; };
const unlocks = () => g.ran.filter((r) => r.includes('unlock-session'));

(async () => {
  // The clock stands still for gone(): moved along with the real one while it waits.
  const tick = setInterval(() => { g.now += 100; }, 20);

  ok('no shield: not locked, and nothing is asked or run for a password', j(await W.state()) === j({ active: false, locked: false }) && j(await W.unlock('x')) === j({ ok: true, how: 'open' }) && !g.checked.length && !unlocks().length);

  lock();
  ok('the shield with a password due counts as locked; the session asked about is the one logind has on the display', j(await W.state()) === j({ active: true, locked: true }) && g.ran.includes('loginctl show-user 1000 -p Display --value') && g.ran.includes('loginctl show-session 4 -p LockedHint --value'));
  g.hint = 'error';
  ok('a lock state that cannot be read counts as locked', (await W.state()).locked === true);
  g.hint = '';
  ok('so does one that says nothing', (await W.state()).locked === true);
  g.hint = 'yes';
  ok('a locked screen is not lifted by wake()', (await W.wake()) === false && g.shield && !g.set.length);

  // ---- the password ----
  const r1 = await W.unlock('wrong-one');
  ok('a wrong password: refused, nothing unlocked, the tries left told', j(r1) === j({ ok: false, why: 'wrong', left: 4 }) && !unlocks().length && g.shield, j(r1));
  ok('an empty one, one with a NUL or an endless one is not even checked', (await W.unlock('')).why === 'empty' && (await W.unlock('a\0b')).why === 'empty' && (await W.unlock('x'.repeat(600))).why === 'empty' && (await W.unlock(undefined)).why === 'empty' && (await W.unlock({})).why === 'empty' && g.checked.length === 1);
  const r2 = await W.unlock('right-one');
  ok('the right one: checked by PAM first, then this session unlocked, and nothing else', r2.ok && r2.how === 'password' && j(unlocks()) === j(['loginctl unlock-session 4']) && !g.shield && g.checked[1][0] === 'common-auth', j([r2, unlocks()]));

  // ---- how often ----
  lock();
  const seq = [];
  for (let i = 0; i < 5; i++) seq.push(await W.unlock('wrong-one'));
  ok('the right one had started the count again; five wrong ones in a row and it waits a minute', j(seq.map((r) => r.why)) === j(['wrong', 'wrong', 'wrong', 'wrong', 'wait']) && seq[4].wait > 55 && seq[4].wait <= 60, j(seq));
  const n = g.checked.length, during = await W.unlock('right-one');
  ok('while it waits even the right password is not looked at', during.why === 'wait' && g.checked.length === n && !unlocks().length, j(during));
  const waits = [];
  for (let i = 0; i < 8; i++) { g.now += 3700e3; waits.push((await W.unlock('wrong-one')).wait); }
  ok('each further wrong one doubles the wait, an hour at most', waits[0] > 115 && waits[0] <= 120 && waits[1] > 235 && waits[1] <= 240 && waits[7] > 3590 && waits[7] <= 3600, j(waits));
  g.now += 3700e3;
  ok('after the wait the right one unlocks', (await W.unlock('right-one')).ok && !g.shield);

  // ---- two at once ----
  lock();
  const both = await Promise.all([W.unlock('wrong-one'), W.unlock('wrong-one')]);
  ok('one check at a time: a second try meanwhile is told so and not counted', both.map((r) => r.why).sort().join() === 'busy,wrong' && both.find((r) => r.why === 'wrong').left === 4, j(both));

  // ---- where a password cannot be checked: said, not counted, nothing unlocked ----
  W.reset(); lock();
  g.pam = 'error'; const e1 = await W.unlock('right-1');
  g.pam = 9; const e2 = await W.unlock('right-1'); // PAM_AUTHINFO_UNAVAIL
  g.pam = 7; g.nnp = true; const e3 = await W.unlock('right-one'); g.nnp = false;
  g.service = ''; const e4 = await W.unlock('right-one'); g.service = undefined;
  ok('no PAM, PAM without an answer, a program that may start no helper, no PAM service: told apart from a wrong password', [e1, e2, e3, e4].every((r) => r.why === 'nopam' && r.detail) && !unlocks().length && (await W.unlock('wrong-one')).left === 4, j([e1, e2, e3, e4]));
  g.session = ''; const e5 = await W.unlock('right-one'); g.session = undefined;
  ok('no graphical session of this user: nothing is unlocked', !e5.ok && !unlocks().length && g.shield, j(e5));
  W.reset(); g.sticky = true; const e6 = await W.unlock('right-one'); g.sticky = false;
  ok('a lock that stays although it was accepted is said', e6.why === 'stuck', j(e6));

  // ---- the dark screen without a lock ----
  g.hint = 'no'; tell(true); g.set.length = 0; g.checked.length = 0;
  ok('a dark screen without a lock is lifted without a password', j(await W.unlock('')) === j({ ok: true, how: 'dark' }) && !g.shield && j(g.set) === j([false]) && !g.checked.length);

  // ---- the watch ----
  const said = [];
  const stop = W.watch((locked, active) => said.push(locked ? 'locked' : active ? 'dark' : 'open'));
  await sleep(150);
  ok('nothing is said while nothing is locked', said.length === 0, j(said));
  // GNOME raises the shield a moment before it says that a password is due.
  g.hint = 'no'; tell(true); setTimeout(() => { g.hint = 'yes'; }, 250);
  await sleep(900);
  ok('a lock is said once, after GNOME settled that a password is due', j(said) === j(['locked']), j(said));
  g.hint = 'no'; tell(false); await sleep(200);
  g.hint = 'no'; tell(true); await sleep(2200);
  ok('its end, and a dark screen that never locks, each as what it is', j(said) === j(['locked', 'open', 'dark']), j(said));
  stop(); tell(false); g.hint = 'no';
  g.busUp = false;
  ok('no GNOME Shell to ask: nothing is taken for locked', j(await W.state()) === j({ active: false, locked: false }));
  g.busUp = true;

  // ---- the password goes nowhere else ----
  const said2 = j([logged, g.ran, seq, both, r1, r2]);
  ok('no password in a log line, a command line or an answer', !/right-one|wrong-one/.test(said2));
  const src = ['waylock.js', 'pamcheck.js'].map((f) => fs.readFileSync(path.join(__dirname, '../host', f), 'utf8')).join('\n');
  ok('the check gets it through its input, not its arguments or environment', /stdin\.end\(JSON\.stringify\(\{ service, pw \}\)\)/.test(src) && !/argv[^\n]*pw|env[^\n]*\bpw\b/.test(src));
  clearInterval(tick);

  const real = (process.argv.find((a) => a.startsWith('--real=')) || '').slice(7);
  if (real && process.platform === 'linux') {
    const { spawnSync } = require('child_process');
    const ask = (pw, service = 'common-auth') => { const r = spawnSync(process.execPath, [path.join(__dirname, '../host/pamcheck.js')], { input: JSON.stringify({ service, pw }), encoding: 'utf8', timeout: 30000 }); try { return JSON.parse(r.stdout); } catch { return { error: 'no answer' }; } };
    const pw = fs.readFileSync(real, 'utf8').trim();
    const a = ask(pw), b = ask(pw + 'x'), c = ask(pw, '../../etc/passwd');
    ok('PAM on this PC: the right password 0, another one 7, a service name that is none not asked', a.code === 0 && b.code === 7 && c.error, j([a, b, c]));
  }
  console.log(failed ? `\n${failed} FAILED, ${passed} passed` : `\nALL PASS (${passed})`);
  process.exit(failed ? 1 : 0);
})();
