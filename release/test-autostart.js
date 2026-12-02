// Pangmote at sign-in (host/autostart.js), in plain Node: what starts by the PC's settings (the host when it is on,
// else the start screen, nothing when turned off), the Windows shortcut kept in place (Task Manager's choice stays),
// the Linux desktop entry (quoting by the Desktop Entry Specification, nothing in a Wayland session, the desktop's own
// "off" kept), all in folders of the test's own. On Linux the entry is also read by the desktops' own parsers where
// they are installed (systemd's xdg-autostart generator, GLib's gio) and run through sh.
//   node release/test-autostart.js
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const A = require('../host/autostart');

let failed = 0, passed = 0;
const ok = (name, cond, extra) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  (' + extra + ')' : ''}`); if (cond) passed++; else failed++; };
const info = (s) => console.log('INFO  ' + s);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mr-autostart-'));

// 1. What starts at sign-in
{
  const p = (s) => { const r = A.plan(s); return r ? r.face + ' ' + r.args.join(' ') : 'nothing'; };
  ok('nothing set (a new install, a PC only used as a client): the start screen', p({}) === 'start --client --launcher', p({}));
  ok('the host was on: the host, as started at sign-in', p({ atLogin: 'host' }) === 'host --host --autostart', p({ atLogin: 'host' }));
  ok('the host turned off by the person: the start screen', p({ atLogin: 'start' }) === 'start --client --launcher');
  ok('turned off for this PC: nothing, whatever the host was', p({ autoStart: false, atLogin: 'host' }) === 'nothing' && p({ autoStart: false }) === 'nothing');
  ok('status for the start screen and the tray', JSON.stringify(A.status({ atLogin: 'host' })) === '{"on":true,"face":"host"}' && JSON.stringify(A.status({ autoStart: false, atLogin: 'host' })) === '{"on":false,"face":"host"}');
  ok('another system (macOS) or a missing program: nothing is written',
    A.sync({ platform: 'darwin', settings: {}, execPath: '/x' }).state === 'none' && A.sync({ platform: 'linux', settings: {}, configHome: tmp, execPath: '/x/pangmote', launcher: '' }).state === 'none'
    && A.sync({ platform: 'win32', settings: {}, appData: tmp, execPath: 'C:\\x\\Pangmote.exe' }).state === 'none');
}

// 2. Windows: a shortcut in the Startup folder (the links are a stand-in for Electron's shell.writeShortcutLink)
{
  const appData = path.join(tmp, 'win', 'AppData', 'Roaming');
  const links = new Map(), ops = [];
  const writeLink = (f, op, o) => {
    ops.push(op);
    if (op === 'update' && !links.has(f)) return false;
    links.set(f, op === 'update' ? { ...links.get(f), ...o } : { ...o });
    fs.writeFileSync(f, 'lnk');
    return true;
  };
  const readLink = (f) => { if (!links.has(f)) throw new Error('not a link'); return links.get(f); };
  const exe = 'C:\\Users\\you\\Pangmote\\Pangmote.exe', shellDir = 'C:\\Users\\you\\Pangmote\\resources\\app';
  const go = (settings, execPath = exe) => A.sync({ platform: 'win32', settings, appData, execPath, iconDir: shellDir, readLink, writeLink });
  const file = A.places({ platform: 'win32', appData }).file; // the Windows path (also when this test runs elsewhere)
  let r = go({});
  const l = links.get(file);
  ok('Windows: made in the Startup folder (' + path.win32.join('Start Menu', 'Programs', 'Startup', 'Pangmote.lnk') + '), starting the start screen, with the entry\'s icon and id',
    r.changed && r.state === 'start' && r.file === file && file.endsWith(path.win32.join('Start Menu', 'Programs', 'Startup', 'Pangmote.lnk')) && fs.existsSync(file) && l.target === exe && l.args === '--client --launcher' && /icon\.ico$/.test(l.icon) && l.appUserModelId === 'kr.myremote.client' && ops.join() === 'create', JSON.stringify(l));
  r = go({});
  ok('Windows: the same again writes nothing', !r.changed && ops.length === 1);
  r = go({ atLogin: 'host' });
  ok('Windows: the host on: the shortcut is updated in place (Task Manager\'s choice for it stays), not made anew',
    r.changed && r.state === 'host' && links.get(file).args === '--host --autostart' && ops.join() === 'create,update');
  r = go({ atLogin: 'host' }, exe.toUpperCase());
  ok('Windows: the same program in other letter case writes nothing', !r.changed && ops.length === 2);
  r = go({ atLogin: 'host' }, 'D:\\Pangmote\\Pangmote.exe');
  ok('Windows: the program moved (another folder): the shortcut follows it', r.changed && links.get(file).target === 'D:\\Pangmote\\Pangmote.exe' && ops.join() === 'create,update,update');
  r = go({ autoStart: false, atLogin: 'host' });
  ok('Windows: turned off: the shortcut is gone', r.changed && r.state === 'off' && !fs.existsSync(file));
  r = go({ autoStart: false });
  ok('Windows: off and nothing there: nothing done', !r.changed && r.state === 'off');
  let threw = '';
  try { A.sync({ platform: 'win32', settings: {}, appData, execPath: exe, readLink, writeLink: () => false }); } catch (e) { threw = e.message; }
  ok('Windows: a shortcut that cannot be written is said (the caller logs it)', /could not be written/.test(threw), threw);
}

// 3. Linux: a desktop entry in $XDG_CONFIG_HOME/autostart
const configHome = path.join(tmp, 'lin', '.config');
const entryFile = path.join(configHome, 'autostart', 'pangmote.desktop');
const execOf = (text) => A.parseExec((/^Exec=(.*)$/m.exec(text) || [])[1] || '');
{
  const launcher = '/home/you/Pangmote/pangmote.sh';
  const go = (settings, l = launcher) => A.sync({ platform: 'linux', settings, configHome, execPath: path.posix.join(path.posix.dirname(l), 'pangmote'), launcher: l, iconDir: path.posix.join(path.posix.dirname(l), 'resources/app') });
  let r = go({ atLogin: 'host' });
  const text = fs.readFileSync(entryFile, 'utf8'), argv = execOf(text);
  ok('Linux: the entry is made, through pangmote.sh, as the host at sign-in (a launcher whose checks cannot be read: nothing in any Wayland session)',
    r.changed && r.state === 'host' && path.resolve(r.file) === path.resolve(entryFile) && /^\[Desktop Entry\]\nType=Application\nName=Pangmote\n/.test(text) && /^Icon=\/home\/you\/Pangmote\/resources\/app\/icon\.png$/m.test(text) && /^Terminal=false$/m.test(text)
    && JSON.stringify(argv) === JSON.stringify(['sh', '-c', A.GUARD_X11, launcher, '--host', '--autostart']), JSON.stringify(argv));
  // The guard follows the checks the launcher runs (the package's own code beside it): GNOME on Wayland only when
  // they take it. A package from before turns it away with a message, which must not come at every sign-in.
  {
    const pkg = path.join(tmp, 'pkg-new'), checks = path.join(pkg, 'resources', 'app', 'bundle', 'host', 'linux-launch.sh');
    fs.mkdirSync(path.dirname(checks), { recursive: true });
    fs.writeFileSync(checks, '#!/usr/bin/env bash\nis_gnome() {\n  case "${XDG_CURRENT_DESKTOP:-}" in *GNOME*) return 0 ;; esac; return 1\n}\n');
    const l = path.join(pkg, 'pangmote.sh').split(path.sep).join('/');
    go({ atLogin: 'host' }, l);
    const withGnome = execOf(fs.readFileSync(entryFile, 'utf8'))[2];
    fs.writeFileSync(checks, '#!/usr/bin/env bash\n# Only X11 sessions are supported\n');
    const r2 = go({ atLogin: 'host' }, l), before = execOf(fs.readFileSync(entryFile, 'utf8'))[2];
    ok('Linux: GNOME on Wayland in the entry only when the package\'s own launcher takes it (an older package: nothing in any Wayland session)',
      A.takesGnomeWayland(l) === false && withGnome === A.GUARD && before === A.GUARD_X11 && r2.changed, JSON.stringify({ withGnome, before }));
    fs.rmSync(pkg, { recursive: true, force: true });
    go({ atLogin: 'host' }); // back to the entry the next checks start from
  }
  ok('Linux: the same again writes nothing', !go({ atLogin: 'host' }).changed);
  r = go({ atLogin: 'start' });
  ok('Linux: the host turned off: the start screen', r.changed && JSON.stringify(execOf(fs.readFileSync(entryFile, 'utf8')).slice(3)) === JSON.stringify([launcher, '--client', '--launcher']));
  // The desktop's own startup settings switched it off: kept when the entry is written again.
  fs.writeFileSync(entryFile, fs.readFileSync(entryFile, 'utf8').replace('Terminal=false\n', 'Terminal=false\nX-GNOME-Autostart-enabled=false\n'));
  r = go({ atLogin: 'host' });
  const kept = fs.readFileSync(entryFile, 'utf8');
  ok('Linux: "X-GNOME-Autostart-enabled=false" written by the desktop is kept', r.changed && /^X-GNOME-Autostart-enabled=false$/m.test(kept) && /--autostart/.test(kept));
  fs.writeFileSync(entryFile, kept.replace('X-GNOME-Autostart-enabled=false\n', 'Hidden=true\n'));
  go({ atLogin: 'start' });
  ok('Linux: "Hidden=true" is kept too', /^Hidden=true$/m.test(fs.readFileSync(entryFile, 'utf8')));
  r = go({ autoStart: false });
  ok('Linux: turned off: the entry is gone', r.changed && r.state === 'off' && !fs.existsSync(entryFile));
  // A folder name with what the specification makes special: spaces, quotes, $, `, \, %, Hangul.
  const odd = '/home/you/some one/My "Apps" $HOME `x` \\ 100% 한글/pangmote.sh';
  go({ atLogin: 'host' }, odd);
  const back = execOf(fs.readFileSync(entryFile, 'utf8'));
  ok('Linux: a folder with spaces, quotes, $, `, \\, % and Hangul in its name is read back as it is', back[3] === odd && back.length === 6, JSON.stringify(back));
  ok('Linux: each argument quoted, % doubled, backslashes doubled for the string value', A.execArg('a%b') === '"a%%b"' && A.execArg('a\\b') === '"a\\\\\\\\b"' && A.execArg('$x') === '"\\\\$x"');
  fs.rmSync(entryFile, { force: true });
}

// 4. Linux, for real: the desktops' own readers and sh (where they are)
if (process.platform === 'linux') {
  const dir = path.join(tmp, 'real'), launcher = path.join(dir, 'odd dir $x "q" 100%', 'pangmote.sh'), out = path.join(dir, 'ran.json');
  fs.mkdirSync(path.dirname(launcher), { recursive: true });
  fs.writeFileSync(launcher, `#!/bin/sh\nexec "${process.execPath}" -e 'require("fs").writeFileSync(${JSON.stringify(out)}, JSON.stringify(process.argv.slice(1)))' -- "$@"\n`, { mode: 0o755 });
  const home = path.join(dir, 'config'), checks = path.join(path.dirname(launcher), 'resources', 'app', 'bundle', 'host', 'linux-launch.sh');
  fs.mkdirSync(path.dirname(checks), { recursive: true });
  fs.copyFileSync(path.join(__dirname, '..', 'host', 'linux-launch.sh'), checks); // the launcher's checks: this code's, which take GNOME on Wayland
  A.sync({ platform: 'linux', settings: { atLogin: 'host' }, configHome: home, execPath: path.join(path.dirname(launcher), 'pangmote'), launcher, iconDir: '' });
  const file = path.join(home, 'autostart', 'pangmote.desktop');
  const argv = execOf(fs.readFileSync(file, 'utf8'));
  const run = (sessionType, desktop = '') => {
    fs.rmSync(out, { force: true });
    spawnSync(argv[0], argv.slice(1), { env: { ...process.env, XDG_SESSION_TYPE: sessionType, XDG_CURRENT_DESKTOP: desktop }, timeout: 20000 });
    try { return JSON.parse(fs.readFileSync(out, 'utf8')); } catch { return null; }
  };
  const x11 = run('x11'), wl = run('wayland', 'KDE'), wlGnome = run('wayland', 'ubuntu:GNOME');
  ok('Linux: run through sh in an X11 session, the launcher gets --host --autostart', x11 && JSON.stringify(x11.slice(-2)) === '["--host","--autostart"]', JSON.stringify(x11));
  ok('Linux: in a Wayland session of another desktop nothing starts; GNOME on Wayland starts it', wl === null && wlGnome && JSON.stringify(wlGnome.slice(-2)) === '["--host","--autostart"]', JSON.stringify(wlGnome));
  {
    fs.writeFileSync(checks, '#!/usr/bin/env bash\n# Only X11 sessions are supported\n'); // a package from before
    A.sync({ platform: 'linux', settings: { atLogin: 'host' }, configHome: home, execPath: path.join(path.dirname(launcher), 'pangmote'), launcher, iconDir: '' });
    const old = execOf(fs.readFileSync(file, 'utf8'));
    const runOld = (sessionType, desktop) => { fs.rmSync(out, { force: true }); spawnSync(old[0], old.slice(1), { env: { ...process.env, XDG_SESSION_TYPE: sessionType, XDG_CURRENT_DESKTOP: desktop }, timeout: 20000 }); try { return JSON.parse(fs.readFileSync(out, 'utf8')); } catch { return null; } };
    const oldX11 = runOld('x11', 'ubuntu:GNOME'), oldGnome = runOld('wayland', 'ubuntu:GNOME');
    ok('Linux: with an older package\'s launcher GNOME on Wayland starts nothing either; X11 still starts it', oldGnome === null && oldX11 && JSON.stringify(oldX11.slice(-2)) === '["--host","--autostart"]', JSON.stringify({ oldX11, oldGnome }));
    fs.copyFileSync(path.join(__dirname, '..', 'host', 'linux-launch.sh'), checks);
    A.sync({ platform: 'linux', settings: { atLogin: 'host' }, configHome: home, execPath: path.join(path.dirname(launcher), 'pangmote'), launcher, iconDir: '' });
  }
  // systemd's generator (GNOME on systemd starts autostart entries through it): its unit's ExecStart.
  const gen = ['/usr/lib/systemd/user-generators/systemd-xdg-autostart-generator', '/lib/systemd/user-generators/systemd-xdg-autostart-generator'].find((f) => fs.existsSync(f));
  if (gen) {
    const units = path.join(dir, 'units');
    fs.mkdirSync(units, { recursive: true });
    const g = spawnSync(gen, [units, units, units], { env: { ...process.env, XDG_CONFIG_HOME: home, XDG_CONFIG_DIRS: path.join(dir, 'none') }, encoding: 'utf8', timeout: 20000 });
    const unit = fs.readdirSync(units, { recursive: true }).map(String).find((n) => /pangmote.*\.service$/.test(n));
    const text = unit ? fs.readFileSync(path.join(units, unit), 'utf8') : '';
    const m = /^ExecStart=:?(.*)$/m.exec(text);
    ok('Linux: systemd\'s xdg-autostart generator makes a unit of it', !!m, (g.stderr || '').trim().slice(0, 200) || unit || 'no unit');
    if (m) info('systemd ExecStart: ' + m[1]);
  } else info('systemd-xdg-autostart-generator is not installed here: not tried');
  // GLib (GNOME's own launch of desktop entries) runs it as a desktop would.
  const gio = spawnSync('sh', ['-c', 'command -v gio'], { encoding: 'utf8' }).stdout.trim();
  if (gio) {
    fs.rmSync(out, { force: true });
    spawnSync(gio, ['launch', file], { env: { ...process.env, XDG_SESSION_TYPE: 'x11' }, timeout: 20000 });
    let got = null;
    for (let i = 0; i < 50 && !got; i++) { spawnSync('sleep', ['0.1']); try { got = JSON.parse(fs.readFileSync(out, 'utf8')); } catch {} }
    ok('Linux: GLib (gio launch) reads the entry and starts the launcher with --host --autostart', got && JSON.stringify(got.slice(-2)) === '["--host","--autostart"]', JSON.stringify(got));
  } else info('gio is not installed here: not tried');
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${failed ? 'FAILED' : 'ALL PASS'} (${passed} passed, ${failed} failed)`);
process.exit(failed ? 1 : 0);
