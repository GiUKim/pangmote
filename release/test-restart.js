// The host PC restarted from the client (host/restart.js) in plain Node: the flags InitiateShutdownW gets, what each
// Win32 error tells the client, what the person is told before (plan), and the pass that lets the page that asked come
// back without 허용 once after the restart. T.initiate stands in for the Win32 call: nothing here restarts a PC.
//   node release/test-restart.js
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const R = require('../host/restart');

let failed = 0, passed = 0;
const ok = (name, cond, extra) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  (' + extra + ')' : ''}`); if (cond) passed++; else failed++; };
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pangmote-restart-test-'));
const file = path.join(dir, 'restart-pass.json');
const PK = 'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE' + 'A'.repeat(88); // the shape of a page's key (SPKI, base64)

try {
  const { F } = R;
  ok('the flags: a restart that signs the person in by itself (ARSO) and starts registered programs again',
    R.flagsFor(false) === (F.RESTART | F.RESTARTAPPS | F.ARSO) && R.flagsFor(false) === 0x2084);
  ok('with force: programs and other users\' sessions are closed without asking',
    R.flagsFor(true) === (F.RESTART | F.RESTARTAPPS | F.ARSO | F.FORCE_SELF | F.FORCE_OTHERS) && R.flagsFor(true) === 0x2087);
  ok('a planned restart, as Windows Update\'s', (R.REASON & 0x80000000) !== 0);
  ok('Win32 errors read for the client', R.whyOf(0) === '' && R.whyOf(1191) === 'others' && R.whyOf(1115) === 'already' && R.whyOf(1190) === 'already'
    && R.whyOf(5) === 'denied' && R.whyOf(1314) === 'denied' && R.whyOf(87) === 'failed' && R.whyOf(-1) === 'failed');

  // plan(): what the person is told before.
  const win = (o) => R.plan({ platform: 'win32', arso: 'on', autostart: true, assist: { state: 'running', current: true }, route: 'key', ...o });
  ok('not Windows: cannot (the client does not offer it)', R.plan({ platform: 'linux' }).can === false && R.plan({ platform: 'darwin' }).can === false);
  const good = win({});
  ok('everything in place: comes back signed in, the host starts, the lock screen can be unlocked',
    good.can && good.arso === 'on' && good.autostart === 'on' && good.unlock === 'on' && good.code === false, JSON.stringify(good));
  ok('Windows does not sign in by itself: said so (user, policy, managed, unknown)',
    win({ arso: 'user' }).arso === 'user' && win({ arso: 'policy' }).arso === 'policy' && win({ arso: 'managed' }).arso === 'managed' && win({ arso: '' }).arso === '' && win({ arso: undefined }).arso === '');
  ok('the host does not start at sign-in: off (the setting), none (not the installed app)',
    win({ autostart: false }).autostart === 'off' && win({ autostart: null }).autostart === 'none' && win({ autostart: undefined }).autostart === 'none');
  ok('the lock screen helper: none, stopped, another version',
    win({ assist: null }).unlock === 'none' && win({ assist: { state: 'none' } }).unlock === 'none'
    && win({ assist: { state: 'stopped', current: true } }).unlock === 'stopped' && win({ assist: { state: 'running', current: false } }).unlock === 'old');
  ok('a one-time code: this window cannot come back on it', win({ route: 'code' }).code === true && win({ route: 'device' }).code === false && win({ route: 'qr' }).code === false);

  // start(): the call, the pass written before it and taken away when it failed.
  R.T.calls.length = 0;
  let seen = null;
  R.T.initiate = (flags) => { seen = { flags, pass: fs.existsSync(file) }; return 0; };
  const now = Date.now();
  let r = R.start({ force: true, pass: { file, pk: PK, now } });
  ok('restarted: ok, the forced flags, the pass already written when the call is made',
    r.ok && r.why === '' && r.code === 0 && seen.flags === 0x2087 && seen.pass && R.T.calls.length === 1 && R.T.calls[0].flags === 0x2087, JSON.stringify(r));
  const kept = JSON.parse(fs.readFileSync(file, 'utf8'));
  ok('the pass holds the page\'s key and 15 minutes', kept.pk === PK && kept.until === now + R.PASS_MS && R.PASS_MS === 15 * 60 * 1000);
  ok('read once after the restart, then gone', R.passTake(file, now + 60000) === PK && !fs.existsSync(file) && R.passTake(file, now + 60000) === '');

  R.T.initiate = (flags) => { seen = { flags }; return 1191; };
  r = R.start({ force: false, pass: { file, pk: PK, now } });
  ok('refused (another user signed in): not ok, others, the pass taken away again',
    !r.ok && r.why === 'others' && r.code === 1191 && seen.flags === 0x2084 && !fs.existsSync(file), JSON.stringify(r));
  R.T.initiate = () => { throw new Error('boom'); };
  r = R.start({ force: true, pass: { file, pk: PK, now } });
  ok('a call that throws: failed, no pass left', !r.ok && r.why === 'failed' && r.code === -1 && !fs.existsSync(file));

  R.T.initiate = () => 0;
  R.start({ force: true, pass: { file, pk: '', now } });
  ok('a page without its own key: no pass written', !fs.existsSync(file));
  R.start({ force: true, pass: { file, pk: 'x'.repeat(201), now } });
  ok('a key too long to be a page\'s: no pass written', !fs.existsSync(file));
  r = R.start({ force: true });
  ok('no pass asked for: restarted all the same', r.ok && !fs.existsSync(file));

  // passTake(): only a good pass lets anyone in.
  const put = (o) => fs.writeFileSync(file, typeof o === 'string' ? o : JSON.stringify(o));
  put({ pk: PK, until: now - 1 });
  ok('an expired pass: nothing, and gone', R.passTake(file, now) === '' && !fs.existsSync(file));
  put({ pk: PK, until: now + R.PASS_MS + 60000 });
  ok('a pass for longer than 15 minutes (not ours): nothing', R.passTake(file, now) === '' && !fs.existsSync(file));
  put('not json');
  ok('a broken file: nothing, and gone', R.passTake(file, now) === '' && !fs.existsSync(file));
  put({ pk: 42, until: now + 1000 });
  ok('a key that is no text: nothing', R.passTake(file, now) === '');
  ok('no file: nothing', R.passTake(path.join(dir, 'none.json'), now) === '');

  // Without a stand-in, a system that is not Windows answers "not here" and nothing is called.
  if (process.platform !== 'win32') {
    R.T.initiate = null;
    r = R.start({ force: true, pass: { file, pk: PK, now } });
    ok('not Windows: os, and no pass left', !r.ok && r.why === 'os' && r.code === 50 && !fs.existsSync(file));
  }
} finally {
  R.T.initiate = null;
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
}
console.log(failed ? `\n${failed} FAILED, ${passed} passed` : `\nALL PASS (${passed})`);
process.exit(failed ? 1 : 0);
