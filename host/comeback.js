// Whether this Windows PC brings its host back after a restart Windows plans (an update, `shutdown /g`), for the host
// window's lock screen card. Three things must hold: Windows signs the person in by itself after such a restart and
// locks the session at once (Automatic Restart Sign-On, ARSO), the host starts at sign-in (autostart.js), and the lock
// screen can be reached from the client (assist.js). Seen 2026-12-01 in the Windows 10 test VM with auto sign-in off:
// an ARSO restart came back signed in and locked, and the installed host was up 20 s after boot behind the lock,
// waiting for connections. A power cut or a crash is no such restart: then the PC waits at the sign-in screen.
//
// ARSO, read from the registry (reg.exe, read only; nothing is changed):
//   HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System  DisableAutomaticRestartSignOn = 1 -> 'policy'
//   HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon\UserARSO\<this user's SID>  OptOut = 1 -> 'user'
//     (Settings > Accounts > Sign-in options: "use my sign-in info to automatically finish setting up after an update")
//   signed in with a domain account: such PCs need TPM 2.0, Secure Boot and BitLocker for it (or a policy) -> 'managed'
//   otherwise -> 'on' (a PC nobody manages has it on unless the person turned it off); '' when nothing could be read.
'use strict';
const { execFile } = require('child_process');

const POLICY = 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\System';
const USERS = 'HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Winlogon\\UserARSO';

// run(file, args) -> { code, out } (never throws).
function runReal(file, args) {
  return new Promise((resolve) => {
    execFile(file, args, { windowsHide: true, timeout: 8000, encoding: 'utf8' }, (err, out) => resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, out: String(out || '') }));
  });
}
// A REG_DWORD from `reg query <key> /v <name>`: its number, or null when the key or value is not there.
function dword(out, name) {
  const m = new RegExp('^\\s*' + name + '\\s+REG_DWORD\\s+0x([0-9a-f]+)\\s*$', 'im').exec(out || '');
  return m ? parseInt(m[1], 16) : null;
}
// This user's SID from `whoami /user /fo csv /nh`: "name","S-1-5-21-...".
function sidOf(out) {
  const m = /"(S-1-[0-9-]+)"\s*$/m.exec(out || '');
  return m ? m[1] : '';
}

async function arso({ run = runReal, env = process.env, platform = process.platform } = {}) {
  if (platform !== 'win32') return '';
  const pol = await run('reg', ['query', POLICY, '/v', 'DisableAutomaticRestartSignOn']);
  if (pol.code === 0 && dword(pol.out, 'DisableAutomaticRestartSignOn') === 1) return 'policy';
  const who = await run('whoami', ['/user', '/fo', 'csv', '/nh']);
  const sid = who.code === 0 ? sidOf(who.out) : '';
  if (!sid) return '';
  const usr = await run('reg', ['query', USERS + '\\' + sid, '/v', 'OptOut']);
  if (usr.code === 0 && dword(usr.out, 'OptOut') === 1) return 'user';
  if (env.USERDNSDOMAIN) return 'managed';
  return 'on';
}

module.exports = { arso, dword, sidOf, POLICY, USERS };
