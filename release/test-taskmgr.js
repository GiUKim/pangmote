// Task Manager opened at the host's own level (host/taskmgr.js) in plain Node, with stand-ins for this PC's windows
// and for starting a program: nothing here opens, closes or looks at a real Task Manager.
//   node release/test-taskmgr.js
'use strict';
const TM = require('../host/taskmgr');
const T = TM.T;

let failed = 0, passed = 0;
const ok = (name, cond, extra) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  (' + extra + ')' : ''}`); if (cond) passed++; else failed++; };

// A made-up desktop: `win` is Task Manager's window or null; the clock moves only when someone waits.
function world(o = {}) {
  const w = { win: o.win || null, did: [], t: 0, ...o };
  Object.assign(T, {
    now: () => w.t,
    sleep: async (ms) => { w.t += ms; if (w.tick) w.tick(w); },
    find: () => w.win,
    close: (h) => { w.did.push('close:' + h); if (w.onClose) w.onClose(w); return true; },
    minimize: (h) => { w.did.push('min:' + h); return true; },
    front: (h) => { w.did.push('front:' + h); return true; },
    spawn: (file, env) => { w.did.push('spawn'); w.file = file; w.env = env; if (w.onSpawn) w.onSpawn(w); },
  });
  return w;
}
const ENV = { SystemRoot: 'C:\\Windows', Path: 'C:\\Windows\\System32', ELECTRON_RUN_AS_NODE: '1', NODE_OPTIONS: '--x', __compat_layer: 'RunAsAdmin HighDpiAware' };

(async () => {
  ok('the program: Task Manager in the system folder', TM.fileOf(ENV) === 'C:\\Windows\\System32\\Taskmgr.exe' && TM.fileOf({}) === 'C:\\Windows\\System32\\Taskmgr.exe'
    && TM.fileOf({ windir: 'D:\\Win' }) === 'D:\\Win\\System32\\Taskmgr.exe');
  const e = TM.envFor(ENV);
  ok('its environment: RunAsInvoker and nothing else of compatibility layers, without what only Electron and Node read',
    e.__COMPAT_LAYER === 'RunAsInvoker' && !('__compat_layer' in e) && !('ELECTRON_RUN_AS_NODE' in e) && !('NODE_OPTIONS' in e) && e.Path === ENV.Path && e.SystemRoot === ENV.SystemRoot,
    JSON.stringify(e));

  // None open: started at this level, its window brought forward.
  let w = world({ onSpawn: (x) => { x.tick = (y) => { if (y.t >= 300) y.win = { hwnd: 8, above: false }; }; } });
  let r = await TM.open(ENV);
  ok('none open: started (RunAsInvoker) and brought to the front', r.state === 'opened' && w.did.join() === 'spawn,front:8' && w.env.__COMPAT_LAYER === 'RunAsInvoker'
    && /Taskmgr\.exe$/.test(w.file), JSON.stringify({ r, did: w.did }));

  // One at this level open: only brought forward.
  w = world({ win: { hwnd: 5, above: false } });
  r = await TM.open(ENV);
  ok('one at this level open: brought to the front, nothing started', r.state === 'front' && w.did.join() === 'front:5', JSON.stringify({ r, did: w.did }));

  // An elevated one open: closed, then one at this level started and brought forward.
  w = world({ win: { hwnd: 7, above: true }, onClose: (x) => { x.tick = (y) => { if (y.t >= 200) y.win = null; }; },
    onSpawn: (x) => { x.tick = (y) => { if (y.t >= 600) y.win = { hwnd: 9, above: false }; }; } });
  r = await TM.open(ENV);
  ok('an elevated one open: closed first, one at this level started and brought forward', r.state === 'reopened' && w.did.join() === 'close:7,spawn,front:9', JSON.stringify({ r, did: w.did }));

  // One that had just come up: it reads its messages late (11.4 s measured), so the wait is long and the client is told.
  let steps = [];
  w = world({ win: { hwnd: 7, above: true }, onClose: (x) => { x.tick = (y) => { if (y.t >= 11400) y.win = null; }; },
    onSpawn: (x) => { x.tick = (y) => { if (y.t >= 12000) y.win = { hwnd: 9, above: false }; }; } });
  r = await TM.open(ENV, (s) => steps.push(s));
  ok('an elevated one that closes slowly: waited for, "closing" said once on the way, then reopened', r.state === 'reopened' && steps.join() === 'closing'
    && w.did.join() === 'close:7,spawn,front:9' && TM.CLOSE_WAIT >= 15000, JSON.stringify({ r, steps, did: w.did }));
  steps = [];
  w = world({ win: { hwnd: 7, above: true }, onClose: (x) => { x.tick = (y) => { if (y.t >= 200) y.win = null; }; },
    onSpawn: (x) => { x.tick = (y) => { if (y.t >= 600) y.win = { hwnd: 9, above: false }; }; } });
  r = await TM.open(ENV, (s) => steps.push(s));
  ok('one that closes at once: nothing said on the way', r.state === 'reopened' && steps.length === 0, JSON.stringify({ r, steps }));

  // An elevated one that does not close: minimized, nothing started (a second start would only bring it forward).
  steps = [];
  w = world({ win: { hwnd: 7, above: true } });
  r = await TM.open(ENV, (s) => steps.push(s));
  ok('an elevated one that does not close: "closing" said, minimized after the wait, nothing started', r.state === 'stuck' && w.did.join() === 'close:7,min:7'
    && w.t >= TM.CLOSE_WAIT && steps.join() === 'closing', JSON.stringify({ r, did: w.did, t: w.t, steps }));

  // The closing one took the first start for a second start: started once more.
  let starts = 0;
  w = world({ win: { hwnd: 7, above: true }, onClose: (x) => { x.win = null; },
    onSpawn: (x) => { starts++; if (starts === 2) x.tick = (y) => { y.win = { hwnd: 10, above: false }; }; } });
  r = await TM.open(ENV);
  ok('after closing an elevated one, a start that brings no window is made once more', r.state === 'reopened' && w.did.join() === 'close:7,spawn,spawn,front:10',
    JSON.stringify({ r, did: w.did }));

  // Windows starts it as administrator all the same: said so, not brought forward (nothing could use it from the client).
  w = world({ onSpawn: (x) => { x.win = { hwnd: 11, above: true }; } });
  r = await TM.open(ENV);
  ok('started as administrator all the same: said so', r.state === 'above' && w.did.join() === 'spawn', JSON.stringify({ r, did: w.did }));

  // It cannot start, or no window comes.
  w = world({ onSpawn: () => { const err = new Error('spawn EACCES'); err.code = 'EACCES'; throw err; } });
  r = await TM.open(ENV);
  ok('it cannot start: failed with the reason', r.state === 'failed' && r.why === 'EACCES', JSON.stringify(r));
  w = world();
  r = await TM.open(ENV);
  ok('no window comes: failed after the wait', r.state === 'failed' && r.why === 'nowindow' && w.t >= TM.OPEN_WAIT, JSON.stringify({ r, t: w.t }));

  // One at a time: a second request meanwhile gets the same answer, nothing is done twice.
  w = world({ onSpawn: (x) => { x.tick = (y) => { if (y.t >= 300) y.win = { hwnd: 12, above: false }; }; } });
  const [a, b] = await Promise.all([TM.open(ENV), TM.open(ENV)]);
  ok('one at a time: a request meanwhile shares the answer', a === b && a.state === 'opened' && w.did.join() === 'spawn,front:12', JSON.stringify({ a, did: w.did }));

  // A stand-in that throws: failed, and the next request runs again.
  Object.assign(T, { find: () => { throw new Error('boom'); } });
  r = await TM.open(ENV);
  w = world({ win: { hwnd: 5, above: false } });
  const r2 = await TM.open(ENV);
  ok('an error: failed, and the next request is not held up', r.state === 'failed' && r2.state === 'front', JSON.stringify({ r, r2 }));

  console.log(failed ? `[test-taskmgr] ${failed} FAILED, ${passed} passed` : `[test-taskmgr] ALL PASS (${passed})`);
  process.exit(failed ? 1 : 0);
})();
