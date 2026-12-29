// The host PC restarted from the client (the 작업 menu's "호스트 PC 다시 시작"; the user's go-ahead 2026-12-08), the way
// Windows Update restarts a PC: InitiateShutdownW with SHUTDOWN_ARSO, so that Windows signs the person in by itself after
// the restart and locks the session at once (Automatic Restart Sign-On; see comeback.js). The host starts at sign-in
// (autostart.js) and waits behind the lock, and the client, which keeps trying meanwhile, connects again and unlocks it
// through the assist service. Seen in both test VMs on 2026-12-01 with this very call (the host up 14-20 s after boot).
// Windows only; elsewhere `can` is false and the client does not offer it.
//
// What the person is told before (plan()): whether Windows signs in by itself (ARSO), whether the host starts at
// sign-in, whether the lock screen can be unlocked from afar, and whether this client gets back in by itself (a
// one-time code is gone after the restart). The page that asked may come back within 15 minutes without being asked
// at the host (pass*: a file in the host's profile, written before the restart and read once after it), since nobody
// may be at the PC to press 허용.
//
// Electron-free: release/test-restart.js runs it in plain Node, with T.initiate standing in for the Win32 call, as the
// isolated runs (the self-test) do: no test ever restarts a PC.
'use strict';
const fs = require('fs');

// InitiateShutdownW's flags and reason (winreg.h, reason.h).
const F = { FORCE_OTHERS: 0x1, FORCE_SELF: 0x2, RESTART: 0x4, RESTARTAPPS: 0x80, ARSO: 0x2000 };
const REASON = 0x80000000; // SHTDN_REASON_FLAG_PLANNED | MAJOR_OTHER | MINOR_OTHER
// Without `force`, a program with unsaved work can hold the restart up on a screen that only someone at the PC can
// answer, and the call fails while another user is signed in (1191); with it, programs and other sessions are closed.
const flagsFor = (force) => F.RESTART | F.RESTARTAPPS | F.ARSO | (force ? F.FORCE_SELF | F.FORCE_OTHERS : 0);
// Win32 errors -> what the client says.
function whyOf(code) {
  if (code === 0) return '';
  if (code === 1191) return 'others'; // ERROR_SHUTDOWN_USERS_LOGGED_ON
  if (code === 1115 || code === 1190) return 'already'; // a shutdown in progress, or one scheduled
  if (code === 5 || code === 1314) return 'denied'; // access denied, privilege not held
  return 'failed';
}

const T = { initiate: null, calls: [] }; // tests and isolated runs: initiate(flags) -> a Win32 error code

let k = null;
function win() {
  if (k) return k;
  const koffi = require('koffi');
  const a = koffi.load('advapi32.dll'), k32 = koffi.load('kernel32.dll');
  k = {
    GetCurrentProcess: k32.func('GetCurrentProcess', 'intptr_t', []),
    GetLastError: k32.func('GetLastError', 'uint32', []),
    CloseHandle: k32.func('CloseHandle', 'bool', ['intptr_t']),
    OpenProcessToken: a.func('OpenProcessToken', 'bool', ['intptr_t', 'uint32', koffi.out(koffi.pointer('intptr_t'))]),
    LookupPrivilegeValueW: a.func('LookupPrivilegeValueW', 'bool', ['str16', 'str16', 'uint8*']),
    AdjustTokenPrivileges: a.func('AdjustTokenPrivileges', 'bool', ['intptr_t', 'bool', 'uint8*', 'uint32', 'void*', 'void*']),
    InitiateShutdownW: a.func('InitiateShutdownW', 'uint32', ['str16', 'str16', 'uint32', 'uint32', 'uint32']),
  };
  return k;
}
// The shutdown privilege, which an interactive user's token has but not enabled, then the call. -> a Win32 error code.
function initiateReal(flags) {
  const w = win(), tok = [0];
  if (!w.OpenProcessToken(w.GetCurrentProcess(), 0x0020 | 0x0008 /* TOKEN_ADJUST_PRIVILEGES | TOKEN_QUERY */, tok)) return w.GetLastError() || 5;
  try {
    const luid = Buffer.alloc(8), tp = Buffer.alloc(16);
    if (!w.LookupPrivilegeValueW(null, 'SeShutdownPrivilege', luid)) return w.GetLastError() || 1314;
    tp.writeUInt32LE(1, 0); // one privilege: its LUID at 4, SE_PRIVILEGE_ENABLED at 12
    luid.copy(tp, 4);
    tp.writeUInt32LE(2, 12);
    if (!w.AdjustTokenPrivileges(tok[0], false, tp, 0, null, null)) return w.GetLastError() || 1314;
    const e = w.GetLastError();
    if (e === 1300) return 1314; // ERROR_NOT_ALL_ASSIGNED: the token has no such privilege
  } finally { w.CloseHandle(tok[0]); }
  return w.InitiateShutdownW(null, null, 0, flags, REASON);
}

// What a restart would do, for the client's question. o: { platform, arso ('on' | 'user' | 'policy' | 'managed' | ''),
// autostart (true, false, null: not the installed app), assist ({ state, current } or null), route ('key' | 'device' |
// 'code' | 'qr') }.
function plan(o) {
  const can = o.platform === 'win32';
  if (!can) return { can: false };
  const st = o.assist;
  return {
    can: true,
    arso: o.arso || '',
    autostart: o.autostart === true ? 'on' : o.autostart === false ? 'off' : 'none', // none: a source folder, no entry
    unlock: !st || st.state === 'none' ? 'none' : st.state !== 'running' ? 'stopped' : st.current ? 'on' : 'old',
    code: o.route === 'code', // a one-time code ends with the host: the client cannot come back on it
  };
}

// The restart itself. -> { ok, why, code }. `pass` ({ file, pk, now }) is written first and removed again when the call
// fails: it lets that page in again once without 허용 (passTake).
function start({ force, pass }) {
  const flags = flagsFor(!!force);
  if (pass) passPut(pass.file, pass.pk, pass.now);
  let code;
  try { code = T.initiate ? T.initiate(flags) : process.platform === 'win32' ? initiateReal(flags) : 50 /* ERROR_NOT_SUPPORTED */; }
  catch (e) { code = -1; }
  T.calls.push({ flags, code });
  const why = code === 50 ? 'os' : whyOf(code);
  if (code !== 0 && pass && pass.file) { try { fs.unlinkSync(pass.file); } catch {} }
  return { ok: code === 0, why, code };
}

const PASS_MS = 15 * 60 * 1000;
// Also before the host is updated at a client's request (hostupdate.js): the program starts again then, not the PC.
function passPut(file, pk, now = Date.now()) {
  if (!file || typeof pk !== 'string' || !pk || pk.length > 200) return false;
  try { fs.writeFileSync(file, JSON.stringify({ pk, until: now + PASS_MS })); return true; } catch { return false; }
}
// Read once after the restart: the page's key when the pass is still good, else ''. The file goes either way.
function passTake(file, now = Date.now()) {
  let text, o = null;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return ''; }
  try { fs.unlinkSync(file); } catch {}
  try { o = JSON.parse(text); } catch { return ''; }
  return o && typeof o.pk === 'string' && o.pk.length <= 200 && Number(o.until) > now && Number(o.until) <= now + PASS_MS ? o.pk : '';
}

module.exports = { plan, start, passPut, passTake, flagsFor, whyOf, F, REASON, PASS_MS, T };
