// Task Manager opened at this host's own level (Windows; the user's go-ahead 2026-12-21, after asking whether Pangmote
// could drive Task Manager as Chrome Remote Desktop does). An administrator's account starts Task Manager as
// administrator without asking (it is an auto-elevating program), and Windows keeps everything this host injects out of
// such a window (see "A window running as administrator in front" in CLAUDE.md): from the client it could be seen but not
// used. Started with the compatibility layer RunAsInvoker (the environment variable __COMPAT_LAYER), Windows starts it at
// the level of the program that starts it, like a standard user's Task Manager: the client then uses all of it - end a
// program that hangs, see what takes the processor - except what needs an administrator (ending a program that runs as
// administrator, services, all users' processes). Its "Run new task" then has no way to run something as administrator
// without Windows' consent prompt, which nobody can answer from the client: the boundary stays where it is. Chrome Remote
// Desktop reaches the elevated window itself because its injector runs as LocalSystem behind an authentication that
// lives outside the person's programs; giving the assist service's helper that role here would let any program of the
// same user drive an elevated Task Manager (CLAUDE.md, "Lock screen / UAC").
//
// When: Ctrl+Shift+Esc from the client (input.js takes it instead of pressing Escape: Windows would start the elevated
// one), the 작업 menu's 작업 관리자, and the note about an elevated Task Manager in front ("조종할 수 있게 다시 열기"). An
// elevated Task Manager that is already open is closed first (WM_SYSCOMMAND SC_CLOSE goes through to a window above
// this program, as SC_MINIMIZE does): Task Manager is one window per session, and a second start only brings the first
// one forward. It closes slowly while it is starting: on this PC (Windows 10, UAC on, 2026-12-21) an elevated Task
// Manager asked to close the moment its window came was gone 11.4 s later, asked 4 s after that 4.9 s later (its window
// is there long before it reads its messages), so the wait is long, and the client hears 'closing' when it lasts.
//
// Electron-free: release/test-taskmgr.js runs it in plain Node with stand-ins in T, as the isolated runs do (main.js):
// no test opens or closes the PC's own Task Manager unless asked to (--taskmgr-check).
'use strict';
const path = require('path');

const T = {
  find: null,     // () -> { hwnd, above } | null: Task Manager's window, and whether its program runs above this one
  close: null,    // (hwnd) -> bool: asked to close (WM_SYSCOMMAND SC_CLOSE)
  minimize: null, // (hwnd) -> bool
  front: null,    // (hwnd) -> bool: restored when minimized and brought to the front
  spawn: null,    // (file, env) -> void; throws when it cannot start
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  now: () => Date.now(),
  calls: [],      // what the stand-ins of an isolated run were asked (the self-test reads it)
};
const CLOSE_WAIT = 20000; // ms for an elevated Task Manager to close (11.4 s measured for one that had just come up)
const SAY_CLOSING = 1500; // ms after which the client is told that it is being closed
const OPEN_WAIT = 6000;  // ms for the new one's window
const AGAIN_AFTER = 2500; // ms without a window after closing one: started once more (the old one may have answered the first)
const STEP = 50;

// The environment Task Manager is started with: this one, without what only Electron and Node read, and with
// __COMPAT_LAYER=RunAsInvoker (whatever layers this process had are not Task Manager's business).
function envFor(env) {
  const out = {};
  for (const [k, v] of Object.entries(env || {})) {
    if (/^(ELECTRON_|NODE_OPTIONS$|NODE_PATH$|__COMPAT_LAYER$)/i.test(k)) continue;
    out[k] = v;
  }
  out.__COMPAT_LAYER = 'RunAsInvoker';
  return out;
}
const fileOf = (env) => path.win32.join(String((env && (env.SystemRoot || env.SYSTEMROOT || env.windir || env.WINDIR)) || 'C:\\Windows'), 'System32', 'Taskmgr.exe');

async function waitFor(test, ms) {
  const end = T.now() + ms;
  for (;;) {
    const r = test();
    if (r) return r;
    if (T.now() >= end) return null;
    await T.sleep(STEP);
  }
}

// -> { state, ms, why? }:
// step(state), when given, hears 'closing' once while an elevated one takes longer than SAY_CLOSING to close.
//   'front'    one at this level was open: brought to the front
//   'opened'   started at this level
//   'reopened' an elevated one was closed and one at this level started
//   'stuck'    an elevated one did not close: minimized instead, nothing started (a second start would only bring it forward)
//   'above'    Windows started it as administrator all the same (RunAsInvoker not honoured): remote input cannot reach it
//   'failed'   it could not be started (why: the error's code) or no window came (why: 'nowindow')
async function run(env, step) {
  const t0 = T.now();
  const done = (state, extra) => ({ state, ms: T.now() - t0, ...extra });
  const w = T.find();
  if (w && !w.above) { T.front(w.hwnd); return done('front'); }
  if (w) {
    T.close(w.hwnd);
    const tc = T.now();
    let said = false;
    const gone = await waitFor(() => {
      const v = T.find();
      if (v && v.hwnd === w.hwnd && !said && T.now() - tc >= SAY_CLOSING) { said = true; if (step) try { step('closing'); } catch {} }
      return !v || v.hwnd !== w.hwnd;
    }, CLOSE_WAIT);
    if (!gone) { T.minimize(w.hwnd); return done('stuck'); }
  }
  const file = fileOf(env), e = envFor(env);
  const start = () => { try { T.spawn(file, e); return ''; } catch (err) { return String((err && (err.code || err.errno || err.message)) || err).slice(0, 80); } };
  let why = start();
  if (why) return done('failed', { why });
  let n = await waitFor(() => T.find(), w ? AGAIN_AFTER : OPEN_WAIT);
  if (!n && w) { // the closing one may have taken the start for a second start and answered it
    why = start();
    if (why) return done('failed', { why });
    n = await waitFor(() => T.find(), OPEN_WAIT);
  }
  if (!n) return done('failed', { why: 'nowindow' });
  if (n.above) return done('above');
  T.front(n.hwnd);
  return done(w ? 'reopened' : 'opened');
}

// One at a time: another request meanwhile gets the same answer (and only the first one's step hears 'closing').
let busy = null;
function open(env = process.env, step) {
  if (busy) return busy;
  busy = run(env, step).catch((err) => ({ state: 'failed', why: String((err && err.message) || err).slice(0, 80), ms: 0 })).finally(() => { busy = null; });
  return busy;
}

module.exports = { T, open, envFor, fileOf, CLOSE_WAIT, SAY_CLOSING, OPEN_WAIT, AGAIN_AFTER };
