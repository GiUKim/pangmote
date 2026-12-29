// The host updated from the client (host/hostupdate.js) in plain Node, with a stand-in for the shell's updater: which
// version is offered to whom, and how it is installed and started again. Nothing is fetched or installed.
//   node release/test-hostupdate.js
'use strict';
const U = require('../host/hostupdate');

let failed = 0, passed = 0;
const ok = (name, cond, extra) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  (' + extra + ')' : ''}`); if (cond) passed++; else failed++; };

ok('versions compared by their numbers', U.older('0.9.9', '0.10.0') && U.older('0.24.0', '1.0.0') && !U.older('0.24.0', '0.24.0') && !U.older('0.25.0', '0.24.9'));
ok('what is no version is never older', !U.older('', '1.0.0') && !U.older('1.0.0', 'x') && !U.older('1.0', '1.1') && !U.older(undefined, '1.0.0') && !U.older('0.24.0-trial', '1.0.0'));

const avail = (state, a) => ({ state, available: { version: '0.25.0', kind: 'bundle', required: false, ...a } });
const offer = (o) => U.offer({ version: '0.24.0', status: avail('available'), newer: '', via: 'device', confirmNew: false, paired: false, ...o });
const is = (r, to, st, ask = false) => r.v === '0.24.0' && r.to === to && r.st === st && r.ask === ask;
ok('an update on offer is told to a registered device and to a client on the key', is(offer({}), '0.25.0', 'offer') && is(offer({ via: 'key' }), '0.25.0', 'offer'));
ok('not to a one-time code or a QR pairing (they end with the host), only the version', is(offer({ via: 'code' }), '', '') && is(offer({ via: 'qr' }), '', '') && is(offer({ via: undefined }), '', ''));
ok('nothing on offer: no updater (a source folder), up to date, one that needs a new package, one that is not newer',
  is(offer({ status: null }), '', '') && is(offer({ status: { state: 'idle', available: null } }), '', '') && is(offer({ status: avail('available', { kind: 'package' }) }), '', '')
  && is(offer({ status: avail('available', { version: '0.24.0' }) }), '', '') && is(offer({ status: avail('available', { version: '0.23.0' }) }), '', ''));
ok('asked again meanwhile, it stays on offer; being installed, it is under way', is(offer({ status: avail('checking') }), '0.25.0', 'offer') && is(offer({ status: avail('downloading') }), '0.25.0', 'busy') && is(offer({ status: avail('ready') }), '0.25.0', 'busy'));
ok('a required one, which waits for the session to end, can be started at any time', is(offer({ status: avail('downloading', { required: true }) }), '0.25.0', 'offer') && is(offer({ status: avail('ready', { required: true }) }), '0.25.0', 'offer'));
ok('one the client app of this PC installed already is offered as well', is(offer({ status: null, newer: '0.26.0' }), '0.26.0', 'offer') && is(offer({ status: null, newer: '0.24.0' }), '', ''));
ok('a client that comes back on the key is asked at the PC again when new devices are confirmed: it is warned',
  is(offer({ via: 'key', confirmNew: true }), '0.25.0', 'offer', true) && is(offer({ via: 'key', confirmNew: true, paired: true }), '0.25.0', 'offer') && is(offer({ via: 'device', confirmNew: true }), '0.25.0', 'offer')
  && is(offer({ via: 'key', confirmNew: true, status: null }), '', ''));

// An updater as app/updater.js behaves: install() of an ordinary update resolves once the restart has begun; of a required
// one only when the session is over (here: never).
function updater(status, { fails = false } = {}) {
  const fns = new Set(), log = [];
  let s = status;
  const set = (p) => { s = { ...s, ...p }; for (const f of fns) f(s); };
  return {
    log, listeners: fns, status: () => s, onChange(f) { fns.add(f); return () => fns.delete(f); },
    async check() { log.push('check'); set({ state: 'available' }); return s; },
    install() {
      log.push('install');
      if (s.state !== 'available' && s.state !== 'downloading') return Promise.reject(new Error('no update to install'));
      return (async () => {
        set({ state: 'downloading' });
        await new Promise((r) => setTimeout(r, 5));
        if (fails) { set({ state: 'available' }); throw new Error('HTTP 503'); }
        set({ state: 'ready' });
        if (s.available.required) await new Promise(() => {});
        log.push('restart by the shell');
      })();
    },
  };
}
const within = (p) => Promise.race([p.then(() => 'done', (e) => 'error: ' + e.message), new Promise((r) => setTimeout(() => r('hangs'), 500))]);
(async () => {
  const run = async (u, newer) => { let n = 0; const r = await within(U.run({ update: u, newer, restart: () => { n++; } })); return { r, n, log: u ? u.log.join(', ') : '' }; };
  const a = await run(updater(avail('available')));
  ok('an ordinary one: installed, and the shell starts the host again', a.r === 'done' && a.n === 0 && a.log === 'install, restart by the shell', JSON.stringify(a));
  const u = updater(avail('available', { required: true })), b = await run(u);
  ok('a required one: installed, and started at once though the session goes on', b.r === 'done' && b.n === 1 && b.log === 'install' && u.listeners.size === 0, JSON.stringify(b));
  const c = await run(updater(avail('ready', { required: true })));
  ok('one installed already: only started', c.r === 'done' && c.n === 1 && c.log === '', JSON.stringify(c));
  const d = await run(null, '0.26.0');
  ok('one the client app installed: only started', d.r === 'done' && d.n === 1);
  const e = await run(updater(avail('checking')));
  ok('while the feed is asked: waited for, then installed', e.r === 'done' && e.log === 'check, install, restart by the shell', JSON.stringify(e));
  const f = await run(updater(avail('available'), { fails: true })), g = updater(avail('available', { required: true }), { fails: true }), h = await run(g);
  ok('a failed download is an error and starts nothing again', f.r === 'error: HTTP 503' && f.n === 0 && h.r === 'error: HTTP 503' && h.n === 0 && g.listeners.size === 0, JSON.stringify({ f, h }));
  const i = await run(updater({ state: 'idle', available: null })), j = await run(null), k = await run(updater(avail('available', { kind: 'package' })));
  ok('nothing on offer: an error, nothing installed', /^error/.test(i.r) && /^error/.test(j.r) && /^error/.test(k.r) && i.n + j.n + k.n === 0 && i.log === '' && k.log === '');
  console.log(failed ? `\n${failed} FAILED (of ${failed + passed})` : `\nALL PASS (${passed})`);
  process.exit(failed ? 1 : 0);
})();
