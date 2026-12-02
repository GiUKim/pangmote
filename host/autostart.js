// Pangmote when the person signs in to this PC (the user's wish, 2026-12-01: "PC 켰을 때 팡모트가 자동 실행 ...
// 호스트로 사용했으면 호스트 자동 활성화 대기, 클라이언트가 마지막일 때는 앱 초기화면"). One entry per user account starts
// the installed app at sign-in:
//  - the host, waiting for connections (in the tray on Windows, minimized elsewhere), when it was on: started, and
//    not quit by the person (the tray's 종료, "quit" in the key dialog; the PC shutting down or the session ending
//    leave it on). settings.json `atLogin: 'host'`;
//  - else the start screen with its two big buttons (`atLogin: 'start'`, or never set: a PC only ever used as a
//    client, or whose host the person turned off).
// On by default; the start screen's box and the host's tray menu turn it off for this PC (`autoStart: false`).
// The two faces share the setting (host/settings.js) and both keep the entry in step with it (sync).
//  - Windows: a shortcut in the person's Startup folder (Start Menu\Programs\Startup\Pangmote.lnk). Task Manager's
//    Startup tab can switch it off (Windows keeps that under the file's name, StartupApproved): the shortcut is only
//    updated in place while it is wanted, never made anew, so that choice stays.
//  - Linux: $XDG_CONFIG_HOME/autostart/pangmote.desktop (XDG autostart: GNOME, KDE, Xfce, ...), through pangmote.sh.
//    It starts nothing in a Wayland session of a desktop other than GNOME (the launcher would say at every sign-in that
//    it cannot run there); GNOME on Wayland is taken from 2026-12-01 (platform/mutter.js), when the package's own
//    launcher takes it (takesGnomeWayland).
//    `Hidden=true` or `X-GNOME-Autostart-enabled=false` written by the desktop's own startup settings is kept.
// Only the installed app (a source folder is a developer's) and never in an isolated run: the callers check.
// Electron-free, so that release/test-autostart.js can run it in plain Node.
'use strict';
const fs = require('fs');
const path = require('path');

const ABOUT = 'Pangmote: PC를 켜면 호스트(켜 두었을 때) 또는 처음 화면을 엽니다';
const HOST_ARGS = ['--host', '--autostart'];
const START_ARGS = ['--client', '--launcher'];

function places({ platform = process.platform, appData, configHome }) {
  if (platform === 'win32') return { file: path.win32.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'Pangmote.lnk') };
  if (platform === 'linux') return { file: path.posix.join(configHome, 'autostart', 'pangmote.desktop') };
  return null;
}

// What starts at sign-in by this PC's settings: null when nothing does.
function plan(s) {
  if (!s || typeof s !== 'object' || s.autoStart === false) return null;
  return s.atLogin === 'host' ? { face: 'host', args: HOST_ARGS } : { face: 'start', args: START_ARGS };
}
// What the start screen and the tray show.
const status = (s) => ({ on: !!plan(s), face: plan(s) ? plan(s).face : (s && s.atLogin === 'host' ? 'host' : 'start') });

// ---- Linux: a desktop entry ----------------------------------------------------------------
// One argument of Exec, as the Desktop Entry Specification says: quoted, with ", `, $ and \ escaped inside the
// quotes, then every backslash doubled (string values are unescaped before the quotes are read) and % doubled.
const execArg = (a) => ('"' + String(a).replace(/[\\"`$]/g, '\\$&') + '"').replace(/\\/g, '\\\\').replace(/%/g, '%%');
// Reads an Exec value back into its arguments (the tests; the desktops do this themselves).
function parseExec(v) {
  const s = String(v).replace(/%%/g, '\u0000').replace(/\\(.)/g, (_m, c) => (c === 's' ? ' ' : c === 'n' ? '\n' : c === 't' ? '\t' : c === 'r' ? '\r' : c === '\\' ? '\\' : '\\' + c));
  const out = [];
  let cur = null, i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === ' ' || c === '\t') { if (cur !== null) { out.push(cur); cur = null; } i++; continue; }
    if (c === '"') {
      cur = cur || '';
      for (i++; i < s.length && s[i] !== '"'; i++) { if (s[i] === '\\' && /[\\"`$]/.test(s[i + 1] || '')) i++; cur += s[i]; }
      i++;
      continue;
    }
    cur = (cur || '') + c;
    i++;
  }
  if (cur !== null) out.push(cur);
  return out.map((a) => a.replace(/\u0000/g, '%'));
}
// In a Wayland session of a desktop other than GNOME the launcher stops with a message (X11 or GNOME's own remote desktop
// API are needed): at sign-in it then says nothing. The launcher, pangmote.sh, runs the checks of the code its package
// came with (resources/app/bundle/host/linux-launch.sh beside it), not those of an update: a package from before
// 2026-12-01 turns GNOME's Wayland session away too, with a message at every sign-in, so its entry starts nothing in
// any Wayland session (GUARD_X11) until a newer package takes its place (the entry is put in step at every start).
const GUARD = 'case "$XDG_SESSION_TYPE:$XDG_CURRENT_DESKTOP" in wayland:*GNOME*) ;; wayland:*) exit 0 ;; esac; exec "$0" "$@"';
const GUARD_X11 = 'test "$XDG_SESSION_TYPE" = wayland || exec "$0" "$@"';
// Whether the launcher takes GNOME's Wayland session: the checks it runs know GNOME (is_gnome).
function takesGnomeWayland(launcher) {
  try { return /^is_gnome\(\)/m.test(fs.readFileSync(path.posix.join(path.posix.dirname(launcher), 'resources', 'app', 'bundle', 'host', 'linux-launch.sh'), 'utf8')); } catch { return false; }
}
function desktopEntry({ launcher, args, iconDir, keep, gnomeWayland = true }) {
  const exec = ['sh', '-c', gnomeWayland ? GUARD : GUARD_X11, launcher, ...args].map(execArg).join(' ');
  return ['[Desktop Entry]', 'Type=Application', 'Name=Pangmote', `Comment=${ABOUT}`, `Exec=${exec}`,
    ...(iconDir ? [`Icon=${path.posix.join(iconDir, 'icon.png')}`] : []), 'Terminal=false', 'X-Pangmote-Autostart=1', ...keep, ''].join('\n');
}
// What the person's desktop wrote into the entry to switch it off (GNOME's "Startup Applications", KDE, Xfce).
const offLines = (text) => String(text || '').split('\n').filter((l) => /^(Hidden=true|X-GNOME-Autostart-enabled=false)\s*$/.test(l)).map((l) => l.trim());

// Puts the entry in step with the settings. platform; settings (host/settings.js get()); appData (Windows);
// configHome (Linux: XDG_CONFIG_HOME or ~/.config); execPath: the app's program; launcher: pangmote.sh beside it
// (Linux, appsync.launcherOf); iconDir: the shell's folder; readLink, writeLink: Electron's shell.readShortcutLink,
// shell.writeShortcutLink (Windows). -> { state: 'host' | 'start' | 'off' | 'none', changed, file }
function sync({ platform = process.platform, settings, appData, configHome, execPath, launcher, iconDir, readLink, writeLink }) {
  const p = places({ platform, appData, configHome });
  if (!p || !execPath || (platform === 'linux' && !launcher) || (platform === 'win32' && (!readLink || !writeLink))) return { state: 'none', changed: false, file: p ? p.file : '' };
  const want = plan(settings), file = p.file;
  const there = fs.existsSync(file);
  if (!want) {
    if (!there) return { state: 'off', changed: false, file };
    fs.rmSync(file, { force: true });
    return { state: 'off', changed: true, file };
  }
  const args = want.args.join(' ');
  if (platform === 'win32') {
    if (there) {
      let now = null;
      try { now = readLink(file); } catch {}
      const same = now && path.win32.normalize(String(now.target || '')).toLowerCase() === path.win32.normalize(execPath).toLowerCase() && String(now.args || '').trim() === args;
      if (same) return { state: want.face, changed: false, file };
    }
    fs.mkdirSync(path.win32.dirname(file), { recursive: true });
    const o = { target: execPath, args, description: ABOUT, appUserModelId: 'kr.myremote.client' }; // appsync.APP_ID: the windows group with the entry's
    if (iconDir) { o.icon = path.win32.join(iconDir, 'icon.ico'); o.iconIndex = 0; }
    if (!writeLink(file, there ? 'update' : 'create', o)) throw new Error('the shortcut could not be written');
    return { state: want.face, changed: true, file };
  }
  let old = '';
  if (there) { try { old = fs.readFileSync(file, 'utf8'); } catch {} }
  const text = desktopEntry({ launcher, args: want.args, iconDir, keep: offLines(old), gnomeWayland: takesGnomeWayland(launcher) });
  if (text === old) return { state: want.face, changed: false, file };
  fs.mkdirSync(path.posix.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, text, { mode: 0o644 });
  fs.renameSync(tmp, file);
  return { state: want.face, changed: true, file };
}

module.exports = { plan, status, sync, places, desktopEntry, takesGnomeWayland, execArg, parseExec, offLines, HOST_ARGS, START_ARGS, GUARD, GUARD_X11 };
