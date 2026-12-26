// The Windows assist service (native/winassist.cpp) from the host's side, in the main process.
//
// Windows draws the lock screen and UAC prompts on its secure desktop, which this program (it runs as the
// signed-in user) can neither see nor control. The assist service, installed once with administrator
// rights, keeps a LocalSystem helper in the console session that can. During a remote session this module
// connects to it and
//   - learns which desktop has the screen and whether the session is locked ('state' to the page);
//   - while a secure desktop has it, receives its pictures ('frame'), which host.js puts into each
//     monitor's video track in place of the capturer's (which cannot read that desktop): every monitor's
//     from a service of 2026-11-18 on (x, y say which), only the primary's from an older one;
//   - while the session is locked (the lock screen and nothing else), sends the person's input to the
//     helper instead of SendInput (input.setSink), so they type their password as at the keyboard. A UAC
//     prompt gets no input from this program: dropped here, and refused by the helper too (see native/winassist.cpp);
//   - carries what the client's own app and the helper say to each other about administrator windows and UAC prompts
//     (admin, from 2026-12-26; host/adminchan.js): sealed between those two, so that this program, as which any other of
//     this user's could pose, can neither read nor make it. Which apps may is a list only an administrator writes (trust).
// Before anything typed is sent, each pipe's server is checked: the control pipe's must run in session 0
// (the service), the data pipe's in this session (the helper). A pipe of the same name made first by
// another account on this PC (fast user switching) runs in that account's session and is refused, so it
// can never receive the password typed into the lock screen. (A program of this same user could listen
// in anyway: it can read this process's memory.)
//
// Installing, updating and removing run winassist.exe elevated. Windows asks the person at this PC (UAC),
// which cannot be answered from the client.
'use strict';
const fs = require('fs');
const path = require('path');
const { execFile, spawnSync } = require('child_process');
const input = require('./input');

const CONTROL = '\\\\.\\pipe\\my-remote-assist';
const DATA = '\\\\.\\pipe\\my-remote-assist-data';
const PROTOCOL = 1; // ASSIST_PROTOCOL in native/winassist.cpp
// ASSIST_CAPS: the answer's fourth byte. 'M': its helper sends every monitor once asked ('V'); a service
// from before 2026-11-18 answers three bytes and its helper gets the primary monitor's pictures only ('F'),
// as before (it would end on a 'V').
const CAP_MONITORS = 0x4d;
// ASSIST_CAPS2, the fifth byte: the channel for administrator windows (from 2026-12-26).
const CAP_ADMIN = 0x49;
// The service and the folder its program runs from. Up to 0.9.x the program was called My Remote and so were they:
// a PC whose service was installed then keeps it (the pipes above kept their names, the protocol is the same)
// until the host window's card updates it, which installs this one and removes that one (winassist.exe install).
const SERVICES = [{ name: 'PangmoteAssist', folder: 'Pangmote' }, { name: 'MyRemoteAssist', folder: 'MyRemote' }];
let found = SERVICES[0]; // the one serviceState() found last (the new one when there is none)
const BUNDLED = path.join(__dirname, 'bin', 'winassist.exe');
const installedPath = (s = found) => path.join(process.env.ProgramFiles || 'C:\\Program Files', s.folder, 'winassist.exe');
const log = (s) => console.log('[assist] ' + s);
const supported = process.platform === 'win32';
// release/test-assist.js and the self-test only: other pipe names, the session the control pipe's server
// must run in ('own': the test's), whether the service runs, the first retry delay, and what runs in place
// of the elevated winassist.exe (verb -> exit code), so that no test ever raises a real UAC prompt. A
// test's fake service runs in the test's own session and is no service.
// `admin`: a stand-in for the helper's side of the channel for administrator windows (adminchan.standIn), `list` the text
// of its list of apps.
const T = { control: CONTROL, data: DATA, controlSession: 0, serviceState: null, retryMs: 2500, elevate: null, admin: null, list: null };

// ---- Win32 through koffi -----------------------------------------------------------------
let w = null;
function win() {
  if (w) return w;
  const koffi = require('koffi');
  const k32 = koffi.load('kernel32.dll'), adv = koffi.load('advapi32.dll'), wts = koffi.load('wtsapi32.dll');
  const OVERLAPPED = koffi.struct({ Internal: 'uintptr_t', InternalHigh: 'uintptr_t', Offset: 'uint32', OffsetHigh: 'uint32', hEvent: 'intptr_t' });
  const SERVICE_STATUS = koffi.struct({ type: 'uint32', state: 'uint32', accepted: 'uint32', exitCode: 'uint32', specific: 'uint32', checkPoint: 'uint32', waitHint: 'uint32' });
  const u32out = koffi.out(koffi.pointer('uint32'));
  w = {
    koffi, OVERLAPPED,
    CreateFileW: k32.func('CreateFileW', 'intptr_t', ['str16', 'uint32', 'uint32', 'intptr_t', 'uint32', 'uint32', 'intptr_t']),
    // Called right after a failed CreateFileW: koffi calls nothing of Windows' in between (checked: 2 for a missing pipe).
    GetLastError: k32.func('GetLastError', 'uint32', []),
    WTSGetActiveConsoleSessionId: k32.func('WTSGetActiveConsoleSessionId', 'uint32', []),
    OpenProcessToken: adv.func('OpenProcessToken', 'bool', ['intptr_t', 'uint32', koffi.out(koffi.pointer('intptr_t'))]),
    GetTokenInformation: adv.func('GetTokenInformation', 'bool', ['intptr_t', 'int', 'void *', 'uint32', u32out]),
    GetUserNameW: adv.func('GetUserNameW', 'bool', ['void *', koffi.inout(koffi.pointer('uint32'))]),
    WTSQuerySessionInformationW: wts.func('WTSQuerySessionInformationW', 'bool', ['intptr_t', 'uint32', 'int', koffi.out(koffi.pointer('void *')), u32out]),
    WTSFreeMemory: wts.func('WTSFreeMemory', 'void', ['void *']),
    CloseHandle: k32.func('CloseHandle', 'bool', ['intptr_t']),
    CreateEventW: k32.func('CreateEventW', 'intptr_t', ['intptr_t', 'bool', 'bool', 'intptr_t']),
    ResetEvent: k32.func('ResetEvent', 'bool', ['intptr_t']),
    ReadFile: k32.func('ReadFile', 'bool', ['intptr_t', 'void *', 'uint32', 'intptr_t', 'void *']),
    WriteFile: k32.func('WriteFile', 'bool', ['intptr_t', 'void *', 'uint32', 'intptr_t', 'void *']),
    GetOverlappedResult: k32.func('GetOverlappedResult', 'bool', ['intptr_t', 'void *', u32out, 'bool']),
    WaitForSingleObject: k32.func('WaitForSingleObject', 'uint32', ['intptr_t', 'uint32']),
    CancelIoEx: k32.func('CancelIoEx', 'bool', ['intptr_t', 'void *']),
    GetNamedPipeServerSessionId: k32.func('GetNamedPipeServerSessionId', 'bool', ['intptr_t', u32out]),
    ProcessIdToSessionId: k32.func('ProcessIdToSessionId', 'bool', ['uint32', u32out]),
    OpenSCManagerW: adv.func('OpenSCManagerW', 'intptr_t', ['intptr_t', 'intptr_t', 'uint32']),
    OpenServiceW: adv.func('OpenServiceW', 'intptr_t', ['intptr_t', 'str16', 'uint32']),
    QueryServiceStatus: adv.func('QueryServiceStatus', 'bool', ['intptr_t', koffi.out(koffi.pointer(SERVICE_STATUS))]),
    CloseServiceHandle: adv.func('CloseServiceHandle', 'bool', ['intptr_t']),
  };
  return w;
}

// A named pipe opened for overlapped I/O: reads wait on a worker thread (koffi's async call), writes
// complete on this thread (they are a few bytes and the pipe has room). Synchronous handles would make
// a write wait for the read under way on another thread.
const STATUS_PENDING = 0x103, WAIT_TIMEOUT = 0x102, CHUNK = 256 * 1024;
class Pipe {
  // Pipe.lastError: Windows' error of the last open that failed (2: no such pipe, 5: its access list keeps this
  // host out, 231: every instance busy), for the log and the problem report.
  static open(name) {
    const k = win();
    const h = k.CreateFileW(name, 0xc0000000 /* GENERIC_READ|WRITE */, 0, 0, 3 /* OPEN_EXISTING */, 0x40000000 /* OVERLAPPED */, 0);
    if (h === -1 || h === 0) { Pipe.lastError = k.GetLastError(); return null; }
    return new Pipe(h);
  }
  constructor(h) {
    const k = win();
    this.h = h; this.closed = false; this.waiting = false;
    this.rev = k.CreateEventW(0, true, false, 0); this.wev = k.CreateEventW(0, true, false, 0);
    this.rov = k.koffi.alloc(k.OVERLAPPED, 1); this.wov = k.koffi.alloc(k.OVERLAPPED, 1);
    // Allocated memory is not zeroed: an OVERLAPPED that never started must not look pending (see end()).
    k.koffi.encode(this.rov, k.OVERLAPPED, { Internal: 0, InternalHigh: 0, Offset: 0, OffsetHigh: 0, hEvent: this.rev });
    k.koffi.encode(this.wov, k.OVERLAPPED, { Internal: 0, InternalHigh: 0, Offset: 0, OffsetHigh: 0, hEvent: this.wev });
    this.rbuf = k.koffi.alloc('uint8', CHUNK); this.wbuf = k.koffi.alloc('uint8', 4096);
    this.chunkType = k.koffi.array('uint8', CHUNK, 'Typed');
  }
  pending(ov) { const k = win(); return Number(k.koffi.decode(ov, k.OVERLAPPED).Internal) === STATUS_PENDING; }
  serverSession() { const id = [0]; return win().GetNamedPipeServerSessionId(this.h, id) ? id[0] : -1; }
  // Writes all of buf (at most 4096 bytes); false when the pipe is broken or the write did not finish in 1 s.
  write(buf) {
    if (this.closed || buf.length > 4096) return false;
    const k = win();
    k.koffi.encode(this.wbuf, 'uint8', Array.from(buf), buf.length);
    k.ResetEvent(this.wev);
    k.koffi.encode(this.wov, k.OVERLAPPED, { Internal: 0, InternalHigh: 0, Offset: 0, OffsetHigh: 0, hEvent: this.wev });
    k.WriteFile(this.h, this.wbuf, buf.length, 0, this.wov);
    if (this.pending(this.wov) && k.WaitForSingleObject(this.wev, 1000) === WAIT_TIMEOUT) k.CancelIoEx(this.h, this.wov);
    const n = [0];
    return k.GetOverlappedResult(this.h, this.wov, n, true) && n[0] === buf.length;
  }
  // onData(Buffer) for every piece read; onEnd() once when the pipe breaks or is closed.
  read(onData, onEnd) { this.onData = onData; this.onEnd = onEnd; this.next(); }
  next() {
    if (this.closed) return this.end();
    const k = win();
    k.ResetEvent(this.rev);
    k.koffi.encode(this.rov, k.OVERLAPPED, { Internal: 0, InternalHigh: 0, Offset: 0, OffsetHigh: 0, hEvent: this.rev });
    k.ReadFile(this.h, this.rbuf, CHUNK, 0, this.rov);
    this.wait();
  }
  wait() {
    const k = win();
    // Still pending: wait for it on a worker thread, half a second at a time (so a close is noticed and the
    // thread pool is not held for good). Done (or failed at once, which leaves Internal as we set it):
    // GetOverlappedResult tells.
    if (this.pending(this.rov)) {
      this.waiting = true;
      k.WaitForSingleObject.async(this.rev, 500, (err, r) => {
        this.waiting = false;
        if (this.closed && r === WAIT_TIMEOUT) return this.end();
        if (!err && r === WAIT_TIMEOUT) return this.wait();
        this.done();
      });
      return;
    }
    this.done();
  }
  done() {
    const k = win(), n = [0];
    if (!k.GetOverlappedResult(this.h, this.rov, n, false) || !n[0]) return this.end();
    const bytes = k.koffi.decode(this.rbuf, this.chunkType); // a copy (memory outside V8 cannot be viewed in Electron)
    try { this.onData(Buffer.from(bytes.buffer, bytes.byteOffset, n[0])); } catch (e) { log('read: ' + e.message); }
    this.next();
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    try { win().CancelIoEx(this.h, 0 /* every operation */); } catch {}
    if (!this.waiting) this.end();
  }
  end() {
    if (this.freed) return;
    this.closed = true; this.freed = true;
    const k = win(), n = [0];
    // A cancelled operation finishes on its own time: its OVERLAPPED and buffer must outlive it.
    try { k.CancelIoEx(this.h, 0); } catch {}
    if (this.pending(this.rov)) k.GetOverlappedResult(this.h, this.rov, n, true);
    if (this.pending(this.wov)) k.GetOverlappedResult(this.h, this.wov, n, true);
    k.CloseHandle(this.h); k.CloseHandle(this.rev); k.CloseHandle(this.wev);
    k.koffi.free(this.rov); k.koffi.free(this.wov); k.koffi.free(this.rbuf); k.koffi.free(this.wbuf);
    const f = this.onEnd; this.onEnd = null;
    if (f) try { f(); } catch {}
  }
}

// ---- installed, running, current ------------------------------------------------------------
function serviceState() { // 'none' | 'stopped' | 'running' | 'other'; sets `found`
  found = SERVICES[0];
  if (T.serviceState) return T.serviceState();
  const k = win();
  const scm = k.OpenSCManagerW(0, 0, 0x0001 /* SC_MANAGER_CONNECT */);
  if (!scm) return 'none';
  try {
    for (const s of SERVICES) {
      const svc = k.OpenServiceW(scm, s.name, 0x0004 /* SERVICE_QUERY_STATUS */);
      if (!svc) continue;
      found = s;
      try { const st = {}; return k.QueryServiceStatus(svc, st) ? (st.state === 4 ? 'running' : st.state === 1 ? 'stopped' : 'other') : 'other'; } finally { k.CloseServiceHandle(svc); }
    }
    return 'none';
  } finally { k.CloseServiceHandle(scm); }
}
function sameFile(a, b) {
  try { return fs.readFileSync(a).equals(fs.readFileSync(b)); } catch { return false; }
}
// What the host window shows: whether the service is there, running, and the program this app brings.
function status() {
  if (!supported) return { supported: false };
  const bundled = fs.existsSync(BUNDLED);
  let state = 'none';
  try { state = serviceState(); } catch (e) { log('status: ' + e.message); }
  return { supported: true, bundled, state, current: state !== 'none' && bundled && sameFile(BUNDLED, installedPath()), busy: !!busy };
}

// Runs the bundled winassist.exe with `verb` elevated; Windows' UAC prompt appears on this PC. -> exit code
// (1223: the person said no).
// **A package just downloaded** (found 2026-12-24 on a fresh Windows 11): Explorer puts the download's mark (the
// Zone.Identifier stream) on every file it unpacks, and SmartScreen looks at a marked program it does not know
// before UAC does. Start-Process forbids it to show anything, so it answered "cancelled" by itself: no prompt, and
// the card said the person had declined - on every PC the app was new on (code an update brought has no mark). So
//   - from a marked package the program itself asks for the rights (setProgram: the person let that one run
//     already, and Windows' prompt then says Pangmote.exe), started again only to run winassist.exe (errand);
//   - and Windows may show its own window if it still wants to ask (ErrorDialog).
// The mark is never taken off: what Windows makes of it is Windows' and the person's business.
let program = null;
function setProgram(file, args) { program = { file, args }; }
const ERRAND = '--assist=';
function marked(file) { try { return /^ZoneId=[34]/m.test(fs.readFileSync(file + ':Zone.Identifier', 'utf8')); } catch { return false; } }
function howElevated(verb, isMarked = marked(BUNDLED), apps = null) {
  return isMarked && program ? { file: program.file, args: [...program.args, ERRAND + verb + (apps === null ? '' : ':' + apps)] } : { file: BUNDLED, args: apps === null ? [verb] : [verb, apps] };
}
// In the program started again with administrator rights (host/main.js, before anything else): runs winassist.exe
// from its own code, nothing the command line could name. -> its exit code, or null when this start is no errand.
function errand(argv) {
  const a = argv.find((x) => x.startsWith(ERRAND));
  if (!a) return null;
  const [, verb, , apps] = /^([a-z]+)(:([A-Za-z0-9_-]{0,20000}))?$/.exec(a.slice(ERRAND.length)) || [];
  if (!supported || !['install', 'uninstall', 'trust'].includes(verb) || (verb === 'trust') !== (apps !== undefined) && verb !== 'install') return 2;
  const r = spawnSync(BUNDLED, apps === undefined ? [verb] : [verb, apps], { windowsHide: true, stdio: 'ignore' });
  return typeof r.status === 'number' ? r.status : 1;
}
let busy = null;
function elevated(verb, apps = null) {
  if (busy) return busy;
  if (T.elevate) { busy = Promise.resolve().then(() => T.elevate(verb, apps)).finally(() => { busy = null; }); return busy; }
  const { file, args } = howElevated(verb, undefined, apps), q = (s) => "'" + s.replace(/'/g, "''") + "'";
  const line = args.map((x) => (/\s/.test(x) ? '"' + x + '"' : x)).join(' ');
  // Start-Process where a company's policy leaves PowerShell no .NET (constrained language).
  // The arguments stand in it once: with 30 devices and long names twice would be over the longest command line there is.
  const ps = "$ErrorActionPreference='Stop'; $l = " + q(line) + "; try { if ($ExecutionContext.SessionState.LanguageMode -eq 'FullLanguage') { " +
    '$i = New-Object System.Diagnostics.ProcessStartInfo(' + q(file) + ", $l); $i.Verb = 'runas'; $i.UseShellExecute = $true; $i.WindowStyle = 'Hidden'; $i.ErrorDialog = $true; " +
    '$p = [System.Diagnostics.Process]::Start($i); $p.WaitForExit() } else { ' +
    '$p = Start-Process -FilePath ' + q(file) + ' -ArgumentList $l -Verb RunAs -WindowStyle Hidden -Wait -PassThru }; exit $p.ExitCode } catch { exit 1223 }';
  const run = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(ps, 'utf16le').toString('base64')];
  if (T.run) { busy = Promise.resolve().then(() => T.run(run)).finally(() => { busy = null; }); return busy; }
  busy = new Promise((done) => {
    execFile('powershell.exe', run,
      { windowsHide: true }, (err) => done(err ? (typeof err.code === 'number' ? err.code : 1) : 0));
  }).finally(() => { busy = null; });
  return busy;
}
// opts.remote: a remote session is on. Windows asks on this PC's secure desktop, where no input from the
// client ever arrives (see the top): an unattended PC would sit on that prompt, its client seeing only a
// notice, until someone at the PC answered it. So never then; the window says to do it at the PC.
const WHY = { 0: '', 6: 'live', 1223: 'declined' }; // 6: EXIT_LIVE in native/winassist.cpp
const done = (code) => ({ ok: code === 0, why: code in WHY ? WHY[code] : 'failed', status: status() });
// opts.apps: the client apps to allow into administrator windows at once ([{ admin, name }], see trust); none given: the
// list stays as it is.
async function install(opts) {
  if (opts && opts.remote) return { ok: false, why: 'remote', status: status() };
  if (!supported || !fs.existsSync(BUNDLED)) return { ok: false, why: 'missing', status: status() };
  const code = await elevated('install', opts && opts.apps ? payload(opts.apps) : null);
  log(`install: exit ${code}`);
  return done(code);
}
// Which client apps may use windows of programs running as administrator, and answer UAC prompts: exactly these from now
// on ([] = none). Written by winassist.exe with administrator rights where only administrators can write.
async function trust(opts) {
  if (opts && opts.remote) return { ok: false, why: 'remote', status: status() };
  if (!supported || !fs.existsSync(BUNDLED)) return { ok: false, why: 'missing', status: status() };
  const code = await elevated('trust', payload((opts && opts.apps) || []));
  log(`trust: exit ${code}`);
  return done(code);
}
// This account's SID, its own line first, then "<public key> <name>" per app (writeTrusted in native/winassist.cpp).
function payload(apps) {
  const one = (s) => Array.from(String(s || ''), (ch) => (ch.codePointAt(0) < 32 ? ' ' : ch)).join('').trim().slice(0, 40);
  return Buffer.from([mySid(), ...apps.filter((a) => a && /^B[A-Za-z0-9_-]{86}$/.test(a.admin)).slice(0, 40).map((a) => `${a.admin} ${one(a.name)}`), ''].join('\n')).toString('base64url');
}
let sidText = '';
function mySid() {
  if (sidText) return sidText;
  const k = win(), tok = [0];
  if (!k.OpenProcessToken(-1, 0x0008 /* TOKEN_QUERY */, tok)) throw new Error('no token');
  try {
    // TOKEN_USER: a pointer and the attributes, then the SID itself: revision, count, 6 bytes of authority, count x u32.
    const b = Buffer.alloc(256), n = [0];
    if (!k.GetTokenInformation(tok[0], 1 /* TokenUser */, b, b.length, n)) throw new Error('no user');
    const at = 16, subs = b[at + 1];
    sidText = `S-${b[at]}-${b.readUIntBE(at + 2, 6)}` + Array.from({ length: subs }, (_, i) => '-' + b.readUInt32LE(at + 8 + 4 * i)).join('');
    return sidText;
  } finally { k.CloseHandle(tok[0]); }
}
// The list as winassist.exe wrote it, this account's part: { host: this PC's public key, apps: [public keys] }.
function trusted() {
  let text = T.list;
  if (text === null) { try { text = fs.readFileSync(path.join(path.dirname(installedPath()), 'trusted.txt'), 'utf8'); } catch { text = ''; } }
  const out = { host: '', apps: [] };
  let sid = '';
  try { sid = mySid(); } catch { return out; }
  for (const l of text.split('\n')) {
    const w = l.trim().split(' ');
    if (w[0] === 'host') out.host = w[1] || '';
    else if (w[0] === sid && w[1]) out.apps.push(w[1]);
  }
  return out;
}
// What a client app can do with administrator windows here. '' : it may (its channel can be opened now), 'wait': it may,
// the helper is not reached yet; 'ask': not allowed yet (the host window's card); 'old', 'none': the service has to be
// updated or installed first; 'na': not on this system.
function adminState(key) {
  if (T.admin) return trusted().apps.includes(key) ? '' : 'ask';
  if (!supported) return 'na';
  const st = status();
  if (st.state === 'none') return 'none';
  if (!st.current || (conn && conn.data && !conn.admin)) return 'old';
  if (!trusted().apps.includes(key)) return 'ask';
  return conn && conn.data ? '' : 'wait';
}
async function uninstall(opts) {
  if (opts && opts.remote) return { ok: false, why: 'remote', status: status() };
  if (!supported || !fs.existsSync(BUNDLED)) return { ok: false, why: 'missing', status: status() };
  stop();
  const code = await elevated('uninstall');
  log(`uninstall: exit ${code}`);
  return done(code);
}

// Offered once, at the host's first start (main.js). Chrome Remote Desktop installs its service with the
// program; this app comes as a folder to unpack, so its first start is when the PC is set up: the host
// asks whether to set up the lock screen support too, and on yes Windows asks for an administrator's
// consent at once. Answered either way, it is not asked again (`mark`, a file in the profile); the host
// window's card does it later. Not when the service is there already, nor during a remote session.
//   ask(): -> true to install;  remote(): a remote session is on;  notify({ busy } | { result }): the window
// -> 'asked' | 'installed' | 'declined' | 'failed' | 'later' | 'remote' | why it was not asked
async function offer({ mark, ask, remote, notify }) {
  if (!supported) return 'unsupported';
  if (fs.existsSync(mark)) return 'asked before';
  const st = status();
  if (!st.bundled) return 'not bundled';
  if (st.state !== 'none') return 'installed already';
  if (remote()) return 'remote session';
  const yes = !!(await ask());
  try { fs.writeFileSync(mark, JSON.stringify({ at: new Date().toISOString(), answer: yes ? 'yes' : 'later' })); } catch (e) { log('offer: ' + e.message); }
  if (!yes) return 'later';
  notify({ busy: true });
  const r = await install({ remote: remote() });
  notify({ result: r });
  return r.ok ? 'installed' : r.why;
}

// ---- during a session --------------------------------------------------------------------------
// conn: { send, control, data, state, prev, retry } while a session is live; null otherwise.
let conn = null, ownSession = -1;
function start(send) {
  if (!supported) return;
  stop();
  // told: the page has heard this connection's state (see setState).
  conn = { send, control: null, data: null, state: { secure: false, locked: false, input: false }, told: false, prev: new Map(), retry: 0 };
  connect(conn);
}
function stop() {
  const c = conn;
  conn = null;
  if (!c) return;
  clearTimeout(c.retry);
  input.setSink(null);
  if (c.data) c.data.close();
  if (c.control) c.control.close();
}
// Why the helper could not be reached, kept for the problem report (diag) and told to the page once per change
// ({ t: 'trouble', why }: a code, '' once connected), so that a client looking at a locked PC learns that the service
// is there but not reaching this host, instead of the text for a PC without it.
//   service: the control pipe did not answer, or is not the service's; protocol: an older service; nohelper: no data
//   pipe (no helper in the console session); denied: the data pipe's access list keeps this host out (it lets in the
//   user signed in at the console); busy: another program has the helper; session: the helper is in another session
//   than this host (signed in through Remote Desktop, or another user at the console); helper: it went away or spoke
//   wrongly.
let last = null;
const OPEN_WHY = { 2: 'no such pipe', 5: 'access denied', 231: 'all pipe instances are busy' };
function trouble(c, code, why) {
  last = code ? { at: new Date().toISOString(), code, why } : last && { ...last, cleared: new Date().toISOString() };
  if (c.trouble === code) return;
  c.trouble = code;
  if (code === 'denied' || code === 'session') { const who = whoAmI(); if (who) log('this host: ' + whoText(who)); }
  c.send({ t: 'trouble', why: code });
}
function again(c, why, code = 'helper') {
  if (conn !== c) return;
  if (c.said !== why) log(why); // once, not at every try (every 30 s for as long as the session lasts)
  c.said = why;
  trouble(c, code, why);
  if (c.data) { c.data.close(); c.data = null; }
  if (c.control) { c.control.close(); c.control = null; }
  c.adminUp = false;
  if (c.admin) c.send({ t: 'admin', k: 'off' });
  setState(c, { secure: false, locked: false, input: false });
  clearTimeout(c.retry);
  // The helper restarts with the session (sign-out, user switch): try again, less often each time.
  c.backoff = Math.min(30000, (c.backoff || T.retryMs) * 2);
  c.retry = setTimeout(() => connect(c), c.backoff);
}
async function connect(c) {
  if (conn !== c) return;
  let state = 'none';
  try { state = serviceState(); } catch {}
  if (state === 'none') return; // not installed: the host works as before, the client is told about locks only
  // Installed but not running: still starting (the PC has just been turned on, an update of it) or stopped. Tried
  // again: until 2026-12-22 a session that began in that moment was without the lock screen until its end.
  if (state !== 'running') return again(c, `the service is installed but not running (${state})`, 'service');
  if (ownSession < 0) { const id = [0]; ownSession = win().ProcessIdToSessionId(process.pid, id) ? id[0] : -2; }
  const control = Pipe.open(T.control);
  if (!control) return again(c, `the service did not answer (open error ${Pipe.lastError}${OPEN_WHY[Pipe.lastError] ? ': ' + OPEN_WHY[Pipe.lastError] : ''})`, 'service');
  if (control.serverSession() !== (T.controlSession === 'own' ? ownSession : T.controlSession)) { control.close(); return again(c, 'the control pipe is not the service\'s (not session 0): not used', 'service'); }
  c.control = control;
  const reply = await new Promise((done) => {
    let got = Buffer.alloc(0), late = 0;
    const t = setTimeout(() => done(null), 4000);
    const finish = () => { clearTimeout(t); clearTimeout(late); done(got); };
    // Three bytes from a service of before 2026-11-18, four from one before 2026-12-26, five from a newer one
    // (written at once: they come together, but a short wait for more costs nothing).
    control.read((b) => { got = Buffer.concat([got, b]); if (got.length >= 5) finish(); else if (got.length >= 3 && !late) late = setTimeout(finish, 250); }, () => { clearTimeout(t); clearTimeout(late); done(got.length >= 3 ? got : null); });
    if (!control.write(Buffer.from('S'))) { clearTimeout(t); done(null); }
  });
  if (conn !== c) return;
  if (!reply || reply.toString('latin1', 0, 2) !== 'ok') return again(c, 'the service gave no answer', 'service');
  if (reply[2] !== PROTOCOL) return again(c, `the service speaks protocol ${reply[2]}, this host ${PROTOCOL}: install it again from this version`, 'protocol');
  const monitors = reply.length >= 4 && reply[3] === CAP_MONITORS;
  c.admin = reply.length >= 5 && reply[4] === CAP_ADMIN;
  // The helper makes the data pipe once it runs in this session: a second or so.
  let data = null;
  for (let i = 0; i < 40 && conn === c && !data; i++) {
    data = Pipe.open(T.data);
    if (!data) await new Promise((r) => setTimeout(r, 250));
  }
  if (conn !== c) { if (data) data.close(); return; }
  if (!data) {
    const e = Pipe.lastError;
    return again(c, `the helper did not start (open error ${e}${OPEN_WHY[e] ? ': ' + OPEN_WHY[e] : ''})`, e === 5 ? 'denied' : e === 231 ? 'busy' : 'nohelper');
  }
  const there = data.serverSession();
  if (there !== ownSession) { data.close(); return again(c, `the data pipe is not the helper's in this session (its session ${there}, this host's ${ownSession}): not used`, 'session'); }
  c.data = data;
  c.backoff = 0;
  c.said = '';
  trouble(c, '', '');
  // Every monitor's picture, where the helper can (see CAP_MONITORS); before anything else is read.
  if (monitors && !data.write(Buffer.from('V'))) { data.close(); return again(c, 'could not write to the helper'); }
  log('connected to the assist service' + (monitors ? ' (every monitor)' : ' (the primary monitor)'));
  const parse = parser(c);
  data.read(parse, () => again(c, 'the helper went away'));
  if (c.admin) c.send({ t: 'admin', k: 'on' });
}
// The client app's side of the channel for administrator windows: 'H' its hello, 'E' a sealed message, 'X' it is gone
// (kinds as on the pipe). What the helper answers goes to the page as { t: 'admin', k: 'h' | 'e' | 'x', b: base64 }.
function admin(kind, bytes) {
  if (!['H', 'E', 'X'].includes(kind) || !Buffer.isBuffer(bytes) || bytes.length > 4000) return;
  const c = conn;
  if (T.admin) { if (kind === 'X') T.adminUp = false; return T.admin.take(kind, bytes); }
  if (!c || !c.data || !c.admin) return;
  if (kind === 'X') c.adminUp = false;
  const h = Buffer.alloc(3);
  h[0] = kind.charCodeAt(0); h.writeUInt16LE(bytes.length, 1);
  if (!c.data.write(Buffer.concat([h, bytes]))) again(c, 'could not write to the helper');
}
// A client app's channel is up: Ctrl+Shift+Esc then goes in as it is (Task Manager as administrator can be used), and
// what is held back by a window in front is not worked around (host/input.js).
const adminUp = () => (T.admin ? !!T.adminUp : !!(conn && conn.adminUp));
// The helper's messages: 'S' + flags; 'F' + u16 w, u16 h, u32 bytes + BGRA (the primary monitor);
// 'R' + i32 x, i32 y, u16 w, u16 h, u32 bytes + BGRA (one monitor, at x,y on the virtual screen).
// 'h', 'e', 'x' + u16 length + that many bytes: for the client's app (see admin).
const HEAD = { 0x53: 2, 0x46: 9, 0x52: 17, 0x68: 3, 0x65: 3, 0x78: 3 };
function parser(c) {
  let head = Buffer.alloc(0), frame = null;
  return (chunk) => {
    let off = 0;
    while (off < chunk.length && conn === c) {
      if (frame) {
        const n = Math.min(frame.buf.length - frame.filled, chunk.length - off);
        chunk.copy(frame.buf, frame.filled, off, off + n);
        frame.filled += n; off += n;
        if (frame.filled === frame.buf.length) { const f = frame; frame = null; if (f.admin) gotAdmin(c, f.admin, f.buf); else gotFrame(c, f); }
        continue;
      }
      const need = head.length ? HEAD[head[0]] || -1 : 1;
      if (need < 0) return again(c, 'unexpected data from the helper');
      const take = Math.min(need - head.length, chunk.length - off);
      head = Buffer.concat([head, chunk.subarray(off, off + take)]);
      off += take;
      if (head.length === 1 && !HEAD[head[0]]) return again(c, 'unexpected data from the helper');
      if (head.length < HEAD[head[0]]) continue;
      if (head[0] === 0x53) {
        const f = head[1];
        head = Buffer.alloc(0);
        setState(c, { secure: !!(f & 1), locked: !!(f & 2), input: !!(f & 4) });
        continue;
      }
      if (head[0] === 0x68 || head[0] === 0x65 || head[0] === 0x78) {
        const k = String.fromCharCode(head[0]), n = head.readUInt16LE(1);
        head = Buffer.alloc(0);
        if (n) frame = { admin: k, buf: Buffer.allocUnsafe(n), filled: 0 }; else gotAdmin(c, k, Buffer.alloc(0));
        continue;
      }
      const at = head[0] === 0x52 ? { x: head.readInt32LE(1), y: head.readInt32LE(5) } : null;
      const o = at ? 9 : 1;
      const fw = head.readUInt16LE(o), fh = head.readUInt16LE(o + 2), bytes = head.readUInt32LE(o + 4);
      head = Buffer.alloc(0);
      if (!fw || !fh || bytes !== fw * fh * 4 || bytes > 64 * 1024 * 1024) return again(c, 'a picture of the wrong size from the helper');
      frame = { ...(at || {}), w: fw, h: fh, buf: Buffer.allocUnsafe(bytes), filled: 0 };
    }
  };
}
function gotAdmin(c, k, b) {
  const was = c.adminUp;
  if (k === 'h') c.adminUp = b.length > 5 && b[4] === 0; else if (k === 'x') c.adminUp = false;
  if (k === 'h' && !c.adminUp) log(`administrator windows: the helper refused the client's app (${b[4]})`);
  else if (was !== c.adminUp) log(`administrator windows: the client's channel to the helper is ${c.adminUp ? 'up' : 'over'}`);
  c.send({ t: 'admin', k, b: b.toString('base64') });
}
function gotFrame(c, f) {
  if (!c.state.secure) return; // only a secure desktop's pictures are this module's to show
  // The helper repeats an unchanged picture now and then (for a late connection): not passed on again.
  const key = f.x === undefined ? 'primary' : `${f.x},${f.y},${f.w},${f.h}`;
  const prev = c.prev.get(key);
  if (prev && prev.equals(f.buf)) return;
  c.prev.set(key, f.buf);
  c.send(f.x === undefined ? { t: 'frame', w: f.w, h: f.h, data: f.buf } : { t: 'frame', x: f.x, y: f.y, w: f.w, h: f.h, data: f.buf });
}
function setState(c, s) {
  const was = c.state, first = !c.told;
  c.state = s;
  c.told = true;
  // The lock screen: input goes to the helper. Another secure desktop (UAC): it goes nowhere.
  input.setSink(s.input ? (list) => toHelper(c, list) : s.secure ? () => {} : null);
  if (!s.secure) c.prev.clear();
  const changed = was.secure !== s.secure || was.locked !== s.locked || was.input !== s.input;
  if (changed) log(`screen: ${s.secure ? (s.locked ? 'lock screen' : 'secure desktop (UAC or similar)') : 'desktop'}${s.input ? ', input to the helper' : ''}`);
  // A connection's first word goes to the page also when it is the ordinary desktop, the state a connection starts
  // from: the page may still have what the connection before said last. Before 2026-11-20 it did not, and a lock
  // screen that was unlocked at the PC while no session was on stayed "locked" for the next session's client.
  if (changed || first) c.send({ t: 'state', ...s });
}
function toHelper(c, list) {
  if (!c.data) return;
  const parts = [];
  for (const e of list) {
    if (e.mouse) {
      const b = Buffer.alloc(17);
      b[0] = 0x4d; b.writeUInt32LE(e.mouse.flags >>> 0, 1); b.writeInt32LE(e.mouse.dx | 0, 5); b.writeInt32LE(e.mouse.dy | 0, 9); b.writeInt32LE(e.mouse.data | 0, 13);
      parts.push(b);
    } else if (e.key) {
      const b = Buffer.alloc(9);
      b[0] = 0x4b; b.writeUInt16LE(e.key.vk & 0xffff, 1); b.writeUInt16LE(e.key.scan & 0xffff, 3); b.writeUInt32LE(e.key.flags >>> 0, 5);
      parts.push(b);
    }
  }
  for (let i = 0; i < parts.length; i += 200) {
    if (!c.data.write(Buffer.concat(parts.slice(i, i + 200)))) return again(c, 'could not write to the helper');
  }
}
// Ctrl+Alt+Del for a lock screen that asks for it (a policy on many company PCs). Only on the lock screen.
function sas() {
  const c = conn;
  if (c && c.data && c.state.input) c.data.write(Buffer.from('A'));
}
const state = () => (conn ? { ...conn.state } : { secure: false, locked: false, input: false });

// ---- for the problem report ----------------------------------------------------------------------
// Where this host runs, as the helper's pipe sees it: the helper lives in the console session and its data pipe lets
// in SYSTEM and the user signed in there. Names are compared, never reported. -> null where there is no such thing.
function sessionUser(id) {
  const k = win(), p = [null], n = [0];
  if (!k.WTSQuerySessionInformationW(0, id, 5 /* WTSUserName */, p, n) || !p[0]) return '';
  try { return String(k.koffi.decode(p[0], 'char16_t', -1) || ''); } finally { k.WTSFreeMemory(p[0]); }
}
function whoAmI() {
  if (!supported) return null;
  try {
    const k = win(), id = [0];
    const session = k.ProcessIdToSessionId(process.pid, id) ? id[0] : -1;
    const consoleId = k.WTSGetActiveConsoleSessionId();
    let elevated = null;
    const tok = [0];
    if (k.OpenProcessToken(-1, 0x0008 /* TOKEN_QUERY */, tok)) {
      try { const b = Buffer.alloc(4), n = [0]; if (k.GetTokenInformation(tok[0], 20 /* TokenElevation */, b, 4, n)) elevated = b.readUInt32LE(0) !== 0; } finally { k.CloseHandle(tok[0]); }
    }
    const buf = Buffer.alloc(520), size = [260];
    const me = k.GetUserNameW(buf, size) && size[0] > 1 ? buf.toString('utf16le', 0, (size[0] - 1) * 2) : '';
    const atConsole = consoleId === 0xffffffff ? '' : sessionUser(consoleId);
    return { session, console: consoleId === 0xffffffff ? -1 : consoleId, elevated, consoleSignedIn: !!atConsole,
      sameUser: me && atConsole ? me.toLowerCase() === atConsole.toLowerCase() : null };
  } catch (e) { return { error: e.message }; }
}
const yn = (v) => (v == null ? 'unknown' : v ? 'yes' : 'no');
function whoText(w) {
  if (w.error) return 'could not tell (' + w.error + ')';
  return `session ${w.session}, console session ${w.console < 0 ? 'none' : w.console}${w.session === w.console ? ' (the same)' : ''}, elevated ${yn(w.elevated)}, ` +
    `someone signed in at the console ${yn(w.consoleSignedIn)}, the same user as this host ${yn(w.sameUser)}`;
}
// The service's own log, next to its program (Program Files: readable by every user; it holds no secret).
const logFile = () => path.join(path.dirname(installedPath()), 'assist.log');
// Everything this module knows that could tell why the lock screen does not reach the client.
function diag() {
  if (!supported) return null;
  const st = status(), w = whoAmI();
  const list = st.state !== 'none' ? trusted().apps.length : 0;
  return { admin: { channel: !!(conn && conn.admin), up: adminUp(), allowed: list }, status: st, installedAt: st.state !== 'none' ? installedPath() : '', who: w ? whoText(w) : '', connected: !!(conn && conn.data),
    sessionOn: !!conn, screen: state(), last, logFile: st.state !== 'none' ? logFile() : '' };
}

module.exports = { supported, status, install, uninstall, trust, trusted, adminState, admin, adminUp, setProgram, howElevated, errand, offer, start, stop, sas, state, diag, installedPath, BUNDLED, PROTOCOL, _test: T };
