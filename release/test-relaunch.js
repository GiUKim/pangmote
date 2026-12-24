// Starting again on Linux (host/relaunch.js, and the same few lines in app/boot.js) in plain Node: the new program
// comes once the old one is gone, with its arguments, and without Linux's "no new privileges", under which
// Chromium's setuid sandbox helper cannot work (Ubuntu 23.10 and later). Elsewhere Electron's own relaunch stays.
// node release/test-relaunch.js
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const R = require('../host/relaunch');
let failed = 0;
const ok = (name, good, detail = '') => { if (!good) failed++; console.log(`${good ? 'PASS' : 'FAIL'}  ${name}${good || !detail ? '' : `  (${detail})`}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const own = () => 'electron';
  for (const p of ['win32', 'darwin']) { const a = { relaunch: own }; R.patch(a, p); ok(`${p}: Electron's own relaunch stays`, a.relaunch === own); }
  { const a = { relaunch: own }; R.patch(a, 'linux'); const first = a.relaunch; R.patch(a, 'linux'); ok('Linux: replaced, once', first !== own && first.own === true && a.relaunch === first); }
  const boot = fs.readFileSync(path.join(__dirname, '..', 'app', 'boot.js'), 'utf8');
  ok("the app's shell waits with the same words", boot.includes(`'${R.AFTER}'`));

  if (process.platform === 'linux') {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pangmote relaunch '));
    const out = path.join(dir, 'out'), child = path.join(dir, 'child.js');
    fs.writeFileSync(child, `const s = require('fs').readFileSync('/proc/self/status', 'utf8'); require('fs').writeFileSync(${JSON.stringify(out)}, JSON.stringify({ args: process.argv.slice(2), nnp: /NoNewPrivs:\\s*(\\d)/.exec(s)[1], at: Date.now() }));`);
    const read = () => { try { return JSON.parse(fs.readFileSync(out, 'utf8')); } catch { return null; } };
    // The old program: lives for a while after it asked to be started again.
    const old = spawn(process.execPath, ['-e', `require(${JSON.stringify(path.join(__dirname, '..', 'host', 'relaunch.js'))}).again({ args: [${JSON.stringify(child)}, '--host', 'two words', "it's $HOME"] }); setTimeout(() => {}, 1200)`], { stdio: 'inherit' });
    let ended = 0; old.on('exit', () => { ended = Date.now(); });
    await sleep(700);
    ok('nothing is started while the old program runs', !read() && !ended);
    for (let i = 0; i < 60 && !read(); i++) await sleep(100);
    const got = read();
    ok('the new one comes once the old one ended', !!got && ended > 0 && got.at >= ended - 50, JSON.stringify({ got, ended }));
    ok('with its arguments as they were', !!got && JSON.stringify(got.args) === JSON.stringify(['--host', 'two words', "it's $HOME"]), JSON.stringify(got && got.args));
    ok('and free to gain privileges (the sandbox helper is setuid)', !!got && got.nnp === '0', String(got && got.nnp));
    // An old program that ended and that its parent has not collected yet does not hold the new one up.
    fs.rmSync(out, { force: true });
    const parent = spawn('/bin/sh', ['-c', 'sleep 0.3 & echo $!; exec sleep 6'], { stdio: ['ignore', 'pipe', 'inherit'] });
    const pid = Number(String(await new Promise((r) => parent.stdout.once('data', r))).trim());
    R.again({ pid, args: [child] });
    for (let i = 0; i < 30 && !read(); i++) await sleep(100);
    ok('one that ended but was not collected by its parent counts as gone', !!read() && fs.existsSync(`/proc/${pid}`));
    parent.kill();
    fs.rmSync(dir, { recursive: true, force: true });
  } else console.log('INFO  the restart itself is Linux only');
  console.log(failed ? `\n${failed} FAILED` : '\nALL PASS');
  process.exit(failed ? 1 : 0);
})();
