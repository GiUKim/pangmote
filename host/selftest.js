// `electron . --selftest`: runs the real client page against this host, entirely
// on this machine. Signaling goes through a relay on 127.0.0.1, no STUN is used,
// the client is view-only (no input is injected) and a throwaway key/profile is
// used. Nothing is sent to the internet. Output is English on purpose: Korean is
// garbled when PowerShell 5.1 pipes it.
const { BrowserWindow, nativeImage, screen } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const input = require('./input');

// --cursor-check: additionally verify, on the real screen, that hiding the host
// cursor removes it from the video. The cursor on this PC disappears for a few
// seconds while it runs, so it is not part of the default self-test.
const CURSOR_CHECK = process.argv.includes('--cursor-check');
// --shell-check: additionally run the client app's one-click layout on the real screens.
// Fullscreen windows cover every monitor of this PC for a few seconds.
const SHELL_CHECK = process.argv.includes('--shell-check');
// --input-check (Linux): real input through XTest into windows and a program the check opens itself
// (inputcheck.js). Meant for a virtual display (Xvfb): it moves the pointer, clicks and types.
const INPUT_CHECK = process.argv.includes('--input-check');
// --client-app-check: at the end, start the client app (client/main.js) as a program of its own on a
// loader that talks to this test's relay only, and wait until it shows the host's picture.
const CLIENT_APP_CHECK = process.argv.includes('--client-app-check');

// Minimal ntfy-compatible pub/sub: POST /topic, GET /topic/sse, GET /topic1,topic2/sse (several topics
// on one subscription, as ntfy.sh does: each message says the topic it came on).
// relayDrop: the test can have it lose messages on one topic, as the public relay now and then does: after
// `skip` messages there, the next `n` are taken (answered 200) and never passed on.
const relayDrop = { topic: '', skip: 0, n: 0, dropped: 0 };
// relayRefuse: the test can have it refuse what is sent on some topics with HTTP 429, as ntfy.sh refuses every
// message from an internet address that used up its day, and answer /v1/account (ntfy's, asked without an
// account) with `account`, or 404 while that is null (a relay without accounts).
const relayRefuse = { topics: new Set(), account: null, asked: 0 };
// relayTurn: what GET /turn answers (relay/turn.py: a name and password for the TURN server), 404 while it is null.
const relayTurn = { answer: null, asked: 0 };
// As ntfy does, a body over 4096 bytes (or one sent with a file name, `f`) is kept as an attachment: subscribers get
// `attachment.url` (GET /file/<id>.txt) and the message `m`, or ntfy's own words. relayCount: messages taken, by topic.
const relayCount = new Map();
const relayFiles = new Map();
exports.startRelay = () => new Promise((resolve) => {
  const subs = new Map();
  const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' };
  const srv = http.createServer((req, res) => {
    const parts = req.url.split('?')[0].split('/').filter(Boolean);
    const q = new URL(req.url, 'http://x').searchParams;
    if (req.method === 'OPTIONS') { res.writeHead(204, cors); res.end(); }
    else if (req.method === 'GET' && parts[0] === 'file' && parts.length === 2) {
      const body = relayFiles.get(parts[1]);
      if (body === undefined) { res.writeHead(404, cors); res.end(); }
      else { res.writeHead(200, { ...cors, 'Content-Type': 'text/plain; charset=utf-8' }); res.end(body); }
    } else if (req.method === 'GET' && parts.join('/') === 'turn') {
      relayTurn.asked++;
      if (!relayTurn.answer) { res.writeHead(404, cors); res.end(); }
      else { res.writeHead(200, { ...cors, 'Content-Type': 'application/json' }); res.end(JSON.stringify(relayTurn.answer)); }
    } else if (req.method === 'GET' && parts.join('/') === 'v1/account') {
      relayRefuse.asked++;
      if (!relayRefuse.account) { res.writeHead(404, cors); res.end(); }
      else { res.writeHead(200, { ...cors, 'Content-Type': 'application/json' }); res.end(JSON.stringify(relayRefuse.account)); }
    } else if (req.method === 'GET' && parts[1] === 'sse') {
      res.writeHead(200, { ...cors, 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      res.write(': open\n\n');
      const topics = parts[0].split(',').filter(Boolean);
      for (const t of topics) { if (!subs.has(t)) subs.set(t, new Set()); subs.get(t).add(res); }
      req.on('close', () => { for (const t of topics) subs.get(t).delete(res); });
    } else if (req.method === 'POST' && parts.length === 1) {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        if (relayRefuse.topics.has(parts[0])) {
          res.writeHead(429, { ...cors, 'Content-Type': 'application/json' });
          res.end('{"code":42908,"http":429,"error":"limit reached: daily message quota reached"}');
          return;
        }
        if (relayDrop.n > 0 && parts[0] === relayDrop.topic) {
          if (relayDrop.skip > 0) relayDrop.skip--;
          else { relayDrop.n--; relayDrop.dropped++; res.writeHead(200, cors); res.end('{}'); return; }
        }
        relayCount.set(parts[0], (relayCount.get(parts[0]) || 0) + 1);
        const id = Math.random().toString(36).slice(2, 14);
        let ev = { id, event: 'message', topic: parts[0], message: body };
        const fname = q.get('f') || q.get('filename');
        if (Buffer.byteLength(body) > 4096 || fname) {
          relayFiles.set(id + '.txt', body);
          const name = fname || 'attachment.txt';
          ev = { ...ev, message: q.get('m') || q.get('message') || `You received a file: ${name}`,
            attachment: { name, type: 'text/plain; charset=utf-8', size: Buffer.byteLength(body), url: `http://${req.headers.host}/file/${id}.txt` } };
        }
        for (const s of subs.get(parts[0]) || []) s.write(`data: ${JSON.stringify(ev)}\n\n`);
        res.writeHead(200, { ...cors, 'Content-Type': 'application/json' }); res.end(JSON.stringify(ev));
      });
    } else { res.writeHead(404, cors); res.end(); }
  });
  srv.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${srv.address().port}`));
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// A client app the test started, ended as a person ends it (its windows closed: Windows' taskkill without
// /F; SIGTERM elsewhere), not killed. On Windows Chromium writes the profile's "Local State", which holds
// the key safeStorage encrypts with, only then: a first run that is killed leaves no such file, and the
// next start cannot read what it stored (found when the second start could not read the token the first
// had been given). Killed only when it has not ended in 10 s.
async function quitGently(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const gone = new Promise((r) => child.once('exit', r));
  try {
    if (process.platform === 'win32') require('child_process').spawnSync('taskkill', ['/PID', String(child.pid)], { stdio: 'ignore', windowsHide: true });
    else child.kill('SIGTERM');
  } catch {}
  if (!(await Promise.race([gone.then(() => true), sleep(10000).then(() => false)]))) {
    try { child.kill(); } catch {}
    await Promise.race([gone, sleep(3000)]);
  }
  await sleep(500);
}
// The clipboard's text as it is, to be put back after a check that uses the clipboard: { mime: text },
// {} when it is empty, null when it holds anything but the allowed text types (the check is skipped
// then: that would be lost). Electron's clipboard is promise-based since Electron 44.
async function keepTextClipboard(allowed) {
  const { clipboard } = require('electron');
  try {
    const items = await clipboard.read();
    if (items.length > 1 || items.some((i) => i.types.some((t) => !allowed.includes(t)))) return null;
    const rec = {};
    for (const i of items) for (const t of i.types) rec[t] = await (await i.getType(t)).text();
    return rec;
  } catch { return null; }
}
async function restoreClipboard(rec) {
  const { clipboard, ClipboardItem } = require('electron');
  try { if (rec && Object.keys(rec).length) await clipboard.write([new ClipboardItem(rec)]); else clipboard.clear(); } catch (e) { console.error('putting the clipboard back', e.message); }
}
module.exports.keepTextClipboard = keepTextClipboard; // also for dragcheck.js
module.exports.restoreClipboard = restoreClipboard;

exports.run = async ({ cfg, buildClientHtml, buildLoaderHtml, app, offerFile, dragOut, closeDragFiles, listFolder, devices, deviceStore, accessLog, devicesChanged, pageKey, getClientApp, inputGuardHb, koreanKeyCame, caretFake, caretNow, lanSet, lanState }) => {
  const results = [];
  const check = (name, ok, detail) => { results.push(!!ok); console.log(`[selftest] ${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  - ' + detail : ''}`); };
  const info = (text) => console.log(`[selftest] INFO  ${text}`);
  // Pangmote at sign-in (autostart.js): an isolated run, and the client apps it starts, never write this PC's entry (the
  // Startup folder's Pangmote.lnk, ~/.config/autostart/pangmote.desktop). Looked at here and again at the end.
  const signIn = (() => {
    const p = require('./autostart').places({ appData: app.getPath('appData'), configHome: process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config') });
    const look = () => { if (!p) return 'none'; try { const st = fs.statSync(p.file); return `${st.size} bytes, ${new Date(st.mtimeMs).toISOString()}`; } catch { return 'none there'; } };
    return { start: look(), look };
  })();
  // The host page listens on its relay for the network, and that relay holds every route's topics (both ways): a client
  // that asks before then is answered 404 and rightly goes to the public relay (a relay opened again starts with the
  // topics it had, and the page sends the new ones a moment later).
  // only: whether the page has left the public relay too ("같은 망에서만").
  const lanReady = async (hw, only = false) => {
    for (let i = 0; i < 60; i++) {
      const st = lanState ? lanState().stats : null;
      const r = await hw.webContents.executeJavaScript('({ up: relayUp.lan, n: routes.size, main: !!chans.main })').catch(() => null);
      if (st && r && r.up && st.topics === 2 * r.n && r.main === !only) return true;
      await sleep(250);
    }
    return false;
  };

  // --frame-check: only presses from the client onto the host window's own frame (framecheck.js), then exit.
  // It injects input onto the host window for about fifteen seconds: the test VM, or with the person's agreement.
  if (process.argv.includes('--frame-check')) {
    if (process.platform !== 'win32') { info('--frame-check is Windows-only (elsewhere a window manager of its own runs the frames)'); return app.exit(0); }
    await sleep(1500);
    await require('./framecheck').run({ check, info, guardHb: inputGuardHb ? inputGuardHb() : null });
    const pass = results.length > 0 && results.every(Boolean);
    console.log(pass ? '[selftest] ALL PASS' : '[selftest] SOME FAILED');
    return app.exit(pass ? 0 : 1);
  }

  // --taskmgr-check: only Task Manager at the host's own level for real (host/taskmgr.js), then exit. A test PC (or with
  // the person's agreement): Task Manager windows open, come to the front and close on its screen for some seconds; no
  // input is injected. An elevated one is started the way Windows starts it at the PC (an administrator's account with
  // UAC on elevates it by itself), then the host's way closes it and opens one at this program's level; then once more
  // with none open. A Task Manager that is open already is left alone (it may be the person's): nothing is checked then.
  if (process.argv.includes('--taskmgr-check')) {
    if (process.platform !== 'win32') { info('--taskmgr-check is Windows-only'); return app.exit(0); }
    const TM = require('./taskmgr'), T = TM.T;
    if (T.find()) { info('a Task Manager is open already: left alone, nothing checked (close it and run again)'); return app.exit(1); }
    const until = async (test, ms) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) { const v = test(); if (v) return v; } return null; };
    require('child_process').spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'Start-Process taskmgr'], { stdio: 'ignore', windowsHide: true });
    const first = await until(() => T.find(), 10000);
    info(`Task Manager started as at the PC: ${first ? (first.above ? 'above this program (elevated)' : 'at this program\'s level (no elevation here: a standard account, or UAC off)') : 'no window'}`);
    const steps = [];
    const r1 = first ? await TM.open(process.env, (s) => steps.push(s)) : null;
    const after1 = T.find();
    if (r1) info(`Task Manager: ${r1.state} after ${r1.ms} ms${steps.length ? ', the client told: ' + steps.join() : ''}`);
    check('--taskmgr-check: an open Task Manager is replaced by one at this program\'s level (an elevated one closed first), brought to the front',
      !!first && !!r1 && r1.state === (first.above ? 'reopened' : 'front') && !!after1 && !after1.above,
      JSON.stringify({ first, r1, steps, after1 }));
    // A Task Manager that has just come up reads its messages late, at this level too: closed with the host's own wait.
    const shut = async (h) => { const t = Date.now(); T.close(h); const gone = await until(() => !T.find(), TM.CLOSE_WAIT); info(`the Task Manager it opened ${gone ? 'closed after ' + (Date.now() - t) + ' ms' : 'did not close'}`); };
    if (after1 && !after1.above) await shut(after1.hwnd);
    const r2 = !T.find() ? await TM.open() : null;
    if (r2) info(`Task Manager: ${r2.state} after ${r2.ms} ms`);
    const after2 = T.find();
    check('--taskmgr-check: with none open, Task Manager is started at this program\'s level (RunAsInvoker) and comes to the front',
      !!r2 && r2.state === 'opened' && !!after2 && !after2.above, JSON.stringify({ r2, after2 }));
    if (after2 && !after2.above) await shut(after2.hwnd);
    const left = T.find();
    if (left) info(`a Task Manager is still open (${left.above ? 'elevated' : 'this level'}): close it by hand`);
    const pass = results.length > 0 && results.every(Boolean);
    console.log(pass ? '[selftest] ALL PASS' : '[selftest] SOME FAILED');
    return app.exit(pass ? 0 : 1);
  }

  // --dragout-check: only a real drag out of a real Explorer window (dragcheck.js), then exit.
  // It injects input on this PC for about ten seconds, so it is opt-in and the user must agree first.
  if (process.argv.includes('--dragout-check') || process.argv.includes('--dropin-check')) {
    await sleep(2500); // let the host subscribe before a client window connects
    if (process.platform !== 'win32') {
      info('--dragout-check and --dropin-check are Windows-only (they drive real Explorer windows); on Linux see --input-check');
      return app.exit(0);
    }
    const dc = require('./dragcheck');
    if (process.argv.includes('--dragout-check')) await dc.run({ check, info, dragOut, closeDragFiles, cfg, buildClientHtml });
    if (process.argv.includes('--dropin-check')) await dc.runIn({ check, info, cfg, buildClientHtml });
    const pass = results.length > 0 && results.every(Boolean);
    console.log(pass ? '[selftest] ALL PASS' : '[selftest] SOME FAILED');
    return app.exit(pass ? 0 : 1);
  }

  // What keeps a remote host usable when something goes wrong (0.8.1): its messages in a file of its own, and
  // (Windows) the worker that frees the input thread from a window loop (inputguard.js; --frame-check tries it).
  { const f = path.join(app.getPath('userData'), 'host.log'), text = fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '';
    check('the host keeps its messages in host.log', /\[host\] start: version/.test(text), `${text.split('\n').length - 1} lines`); }
  if (process.platform === 'win32') {
    const hb = inputGuardHb ? inputGuardHb() : null, t1 = hb ? Atomics.load(hb, 0) : 0;
    await sleep(300);
    check('the input guard watches the input thread (Windows)', !!hb && Atomics.load(hb, 0) > t1, hb ? `heartbeat ${t1} -> ${Atomics.load(hb, 0)} ms` : 'not started');
  }

  // The DLLs (and winassist.exe, which runs as LocalSystem) in host/bin are built files that are
  // committed: each must be the one built from its source in native/ as it is now (native/build.js
  // records both). Not there in a packaged copy. Only Windows loads them, but the check is about the
  // repository and runs everywhere.
  for (const file of ['capture.dll', 'shellops.dll', 'winassist.exe']) {
    const name = file.replace(/\.\w+$/, '');
    const dll = path.join(__dirname, 'bin', file), src = path.join(__dirname, '..', 'native', name + '.cpp');
    if (!fs.existsSync(dll) || !fs.existsSync(src)) continue;
    const sha = (data) => require('crypto').createHash('sha256').update(data).digest('hex');
    let rec = {};
    try { rec = JSON.parse(fs.readFileSync(dll + '.json', 'utf8')); } catch {}
    const sameSrc = rec.sourceSha256 === sha(fs.readFileSync(src, 'utf8').replace(/\r\n/g, '\n'));
    const sameDll = rec.dllSha256 === sha(fs.readFileSync(dll));
    check(`host/bin/${file} is the one built from native/${name}.cpp`, sameSrc && sameDll,
      !sameSrc ? `native/${name}.cpp differs from what host/bin/${file} was built from: run native/build.js`
        : !sameDll ? `host/bin/${file} is not the file native/build.js recorded` : '');
  }

  // Pure coordinate mapping (no input is injected): two monitors side by side, 1080p then 1440p.
  {
    const virt = { x: 0, y: 0, width: 4480, height: 1440 };
    input.setMonitors([{ x: 0, y: 0, width: 1920, height: 1080 }, { x: 1920, y: 0, width: 2560, height: 1440 }]);
    const inside = input.target(1, 0.5, 0.5, virt), past = input.target(0, 1.25, 0.5, virt), far = input.target(0, -3, 0.5, virt);
    check('coordinates: drag continues onto the next monitor',
      inside && Math.abs(inside.px - (1920 + 0.5 * 2559)) < 1 && past && past.px > 1920 && past.px < 4480 && far && far.px === 0 && input.target(0, NaN, 0, virt) === null && input.target(5, 0.5, 0.5, virt) === null,
      `x=1.25 on monitor 1 -> desktop x ${past && Math.round(past.px)}`);
  }

  // Every loader handed out takes the client page in one 'app' reply of at most 40 signaling chunks
  // (signal.js: 4000 characters each from 2026-12-01, 3000 before, of the deflated and encrypted message; loaders
  // from then on take it as one attachment instead). A page that grew past that would leave every client that is
  // older unable to start, so stay well below it.
  {
    const html = buildClientHtml();
    const msg = JSON.stringify({ t: 'app', sid: 'x'.repeat(22), ts: Date.now(), hash: 'h'.repeat(20), html });
    const sealed = require('zlib').deflateRawSync(Buffer.from(msg, 'utf8')).length + 28; // + IV and tag
    const chunks = Math.ceil(Math.ceil((sealed * 4) / 3) / 4000);
    check('the client page fits in what every handed-out loader accepts (40 chunks), with room to spare', chunks <= 36,
      `${(html.length / 1024).toFixed(0)} KB, ${chunks} of 40 chunks`);
  }

  // Keys: a numpad key goes as what the client's NumLock made of it (a digit, or End/an arrow), keys
  // of Japanese and Brazilian keyboards and F17-F24 exist, shortcuts the host presses itself go as
  // virtual keys (layout-independent), and a modifier the person holds is lifted around them.
  {
    const R = [{ x: 0, y: 0, width: 1920, height: 1080 }];
    const seq = (r) => r.log.filter((e) => e.key).map((e) => (e.up ? '-' : '+') + e.key).join(' ');
    const tapped = input.simulate(R, [{ t: 'kd', c: 'ShiftLeft', k: 'Shift' }], () => input.tap(['ControlLeft', 'KeyC']));
    const ctrlHeld = input.simulate(R, [{ t: 'kd', c: 'ControlLeft', k: 'Control' }], () => input.tap(['ControlLeft', 'KeyV']));
    let keys = 'not Windows';
    if (process.platform === 'win32') {
      const w = require('./platform/win32');
      const k = (c, n, s) => { const x = w.keyOf(c, n, s); return x ? (x.vk ? 'vk' + x.vk.toString(16) : 'sc' + x.scan.toString(16) + (x.flags & 1 ? 'e' : '')) : 'none'; };
      keys = [k('Numpad1', '1'), k('Numpad1', 'End'), k('Numpad5', 'Clear'), k('NumpadDecimal', ','), k('IntlRo', '/'), k('F20', 'F20'), k('KeyC', 'c', true), k('Escape', '', true)].join(' ');
    }
    check('keys: numpad as the client meant it, the extra keys, shortcuts the host presses and modifiers held around them',
      seq(tapped) === '+ShiftLeft -ShiftLeft +ControlLeft +KeyC -KeyC -ControlLeft +ShiftLeft' && seq(ctrlHeld) === '+ControlLeft +KeyV -KeyV'
        && (process.platform !== 'win32' || keys === 'vk61 sc4fe vkc vk6e sc73 vk83 vk43 vk1b'),
      `${seq(tapped)} | ${seq(ctrlHeld)} | ${keys}`);
  }

  // Mouse buttons: a release that got lost on the way is made up for by the next move, which says
  // what the client's pointer really holds. Nothing is injected: input.simulate records what would be.
  {
    const R = [{ x: 0, y: 0, width: 1920, height: 1080 }], MF = input.MF;
    const count = (r, bits) => r.log.filter((e) => e.mouse & bits).length, UP = MF.LU | MF.RU | MF.MU | MF.XU, DOWN = MF.LD | MF.RD | MF.MD | MF.XD;
    const at = (t, x, extra) => ({ t, d: 0, x, y: 0.5, ...extra });
    const lost = input.simulate(R, [at('md', 0.5, { b: 0 }), at('mm', 0.6, { h: 1 }), at('mm', 0.7, { h: 0 }), at('mm', 0.8, { h: 0 })]);
    const normal = input.simulate(R, [at('md', 0.5, { b: 0 }), at('mm', 0.6, { h: 1 }), at('mu', 0.6, { b: 0 }), at('mm', 0.7, { h: 0 })]);
    const right = input.simulate(R, [at('md', 0.5, { b: 2 }), at('mm', 0.6), at('mm', 0.7, { h: 1 })]);
    const never = input.simulate(R, [at('mm', 0.5, { h: 7 })]);
    check('a lost button release is made up for by the next move, nothing is ever pressed by it',
      count(lost, UP) === 1 && lost.held === 0 && lost.released === 1 && count(normal, UP) === 1 && normal.released === 0 &&
      count(right, MF.RU) === 1 && right.held === 0 && count(never, DOWN) === 0,
      `lost: ${count(lost, UP)} up, normal: ${count(normal, UP)} up, right button: ${count(right, MF.RU)} up, presses from a move: ${count(never, DOWN)}`);
  }

  // A press on the host's own window frame is never injected (Windows would hold the injecting thread in a loop
  // until a release only that thread could inject: remote control stopped, 2026-11-16); what it means is done
  // instead. A stand-in for the frame: the right fifth of the screen is a window's title bar (x 0.8-0.9),
  // its minimize button (0.9-0.95) and its close button (above 0.95); the rest is a page.
  {
    const R = [{ x: 0, y: 0, width: 1920, height: 1080 }], MF = input.MF;
    const at = (t, x, extra) => ({ t, d: 0, x, y: 0.5, ...extra });
    const frame = (px) => (px < 0.8 * 1919 ? null : { hwnd: 7, hit: px < 0.9 * 1919 ? 'caption' : px < 0.95 * 1919 ? 'min' : 'close' });
    const run = (msgs) => input.simulate(R, msgs, null, { ownFrame: frame });
    const pressed = (r) => r.log.filter((e) => e.mouse & (MF.LD | MF.LU | MF.RD | MF.RU | MF.MD | MF.MU)).length;
    const acts = (r) => r.log.filter((e) => e.frame).map((e) => e.frame).join(',');
    const min = run([at('md', 0.92, { b: 0 }), at('mu', 0.92, { b: 0 })]);
    const away = run([at('md', 0.92, { b: 0 }), at('mm', 0.5, { h: 1 }), at('mu', 0.5, { b: 0 })]);
    const drag = run([at('md', 0.85, { b: 0 }), at('mm', 0.86, { h: 1 }), at('mm', 0.87, { h: 1 }), at('mu', 0.87, { b: 0 })]);
    const dbl = run([at('md', 0.85, { b: 0 }), at('mu', 0.85, { b: 0 }), at('md', 0.85, { b: 0 }), at('mu', 0.85, { b: 0 })]);
    const right = run([at('md', 0.85, { b: 2 }), at('mu', 0.85, { b: 2 })]);
    const both = run([at('md', 0.85, { b: 0 }), at('md', 0.85, { b: 2 }), at('mu', 0.85, { b: 2 }), at('mu', 0.85, { b: 0 })]);
    const lost = run([at('md', 0.97, { b: 0 }), at('mm', 0.97, { h: 0 }), at('md', 0.5, { b: 0 }), at('mu', 0.5, { b: 0 })]);
    const page = run([at('md', 0.5, { b: 0 }), at('mu', 0.5, { b: 0 })]);
    const moved = drag.log.filter((e) => e.frame === 'move').map((e) => e.dx);
    check('a press on the host\'s own window frame is not injected: its buttons, title bar and double click act instead',
      pressed(min) + pressed(away) + pressed(drag) + pressed(dbl) + pressed(right) + pressed(both) === 0 && acts(min) === 'activate,min' && acts(away) === 'activate' &&
      acts(drag) === 'activate,move,move' && moved[1] > moved[0] && acts(dbl) === 'activate,activate,max' && acts(right) === '' && acts(both) === 'activate' &&
      pressed(lost) === 2 && acts(lost) === 'activate' && pressed(page) === 2 && acts(page) === '' && [min, drag, both, lost, page].every((r) => r.held === 0),
      `min: ${acts(min)}; let go elsewhere: ${acts(away)}; title bar drag: ${acts(drag)} (${moved.join(',')} px); double click: ${acts(dbl)}; right button: '${acts(right)}'; both: ${acts(both)}; ` +
      `injected presses and releases on the frame: ${pressed(min) + pressed(away) + pressed(drag) + pressed(dbl) + pressed(right) + pressed(both)}; a click in the page after a lost release: ${pressed(lost)}; in the page: ${pressed(page)}`);
  }

  // A window of a program running as administrator in front (Task Manager opened from the client, the CS report of
  // 2026-11-30): Windows drops every injected input meanwhile, releases too, and keys held when it came up stayed held.
  // A stand-in says when one is in front ({ t: 'front' }) and that a press at the left half of the screen lands on
  // another window, which then comes to the front; the right half is the elevated window.
  {
    const R = [{ x: 0, y: 0, width: 1920, height: 1080 }], MF = input.MF;
    const at = (t, x, extra) => ({ t, d: 0, x, y: 0.5, ...extra });
    const k = (t, c) => ({ t, c, k: c });
    const run = (msgs, then, el = { on: false, leave: (px) => px < 960 }) => ({ ...input.simulate(R, msgs, then && (() => then(el)), { elevated: el }), el });
    const seq = (r) => r.log.map((e) => (e.key ? (e.up ? '-' : '+') + e.key : e.mouse ? (e.mouse & MF.MOVE ? 'move' : e.mouse & (MF.LD | MF.RD) ? 'press' : 'release') : e.elevated ? 'elev:' + e.elevated + (e.ok === false ? '-no' : '') : '?')).join(' ');
    // Ctrl+Shift+Esc opens it; the releases come while it is in front; a key, a press on it and a move do nothing; once it
    // is gone, the first message lets go of the three keys before anything else.
    const held = run([k('kd', 'ControlLeft'), k('kd', 'ShiftLeft'), k('kd', 'Escape'), { t: 'front', above: true }, k('ku', 'Escape'), k('ku', 'ShiftLeft'), k('ku', 'ControlLeft'),
      at('mm', 0.7), k('kd', 'KeyA'), k('ku', 'KeyA'), at('md', 0.7, { b: 0 }), at('mu', 0.7, { b: 0 }), at('mw', 0.7, { dy: 120 }), { t: 'text', s: 'x' }, { t: 'front', above: false }, at('mm', 0.6)]);
    // A press on another window brings it to the front and goes in, with its release.
    const away = run([{ t: 'front', above: true }, at('md', 0.2, { b: 0 }), at('mu', 0.2, { b: 0 }), k('kd', 'KeyB'), k('ku', 'KeyB')]);
    // A button held when it came up is let go once it is gone, also when the session's reset came meanwhile; Alt with a key of no meaning first.
    const alt = run([k('kd', 'AltLeft'), at('md', 0.2, { b: 2 }), { t: 'front', above: true }, { t: 'reset' }, at('mm', 0.7, { h: 0 })], (el) => { el.on = false; input.tick(); });
    // Still in front at the end: nothing let go yet; the client's 최소화.
    const kept = run([k('kd', 'ControlLeft'), { t: 'front', above: true }, k('ku', 'ControlLeft'), { t: 'elevmin' }]);
    // Behind another window (the right half): a press on it brings it to the front instead of going in (Windows would
    // drop it), its release goes nowhere; a press on the other window then gets away from it again.
    const behind = run([at('md', 0.7, { b: 0 }), at('mu', 0.7, { b: 0 }), at('md', 0.2, { b: 0 }), at('mu', 0.2, { b: 0 })], null,
      { on: false, leave: (px) => px < 960, raise: (px) => px >= 960 });
    check('a window running as administrator in front: nothing is injected into it, a press elsewhere brings that window forward, keys held meanwhile are let go once it is gone',
      seq(held) === '+ControlLeft +ShiftLeft +Escape elev:leave-no -Escape -ShiftLeft -ControlLeft move' && held.said.join() === 'elevated,elevated,elevated,elevated' && held.held === 0 &&
      seq(away) === 'elev:leave move press move release +KeyB -KeyB' && away.said.length === 0 &&
      seq(alt) === '+AltLeft move press +mask -AltLeft release' && alt.held === 0 && alt.kept.keys.length === 0 &&
      seq(kept) === '+ControlLeft elev:min' && kept.kept.keys.join() === 'ControlLeft' &&
      seq(behind) === 'elev:raise elev:leave move press move release' && behind.said.join() === 'elevated' && behind.held === 0,
      `held: ${seq(held)} (said ${held.said.join() || 'nothing'}); away: ${seq(away)}; alt: ${seq(alt)}; still in front: ${seq(kept)}, kept ${kept.kept.keys.join() || 'nothing'}; ` +
      `behind another window: ${seq(behind)} (said ${behind.said.join() || 'nothing'})`);

    // Ctrl+Shift+Esc (Windows, host/taskmgr.js): the Escape is not pressed, main is told to open Task Manager at this
    // program's level (Windows would start an elevated one, out of reach); its release and a held Escape's repeats go
    // nowhere, Ctrl and Shift go and come. Not with Alt or the Windows key held, nor where it is off (other systems, the
    // lock screen); also while an elevated window holds the keys back. { t: 'taskmgr' } asks for the same.
    const tmRun = (msgs, on = true, el) => input.simulate(R, msgs, null, { taskmgr: on, elevated: el || { on: false } });
    const combo = [k('kd', 'ControlLeft'), k('kd', 'ShiftLeft'), k('kd', 'Escape'), k('kd', 'Escape'), k('ku', 'Escape'), k('ku', 'ShiftLeft'), k('ku', 'ControlLeft')];
    const tmSeq = (r) => r.log.map((e) => (e.taskmgr ? 'taskmgr' : e.key ? (e.up ? '-' : '+') + e.key : '?')).join(' ');
    const tmOn = tmRun(combo), tmOff = tmRun(combo, false);
    const tmAlt = tmRun([k('kd', 'AltLeft'), ...combo, k('ku', 'AltLeft')]);
    const tmRight = tmRun([k('kd', 'ControlRight'), k('kd', 'ShiftRight'), k('kd', 'Escape'), k('ku', 'Escape'), k('ku', 'ShiftRight'), k('ku', 'ControlRight')]);
    const tmElev = tmRun([{ t: 'front', above: true }, k('kd', 'ControlLeft'), k('kd', 'ShiftLeft'), k('kd', 'Escape'), k('ku', 'Escape'), k('ku', 'ShiftLeft'), k('ku', 'ControlLeft')], true, { on: false });
    const tmAsk = tmRun([{ t: 'taskmgr' }]), tmAskOff = tmRun([{ t: 'taskmgr' }], false);
    const tmAgain = tmRun([...combo, ...combo]);
    check('Ctrl+Shift+Esc opens Task Manager at the host\'s own level: the Escape is not pressed and main is told (once per press); not with Alt held, not where it is off; also while an elevated window holds the keys back',
      tmSeq(tmOn) === '+ControlLeft +ShiftLeft taskmgr -ShiftLeft -ControlLeft' && tmOn.said.join() === 'taskmgr' && tmOn.held === 0 &&
      tmSeq(tmOff) === '+ControlLeft +ShiftLeft +Escape +Escape -Escape -ShiftLeft -ControlLeft' && tmOff.said.length === 0 &&
      tmSeq(tmAlt) === '+AltLeft +ControlLeft +ShiftLeft +Escape +Escape -Escape -ShiftLeft -ControlLeft -AltLeft' && tmAlt.said.length === 0 &&
      tmSeq(tmRight) === '+ControlRight +ShiftRight taskmgr -ShiftRight -ControlRight' && tmRight.said.join() === 'taskmgr' &&
      tmSeq(tmElev) === 'taskmgr' && tmElev.said.join() === 'elevated,elevated,taskmgr' && tmElev.kept.keys.length === 0 &&
      tmAsk.said.join() === 'taskmgr' && tmAskOff.said.length === 0 && tmSeq(tmAgain) === '+ControlLeft +ShiftLeft taskmgr -ShiftLeft -ControlLeft +ControlLeft +ShiftLeft taskmgr -ShiftLeft -ControlLeft',
      `on: ${tmSeq(tmOn)} (said ${tmOn.said.join()}); off: ${tmSeq(tmOff)}; Alt: ${tmSeq(tmAlt)}; right keys: ${tmSeq(tmRight)}; elevated in front: ${tmSeq(tmElev)} (said ${tmElev.said.join()}); ` +
      `asked: ${tmAsk.said.join() || 'nothing'} / off ${tmAskOff.said.join() || 'nothing'}; twice: ${tmSeq(tmAgain)}`);
  }

  // Input that runs away (input.js stormed): a connection that comes back on itself, which a browser cannot be
  // told of, sends the same key or click again and again, as fast as the connection carries it. A person typing
  // fast, a held key (it repeats without being let go) and a phone's keyboard (a word deleted as many Backspaces at
  // once) must not trip it; 45 presses of one key or 30 clicks within 3 s do: input stops for 5 s (30 s the next
  // time within a minute), what is held is let go, moves still go. The dry run has a clock of its own ('wait').
  {
    const R = [{ x: 0, y: 0, width: 1920, height: 1080 }], MF = input.MF;
    const at = (t, x, extra) => ({ t, d: 0, x, y: 0.5, ...extra });
    const pair = (c, extra) => [{ t: 'kd', c, k: c, ...extra }, { t: 'ku', c, k: c, ...extra }];
    const rep = (n, f) => Array.from({ length: n }, (_, i) => f(i)).flat();
    const downs = (r, c) => r.log.filter((e) => e.key && !e.up && (!c || e.key === c)).length;
    const ups = (r, c) => r.log.filter((e) => e.key && e.up && e.key === c).length;
    const count = (r, bits) => r.log.filter((e) => e.mouse & bits).length;
    const typing = input.simulate(R, rep(300, (i) => [...pair('Key' + String.fromCharCode(65 + (i % 26))), { t: 'wait', ms: 10 }])); // 100 keys a second
    const held = input.simulate(R, [...rep(200, () => [{ t: 'kd', c: 'KeyA', k: 'a' }, { t: 'wait', ms: 15 }]), { t: 'ku', c: 'KeyA', k: 'a' }]);
    const phone = input.simulate(R, rep(120, () => pair('Backspace', { s: 1 })));
    const fastKey = input.simulate(R, rep(40, () => [...pair('KeyA'), { t: 'wait', ms: 70 }]));
    const fastClicks = input.simulate(R, rep(25, () => [at('md', 0.5, { b: 0 }), at('mu', 0.5, { b: 0 }), { t: 'wait', ms: 100 }]));
    const people = [typing, held, phone, fastKey, fastClicks];
    const keyStorm = input.simulate(R, [{ t: 'kd', c: 'ShiftLeft', k: 'Shift' }, ...rep(60, () => [...pair('KeyA'), { t: 'wait', ms: 5 }]), at('mm', 0.3), ...pair('KeyB')]);
    const clickStorm = input.simulate(R, [...rep(40, () => [at('md', 0.5, { b: 0 }), at('mu', 0.5, { b: 0 }), { t: 'wait', ms: 5 }]), at('md', 0.5, { b: 0 })]);
    const again = input.simulate(R, [...rep(45, () => pair('KeyA')), { t: 'wait', ms: 6000 }, ...pair('KeyB'), ...rep(45, () => pair('KeyA'))]);
    check('input that runs away (the same key or click again and again) stops input for a while; a person\'s typing, a held key, a phone\'s keyboard and fast clicking do not',
      people.every((r) => r.said.length === 0) && downs(typing) === 300 && downs(held) === 200 && downs(phone) === 120 && downs(fastKey) === 40 && count(fastClicks, MF.LD) === 25 &&
      keyStorm.said.join() === 'storm' && keyStorm.pause === 5000 && downs(keyStorm, 'KeyA') === 45 && downs(keyStorm, 'KeyB') === 0 && ups(keyStorm, 'ShiftLeft') === 1 && ups(keyStorm, 'KeyA') === 45 && count(keyStorm, MF.MOVE) === 1 &&
      clickStorm.said.join() === 'storm' && count(clickStorm, MF.LD) === 30 && count(clickStorm, MF.LU) === 30 && clickStorm.held === 0 &&
      again.said.join() === 'storm,storm' && again.pause === 30000 && downs(again, 'KeyB') === 1,
      `a person: ${people.map((r) => r.said.length).join('/')} trips (typing ${downs(typing)} keys, held ${downs(held)}, phone ${downs(phone)}, one key 40 times ${downs(fastKey)}, clicks ${count(fastClicks, MF.LD)}); ` +
      `key storm: ${keyStorm.said.join() || 'none'}, ${keyStorm.pause} ms, KeyA pressed ${downs(keyStorm, 'KeyA')} and let go ${ups(keyStorm, 'KeyA')}, KeyB ${downs(keyStorm, 'KeyB')}, Shift let go ${ups(keyStorm, 'ShiftLeft')}, moves ${count(keyStorm, MF.MOVE)}; ` +
      `click storm: ${clickStorm.said.join() || 'none'}, ${count(clickStorm, MF.LD)} down/${count(clickStorm, MF.LU)} up; again within a minute: ${again.said.join()}, ${again.pause} ms, a key between ${downs(again, 'KeyB')}`);
  }

  // Picture of an app-specific cursor (read-only; uses the standard arrow as a stand-in).
  if (input.wayland) {
    info('cursor picture extraction skipped: GNOME on Wayland gives no cursor picture yet (the client shows its own pointer)');
  } else if (process.platform === 'linux') {
    // X11: the picture of the cursor shown right now, through XFixes (named or not).
    const st = input.cursorState(), b = input.cursorBitmap(st.handle != null ? st.handle : Number(st.key));
    const url = b ? nativeImage.createFromBitmap(b.bgra, { width: b.width, height: b.height }).toDataURL() : '';
    check('cursor picture extraction (X11, XFixes)', b && b.width > 0 && b.height > 0 && b.hx < b.width && b.hy < b.height && url.startsWith('data:image/png;base64,'),
      b ? `${b.width}x${b.height}, hotspot ${b.hx},${b.hy}, ${st.name ? 'named "' + st.name + '"' : 'no standard name (sent as a picture)'}` : `none (${input.viewOnlyReason() || 'no XFixes cursor image'})`);
  } else if (process.platform !== 'win32') {
    info('cursor picture extraction skipped: Windows and Linux only');
  } else {
    const koffi = require('koffi');
    const user32 = koffi.load('user32.dll');
    // 32x32, opaque white, hotspot (3,4)
    const made = user32.func('CreateCursor', 'uintptr_t', ['uintptr_t', 'int', 'int', 'int', 'int', 'uint8*', 'uint8*'])(0, 3, 4, 32, 32, Buffer.alloc(128, 0x00), Buffer.alloc(128, 0xff));
    const b = made ? input.cursorBitmap(made) : null;
    if (made) user32.func('DestroyCursor', 'bool', ['uintptr_t'])(made);
    const url = b ? nativeImage.createFromBitmap(b.bgra, { width: b.width, height: b.height }).toDataURL() : '';
    check('cursor picture extraction', b && b.width === 32 && b.hx === 3 && b.hy === 4 && b.bgra[3] === 255 && b.bgra[0] > 200 && url.startsWith('data:image/png;base64,'), b ? `${b.width}x${b.height}, hotspot ${b.hx},${b.hy}` : 'null');
    const dump = process.argv.find((a) => a.startsWith('--dump-cursor='));
    if (dump && b) fs.writeFileSync(dump.split('=')[1], nativeImage.createFromBitmap(b.bgra, { width: b.width, height: b.height }).resize({ width: b.width * 6, quality: 'nearest' }).toPNG());
  }

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pangmote-client-'));
  const file = path.join(dir, 'client.html');
  fs.writeFileSync(file, buildClientHtml());
  await sleep(2500); // let the host subscribe first
  const hostWin = BrowserWindow.getAllWindows()[0];
  // The native capturer sends a picture only when the screen changes (and then repeats it for about a
  // second). A display where nothing moves - a virtual one (Xvfb) with this test's windows hidden, or a
  // real monitor nobody is working on while the test runs - gives no frames at all, and the checks that
  // count frames failed now and then (seen on a PC with two monitors, one of them idle). So a small
  // counter in a corner of every display keeps each picture moving, as a person's screen would. It
  // takes no focus and no clicks.
  const ticks = [];
  for (const d of screen.getAllDisplays()) {
    const b = d.bounds;
    const tick = new BrowserWindow({ x: b.x + b.width - 70, y: b.y + b.height - 34, width: 64, height: 28, frame: false, focusable: false, skipTaskbar: true,
      resizable: false, alwaysOnTop: true, show: false, backgroundColor: '#202830', webPreferences: { backgroundThrottling: false } });
    tick.setIgnoreMouseEvents(true);
    await tick.loadURL('data:text/html,' + encodeURIComponent('<body style="margin:0;font:16px monospace;color:#9cf;background:#202830;overflow:hidden">'
      + '<span id="n"></span><script>let i = 0; setInterval(() => { n.textContent = String(i++ % 10000).padStart(4, "0"); }, 50);</script></body>'));
    tick.showInactive();
    ticks.push(tick);
  }
  const w = new BrowserWindow({ show: false, width: 1280, height: 720, webPreferences: { backgroundThrottling: false } });
  await w.loadFile(file, { hash: `k=${cfg.key}&auto&ro` });
  const js = (code) => w.webContents.executeJavaScript(code);
  const state = () => js(`({ ...window.__rd, sel: mainView.sel, fit: mainView.fit, view: lastView, panes: mainView.panes.length, empty: document.getElementById('empty').style.display === 'flex',
    mons: monitors.map((m) => ({ w: m.width, h: m.height })),
    cursorCss: mainView.panes[0] ? mainView.panes[0].video.style.cursor : '' })`);
  const until = async (pred, secs) => {
    let s;
    for (let i = 0; i < secs; i++) { await sleep(1000); s = await state(); try { if (pred(s)) return [true, s]; } catch {} }
    return [false, s];
  };
  const key = (code) => js(`window.dispatchEvent(new KeyboardEvent('keydown', { code: '${code}', key: '${code}', ctrlKey: true, altKey: true, bubbles: true, cancelable: true })),
    window.dispatchEvent(new KeyboardEvent('keyup', { code: '${code}', key: '${code}', ctrlKey: true, altKey: true, bubbles: true, cancelable: true }))`);
  const width = (res) => Number(String(res || '').split('x')[0]) || 0;
  const onlyFps = (x, idx) => Object.entries(x.fps).every(([i, f]) => (Number(i) === idx ? f > 0 : f === 0));

  try {
    let [ok, s] = await until((x) => x.state === 'connected' && x.frames > 60, 40);
    check('connect and receive video', ok, ok ? `${s.monitors} monitor(s): ${s.mons.map((m) => m.w + 'x' + m.h).join(', ')}` : JSON.stringify(s));
    if (!ok) throw new Error('no connection');
    const N = s.monitors;

    // The host window's word on updates of the installed app (showUpdate in host.js), with made-up ones:
    // one on offer can be put off, a required one cannot, one that needs a new package says so.
    {
      const r = await hostWin.webContents.executeJavaScript(`(() => {
        const vis = (id) => getComputedStyle(document.getElementById(id)).display !== 'none', text = (id) => document.getElementById(id).textContent;
        const base = { version: '1.0.0', installed: true, rolledBack: [], error: '', checkedAt: 0, progress: 0 }, notes = { ko: ['고친 것 하나'], en: [] };
        const offer = (version, required, kind) => showUpdate({ ...base, state: 'available', available: { version, required, kind, notes, size: 500000 } });
        const out = {};
        showUpdate({ ...base, state: 'idle', available: null });
        out.none = !vis('upd') && text('ver') === 'v1.0.0';
        offer('1.0.1', false, 'bundle');
        out.offered = vis('upd') && /1\\.0\\.1/.test(text('updTitle')) && vis('updGo') && vis('updLater') && text('updNotes').includes('고친 것 하나');
        document.getElementById('updLater').click();
        offer('1.0.1', false, 'bundle');
        out.putOff = !vis('upd');
        offer('1.0.2', true, 'bundle');
        out.required = vis('upd') && /중요/.test(text('updTitle')) && !vis('updGo') && !vis('updLater');
        offer('2.0.0', false, 'package');
        out.newPackage = vis('upd') && vis('updGo') && /내려받기/.test(text('updGo'));
        // "업데이트 확인" (the answer of a check the person asked for, without the feed): up to date, the
        // feed not reached, and an update that was put off shown again.
        showUpdate({ ...base, state: 'idle', available: null });
        out.checkButton = vis('updCheck');
        updateChecked({ ...base, state: 'idle', available: null, checkedAt: 1 });
        out.upToDate = /최신/.test(text('updMsg')) && !vis('upd');
        updateChecked({ ...base, state: 'idle', available: null, error: 'latest.json: HTTP 404' });
        out.checkFailed = /확인하지 못했습니다/.test(text('updMsg'));
        offer('1.0.3', false, 'bundle');
        document.getElementById('updLater').click();
        updateChecked({ ...base, state: 'available', available: { version: '1.0.3', required: false, kind: 'bundle', notes, size: 500000 } });
        out.putOffShownWhenAsked = vis('upd') && /1\\.0\\.3/.test(text('updTitle')) && text('updMsg') === '';
        showUpdate({ ...base, installed: false, state: 'none', available: null });
        out.fromSource = !vis('upd') && /소스/.test(text('ver')) && !vis('updCheck');
        // "나가기" (back to the start screen): shown where main says there is one, never in an isolated run.
        showUpdate({ ...base, state: 'idle', available: null, startScreen: true });
        out.exitShown = vis('exitStart');
        showUpdate({ ...base, state: 'idle', available: null, startScreen: false });
        out.exitHidden = !vis('exitStart');
        updateLater = '';
        document.getElementById('updMsg').textContent = '';
        return api.update.status().then((u) => { showUpdate(u); out.isolatedNoExit = u.startScreen === false && !vis('exitStart'); return api.startScreen(); })
          .then((opened) => { out.isolatedOpensNothing = opened === false; return out; });
      })()`);
      check('the host window shows an update on offer, lets it be put off, says when one is required or needs a new package, and checks when asked (its check-for-updates button); its "나가기" shows only where there is a start screen, never in an isolated run', Object.values(r).every(Boolean), JSON.stringify(r));
    }

    // The log's 복사 button (host.js copyLog, with a stand-in for the clipboard): out of sight until the pointer is on the
    // log card, it hands over everything the log shows and says whether that worked, then goes back.
    {
      const r = await hostWin.webContents.executeJavaScript(`(async () => {
        const b = document.getElementById('logCopy'), out = {}, real = copyLog, wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const look = () => getComputedStyle(b);
        b.style.transition = 'none'; // the computed opacity without the fade
        out.hiddenAtRest = look().opacity === '0' && look().pointerEvents === 'none';
        out.shownOnHover = [...document.styleSheets].some((sh) => [...sh.cssRules].some((r) => (r.selectorText || '').includes('#logCard:hover #logCopy')));
        let got = null;
        copyLog = (text) => { got = text; return Promise.resolve(true); };
        const all = document.getElementById('log').textContent; // read in the click's own tick: a line may come in after it
        b.click(); await wait(50);
        out.copiedAll = all.length > 0 && got === all;
        out.saysCopied = b.textContent === t('복사됨') && look().opacity === '1';
        copyLog = () => Promise.resolve(false);
        b.click(); await wait(50);
        out.saysFailed = b.textContent === t('복사하지 못했습니다');
        await wait(1700);
        out.backAtRest = b.textContent === t('복사') && look().opacity === '0';
        copyLog = real; b.style.transition = '';
        return out;
      })()`);
      check('the host window\'s log has a copy button that shows while the pointer is on the log, hands over everything the log shows and says whether that worked', Object.values(r).every(Boolean), JSON.stringify(r));
    }

    // The problem report (host.js openReport, main.js problemReport, host/report.js): the log card's 문제 보고서 opens it in
    // a dialog, with the versions, the system, this host window's view of the session and the tail of host.log, and
    // nothing that lets anyone in or says who the person is; 복사 hands over what is shown (a stand-in for the
    // clipboard), Escape closes it. The client's 진단 then asks for the same over the session's channel and shows it
    // after its own part, which has the steps of the connection.
    {
      const { out, text } = await hostWin.webContents.executeJavaScript(`(async () => {
        const out = {}, wait = (ms) => new Promise((r) => setTimeout(r, ms)), box = document.getElementById('report'), ta = document.getElementById('reportText');
        out.hiddenAtRest = box.style.display === 'none';
        document.getElementById('reportBtn').click();
        out.opens = box.style.display === 'flex';
        for (let i = 0; i < 100 && !/^Pangmote problem report/.test(ta.value); i++) await wait(100);
        const text = ta.value;
        let got = null;
        const real = copyReport;
        copyReport = (x) => { got = x; return Promise.resolve(true); };
        document.getElementById('reportCopy').click(); await wait(50);
        out.copiesWhatIsShown = got === text && document.getElementById('reportMsg').textContent === t('복사됨');
        copyReport = real;
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        out.escapeCloses = box.style.display === 'none';
        return { out, text };
      })()`);
      const low = text.toLowerCase(), who = os.userInfo().username, pc = os.hostname();
      const leaks = {
        key: text.includes(cfg.key),
        home: low.includes(os.homedir().toLowerCase()) || low.includes(os.homedir().replace(/\\/g, '/').toLowerCase()),
        user: who.length >= 4 && low.includes(who.toLowerCase()),
        pc: pc.length >= 3 && low.includes(pc.toLowerCase()),
      };
      const has = {
        head: text.startsWith('Pangmote problem report (host)'),
        // The version main.js names: the installed app's (test-app.js --packaged runs this code as 9.9.9), else this folder's.
        version: text.includes('Pangmote ' + ((global.__mrApp && global.__mrApp.version) || require('./package.json').version)),
        electron: text.includes('Electron ' + process.versions.electron),
        thisHost: text.includes('\n== This host ==\n'),
        session: /\n== The host window ==\n[\s\S]*session: via key/.test(text),
        hostLog: /\n== host\.log \(last \d+ lines\) ==\n/.test(text),
        // Which way the connection runs and what each side's NAT does (host.js noteConnected): until 0.19.1 only the
        // page's console had it, which nobody reads.
        way: /\[host\] connected: the client's end is a \w+ candidate; NAT here \w+, the client's \w+/.test(text),
      };
      check('the host window\'s 문제 보고서 shows a report with the versions, the session and the tail of host.log, with no key, home folder, account or computer name in it; 복사 hands it over, Escape closes it',
        Object.values(out).every(Boolean) && Object.values(has).every(Boolean) && !Object.values(leaks).some(Boolean), JSON.stringify({ out, has, leaks, length: text.length }));
      const c = await js(`(async () => {
        openDiag();
        for (let i = 0; i < 150 && !window.__rd.hostReport; i++) await new Promise((r) => setTimeout(r, 100));
        const v = document.getElementById('diagText').value;
        document.getElementById('diagClose').click();
        openDiag(); // again at once: the host answers one question every 3 s, so the report just received has to stay
        const again = document.getElementById('diagText').value;
        document.getElementById('diagClose').click();
        return { v, n: window.__rd.hostReport || 0, link: !!document.getElementById('panelReport'), again: again.includes('Pangmote problem report (host)') };
      })()`);
      const steps = /\n연결 단계 \(최근 \d+개\)\n[\s\S]*request key[\s\S]*connected \+\d+ ms/.test(c.v);
      check('the client\'s 진단 has the steps of the connection and, while connected, the host\'s report (over the session\'s channel), with no key, also when it is opened again at once; the start panel links to it',
        steps && c.again && c.n > 0 && c.v.includes('Pangmote problem report (host)') && !c.v.includes(cfg.key) && c.link,
        JSON.stringify({ steps, hostReport: c.n, link: c.link, again: c.again, start: c.v.slice(0, 160) }));

      // "개발자에게 보내기" in both (host/inquiry.js, relay/inquiry.py), against a stand-in for the server on 127.0.0.1: an
      // isolated run has nowhere to send to until the test names it. Nothing goes out before the button is pressed; too
      // little text and an address that is none stay here; a refusal and a server that does not answer say so and keep
      // what was typed; taken, exactly the report shown goes with it, the number is shown and the form is gone; a host
      // for its own network only has no form; none in the Android app.
      const got = [];
      let say = { status: 200, body: { ok: true, id: 'PM-7K3QXA' } };
      const desk = http.createServer((q, a) => {
        const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' };
        if (q.method === 'OPTIONS') { a.writeHead(204, cors); return a.end(); }
        let b = '';
        q.on('data', (x) => (b += x)).on('end', () => {
          got.push(JSON.parse(b));
          a.writeHead(say.status, { ...cors, 'Content-Type': 'application/json' }); a.end(JSON.stringify(say.body));
        });
      });
      await new Promise((r) => desk.listen(0, '127.0.0.1', r));
      const deskUrl = `http://127.0.0.1:${desk.address().port}/inquiry`, inquiry = require('./inquiry');
      const FORM = `const el = (id) => document.getElementById(id), wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const said = () => (el('askSaid').style.display === 'none' ? '' : el('askSaid').textContent);
        const shown = () => getComputedStyle(el('askForm')).display !== 'none';
        const press = async () => { el('askSend').click(); for (let i = 0; i < 100 && (el('askSend').disabled || !said()); i++) await wait(50); return said(); };`;
      const inHost = (code) => hostWin.webContents.executeJavaScript(`(async () => { ${FORM} ${code} })()`);
      const inPage = (code) => js(`(async () => { ${FORM} ${code} })()`);
      const h = { before: inquiry.T.url === '' && got.length === 0 };
      const h1 = await inHost(`el('reportBtn').click(); for (let i = 0; i < 100 && !/^Pangmote problem report/.test(el('reportText').value); i++) await wait(100);
        const o = { form: shown(), quiet: said() === '' };
        o.area = el('askText') instanceof HTMLTextAreaElement; el('askText').value = '안 됨'; o.short = await press();
        el('askText').value = '화면이 멈춥니다. 어제부터 그래요.'; el('askMail').value = 'nobody'; o.mail = await press();
        el('askMail').value = 'someone@example.com'; o.off = await press(); o.kept = el('askText').value.length > 9 && shown();
        return o;`);
      h.asksFirst = h1.form && h1.quiet && h1.area && /10자/.test(h1.short) && /이메일 주소/.test(h1.mail) && /받을 수 없습니다/.test(h1.off) && h1.kept && got.length === 0;
      inquiry.T.url = 'http://127.0.0.1:9/inquiry';
      h.noAnswer = /보내지 못했습니다/.test(await inHost('return press();'));
      inquiry.T.url = deskUrl;
      say = { status: 429, body: { ok: false, why: 'limit' } };
      h.refused = /한 시간에/.test(await inHost('return press();')) && got.length === 1;
      say = { status: 200, body: { ok: true, id: 'PM-7K3QXA' } };
      const h2 = await inHost(`const o = { said: await press(), form: shown(), shownText: reportShown, logged: el('log').textContent.includes('PM-7K3QXA') };
        el('reportClose').click(); el('reportBtn').click(); o.again = shown() && said() === '' && el('askText').value === ''; el('reportClose').click();
        const was = lanNow; lanNow = { only: true }; el('reportBtn').click(); o.closed = !shown() && /같은 망에서만/.test(said()); lanNow = was; el('reportClose').click();
        return o;`);
      const sent = got[1] || {};
      h.sent = /PM-7K3QXA/.test(h2.said) && !h2.form && h2.logged && h2.again && got.length === 2 && sent.from === 'host' && sent.email === 'someone@example.com' && /어제부터/.test(sent.text) && sent.report === h2.shownText && !!sent.app && !!sent.os;
      h.closedNetwork = h2.closed;
      inquiry.T.url = '';
      // This opening's report, not the one of the check above (which left hostReport set: the text then changed between the press and the look at it).
      const p1 = await inPage(`openDiag(); for (let i = 0; i < 160 && (hostRep.wait || !hostRep.text); i++) await wait(100);
        const o = { form: shown(), quiet: said() === '' };
        window.__rd.inquiryUrl = ${JSON.stringify(deskUrl)};
        el('askText').value = '연결이 자꾸 끊깁니다. 와이파이예요.'; o.said = await press(); o.gone = !shown(); o.text = el('diagText').value;
        el('diagClose').click(); window.mrAndroid = {}; openDiag(); o.android = shown(); delete window.mrAndroid; delete window.__rd.inquiryUrl; el('diagClose').click();
        return o;`);
      const fromPage = got[2] || {};
      const pg = p1.form && p1.quiet && /PM-7K3QXA/.test(p1.said) && p1.gone && !p1.android && got.length === 3 && fromPage.from === 'client' && fromPage.email === '' && fromPage.report === p1.text && /와이파이/.test(fromPage.text);
      desk.close();
      check('the report is sent to the developer only when the person presses the button (the host window, the client\'s 진단): short texts and bad addresses are held back, a refusal and no answer said with the text kept, then exactly the report shown and the number; no form on a host for its own network only, nor in the Android app',
        Object.values(h).every(Boolean) && pg, JSON.stringify({ h, h1, page: { ...p1, text: undefined }, got: got.map((g) => ({ ...g, report: (g.report || '').length })) }));
    }

    // The host PC restarted from the client (the 작업 menu, host/restart.js). restart.T stands in for the Win32 call in
    // an isolated run (main.js), so nothing restarts: what it was given is read here. The view-only client sends
    // nothing (and shows no menu); lifted for the check, it asks what a restart would do, a refusal comes back to it,
    // and a restart under way tells it first, leaves the page's own key as the pass for after the restart (read once by
    // the host page) and writes the access log.
    {
      const R = require('./restart');
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const hjs = (code) => hostWin.webContents.executeJavaScript(code);
      const t0 = Date.now();
      R.T.calls.length = 0;
      const ro = await js(`(async () => {
        const hidden = document.getElementById('actBtn').style.display === 'none';
        send({ t: 'restart', force: true });
        await new Promise((r) => setTimeout(r, 400));
        return hidden;
      })()`);
      const roSent = R.T.calls.length;
      const d = await js(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        READONLY = false;
        try {
          window.__rd.restartInfo = null;
          openRestart();
          const out = { open: document.getElementById('restartDlg').style.display === 'flex', force: document.getElementById('restartForce').checked };
          for (let i = 0; i < 60 && !window.__rd.restartInfo; i++) await wait(100);
          out.info = window.__rd.restartInfo;
          out.lines = document.getElementById('restartInfo').children.length;
          out.go = !document.getElementById('restartGo').disabled;
          out.keysStay = actOpen();
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
          out.closed = document.getElementById('restartDlg').style.display === 'none' && !actOpen();
          return out;
        } finally { READONLY = true; }
      })()`);
      const win = process.platform === 'win32';
      const infoOk = d.info && (win ? d.info.can === true && ['on', 'user', 'policy', 'managed', ''].includes(d.info.arso) && d.info.autostart === 'none' && d.info.code === false && d.go && d.lines >= 4
        : d.info.can === false && !d.go && d.lines === 1);
      // Refused (another user signed in): the client is told and stops waiting; no pass is left.
      R.T.initiate = () => 1191;
      const f = await js(`(async () => {
        READONLY = false;
        try {
          window.__rd.restartFail = undefined;
          send({ t: 'restart', force: false });
          for (let i = 0; i < 60 && window.__rd.restartFail === undefined; i++) await new Promise((r) => setTimeout(r, 100));
          return { why: window.__rd.restartFail, waiting: !!window.__rd.restarting || restarting !== 0, cover: document.getElementById('ov').style.display };
        } finally { READONLY = true; }
      })()`);
      const failCall = R.T.calls[0];
      const noPassAfterFail = await hjs('hostApi.restartPass()');
      // Under way: the client is told first and waits (the cover says so); the forced flags; the pass holds the page's key.
      R.T.initiate = () => 0;
      const pk = await hjs('session && session.pk || ""');
      const u = await js(`(async () => {
        READONLY = false;
        try {
          send({ t: 'restart', force: true });
          for (let i = 0; i < 60 && !window.__rd.restarting; i++) await new Promise((r) => setTimeout(r, 100));
          return { waiting: !!window.__rd.restarting && restartWait(), cover: document.getElementById('ov').textContent };
        } finally { READONLY = true; }
      })()`);
      for (let i = 0; i < 30 && R.T.calls.length < 2; i++) await wait(100);
      const okCall = R.T.calls[1];
      const pass = await hjs('hostApi.restartPass()');
      const again = await hjs('hostApi.restartPass()');
      await wait(200);
      const acc = accessLog.read(50).filter((e) => e.t >= t0 && e.ev === 'restart');
      const logged = await hjs(`document.getElementById('log').textContent.includes('클라이언트의 요청으로 이 PC를 다시 시작합니다')`);
      // The page stops waiting (no restart happened here); the next restart in this session would be refused anyway.
      await js(`restarting = 0; window.__rd.restarting = false; overlay(''); 1`);
      check('the host PC restarted from the client: a view-only client sends nothing and has no menu; asked first, the client shows what a restart would do; a refusal comes back (others); under way, the client is told and waits, the call gets the ARSO flags (forced), the page\'s key is the pass for after it (read once), the access log has both',
        ro && roSent === 0 && d.open && d.force && infoOk && d.keysStay && d.closed
        && f.why === 'others' && !f.waiting && failCall && failCall.flags === R.flagsFor(false) && noPassAfterFail === ''
        && u.waiting && /다시 시작하는 중/.test(u.cover) && okCall && okCall.flags === R.flagsFor(true) && okCall.code === 0
        && pk && pass === pk && again === '' && logged
        && acc.length === 2 && acc.some((e) => e.how === 'ask' && e.why === 'others') && acc.some((e) => e.how === 'force' && !e.why),
        JSON.stringify({ ro, roSent, d: { ...d, info: d.info }, f, failCall, noPassAfterFail, u, okCall, pk: !!pk, pass: pass === pk, again, logged, acc: acc.map((e) => [e.how, e.why]) }));
    }

    // The keys this PC keeps for itself, from the 작업 menu (traced: nothing is sent): each combination pressed and let
    // go at the host in order, the menu closed after; Ctrl+Alt+Del only while the host's lock screen takes input (sas);
    // the host's own set (Windows or Linux), the restart only for Windows.
    {
      const k = await js(`(async () => {
        const ro0 = READONLY, live0 = hostLockLive;
        READONLY = false; window.__rd.trace = [];
        const btn = document.getElementById('actBtn'), menu = document.getElementById('actMenu');
        const items = () => [...menu.querySelectorAll('button')];
        const press = (label) => {
          if (menu.style.display !== 'block') btn.click();
          const b = items().find((x) => x.firstChild.textContent === label);
          if (!b) return null;
          window.__rd.trace = [];
          b.click();
          return window.__rd.trace.map((m) => m.t + (m.c ? ':' + m.c : '')).join(' ');
        };
        try {
          actShow();
          const out = { os: hostOs(), shown: btn.style.display !== 'none' };
          btn.click();
          out.open = menu.style.display === 'block';
          out.labels = items().map((b) => b.firstChild.textContent);
          out.restart = out.labels.includes(tr('호스트 PC 다시 시작…'));
          if (hostOs() === 'windows') {
            hostLockLive = null;
            const cad = () => items().find((x) => x.firstChild.textContent === 'Ctrl+Alt+Del');
            out.cadOff = { disabled: cad().disabled, sent: press('Ctrl+Alt+Del') };
            out.combo = press('Ctrl+Shift+Esc');
            out.closed = menu.style.display === 'none';
            out.win = press('Win');
            out.snip = press('Win+Shift+S');
            hostLockLive = { d: 0, ds: [0], input: true };
            out.cadOn = { disabled: (btn.click(), cad().disabled), sent: press('Ctrl+Alt+Del') };
          } else if (hostOs() === 'linux') {
            out.combo = press('Ctrl+Alt+T');
            out.closed = menu.style.display === 'none';
            out.win = press('Super');
          }
          return out;
        } finally { hostLockLive = live0; window.__rd.trace = null; READONLY = ro0; actMenu(false); actShow(); }
      })()`);
      const hiddenAgain = await js(`document.getElementById('actBtn').style.display === 'none'`);
      const win = process.platform === 'win32';
      const keysOk = win
        ? k.os === 'windows' && k.restart && k.cadOff.disabled && k.cadOff.sent === '' && k.combo === 'taskmgr'
          && k.win === 'kd:MetaLeft ku:MetaLeft' && k.snip === 'kd:MetaLeft kd:ShiftLeft kd:KeyS ku:KeyS ku:ShiftLeft ku:MetaLeft' && !k.cadOn.disabled && k.cadOn.sent === 'sas'
        : k.os === 'linux' && !k.restart && k.combo === 'kd:ControlLeft kd:AltLeft kd:KeyT ku:KeyT ku:AltLeft ku:ControlLeft' && k.win === 'kd:MetaLeft ku:MetaLeft';
      check('the 작업 menu\'s keys: each combination this PC keeps for itself is pressed and let go at the host in order (Task Manager asked for as such), the menu closes; Ctrl+Alt+Del only on the host\'s lock screen (sas); the host\'s own set; hidden again for the view-only page',
        k.shown && k.open && k.closed && keysOk && hiddenAgain, JSON.stringify({ ...k, hiddenAgain }));
    }

    // The bar holds what is used while controlling; what is fine as it is lies under 설정 ▾ (2026-12-23). With several
    // monitors their numbers and all of them together, as one group (one alone, shown here, offers no choice); the menu
    // opens and closes with its button, a press elsewhere, Escape and a choice made in it (not the sound, heard at once),
    // keeps the keys here while it is open and gives them back to the picture, and never stands next to 작업 ▾. The host
    // window folds the two cards only some people need, says which is on, and opens when one of them needs a look.
    {
      const m = await js(`(async () => {
        const mons0 = monitors, ro0 = READONLY, sel0 = mainView.sel, pop0 = popOut;
        const E = (id) => document.getElementById(id), menu = E('moreMenu'), open = () => menu.style.display === 'block';
        const mon = (i) => ({ idx: i, x: 1920 * i, y: 0, width: 1920, height: 1080, primary: i === 0 });
        const group = () => [...E('mons').querySelectorAll('button')].map((b) => b.textContent);
        const out = {};
        try {
          out.bar = [...E('bar').children].map((e) => e.id).filter((id) => ['fit', 'mode', 'snd', 'keys', 'diagBtn', 'arrBtn', 'lang'].includes(id));
          out.inside = ['arrBtn', 'popRow', 'fit', 'mode', 'snd', 'keys', 'diagBtn', 'lang'].filter((id) => !menu.contains(E(id)));
          mainView.sel = 0;
          monitors = [mon(0)]; renderBar();
          out.one = { group: group(), spread: E('spread').style.display, pop: E('popRow').style.display };
          monitors = [mon(0), mon(1), mon(2)]; renderBar();
          out.three = { group: group(), label: E('mons').querySelector('button').getAttribute('aria-label'), on: E('mons').querySelectorAll('button.on').length, spread: E('spread').style.display, pop: E('popBtns').children.length };
          const popped = []; popOut = (i) => popped.push(i);
          E('moreBtn').click(); out.open = open() && E('moreBtn').getAttribute('aria-expanded') === 'true';
          const r = menu.getBoundingClientRect(); out.fits = r.left >= 0 && r.right <= innerWidth && r.top >= E('bar').getBoundingClientRect().bottom - 1;
          READONLY = false; window.__rd.trace = [];
          for (const t of ['keydown', 'keyup']) window.dispatchEvent(new KeyboardEvent(t, { code: 'KeyQ', key: 'q', bubbles: true, cancelable: true }));
          out.keys = window.__rd.trace.filter((x) => x.t === 'kd' || x.t === 'ku').length; window.__rd.trace = null; READONLY = ro0;
          E('popBtns').children[1].click(); out.popped = popped.join() + (open() ? ' open' : ' closed');
          popOut = pop0;
          E('moreBtn').click(); const snd = E('snd').onclick; E('snd').onclick = () => {}; E('snd').click(); E('snd').onclick = snd; out.sound = open();
          E('moreBtn').click(); out.again = open();
          E('moreBtn').click(); E('stage').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: innerWidth - 5, clientY: innerHeight - 5, pointerType: 'mouse' })); out.elsewhere = open();
          E('stage').dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: innerWidth - 5, clientY: innerHeight - 5, pointerType: 'mouse' }));
          E('moreBtn').click(); E('mode').focus(); menu.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', key: 'Escape', bubbles: true, cancelable: true }));
          out.escape = open(); out.back = !menu.contains(document.activeElement);
          E('moreBtn').click(); E('keys').click(); out.choice = open(); out.help = getComputedStyle(E('help')).display !== 'none'; E('helpClose').click();
          E('moreBtn').click(); actMenu(false); E('actBtn').click(); out.other = open(); actMenu(false);
        } finally { popOut = pop0; READONLY = ro0; window.__rd.trace = null; monitors = mons0; mainView.sel = sel0; moreMenu(false); actMenu(false); renderBar(); }
        return out;
      })()`);
      check('the bar holds what is used while controlling; the rest is under 설정 ▾, which opens, keeps the keys here, and closes with its button, a press elsewhere, Escape or a choice (not the sound); the monitors are one group of numbers, none for a single one',
        !m.bar.length && !m.inside.length && m.one.group.length === 0 && m.one.spread === 'none' && m.one.pop === 'none'
          && m.three.group.join(' ') === '1 2 3 전체 보기' && m.three.label === '모니터 1' && m.three.on === 1 && m.three.spread === '' && m.three.pop === 3
          && m.open && m.fits && m.keys === 0 && m.popped === '1 closed' && m.sound && !m.again && !m.elsewhere && !m.escape && m.back && !m.choice && m.help && !m.other,
        JSON.stringify(m));
      const f = await hostWin.webContents.executeJavaScript(`(() => {
        const E = (id) => document.getElementById(id), lan0 = lanNow, open0 = E('adv').open;
        const out = { inside: ['lan', 'cur'].every((id) => E('adv').contains(E(id))), log: !E('adv').contains(E('logCard')), closed: !open0, off: E('advNote').textContent };
        try {
          lanNow = { on: true, listening: true }; showAdv(); out.on = E('advNote').textContent; out.stays = !E('adv').open;
          lanNow = { on: true, listening: false }; showAdv(); out.opens = E('adv').open;
        } finally { lanNow = lan0; E('adv').open = open0; showAdv(); }
        return out;
      })()`);
      check('the host window folds what only some people need (고급 설정), says what is in it and what is on, and opens it when the relay for the network could not be opened; the log stays in sight',
        f.inside && f.log && f.closed && /같은 망에서 접속/.test(f.off) && !/켜짐/.test(f.off) && /같은 망에서 접속 \(켜짐\)/.test(f.on) && f.stays && f.opens, JSON.stringify(f));
    }

    // Task Manager at the host's own level (host/taskmgr.js), end to end with stand-ins for this PC's windows (main.js
    // never touches its real Task Manager in an isolated run): the note about an elevated Task Manager in front offers to
    // open it again (only for Task Manager, only on a Windows host, never to the view-only page); its button reaches the
    // host, which closes the elevated one, starts one at its own level (RunAsInvoker) and brings it forward; the client
    // says so; one that takes its time to close (as one that had just come up does) is said to be closing first.
    // Elsewhere nothing answers. The view-only page sends nothing.
    {
      const TM = require('./taskmgr'), T = TM.T;
      const saved = { find: T.find, close: T.close, minimize: T.minimize, front: T.front, spawn: T.spawn };
      const world = { win: { hwnd: 7, above: true }, did: [] };
      Object.assign(T, {
        find: () => world.win,
        close: (h) => { world.did.push('close:' + h); setTimeout(() => { world.win = null; }, TM.SAY_CLOSING + 400); return true; },
        minimize: (h) => { world.did.push('min:' + h); return true; },
        front: (h) => { world.did.push('front:' + h); return true; },
        spawn: (file, env) => { world.did.push('spawn:' + require('path').win32.basename(file) + ':' + env.__COMPAT_LAYER); world.win = { hwnd: 8, above: false }; },
      });
      try {
        const roSend = await js(`(async () => { window.__rd.taskmgr = ''; send({ t: 'taskmgr' }); await new Promise((r) => setTimeout(r, 400)); return window.__rd.taskmgr; })()`);
        const roDid = world.did.length;
        const p = await js(`(async () => {
          const ro0 = READONLY;
          const out = {};
          try {
            gotElev({ on: true, title: 'Task Manager', exe: 'Taskmgr.exe', d: 0 });
            out.roTm = window.__rd.elev && window.__rd.elev.tm;
            READONLY = false;
            gotElev({ on: true, title: 'Task Manager', exe: 'Taskmgr.exe', d: 0, hit: true });
            out.tm = window.__rd.elev && window.__rd.elev.tm;
            gotElev({ on: true, title: 'Device Manager', exe: 'mmc.exe', d: 0, hit: true });
            out.mmc = window.__rd.elev && window.__rd.elev.tm;
            gotElev({ on: true, title: 'Task Manager', exe: 'Taskmgr.exe', d: 0, hit: true });
            window.__rd.taskmgr = ''; window.__rd.taskmgrAll = [];
            const v = liveViews().find((x) => x.elevEl && x.elevEl.el.style.display === 'block');
            if (v) v.elevEl.tm.click();
            out.hidden = !!v && v.elevEl.el.style.display === 'none';
            for (let i = 0; i < 80 && (!window.__rd.taskmgr || window.__rd.taskmgr === 'closing'); i++) await new Promise((r) => setTimeout(r, 100));
            out.state = window.__rd.taskmgr;
            out.all = window.__rd.taskmgrAll.join();
            return out;
          } finally { gotElev({ on: false }); READONLY = ro0; }
        })()`);
        const win = process.platform === 'win32';
        const ok = win
          ? !roSend && roDid === 0 && !p.roTm && p.tm && !p.mmc && p.hidden && p.state === 'reopened' && p.all === 'closing,reopened' && world.did.join() === 'close:7,spawn:Taskmgr.exe:RunAsInvoker,front:8'
          : !roSend && roDid === 0 && !p.roTm && !p.tm && !p.mmc && p.state === '' && world.did.length === 0;
        check('Task Manager at the host\'s own level: the note about an elevated one offers to open it again (Task Manager only, a Windows host, not the view-only page); the host closes the elevated one (the client told it is closing while that lasts), starts one at its own level (RunAsInvoker) and brings it forward; the client is told',
          ok, JSON.stringify({ platform: process.platform, roSend, roDid, ...p, did: world.did }));
      } finally { Object.assign(T, saved); }
    }

    // The same note on a phone whose app is older than that function (0.4.0): it says to update the app, with a button to
    // Play; not with a newer app, not on a computer, not for a Linux host. (The host's system is acted out.)
    {
      const o = await js(`(async () => {
        const ro0 = READONLY, os0 = offerInfo.os, app0 = adm.app, st0 = adm.st, out = {};
        const look = () => { gotElev({ on: false }); gotElev({ on: true, title: 'Setup', exe: 'setup.exe', d: 0, hit: true });
          const v = liveViews().find((x) => x.elevEl && x.elevEl.el.style.display === 'block'), a = v && v.elevEl.play, r = a && a.getBoundingClientRect();
          return v ? { play: a.style.display !== 'none' && r.width > 20, href: a.href, hint: v.elevEl.hint.textContent } : null; };
        try {
          READONLY = false; adm.app = {}; adm.st = null; offerInfo.os = { ...(os0 || {}), os: 'windows' };
          out.pc = look();
          window.mrAndroid = { version: () => '0.3.1' }; out.old = look();
          READONLY = true; out.ro = look(); READONLY = false;
          offerInfo.os = { ...(os0 || {}), os: 'linux' }; out.linux = look(); offerInfo.os = { ...(os0 || {}), os: 'windows' };
          window.mrAndroid = { version: () => '0.4.0' }; out.now = look();
          window.mrAndroid = { version: () => { throw new Error('x'); } }; out.odd = look();
          return out;
        } finally { delete window.mrAndroid; gotElev({ on: false }); READONLY = ro0; offerInfo.os = os0; adm.app = app0; adm.st = st0; }
      })()`);
      check('an administrator window in front on a phone with an app from before 0.4.0: the note says to update the app and has a button to Play; not for a newer app, a computer, a view-only page or a Linux host',
        o.old && o.old.play && o.old.href === 'https://play.google.com/store/apps/details?id=kr.pangmote.app' && /0\.4\.0/.test(o.old.hint) && [o.pc, o.ro, o.linux, o.now, o.odd].every((x) => x && !x.play && !/0\.4\.0/.test(x.hint)), JSON.stringify(o));
    }

    // Administrator windows and UAC prompts used from the client (Windows hosts; host/adminchan.js), end to end with a
    // stand-in for the assist service's helper (adminchan.standIn; the real one: release/test-admin.js) and for the
    // client app (its half of the handshake, done here). The view-only page tells no key. Then: the host says the device
    // is not allowed; allowed from the host window's card, the channel comes up; an ordinary window: input goes to the host as
    // ever; an administrator window and a UAC prompt in front: it goes sealed to the helper instead, nothing of it to the
    // host, which only forgets what was released; the note and the bars; a press is let go the way it went. What would go
    // to the host is recorded, not sent: no input reaches this PC.
    if (process.platform === 'win32') {
      const A = require('./assist'), T = A._test, chan = require('./adminchan'), key = chan.newKey();
      const hjs = (code) => hostWin.webContents.executeJavaScript(code);
      const got = [], toHelper = [], lists = [];
      let hi = null, list = '';
      const toPage = (k, b) => hostWin.webContents.send('assist', { t: 'admin', k, b: b ? b.toString('base64') : '' });
      const helper = chan.standIn({ trusted: [], send: (k, b) => { if (k === 'h') T.adminUp = b[4] === 0; toPage(k, b); }, onInput: (l, fresh) => { if (l[0].what !== 'beat') got.push(...l.map((x) => (fresh === false ? { ...x, stale: true } : x))); } });
      const dev = await devices.add({ pc: 'admin-test', os: 'windows', osName: 'Windows 11', app: '0', install: 'admin-test-install-0001' });
      T.admin = { take: (k, b) => { toHelper.push(k); helper.take(k, b); } };
      T.list = '';
      T.elevate = (verb, apps) => { // what winassist.exe does with the list
        const l = Buffer.from(String(apps), 'base64url').toString('utf8').trim().split('\n');
        lists.push([verb, l.length - 1]);
        list = ['pangmote-trusted 1', 'host ' + helper.pub, ...l.slice(1).map((x) => l[0] + ' ' + x)].join('\n') + '\n';
        T.list = list;
        for (const x of l.slice(1)) helper.trust(x.split(' ')[0]);
        return 0;
      };
      // The client app's half: asked by the page's stand-in for the bridge, answered from here.
      const app = async () => {
        const q = await js('(() => { const q = window.__admAsk; window.__admAsk = null; return q ? { k: q.k, b: q.b } : null; })()');
        if (!q) return;
        let a = null;
        if (q.k === 'key') a = JSON.stringify(key.pub);
        else if (q.k === 'open') { hi = chan.hello(key); a = JSON.stringify(hi.bytes.toString('base64')); }
        else { const r = chan.answered(hi, Buffer.from(q.b, 'base64')); a = r.ok ? `{ ok: true, up: new Uint8Array([${[...r.up]}]), down: new Uint8Array([${[...r.down]}]) }` : JSON.stringify(r); }
        await js(`window.__admReply(${a}); 1`);
      };
      const until = async (code, ms = 6000) => { for (const end = Date.now() + ms; Date.now() < end;) { await app(); const v = await js(code); if (v) return v; await sleep(30); } return null; };
      const page = (code) => js(`(() => { ${code} })()`);
      const settle = async () => { await sleep(150); const l = got.splice(0); return l; };
      try {
        const ro = await js('(async () => { const n = window.__admN || 0; await admHello(); return n; })()');
        await hjs(`session.devId = ${JSON.stringify(dev.id)}; 1`);
        const roTold = await hjs('session.admKey || ""');
        await page(`window.__admRo = READONLY; READONLY = false; window.__admSent = [];
          const ask = (k, b) => new Promise((r) => { window.__admAsk = { k, b }; window.__admReply = r; });
          window.__admApp = adm.app; adm.app = { adminKey: () => ask('key'), adminOpen: () => ask('open'), adminAnswer: (b) => ask('answer', b) };
          const real = dc.send; window.__admDc = dc; dc.send = function (s) { const m = JSON.parse(s); if (!['kd', 'ku', 'md', 'mu', 'mm', 'mw', 'text', 'reset', 'taskmgr'].includes(m.t)) return real.call(this, s); window.__admSent.push(m); }; // input only: the measurements (cs) go every 2 s
          admHello(); return 1;`);
        const asked = await until('window.__rd.admin');
        await page(`gotElev({ on: true, title: '설치 - 시험', exe: 'setup.exe', d: 0, hit: true }); return 1;`);
        const noteBefore = await page('const v = liveViews().find((x) => x.elevEl && x.elevEl.el.style.display === "block"); return v ? v.elevEl.hint.textContent : null;');
        // Allowed in the host window, at the PC: the session is not over yet, so the refusal first, then as after it.
        await hjs('showAssist({ supported: true, bundled: true, state: "running", current: true, busy: false })');
        const card = await hjs('({ on: $("admCard").style.display !== "none", go: $("admGo").style.display !== "none", warn: $("admWarn").style.display !== "none" && /관리자와 같아서/.test($("admWarn").textContent), text: $("admText").textContent, state: $("admState").textContent })');
        const refused = await hjs('api.assist.trust(true)');
        const allowed = await A.trust({ apps: devices.list().filter((d) => d.admin) });
        await hjs('showAssist({ supported: true, bundled: true, state: "running", current: true, busy: false })');
        const card2 = await hjs('({ go: $("admGo").style.display !== "none", off: $("admOff").style.display !== "none", state: $("admState").textContent })');
        toPage('on');
        const up = await until('window.__rd.adminUp === true && window.__rd.adminCtx');
        const noteGone = await page('return !liveViews().some((x) => x.elevEl && x.elevEl.el.style.display === "block");');
        const key1 = (t, c, k) => `send({ t: '${t}', c: '${c}', k: '${k}' });`;
        await page(`window.__admSent.length = 0; ${key1('kd', 'KeyA', 'a')} send({ t: 'md', b: 0, d: 0, x: .5, y: .5 }); return 1;`);
        const plain = { helper: await settle(), host: await page('return window.__admSent.splice(0).map((x) => x.t).join();') };
        helper.front({ state: 1, title: '설치 - 시험', exe: 'setup.exe', rect: { x: 0, y: 0, w: 500, h: 400 } });
        await until('window.__rd.adminCtx.state === 1');
        // The key and the button held since before go up both ways; new ones only to the helper.
        await page(`${key1('ku', 'KeyA', 'a')} send({ t: 'mu', b: 0, d: 0, x: .5, y: .5 }); send({ t: 'mm', d: 0, x: 0, y: 0, h: 0 }); send({ t: 'md', b: 2, d: 0, x: 1, y: 1 }); send({ t: 'mu', b: 2, d: 0, x: 1, y: 1 });
          send({ t: 'mw', dx: 0, dy: 100 }); ${key1('kd', 'ControlLeft', 'Control')} send({ t: 'text', s: '가' }); return 1;`);
        const elev = { helper: await settle(), host: await page('return window.__admSent.splice(0).map((x) => x.t + (x.a ? "+a" : "")).join();') };
        // The window goes: the key held through the helper is let go there.
        helper.front({ state: 0 });
        await until('window.__rd.adminCtx.state === 0');
        await page(`${key1('ku', 'ControlLeft', 'Control')} ${key1('kd', 'KeyB', 'b')} ${key1('ku', 'KeyB', 'b')} send({ t: 'taskmgr' }); return 1;`);
        const after = { helper: await settle(), host: await page('return window.__admSent.splice(0).map((x) => x.t + (x.a ? "+a" : "") + ":" + (x.c || "")).join();') };
        // A UAC prompt: the bar says it can be answered here.
        await hjs('assistState({ secure: true, locked: false, input: false }); for (const src of session.sources) assistFrame({ x: src.x, y: src.y, w: src.width, h: src.height, data: new Uint8Array(src.width * src.height * 4).fill(50) }); 1');
        helper.front({ state: 2, exe: 'consent.exe' });
        await until('window.__rd.adminCtx.state === 2 && window.__rd.lock === "secure" && (!window.__rd.lockLive || liveViews().some((v) => v.lockBar && v.lockBar.style.display !== "none"))');
        const bar = await page('const v = liveViews().find((x) => x.lockBar && x.lockBar.style.display !== "none"); return v ? v.lockBar.firstChild.textContent : window.__rd.lockLive ? "live, no bar" : "not live";');
        await page(`${key1('kd', 'AltLeft', 'Alt')} ${key1('kd', 'KeyY', 'y')} ${key1('ku', 'KeyY', 'y')} ${key1('ku', 'AltLeft', 'Alt')} return 1;`);
        const uac = { helper: await settle(), host: await page('return window.__admSent.splice(0).map((x) => x.t + (x.a ? "+a" : "")).join();') };
        await hjs('assistState({ secure: false, locked: false, input: false }); 1');
        // One of Pangmote's own administrator windows: the note, as before there was a channel.
        helper.front({ state: 4, title: 'Pangmote', exe: 'Pangmote.exe' });
        await until('window.__rd.adminCtx.state === 4');
        const own = await page('const v = liveViews().find((x) => x.elevEl && x.elevEl.el.style.display === "block"); return v ? v.elevEl.hint.textContent : null;');
        await page(`${key1('kd', 'KeyC', 'c')} send({ t: 'reset' }); return 1;`);
        const ownIn = { helper: await settle(), host: await page('return window.__admSent.splice(0).map((x) => x.t).join();') };
        // The helper ends the channel (a message it could not open): it is opened again by itself.
        const hellos = toHelper.filter((k) => k === 'H').length;
        helper.take('X'); T.adminUp = false; toPage('x', Buffer.alloc(0));
        // First that the page asked anew (the channel it had still reads as up until the word of its end came), then that it is up.
        for (let i = 0; i < 200 && toHelper.filter((k) => k === 'H').length <= hellos; i++) { await app(); await sleep(30); }
        const again = await until('window.__rd.adminUp === true && window.__rd.adminCtx && window.__rd.adminCtx.state === 4', 8000);
        const mon = await hjs('({ x: session.sources[0].x, y: session.sources[0].y, w: session.sources[0].width, h: session.sources[0].height })');
        const e = elev.helper;
        const okE = e.length === 12 && e[0].key.scan === 0x1e && e[0].key.flags === 10 && e[1].mouse.flags === 1 && e[2].mouse.flags === 4 && e[3].mouse.x === mon.x && e[3].mouse.y === mon.y
          && e[4].mouse.x === mon.x + mon.w - 1 && e[4].mouse.y === mon.y + mon.h - 1 && e[5].mouse.flags === 8 && e[7].mouse.flags === 16 && e[8].mouse.flags === 0x800 && e[8].mouse.data === -120 && e[9].key.scan === 0x1d && e[10].key.scan === 0xac00 && e[10].key.flags === 4 && !e.some((x) => x.stale);
        check('administrator windows: the view-only page tells no key; a device not allowed is told how it can be; it is allowed only outside a session, from the card; then the page has a channel of its own to the assist service\'s helper through the host',
          !ro && !roTold && asked === 'ask' && /관리자 권한 창도 원격 조종/.test(noteBefore || '') && card.on && card.go && card.warn && refused.why === 'remote' && allowed.ok && lists.length === 1 && lists[0].join() === 'trust,1' && !card2.go && card2.off && !!up && noteGone,
          JSON.stringify({ roTold, asked, noteBefore, card, refused: refused.why, allowed: allowed.ok, lists, card2, up, noteGone }));
        check('administrator windows: an ordinary window gets input through the host as ever; an administrator window and a UAC prompt get it sealed through the helper, whole and in order, with places as pixels of the desktop; the host only forgets what is let go; what was pressed that way is let go that way',
          !plain.helper.length && plain.host === 'kd,md' && okE && elev.host === 'ku+a,mu+a,mu+a' && after.helper.length === 1 && after.helper[0].key.scan === 0x1d && after.helper[0].key.flags === 10
          && after.host === 'ku+a:ControlLeft,kd:KeyB,ku:KeyB,kd:ControlLeft,kd:ShiftLeft,kd:Escape,ku:Escape,ku:ShiftLeft,ku:ControlLeft' && uac.helper.map((x) => x.key.scan + '/' + x.key.flags).join() === '56/8,21/8,21/10,56/10' && uac.host === 'ku+a,ku+a',
          JSON.stringify({ plain, elev, after, uac }));
        check('administrator windows: a UAC prompt says it can be answered here; one of Pangmote\'s own stays closed to the client and says so; a channel that ends is opened again',
          (/여기서 바로 응답/.test(bar) || bar === 'not live') && /Pangmote가 관리자 권한으로/.test(own || '') && !ownIn.helper.length && ownIn.host === 'kd,reset' && !!again && toHelper.filter((k) => k === 'H').length > hellos,
          JSON.stringify({ bar, own, ownIn, again }));
      } finally {
        await page(`adm.app = window.__admApp; if (window.__admDc) delete window.__admDc.send; adm.st = null; admDrop(); gotElev({ on: false }); READONLY = window.__admRo; return 1;`).catch(() => {});
        await hjs('session.devId = ""; session.adm = false; session.admKey = ""; 1').catch(() => {});
        T.admin = T.list = T.elevate = null; T.adminUp = false;
        devices.remove(dev.id);
        devicesChanged(true);
        await sleep(1500); // the subscription made anew without it
      }
    }

    // The privacy screen (프라이버시 보호; host/curtain.js), end to end with the stand-in for its helper (main.js keeps it
    // as curtain.T.helper: an isolated run never covers this PC's screens). The view-only page sends nothing; lifted for
    // the check, the 작업 menu has it first, greyed out until the person at the host allows it; asked anyway, the host
    // says why. Allowed in the host window's card, it goes on from the menu (every monitor to the helper, the badge, the
    // card's state), and goes when the person at the host uses the mouse or the keyboard (acted out), from the badge,
    // and when the host window's setting goes off; each change in the access log and the host's log. A host that cannot
    // have it (not Windows) shows no card and the menu no item.
    {
      const CU = require('./curtain');
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const hjs = (code) => hostWin.webContents.executeJavaScript(code);
      const t0 = Date.now();
      const no = CU.unsupported();
      const first = await js(`window.__rd.curtain || null`);
      const card = await hjs(`document.getElementById('cur').style.display`);
      if (no) {
        const m = await js(`(() => { const ro0 = READONLY; READONLY = false; try { actShow(); return actItems().some((it) => it.label && it.label.includes(tr('프라이버시 보호'))); } finally { READONLY = ro0; actShow(); } })()`);
        check('the privacy screen: a host that cannot have it says so to the client (' + no + '); no card in the host window where it is not Windows; the menu has no item for it there',
          first && !first.can && first.no === no && card === (no === 'os' ? 'none' : '') && (no === 'os' ? !m : true), JSON.stringify({ first, card, item: m }));
      } else if (process.argv.includes('--curtain-check')) {
        // --curtain-check (a test PC: the real black windows cover its monitors for some seconds, the system cursors
        // hidden meanwhile): the real helper (curtain-win.js) through the whole way. It covers every monitor where Windows
        // has it, the capture exclusion on each, and the client's picture still shows the desktop (the picture before and
        // during compared: the counters in the corners aside, nothing changes). --curtain-wait=<s> then waits that long for
        // input at the PC (a person's, or QEMU's own mouse and keyboard on a test VM: nothing is injected here), which
        // must lift it as such; without it the badge lifts it.
        const waitArg = process.argv.find((x) => x.startsWith('--curtain-wait='));
        const waitLocal = waitArg ? Math.max(1, Number(waitArg.split('=')[1]) || 0) * 1000 : 0;
        const pageJs = (body) => js(`(async () => {
          const wait = (ms) => new Promise((r) => setTimeout(r, ms));
          const until = async (f, n = 80) => { for (let i = 0; i < n && !f(); i++) await wait(100); return !!f(); };
          const item = () => { actShow(); actMenu(true); return [...$('actMenu').querySelectorAll('button')].find((b) => b.firstChild.textContent.endsWith(tr('프라이버시 보호'))); };
          const ro0 = READONLY; READONLY = false;
          try { ${body} } finally { READONLY = ro0; actMenu(false); actShow(); }
        })()`);
        // The shown picture, 160x90, as brightness.
        const shot = () => js(`(() => {
          const v = mainView.panes[0] && mainView.panes[0].video;
          if (!v || !v.videoWidth) return null;
          const c = document.createElement('canvas'); c.width = 160; c.height = 90;
          const g = c.getContext('2d'); g.drawImage(v, 0, 0, 160, 90);
          const d = g.getImageData(0, 0, 160, 90).data, out = [];
          for (let i = 0; i < d.length; i += 4) out.push(Math.round(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]));
          return out;
        })()`);
        // On a locked PC the picture stands still anyway (and the screen shows the lock screen): nothing to compare.
        const lockedNow = require('electron').powerMonitor.getSystemIdleState(1) === 'locked';
        await hjs(`document.getElementById('curOn').click(); 1`);
        await pageJs(`await until(() => window.__rd.curtain.allowed); return 1;`);
        await wait(1000);
        const before = await shot();
        const on = await pageJs(`item().click(); await until(() => window.__rd.curtain.on); return { ...window.__rd.curtain };`);
        await wait(2000);
        const during = await shot();
        const rep = CU.state().report || {};
        const want = screen.getAllDisplays().map((d) => { const r = screen.dipToScreenRect(null, d.bounds); return [r.x, r.y, r.width, r.height]; });
        const key = (a) => JSON.stringify([...(a || [])].map((r) => r.join(',')).sort());
        const mean = (a) => (a ? a.reduce((s, x) => s + x, 0) / a.length : 0);
        const changed = before && during ? before.filter((x, i) => Math.abs(x - during[i]) > 40).length / before.length : 1;
        let lift = null;
        if (waitLocal) {
          info(`--curtain-check: the screens are covered; waiting ${waitLocal / 1000} s for the mouse or a key at this PC`);
          const tw = Date.now();
          lift = await pageJs(`await until(() => !window.__rd.curtain.on, ${Math.ceil(waitLocal / 100)}); return { ...window.__rd.curtain };`);
          lift.after = Date.now() - tw; // ms from that line to the lift
        }
        const off = await pageJs(`if (window.__rd.curtain.on) { $('curBadge').click(); await until(() => !window.__rd.curtain.on); } return { ...window.__rd.curtain, badge: $('curBadge').style.display !== 'none' };`);
        await hjs(`document.getElementById('curOn').click(); 1`);
        check('--curtain-check: the real helper covers every monitor where Windows has it, each left out of the capture, and the client\'s picture still shows the desktop (unchanged but for the counters)',
          on.on && rep.n === want.length && Array.isArray(rep.aff) && rep.aff.every((x) => x === 0x11) && key(rep.placed) === key(want)
          && !lockedNow && mean(before) > 8 && changed < 0.05 && !off.on && !off.badge,
          JSON.stringify({ lockedNow, on, rep, want, before: Math.round(mean(before)), during: Math.round(mean(during)), changed: Math.round(changed * 1000) / 1000, off }));
        if (waitLocal) check('--curtain-check: input at the PC lifts it, and the client is told so', lift && !lift.on && lift.why === 'local', JSON.stringify(lift));
      } else {
        CU.T.helper = null;
        const roN = await js(`(async () => { const n = window.__rd.curtain ? window.__rd.curtain.n : 0; send({ t: 'curtain', on: true }); await new Promise((r) => setTimeout(r, 500)); return (window.__rd.curtain ? window.__rd.curtain.n : 0) - n; })()`);
        const roHelper = CU.T.helper;
        // The page's side: the menu, a request refused, then (once allowed) on from the menu, and the badge.
        const pageJs = (body) => js(`(async () => {
          const wait = (ms) => new Promise((r) => setTimeout(r, ms));
          const until = async (f, n = 60) => { for (let i = 0; i < n && !f(); i++) await wait(100); return !!f(); };
          const item = () => { actShow(); actMenu(true); return [...$('actMenu').querySelectorAll('button')].find((b) => b.firstChild.textContent.endsWith(tr('프라이버시 보호'))); };
          const ro0 = READONLY; READONLY = false;
          try { ${body} } finally { READONLY = ro0; actMenu(false); actShow(); }
        })()`);
        const a = await pageJs(`
          const b = item();
          const out = { first: !!b && b === $('actMenu').querySelector('button'), disabled: !!b && b.disabled, hint: b ? b.textContent : '', title: b ? b.title : '' };
          actMenu(false);
          const n0 = window.__rd.curtain.n;
          send({ t: 'curtain', on: true });
          await until(() => window.__rd.curtain.n > n0);
          out.denied = { ...window.__rd.curtain };
          return out;`);
        // Allowed at the host (the card's switch); the client hears it.
        await hjs(`document.getElementById('curOn').click(); 1`);
        const allowed = await pageJs(`await until(() => window.__rd.curtain.allowed); const b = item(); return { allowed: window.__rd.curtain.allowed, disabled: !!b && b.disabled, hint: b ? b.textContent : '' };`);
        const cardOn = await hjs(`(async () => { await new Promise((r) => setTimeout(r, 300)); return { checked: document.getElementById('curOn').getAttribute('aria-checked'), state: document.getElementById('curState').textContent }; })()`);
        // On from the menu.
        const on1 = await pageJs(`item().click(); await until(() => window.__rd.curtain.on); return { ...window.__rd.curtain, badge: $('curBadge').style.display !== 'none' };`);
        const h = CU.T.helper;
        const ons = h ? h.calls.filter((c) => c.c === 'on') : [];
        const cardShown = await hjs(`(async () => { await new Promise((r) => setTimeout(r, 300)); return document.getElementById('curState').textContent; })()`);
        // A key at the PC (acted out): it goes, the client is told why.
        if (h) h.local('key');
        const local = await pageJs(`await until(() => !window.__rd.curtain.on); return { ...window.__rd.curtain, badge: $('curBadge').style.display !== 'none' };`);
        // On again; the badge lifts it.
        const badge = await pageJs(`item().click(); await until(() => window.__rd.curtain.on); $('curBadge').click(); await until(() => !window.__rd.curtain.on); return { ...window.__rd.curtain, badge: $('curBadge').style.display !== 'none' };`);
        // On again; the host window's setting off lifts it and greys the item out again.
        await pageJs(`item().click(); await until(() => window.__rd.curtain.on); return 1;`);
        await hjs(`document.getElementById('curOn').click(); 1`);
        const setting = await pageJs(`await until(() => !window.__rd.curtain.on && !window.__rd.curtain.allowed); const b = item(); return { ...window.__rd.curtain, disabled: !!b && b.disabled };`);
        await wait(300);
        const acc = accessLog.read(80).filter((e) => e.t >= t0 && e.ev === 'curtain').sort((x, y) => x.t - y.t).map((e) => (e.on ? 'on' : 'off:' + e.how)).join(' ');
        // One toast per change, each saying why (none saying it went while the connection was lost).
        const says = (setting.says || []).slice(-7);
        const toasts = [/그 PC 앞에서 켜야/, /검게 가렸습니다/, /마우스나 키보드를 써서/, /검게 가렸습니다/, /화면 가리기를 풀었습니다/, /검게 가렸습니다/, /허용을 꺼서/];
        const logged = await hjs(`(() => { const t = document.getElementById('log').textContent; return t.includes('원격에서 이 PC의 모니터를 검게 가렸습니다') && t.includes('프라이버시 보호를 풀었습니다: 이 PC 앞에서 마우스나 키보드를 씀'); })()`);
        const nDisplays = screen.getAllDisplays().length;
        check('the privacy screen: the view-only page sends nothing; the 작업 menu has it first, greyed out until allowed at the host (asked anyway: refused, the page says why); allowed in the host window\'s card, on from the menu (every monitor to the helper, the badge, the card\'s state); lifted by a key at the PC (acted out), by the badge and by the setting going off, the client told why each time; the access log and the host\'s log have it',
          roN === 0 && !roHelper && first && first.can && !first.allowed && !first.on && card === ''
          && a.first && a.disabled && a.hint.includes('호스트 PC에서 허용 필요') && a.denied.why === 'denied'
          && allowed.allowed && !allowed.disabled && cardOn.checked === 'true' && cardOn.state === '켜짐'
          && on1.on && on1.badge && ons.length === 1 && ons[0].rects.length === nDisplays && cardShown === '켜짐 · 지금 화면을 가리는 중'
          && !local.on && !local.badge && local.why === 'local' && !badge.on && !badge.badge && badge.why === 'remote'
          && !setting.on && !setting.allowed && setting.disabled
          && (setting.says || []).length >= 7 && says.every((x, i) => toasts[i].test(x)) && !(setting.says || []).some((x) => /연결이 끊긴/.test(x))
          && acc === 'on off:local on off:remote on off:setting' && logged,
          JSON.stringify({ roN, roHelper: !!roHelper, first, card, a, allowed, cardOn, on1, ons: ons.map((c) => c.rects), nDisplays, cardShown, local: local.why, badge: badge.why, setting: { ...setting, says: undefined }, says, acc, logged }));
      }
    }

    // --soak=<minutes>: a long session instead of the rest, to find what grows (no input injected).
    // The client keeps switching monitors and going to the overview and back, and every minute the
    // host drops the session so that the client connects again. Memory of every process and the two
    // pages' script heaps are sampled every 20 s; growth after the first three minutes is the result.
    const soakArg = process.argv.find((a) => a.startsWith('--soak='));
    if (soakArg) {
      const minutes = Math.max(3, Number(soakArg.split('=')[1]) || 15), end = Date.now() + minutes * 60e3, t0 = Date.now();
      const mb = (kb) => Math.round(kb / 1024);
      // Garbage is collected in every process before a sample (the pages through the debugger protocol,
      // this process through V8's gc()), so a sample shows what is kept, not what has not been collected
      // yet. Without that, the samples swing by tens of MB with the collector's timing.
      let gcMain = null;
      try { require('v8').setFlagsFromString('--expose-gc'); gcMain = require('vm').runInNewContext('gc'); } catch {}
      const gcPage = async (wc) => { try { if (!wc.debugger.isAttached()) wc.debugger.attach('1.3'); await wc.debugger.sendCommand('HeapProfiler.collectGarbage'); } catch {} };
      // --soak-heap=<folder>: heap snapshots of this (the main) process after the first 3 minutes and at
      // the end, to see what it keeps (compare them in Chrome's DevTools, Memory tab).
      const heapArg = process.argv.find((a) => a.startsWith('--soak-heap='));
      const heapDir = heapArg ? heapArg.slice('--soak-heap='.length) : '';
      // --soak-no-audio: the sessions after the first capture no system sound (then the engine's
      // capturer is not started at all while native capture is in use), to tell its share apart.
      if (process.argv.includes('--soak-no-audio')) await hostWin.webContents.executeJavaScript('cfg.audio = false; 1');
      // Windows: the handles (kernel, GDI, USER) of this process and the host page's, which grow when
      // something is opened per session and never closed.
      let handles = () => null;
      if (process.platform === 'win32') {
        try {
          const koffi = require('koffi'), k32 = koffi.load('kernel32.dll'), u32 = koffi.load('user32.dll');
          const OpenProcess = k32.func('OpenProcess', 'void *', ['uint32', 'bool', 'uint32']);
          const CloseHandle = k32.func('CloseHandle', 'bool', ['void *']);
          const GetProcessHandleCount = k32.func('GetProcessHandleCount', 'bool', ['void *', koffi.out(koffi.pointer('uint32'))]);
          const GetGuiResources = u32.func('GetGuiResources', 'uint32', ['void *', 'uint32']);
          handles = (pid) => {
            const h = OpenProcess(0x1000, false, pid); // PROCESS_QUERY_LIMITED_INFORMATION
            if (!h) return null;
            try { const n = [0]; GetProcessHandleCount(h, n); return { k: n[0], gdi: GetGuiResources(h, 0), user: GetGuiResources(h, 1) }; } finally { CloseHandle(h); }
          };
        } catch (e) { info(`soak: handle counts not available (${e.message})`); }
      }
      const sample = async () => {
        await gcPage(hostWin.webContents); await gcPage(w.webContents);
        if (gcMain) { gcMain(); gcMain(); }
        await sleep(500);
        const by = {}, hostPid = hostWin.webContents.getOSProcessId(), clientPid = w.webContents.getOSProcessId();
        for (const p of app.getAppMetrics()) {
          const k = p.pid === hostPid ? 'hostPage' : p.pid === clientPid ? 'clientPage' : p.type === 'Tab' ? 'renderer' : p.type.toLowerCase();
          by[k] = (by[k] || 0) + (p.memory.privateBytes || p.memory.workingSetSize || 0);
        }
        const heap = async (wc) => { try { return Math.round((await wc.executeJavaScript('performance.memory ? performance.memory.usedJSHeapSize : 0')) / 1048576); } catch { return -1; } };
        const m = process.memoryUsage(), r1 = (b) => Math.round(b / 104857.6) / 10; // MB with one decimal
        const hm = handles(process.pid) || {}, hh = handles(hostPid) || {};
        return { min: +((Date.now() - t0) / 60e3).toFixed(1), browser: mb(by.browser || 0), gpu: mb(by.gpu || 0), hostPage: mb(by.hostPage || 0), clientPage: mb(by.clientPage || 0),
          utility: mb(by.utility || 0), hostHeap: await heap(hostWin.webContents), clientHeap: await heap(w.webContents),
          mainHeap: r1(m.heapUsed), mainHeapTotal: r1(m.heapTotal), mainExt: r1(m.external), mainK: hm.k, mainGdi: hm.gdi, mainUser: hm.user, hostK: hh.k, hostGdi: hh.gdi, hostUser: hh.user, sessions: 0 };
      };
      let snapped = false;
      const snapshot = (name) => { if (!heapDir) return; try { fs.mkdirSync(heapDir, { recursive: true }); info(`soak heap snapshot ${require('v8').writeHeapSnapshot(path.join(heapDir, name))}`); } catch (e) { info(`soak heap snapshot failed: ${e.message}`); } };
      const rows = [];
      let n = 0, reconnects = 0;
      while (Date.now() < end) {
        await sleep(5000);
        n++;
        if (n % 3 === 0) await key('ArrowRight');                                   // every 15 s: another monitor
        if (n % 12 === 6) { await key('ArrowUp'); await sleep(2500); await key('Digit1'); } // every minute: the overview and back
        if (n % 12 === 0) {                                                           // every minute: the host drops the session
          await hostWin.webContents.executeJavaScript(`teardown('soak', true); 1`);
          const [back] = await until((x) => x.state === 'connected' && x.frames > 0, 30);
          if (back) reconnects++;
        }
        // 15, 35 and 55 s after each reconnect: right after one, the main process holds the new
        // session's start-up allocations for a few seconds, and such samples skewed the medians.
        if (n % 4 === 3) {
          const r = await sample(); r.sessions = reconnects; rows.push(r);
          if (!snapped && r.min >= 3) { snapped = true; snapshot('main-early.heapsnapshot'); }
        }
      }
      snapshot('main-late.heapsnapshot');
      for (const r of rows) info(`soak ${String(r.min).padStart(5)} min  browser ${r.browser} MB  gpu ${r.gpu} MB  host page ${r.hostPage} MB  client page ${r.clientPage} MB  utility ${r.utility} MB  heaps host ${r.hostHeap} / client ${r.clientHeap} / main ${r.mainHeap} (of ${r.mainHeapTotal}) MB  main external ${r.mainExt} MB` +
        (r.mainK != null ? `  handles main ${r.mainK}/${r.mainGdi}/${r.mainUser} host ${r.hostK}/${r.hostGdi}/${r.hostUser}` : '') + `  reconnects ${r.sessions}`);
      // Growth: the median of the samples in the last third against the median of those in the first
      // third after the first 3 minutes (a reconnect makes a sample spike now and then), per reconnect.
      const after = rows.filter((r) => r.min >= 3), third = Math.max(1, Math.floor(after.length / 3));
      const median = (list, k) => { const v = list.map((r) => r[k]).sort((a, b) => a - b); return v[Math.floor(v.length / 2)] || 0; };
      const first = after.slice(0, third), lastRows = after.slice(-third);
      const done = lastRows.length ? lastRows[lastRows.length - 1].sessions - first[0].sessions : 0;
      const per = (k) => (done > 0 ? +((median(lastRows, k) - median(first, k)) / done).toFixed(1) : 0);
      const growth = { browser: per('browser'), gpu: per('gpu'), hostPage: per('hostPage'), clientPage: per('clientPage'), hostHeap: per('hostHeap'), clientHeap: per('clientHeap'), mainHeap: per('mainHeap'), mainHeapTotal: per('mainHeapTotal'), mainExt: per('mainExt'),
        ...(rows.some((r) => r.mainK != null) ? { mainHandles: per('mainK'), mainGdi: per('mainGdi'), hostHandles: per('hostK'), hostGdi: per('hostGdi') } : {}) };
      const sum = growth.browser + growth.hostPage + growth.clientPage;
      check(`soak: ${minutes} min, ${reconnects} reconnects, what each session leaves behind stays under 2 MB`, sum < 2 && reconnects >= Math.floor(minutes * 0.6),
        `MB per reconnect (median of the last third minus the first): ${JSON.stringify(growth)}`);
      const pass = results.every(Boolean);
      console.log(pass ? '[selftest] ALL PASS' : '[selftest] SOME FAILED');
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
      return app.exit(pass ? 0 : 1);
    }

    // --dump-phone=<file.png>: pictures of the phone layout (a client window of a phone's size, 915x412
    // and 412x915, with '#touch'), with the key row open, and half way through two fingers moved sideways
    // (<file>-landscape-swipe.png, with more than one monitor), then exit. No window is shown.
    const dumpPhone = process.argv.find((a) => a.startsWith('--dump-phone='));
    if (dumpPhone) {
      const out = dumpPhone.split('=')[1];
      for (const [name, width, height] of [['-landscape', 915, 412], ['-portrait', 412, 915]]) {
        const pw = new BrowserWindow({ show: false, width, height, useContentSize: true, webPreferences: { backgroundThrottling: false } });
        await pw.loadFile(file, { hash: `k=${cfg.key}&auto&ro&touch` });
        const pjs = (code) => pw.webContents.executeJavaScript(code);
        for (let i = 0; i < 30; i++) { await sleep(1000); if (await pjs(`window.__rd.state === 'connected' && window.__rd.frames > 20`)) break; }
        await pjs(`document.getElementById('keyBtn').click(); [...document.getElementById('keyrow').children].find((b) => b.dataset.code === 'ControlLeft').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true })); 1`);
        await sleep(1500);
        fs.writeFileSync(out.replace(/\.png$/, name + '.png'), (await pw.webContents.capturePage()).toPNG());
        await pjs(`document.getElementById('keyBtn').click(); document.getElementById('moreBtn').click(); 1`);
        await sleep(800);
        fs.writeFileSync(out.replace(/\.png$/, name + '-settings.png'), (await pw.webContents.capturePage()).toPNG());
        await pjs(`document.getElementById('moreBtn').click(); document.getElementById('keyBtn').click(); 1`);
        // The magnifier in the black margin, the pointer standing still a third into the picture (<file>-<way>-lens.png);
        // and with the host asked for no more pixels than the picture needs (-lens-soft.png).
        for (const sharp of [true, false]) {
          await pjs(`setTouchMode('pad'); LENS.sharp = ${sharp}; mainView.padAt = { d: mainView.sel, x: .33, y: .42 }; Object.assign(lensOf(mainView), { want: true, used: true }); layout(mainView); lastView = ''; sendView(true); 1`);
          await sleep(4000);
          fs.writeFileSync(out.replace(/\.png$/, name + (sharp ? '-lens' : '-lens-soft') + '.png'), (await pw.webContents.capturePage()).toPNG());
          console.log('[selftest] INFO  lens' + name + (sharp ? '' : ' (soft)') + ': ' + await pjs(`JSON.stringify({ box: (({ x, y, w, h, k, side }) => ({ x, y, w, h, k, side }))(lensBox(mainView) || {}), view: lastView, res: window.__rd.res })`));
        }
        // Half way through two fingers moved sideways (with more than one monitor): the picture following the fingers
        // and the monitor that comes named at its side; then given up.
        const swiping = await pjs(`(async () => {
          if (monitors.length < 2) return false;
          document.getElementById('keyBtn').click();
          document.head.appendChild(document.createElement('style')).textContent = '.swipe { transition: none !important; }'; // a hidden window runs no transitions
          setTouchMode('pad');
          const R = mainView.root.getBoundingClientRect(), v = mainView.panes[0].video, wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
          const P = (type, id, fx) => v.dispatchEvent(new PointerEvent(type, { pointerType: 'touch', pointerId: id, isPrimary: id === 61, clientX: R.left + R.width * fx, clientY: R.top + R.height / 2, bubbles: true, cancelable: true }));
          P('pointerdown', 61, .66); P('pointerdown', 62, .74);
          for (let i = 1; i <= 6; i++) { await wait(16); const x = .7 - .4 * i / 6; P('pointermove', 61, x - .04); P('pointermove', 62, x + .04); }
          window.__phoneSwipeEnd = () => { P('pointercancel', 61, .26); P('pointercancel', 62, .34); };
          return true;
        })()`);
        if (swiping) {
          await sleep(1500); // a hidden window draws late: earlier, the picture was caught half way
          fs.writeFileSync(out.replace(/\.png$/, name + '-swipe.png'), (await pw.webContents.capturePage()).toPNG());
          await pjs('window.__phoneSwipeEnd(); 1');
        }
        pw.destroy();
      }
      console.log('[selftest] INFO  phone pictures written next to ' + out);
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
      return app.exit(0);
    }

    // --dump-panel=<file.png>: pictures of the arrangement panel for checking its design, then exit.
    // It is drawn as if this PC had two 2560x1440 screens; nothing is applied and no window is opened.
    const dumpPanel = process.argv.find((a) => a.startsWith('--dump-panel='));
    if (dumpPanel) {
      const out = dumpPanel.split('=')[1], shot = async (name) => fs.writeFileSync(out.replace(/\.png$/, name + '.png'), (await w.webContents.capturePage()).toPNG());
      await js(`mainView.layoutSig = 'demo'; arr.snap = true; document.head.appendChild(document.createElement('style')).textContent = '* { transition: none !important; }'; arrOpen().then(() => { const s = { left: 0, top: 0, width: 2560, height: 1440, availLeft: 0, availTop: 0, availWidth: 2560, availHeight: 1440 };
        arr.cs = { list: [s, { ...s, left: 2560, availLeft: 2560 }], cur: 0 }; arr.A = monitors.map((_, h) => (h < 2 ? h : null)); arr.prev = arr.A.slice(); arrBuild(); arrPaint(arr.A); })`);
      await sleep(3500);
      await shot('');
      await js(`document.getElementById('arrHelp').click(); 1`);
      await sleep(400);
      await shot('-help');
      await js(`document.getElementById('arrHelp').click(); 1`);
      const dbg = await js(`(() => { const t = arr.host[1], r = t.lcd.getBoundingClientRect(), b = arr.host[2] || arr.host[0], q = b.lcd.getBoundingClientRect(), el = document.getElementById('arr');
        const fire = (type, target, x, y, ctrl) => target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, pointerId: 7, clientX: x, clientY: y, ctrlKey: !!ctrl }));
        fire('pointerdown', t.lcd, r.left + 30, r.top + 30); fire('pointermove', el, r.left + 60, r.top + 40); fire('pointermove', el, q.left + q.width / 2, q.top + q.height / 2, true);
        return JSON.stringify({ drag: !!arr.drag, moved: arr.drag && arr.drag.moved, aim: arr.drag && arr.drag.aim && arr.drag.aim.i, shown: arr.shown }); })()`);
      console.log('[selftest] INFO  panel drag state: ' + dbg);
      await sleep(1500);
      await shot('-ctrl-drag');
      await js(`(() => { const el = document.getElementById('arr'), q = arr.host[0].lcd.getBoundingClientRect();
        el.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: q.left + q.width / 2, clientY: q.top + q.height / 2, pointerId: 7 })); })()`);
      await sleep(1500);
      await shot('-swap-drag');
      await js(`arrDragEnd(false); arrPaint([null, 0, 0].slice(0, monitors.length)); 1`);
      await sleep(1500);
      await shot('-together');
      console.log('[selftest] INFO  panel pictures written next to ' + out);
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
      return app.exit(0);
    }

    [ok, s] = await until((x) => !!x.cursor, 5);
    // A standard cursor arrives as its CSS name, any other as a picture (e.g. X11's own cursor under Xvfb).
    check('cursor shape sync', ok && (s.cursor === 'image' ? s.cursorCss.startsWith('url(') : s.cursorCss === s.cursor), `host cursor = ${s.cursor}`);

    // The browser must not be able to take a drag over (its own drag-and-drop or text selection),
    // and when it does end the pointer's events, the button held on the host is let go.
    {
      const r = await js(`(() => {
        const v = mainView.panes[0].video, b = v.getBoundingClientRect(), before = { ...window.__rd.ptr };
        const drag = new DragEvent('dragstart', { bubbles: true, cancelable: true }), sel = new Event('selectstart', { bubbles: true, cancelable: true });
        v.dispatchEvent(drag); v.dispatchEvent(sel);
        const o = { bubbles: true, cancelable: true, pointerId: 7, pointerType: 'mouse', button: 0, buttons: 1, clientX: b.left + b.width / 2, clientY: b.top + b.height / 2 };
        v.dispatchEvent(new PointerEvent('pointerdown', o));
        const heldAfterDown = held;
        v.dispatchEvent(new PointerEvent('pointercancel', { ...o, buttons: 0 }));
        return { drag: drag.defaultPrevented, sel: sel.defaultPrevented, heldAfterDown, held, cancel: window.__rd.ptr.cancel - before.cancel, released: window.__rd.ptr.released - before.released,
          noSelect: getComputedStyle(document.body).userSelect === 'none' };
      })()`);
      check('the browser cannot take a drag over; a cancelled pointer lets go of the host button',
        r.drag && r.sel && r.noSelect && r.heldAfterDown === 1 && r.held === 0 && r.cancel === 1 && r.released === 1, JSON.stringify(r));
    }
    [ok, s] = await until((x) => !!x.others, 12);
    check('the host says whether another remote session is connected', ok,
      ok ? `Chrome Remote Desktop ${s.others.crd ? 'connected' : 'not connected'}, windows dragged ${s.others.outline ? 'as an outline' : 'with their contents'}` : 'no message');

    // The client window is smaller than the monitor, so the host must send fewer pixels - but never fewer than
    // shown. It scales by steps (SCALE_STEPS in host.js): the largest step that still covers the shown size.
    // Shown at 828 of 1024 (a factor 1.24, as on GitHub's 1024x768 Windows runners) no step fits and the
    // full size is right; the check expected "fewer" whenever the window was smaller, which a 1920-wide
    // monitor always made true, and failed there.
    const main = s.sel;
    const STEPS = [1, 1.25, 1.5, 2, 2.5, 3, 4, 6, 8];
    const expectW = (x, need) => {
      const m = x.mons[main], f = need.w > 0 && need.h > 0 ? Math.max(m.w / need.w, m.h / need.h) : 1;
      return m.w / (STEPS.filter((st) => st <= f + 0.01).pop() || 1);
    };
    [ok, s] = await until((x) => {
      const need = JSON.parse(x.view).find((e) => e.i === main), got = width(x.res[main]);
      return need && got > 0 && got >= need.w - 2 && Math.abs(got - expectW(x, need)) <= 2;
    }, 15);
    const encOf = (x) => (x.host && x.host.mons ? Object.entries(x.host.mons).map(([i, m]) => `monitor ${Number(i) + 1} ${m.res} ${m.impl}`).join('; ') : '?');
    const nativeName = input.wayland ? 'native (GNOME Wayland: the screen cast of Mutter through PipeWire, platform/pwcapture.js)' : process.platform === 'linux' ? 'native (X11: XDamage and MIT-SHM, platform/x11capture.js)' : 'native (native/capture.cpp)';
    info('screen capture: ' + (await hostWin.webContents.executeJavaScript(`session && session.native ? ${JSON.stringify(nativeName)} : "the browser engine's"`)));
    // The page's process finds the shell's modules (koffi) too: code an update put into the data folder did not
    // before 0.8.1 (the page's process does not search NODE_PATH by itself), and ran on the engine's capturer.
    { const why = await hostWin.webContents.executeJavaScript('window.hostApi && window.hostApi.nativeWhy ? window.hostApi.nativeWhy() : "?"');
      check('the native capturer loads in the host page (no module missing)', !/cannot find module|^\?$/i.test(why), why ? `not loaded: ${why}` : 'loaded'); }
    await sleep(4500); s = await state(); info('video encoder: ' + encOf(s) + ' (libaom = AV1 on the CPU, MediaFoundation = H.264 on the graphics card, OpenH264 = H.264 on the CPU)');
    { const hs = await hostWin.webContents.executeJavaScript('session && session.lastHs ? { cap: session.lastHs.cap, capWhy: session.lastHs.capWhy || "" } : null');
      check('the host says which capturer it uses, and why not natively (hs.cap, kept in the diagnostics log)', hs && (hs.cap === 'native' || (hs.cap === 'engine' && hs.capWhy)),
        hs ? hs.cap + (hs.capWhy ? ': ' + hs.capWhy : '') : 'no host statistics'); }
    { const need = JSON.parse(s.view).find((e) => e.i === main);
      check('sends only as many pixels as are shown', ok, `monitor ${main + 1} is ${s.mons[main].w}x${s.mons[main].h}, shown at ${need ? need.w + 'x' + need.h : '?'}, received ${s.res[main]}, expected width ${need ? Math.round(expectW(s, need)) : '?'}`); }

    await js(`setFit(mainView, '1:1')`);
    [ok, s] = await until((x) => width(x.res[main]) === x.mons[main].w, 15);
    check('1:1 mode receives the full resolution', ok, `received ${s.res[main]}`);
    await js(`setFit(mainView, 'fit')`);

    // A window the client app reports minimized (its preload marks the document, client/preload.js) is
    // not asked for, and is again once it is back.
    {
      const mark = (on) => js(`${on ? "document.documentElement.dataset.mrHidden = '1'" : 'delete document.documentElement.dataset.mrHidden'}; document.dispatchEvent(new Event('mrshown')); 1`);
      await mark(true);
      const [paused, sp] = await until((x) => x.view === '[]' && !(x.fps[main] > 0), 12);
      await mark(false);
      const [back, sb] = await until((x) => JSON.parse(x.view || '[]').some((e) => e.i === main) && x.fps[main] > 0, 12);
      check('a window the client app reports minimized is not sent, and is again when it is back', paused && back, `minimized: requested ${sp.view}, ${sp.fps[main]} fps; back: ${sb.fps[main]} fps`);
    }

    if (N > 1) {
      [ok, s] = await until((x) => onlyFps(x, main), 12);
      check('only viewed monitors are sent', ok, `fps per monitor ${JSON.stringify(s.fps)}`);

      const next = (main + 1) % N;
      await key('ArrowRight');
      [ok, s] = await until((x) => x.sel === next && onlyFps(x, next), 12);
      check('Ctrl+Alt+Right switches the monitor', ok, `now showing monitor ${typeof s.sel === 'number' ? s.sel + 1 : s.sel}, fps ${JSON.stringify(s.fps)}`);

      await key('ArrowUp');
      [ok, s] = await until((x) => x.sel === 'all' && Object.values(x.fps).every((f) => f > 0) && Object.keys(x.res).every((i) => width(x.res[i]) > 0 && width(x.res[i]) < x.mons[i].w), 15);
      check('overview shows every monitor, scaled down', ok, `received ${Object.values(s.res).join(', ')}`);

      await key('Digit1');
      [ok, s] = await until((x) => x.sel === 0, 5);
      check('Ctrl+Alt+1 selects monitor 1', ok);

      const plan = await js(`JSON.stringify([planLayout(3, 3, 1, 0), planLayout(3, 2, 0, 1), planLayout(2, 3, 2, 0)].map((p) => Object.fromEntries(Object.entries(p).map(([k, v]) => [k, v.sel]))))`);
      check('layout plan keeps left-to-right order', plan === JSON.stringify([{ 0: 0, 1: 1, 2: 2 }, { 0: 1, 1: 2 }, { 1: 0, 2: 1 }]), plan);

      // Arrangement panel. First the rules for dragging one tile onto another (host monitors 1..3, this PC's screens 1..2).
      const ops = await js(`JSON.stringify([
        arrOp([0, 1, null], { kind: 'host', i: 1 }, { kind: 'host', i: 2 }, false),
        arrOp([0, 1, null], { kind: 'host', i: 1 }, { kind: 'host', i: 2 }, true),
        arrOp([0, 1, null], { kind: 'host', i: 0 }, { kind: 'host', i: 1 }, false),
        arrOp([0, 1, null], { kind: 'client', i: 1 }, { kind: 'host', i: 2 }, false),
        arrOp([0, 1, null], { kind: 'client', i: 1 }, { kind: 'host', i: 0 }, false),
        arrOp([0, 1, null], { kind: 'host', i: 2 }, { kind: 'client', i: 0 }, true),
        arrOp([0, 1, null], { kind: 'client', i: 0 }, { kind: 'client', i: 1 }, false),
      ])`);
      check('arrangement: move swaps, Ctrl adds, onto an unused monitor takes over',
        ops === JSON.stringify([[0, null, 1], [0, 1, 1], [1, 0, null], [0, null, 1], [1, 0, null], [0, 1, 0], [1, 0, null]]), ops);

      // Applying an arrangement (with a single screen of this PC, so no window is opened here).
      const one = `{ list: [{ left: 0, top: 0, width: 1920, height: 1080, availLeft: 0, availTop: 0, availWidth: 1920, availHeight: 1080 }], cur: 0 }`;
      await js(`applyAssign(monitors.map((_, h) => (h < 2 ? 0 : null)), ${one})`);
      [ok, s] = await until((x) => x.panes === 2 && x.fps[0] > 0 && x.fps[1] > 0 && Object.keys(x.fps).every((i) => Number(i) < 2 || x.fps[i] === 0), 15);
      check('arrangement: one screen shows two monitors together', ok, `showing ${JSON.stringify(s.sel)}, fps ${JSON.stringify(s.fps)}`);
      await js(`applyAssign(monitors.map(() => null), ${one})`);
      [ok, s] = await until((x) => x.sel === 'none' && x.empty && Object.values(x.fps).every((f) => f === 0), 12);
      check('arrangement: a screen can be left empty (nothing is sent)', ok, `fps ${JSON.stringify(s.fps)}`);

      // The panel itself: every monitor is shown small while it is open, and a drag changes what the window shows.
      await js(`arrOpen().then(() => { arr.cs = ${one}; arr.A = monitors.map((_, h) => (h === 0 ? 0 : null)); arr.prev = arr.A.slice(); arrBuild(); arrPaint(arr.A); applyAssign(arr.A, arr.cs); })`);
      [ok, s] = await until((x) => x.sel === 0 && JSON.parse(x.view).length === x.monitors, 12);
      const tiles = await js(`({ host: arr.host.length, client: arr.client.length, shown: document.getElementById('arr').style.display, live: arr.host.every((t) => t.videos.size === 1),
        os: [document.getElementById('arrHostOs').textContent, document.getElementById('arrClientOs').textContent, document.querySelectorAll('.osTag svg').length] })`);
      // Each PC's operating system next to its name: the host's from its offer (the computer's name
      // before it), this one's from the browser. The computer's name is compared here, not printed.
      const osName = process.platform === 'win32' ? /^Windows 1[01]$/ : process.platform === 'linux' ? /\S/ : /^macOS/;
      const hostTag = [cfg.hostOs.pc, cfg.hostOs.name].filter(Boolean).join(' · '), tagOk = tiles.os[0] === hostTag && osName.test(cfg.hostOs.name);
      tiles.os[0] = tagOk ? `(the computer's name and ${cfg.hostOs.name})` : '(not what the host sent)';
      check('arrangement panel: shows every host monitor live, and each PC\'s operating system', ok && tiles.host === N && tiles.client === 1 && tiles.shown === 'flex' && tiles.live
        && tagOk && osName.test(tiles.os[1]) && tiles.os[2] === 2, JSON.stringify(tiles) + ' requested ' + s.view);
      await js(`(() => {
        const at = (t) => { const r = t.lcd.getBoundingClientRect(); return { clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }; };
        const fire = (type, target, pos, extra) => target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, pointerId: 7, ...pos, ...extra }));
        const a = at(arr.host[0]), b = at(arr.host[1]);
        fire('pointerdown', arr.host[0].lcd, a);
        fire('pointermove', document.getElementById('arr'), { clientX: (a.clientX + b.clientX) / 2, clientY: a.clientY });
        fire('pointermove', document.getElementById('arr'), b);
        fire('pointerup', document.getElementById('arr'), b);
      })()`);
      [ok, s] = await until((x) => x.sel === 1, 10);
      const after = await js(`JSON.stringify(arr.A)`);
      check('arrangement panel: dragging one monitor onto another swaps them', s.sel === 1 && JSON.parse(after)[0] === null && JSON.parse(after)[1] === 0, `window shows monitor ${typeof s.sel === 'number' ? s.sel + 1 : s.sel}, arrangement ${after}`);
      await js(`(() => { const t = arr.host[1].lcd, r = t.getBoundingClientRect(), pos = { clientX: r.left + 20, clientY: r.top + 20 };
        for (const type of ['pointerdown', 'pointerup']) (type === 'pointerdown' ? t : document.getElementById('arr')).dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, pointerId: 7, ...pos })); })()`);
      const offA = await js(`JSON.stringify(arr.A)`);
      await js(`(() => { const t = arr.host[1].lcd, r = t.getBoundingClientRect(), pos = { clientX: r.left + 20, clientY: r.top + 20 };
        for (const type of ['pointerdown', 'pointerup']) (type === 'pointerdown' ? t : document.getElementById('arr')).dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, pointerId: 7, ...pos })); })()`);
      const onA = await js(`JSON.stringify(arr.A)`);
      check('arrangement panel: a click turns a monitor off, another click brings it back', JSON.parse(offA).every((x) => x === null) && JSON.parse(onA)[1] === 0, `${offA} then ${onA}`);
      await js(`arrClose(); applyAssign(monitors.map((_, h) => (h === 0 ? 0 : null)), ${one})`);
      [ok, s] = await until((x) => x.sel === 0 && onlyFps(x, 0), 12);
      check('arrangement: back to one monitor', ok, `fps ${JSON.stringify(s.fps)}`);
    } else {
      info('single monitor host: monitor switching, overview and arrangement checks skipped');
    }

    // Things dragged out of the remote picture. No drag is started here and nothing is clicked or typed:
    // the file channel is driven directly and the remaining pieces are checked one by one.
    {
      const crypto = require('crypto');
      const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
      const src = fs.mkdtempSync(path.join(os.tmpdir(), 'pangmote-dragsrc-')), dst = fs.mkdtempSync(path.join(os.tmpdir(), 'pangmote-dragdst-'));
      const big = path.join(src, 'big file \ud55c\uae00.bin'), small = path.join(src, 'note.txt');
      fs.writeFileSync(big, crypto.randomBytes(3 * 1024 * 1024 + 123));
      fs.writeFileSync(small, 'hello drag\n');
      // A file inside a dragged folder travels with its path in it; an empty folder as a 'dir' entry.
      const offered = await Promise.all([offerFile(big), offerFile(small), { id: '', name: 'proj/empty', size: 0, dir: true }, offerFile(small, 'proj/sub/note.txt')]);
      await js(`window.__rd.keepFiles = true; window.__rd.files = []; 1`);
      await hostWin.webContents.executeJavaScript(`sendFiles(session, ${JSON.stringify(offered)}); 1`);
      [ok, s] = await until((x) => x.files.length === 3, 25);
      check('dragged-out files arrive intact, with their folders', ok && s.files[0].sha === sha(big) && s.files[1].sha === sha(small) && s.files[0].name === path.basename(big)
        && s.files[2].name === 'proj/sub/note.txt' && s.files[2].sha === sha(small),
        ok ? s.files.map((f) => `${f.name}: ${f.size} bytes`).join(', ') : JSON.stringify(s.files));
      await js(`window.__rd.keepFiles = false; 1`);
      // Files nobody here asked for (nothing dragged out, no copied files wanted) are not taken.
      {
        const u0 = await js('window.__rd.xfer.unasked || 0'), n0 = (await state()).files.length;
        await hostWin.webContents.executeJavaScript(`sendFiles(session, ${JSON.stringify([await offerFile(small)])}); 1`);
        let u = u0;
        for (let i = 0; i < 40 && u === u0; i++) { await sleep(100); u = await js('window.__rd.xfer.unasked || 0'); }
        await sleep(300);
        s = await state();
        check('files the client did not ask for are turned away', u === u0 + 1 && s.files.length === n0 && s.state === 'connected', `turned away ${u - u0}, files ${n0} -> ${s.files.length}`);
      }

      // What a dragged folder becomes on the host: its files with their paths, its empty folders,
      // and nothing behind a link (a junction pointing at the folder itself must not loop).
      {
        const tree = path.join(src, 'tree');
        fs.mkdirSync(path.join(tree, 'a', 'b'), { recursive: true });
        fs.mkdirSync(path.join(tree, 'empty'));
        fs.writeFileSync(path.join(tree, 'a', 'b', 'x.txt'), 'x');
        fs.writeFileSync(path.join(tree, 'top.txt'), 't');
        let linked = false;
        try { fs.symlinkSync(tree, path.join(tree, 'a', 'loop'), 'junction'); linked = true; } catch {}
        const list = [], room = { left: 100, cut: false };
        await listFolder(tree, 'tree', list, room);
        const rels = list.map((e) => (e.dir ? 'dir:' : '') + e.rel).sort();
        check('a dragged folder is listed with its paths, links are not followed', JSON.stringify(rels) === JSON.stringify(['dir:tree/empty', 'tree/a/b/x.txt', 'tree/top.txt']) && !room.cut,
          `${rels.join(', ')}${linked ? ' (a junction back to the folder was skipped)' : ' (no junction could be made here)'}`);
      }

      // Letting go outside every window with a button held. The host's pointer must wait while the
      // host is asked whether a drag-and-drop is under way (a program may take ~0.35 s to start one),
      // then: carry it out when there is one, otherwise let go where it waited, and only after the
      // wait carry on past the edge (a window moved onto a monitor not shown here).
      {
        const leave = await js(`(async () => {
          const v = mainView.panes[0].video, b = v.getBoundingClientRect(), w = window, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
          const inside = { clientX: b.left + b.width / 2, clientY: b.top + b.height / 2, screenX: w.screenX + 40, screenY: w.screenY + 40 };
          const outside = { clientX: -300, clientY: b.top + b.height / 2, screenX: w.screenX - 300, screenY: w.screenY + 40 };
          const fire = (type, at, buttons) => v.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 9, pointerType: 'mouse', button: 0, buttons, ...at }));
          const sent = (t) => window.__rd.trace.filter((m) => m.t === t);
          const res = {};
          // While tracing nothing is sent at all, so the view-only lock can be lifted for the test.
          window.__rd.trace = []; READONLY = false;
          try {
          hostDrag = false; window.__rd.trace = [];
          fire('pointerdown', inside, 1); fire('pointermove', outside, 1);
          res.heldBack = sent('mm').length === 0 && sent('dragq').length === 1;
          fire('pointerup', outside, 0);
          await sleep(${700 + 450});
          res.letGoWhereItWaited = sent('mu').length === 1 && sent('mu')[0].x >= 0 && sent('mu')[0].x <= 1 && sent('dragout').length === 0;
          // (outPending = 0 below stands for the host's answer to a dragout, which never comes while tracing)
          window.__rd.trace = []; drop = null; outPending = 0;
          fire('pointerdown', inside, 1); fire('pointermove', outside, 1);
          hostDrag = true; fire('pointermove', outside, 1);
          res.outMode = mainView.dragOut === true;
          fire('pointerup', outside, 0);
          res.carriedOut = sent('dragout').length === 1 && sent('mu').length === 0;
          // Back into the window before the host has ended its drag: no move (one without the button would
          // have the host let go where its pointer waited, a drop there), until the host answers.
          fire('pointermove', inside, 0);
          res.noMoveUntilTheHostAnswers = sent('mm').length === 0;
          gotDragData({ t: 'dragdata', kind: 'none', why: 'nodrag' }); drop = null;
          fire('pointermove', inside, 0);
          res.movesAgainAfterTheAnswer = sent('mm').length === 1;
          window.__rd.trace = []; hostDrag = false; drop = null; outPending = 0;
          fire('pointerdown', inside, 1); fire('pointermove', outside, 1); fire('pointerup', outside, 0);
          setTimeout(() => { hostDrag = true; }, 200);
          await sleep(550);
          res.lateDragCarriedOut = sent('dragout').length === 1 && sent('mu').length === 0;
          window.__rd.trace = []; hostDrag = false; drop = null; outPending = 0;
          fire('pointerdown', inside, 1); fire('pointermove', outside, 1);
          await sleep(${700 + 100});
          fire('pointermove', outside, 1);
          res.pastTheEdgeAfterTheWait = sent('mm').length === 1 && sent('mm')[0].x < 0;
          fire('pointerup', outside, 0);
          await sleep(50);
          // Ctrl held: off the picture - here onto this window's own bar above it - the pointer is over at
          // this PC at once: no moves, not even after the wait, also when Ctrl is let go meanwhile; let go
          // there with no drag on the host: the host lets go where its pointer waited.
          window.__rd.trace = []; hostDrag = false; drop = null; outPending = 0;
          const off = b.left > 10 ? { clientX: b.left - 8, clientY: b.top + b.height / 2 } : b.top > 10 ? { clientX: b.left + 30, clientY: b.top - 8 } : { clientX: b.left + 30, clientY: Math.min(innerHeight - 2, b.bottom + 8) };
          const bar = { ...off, screenX: w.screenX + 40, screenY: w.screenY + 40 }; // in this window, off its picture
          fire('pointerdown', inside, 1); fire('pointermove', { ...bar, ctrlKey: true }, 1);
          await sleep(${700 + 100});
          fire('pointermove', bar, 1);
          res.ctrlCrossedAtOnce = mainView.crossed === true && sent('mm').length === 0 && sent('dragq').length === 1;
          fire('pointerup', bar, 0);
          await sleep(1150);
          res.ctrlLetGoWhereItWaited = sent('mu').length === 1 && sent('mu')[0].x >= 0 && sent('mu')[0].x <= 1 && sent('dragout').length === 0;
          // ... and with a drag on the host, carried out to where it is let go.
          window.__rd.trace = []; drop = null; outPending = 0;
          fire('pointerdown', inside, 1); fire('pointermove', { ...bar, ctrlKey: true }, 1);
          hostDrag = true; fire('pointermove', { ...bar, ctrlKey: true }, 1); fire('pointerup', { ...bar, ctrlKey: true }, 0);
          res.ctrlCarriedOut = sent('dragout').length === 1 && sent('mu').length === 0;
          // The browser did not give the pointer to the picture (Chromium 156 in a page the loader wrote
          // in place, see hold in the page): what follows the press arrives at whatever is under the
          // pointer, outside the window at the root element. It must reach the picture's handlers, once.
          gotDragData({ t: 'dragdata', kind: 'none', why: 'nodrag' }); drop = null;
          window.__rd.trace = []; hostDrag = false; outPending = 0;
          const fireAt = (el, type, at, buttons) => el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 9, pointerType: 'mouse', button: 0, buttons, ...at }));
          const root = document.documentElement;
          fire('pointerdown', inside, 1); fireAt(root, 'pointermove', outside, 1);
          hostDrag = true; fireAt(root, 'pointermove', outside, 1);
          res.notGrantedOutMode = mainView.dragOut === true;
          fireAt(root, 'pointerup', outside, 0);
          res.notGrantedCarriedOut = sent('dragout').length === 1 && sent('mu').length === 0;
          // ... a plain press let go over this window's bar: the button goes up on the host, and the
          // pointer moving over the bar afterwards, no button held, sends nothing.
          gotDragData({ t: 'dragdata', kind: 'none', why: 'nodrag' }); drop = null;
          window.__rd.trace = []; hostDrag = false; outPending = 0;
          fire('pointerdown', inside, 1); fireAt($('bar'), 'pointermove', bar, 1); fireAt($('bar'), 'pointerup', bar, 0);
          res.notGrantedLetGo = sent('md').length === 1 && sent('mm').length === 1 && sent('mu').length === 1;
          fireAt($('bar'), 'pointermove', bar, 0);
          res.notGrantedNoStrayMoves = sent('mm').length === 1;
          } finally { READONLY = true; window.__rd.trace = null; hostDrag = false; drop = null; outPending = 0; }
          return res;
        })()`);
        check('drag out: the host pointer waits to learn whether a drag started, then carries it out or lets go where it waited; with Ctrl it is over at this PC at once', Object.values(leave).every(Boolean), JSON.stringify(leave));
      }

      const out = await js(`(() => { const w = window, at = (x, y) => leftAll({ screenX: x, screenY: y });
        return [at(w.screenX + 50, w.screenY + 50), at(w.screenX - 200, w.screenY + 50), at(w.screenX + w.outerWidth + 30, w.screenY + 50)]; })()`);
      const hd = await hostWin.webContents.executeJavaScript(`api.dragOut(0)`);
      check('drag out: leaving every window is recognised; the host injects nothing in a local trial',
        JSON.stringify(out) === '[false,true,true]' && typeof input.captureClass() === 'string' && hd.kind === 'none', `outside ${JSON.stringify(out)}, host says "${hd.why}"`);

      // The client app's part: received files end up in the folder they were dropped on, never over an existing file.
      const drop = require('../client/shell')._drop;
      const stage = (name, from) => { const d = fs.mkdtempSync(path.join(src, 's')), f = path.join(d, name); fs.copyFileSync(from, f); return f; };
      fs.writeFileSync(path.join(dst, 'note.txt'), 'already here');
      const placed = await drop.placeFiles([stage('note.txt', small), stage(path.basename(big), big)], { at: Date.now(), own: false, cls: 'CabinetWClass', folder: Promise.resolve(dst) });
      // Windows' clipboard file list (CF_HDROP); other platforms have their own format (see --clip-check).
      const buf = input.dropFilesBuffer(['C:\\a.txt', 'D:\\b c.txt']), hdrop = process.platform !== 'win32' ||
        (buf.readUInt32LE(0) === 20 && buf.readUInt32LE(16) === 1 && buf.toString('utf16le', 20) === 'C:\\a.txt\0D:\\b c.txt\0\0');
      if (process.platform !== 'win32') info('CF_HDROP buffer check skipped: that clipboard format is Windows-only (the Linux formats are in --clip-check)');
      check('drop into a folder: files are saved there under a free name',
        placed.how === 'saved' && fs.readFileSync(path.join(dst, 'note.txt'), 'utf8') === 'already here' && fs.readFileSync(path.join(dst, 'note (2).txt'), 'utf8') === 'hello drag\n'
        && sha(path.join(dst, path.basename(big))) === sha(big) && drop.safeName('..\\..\\evil:na|me?.txt') === '.._.._evil_na_me_.txt' && drop.safeName('CON') === 'file' && hdrop,
        `${fs.readdirSync(dst).length} files in the folder`);
      // A received folder: names from the other side can never climb out of the staging folder, and
      // the folder (with an empty sub-folder) lands in the target under a free name.
      {
        const g = fs.mkdtempSync(path.join(src, 'g'));
        const escaped = drop.stagedPath(g, '../..\\evil/./sub/..\\CON');
        fs.mkdirSync(path.join(g, 'proj', 'sub'), { recursive: true });
        fs.mkdirSync(path.join(g, 'proj', 'empty'));
        fs.writeFileSync(path.join(g, 'proj', 'sub', 'a.txt'), 'x');
        fs.mkdirSync(path.join(dst, 'proj'));
        const r = await drop.placeFiles([path.join(g, 'proj')], { at: Date.now(), own: false, cls: 'CabinetWClass', folder: Promise.resolve(dst) });
        check('drop of a folder: it keeps its inside and never overwrites; received names cannot leave the staging folder',
          r.how === 'saved' && escaped.startsWith(g + path.sep) && path.relative(g, escaped) === path.join('evil', 'sub', 'file')
          && fs.readFileSync(path.join(dst, 'proj (2)', 'sub', 'a.txt'), 'utf8') === 'x' && fs.statSync(path.join(dst, 'proj (2)', 'empty')).isDirectory(),
          `staged as ${path.relative(g, escaped)}, placed as ${fs.readdirSync(dst).filter((n) => n.startsWith('proj')).join(', ')}`);
      }

      if (process.argv.includes('--clip-check')) {
        // Opt-in: puts two files on this PC's clipboard and reads them back. Only when the clipboard
        // holds nothing or plain text, which is put back afterwards.
        const { clipboard, ClipboardItem } = require('electron');
        const keep = await keepTextClipboard(['text/plain']);
        if (keep) {
          const set = await input.setClipboardFiles([big, small]), back = await input.clipboardFiles();
          // Linux: what a file manager that writes text/uri-list alone (KDE's Dolphin) puts there is read as well.
          let uriList = [big, small];
          if (process.platform === 'linux') {
            await clipboard.write([new ClipboardItem({ 'text/uri-list': [big, small].map((f) => require('url').pathToFileURL(f).href).join('\r\n') + '\r\n' })]);
            uriList = await input.clipboardFiles();
          }
          await restoreClipboard(keep);
          const after = await keepTextClipboard(['text/plain']);
          check('files can be put on the clipboard', set && JSON.stringify(back) === JSON.stringify([big, small]) && JSON.stringify(uriList) === JSON.stringify([big, small]) && JSON.stringify(after) === JSON.stringify(keep),
            `${back.length} read back${process.platform === 'linux' ? `, ${uriList.length} from text/uri-list` : ''}, the text put back`);
        } else info('clipboard check skipped: the clipboard holds more than plain text');
      }
      for (const d of [src, dst]) try { fs.rmSync(d, { recursive: true, force: true }); } catch {}
    }

    // Files dragged or pasted in, onto the host: they travel over an 'upload' channel and are written
    // under the host's inbox (a local trial never drops or pastes them). Names from the client can
    // never leave the transfer's folder, a file that sends more than it announced is refused.
    {
      const inbox = path.join(os.tmpdir(), 'pangmote-in');
      const shaOf = (file) => require('crypto').createHash('sha256').update(fs.readFileSync(file)).digest('hex');
      const before = new Set(fs.existsSync(inbox) ? fs.readdirSync(inbox) : []);
      const r = await js(`(async () => {
        const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
        const bytes = new Uint8Array(1500000); for (let i = 0; i < bytes.length; i += 4096) crypto.getRandomValues(bytes.subarray(i, Math.min(bytes.length, i + 4096)));
        const hex = async (b) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', b))].map((x) => x.toString(16).padStart(2, '0')).join('');
        const a = new File([bytes], 'a.bin'), b = new File(['hello in\\n'], 'b.txt'), evil = new File(['x'], 'evil.txt');
        const x0 = { ...window.__rd.xfer };
        READONLY = false;
        try {
          await upload(mainView, 'drop', null, { files: [{ file: a, rel: 'a.bin' }, { file: b, rel: 'proj/sub/b.txt' }, { file: evil, rel: '../../evil.txt' }], dirs: ['proj/empty'] });
          for (let i = 0; i < 60 && window.__rd.xfer.inDone === x0.inDone && window.__rd.xfer.inFailed === x0.inFailed; i++) await sleep(250);
          const dropped = { how: window.__rd.xfer.inHow, done: window.__rd.xfer.inDone - x0.inDone };
          // paste with files on the clipboard: a synthetic paste event carrying them
          const dt = new DataTransfer(); dt.items.add(new File(['pasted'], 'p.txt'));
          document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
          for (let i = 0; i < 40 && window.__rd.xfer.inDone === x0.inDone + 1; i++) await sleep(250);
          const pasted = { how: window.__rd.xfer.inHow, done: window.__rd.xfer.inDone - x0.inDone };
          // a file that sends more than it announced
          const ch = pc.createDataChannel('upload', { ordered: true }); ch.binaryType = 'arraybuffer';
          await new Promise((res) => { ch.onopen = res; setTimeout(res, 5000); });
          const failed0 = window.__rd.xfer.inFailed;
          ch.send(JSON.stringify({ t: 'begin', mode: 'drop', at: null })); ch.send(JSON.stringify({ t: 'file', name: 'liar.bin', size: 3 })); ch.send(new Uint8Array(10).buffer);
          for (let i = 0; i < 40 && window.__rd.xfer.inFailed === failed0; i++) await sleep(100);
          return { dropped, pasted, liarRefused: window.__rd.xfer.inFailed > failed0, sha: await hex(bytes) };
        } finally { READONLY = true; }
      })()`);
      const fresh = (fs.existsSync(inbox) ? fs.readdirSync(inbox) : []).filter((n) => !before.has(n)).map((n) => path.join(inbox, n));
      const withA = fresh.find((d) => fs.existsSync(path.join(d, 'a.bin')));
      const withP = fresh.find((d) => fs.existsSync(path.join(d, 'p.txt')));
      const ok = r.dropped.how === 'staged' && r.dropped.done === 1 && r.pasted.done === 2 && r.liarRefused && withA && withP
        && shaOf(path.join(withA, 'a.bin')) === r.sha && fs.readFileSync(path.join(withA, 'proj', 'sub', 'b.txt'), 'utf8') === 'hello in\n'
        && fs.statSync(path.join(withA, 'proj', 'empty')).isDirectory() && fs.existsSync(path.join(withA, 'evil.txt'))
        && !fresh.some((d) => fs.existsSync(path.join(d, 'liar.bin')) && fs.statSync(path.join(d, 'liar.bin')).size > 3);
      check('files dragged or pasted in reach the host intact, inside their folder; a lying file is refused', ok,
        JSON.stringify({ ...r, sha: undefined, staged: withA ? fs.readdirSync(withA) : null }));
      for (const d of fresh) try { fs.rmSync(d, { recursive: true, force: true }); } catch {}
    }

    // --clip-check: files copied on the host (put on this PC's clipboard the way Explorer's Copy
    // does) are announced to the client, and fetched when it leaves its windows. Only when the
    // clipboard holds nothing or text (plain, HTML), which is put back.
    if (process.argv.includes('--clip-check')) {
      const keep = await keepTextClipboard(['text/plain', 'text/html']);
      if (keep) {
        const cdir = fs.mkdtempSync(path.join(os.tmpdir(), 'pangmote-clipfiles-'));
        const a = path.join(cdir, 'copied-a.bin'), b = path.join(cdir, 'copied-b.txt');
        fs.writeFileSync(a, require('crypto').randomBytes(200000)); fs.writeFileSync(b, 'copied on the host\n');
        const shaOf = (f) => require('crypto').createHash('sha256').update(fs.readFileSync(f)).digest('hex');
        let idir = null;
        try {
          await js(`window.__rd.keepFiles = true; window.__rd.files = []; 1`);
          const notes0 = (await state()).xfer.clipNotes;
          await input.setClipboardFiles([a, b]);
          const [noted] = await until((x) => x.xfer.clipNotes > notes0, 8);
          await js(`READONLY = false; try { maybeFetchClipFiles(); } finally { READONLY = true; } 1`);
          const [got, s2] = await until((x) => x.files.length === 2, 20);
          const files = got ? s2.files : [];
          check('files copied on the host are announced and fetched when the client leaves its windows', noted && got
            && files.some((f) => f.name === 'copied-a.bin' && f.sha === shaOf(a)) && files.some((f) => f.name === 'copied-b.txt' && f.sha === shaOf(b)),
            `announced ${!!noted}, received ${files.map((f) => f.name).join(', ') || 'nothing'}`);
          // Files the client sent itself (a paste: they lie in the host's inbox) are not announced back.
          fs.mkdirSync(path.join(os.tmpdir(), 'pangmote-in'), { recursive: true });
          idir = fs.mkdtempSync(path.join(os.tmpdir(), 'pangmote-in', 'selftest-'));
          const c = path.join(idir, 'from-client.txt');
          fs.writeFileSync(c, 'sent by the client\n');
          const notes1 = (await state()).xfer.clipNotes;
          await input.setClipboardFiles([c]);
          const [echoed] = await until((x) => x.xfer.clipNotes > notes1, 3);
          check('files the client sent are not announced back to it', !echoed);
          // Files pasted into the picture: read like a drop; a folder the browser hands over as an
          // unreadable file is left out and named, the file goes (staged here: a local trial drops nothing).
          const pdir = path.join(cdir, 'pasted-folder'), pfile = path.join(cdir, 'pasted.txt');
          fs.mkdirSync(pdir); fs.writeFileSync(path.join(pdir, 'inner.txt'), 'inside\n'); fs.writeFileSync(pfile, 'pasted file\n');
          await input.setClipboardFiles([pfile, pdir]);
          const px0 = (await state()).xfer;
          await js(`READONLY = false; window.__rd.lastDrop = null; 1`);
          w.webContents.focus(); w.webContents.paste();
          const [pasted, ps] = await until((x) => x.xfer.inDone > px0.inDone || x.xfer.inFailed > px0.inFailed, 8);
          // The counts may move for an earlier transfer that ends late (seen once in CI, 2026-11-26: lastDrop still
          // empty): wait for what this paste read as well.
          let pl = null;
          for (let i = 0; i < 30 && !pl; i++) {
            pl = await js(`(() => { const l = window.__rd.lastDrop; return l && { plain: l.plain, skipped: l.skipped || [], files: l.files, error: l.error }; })()`);
            if (!pl) await sleep(100);
          }
          await js('READONLY = true; 1');
          info(`pasted a file and a folder: the browser listed ${pl ? pl.plain : '?'}, ${pl && pl.files === 2 ? 'the folder went whole (its file inside)' : 'left out ' + (pl ? JSON.stringify(pl.skipped) : '?')}`);
          check('files pasted into the picture: the file goes, and the folder whole (or, where the browser hands it over as a file, left out and named)', pasted && ps.xfer.inHow === 'staged' && pl
            && (pl.files === 2 || pl.skipped.includes('pasted-folder')), JSON.stringify({ how: ps.xfer.inHow, ...pl }));
          // Text from the client is on the clipboard before the input that follows it is injected: the
          // paste shortcut comes right after the text, and since Electron 44 a write completes later.
          if (process.platform === 'win32') {
            // The input is only looked at, never injected: nothing reaches this PC's keyboard.
            const seen = [], handle = input.handle;
            input.handle = (t) => { if (/"t":"kd"/.test(t)) seen.push(input.clipSeq()); };
            try {
              const seq0 = input.clipSeq();
              await hostWin.webContents.executeJavaScript(`api.writeClip('self-test paste'); api.input(JSON.stringify({ t: 'kd', c: 'F24', k: 'F24' })); api.input(JSON.stringify({ t: 'ku', c: 'F24', k: 'F24' })); 1`);
              await sleep(1200);
              await js(`pendingClip = null; 1`); // the host passed the text on: not to be written here later
              check('text from the client is on the clipboard before the next input is injected', seen.length === 1 && seen[0] !== seq0, `clipboard change count ${seq0} before, ${seen.join(', ') || 'no key seen'} at the key`);
            } finally { input.handle = handle; }
          }
        } finally {
          await js(`window.__rd.keepFiles = false; 1`);
          await restoreClipboard(keep);
          try { fs.rmSync(cdir, { recursive: true, force: true }); } catch {}
          if (idir) try { fs.rmSync(idir, { recursive: true, force: true }); } catch {}
        }
      } else info('copied-files check skipped: the clipboard holds more than text');
    }

    // Pasting must reach the page through the browser's paste event (no clipboard-read permission).
    w.webContents.focus();
    w.webContents.paste();
    [ok, s] = await until((x) => x.pastes > 0, 5);
    check('paste event is handled without clipboard permission', ok);

    [ok, s] = await until((x) => x.host && x.host.codec && Object.keys(x.host.mons || {}).length > 0, 8);
    check('host statistics reach the client', ok, ok ? `${s.host.codec} via ${s.host.enc}, available ${s.host.availMbps} Mbps` : '');
    // Real stutter (see watchFrames in the page): shown frames whose capture times came with them.
    const late = s.hitch || {};
    // The self-test's client window is hidden and draws seldom, so most late frames here are drawn late, not received late.
    if (late.frames > 0) info(`frames late compared with when they were captured (hidden window): shown late ${late.n} of ${late.frames} (worst ${Math.round(late.worst)} ms), received late ${late.rn}`);
    else info('frames shown late: not measured (the client window is hidden in the self-test)');

    info(`audio track: ${s.audio ? 'received' : 'none (normal on a PC without an audio output device)'}`);
    // The host sends the text on its clipboard when a session starts: when there is some, it must have
    // arrived (with Electron 45 an unawaited clipboard read once sent nothing, and only an INFO line said so).
    {
      const { clipboard } = require('electron');
      const text = String((await Promise.resolve().then(() => clipboard.readText()).catch(() => '')) || ''); // a promise since Electron 44
      // ... marked as what was there when the session began (`first`: a phone does not write that one)
      if (text && text.length <= 60000 && !input.clipboardPrivate()) check('text on the host\'s clipboard reaches the client, marked as there before the session', s.clipRx && s.clipFirst, s.clipRx ? (s.clipFirst ? 'received, marked' : 'received, not marked') : 'not received');
      else info(`clipboard host->client: ${s.clipRx ? 'received' : 'not checked (the clipboard holds no text)'}`);
    }

    // Host monitors changed (simulated): the session is renegotiated and the client comes back by itself.
    let before = s.connects;
    hostWin.webContents.send('displays-changed');
    [ok, s] = await until((x) => x.connects > before && x.state === 'connected' && x.frames > 20, 40);
    check('renegotiates when the host monitors change', ok, ok ? `still showing monitor ${typeof s.sel === 'number' ? s.sel + 1 : s.sel}` : JSON.stringify(s));
    // With native capture the new session takes the system sound over from the one before instead of
    // starting the engine's capture again (each start leaves handles behind in the main process).
    {
      const h = await hostWin.webContents.executeJavaScript(`({ reused: typeof audioReuses === 'number' ? audioReuses : -1, native: !!(session && session.native), audio: !!(session && session.streams.some((st) => st.getAudioTracks().some((t) => t.readyState === 'live'))) })`);
      if (!s.audio) info('sound take-over not checked: no audio track (normal on a PC without an audio output device)');
      else if (!h.native) info('sound take-over not checked: native capture is not in use');
      else check('a new session takes the system sound over instead of capturing again', h.reused > 0 && h.audio, JSON.stringify(h));
    }
    // X11: the session before let go of its capturers (each holds two X connections and the shared
    // memory of a whole screen). They are closed while a read is under way, which once freed nothing.
    {
      await sleep(600);
      const open = await hostWin.webContents.executeJavaScript('session && session.native && api.nativeOpen ? api.nativeOpen() : -1');
      if (open >= 0) check(input.wayland ? 'Wayland: the PipeWire streams of the session before are taken over or let go' : 'X11: the capturers of the session before are let go', open === s.monitors, `${open} open for ${s.monitors} monitor(s)`);
    }
    // A connection that falters and comes back by itself ('disconnected', 'connected') is the same session: main is not
    // told of a new one (it would say "원격 접속이 시작되었습니다" again and start the assist service's connection anew).
    {
      const { ipcMain } = require('electron');
      let begun = 0;
      const onSession = (_e, live) => { if (live) begun++; };
      ipcMain.on('session', onSession);
      const up = await hostWin.webContents.executeJavaScript(`(() => { const p = session && session.pc; if (!p || p.connectionState !== 'connected') return false; p.onconnectionstatechange(); p.onconnectionstatechange(); return !!session; })()`);
      await sleep(300);
      ipcMain.removeListener('session', onSession);
      check('a connection that falters and comes back is the same session', up && begun === 0, `up ${up}, sessions begun ${begun}`);
    }
    // An encoder that stops taking frames (stalled() in host.js; what CI saw on Linux, where the engine took
    // every frame for one out of order and dropped it), acted out: the encoder is given an empty track of its
    // own, so the frames the capturer goes on writing reach it no more. The host notices within a few seconds
    // and makes the session anew; the picture comes back.
    if (await hostWin.webContents.executeJavaScript('!!(session && session.native && session.native[0] && session.videoSenders && session.videoSenders[0])')) {
      const framesNow = () => js(`(async () => { let n = 0; if (pc) (await pc.getStats()).forEach((r) => { if (r.type === 'inbound-rtp' && r.kind === 'video') n += r.framesDecoded || 0; }); return n; })()`);
      const before2 = s.connects, r0 = await hostWin.webContents.executeJavaScript('stallRenews');
      // A real stall earlier in this run (GitHub's Linux runners: OpenH264 dropping every frame for a while) was renewed
      // already, and the host renews at most once a minute: that one would keep this one from being renewed (CI,
      // 2026-11-20, b5d9f79: "stall renews 1 -> 1"). Said, and the minute let go of for this check.
      if (r0 > 0) info(`encoder stall: ${r0} real one(s) earlier in this run, renewed by the host`);
      await hostWin.webContents.executeJavaScript('stallRenewAt = -1e9; 1');
      await hostWin.webContents.executeJavaScript(`session.videoSenders[0].replaceTrack(new MediaStreamTrackGenerator({ kind: 'video' })).then(() => 1)`);
      let back2 = false, f0 = -1, f1 = -1;
      for (let i = 0; i < 25 && !back2; i++) {
        await sleep(1000);
        s = await state();
        if (s.connects > before2 && s.state === 'connected') { if (f0 < 0) f0 = await framesNow(); else { f1 = await framesNow(); back2 = f1 > f0 + 5; } }
      }
      const r1 = await hostWin.webContents.executeJavaScript('stallRenews');
      check('an encoder that stops taking frames is noticed: the host makes the session anew and the picture comes back',
        back2 && r1 === r0 + 1, `stall renews ${r0} -> ${r1}; reconnected ${s.connects > before2}; frames decoded after ${f0 < 0 || f1 < 0 ? '-' : f1 - f0}`);
    }
    // The watch compares only readings that follow each other: a monitor left out of a reading (not being sent)
    // and a reading that did not happen (the connection was not up: stallForget) start it afresh, so that two
    // readings around such a gap never count as seconds with nothing encoded. A made-up session; never 2 in a
    // row, so nothing is renewed.
    {
      const r = await hostWin.webContents.executeJavaScript(`(() => {
        const f = { native: [{ written: 0 }] }, m = f.native[0], out = [];
        stalled(f, { 0: 5 }); m.written += 10; stalled(f, { 0: 5 }); out.push(m.stuck); // frames written, none encoded: 1
        stalled(f, {}); out.push(m.stuck);                                             // not sent in this reading: 0
        m.written += 10; stalled(f, { 0: 5 }); out.push(m.stuck);                      // compared afresh: 0
        m.written += 10; stalled(f, { 0: 5 }); out.push(m.stuck);                      // 1
        stallForget(f); m.written += 10; stalled(f, { 0: 5 }); out.push(m.stuck);      // after a gap: 0
        return out; })()`).catch((e) => String(e.message || e));
      check('the encoder-stall watch compares only readings that follow each other', JSON.stringify(r) === '[1,0,0,1,0]', JSON.stringify(r));
    }
    // A message lost on the relay (tryAgain in the page): once the host's offer, once the client's answer. The
    // client asks again by itself, once, and the session comes up; before, it waited 20 s and gave up (seen on
    // the public relay, and in CI when a hello went out before the host had subscribed). Each time the host
    // renews the session (as when its monitors change), so the client connects anew at once.
    {
      const topics = await hostWin.webContents.executeJavaScript('({ toClient: keys.topicClient, toHost: keys.topicHost })');
      const lose = async (topic, skip) => {
        const before3 = s.connects, a0 = s.resends || 0, t0 = Date.now();
        Object.assign(relayDrop, { topic, skip, n: 1, dropped: 0 });
        hostWin.webContents.send('displays-changed');
        let up = false;
        for (let i = 0; i < 40 && !up; i++) { await sleep(1000); s = await state(); up = s.connects > before3 && s.state === 'connected'; }
        relayDrop.n = 0;
        return { up, secs: Math.round((Date.now() - t0) / 1000), dropped: relayDrop.dropped, again: (s.resends || 0) - a0 };
      };
      const offer = await lose(topics.toClient, 0); // the first message to the client after the request: the offer
      const answer = await lose(topics.toHost, 1); // the second to the host: the request, then the answer
      check('a message lost on the relay does not end the connection: the client asks once more by itself and comes back (a lost offer, a lost answer)',
        offer.up && offer.dropped === 1 && offer.again === 1 && answer.up && answer.dropped === 1 && answer.again === 1, JSON.stringify({ offer, answer }));
      // The way around (host.js, relay/turn.py): no connection after the answer (it is lost here), and the client's next
      // try asks the host for the TURN server, whose name and password come in the offer. The direct way, which works
      // here, is still the one taken: the picture's limit is lifted again and the next connection asks for nothing. With
      // the server's month used up the client hears why, and connects directly all the same. (A made-up STUN server: a
      // host without any is one for its own network only, which never asks.)
      const hjs = (code) => hostWin.webContents.executeJavaScript(code);
      await hjs("window.__ice = cfg.iceServers; cfg.iceServers = [{ urls: ['stun:127.0.0.1:9'] }]; 1");
      const around = async (answer) => {
        relayTurn.answer = answer; relayTurn.asked = 0;
        const a0 = s.arounds || 0, r = await lose(topics.toHost, 1);
        const at = await hjs('session ? { turn: session.turn, servers: session.ice.map((x) => String([].concat(x.urls)[0]).split(":")[0]).join(), via: !!session.viaTurn } : null');
        let h = at, c = null;
        for (let i = 0; i < 30; i++) {
          c = await js('({ want: wantTurn, kept: turnId in turnSeen(), said: offerInfo.turn })'); h = await hjs('session ? { via: !!session.viaTurn } : null');
          if (c && !c.want && h && !h.via) break;
          await sleep(500);
        }
        return { up: r.up, again: r.again, arounds: (s.arounds || 0) - a0, asked: relayTurn.asked, turn: at && at.turn, servers: at && at.servers, via: h && h.via, ...c };
      };
      const open = await around({ ok: true, ttl: 1800, ice: [{ urls: ['turn:127.0.0.1:9?transport=tcp', 'javascript:1'], username: 'made', credential: 'up' }] });
      const spent = await around({ ok: false, why: 'month' });
      const rules = await hjs(`(async () => {
        const was = cfg.turn, ice = cfg.iceServers, out = {};
        cfg.turn = 'off'; out.off = (await turnServers()).why; cfg.turn = was;
        cfg.iceServers = [...ice, { urls: 'turn:own.example' }]; out.own = (await turnServers()).why; cfg.iceServers = ice;
        const plan = (via) => encodingPlan({ viaTurn: via, rateX: 1, need: new Map([[0, { w: 0, h: 0 }], [1, { w: 0, h: 0 }]]), sources: [{ width: 1920, height: 1080 }, { width: 1920, height: 1080 }] }).reduce((a, p) => a + p.mbps, 0);
        out.direct = plan(false) > TURN_MBPS; out.around = plan(true) <= TURN_MBPS + 0.001;
        return out; })()`).catch((e) => String(e.message || e));
      relayTurn.answer = { ok: true, ice: [{ urls: ['https://x.example'] }] };
      const odd = await hjs('turnServers().then((x) => x.why)');
      relayTurn.answer = null;
      const gone = await hjs('turnServers().then((x) => x.why)');
      const page = await js(`(async () => {
        const was = [turnId, wantTurn], out = {};
        await turnFor('a topic'); out.fresh = wantTurn; turnKeep(true); wantTurn = false; await turnFor('a topic'); out.kept = wantTurn;
        await turnFor('another'); out.other = wantTurn; await turnFor('a topic'); turnKeep(false); await turnFor('a topic'); out.forgot = !wantTurn;
        [turnId, wantTurn] = was;
        out.noWay = [noWay('none', 'cone'), noWay('cone', 'none'), noWay('symmetric', 'symmetric'), noWay('symmetric', 'cone'), noWay('', '')].map(Number).join('');
        const f = (turn) => failText('symmetric', 'symmetric', turn), all = [f('on'), f('month'), f('none')];
        out.texts = new Set(all).size === 3 && f('own') === all[0] && f('limit') === all[1] && f('') === all[2] && f('off') === all[2];
        return out; })()`).catch((e) => String(e.message || e));
      await hjs('cfg.iceServers = window.__ice; 1');
      check('no direct connection: the next try asks for the way around (TURN), the host puts it into its offer, and a direct way that works after all is taken and nothing asked for the next time',
        open.up && open.again === 0 && open.arounds === 1 && open.asked === 1 && open.turn === 'on' && open.servers === 'stun,turn' && !open.via && !open.want && !open.kept && open.said === 'on', JSON.stringify(open));
      check('... with none to be had (the month is used up) the client hears why, and still connects directly', spent.up && spent.arounds === 1 && spent.turn === 'month' && spent.servers === 'stun' && spent.said === 'month' && !spent.want, JSON.stringify(spent));
      check('... never against the setting or beside a TURN server of the person\'s own, no odd addresses taken, a smaller picture stream through it; remembered per host; each failure with its own text',
        rules.off === 'off' && rules.own === 'own' && rules.direct && rules.around && odd === 'none' && gone === 'none' && !page.fresh && page.kept && !page.other && page.forgot && page.noWay === '11100' && page.texts, JSON.stringify({ rules, odd, gone, page }));
    }
    // The relay refusing what the host sends (HTTP 429: ntfy.sh's messages of the day used up from this internet
    // address, reported 2026-11-25): no client can connect then, and none can be told, so the host window says
    // so, with when the relay takes messages again (its /v1/account). A message to the client's topic that the
    // client ignores (another sid). Three ways: the day used up, with the reset (and the note gone when the
    // relay says messages remain again); a relay without accounts (a note without a time); the next message that
    // goes through ends it.
    {
      const hjs = (code) => hostWin.webContents.executeJavaScript(code);
      const topic = (await hjs('keys.topicClient'));
      const reset = Math.floor(Date.now() / 1000) + 3 * 3600;
      const account = (remaining) => ({ limits: { basis: 'ip', messages: 250 }, stats: { messages: 250 - remaining, messages_remaining: remaining, reset_at: reset } });
      const send = (n) => hjs(`master.send({ t: 'selftest', sid: 'relay-limit-${n}', ts: Date.now() }).then(() => 'sent', (e) => String(e.message))`);
      const note = () => hjs(`({ on: relayLimit.on, kind: relayLimit.kind, reset: relayLimit.reset, told: relayLimit.told, shown: $('relayNote').style.display !== 'none',
        title: $('relayTitle').textContent, text: $('relayText').textContent, logged: /HTTP 429/.test($('log').textContent) })`);
      const settle = async (ok) => { let x; for (let i = 0; i < 40; i++) { x = await note(); if (ok(x)) break; await sleep(250); } return x; };
      const asked0 = relayRefuse.asked;
      relayRefuse.topics.add(topic);
      relayRefuse.account = account(0);
      const r1 = await send(1);
      const daily = await settle((x) => x.kind === 'daily');
      relayRefuse.account = account(240);
      await hjs('relayLimit.asked = -1e12; relayCheck(); 1');
      const back = await settle((x) => !x.on);
      relayRefuse.account = null;
      await hjs('relayLimit.asked = -1e12; 1');
      const r2 = await send(2);
      const plain = await settle((x) => x.on && x.told);
      relayRefuse.topics.delete(topic);
      const r3 = await send(3);
      const gone = await settle((x) => !x.on);
      const okDaily = /HTTP 429/.test(r1) && daily.on && daily.shown && daily.reset === reset * 1000 && !!daily.title && /250/.test(daily.text) && daily.logged;
      const okPlain = /HTTP 429/.test(r2) && plain.on && plain.shown && plain.kind === '' && !plain.reset && !!plain.text;
      check('the relay refusing what the host sends (HTTP 429) is shown in the host window, with when the relay takes them again; gone when they go through again',
        okDaily && !back.on && !back.shown && okPlain && r3 === 'sent' && !gone.on && !gone.shown && relayRefuse.asked - asked0 === 3,
        JSON.stringify({ r1, daily, back: { on: back.on, shown: back.shown }, r2, plain, r3, gone: { on: gone.on, shown: gone.shown }, asked: relayRefuse.asked - asked0 }));
    }
    // The host's screen locked and unlocked (what main sends on Windows' lock events), and a screen the
    // native capturer cannot read for a while (a UAC prompt): the client says so over the picture.
    {
      const lockShown = () => js(`!!(mainView.lockEl && mainView.lockEl.style.display === 'flex')`);
      hostWin.webContents.send('host-lock', true);
      const [on] = await until((x) => x.lock === 'lock', 6);
      const shown = await lockShown();
      hostWin.webContents.send('host-lock', false);
      const [off] = await until((x) => x.lock === '', 6);
      const gone = !(await lockShown());
      let secure = 'not checked (native capture not in use)';
      if (await hostWin.webContents.executeJavaScript('!!(session && session.native && session.native[0])')) {
        await hostWin.webContents.executeJavaScript(`nativePort.onmessage({ data: { t: 'paused', i: 0, on: true, error: 'self-test' } }); 1`);
        const [sec] = await until((x) => x.lock === 'secure', 6);
        await hostWin.webContents.executeJavaScript(`nativePort.onmessage({ data: { t: 'paused', i: 0, on: false, error: '' } }); 1`);
        const [back] = await until((x) => x.lock === '', 6);
        secure = sec && back ? 'secure prompt shown and cleared' : `secure prompt ${sec ? 'shown' : 'not shown'}, ${back ? 'cleared' : 'not cleared'}`;
      }
      check('the client says when the host screen is locked or behind a secure prompt, and when it is back', on && shown && off && gone && !/not (shown|cleared)/.test(secure),
        `lock ${on && shown ? 'shown' : 'not shown'}, ${off && gone ? 'cleared' : 'not cleared'}; ${secure}`);
    }
    // The lock screen helper installed but out of this host's reach (assist.js 'trouble', e.g. its pipe refusing this
    // host: open error 5): over a locked screen the client says so and to unlock at the PC, not the text for a PC
    // without the helper; gone with the lock. Acted out with what main passes on.
    {
      await hostWin.webContents.executeJavaScript(`assistTrouble({ why: 'denied' }); 1`);
      hostWin.webContents.send('host-lock', true);
      const [on, s1] = await until((x) => x.lock === 'lock' && x.lockAid === 'denied', 6);
      const text = await js(`mainView.lockEl && mainView.lockEl.style.display === 'flex' ? mainView.lockEl.textContent : ''`);
      hostWin.webContents.send('host-lock', false);
      await hostWin.webContents.executeJavaScript(`assistTrouble({ why: '' }); 1`);
      const [off] = await until((x) => x.lock === '' && !x.lockAid, 6);
      const logged = await hostWin.webContents.executeJavaScript(`document.getElementById('log').textContent.includes('잠금 화면 도우미에 연결하지 못했습니다 (denied)')`);
      check('the lock screen helper installed but out of reach: over a locked screen the client says so (and to unlock at the PC), the host window\'s log names why; gone with the lock',
        on && /도우미가 설치되어 있지만/.test(text) && logged && off, JSON.stringify({ on, aid: s1 && s1.lockAid, text: text.slice(0, 80), logged, off }));
    }
    // A locked GNOME on Wayland (host/waylock.js): neither its picture nor input into it is possible, so the client asks for
    // that PC's password over the picture, the host has it checked and unlocks, and a new session brings the screen back.
    // Acted out: the session marked as such a one, a stand-in for the check, the lock events main sends. A view-only page
    // shows no field and sends nothing; the password is in no log and not in the page afterwards.
    {
      const WL = require('./waylock');
      const hjs = (code) => hostWin.webContents.executeJavaScript(code);
      const PW = 'self-test-pass-1', t0 = Date.now(), asked = [];
      WL.T.standIn = async (pw) => {
        asked.push(pw === PW ? 'right' : pw === 'nope' ? 'wrong' : 'other');
        await sleep(150);
        if (pw !== PW) return { ok: false, why: 'wrong', left: 4 };
        setTimeout(() => hostWin.webContents.send('host-lock', false), 100);
        return { ok: true, how: 'password' };
      };
      await hjs(`session.wl = true; 1`);
      hostWin.webContents.send('host-lock', true);
      const [locked] = await until((x) => x.lock === 'lock', 6);
      const form = () => js(`(() => { const f = mainView.lockForm; if (!f) return { shown: false }; const [pw, go, say] = f.children;
        return { shown: f.style.display === 'flex' && mainView.lockEl.style.display === 'flex', head: mainView.lockEl.firstChild.children[0].textContent, body: mainView.lockEl.firstChild.children[1].textContent,
          type: pw.type, left: pw.value, busy: go.disabled, say: say.textContent, takes: getComputedStyle(pw).pointerEvents }; })()`);
      const ro = await form();
      await js(`send({ t: 'unlock', pw: 'nope' }); 1`);
      await sleep(400);
      const roAsked = asked.length;
      const before = (await state()).connects;
      const type = (pw) => js(`(async () => { READONLY = false; try { showLock(); const f = mainView.lockForm; f.firstChild.value = ${JSON.stringify(pw)}; f.requestSubmit(); return { busy: f.children[1].disabled, left: f.firstChild.value }; } finally { READONLY = true; } })()`);
      const s1 = await type('nope');
      let a1; for (let i = 0; i < 40; i++) { a1 = await form(); if (/4/.test(a1.say)) break; await sleep(100); }
      const s2 = await type(PW);
      const [back, s3] = await until((x) => x.connects > before && x.state === 'connected' && !x.lock && x.frames > 5, 40);
      const after = await form();
      const logs = await hjs(`document.getElementById('log').textContent`);
      const hostLog = (() => { try { return fs.readFileSync(path.join(app.getPath('userData'), 'host.log'), 'utf8'); } catch { return ''; } })();
      const acc = accessLog.read(50).filter((e) => e.t >= t0 && e.ev === 'unlock');
      delete WL.T.standIn;
      check('a locked GNOME host on Wayland: the client asks for that PC\'s password (a view-only one shows no field and sends nothing); a wrong one is said with the tries left, the right one unlocks and a new session brings the screen back; both in the access log, the password in no log',
        locked && !ro.shown && roAsked === 0 && a1.shown && a1.type === 'password' && a1.takes === 'auto' && /잠겨/.test(a1.head) && /접속 키가 아닙니다/.test(a1.body)
        && s1.busy && s1.left === '' && /남은 시도 4번/.test(a1.say) && !a1.busy && s2.left === '' && back && !after.shown
        && asked.join() === 'wrong,right' && acc.length === 2 && acc.some((e) => e.why === 'wrong') && acc.some((e) => !e.why)
        && /비밀번호로 이 PC의 잠금을 풀었습니다/.test(logs) && !(logs + hostLog + JSON.stringify(acc)).includes(PW),
        JSON.stringify({ locked, ro: ro.shown, roAsked, a1, s1, s2, back, connects: [before, s3 && s3.connects], after: after.shown, asked, acc }));
    }
    // The lock screen through the Windows assist service on every monitor (a service of 2026-11-18 on): the
    // helper's picture of each monitor, by its place, goes into that monitor's video, and the client shows the
    // lock screen live (its bar, no cover) on every window that shows one of them. Acted out with what main
    // passes on (assist.js has its own test, the helper was checked on a real lock screen in the test VM).
    if (await hostWin.webContents.executeJavaScript('!!(session && session.native && session.sources.every((src, i) => session.native[i]))')) {
      const n = await hostWin.webContents.executeJavaScript(`(() => {
        assistState({ secure: true, locked: true, input: true });
        for (const src of session.sources) assistFrame({ x: src.x, y: src.y, w: src.width, h: src.height, data: new Uint8Array(src.width * src.height * 4).fill(70) });
        return session.sources.length; })()`);
      const [live, s1] = await until((x) => x.lock === 'lock' && x.lockLive && x.lockLive.ds.length === n, 6);
      const ui = await js(`({ bar: !!(mainView.lockBar && mainView.lockBar.style.display === 'flex'), cover: !!(mainView.lockEl && mainView.lockEl.style.display === 'flex') })`);
      // Meanwhile nothing of the capturer's goes into those videos: it cannot read the secure desktop, and its last
      // picture of the desktop (repeats under way when the screen locked, or a series that a 'show' starts when the
      // client changes what it shows: acted out with applyEncoding) flickered over the lock screen. The test's
      // counter windows keep the capturer busy all the while.
      // Each still picture goes again once a second after its repeats (the keep-alive): a client that gets nothing
      // for 3 s asks for a key frame, and the next dot of a typed password would come as one. One monitor's picture
      // changes half a second after the others' (as where the password box is): the others' keep-alive must not
      // wait for its repeats to end (it did, up to a second, before 2026-11-20).
      await hostWin.webContents.executeJavaScript(`(() => {
        const w = (window.__lockWatch = { w0: session.native.map((x) => x.written || 0), maxAge: new Map(), t0: performance.now() });
        applyEncoding(session);
        setTimeout(() => { const s0 = session.sources[0]; assistFrame({ x: s0.x, y: s0.y, w: s0.width, h: s0.height, data: new Uint8Array(s0.width * s0.height * 4).fill(90) }); }, 500);
        w.timer = setInterval(() => {
          const now = performance.now();
          if (now - w.t0 < 2000) return; // every monitor's repeats are over by then
          for (const [i, e] of assist.mons) w.maxAge.set(i, Math.max(w.maxAge.get(i) || 0, now - e.at));
        }, 20);
        return 1; })()`);
      await sleep(4500);
      const kept = await hostWin.webContents.executeJavaScript(`(() => { const w = window.__lockWatch; clearInterval(w.timer);
        return { keep: keepAliveMs(), maxAge: [...w.maxAge.values()].map(Math.round), left: [...assist.mons.values()].map((e) => e.left), timer: !!assist.timer,
          written: session.native.map((x, i) => (x.written || 0) - w.w0[i]), held: assist.held || 0 }; })()`);
      const keptOk = kept.keep > 0 && kept.maxAge.length === n && kept.maxAge.every((a) => a < kept.keep + 400) && kept.left.every((l) => l === 0) && kept.timer;
      const heldOk = kept.written.every((x) => x === 0);
      await hostWin.webContents.executeJavaScript(`assistState({ secure: false, locked: false, input: false }); 1`);
      const [back] = await until((x) => x.lock === '', 6);
      const barGone = !(await js(`!!(mainView.lockBar && mainView.lockBar.style.display === 'flex')`));
      const stopped = await hostWin.webContents.executeJavaScript('!assist.timer && assist.mons.size === 0');
      // And the capturer's pictures go in again once the secure desktop is gone (on the monitors the client shows:
      // the others are not captured at all).
      const w1 = await hostWin.webContents.executeJavaScript('({ w: session.native.map((x) => x.written || 0), shown: [...session.need.keys()] })');
      await sleep(2500);
      const w2 = await hostWin.webContents.executeJavaScript('session.native.map((x) => x.written || 0)');
      const resumed = w1.shown.length > 0 && w1.shown.every((i) => w2[i] > w1.w[i]);
      check('the lock screen through the assist service: every monitor\'s picture reaches its own video and the client shows it live (bar, no cover), nothing of the capturer\'s goes in with it, each still picture is kept alive once a second; cleared after, the capturer\'s pictures again',
        live && ui.bar && !ui.cover && heldOk && keptOk && back && barGone && stopped && resumed,
        JSON.stringify({ monitors: n, lockLive: s1 && s1.lockLive, ui, kept, back, barGone, stopped, shown: w1.shown, resumed: w2.map((x, i) => x - w1.w[i]) }));
    } else info('the lock screen on every monitor not checked: native capture is not in use on every monitor');
    // The lock screen's picture on the ordinary desktop (Windows after a restart that signed in by itself: seen in both
    // test VMs, 2026-12-01): the service says locked, not secure, and the capturer still reads the screen. The client
    // shows a bar that says a click or a key brings the password box, not the cover that said it cannot be seen; once
    // the password box is up (the secure desktop), the live bar as before; unlocked, nothing.
    {
      await hostWin.webContents.executeJavaScript(`assistState({ secure: false, locked: true, input: false }); 1`);
      const [seenOn, sx] = await until((x) => x.lock === 'lock' && x.lockSeen === true && !x.lockLive, 6);
      const ui1 = await js(`({ bar: !!(mainView.lockBar && mainView.lockBar.style.display === 'flex'), cover: !!(mainView.lockEl && mainView.lockEl.style.display === 'flex'), text: mainView.lockBar ? mainView.lockBar.firstChild.textContent : '' })`);
      // The password box up: the secure desktop, its pictures in the videos (live only with native capture on every monitor).
      const allNative = await hostWin.webContents.executeJavaScript('!!(session && session.native && session.sources.every((src, i) => session.native[i]))');
      await hostWin.webContents.executeJavaScript(`(() => { assistState({ secure: true, locked: true, input: true });
        ${allNative ? 'for (const src of session.sources) assistFrame({ x: src.x, y: src.y, w: src.width, h: src.height, data: new Uint8Array(src.width * src.height * 4).fill(70) });' : ''}
        return 1; })()`);
      const [liveOn] = allNative ? await until((x) => x.lock === 'lock' && x.lockLive && x.lockSeen === false, 6) : await until((x) => x.lock === 'lock' && x.lockSeen === false, 6);
      await hostWin.webContents.executeJavaScript(`assistState({ secure: false, locked: false, input: false }); 1`);
      const [off] = await until((x) => x.lock === '' && !x.lockSeen, 6);
      const ui2 = await js(`({ bar: !!(mainView.lockBar && mainView.lockBar.style.display === 'flex'), cover: !!(mainView.lockEl && mainView.lockEl.style.display === 'flex') })`);
      check('the lock screen\'s picture on the ordinary desktop (after a restart that signed in by itself): a bar says a click or a key brings the password box, no cover; then the password box live; then nothing',
        seenOn && ui1.bar && !ui1.cover && /클릭하거나 아무 키나/.test(ui1.text) && liveOn && off && !ui2.bar && !ui2.cover,
        JSON.stringify({ seenOn, ui1, liveOn, off, ui2, lock: sx && sx.lock }));
    }
    // A session that ends while the assist service says "lock screen" leaves nothing of that behind: the next
    // session's connection to the service says afresh how the screen is (none here: the self-test runs none), so a
    // PC unlocked at the PC meanwhile is not "locked" for the next session's client (it was, over the desktop,
    // before 2026-11-20). The session is made anew as when the monitors change.
    {
      await hostWin.webContents.executeJavaScript(`assistState({ secure: true, locked: true, input: true }); 1`);
      const [locked] = await until((x) => x.lock === 'lock', 6);
      const before4 = s.connects;
      hostWin.webContents.send('displays-changed');
      let up4 = false;
      for (let i = 0; i < 20 && !up4; i++) { await sleep(1000); s = await state(); up4 = s.connects > before4 && s.state === 'connected'; }
      await sleep(2500); // the new session has said how the screen is (sendLock when its channel opens)
      s = await state();
      const host4 = await hostWin.webContents.executeJavaScript('({ secure: assist.secure, locked: assist.locked, reason: lockReason() })');
      check('a session that ends on the lock screen leaves nothing of it behind: the next session\'s client is not told "locked"',
        locked && up4 && s.lock === '' && !host4.secure && host4.reason === '', JSON.stringify({ locked, up4, clientLock: s.lock, host: host4 }));
    }
    // A session that starts while the screen cannot be read (the PC locked; acted out by the native
    // capturer, mc_test_elsewhere): it comes up all the same (before 0.5.1 it ended with "Could not start
    // video source", so a locked PC could not be reached at all), the client is told why the picture
    // waits, and the picture, and the sound fetched only then, follow once the screen can be read.
    if (await hostWin.webContents.executeJavaScript('!!(session && session.native && api.nativeTestElsewhere(false))')) {
      const hadSound = s.audio;
      const audioIn = () => js(`(async () => { let n = 0; if (pc) (await pc.getStats()).forEach((r) => { if (r.type === 'inbound-rtp' && r.kind === 'audio') n += r.packetsReceived || 0; }); return n; })()`);
      // Frames decoded on this very connection. The page's own count (__rd.frames, from its stats every few
      // seconds) still has the connection before for a moment after a reconnect, and taken then as the
      // count to beat it made this check fail now and then (2026-11-18, in the packaged app: the picture
      // was back and the notice gone, but "9 frames fewer" than the old connection's last count).
      const videoIn = () => js(`(async () => { let n = 0; if (pc) (await pc.getStats()).forEach((r) => { if (r.type === 'inbound-rtp' && r.kind === 'video') n += r.framesDecoded || 0; }); return n; })()`);
      // No sound for the next session to take over, as when nobody was connected before the PC locked.
      await hostWin.webContents.executeJavaScript('session.streams.forEach((st) => st.getAudioTracks().forEach((t) => t.stop())); api.nativeTestElsewhere(true); 1');
      const before = s.connects;
      hostWin.webContents.send('displays-changed');
      let up = false, waits = false, h = {};
      try {
        [up, s] = await until((x) => x.connects > before && x.state === 'connected', 40);
        if (up) [waits, s] = await until((x) => x.lock === 'secure', 8);
        h = await hostWin.webContents.executeJavaScript('({ waiting: !!(session && session.native && session.native.some((n) => n.waiting)), soundLater: !!(session && session.soundLater) })');
      } finally { await hostWin.webContents.executeJavaScript('api.nativeTestElsewhere(false); 1'); }
      const f0 = await videoIn(), a0 = await audioIn();
      let back = false, f1 = f0;
      for (let i = 0; i < 12 && !back; i++) { await sleep(1000); s = await state(); f1 = await videoIn(); back = s.lock === '' && f1 > f0 + 5; }
      // Why not, when not: what the client has and what the host counts as unreadable, and which monitors the client shows.
      const why = back ? null : await hostWin.webContents.executeJavaScript(`({ lock: screenGone.lock, from: screenGone.lockFrom, paused: [...screenGone.paused], timers: [...screenGone.timers.keys()],
        sinceUnlock: Math.round(performance.now() - screenGone.unlockedAt), assist: assist.secure, sent: screenGone.sent, shown: session ? [...session.need.keys()] : null })`).then((g) => ({ client: { lock: s.lock, frames: f1 - f0 }, host: g }), (e) => String(e));
      let sound = 'sound not checked (no audio output device)';
      if (hadSound) {
        let a1 = a0;
        for (let i = 0; i < 8 && a1 <= a0 + 20; i++) { await sleep(1000); a1 = await audioIn(); }
        sound = !h.soundLater ? 'no sound: the offer had no place for it' : a1 > a0 + 20 ? 'the sound follows' : `no sound after the screen came back (${a0} -> ${a1} packets)`;
      }
      check('a session started while the screen cannot be read (PC locked) comes up, says so, and the picture and sound follow',
        up && waits && h.waiting && back && !/^no sound/.test(sound),
        `${up ? 'connected' : 'did not connect'}; ${waits ? 'the client was told the screen waits' : 'the client was not told'}; capturer ${h.waiting ? 'opened waiting' : 'not waiting'}; ${back ? 'picture back' : 'picture not back ' + JSON.stringify(why)}; ${sound}`);
    } else info('session start on a locked PC not checked: Windows native capture is not in use');
    // Installing or removing the lock screen support during a remote session is refused before anything
    // runs elevated: Windows' consent prompt could not be answered from the client. A stand-in runs in
    // place of the elevated winassist.exe here, so a broken refusal shows as a call, never as a real prompt.
    if (require('./assist').supported) {
      const A = require('./assist')._test, calls = [];
      A.elevate = (verb) => { calls.push(verb); return 1223; };
      let r = null;
      try { r = await hostWin.webContents.executeJavaScript('Promise.all([api.assist.install(), api.assist.uninstall()]).then((all) => all.map((x) => x.why))'); }
      finally { A.elevate = null; }
      check('the lock screen support is never installed or removed during a remote session (Windows would ask at the host)',
        Array.isArray(r) && r.every((w) => w === 'remote') && !calls.length, JSON.stringify({ why: r, elevated: calls }));
      // After a restart Windows plans (comeback.js): this PC's own answer, and the card's words for made-up ones. The
      // isolated run is no installed app at sign-in (autostart null); the Settings button only where the person can act.
      const cb = await hostWin.webContents.executeJavaScript(`(async () => {
        const real = await api.comeback();
        const shown = (c) => { showComeback(c); return { on: $('backBox').style.display !== 'none', text: $('backText').textContent, open: $('backOpen').style.display !== 'none' }; };
        const out = { real, ok: shown({ arso: 'on', autostart: true }), user: shown({ arso: 'user', autostart: true }), noauto: shown({ arso: 'on', autostart: false }),
          policy: shown({ arso: 'policy', autostart: true }), unknown: shown({ arso: '', autostart: true }), source: shown({ arso: 'on', autostart: null }) };
        showComeback(null);
        return out;
      })()`);
      check('after a restart: the lock screen card says whether Windows signs in by itself and the host starts with it',
        cb && ['on', 'user', 'policy', 'managed', ''].includes(cb.real.arso) && cb.real.autostart === null
          && cb.ok.on && /스스로 로그인한 뒤 잠기고/.test(cb.ok.text) && !cb.ok.open
          && cb.user.on && cb.user.open && /로그인 옵션/.test(cb.user.text)
          && cb.noauto.on && /자동 실행이 꺼져/.test(cb.noauto.text) && !cb.noauto.open
          && cb.policy.on && /정책/.test(cb.policy.text) && !cb.unknown.on && !cb.source.on,
        JSON.stringify(cb && { real: cb.real, user: cb.user.open, unknown: cb.unknown.on, source: cb.source.on }));
    }
    // A phone (attachTouch, the phone keyboard): fingers on the picture made of synthetic touch pointer
    // events, traced (nothing is sent), and what the host makes of the characters a phone types.
    {
      const t = await js(`(async () => {
        if (typeof mainView.sel !== 'number') setSel(mainView, 0);
        if (mainView.fit !== 'fit') setFit(mainView, 'fit');
        setTouchMode('direct');
        const v = mainView.panes[0].video, r = v.getBoundingClientRect();
        const P = (type, id, fx, fy) => v.dispatchEvent(new PointerEvent(type, { pointerType: 'touch', pointerId: id, isPrimary: id === 11, clientX: r.left + r.width * fx, clientY: r.top + r.height * fy, bubbles: true, cancelable: true }));
        const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
        const INPUT = new Set(['mm', 'md', 'mu', 'mw', 'kd', 'ku', 'text']);
        const out = {};
        const run = async (name, fn) => {
          window.__rd.trace = []; await fn(); await wait(80);
          out[name] = window.__rd.trace.filter((m) => INPUT.has(m.t)).map((m) => m.t + (m.b != null ? m.b : '') + (m.t === 'mw' ? (m.dy > 0 ? '+' : m.dy < 0 ? '-' : '0') : ''));
        };
        await run('tap', async () => { P('pointerdown', 11, .5, .5); await wait(60); P('pointerup', 11, .5, .5); });
        await run('long', async () => { P('pointerdown', 11, .3, .3); await wait(700); P('pointerup', 11, .3, .3); });
        await run('drag', async () => { P('pointerdown', 11, .4, .4); await wait(560); P('pointermove', 11, .45, .4); P('pointermove', 11, .5, .4); P('pointerup', 11, .5, .4); });
        await run('swipe', async () => { P('pointerdown', 11, .5, .6); await wait(30); P('pointermove', 11, .5, .55); P('pointermove', 11, .5, .45); await wait(40); P('pointerup', 11, .5, .45); });
        await run('pinch', async () => { P('pointerdown', 11, .45, .5); P('pointerdown', 12, .55, .5); P('pointermove', 11, .35, .5); P('pointermove', 12, .65, .5); P('pointerup', 12, .65, .5); P('pointerup', 11, .35, .5); });
        out.zoom = +(mainView.zoom || 1).toFixed(2);
        document.getElementById('zoomBtn').click();
        // The phone keyboard: what changes in the hidden field goes over; Backspace also into the spaces the
        // field starts with, and as a key once nothing is left before the caret; a key-row Ctrl makes the next
        // letter a shortcut. The page never writes into the field while it has the focus (a keyboard that keeps
        // its own copy of the text, Samsung's, then typed wrong letters: a tester's report, 2026-12-02): not after
        // 80 characters, not when its spaces are gone; it starts afresh once the focus left it.
        const k = document.getElementById('kbd'), K = KBD_KEEP, type = (val, inputType) => { k.value = val; k.dispatchEvent(new InputEvent('input', { inputType })); };
        openKbd();
        await run('kbd', async () => { type(K + '한글a', 'insertText'); type(K + '한글', 'deleteContentBackward'); type(K + '한', 'deleteContentBackward'); type(K, 'deleteContentBackward'); type(K.slice(1), 'deleteContentBackward'); });
        out.kept = k.value === K.slice(1);
        await run('lines', async () => { type(K.slice(1) + 'git branch -a\\n'.repeat(8), 'insertText'); });
        out.linesKept = k.value.length === K.length - 1 + 14 * 8;
        type(K.slice(1), 'deleteContentBackward'); type('', 'deleteContentBackward');
        await run('past', async () => {
          k.setSelectionRange(0, 0);
          k.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', code: '', keyCode: 8, bubbles: true, cancelable: true }));
          k.dispatchEvent(new KeyboardEvent('keydown', { key: 'Unidentified', keyCode: 229, bubbles: true, cancelable: true }));
        });
        out.focused = document.activeElement === k;
        k.blur();
        out.fresh = k.value === K;
        await run('ctrl', async () => {
          const ctrl = [...document.getElementById('keyrow').children].find((b) => b.dataset.code === 'ControlLeft');
          ctrl.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }));
          type(K + 'c', 'insertText');
        });
        out.kbdTrace = window.__rd.trace;
        window.__rd.trace = null;
        return out;
      })()`);
      const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
      const typed = input.simulate([{ x: 0, y: 0, width: 1920, height: 1080 }], [{ t: 'text', s: '한글 a' }]).log.find((e) => e.text);
      const ok = same(t.tap, ['md0', 'mu0']) && same(t.long, ['md2', 'mu2']) && t.drag[0] === 'md0' && t.drag.includes('mm') && t.drag[t.drag.length - 1] === 'mu0'
        && t.swipe.includes('mw+') && !t.swipe.some((x) => /^m[du]/.test(x)) && !t.pinch.some((x) => /^m[du]/.test(x)) && t.zoom > 1.2
        && same(t.kbd, ['text', 'kd', 'ku', 'kd', 'ku', 'kd', 'ku', 'kd', 'ku']) && t.kept && t.linesKept && same(t.lines, Array(8).fill(['text', 'kd', 'ku']).flat())
        && same(t.past, ['kd', 'ku']) && t.focused && t.fresh && same(t.ctrl, ['kd', 'kd', 'ku', 'ku']) && typed && typed.text === '한글 a';
      // The trackpad (a phone's way, 2026-11-26): a finger moves the host's pointer by how far it moves (no click), a
      // tap clicks where the pointer is (not where the finger is) and asks whether a text caret came up there; a long
      // press let go is the right button, moved on it drags; two fingers moved together scroll, tapped are the right
      // button, spread zoom about the pointer (which stays put on the screen).
      const pad = await js(`(async () => {
        if (typeof mainView.sel !== 'number') setSel(mainView, 0);
        if (mainView.fit !== 'fit') setFit(mainView, 'fit');
        mainView.zoom = 1; layout(mainView);
        setTouchMode('pad');
        const ak = autoKbd, ro0 = READONLY; autoKbd = true; READONLY = false; // traced: nothing is sent
        mainView.padAt = { d: mainView.sel, x: 0.5, y: 0.5 }; placePad(mainView);
        const v = mainView.panes[0].video, r = v.getBoundingClientRect();
        const P = (type, id, fx, fy) => v.dispatchEvent(new PointerEvent(type, { pointerType: 'touch', pointerId: id, isPrimary: id === 21, clientX: r.left + r.width * fx, clientY: r.top + r.height * fy, bubbles: true, cancelable: true }));
        const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
        const INPUT = new Set(['mm', 'md', 'mu', 'mw', 'caretq']);
        const out = {};
        const run = async (name, fn) => {
          window.__rd.trace = []; await fn(); await wait(80);
          const got = window.__rd.trace.filter((m) => INPUT.has(m.t));
          out[name] = got.map((m) => m.t + (m.b != null ? m.b : '') + (m.t === 'mm' && m.h ? 'h' : '') + (m.t === 'mw' ? (m.dy > 0 ? '+' : m.dy < 0 ? '-' : '0') : ''));
          out[name + 'At'] = got.filter((m) => m.t === 'md').map((m) => [+m.x.toFixed(3), +m.y.toFixed(3)]);
        };
        out.drawn = mainView.padEl && mainView.padEl.style.display;
        await run('move', async () => { P('pointerdown', 21, .2, .8); for (let i = 1; i <= 5; i++) { await wait(16); P('pointermove', 21, .2 + .02 * i, .8); } P('pointerup', 21, .3, .8); });
        out.after = { x: +mainView.padAt.x.toFixed(3), y: +mainView.padAt.y.toFixed(3) };
        await run('tap', async () => { P('pointerdown', 21, .9, .1); await wait(50); P('pointerup', 21, .9, .1); });
        await run('long', async () => { P('pointerdown', 21, .3, .3); await wait(560); P('pointerup', 21, .3, .3); });
        await run('drag', async () => { P('pointerdown', 21, .3, .3); await wait(560); for (let i = 1; i <= 3; i++) { await wait(16); P('pointermove', 21, .3 + .03 * i, .3); } P('pointerup', 21, .39, .3); });
        await run('scroll', async () => { P('pointerdown', 21, .4, .6); P('pointerdown', 22, .6, .6); for (let i = 1; i <= 4; i++) { await wait(16); P('pointermove', 21, .4, .6 - .05 * i); P('pointermove', 22, .6, .6 - .05 * i); } P('pointerup', 21, .4, .4); P('pointerup', 22, .6, .4); });
        await run('tap2', async () => { P('pointerdown', 21, .4, .5); P('pointerdown', 22, .6, .5); await wait(60); P('pointerup', 21, .4, .5); P('pointerup', 22, .6, .5); });
        // About the pointer in the middle of the picture: near its edge the pointer moves aside on the screen, since a
        // zoomed picture always covers the window (it stays on the same spot of the host).
        mainView.padAt = { d: mainView.sel, x: 0.5, y: 0.5 }; placePad(mainView);
        const before = padXY(mainView);
        await run('pinch', async () => { P('pointerdown', 21, .45, .5); P('pointerdown', 22, .55, .5); for (let i = 1; i <= 4; i++) { await wait(16); P('pointermove', 21, .45 - .04 * i, .5); P('pointermove', 22, .55 + .04 * i, .5); } P('pointerup', 21, .29, .5); P('pointerup', 22, .71, .5); });
        const after = padXY(mainView);
        out.zoom = +(mainView.zoom || 1).toFixed(2);
        out.still = before && after ? +Math.hypot(after.x - before.x, after.y - before.y).toFixed(1) : -1;
        document.getElementById('zoomBtn').click();
        window.__rd.trace = null; autoKbd = ak; READONLY = ro0;
        setTouchMode('direct');
        out.hidden = mainView.padEl.style.display;
        return out;
      })()`);
      const padOk = pad.drawn === 'block' && pad.move.length > 0 && pad.move.every((x) => x === 'mm') && pad.after.x > 0.55 && Math.abs(pad.after.y - 0.5) < 0.01
        && same(pad.tap, ['md0', 'mu0', 'caretq']) && same(pad.tapAt, [[pad.after.x, pad.after.y]])
        && same(pad.long, ['md2', 'mu2']) && pad.drag[0] === 'md0' && pad.drag.includes('mmh') && pad.drag[pad.drag.length - 1] === 'mu0'
        && pad.scroll.includes('mw+') && !pad.scroll.some((x) => /^m[du]/.test(x)) && same(pad.tap2, ['md2', 'mu2'])
        && !pad.pinch.some((x) => /^m[du]/.test(x)) && pad.zoom > 1.2 && pad.still >= 0 && pad.still < 3 && pad.hidden === 'none';
      check('a phone\'s trackpad: a finger moves the pointer, a tap clicks where it is and asks for a text caret, a long press is the right button or a drag, two fingers scroll, tap the right button and zoom about the pointer',
        padOk, JSON.stringify(pad));
      // The black margins around the picture count too (2026-11-27, the user's wish): the trackpad moves and clicks from
      // there; with direct touch a tap or a long press there clicks nothing, and a drag that goes past the picture's edge
      // goes on along it. Two fingers moved sideways go to the monitor beside (in the host's arrangement: moved left, the
      // one on the right), in both ways of touch; a slow short move, a cancelled one and one at the last monitor do not,
      // and none of it reaches the host. With one monitor they still scroll.
      const edge = await js(`(async () => {
        if (typeof mainView.sel !== 'number') setSel(mainView, 0);
        if (mainView.fit !== 'fit') setFit(mainView, 'fit');
        const sel0 = mainView.sel, ak = autoKbd, ro0 = READONLY; autoKbd = false; READONLY = false; // traced: nothing is sent
        mainView.zoom = 1; layout(mainView);
        const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
        const INPUT = new Set(['mm', 'md', 'mu', 'mw']);
        const out = {};
        const run = async (name, fn) => {
          window.__rd.trace = []; await fn(); await wait(80);
          const got = window.__rd.trace.filter((m) => INPUT.has(m.t));
          out[name] = got.map((m) => m.t + (m.b != null ? m.b : '') + (m.t === 'mm' && m.h ? 'h' : ''));
          out[name + 'Last'] = got.length ? got[got.length - 1] : null;
        };
        const pic = () => mainView.panes[0].video.getBoundingClientRect();
        const M = (type, id, x, y) => mainView.root.dispatchEvent(new PointerEvent(type, { pointerType: 'touch', pointerId: id, isPrimary: true, clientX: x, clientY: y, bubbles: true, cancelable: true }));
        const V = (type, id, fx, fy) => { const r = pic(); mainView.panes[0].video.dispatchEvent(new PointerEvent(type, { pointerType: 'touch', pointerId: id, isPrimary: id % 2 === 1, clientX: r.left + r.width * fx, clientY: r.top + r.height * fy, bubbles: true, cancelable: true })); };
        const r0 = pic(), mx = r0.left - 30, my = r0.top + r0.height / 2; // beside the picture: the margin
        setTouchMode('pad');
        mainView.padAt = { d: mainView.sel, x: 0.5, y: 0.5 }; placePad(mainView);
        await run('padMove', async () => { M('pointerdown', 41, mx, my); for (let i = 1; i <= 5; i++) { await wait(16); M('pointermove', 41, mx, my + 6 * i); } M('pointerup', 41, mx, my + 30); });
        out.padY = +mainView.padAt.y.toFixed(3);
        await run('padTap', async () => { M('pointerdown', 43, mx, my); await wait(40); M('pointerup', 43, mx, my); });
        setTouchMode('direct');
        await run('tapMargin', async () => { M('pointerdown', 45, mx, my); await wait(40); M('pointerup', 45, mx, my); });
        await run('longMargin', async () => { M('pointerdown', 47, mx, my); await wait(560); M('pointerup', 47, mx, my); });
        await run('dragOut', async () => { V('pointerdown', 49, .1, .5); await wait(560); V('pointermove', 49, .05, .5); await wait(16); M('pointermove', 49, mx, my); await wait(16); M('pointerup', 49, mx, my); });
        // Two fingers side by side, as a hand holds them, from one fraction of the window's width to another; each step
        // one finger after the other, as a phone sends them (in between they look spread: that once read as a pinch).
        // Where a finger is comes from the window, not from the picture: the picture moves with the fingers.
        out.W = mainView.root.clientWidth; out.picW = Math.round(pic().width);
        let F = null;
        const S = (type, id, fx) => mainView.panes[0].video.dispatchEvent(new PointerEvent(type, { pointerType: 'touch', pointerId: id, isPrimary: id % 2 === 1, clientX: F.left + F.width * fx, clientY: F.top + F.height / 2, bubbles: true, cancelable: true }));
        const swipe = async (from, to, stepMs) => {
          F = mainView.root.getBoundingClientRect();
          S('pointerdown', 51, from - .04); S('pointerdown', 52, from + .04);
          for (let i = 1; i <= 6; i++) { await wait(stepMs || 16); const x = from + (to - from) * i / 6; S('pointermove', 51, x - .04); S('pointermove', 52, x + .04); }
          S('pointerup', 51, to - .04); S('pointerup', 52, to + .04);
          await wait(300);
        };
        const order = monitors.map((m) => m.idx).sort((a, b) => monitors[a].x - monitors[b].x || monitors[a].y - monitors[b].y);
        out.order = order;
        setTouchMode('pad');
        setSel(mainView, order[0]);
        await run('left', () => swipe(.8, .3)); out.afterLeft = mainView.sel;
        await run('short', () => swipe(.5, .45, 45)); out.afterShort = mainView.sel;
        out.shortBack = mainView.panes[0].video.style.transform;
        await run('right', () => swipe(.2, .7)); out.afterRight = mainView.sel;
        await run('end', () => swipe(.2, .7)); out.afterEnd = mainView.sel;
        if (order.length > 1) {
          // Half way: the monitor that comes is named at the right edge, blue once far enough; cancelled, all goes back.
          F = mainView.root.getBoundingClientRect();
          S('pointerdown', 53, .76); S('pointerdown', 54, .84);
          for (let i = 1; i <= 6; i++) { await wait(16); const x = .8 - .5 * i / 6; S('pointermove', 53, x - .04); S('pointermove', 54, x + .04); }
          const el = mainView.swipeEl;
          out.mid = { text: el && el.textContent, go: !!el && el.classList.contains('go'), shown: el && el.style.display, moved: mainView.panes[0].video.style.transform };
          S('pointercancel', 53, .26); S('pointercancel', 54, .34);
          await wait(260);
          out.cancelled = { sel: mainView.sel, transform: mainView.panes[0].video.style.transform, label: el && el.style.display };
        }
        setTouchMode('direct');
        await run('directLeft', () => swipe(.8, .3)); out.afterDirect = mainView.sel;
        window.__rd.trace = null; autoKbd = ak; READONLY = ro0;
        setSel(mainView, sel0);
        lastView = ''; sendView(true); // what was asked of the host while traced was never sent
        return out;
      })()`);
      const two = edge.order.length > 1;
      const edgeOk = edge.padMove.length > 0 && edge.padMove.every((x) => x === 'mm') && edge.padY > 0.5 && same(edge.padTap, ['md0', 'mu0'])
        && same(edge.tapMargin, []) && same(edge.longMargin, []) && edge.dragOut[0] === 'md0' && edge.dragOut.includes('mmh')
        && edge.dragOut[edge.dragOut.length - 1] === 'mu0' && edge.dragOutLast && edge.dragOutLast.x === 0
        && (two
          ? edge.afterLeft === edge.order[1] && edge.afterShort === edge.order[1] && !edge.shortBack && edge.afterRight === edge.order[0]
            && edge.afterEnd === edge.order[0] && edge.afterDirect === edge.order[1] && ['left', 'short', 'right', 'end', 'directLeft'].every((k) => !edge[k].length)
            && edge.mid.go && edge.mid.shown === 'block' && /▶/.test(edge.mid.text) && edge.mid.text.includes(String(edge.order[1] + 1)) && /translateX\(-/.test(edge.mid.moved)
            && edge.cancelled.sel === edge.order[0] && !edge.cancelled.transform && edge.cancelled.label === 'none'
          : edge.left.includes('mw') && edge.afterLeft === edge.order[0]);
      check(two ? 'a phone: the black margins move and click like the picture (direct touch clicks nothing there, a drag goes on along the edge), two fingers sideways go to the monitor beside'
        : 'a phone: the black margins move and click like the picture (direct touch clicks nothing there, a drag goes on along the edge), two fingers sideways scroll with one monitor',
        edgeOk, JSON.stringify(edge));
      // A finger that runs into the edge of the glass (2026-12-26, the user's idea): the pointer goes on by itself that way,
      // the zoomed picture with it, and the other direction still follows the finger; a trembling finger does not end it,
      // one that comes back does, as do its lifting, a second finger, a cancelled touch and the end of the host's screen;
      // with the button held it goes on too, and lets go where the pointer is. A finger that came slowly and stays there,
      // pushing on, starts it as well (the user's word after trying it on their phone), a faint light first, slowly and then
      // faster; not one that only pauses, is lifted right after (the pointer goes back to where it stood), still gets on, stops short of the
      // edge, was put down there or moved along it, nor at the end of the host's screen.
      const glide = await js(`(async () => {
        if (typeof mainView.sel !== 'number') setSel(mainView, 0);
        if (mainView.fit !== 'fit') setFit(mainView, 'fit');
        const ak = autoKbd, ro0 = READONLY; autoKbd = false; READONLY = false; // traced: nothing is sent
        const wait = (ms) => new Promise((ok) => setTimeout(ok, ms)), W = window.innerWidth, out = {};
        const R = mainView.root.getBoundingClientRect(), y0 = Math.round(R.top + R.height / 2);
        const P = (type, id, x, y) => mainView.root.dispatchEvent(new PointerEvent(type, { pointerType: 'touch', pointerId: id, isPrimary: id === 71, clientX: x, clientY: y == null ? y0 : y, bubbles: true, cancelable: true }));
        const X = () => mainView.padAt.x, going = () => !!mainView.glowEl && mainView.glowEl.style.opacity === '1';
        const reset = (zoom, x) => { mainView.zoom = zoom; mainView.padAt = { d: mainView.sel, x, y: 0.5 }; layout(mainView); window.__rd.trace = []; };
        // To the right edge, step px every 16 ms; there the finger stands still.
        const run = async (step, long) => {
          P('pointerdown', 71, W - 8 - step * 12); if (long) await wait(560);
          for (let i = 11; i >= 0; i--) { await wait(16); P('pointermove', 71, W - 8 - step * i); }
        };
        // How far the pointer goes in ms while nothing else happens.
        const during = async (ms) => { const a = X(); await wait(ms); return +(X() - a).toFixed(4); };
        // This window is hidden and hardly ever asked to draw: its frames come from a timer meanwhile.
        const raf = window.requestAnimationFrame, caf = window.cancelAnimationFrame;
        window.requestAnimationFrame = (f) => setTimeout(() => f(performance.now()), 16); window.cancelAnimationFrame = (i) => clearTimeout(i);
        setTouchMode('pad');
        reset(3, .3); await run(20);
        const pan0 = mainView.pan.x;
        out.on = await during(400); out.lit = going(); out.panned = pan0 - mainView.pan.x > 20;
        P('pointermove', 71, W - 10); out.tremble = await during(200);
        const y1 = mainView.padAt.y; for (let i = 1; i <= 5; i++) { P('pointermove', 71, W - 10, y0 + 8 * i); await wait(16); } out.other = mainView.padAt.y > y1;
        P('pointermove', 71, W - 22, y0 + 40); await wait(30); out.back = await during(200); out.dark = !going();
        P('pointerup', 71, W - 22);
        reset(3, .3); await run(2); out.slow = await during(80); P('pointerup', 71, W - 8); out.paused = await during(300);
        // Until it goes on by itself (null: not in ms), and whether a faint light came first.
        const starts = async (ms) => { const a = X(), t = performance.now(); let soon = false; while (performance.now() - t < ms) { if (mainView.glowEl && mainView.glowEl.style.opacity === '0.45') soon = true; if (X() > a) return { ms: Math.round(performance.now() - t), soon }; await wait(8); } return null; };
        reset(3, .3); await run(2); out.push = await starts(2000);
        { const a = X(); await wait(200); const b = X(); await wait(600); const c = X(); await wait(200); out.faster = +((X() - c) / Math.max(b - a, 1e-6)).toFixed(1); }
        P('pointermove', 71, W - 20); await wait(30); out.pushBack = await during(300); P('pointerup', 71, W - 20);
        reset(3, .3); await run(2); { const a = X(); window.__rd.trace = []; out.early = !!(await starts(2000)); P('pointerup', 71, W - 8); const m = window.__rd.trace.filter((x) => x.t === 'mm').pop(); out.undone = X() === a && !!m && m.x === a; }
        reset(3, .3); await run(1); for (let i = 0; i < 40; i++) { P('pointermove', 71, W - 28 + i * .5); await wait(8); } out.creeps = !going(); P('pointerup', 71, W - 8);
        reset(3, .3); P('pointerdown', 71, W - 100); for (let i = 0; i <= 12; i++) { await wait(16); P('pointermove', 71, W - 100 + i * 5); } out.short = await starts(700); P('pointerup', 71, W - 40);
        reset(3, .3); P('pointerdown', 71, W - 14, y0 - 60); for (let i = 1; i <= 12; i++) { await wait(16); P('pointermove', 71, W - 14 + i / 2, y0 - 60 + i * 4); } out.along = await starts(700); P('pointerup', 71, W - 8);
        reset(3, .9999); await run(2); { let lit = false; for (let i = 0; i < 70; i++) { await wait(10); if (mainView.glowEl.style.opacity !== '0') lit = true; } out.ends = !lit; } P('pointerup', 71, W - 8);
        reset(3, .3); await run(20); P('pointerup', 71, W - 8); out.lifted = await during(200);
        reset(3, .3); await run(20); P('pointerdown', 72, W / 2); out.second = await during(200); P('pointerup', 72, W / 2); P('pointerup', 71, W - 8);
        reset(3, .3); await run(20); P('pointercancel', 71, W - 8); out.cancelled = await during(200);
        reset(3, .97); await run(20); for (let i = 0; i < 40 && X() < .9999; i++) await wait(50);
        await wait(80); window.__rd.trace = []; await wait(200); out.end = { x: X(), sent: window.__rd.trace.filter((m) => m.t === 'mm').length, lit: going() }; P('pointerup', 71, W - 8);
        reset(3, .3); await run(2, true); out.pushHeld = await starts(3000); P('pointerup', 71, W - 8);
        reset(3, .3); await run(20, true); window.__rd.trace = []; out.drag = await during(300); P('pointerup', 71, W - 8); await wait(60);
        const d = window.__rd.trace.filter((m) => m.t === 'mm' || m.t === 'mu');
        out.held = d.length > 3 && d.slice(0, -1).every((m) => m.t === 'mm' && m.h === 1) && d[d.length - 1].t === 'mu' && d[d.length - 1].x === X();
        window.requestAnimationFrame = raf; window.cancelAnimationFrame = caf;
        window.__rd.trace = null; autoKbd = ak; READONLY = ro0;
        mainView.zoom = 1; layout(mainView); document.getElementById('zoomBtn').style.display = 'none';
        setTouchMode('direct');
        lastView = ''; sendView(true);
        return out;
      })()`);
      check('a phone\'s trackpad: a finger that ran into the edge of the glass keeps the pointer and the zoomed picture going, until it comes back or is lifted; one that came slowly does once it stays there',
        glide.lit && glide.on > 0.02 && glide.panned && glide.tremble > 0.01 && glide.other && glide.back === 0 && glide.dark && glide.slow === 0 && glide.paused === 0
          && glide.push && glide.push.soon && glide.faster > 1.5 && glide.pushBack === 0 && glide.early && glide.undone && glide.creeps && glide.short === null && glide.along === null && glide.ends
          && glide.pushHeld && glide.pushHeld.ms > glide.push.ms && glide.lifted === 0 && glide.second === 0
          && glide.cancelled === 0 && glide.end.x > 0.999 && glide.end.sent === 0 && !glide.end.lit && glide.drag > 0.02 && glide.held, JSON.stringify(glide));
      // The magnifier in the black margin (2026-12-26, the user's idea): there while the pointer stands or goes slowly, gone
      // while it crosses the screen, as it was at a speed in between; the pointer in its middle, at the host's edge at the
      // side; beside the picture away from the finger, for the whole of a touch, or above it; never over the picture and
      // never in the finger's way; gone with the margin; the host asked for more pixels, but not over the TURN server; off by
      // the menu's button.
      const lens = await js(`(async () => {
        if (typeof mainView.sel !== 'number') setSel(mainView, 0);
        const ak = autoKbd, ro0 = READONLY, relay0 = viaRelay, on0 = LENS.on; autoKbd = false; READONLY = false; viaRelay = false; LENS.on = true; mainView.lens = null;
        const wait = (ms) => new Promise((ok) => setTimeout(ok, ms)), root = mainView.root, out = {}, st = root.style.cssText;
        const m = monitors[mainView.sel], ar = m.width / m.height;
        // The window's area as a phone's, held sideways or upright: w x h px, the picture in it as wide or as high as it goes.
        const area = (w, h) => { root.style.cssText = st + ';left:0;top:0;right:auto;bottom:auto;width:' + w + 'px;height:' + h + 'px'; mainView.zoom = 1; mainView.padAt = { d: mainView.sel, x: .5, y: .5 }; layout(mainView); };
        const R = () => root.getBoundingClientRect();
        const P = (type, id, x, y) => root.dispatchEvent(new PointerEvent(type, { pointerType: 'touch', pointerId: id, isPrimary: true, clientX: R().left + x, clientY: R().top + y, bubbles: true, cancelable: true }));
        const L = () => mainView.lens || {}, on = () => !!L().el && L().el.classList.contains('on');
        const asked = () => { lastView = ''; window.__rd.trace = []; sendView(true); const v = window.__rd.trace.find((x) => x.t === 'view'); return v.v.find((x) => x.i === mainView.sel).w; };
        // Whether the lens lies on the picture, and where the pointer is in it (0..1).
        const over = () => { const a = L().el.getBoundingClientRect(), b = mainView.panes[0].video.getBoundingClientRect(); return a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1; };
        const spot = () => { const a = L().el.getBoundingClientRect(), v = L().video.getBoundingClientRect(); return [(v.left + mainView.padAt.x * v.width - a.left) / a.width, (v.top + mainView.padAt.y * v.height - a.top) / a.height].map((n) => +n.toFixed(2)); };
        window.__rd.trace = [];
        setTouchMode('pad');
        const H = 360, W = Math.round(H * ar) + 300; // 150 px free on either side
        area(W, H); const plain = asked();
        P('pointerdown', 81, W - 20, 200); await wait(260);
        out.still = on(); out.side = L().side; out.clear = !over(); out.mid = spot(); out.through = getComputedStyle(L().el).pointerEvents;
        out.more = asked() > plain; viaRelay = true; out.relay = asked() === plain; viaRelay = false;
        // Across the screen: gone; slowly: back; at a speed in between it stays as it is. The finger ends on the other side.
        const go = async (px, n, from) => { let x = from; for (let i = 0; i < n; i++) { x -= px; P('pointermove', 81, x, 200); await wait(16); } return x; };
        let x = await go(34, 18, W - 20); out.fast = on();
        await wait(420); out.back = on(); out.stays = L().side;
        P('pointerup', 81, x, 200);
        P('pointerdown', 82, 20, 200); await wait(30); out.other = L().side; P('pointerup', 82, 20, 200);
        mainView.padAt = { d: mainView.sel, x: 0, y: 0 }; placePad(mainView); out.corner = spot();
        mainView.zoom = 3; layout(mainView); out.zoomed = on(); mainView.zoom = 1; layout(mainView); out.again = on();
        $('lensBtn').click(); out.off = on(); out.kept = localStorage.getItem('mr_lens'); out.offAsk = asked() === plain; $('lensBtn').click(); out.on = on();
        setTouchMode('direct'); placePad(mainView); out.direct = on(); setTouchMode('pad');
        // Upright: above the picture, below when the finger came down above.
        const w2 = 380, h2 = Math.round(w2 / ar) + 440;
        area(w2, h2); P('pointerdown', 83, 200, h2 - 40); await wait(300); out.up = on() && L().side; out.upClear = !over(); P('pointerup', 83, 200, h2 - 40);
        P('pointerdown', 84, 200, 30); await wait(30); out.down = on() && L().side; P('pointerup', 84, 200, 30);
        root.style.cssText = st; clearTimeout(L().timer); if (L().el) L().el.remove(); mainView.lens = null; localStorage.removeItem('mr_lens');
        window.__rd.trace = null; autoKbd = ak; READONLY = ro0; viaRelay = relay0; LENS.on = on0; paintLens();
        setTouchMode('direct'); layout(mainView); lastView = ''; sendView(true);
        return out;
      })()`);
      check('a phone\'s trackpad: the part around a slow or still pointer larger in the black margin, away from the finger, never over the picture; not while the pointer crosses the screen, nor without a margin, nor switched off',
        lens.still && lens.side === 'left' && lens.clear && lens.mid.every((n) => n > .45 && n < .55) && lens.through === 'none' && lens.more && lens.relay && !lens.fast && lens.back && lens.stays === 'left' && lens.other === 'right'
          && lens.corner.every((n) => n < .05) && !lens.zoomed && lens.again && !lens.off && lens.kept === '0' && lens.offAsk && lens.on && !lens.direct && lens.up === 'top' && lens.upClear && lens.down === 'bottom', JSON.stringify(lens));
      // The keyboard comes up by itself (2026-11-26): the host says a text caret came up after the tap (a made-up answer
      // here: small text near the bottom of the picture): the hidden field takes the focus (the phone's keyboard), the
      // picture is zoomed in about the caret and the caret stays in the window; no caret after the next tap: the
      // keyboard goes down and the zoom with it. An answer long after a tap does nothing.
      if (caretFake) {
        const sel = await js('mainView.sel');
        const ask = async (fake) => {
          caretFake(fake);
          await js('window.__rd.caret = null; autoKbd = true; { const ro0 = READONLY; READONLY = false; caretAsk(mainView); READONLY = ro0; } 1');
          let got = null;
          for (let i = 0; i < 40 && !got; i++) { await sleep(100); got = await js('window.__rd.caret'); }
          await sleep(150);
          return js(`(() => { const c = mainView.caret, p = mainView.panes[0].video.getBoundingClientRect(), R = mainView.root.getBoundingClientRect();
            const y = c ? p.top - R.top + c.y * p.height : null;
            return { got: window.__rd.caret, kbd: document.activeElement === document.getElementById('kbd'), zoom: +(mainView.zoom || 1).toFixed(2), inside: y == null ? null : y >= 0 && y <= mainView.root.clientHeight }; })()`);
        };
        const up = await ask({ on: true, d: sel, x: 0.3, y: 0.85, h: 0.01 });
        const down = await ask({ on: false });
        const late = await js(`(() => { caretAskedAt = -1e9; gotCaret({ t: 'caret', on: true, d: mainView.sel, x: .5, y: .5, h: .02 }); const k = document.activeElement === document.getElementById('kbd'); autoKbd = false; return k; })()`);
        caretFake(null);
        check('the phone\'s keyboard comes up by itself when the tap put a text caret on the host (zoomed in about small text, the caret kept in view), and goes down when the next tap put none',
          up.got && up.got.on && up.kbd && up.zoom > 1.5 && up.inside && down.got && down.got.on === false && !down.kbd && down.zoom === 1 && !late,
          JSON.stringify({ up, down, late }));
      }
      // The first rule: in a window this PC's system shortcuts stay here, in fullscreen they go to the
      // host; a key whose press went keeps its release. The clipboard is shared either way.
      const r = await js(`(() => {
        const K = (type, code, o = {}) => window.dispatchEvent(new KeyboardEvent(type, { code, key: code, bubbles: true, cancelable: true, ...o }));
        const sent = () => window.__rd.trace.filter((m) => m.t === 'kd' || m.t === 'ku').map((m) => m.t + ':' + m.c);
        const out = {};
        window.__rd.trace = []; window.__rd.forceFull = false;
        K('keydown', 'MetaLeft', { metaKey: true }); K('keydown', 'KeyS', { metaKey: true, shiftKey: true }); K('keyup', 'KeyS', { metaKey: true }); K('keyup', 'MetaLeft');
        K('keydown', 'PrintScreen'); K('keyup', 'PrintScreen'); K('keydown', 'KeyA'); K('keyup', 'KeyA');
        out.window = sent();
        window.__rd.trace = []; window.__rd.forceFull = true;
        K('keydown', 'MetaLeft', { metaKey: true }); K('keydown', 'KeyD', { metaKey: true }); K('keyup', 'KeyD', { metaKey: true });
        window.__rd.forceFull = false; K('keyup', 'MetaLeft'); // fullscreen left with the key still held: its release still goes
        out.full = sent();
        // In a window Alt+Space stays here, but Alt went first: the host lets go of everything (masked);
        // the releases of Alt and of a key never pressed here are not sent.
        window.__rd.trace = [];
        K('keydown', 'AltLeft', { altKey: true }); K('keydown', 'Space', { altKey: true }); K('keyup', 'Space', { altKey: true }); K('keyup', 'AltLeft'); K('keyup', 'KeyB');
        out.altSpace = window.__rd.trace.filter((m) => ['kd', 'ku', 'reset'].includes(m.t)).map((m) => m.t + (m.c ? ':' + m.c : ''));
        // The client app's clipboard: what was there before the session is never sent, a copy made here is,
        // once; text from the host that both have already is not written again.
        window.__rd.trace = [];
        const keepLast = lastClip;
        clipSeqSeen = null; lastClip = null;
        gotClientClip({ seq: 101, text: 'before the session' }); gotClientClip({ seq: 102, text: 'before the session' });
        gotClientClip({ seq: 103, text: 'copied here' }); gotClientClip({ seq: 104, text: 'copied here' });
        out.clip = window.__rd.trace.filter((m) => m.t === 'clip').map((m) => m.s);
        // Pasted into the picture, what was there before the session goes to the host, which does not have it; and once
        // something else was copied, the same text copied again is news.
        window.__rd.trace = []; clipSeqSeen = null; lastClip = null;
        gotClientClip({ seq: 111, text: 'copied before connecting' });
        const dt = new DataTransfer(); dt.setData('text/plain', 'copied before connecting');
        document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, cancelable: true, bubbles: true }));
        out.clipPaste = window.__rd.trace.filter((m) => m.t === 'clip').map((m) => m.s);
        window.__rd.trace = []; clipSeqSeen = null; lastClip = null;
        for (const [seq, text] of [[121, 'one'], [122, 'two'], [123, 'one']]) gotClientClip({ seq, text });
        out.clipAgain = window.__rd.trace.filter((m) => m.t === 'clip').map((m) => m.s);
        lastClip = 'the same text'; pendingClip = null; gotClip('the same text'); out.sameKept = pendingClip === null;
        clipSeqSeen = null; lastClip = keepLast; pendingClip = null; window.__rd.trace = null; window.__rd.forceFull = false;
        return out;
      })()`);
      const masked = input.simulate([{ x: 0, y: 0, width: 1920, height: 1080 }], [{ t: 'kd', c: 'AltLeft', k: 'Alt' }, { t: 'reset' }]).log.map((e) => e.key + (e.up ? '-up' : ''));
      check('fullscreen is the host: in a window the system keys stay here (Alt+Space lets go of the Alt already sent), in fullscreen they go; the clipboard is shared; a lone Alt let go is masked', same(r.window, ['kd:KeyA', 'ku:KeyA'])
        && same(r.full, ['kd:MetaLeft', 'kd:KeyD', 'ku:KeyD', 'ku:MetaLeft']) && same(r.altSpace, ['kd:AltLeft', 'reset']) && same(r.clip, ['copied here']) && r.sameKept && same(r.clipPaste, ['copied before connecting']) && same(r.clipAgain, ['two', 'one'])
        && same(masked, ['AltLeft', 'mask', 'AltLeft-up']),
        `window ${r.window} | fullscreen ${r.full} | Alt+Space in a window ${r.altSpace} | clipboard ${JSON.stringify(r.clip)}, pasted ${JSON.stringify(r.clipPaste)}, again ${JSON.stringify(r.clipAgain)}${r.sameKept ? '' : ', the same text written again'} | reset ${masked}`);
      // A phone's clipboard (2026-12-03: Android said "복사했어요" when the keyboard first came up): the host's text from
      // before the session is never written there, text that came without the focus is not kept for a later focus,
      // text copied on the host while the page has the focus is; a computer's browser keeps both for its focus.
      const pc = await js(`(async () => {
        const docs = liveViews().map((v) => v.win.document), clips = liveViews().map((v) => v.win.navigator.clipboard);
        let focus = true; const wrote = [], out = {};
        docs.forEach((d) => { d.hasFocus = () => focus; });
        clips.forEach((c) => { c.writeText = (t) => { wrote.push(t); return Promise.resolve(); }; });
        const keepLast = lastClip;
        if (shell && shell.clipWrite) return { app: true }; // the client app writes at once, not this page
        try {
          window.__rd.touchClip = true; lastClip = 'old'; pendingClip = null;
          gotClip('before the session', true); out.before = wrote.slice(); out.beforeKnown = lastClip === 'before the session';
          focus = false; gotClip('copied away'); out.away = pendingClip; flushClip(mainView.win); await new Promise((r) => setTimeout(r, 50)); out.afterFocus = wrote.slice();
          focus = true; gotClip('copied here'); await new Promise((r) => setTimeout(r, 50)); out.here = wrote.slice(); out.hereKnown = lastClip === 'copied here';
          window.__rd.touchClip = false; focus = false; lastClip = 'old'; pendingClip = null;
          gotClip('the host had it', true); out.pcKept = pendingClip;
        } finally {
          docs.forEach((d) => { delete d.hasFocus; }); clips.forEach((c) => { delete c.writeText; });
          lastClip = keepLast; pendingClip = null; window.__rd.touchClip = false;
        }
        return out;
      })()`);
      check('a phone\'s clipboard: the host\'s text from before the session is not written (Android says "copied" for every write), nor kept for a later focus; text copied on the host while the page has the focus is; a computer keeps it for its focus',
        pc && same(pc.before, []) && pc.beforeKnown && pc.away === null && same(pc.afterFocus, []) && same(pc.here, ['copied here']) && pc.hereKnown && pc.pcKept === 'the host had it',
        JSON.stringify(pc));
      // The Korean keys (2026-11-25: 한/영 never reached a Linux host from a Windows client): a dedicated 한/영 key
      // gives a page only its release on Windows (its scan code F2 is the release of 0x72), which was thrown away as
      // a release without its press. Each press goes whole (press and release), once, whatever events come.
      const kr = await js(`(() => {
        const K = (type, code, key, o = {}) => window.dispatchEvent(new KeyboardEvent(type, { code, key, bubbles: true, cancelable: true, ...o }));
        const sent = () => window.__rd.trace.filter((m) => m.t === 'kd' || m.t === 'ku').map((m) => m.t + ':' + m.c + ':' + m.k);
        const out = {};
        window.__rd.trace = []; K('keyup', 'Lang1', 'HangulMode'); out.upOnly = sent();
        window.__rd.trace = []; K('keydown', 'AltRight', 'HangulMode'); K('keydown', 'AltRight', 'HangulMode', { repeat: true }); K('keyup', 'AltRight', 'HangulMode'); out.both = sent();
        window.__rd.trace = []; K('keyup', 'Lang2', 'HanjaMode'); K('keydown', 'Lang1', 'Process'); K('keyup', 'Lang1', 'HangulMode'); out.more = sent();
        window.__rd.trace = null;
        return out;
      })()`);
      const krHost = input.simulate([{ x: 0, y: 0, width: 1920, height: 1080 }], [{ t: 'kd', c: 'Lang1', k: 'HangulMode' }, { t: 'ku', c: 'Lang1', k: 'HangulMode' },
        { t: 'kd', c: 'AltRight', k: 'HangulMode' }, { t: 'ku', c: 'AltRight', k: 'HangulMode' }]).log.map((e) => e.key + (e.up ? '-up' : ''));
      check('the Korean keys (Hangul/English, Hanja) reach the host as a whole press, once: also when only their release comes (a dedicated key on Windows), held, or reported as Process',
        same(kr.upOnly, ['kd:Lang1:HangulMode', 'ku:Lang1:HangulMode']) && same(kr.both, ['kd:AltRight:HangulMode', 'ku:AltRight:HangulMode'])
          && same(kr.more, ['kd:Lang2:HanjaMode', 'ku:Lang2:HanjaMode', 'kd:Lang1:HangulMode', 'ku:Lang1:HangulMode'])
          && same(krHost, ['Lang1', 'Lang1-up', 'AltRight', 'AltRight-up']),
        `release only ${kr.upOnly} | Right Alt as Hangul ${kr.both} | Hanja, Process ${kr.more} | host ${krHost}`);
      // When a Korean key cannot work on the host (host/imecheck.js; this run's host is a made-up Linux without
      // ibus-hangul), the host tells the client, which says why and what fixes it: at the window's top in the middle
      // without a text cursor, under the cursor's place with one; it stays while the pointer is on it and goes after.
      // (No key is injected for it: the host's own path after a Korean key is called.)
      if (koreanKeyCame) {
        await js('window.__rd.ime = null; 1');
        koreanKeyCame();
        let got = null;
        for (let i = 0; i < 40 && !got; i++) { await sleep(100); got = await js('window.__rd.ime'); }
        const box = () => js(`(() => { const n = mainView.imeEl; if (!n) return null; const r = n.el.getBoundingClientRect(), R = mainView.root.getBoundingClientRect();
          return { shown: n.el.style.display !== 'none', head: n.head.textContent, cmd: n.cmd.value, row: n.row.style.display, top: Math.round(r.top - R.top), mid: Math.round(r.left + r.width / 2 - (R.left + R.width / 2)), left: Math.round(r.left - R.left), w: Math.round(r.width) }; })()`);
        const top = await box();
        // Hovered it stays past its time; left, it goes after a moment.
        await js(`(() => { const n = mainView.imeEl; n.later(60); n.el.dispatchEvent(new MouseEvent('mouseenter')); return 1; })()`);
        await sleep(300);
        const hovered = (await box()).shown;
        await js(`(() => { mainView.imeEl.el.dispatchEvent(new MouseEvent('mouseleave')); return 1; })()`);
        await sleep(3000);
        const gone = !(await box()).shown;
        // Under the host's text cursor (Windows), and a note without a command.
        // The cursor's place: near the left of what this window shows of its first monitor, half way down (so that the
        // note, kept inside the window, need not move aside: CI's 1024x768 screen makes this window narrower).
        // A note whose remedy is a key combination at the host has a button that sends it (Super+Space: in a window this
        // PC keeps Win+Space for itself); not for a view-only client.
        const act = await js(`(() => { const ro0 = READONLY; READONLY = false; window.__rd.trace = [];
          imeNote({ os: 'linux', why: 'notcurrent', im: 'ibus', fix: '', at: null });
          const n = mainView.imeEl, o = { row: n.row.style.display, cmd: n.cmd.style.display, label: n.act.textContent, shown: n.act.style.display !== 'none' };
          n.act.click();
          o.sent = window.__rd.trace.map((m) => m.t + ':' + m.c); o.closed = n.el.style.display === 'none';
          window.__rd.trace = null; READONLY = true;
          imeNote({ os: 'linux', why: 'notcurrent', im: 'ibus', fix: '', at: null }); o.viewOnly = n.row.style.display + '/' + n.act.style.display;
          n.hide(); READONLY = ro0; return o; })()`);
        const actOk = act.row === 'flex' && act.cmd === 'none' && act.shown && /Super\+Space/.test(act.label) && act.closed
          && same(act.sent, ['kd:MetaLeft', 'kd:Space', 'ku:Space', 'ku:MetaLeft']) && act.viewOnly === 'none/none';
        const at = await js(`(() => { const p = mainView.panes[0]; if (!p) return { none: true };
          const v = p.video.getBoundingClientRect(), R = mainView.root.getBoundingClientRect();
          const px = Math.max(v.left, R.left) + 48, py = (Math.max(v.top, R.top) + Math.min(v.bottom, R.bottom)) / 2;
          const ro0 = READONLY; READONLY = true; // a view-only page: no key button (above), no command
          imeNote({ os: 'windows', why: 'inactive', im: '', fix: '', at: { d: p.idx, x: (px - v.left) / v.width, y: (py - v.top) / v.height } });
          const n = mainView.imeEl, r = n.el.getBoundingClientRect();
          const o = { row: n.row.style.display, dx: Math.round(r.left - (px - 16)), dy: Math.round(r.top - (py + 8)), at: window.__rd.ime.at, head: n.head.textContent };
          n.hide(); READONLY = ro0; return o; })()`);
        check('a Korean key that cannot work on the host is explained where the person types: why, and the command that fixes it (at the top without a text cursor, under it with one), or a button that sends the key combination; it stays while hovered',
          !!got && got.why === 'missing' && got.fix === 'sudo apt install ibus-hangul' && top && top.shown && /Linux/.test(top.head) && top.cmd === 'sudo apt install ibus-hangul' && top.row === 'flex'
            && top.top === 28 && Math.abs(top.mid) <= 1 && hovered && gone && at.row === 'none' && at.at === true && /Windows/.test(at.head) && Math.abs(at.dx) <= 1 && Math.abs(at.dy) <= 1 && actOk,
          `message ${JSON.stringify(got)} | note ${JSON.stringify(top)} | hovered ${hovered}, gone after ${gone} | at the cursor ${JSON.stringify(at)} | key button ${JSON.stringify(act)}`);
      }
      // Keyboard Lock without stuck modifier keys (client/keylock.js; release/test-keylock.js has its rules): a lock
      // taken while Ctrl, Alt or the Windows key was held left that key pressed for the whole client PC (2026-11-17).
      // This page runs as in a browser: it puts the wrapper in itself, once.
      const kl = await js(`(() => { const had = !!(window.Keyboard && Keyboard.prototype.__mrSafe); const put = safeKeyboardLock(window, null); return { had, put, safe: !!(window.Keyboard && Keyboard.prototype.__mrSafe), again: safeKeyboardLock(window, null) }; })()`);
      check('Keyboard Lock only through the wrapper that waits for Ctrl, Alt and the Windows key to be up: the page puts it in where the client app did not',
        kl.safe && kl.again === false && (kl.put === true || kl.had), JSON.stringify(kl));
      // Fullscreen: resting the pointer at the very top brings the bar back over the picture (attachPeek); a quick
      // visit, a held button or a finger does not; it goes once the pointer has left it. (This hidden window cannot
      // go fullscreen: forceFull stands in for it, as for the key rule above.)
      const pk = await js(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const P = (y, o = {}) => window.dispatchEvent(new PointerEvent('pointermove', { clientX: 300, clientY: y, buttons: 0, pointerType: 'mouse', bubbles: true, ...o }));
        const bar = document.getElementById('bar'), on = () => bar.classList.contains('peek'), out = {};
        const peeks = () => window.__rd.peeks || 0;
        window.__rd.forceFull = true;
        P(0); await wait(PEEK_DWELL + 150); out.rest = on(); out.label = document.getElementById('fs').textContent;
        // On it for longer than PEEK_LEAVE: it stays; away and back within PEEK_LEAVE: it stays; away: it goes.
        P(20); await wait(PEEK_LEAVE + 250); out.onIt = on();
        P(500); await wait(300); P(20); await wait(PEEK_LEAVE + 250); out.back = on();
        // 설정 ▾ opened from it counts as part of it (it lies below it, further than PEEK_NEAR); it goes with the bar, and
        // the focus left in it (a select) goes back to the picture.
        document.getElementById('moreBtn').click();
        document.getElementById('mode').focus();
        { const q = document.getElementById('moreMenu').getBoundingClientRect();
          window.dispatchEvent(new PointerEvent('pointermove', { clientX: q.left + 20, clientY: q.bottom - 6, buttons: 0, pointerType: 'mouse', bubbles: true })); }
        await wait(PEEK_LEAVE + 250); out.onMenu = on() && moreOpen();
        window.dispatchEvent(new PointerEvent('pointermove', { clientX: innerWidth - 5, clientY: innerHeight - 5, buttons: 0, pointerType: 'mouse', bubbles: true }));
        await wait(PEEK_LEAVE + 250); out.left = on() || moreOpen();
        out.focusBack = document.activeElement === (mainView.panes[0] && mainView.panes[0].video);
        const n0 = peeks();
        P(0); await wait(150); P(200); await wait(PEEK_DWELL + 150); out.quick = peeks() - n0;
        // Along the edge (the host's tabs): never; then at rest: yes.
        for (let x = 100; x <= 900; x += 40) { window.dispatchEvent(new PointerEvent('pointermove', { clientX: x, clientY: 0, buttons: 0, pointerType: 'mouse', bubbles: true })); await wait(60); }
        out.along = peeks() - n0;
        await wait(PEEK_DWELL + 150); out.restAfter = on(); P(500); await wait(PEEK_LEAVE + 250);
        const n1 = peeks();
        // Left the window (relatedTarget null) while it waited: nothing.
        P(0); window.dispatchEvent(new MouseEvent('mouseout', { relatedTarget: null, bubbles: true })); await wait(PEEK_DWELL + 150); out.leftWindow = peeks() - n1;
        P(0, { buttons: 1 }); await wait(PEEK_DWELL + 150); P(300); out.held = peeks() - n1;
        P(0, { pointerType: 'touch' }); await wait(PEEK_DWELL + 150); P(300); out.finger = peeks() - n1;
        // The lock screen's bar in this window (its Ctrl+Alt+Del button is at the top): nothing.
        const keepLock = mainView.lockBar; mainView.lockBar = { style: { display: 'flex' } };
        P(0); await wait(PEEK_DWELL + 150); P(300); out.lockBar = peeks() - n1;
        mainView.lockBar = keepLock;
        // 1:1 with the picture still able to pan up (the top edge pans it): nothing.
        const v = mainView.panes[0] && mainView.panes[0].video, keepFit = mainView.fit, keepSel = mainView.sel;
        if (v) { mainView.fit = '1:1'; if (typeof mainView.sel !== 'number') mainView.sel = 0; v.getBoundingClientRect = () => ({ top: -400, bottom: 2000, left: 0, right: 3000, width: 3000, height: 2400 }); }
        P(0); await wait(PEEK_DWELL + 150); P(300); out.panning = v ? peeks() - n1 : 'no picture';
        if (v) { delete v.getBoundingClientRect; mainView.fit = keepFit; mainView.sel = keepSel; }
        window.__rd.forceFull = false;
        P(0); await wait(PEEK_DWELL + 150); out.window = peeks() - n1;
        document.getElementById('fs').textContent = '전체화면';
        // The small menu of a window of its own (no other window is opened here: built for a stand-in view).
        const fake = { win: window, sel: 0, panes: [], peek: { hide() {} } };
        const box = peekMenu(fake);
        fillPeek(fake, box);
        out.child = [...box.children].map((b) => b.textContent);
        out.monitors = monitors.length;
        box.remove();
        // A key whose press went to the host has its release sent, also with the focus moved to a field here.
        const K = (type, code) => window.dispatchEvent(new KeyboardEvent(type, { code, key: code, bubbles: true, cancelable: true }));
        window.__rd.trace = [];
        K('keydown', 'KeyA'); moreMenu(true); document.getElementById('mode').focus(); K('keyup', 'KeyA'); K('keydown', 'KeyB'); K('keyup', 'KeyB');
        document.getElementById('mode').blur(); moreMenu(false);
        out.release = window.__rd.trace.filter((m) => m.t === 'kd' || m.t === 'ku').map((m) => m.t + ':' + m.c);
        window.__rd.trace = null;
        return out;
      })()`);
      const wantChild = [...Array.from({ length: pk.monitors }, (_, i) => `모니터 ${i + 1}`), ...(pk.monitors > 1 ? ['전체 보기'] : []), '전체화면', '창 닫기', '연결 끊기'];
      check('fullscreen: resting the pointer at the very top brings the bar over the picture and it stays while the pointer is on it (a window of its own: a small menu) or on the menu opened from it; a pass along the edge, a quick visit, leaving the window, a held button, a finger, the lock screen\'s bar, a picture still panning up or a window do not',
        pk.rest && pk.label === '전체화면 끝내기' && pk.onIt && pk.back && pk.onMenu && !pk.left && pk.focusBack && pk.quick === 0 && pk.along === 0 && pk.restAfter && pk.leftWindow === 0 &&
        pk.held === 0 && pk.finger === 0 && pk.lockBar === 0 && pk.panning === 0 && pk.window === 0 && JSON.stringify(pk.child) === JSON.stringify(wantChild), JSON.stringify(pk));
      check('a key whose press went to the host has its release sent, also when the focus moved to a field of the page meanwhile (and keys typed into the field stay here)',
        JSON.stringify(pk.release) === JSON.stringify(['kd:KeyA', 'ku:KeyA']), JSON.stringify(pk.release));
      // Fullscreen is the session's (the user's report, 2026-11-23: with two monitors, 전체화면 끝내기 left the other
      // window fullscreen): leaving it, by the toolbar's button, a window's small menu or Ctrl+Alt+Enter, leaves it in
      // every window. Stand-ins: a window of its own that says it is fullscreen (no other window is opened here), and
      // forceFull for this hidden one. Going into it in the client app asks for every window (shell.fullscreenAll).
      const fa = await js(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const out = {};
        const fakeWin = (name) => { const doc = { fullscreenElement: {}, body: {}, exited: 0 }; doc.exitFullscreen = () => { doc.exited++; doc.fullscreenElement = null; return Promise.resolve(); }; return { closed: false, document: doc, name }; };
        const add = () => { const v = { win: fakeWin('other'), isMain: false, sel: 0, panes: [], peek: { hide() {} } }; views.push(v); return v; };
        const drop = (v) => { const i = views.indexOf(v); if (i >= 0) views.splice(i, 1); };
        let v = add();
        window.__rd.forceFull = true;
        document.getElementById('fs').click(); await wait(50);
        out.button = v.win.document.exited; drop(v);
        v = add();
        window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Enter', key: 'Enter', ctrlKey: true, altKey: true, bubbles: true, cancelable: true }));
        window.dispatchEvent(new KeyboardEvent('keyup', { code: 'Enter', key: 'Enter', ctrlKey: true, altKey: true, bubbles: true, cancelable: true }));
        await wait(50);
        out.shortcut = v.win.document.exited;
        // From the other window (its small menu acts on its own view): this one's, forced, and the other's both go.
        v.win.document.fullscreenElement = {}; v.win.document.exited = 0;
        await toggleFullscreen(v); await wait(50);
        out.fromOther = v.win.document.exited; drop(v);
        window.__rd.forceFull = false;
        return out;
      })()`);
      // (Going into it takes every window of the client app: --shell-check, on the real screens.)
      check('leaving fullscreen leaves it in every window (the toolbar\'s button, Ctrl+Alt+Enter, another window\'s small menu)',
        fa.button === 1 && fa.shortcut === 1 && fa.fromOther === 1, JSON.stringify(fa));
      check('a phone: tap, long press, hold and drag, swipe, pinch; its keyboard (Hangul, Backspace, past the start, key-row Ctrl; the field never rewritten while it has the focus); the host types the characters', ok,
        `tap ${t.tap} | long ${t.long} | drag ${t.drag} | swipe ${t.swipe} | pinch ${t.pinch.join(',') || 'nothing sent'}, zoom ${t.zoom} | kbd ${t.kbd} kept ${t.kept} lines ${t.linesKept}/${t.lines.length} past ${t.past} focused ${t.focused} fresh ${t.fresh} | ctrl ${t.ctrl} | host typed ${typed ? 'yes' : 'no'}`);
    }

    if (INPUT_CHECK) {
      if (process.platform === 'linux') {
        const native = await hostWin.webContents.executeJavaScript('!!(session && session.native)');
        await require('./inputcheck').run({ check, info, js, until, dragOut, native });
      }
      else info('--input-check is for Linux (X11); on Windows input injection was verified separately');
      s = await state();
    }

    if (CURSOR_CHECK && !input.hidesCursors) info('--cursor-check skipped: hiding the host cursor is Windows-only');
    else if (CURSOR_CHECK) {
      // Compare the pixels under the cursor with the cursor shown and hidden.
      const pt = screen.getCursorScreenPoint();
      const displays = screen.getAllDisplays().sort((a, b) => a.bounds.x - b.bounds.x || a.bounds.y - b.bounds.y);
      const d = screen.getDisplayNearestPoint(pt), idx = displays.findIndex((x) => x.id === d.id);
      const lx = Math.round((pt.x - d.bounds.x) * d.scaleFactor), ly = Math.round((pt.y - d.bounds.y) * d.scaleFactor);
      // A small always-on-top window under the cursor gives the comparison a static background
      // (and a standard arrow cursor) whatever happens to be on screen.
      const pad = new BrowserWindow({ x: pt.x - 60, y: pt.y - 60, width: 120, height: 120, frame: false, alwaysOnTop: true, focusable: false, skipTaskbar: true, resizable: false, backgroundColor: '#6a7f96', show: false });
      pad.setAlwaysOnTop(true, 'screen-saver');
      pad.showInactive();
      const grab = async () => {
        await sleep(2500);
        return js(`(() => { const v = mainView.panes[0].video, c = document.createElement('canvas'); c.width = c.height = 64;
          const g = c.getContext('2d'); g.drawImage(v, ${lx} - 8, ${ly} - 8, 64, 64, 0, 0, 64, 64); return Array.from(g.getImageData(0, 0, 64, 64).data); })()`);
      };
      const diff = (a, b) => { let n = 0; for (let i = 0; i < a.length; i += 4) if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 60) n++; return n; };
      const renegotiate = async () => {
        const c = (await state()).connects;
        hostWin.webContents.send('displays-changed');
        return (await until((x) => x.connects > c && x.state === 'connected' && Number(String(x.res[idx]).split('x')[0]) === x.mons[idx].w, 40))[0];
      };
      await js(`setSel(mainView, ${idx}); setFit(mainView, '1:1')`);
      await until((x) => Number(String(x.res[idx]).split('x')[0]) === x.mons[idx].w, 15);
      const shown1 = await grab(), shown2 = await grab();
      cfg.hideHostCursor = true;
      const okA = await renegotiate();
      const hidden = await grab();
      cfg.hideHostCursor = false;
      const okB = await renegotiate();
      const shown3 = await grab();
      const noise = diff(shown1, shown2), gone = diff(shown1, hidden), back = diff(shown1, shown3);
      check('hiding the host cursor removes it from the video', okA && okB && gone > 30 && gone > noise * 3 && back < gone / 2,
        `pixels changed under the cursor: noise ${noise}, hidden ${gone}, restored ${back}`);
      pad.destroy();
      await js(`setFit(mainView, 'fit')`);
      s = await state();
    }

    // The languages (2026-11-20). The page here has no loader, so its texts in another language come from the host
    // ('lang' -> 'strings'), as for a page whose loader is older than the languages. Every language: the toolbar and
    // the host window relabelled, and nothing in them that does not fit (a page that scrolls sideways, a box that
    // cuts its text, a button whose label takes two lines). --dump-lang=<folder>: pictures of both in every language.
    {
      const dumpLang = (process.argv.find((a) => a.startsWith('--dump-lang=')) || '').slice('--dump-lang='.length);
      if (dumpLang) fs.mkdirSync(dumpLang, { recursive: true });
      const I = require('./i18n');
      const PAGE_CAT = { ...require('./i18n/page.json') }, HOST_CAT = require('./i18n/host.json');
      const want = (cat, src, l) => (l === 'ko' ? src : typeof cat[src][l] === 'string' ? cat[src][l] : cat[src].en);
      const hjs = (code) => hostWin.webContents.executeJavaScript(code);
      const pageLang = (l) => js(`(() => { const s = document.getElementById('lang'); s.value = '${l}'; s.dispatchEvent(new Event('change')); return 1; })()`);
      const waitFor = async (get, value, secs) => { for (let i = 0; i < secs * 10; i++) { if ((await get()) === value) return true; await sleep(100); } return false; };
      const problems = [], infos = [];
      // The page's own controls keep their keys: the language list opened, ArrowDown and Enter choose the next
      // language (English after Korean, which an isolated run starts in: --lang in main.js) and nothing goes to the host.
      const startLang = await js(`document.getElementById('lang').value`);
      const next = I.CODES[Math.min(I.CODES.length - 1, I.CODES.indexOf(startLang) + 1)];
      const keysStay = await js(`(async () => {
        const sent = []; const orig = send; send = (o) => { sent.push(o); return orig(o); };
        try {
          document.getElementById('moreBtn').click();
          const btn = document.querySelector('#moreMenu .mrLangBtn');
          btn.click();
          const list = document.querySelector('.mrLangList'), n = list ? list.querySelectorAll('[role=option]').length : 0;
          const press = (k) => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: k, code: k, bubbles: true, cancelable: true }));
          press('ArrowDown'); press('Enter');
          await new Promise((r) => setTimeout(r, 50));
          return { n, flags: list ? list.querySelectorAll('svg.mrFlag').length : 0, lang: document.getElementById('lang').value, open: !!document.querySelector('.mrLangList'),
            keys: sent.filter((o) => o.t === 'kd' || o.t === 'ku').length, asked: sent.filter((o) => o.t === 'lang').map((o) => o.l).join() };
        } finally { send = orig; }
      })()`);
      const bye = () => js(`document.getElementById('bye').textContent`);
      const toEn = await waitFor(bye, want(PAGE_CAT, '연결 끊기', next), 8);
      check('language: an isolated run\'s page starts in Korean; the toolbar\'s list (flags, every language) is chosen from by keyboard, its keys stay here, and the page relabels from the host\'s texts',
        startLang === 'ko' && keysStay.n === I.CODES.length && keysStay.flags === I.CODES.length && keysStay.lang === next && !keysStay.open && keysStay.keys === 0 && keysStay.asked === next && toEn,
        JSON.stringify({ startLang, ...keysStay, relabelled: toEn, bye: await bye() }));
      const SCAN = `(() => {
        const out = [];
        const vis = (el) => { const s = getComputedStyle(el); if (s.display === 'none' || s.visibility === 'hidden') return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
        const where = (el) => { const p = []; for (let e = el; e && e !== document.body && p.length < 3; e = e.parentElement) p.unshift(e.id ? '#' + e.id : e.tagName.toLowerCase()); return p.join('>'); };
        if (document.documentElement.scrollWidth > innerWidth + 1) out.push('page scrolls sideways by ' + (document.documentElement.scrollWidth - innerWidth));
        for (const el of document.querySelectorAll('body *')) {
          if (['SCRIPT', 'STYLE', 'OPTION', 'BR', 'INPUT', 'TEXTAREA', 'VIDEO', 'CANVAS'].includes(el.tagName) || el.closest('svg') || !vis(el)) continue;
          const s = getComputedStyle(el), own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
          if (!own && !['BUTTON', 'SELECT'].includes(el.tagName)) continue;
          const text = (el.innerText || '').trim().slice(0, 40);
          if (el.id !== 'bar' && /hidden|clip/.test(s.overflowX) && s.textOverflow !== 'ellipsis' && el.scrollWidth > el.clientWidth + 1) out.push('cut: ' + where(el) + ' "' + text + '"');
          if (el.tagName === 'BUTTON' && !el.querySelector('div,p,b,small,img,svg')) {
            const lh = parseFloat(s.lineHeight) || parseFloat(s.fontSize) * 1.3, pad = parseFloat(s.paddingTop) + parseFloat(s.paddingBottom);
            if (el.getBoundingClientRect().height - pad > lh * 1.7) out.push('two lines: ' + where(el) + ' "' + text + '"');
          }
        }
        // The toolbar's controls (not the statistics at its end, which grow with the monitors): how much wider than it.
        const bar = document.getElementById('bar'), kids = bar ? [...bar.children].filter((e) => e.id !== 'stats' && vis(e)) : [];
        const need = kids.length ? kids[kids.length - 1].getBoundingClientRect().right - kids[0].getBoundingClientRect().left + 16 : 0;
        return { out, bar: bar ? Math.round(need - bar.clientWidth) : 0 };
      })()`;
      for (const l of I.CODES) {
        await pageLang(l);
        const pageOk = await waitFor(bye, want(PAGE_CAT, '연결 끊기', l), 8);
        await hjs(`hostApi.setLang('${l}')`);
        const hostOk = await waitFor(() => hjs(`document.getElementById('copy').textContent`), want(HOST_CAT, '키 복사', l), 5);
        if (!pageOk || !hostOk) problems.push(`${l}: relabelled page ${pageOk} host ${hostOk}`);
        // The menu 설정 ▾ and the host window's fold are opened for the look: what is closed has no size to check.
        const shots = [['bar', ''], ['settings', `document.getElementById('moreBtn').click()`], ['help', `document.getElementById('keys').click()`], ['diag', `document.getElementById('helpClose').click(); document.getElementById('diagBtn').click()`]];
        for (const [name, code] of shots) {
          if (code) await js(code + '; 1');
          await sleep(150);
          const r = await js(SCAN);
          for (const p of r.out) problems.push(`${l} page ${name}: ${p}`);
          if (name === 'bar' && r.bar > 0) infos.push(`${l} ${r.bar}`);
          if (dumpLang) fs.writeFileSync(path.join(dumpLang, `page-${name}-${l}.png`), (await w.webContents.capturePage()).toPNG());
        }
        await js(`document.getElementById('diagClose').click(); 1`);
        await hjs(`document.getElementById('adv').open = true; 1`);
        const hr = await hjs(SCAN);
        for (const p of hr.out) problems.push(`${l} host: ${p}`);
        if (dumpLang) fs.writeFileSync(path.join(dumpLang, `host-${l}.png`), (await hostWin.webContents.capturePage()).toPNG());
      }
      await pageLang('ko');
      await hjs(`hostApi.setLang('ko')`);
      const back = (await waitFor(bye, '연결 끊기', 5)) && (await waitFor(() => hjs(`document.getElementById('copy').textContent`), '키 복사', 5));
      check(`language: in all ${I.CODES.length} languages the toolbar, its dialogs and the host window are relabelled and nothing in them is cut or wraps`, !problems.length && back,
        problems.slice(0, 12).join(' | ') + (problems.length > 12 ? ` ... ${problems.length - 12} more` : '') + (back ? '' : ' | not back to Korean'));
      info(`language: the toolbar scrolls sideways at ${await js('innerWidth')} px wide in: ${infos.join(', ') || 'none'}` + (dumpLang ? ` (pictures in ${dumpLang})` : ''));
    }

    // Coming back (netBack in the page): a connection that recovers by itself takes its timer back (it once ran on and
    // ended a later short faltering early); one that falters when the network says it is back is made anew at once; and
    // a try that would wait its 10 s and more begins with that word too. The connection's state is acted out.
    {
      const act = (st) => js(`(() => { Object.defineProperty(pc, 'connectionState', { value: ${JSON.stringify(st)}, configurable: true }); pc.onconnectionstatechange(); return !!graceTimer; })()`);
      const c0 = (await state()).connects;
      const g1 = await act('disconnected'), g2 = await act('connected');
      const settled = await state();
      const t1 = Date.now();
      await act('disconnected');
      await js(`nowAt = -1e9; window.dispatchEvent(new Event('online')); 1`);
      const [okA, a] = await until((x) => x.connects > settled.connects && x.state === 'connected' && x.frames > 0, 15);
      const msA = Date.now() - t1;
      const t2 = Date.now();
      await js(`nowAt = -1e9; retry = 9; lost('acted out'); 1`);
      await sleep(300);
      const waits = await js('waiting');
      await js(`window.dispatchEvent(new Event('online')); 1`);
      const [okB] = await until((x) => x.connects > a.connects && x.state === 'connected' && x.frames > 0, 15);
      const msB = Date.now() - t2;
      check('back at once when the network returns: a connection that falters is made anew, a waiting try begins, and one that recovered by itself is left alone',
        g1 && !g2 && settled.state === 'connected' && okA && msA < 9000 && waits && okB && msB < 9000, `grace ${g1} -> ${g2}; anew after ${msA} ms, from waiting after ${msB} ms (would have waited 13500)`);
      s = await state();
    }

    // Host program restarted: same.
    before = s.connects;
    hostWin.reload();
    [ok, s] = await until((x) => x.connects > before && x.state === 'connected' && x.frames > 20, 60);
    check('auto reconnect after host restart', ok, ok ? '' : JSON.stringify(s));

    // An older host updated from its client (hostupdate.js; T.update stands in for the updater: nothing is installed, and the
    // host page loading again is the host starting again). The view-only client shows and sends nothing; then the note comes
    // by itself once, "나중에" keeps it away for that version while the menu still has it, a failed install is said, and one
    // that works is followed by a connection that says which version runs; so is one the app had to take back.
    {
      const U = require('./hostupdate').T, up = (version) => ({ state: 'available', available: version ? { version, kind: 'bundle', required: false } : null });
      let st = up('1.1.0'), installs = 0, install = async () => { throw new Error('acted out'); };
      const t0 = Date.now();
      U.version = '1.0.0';
      U.restart = () => {};
      U.update = { status: () => st, check: async () => st, onChange: () => () => {}, install: () => { installs++; return install(); } };
      const hjs = (code) => hostWin.webContents.executeJavaScript(code);
      const tell = () => hjs('session ? upTell(session).then(() => 1) : 0');
      const said = async (re, secs) => { let x = null; for (let i = 0; i < secs * 5; i++) { await sleep(200); try { x = await js('window.__rd.hostUp || null'); if (x && re.test(x.said)) return x; } catch {} } return x; };
      const lift = (code) => js(`(async () => { const wait = (ms) => new Promise((r) => setTimeout(r, ms)); READONLY = false; try { ${code} } finally { READONLY = true; } })()`);
      await tell(); await sleep(300);
      const ro = await js(`(async () => { send({ t: 'hostup' }); await new Promise((r) => setTimeout(r, 300)); return { up: window.__rd.hostUp, note: !!document.getElementById('hostUp') }; })()`);
      const roInstalls = installs;
      st = up('1.2.0');
      await lift(`hostUpTold = false; await wait(50);`);
      await js('READONLY = false; 1');
      await tell(); await sleep(300);
      const a = await lift(`
        const el = document.getElementById('hostUp'), vis = () => !!el && getComputedStyle(el).display !== 'none', out = { shown: vis(), text: el ? el.textContent : '' };
        const r = el.getBoundingClientRect();
        out.inside = r.left >= 0 && r.right <= innerWidth && r.width > 100;
        [...el.querySelectorAll('button')].pop().click();
        out.later = !vis();
        hostUpTold = false; gotHostVer({ v: '1.0.0', to: '1.2.0', st: 'offer' });
        out.stillAway = !vis();
        out.menu = actItems().some((i) => /1\\.2\\.0/.test(i.label || ''));
        gotHostVer({ v: '1.0.0', to: '1.2.0', st: 'offer', ask: true }); showHostUp();
        out.warned = vis() && /다시 허용/.test(el.textContent);
        gotHostVer({ v: '1.0.0', to: '1.2.0', st: 'offer' }); showHostUp();
        el.querySelector('button').click();
        for (let i = 0; i < 30 && !/^failed/.test(window.__rd.hostUp.said); i++) await wait(100);
        out.failed = window.__rd.hostUp.said; out.waiting = !!restarting;
        return out;`);
      const failInstalls = installs;
      // Installed: this host comes back as 1.2.0.
      const go = async (after) => {
        const n = (await state()).connects;
        install = async () => { after(); setTimeout(() => hostWin.reload(), 100); };
        const began = await lift(`send({ t: 'hostup' }); for (let i = 0; i < 30 && !restarting; i++) await wait(50); return { waits: !!restarting && hostRestarts, kept: !!sessionStorage.getItem('mr_hostup') };`);
        const t = Date.now();
        const [back] = await until((x) => x.connects > n && x.state === 'connected' && x.frames > 0, 45);
        return { ...began, back, ms: Date.now() - t };
      };
      const g = await go(() => { U.version = '1.2.0'; st = up(''); });
      const done = await said(/1\.2\.0/, 5);
      const cleared = await js(`!restarting && !hostRestarts && !sessionStorage.getItem('mr_hostup')`);
      // Taken back: 1.3.0 did not come up, so 1.2.0 runs again and 1.3.0 is offered no more.
      st = up('1.3.0'); await tell(); await sleep(300);
      const b = await go(() => { st = up(''); });
      const back = await said(/1\.3\.0/, 5);
      const acc = accessLog.read(50).filter((e) => e.t >= t0 && e.ev === 'update').map((e) => `${e.how}${e.why ? ' ' + e.why : ''}`).reverse();
      U.version = ''; U.update = U.restart = null;
      await js(`store.set('mr_hostup_later', null); hostUp = null; hideHostUp(); window.__rd.hostUp = null; 1`);
      check('an older host updated from its client: a view-only client shows and sends nothing; a note offers it once, "later" keeps it away while the menu has it, a client that must be allowed again is warned; a failure is said; installed, the client waits, connects again and says the version, or that the old one is back; the access log has each',
        ro.up && ro.up.v === '1.0.0' && ro.up.to === '1.1.0' && !ro.note && roInstalls === 0
        && a.shown && /1\.0\.0/.test(a.text) && /1\.2\.0/.test(a.text) && a.inside && a.later && a.stillAway && a.menu && a.warned && a.failed === 'failed failed' && !a.waiting && failInstalls === 1
        && g.waits && g.kept && g.back && done && /업데이트했습니다/.test(done.said) && done.to === '' && cleared
        && b.waits && b.back && back && /돌아왔습니다/.test(back.said) && back.v === '1.2.0'
        && acc.join(', ') === '1.2.0, 1.2.0 failed, 1.2.0, 1.3.0',
        JSON.stringify({ ro, roInstalls, a, failInstalls, g, done, cleared, b, back, acc }));
      s = await state();
    }
    // The loader file: fetches the client page from the host, runs it, and skips the download next time.
    {
      const lf = path.join(dir, 'loader.html');
      fs.writeFileSync(lf, buildLoaderHtml());
      w.destroy();
      const lw = new BrowserWindow({ show: false, width: 1280, height: 720, webPreferences: { backgroundThrottling: false } });
      const ljs = (code) => lw.webContents.executeJavaScript(code);
      const lstate = () => ljs(`({ boot: window.__mrBoot ? { updated: window.__mrBoot.updated } : null, state: window.__rd ? window.__rd.state : '', frames: window.__rd ? window.__rd.frames : 0, cached: !!localStorage.getItem('mr_app_html'), hasKeyInStore: !!localStorage.getItem('mr_key') })`);
      const luntil = async (pred, secs) => { let x; for (let i = 0; i < secs; i++) { await sleep(1000); try { x = await lstate(); if (pred(x)) return [true, x]; } catch {} } return [false, x]; };
      // What the host sent the relay as its 'app' replies (host.js relaySent: messages, each counted by the relay).
      const hjs = (code) => hostWin.webContents.executeJavaScript(code);
      const appSent = () => hjs('relaySent.kinds.app || 0');
      const app0 = await appSent();
      await lw.loadFile(lf, { hash: `k=${cfg.key}&auto&ro` });
      let [ok1, a] = await luntil((x) => x.boot && x.state === 'connected' && x.frames > 20, 45);
      const app1 = await appSent();
      check('loader fetches the client page from the host and connects', ok1 && a.boot.updated === true && a.cached, JSON.stringify(a));
      check('the client page goes to a loader that takes attachments as one relay message', ok1 && app1 - app0 === 1, `${app1 - app0} message(s)`);
      // The hourly count of what went to the relay, asked for now: it reaches host.log.
      await hjs('relayReport()');
      await sleep(300);
      { const f = path.join(app.getPath('userData'), 'host.log'), m = /\[host\] relay: (\d+) message\(s\) sent in the last hour \(([^)]*)\)[^\n]*/.exec(fs.readFileSync(f, 'utf8'));
        check('what the host sent the relay, by kind, reaches host.log', !!m && +m[1] > 0 && /\bapp \d+/.test(m[2]), m ? m[0] : 'no such line'); }
      await lw.loadFile(lf, { query: { again: '1' }, hash: `k=${cfg.key}&auto&ro` }); // a different URL forces a real reload
      let [ok2, b] = await luntil((x) => x.boot && x.state === 'connected' && x.frames > 20, 45);
      check('loader reuses the cached page when the host version is unchanged', ok2 && b.boot.updated === false, JSON.stringify(b));
      // A loader from before 2026-12-01 does not say it takes attachments: it gets the page in chunks (now of 4000
      // characters, which its receiving end puts together as it did those of 3000).
      {
        const old = buildLoaderHtml().replace('have, att: 1 }', 'have }');
        const lf0 = path.join(dir, 'loader-old.html');
        fs.writeFileSync(lf0, old);
        await ljs(`localStorage.removeItem('mr_app_html'); localStorage.removeItem('mr_app_hash'); 1`);
        const o0 = await appSent();
        await lw.loadFile(lf0, { hash: `k=${cfg.key}&auto&ro` });
        const [okO, o] = await luntil((x) => x.boot && x.state === 'connected' && x.frames > 20, 45);
        const o1 = await appSent();
        check('a loader that does not take attachments gets the client page in chunks and connects', old !== buildLoaderHtml() && okO && o.boot.updated === true && o1 - o0 > 1 && o1 - o0 <= 36,
          `${o1 - o0} message(s); ${JSON.stringify(o)}`);
        // A PC whose clock is hours off (one that starts Linux and Windows in turn, say): turned away, and told why.
        const late = buildLoaderHtml().replace("t: 'ver', sid, ts: Date.now()", "t: 'ver', sid, ts: Date.now() - 9 * 3600000");
        const lfC = path.join(dir, 'loader-clock.html');
        fs.writeFileSync(lfC, late);
        await lw.loadFile(lfC, { hash: `k=${cfg.key}&auto&ro` });
        let said = '';
        for (let i = 0; i < 60 && !/시계/.test(said); i++) { await sleep(250); said = await ljs(`(document.getElementById('msg') || {}).textContent || ''`).catch(() => ''); }
        const hostSaid = await hjs(`$('log').textContent.includes('시계가 540분')`);
        check('a request from a PC whose clock is 9 hours off is not taken, and both sides say why', late !== buildLoaderHtml() && /시계가 5분/.test(said) && hostSaid, JSON.stringify({ said, hostSaid }));
        await lw.loadFile(lf, { query: { again: '2' }, hash: `k=${cfg.key}&auto&ro` });
        await luntil((x) => x.boot && x.state === 'connected' && x.frames > 20, 45);
      }

      // The host was updated while this page is open: the page must notice and fetch the new one by itself.
      await ljs(`localStorage.setItem('mr_app_hash', 'stale')`);
      hostWin.webContents.send('displays-changed'); // any new offer carries the host's page version
      let [ok3, c] = await luntil((x) => x.boot && x.boot.updated === true && x.state === 'connected' && x.frames > 20, 60);
      check('an open client updates itself when the host version changes', ok3, JSON.stringify(c));
      lw.destroy();

      // The host's own relay for its network (lanrelay.js, main.js lanSet; 2026-11-30): here on loopback, on a free
      // port. Only the host's topics pass; a loader given the address reaches the host through it (the page and the
      // session then use it, with no STUN); an address nobody answers on falls back to the public relay; and a host
      // for its network only listens there alone.
      if (lanSet) {
        const hjs = (code) => hostWin.webContents.executeJavaScript(code);
        const on = await lanSet({ on: true, only: false });
        await lanReady(hostWin); // the page subscribes there too (lan-changed)
        const port = on && on.port;
        const get = (p) => new Promise((resolve) => {
          const r = http.get({ host: '127.0.0.1', port, path: p }, (res) => { resolve(res.statusCode); res.destroy(); });
          r.on('error', () => resolve(0));
          r.setTimeout(3000, () => { r.destroy(); resolve(-1); });
        });
        const own = await hjs('keys.topicClient');
        const relayOk = on && on.ok && on.listening && (await get(`/${own}/sse`)) === 200 && (await get(`/mr${'0'.repeat(32)}/sse`)) === 404 && (await get('/v1/health')) === 404;
        const up = await hjs('({ main: relayUp.main, lan: relayUp.lan })');
        check('same network: the host opens its own relay, listens there too, and it passes the host\'s topics only', relayOk && up.main && up.lan, JSON.stringify({ on, up }));
        // A client through it.
        const openLoader = async (lanAddr, extra = '') => {
          const nw = new BrowserWindow({ show: false, width: 1280, height: 720, webPreferences: { backgroundThrottling: false } });
          await nw.loadFile(lf, { query: { lan: String(Math.random()) }, hash: `k=${cfg.key}&auto&ro${lanAddr ? '&lan=' + lanAddr : ''}${extra}` });
          const n = (code) => nw.webContents.executeJavaScript(code);
          const nuntil = async (pred, secs) => { let x; for (let i = 0; i < secs * 2; i++) { await sleep(500); try { x = await n(`({ state: window.__rd ? window.__rd.state : '', frames: window.__rd ? window.__rd.frames : 0, relay: window.__rd ? window.__rd.relay : '', server: window.__mrBoot && window.__mrBoot.server || '', msg: (document.getElementById('msg') || {}).textContent || '' })`); if (pred(x)) return [true, x]; } catch {} } return [false, x]; };
          return { nw, n, nuntil, close: async () => { try { await n('disconnect("")'); } catch {} await sleep(800); nw.destroy(); } };
        };
        const t0 = Date.now();
        const l1 = await openLoader(`127.0.0.1:${port}`);
        let [in1, s1] = await l1.nuntil((x) => x.state === 'connected' && x.frames > 10, 40);
        const hs1 = await hjs('session ? { relay: session.route.relay || "", ice: session.ice ? session.ice.length : -1 } : null');
        const acc = accessLog.read(50).filter((e) => e.t >= t0 && e.ev === 'connect');
        check('same network: a loader given the address connects through the host\'s relay, the page and the session use it, no STUN, the access log says so',
          in1 && s1.relay === 'lan' && s1.server === `http://127.0.0.1:${port}` && hs1 && hs1.relay === 'lan' && hs1.ice === 0 && acc.some((e) => e.relay === 'lan'),
          JSON.stringify({ s1, hs1, acc: acc.map((e) => e.relay || '-') }));
        // Same-network mode (host.js lanModeOn): such a session, on a Windows host with native capture, sends H.264 from the
        // graphics card (its images handed over on the card); elsewhere it is like any other. Its path is read once it is
        // up and remembered for this client's next connection.
        let lm = null;
        for (let i = 0; i < 20 && !(lm && lm.path); i++) { await sleep(500); lm = await hjs('session ? { from: session.codecFrom, codec: session.codec, rate: session.rateX || 1, want: LAN_RATE, gpu: !!session.gpu, path: session.path || "", key: session.lanKey, seen: !!lanSeen()[session.lanKey] } : null'); }
        const winNative = await hjs('cfg.hostOs.os === "windows" && !!api.nativeCapture() && !nativeOff()');
        // Without a graphics card (a virtual machine) such images would be black: they are read back there.
        const softGpu = await hjs('api.softGpu()');
        const light = await hjs(`(async () => {
          const c = session.pc.getSenders().map((x) => x.track).find((x) => x && x.kind === 'video').clone(), r = new MediaStreamTrackProcessor({ track: c }).readable.getReader();
          const f = (await Promise.race([r.read(), new Promise((k) => setTimeout(() => k({}), 5000))])).value;
          if (!f) { c.stop(); return -1; }
          const g = new OffscreenCanvas(64, 40).getContext('2d'); g.drawImage(f, 0, 0, 64, 40); f.close(); c.stop();
          const d = g.getImageData(0, 0, 64, 40).data; let m = 0; for (let i = 0; i < d.length; i += 4) m = Math.max(m, d[i], d[i + 1], d[i + 2]);
          return m; })()`);
        check('same-network mode: the session through the relay for the network is taken for one, sends H.264 from the graphics card on a Windows host with native capture (else as usual), and its path is read as the network\'s and remembered; its picture is no black one, without a graphics card either',
          !!lm && lm.path === 'lan' && lm.seen && (winNative ? lm.from === 'lan' && lm.codec === 'H264' && lm.rate === lm.want && lm.gpu === !softGpu : lm.from !== 'lan' && !lm.gpu) && light > 30,
          JSON.stringify({ lm: lm && { ...lm, key: !!lm.key }, winNative, softGpu, light }));
        // A phone's own H.264 (the hello's `prefer`) comes after the same-network mode, a codec the person chose before it:
        // a phone on the host's Wi-Fi gets that mode. And a path on the network's addresses that answers late (a phone's
        // radio) counts as away only after three readings, one quick answer meanwhile making it the network's.
        const ph = await hjs(`(() => {
          const pick = (h, lan) => { const r = pickCodec(h, lan); return r.codec + '/' + r.codecFrom; };
          const rep = (rtt) => new Map([['t', { type: 'transport', selectedCandidatePairId: 'p' }], ['p', { currentRoundTripTime: rtt, localCandidateId: 'l', remoteCandidateId: 'r' }],
            ['l', { candidateType: 'host', address: ${JSON.stringify(['10', '0', '0', '5'].join('.'))} }], ['r', { candidateType: 'prflx' }]]);
          const walk = (rtts) => { const s = { lanKey: '', lanGuess: '', codecFrom: 'phone' }, at = []; for (const r of rtts) { lanFollowUp(s, rep(r), {}); at.push(s.path || '-'); } return at.join(','); };
          return { forced: pickCodec({}, false).codecFrom === 'config', lan: pick({ prefer: 'H264' }, true), away: pick({ prefer: 'H264' }, false), chosen: pick({ codec: 'VP9', prefer: 'H264' }, true), odd: pick({ prefer: 'VP8' }, false).split('/')[1],
            slowThenQuick: walk([0.03, 0.02, 0.004]), slow: walk([0.03, 0.03, 0.03, 0.002]), quick: walk([0.003]) };
        })()`);
        check('a phone\'s own H.264 is taken after the same-network mode (on the host\'s Wi-Fi: that mode), a codec the person chose still first; a late-answering path on the network is read again before it counts as away',
          ph.forced || (ph.lan === 'H264/lan' && ph.away === 'H264/phone' && ph.chosen === 'VP9/client' && ph.odd === 'auto'
            && ph.slowThenQuick === '-,-,lan' && ph.slow === '-,-,wan,wan' && ph.quick === 'lan'), JSON.stringify(ph));
        await l1.close();
        // An address nobody answers on: the public relay, a moment later.
        const dead = http.createServer();
        await new Promise((r) => dead.listen(0, '127.0.0.1', r));
        const deadPort = dead.address().port;
        await new Promise((r) => dead.close(r));
        const t1 = Date.now();
        const l2 = await openLoader(`127.0.0.1:${deadPort}`);
        let [in2, s2] = await l2.nuntil((x) => x.state === 'connected' && x.frames > 10, 40);
        check('same network: an address nobody answers on falls back to the public relay at once', in2 && s2.relay === 'main' && !s2.server && Date.now() - t1 < 30000, JSON.stringify(s2));
        await l2.close();
        // An address that never answers at all (the office's seen from home: nothing there, no refusal): the loader's relay is
        // asked alongside after LAN_HEAD (0.3 s), so this costs a moment, not the 4 s the network's addresses get at most.
        const t2b = Date.now();
        const l2b = await openLoader(`${['10', '255', '255', '1'].join('.')}:7264`); // (from its parts: the leak scan)
        let [in2b, s2b] = await l2b.nuntil((x) => !!x.relay, 20);
        const took2b = Date.now() - t2b;
        check('same network: an address that never answers costs a moment only (the public relay is asked alongside)', in2b && s2b.relay === 'main' && took2b < 3500, `${took2b} ms, ${JSON.stringify(s2b)}`);
        // Its session up before its window goes: one closed while the host still negotiates kept the host's status at
        // "연결 협상 중…" for the 30 s the host waits (the check below read it; seen in runs without --client-app-check).
        await l2b.nuntil((x) => x.state === 'connected', 20);
        await l2b.close();
        // This network only: the public relay is left; the QR card says why it is off; then back.
        await sleep(3500); // turning on is refused for 3 s after a session (main.js remoteNow): not in an isolated run, but the page settles
        const only = await lanSet({ on: true, only: true });
        await lanReady(hostWin, true);
        const ho = await hjs('({ main: !!chans.main, lan: relayUp.lan, chan: !!chan, status: document.getElementById("status").textContent })');
        const qrWhy = await hjs('hostApi.qrAllowed()');
        const l3 = await openLoader(`127.0.0.1:${port}`);
        let [in3, s3] = await l3.nuntil((x) => x.state === 'connected' && x.frames > 10, 40);
        await l3.close();
        check('same network only: the host leaves the public relay, says so, keeps the QR card off, and a client of the network still connects',
          only && only.ok && only.only && !ho.main && !ho.chan && ho.lan && /같은 망/.test(ho.status) && qrWhy === 'lanonly' && in3 && s3.relay === 'lan', JSON.stringify({ only: only && only.only, ho, qrWhy, s3 }));
        const off = await lanSet({ on: false, only: false });
        await sleep(1500);
        const hb = await hjs('({ main: !!chans.main, lan: !!chans.lan })');
        const gone = await get(`/${own}/sse`);
        check('same network off: the port is closed and the host is back on the public relay alone', off && off.ok && !off.listening && hb.main && !hb.lan && gone === 0, JSON.stringify({ off, hb, gone }));
      }

      // New devices confirmed at the host (host.js ask, main.js 'gate'): a hello with the key waits until the
      // person allows it, or the client gives the authenticator app's code (opt-in). Pages of their own, like
      // a browser's (no device token); the host's card is pressed here as the person would.
      {
        const hjs = (code) => hostWin.webContents.executeJavaScript(code);
        await sleep(1500);
        const on = await hjs('hostApi.gate.set(true)');
        const page = async (k = cfg.key) => {
          const gw = new BrowserWindow({ show: false, width: 1280, height: 720, webPreferences: { backgroundThrottling: false } });
          await gw.loadFile(file, { hash: `k=${k}&auto&ro` });
          const g = (code) => gw.webContents.executeJavaScript(code);
          const gstate = () => g(`({ state: window.__rd.state, frames: window.__rd.frames, connects: window.__rd.connects, asked: window.__rd.asked || null, denied: window.__rd.denied || '', askMsg: document.getElementById('askMsg').textContent })`);
          const guntil = async (pred, secs) => { let x; for (let i = 0; i < secs * 2; i++) { await sleep(500); try { x = await gstate(); if (pred(x)) return [true, x]; } catch {} } return [false, x]; };
          // Closed as a person closes it (연결 끊기, then the window): the host hears its channel close at once,
          // where a window destroyed with its connection up is noticed only when the connection times out.
          const close = async () => { try { await g('disconnect("")'); } catch {} await sleep(800); gw.destroy(); };
          return { gw, g, guntil, close };
        };
        // Until no session is on (the settings that loosen this refuse while one is).
        const idle = async () => { for (let i = 0; i < 40; i++) { if (!(await hjs('!!(typeof session !== "undefined" && session)'))) return true; await sleep(500); } return false; };
        const card = () => hjs(`({ shown: getComputedStyle(document.getElementById('ask')).display !== 'none', code: document.getElementById('askCode').textContent, who: document.getElementById('askWho').textContent })`);
        // Allowed at the host.
        const p1 = await page();
        let [asked1, a1] = await p1.guntil((x) => !!x.asked, 20);
        const c1 = await card();
        await hjs(`document.getElementById('askYes').click()`);
        let [in1, b1] = await p1.guntil((x) => x.state === 'connected' && x.frames > 10, 30);
        check('new devices confirmed: a connection with the key waits, the host shows its request with the number the client shows, and 허용 lets it in',
          on && on.ok && asked1 && c1.shown && c1.code === a1.asked.code && /^\d{4}$/.test(c1.code) && in1 && !(await card()).shown,
          `asked: ${asked1}, card ${JSON.stringify(c1)}, client ${JSON.stringify(a1 && a1.asked)}; then ${JSON.stringify(b1)}`);
        // The same page comes back (a renegotiation) without being asked again.
        const before1 = b1 ? b1.connects : 0;
        hostWin.webContents.send('displays-changed');
        let [again1, c1b] = await p1.guntil((x) => x.connects > before1 && x.state === 'connected', 30);
        check('new devices confirmed: the page allowed comes back without being asked again', again1 && !(await card()).shown, JSON.stringify(c1b));
        await p1.close();
        await idle();
        // Refused at the host.
        const p2 = await page();
        let [asked2] = await p2.guntil((x) => !!x.asked, 20);
        await hjs(`document.getElementById('askNo').click()`);
        let [out2, b2] = await p2.guntil((x) => x.denied === 'refused', 15);
        check('new devices confirmed: 거부 turns the client away and it is told so', asked2 && out2 && b2.state !== 'connected' && !(await card()).shown, JSON.stringify(b2));
        await p2.close();
        // The authenticator app, set up at the host (its code typed there), then a wrong code and a recovery code from a client.
        const T = require('./totp');
        await idle();
        await sleep(3500); // settings are refused for 3 s after a session ended (main.js remoteNow)
        const setup = await hjs('hostApi.otp.begin()');
        const secret = setup && setup.ok ? T.unbase32(setup.secret) : null;
        const conf = secret ? await hjs(`hostApi.otp.confirm(${JSON.stringify(T.code(secret))})`) : null;
        const p3 = await page();
        let [asked3, a3] = await p3.guntil((x) => x.asked && x.asked.otp, 20);
        await p3.g(`document.getElementById('askIn').value = '000000'; document.getElementById('askGo').click()`);
        let [wrong3, w3] = await p3.guntil((x) => /맞지 않습니다/.test(x.askMsg), 15);
        // The code of the next 30-s step (the setup used this one's; the host takes the step after too). First
        // sent by someone else who holds the key but not the page's own key: not taken, and not used up.
        const next = secret ? T.codeAt(secret, Math.floor(Date.now() / 30000) + 1) : '';
        const forged = await hjs(`(async () => { const p = pending; if (!p) return 'no request'; await onMessage({ t: 'otp', sid: p.m.sid, ts: Date.now(), code: ${JSON.stringify(next)}, sig: btoa('x'.repeat(64)) }, master); return pending === p ? 'still waiting' : 'taken'; })()`);
        await p3.g(`document.getElementById('askIn').value = ${JSON.stringify(next)}; document.getElementById('askGo').click()`);
        let [in3, b3] = await p3.guntil((x) => x.state === 'connected' && x.frames > 10, 30);
        check('new devices confirmed: with the authenticator app set up, a wrong code is refused, the right one unsigned by the page is not taken, and signed it lets the client in',
          !!conf && conf.ok && asked3 && a3.asked.otp && wrong3 && forged === 'still waiting' && in3,
          `setup ${!!(conf && conf.ok)}, asked with code ${!!(a3 && a3.asked && a3.asked.otp)}, wrong refused ${wrong3} (${w3 && w3.askMsg}), forged: ${forged}, in ${in3}`);
        // A hello with the key of a page allowed before but not signed by it (someone else who read that key on
        // the relay): neither let in as that page nor asked about; the session on stays as it is.
        const pkSeen = await p3.g('pageKey.pub');
        const forgedHello = await hjs(`(async () => { const s = session; await onMessage({ t: 'hello', sid: RD.rand(16), ts: Date.now(), mode: 'sharp', pk: ${JSON.stringify(pkSeen)}, hsig: btoa('x'.repeat(64)) }, master); await new Promise((r) => setTimeout(r, 1500)); return { same: session === s, asking: !!pending }; })()`);
        check('new devices confirmed: a hello in an allowed page\'s name but not signed by it gets nothing', forgedHello.same && !forgedHello.asking, JSON.stringify(forgedHello));
        // Loosening it is refused while someone is connected; done once nobody is.
        const offLive = await hjs('hostApi.gate.set(false)');
        await p3.close();
        await idle();
        const offJustAfter = await hjs('hostApi.gate.set(false)'); // a click a session's end lets go of lands here
        await sleep(3500);
        const off = await hjs('hostApi.gate.set(false)');
        const otpOff = await hjs('hostApi.otp.off()');
        check('new devices confirmed: turning it off is refused during a remote session and for a moment after, and works then',
          offLive && !offLive.ok && offLive.why === 'remote' && offJustAfter && !offJustAfter.ok && off && off.ok && !off.confirmNew && otpOff && otpOff.ok,
          JSON.stringify({ offLive: offLive && offLive.why, offJustAfter: offJustAfter && (offJustAfter.ok || offJustAfter.why), off: off && off.ok, otpOff: otpOff && otpOff.ok }));

        // One-time codes (host.js oneTime): a code the host window makes lets one page in, after 허용 here even
        // with "새 기기 확인" off, gives it no device token and no way past the key's gate; another page with
        // the same code is turned away; ending the code ends its session, and the code is no good afterwards.
        await idle();
        const devicesBefore = await hjs('hostApi.devices.list().then((r) => (r && r.list ? r.list : []).length)');
        await hjs('makeOneTimeCode()');
        const code = await hjs('oneTime ? oneTime.code : ""');
        const otShown = await hjs(`document.getElementById('otCode').textContent`);
        const q1 = await page(code.toLowerCase().replace(/(.{4})(?=.)/g, '$1 ')); // as typed by someone reading it out: lower case, spaces
        let [askedQ, aq] = await q1.guntil((x) => !!x.asked, 30);
        const cq = await card(), titleQ = await hjs(`document.getElementById('askTitle').textContent`);
        await hjs(`document.getElementById('askYes').click()`);
        let [inQ, bq] = await q1.guntil((x) => x.state === 'connected' && x.frames > 10, 30);
        // The privacy screen is not offered to a page on a one-time code (curtain.js: key and device sessions only).
        const curNo = require('./curtain').unsupported();
        let curQ = null;
        for (let i = 0; i < 20 && !curQ; i++) { curQ = await q1.g('window.__rd.curtain || null').catch(() => null); if (!curQ) await sleep(500); }
        check('the privacy screen is not offered to a page on a one-time code (the host tells it why)', !!curQ && !curQ.can && curQ.no === (curNo || 'via'), JSON.stringify(curQ));
        const q2 = await page(code);
        let [usedQ, uq] = await q2.guntil((x) => x.denied === 'used', 25);
        await q2.close();
        const viaCode = await hjs('hostApi.accessLog().then((l) => (Array.isArray(l) ? l : []).filter((e) => e.via === "code").map((e) => e.ev).join(","))');
        await hjs('endOneTime("ended")');
        let [outQ, oq] = await q1.guntil((x) => x.state !== 'connected', 15);
        await q1.close();
        await idle();
        const q3 = await page(code);
        await sleep(9000);
        const s3 = await q3.g('({ state: window.__rd.state, asked: !!window.__rd.asked, connects: window.__rd.connects })');
        await q3.close();
        const devicesAfter = await hjs('hostApi.devices.list().then((r) => (r && r.list ? r.list : []).length)');
        check('one-time code: it waits for 허용 even with new devices off, lets one page in without a device token, turns a second away, ends with its session and is no good after',
          /^[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/.test(otShown) && askedQ && cq.shown && cq.code === aq.asked.code && /1회용/.test(titleQ) && inQ && usedQ &&
          /approved/.test(viaCode) && outQ && !s3.asked && s3.state !== 'connected' && devicesAfter === devicesBefore,
          `shown ${otShown}; asked ${askedQ} (card ${JSON.stringify(cq)}, title "${titleQ}"); in ${inQ}; second page: ${uq && uq.denied}; access log (code): ${viaCode}; ended: ${outQ} (${oq && oq.state}); ` +
          `after: ${JSON.stringify(s3)}; devices ${devicesBefore} -> ${devicesAfter}`);

        // 자동 허용 on the card (the user's wish, 2026-11-20): off for a new code, and the card's text says that the
        // host window will ask (no longer naming the loader file, pangmote-client.html or my-remote-client.html before); turned on, the text says it connects at once,
        // the first page with the code comes in without being asked (no card here, no question there), a second is
        // turned away as before, the access log has it as approved 'auto', and the switch is gone once it is used.
        await idle();
        await hjs('makeOneTimeCode()');
        const codeA = await hjs('oneTime ? oneTime.code : ""');
        const otState = () => hjs(`({ auto: !!(oneTime && oneTime.auto), checked: document.getElementById('otAuto').getAttribute('aria-checked'), text: document.getElementById('otText').textContent, shown: getComputedStyle(document.getElementById('otAutoRow')).display !== 'none' })`);
        const offFirst = await otState();
        await hjs(`document.getElementById('otAuto').click()`);
        const onNow = await otState();
        const qa = await page(codeA);
        let [inA] = await qa.guntil((x) => x.state === 'connected' && x.frames > 10, 30);
        const askedA = await qa.g('!!window.__rd.asked'), cardA = await card();
        const qb = await page(codeA);
        let [usedA, ub] = await qb.guntil((x) => x.denied === 'used', 25);
        await qb.close();
        const autoLog = await hjs('hostApi.accessLog().then((l) => (Array.isArray(l) ? l : []).some((e) => e.via === "code" && e.ev === "approved" && e.how === "auto"))');
        const afterUse = await otState();
        await hjs('endOneTime("ended")');
        await qa.guntil((x) => x.state !== 'connected', 15);
        await qa.close();
        check('one-time code with 자동 허용: off for a new code, turned on the first page comes in without being asked, a second is turned away, the card says which way it is',
          !offFirst.auto && offFirst.checked === 'false' && offFirst.shown && /이 창에 허용 카드가 뜹니다/.test(offFirst.text) && !/(pangmote|my-remote)-client/.test(offFirst.text) &&
          onNow.auto && onNow.checked === 'true' && /바로 연결됩니다/.test(onNow.text) && inA && !askedA && !cardA.shown && usedA && autoLog && !afterUse.shown,
          JSON.stringify({ offFirst, onNow, inA, askedA, card: cardA.shown, second: ub && ub.denied, autoLog, afterUse: afterUse.shown }));

        // A phone added with the card "휴대폰 추가" (host.js qrCodes; the Android app, 2026-11-26). Never shown during a
        // remote session. Shown, its code turns away a page that only visits with it ('qr': no token asked); the app,
        // played here by a page with a stand-in for its bridge (window.mrShell: qrPairing, deviceHello, devicePaired,
        // deviceVerified), comes in without a card and gets a device token over the connection, which it then sees
        // working; the code is used (another page on it: 'used'), the card shows a new one, and the phone comes back
        // with its token alone (bootDevice).
        await idle();
        const pr = await page();
        await pr.guntil((x) => x.state === 'connected', 30);
        const duringRemote = await hjs('qrShow().then(() => ({ why: qrWhy, open: !!qrOpen, codes: qrCodes.length }))');
        await pr.close();
        await idle();
        await sleep(3500); // main.js remoteNow: a moment after a session too
        const qrDir = path.join(require('electron').app.getPath('userData'), 'qr-check');
        fs.mkdirSync(qrDir, { recursive: true });
        // Through the loader, as the app opens a PC: it gives a code to the page, or connects with the token the app gives.
        const qrLoader = path.join(qrDir, 'loader.html');
        fs.writeFileSync(qrLoader, buildLoaderHtml());
        const appPage = async (code, boot) => {
          const pre = path.join(qrDir, `shell-${Date.now()}-${Math.random().toString(36).slice(2)}.js`);
          fs.writeFileSync(pre, `window.__qr = { paired: null, verified: null };
window.mrShell = {
  lang: () => 'ko', setLang: () => Promise.resolve(), onLang: () => {},
  fullscreenAll: () => Promise.resolve(true), screens: () => Promise.resolve([{ left: 0, top: 0, width: 1280, height: 720 }]),
  qrPairing: () => Promise.resolve(${boot ? 'false' : 'true'}),
  deviceHello: () => Promise.resolve(${boot ? 'null' : "{ pc: 'Test phone', os: 'android', osName: 'Android 17', app: '0.2.0', install: 'qr-check-install' }"}),
  devicePaired: (d) => { window.__qr.paired = d; return Promise.resolve(true); },
  deviceVerified: (fp) => { window.__qr.verified = fp; return Promise.resolve(true); },
  hostInfo: () => Promise.resolve(),
  ${boot ? `bootDevice: () => Promise.resolve(${JSON.stringify(boot)}),` : ''}
};`);
          const gw = new BrowserWindow({ show: false, width: 1280, height: 720, webPreferences: { backgroundThrottling: false, preload: pre, contextIsolation: false, sandbox: false } });
          const errs = [];
          gw.webContents.on('console-message', (e) => { const m = e && (e.message || (e.params && e.params.message)); if (e && (e.level === 'error' || e.level === 3) && m) errs.push(String(m).slice(0, 200)); });
          await gw.loadFile(qrLoader, { hash: boot ? 'auto&ro' : `k=${code}&auto&ro` });
          const g = (c) => gw.webContents.executeJavaScript(c);
          const gstate = () => g(`({ state: window.__rd && window.__rd.state, denied: (window.__rd && window.__rd.denied) || '', paired: !!(window.__qr && window.__qr.paired), verified: !!(window.__qr && window.__qr.verified), msg: (document.getElementById('msg') || {}).textContent || '', boot: window.__mrBoot ? { device: !!window.__mrBoot.device, key: !!window.__mrBoot.key } : null })`).then((x) => Object.assign(x, { errs: errs.slice(0, 3) }));
          const guntil = async (pred, secs) => { let x; for (let i = 0; i < secs * 2; i++) { await sleep(500); try { x = await gstate(); if (pred(x)) return [true, x]; } catch {} } return [false, x]; };
          const close = async () => { try { await g('disconnect("")'); } catch {} await sleep(800); gw.destroy(); };
          return { g, guntil, close };
        };
        await hjs('qrAllowed = () => Promise.resolve(""); qrShow()'); // as pressed here (the test's own session would count as remote)
        const shown = await hjs(`(() => { const c = qrCodes.filter((x) => !x.pk).slice(-1)[0]; return { code: c ? c.code : '', svg: /^<svg/.test(document.getElementById('qrImg').innerHTML), open: !!qrOpen }; })()`);
        const visit = await page(shown.code);
        const [visitOut, vv] = await visit.guntil((x) => x.denied === 'qr', 25);
        await visit.close();
        const ap = await appPage(shown.code);
        const [apIn, av] = await ap.guntil((x) => x.state === 'connected' && x.paired && x.verified, 45);
        const paired = await ap.g('window.__qr.paired');
        const nextQr = await hjs(`(() => { const c = qrCodes.filter((x) => !x.pk).slice(-1)[0]; return { code: c ? c.code : '', done: qrDone ? qrDone.name : '' }; })()`);
        const again = await appPage(shown.code);
        const [usedOut, uv] = await again.guntil((x) => x.denied === 'used', 25);
        await again.close();
        await ap.close();
        await idle();
        const back = await appPage('', paired);
        const [backIn, bv] = await back.guntil((x) => x.state === 'connected', 30);
        // The pairing session's path (here this PC's own network) counts for the device's next connection, which is
        // predicted by the device's id: a phone added on the host's Wi-Fi gets the same-network mode from then on.
        const backLan = await hjs('session ? { guess: session.lanGuess || "", dev: session.lanKey === "dev:" + session.route.id } : null');
        await back.close();
        const devList = await hjs('hostApi.devices.list().then((r) => (r && r.list ? r.list : []))');
        const dev = paired && devList.find((d) => d.id === paired.id);
        const viaQr = await hjs('hostApi.accessLog().then((l) => (Array.isArray(l) ? l : []).filter((e) => e.via === "qr").map((e) => e.ev).join(","))');
        await hjs(`qrClose(true); qrAllowed = () => hostApi.qrAllowed(); ${paired ? `hostApi.devices.remove(${JSON.stringify(paired.id)})` : '1'}`);
        check('a phone added with the QR code of "휴대폰 추가": never during a remote session, a visit with the code turned away, the app let in without a card and given a device token it sees working, the code then used and replaced, the phone back with its token alone, expected on the network the pairing ran on',
          duringRemote.why === 'remote' && !duringRemote.open && shown.open && shown.svg && /^[0-9A-Z]{12}$/.test(shown.code) && visitOut && apIn && paired && /^[0-9a-f]{16}$/.test(paired.id)
            && nextQr.code && nextQr.code !== shown.code && nextQr.done === 'Test phone' && usedOut && backIn && dev && dev.name === 'Test phone' && /approved/.test(viaQr) && /connect/.test(viaQr)
            && backLan && backLan.dev && backLan.guess === 'seen',
          JSON.stringify({ duringRemote, shown: { open: shown.open, svg: shown.svg, code: !!shown.code }, visit: vv && vv.denied, app: av, next: { changed: nextQr.code !== shown.code, done: nextQr.done }, again: uv && uv.denied, back: bv, backLan, device: dev ? dev.name : null, viaQr }));
      }

      if (SHELL_CHECK) {
        // The client app: one call to spread() must put one fullscreen window on every screen, in order.
        const shell = require('../client/shell');
        const sw = new BrowserWindow({ width: 1280, height: 720, webPreferences: { preload: shell.PRELOAD, backgroundThrottling: false, partition: 'shell-check' } });
        const st = shell.attach(sw, { trust: true }); // the page loaded as it is (no loader, nothing signed)
        const sjs = (code, gesture) => sw.webContents.executeJavaScript(code, !!gesture);
        await sw.loadFile(lf, { query: { app: '1' }, hash: `k=${cfg.key}&auto&ro` });
        let okc = false;
        for (let i = 0; i < 45 && !okc; i++) { await sleep(1000); try { okc = await sjs(`!!window.__rd && window.__rd.state === 'connected' && !!window.mrShell`); } catch {} }
        await sjs('spread()', true);
        await sleep(5000);
        const displays = screen.getAllDisplays().sort((a, b) => a.bounds.x - b.bounds.x || a.bounds.y - b.bounds.y);
        const wins = [sw, ...st.children].filter((x) => !x.isDestroyed());
        const placed = wins.map((x) => ({ display: displays.findIndex((d) => d.id === screen.getDisplayMatching(x.getBounds()).id), fullscreen: x.isFullScreen() }));
        const views = await sjs(`liveViews().map((v) => ({ sel: v.sel, x: v.win.screenX, fs: !!v.win.document.fullscreenElement })).sort((a, b) => a.x - b.x)`);
        const mons = await sjs('monitors.length');
        const want = Math.min(mons, displays.length);
        const sels = views.map((v) => v.sel);
        check('client app: one click puts a fullscreen window on every screen, left to right',
          okc && wins.length === want && new Set(placed.map((x) => x.display)).size === want && placed.every((x) => x.fullscreen) && views.every((v) => v.fs) && sels.every((s, i) => i === 0 || s === sels[i - 1] + 1),
          `${wins.length} window(s) on displays ${JSON.stringify(placed.map((x) => x.display))}, fullscreen ${JSON.stringify(placed.map((x) => x.fullscreen))}, host monitors left to right ${JSON.stringify(sels)}`);
        // 전체화면 끝내기 on the toolbar leaves fullscreen in every window (the user's report, 2026-11-23: the other
        // monitor's stayed); the other windows are then ordinary ones, maximized on their screen, not the screen's
        // size (until then borderless and as large as the screen: they still looked fullscreen). 전체화면 again: all.
        if (wins.length > 1) {
          await sjs(`document.getElementById('fs').click(); 1`, true);
          await sleep(2500);
          const state = () => wins.filter((x) => !x.isDestroyed()).map((x) => {
            const d = screen.getDisplayMatching(x.getBounds()), b = x.getBounds();
            return { fs: x.isFullScreen(), max: x.isMaximized(), covers: b.x <= d.bounds.x && b.y <= d.bounds.y && b.width >= d.bounds.width && b.height >= d.bounds.height };
          });
          const out = state(), outViews = await sjs(`liveViews().map((v) => !!v.win.document.fullscreenElement)`);
          await sjs(`document.getElementById('fs').click(); 1`, true);
          await sleep(2500);
          const back = state(), backViews = await sjs(`liveViews().map((v) => !!v.win.document.fullscreenElement)`);
          check('client app: 전체화면 끝내기 leaves fullscreen in every window (the others maximized ordinary windows), and 전체화면 takes them all again',
            out.every((x) => !x.fs) && outViews.every((x) => !x) && out.slice(1).every((x) => x.max && !x.covers) && back.every((x) => x.fs) && backViews.every(Boolean),
            `after leaving ${JSON.stringify(out)} pages ${JSON.stringify(outViews)}; after going in ${JSON.stringify(back.map((x) => x.fs))} pages ${JSON.stringify(backViews)}`);
        }
        for (const x of wins) if (!x.isDestroyed()) x.destroy();
      }
    }

    // The client app's check of a page (client/shell.js shell:pageCheck), in a window of this process: the
    // first word counts, once per load (the loader's, before the page runs); a page that then runs cannot
    // name another page's hash for its own code. The page this host serves passes with its key.
    {
      const shell = require('../client/shell');
      shell.setTestPageKey(pageKey());
      const pw = new BrowserWindow({ show: false, webPreferences: { preload: shell.PRELOAD, partition: 'page-check' } });
      shell.attach(pw);
      const ca = getClientApp(), good = { statement: ca.sig && ca.sig.statement, sig: ca.sig && ca.sig.sig, sha256: require('crypto').createHash('sha256').update(ca.html).digest('hex') };
      const ask = (o) => pw.webContents.executeJavaScript(`window.mrShell.pageCheck(${JSON.stringify(o)})`);
      await pw.loadURL('data:text/html,<p>page check</p>');
      const first = await ask({ statement: 'x', sig: 'y', sha256: '0'.repeat(64) }), second = await ask(good);
      await pw.loadURL('data:text/html,<p>page check, again</p>');
      const fresh = await ask(good), forged = await ask({ ...good, sha256: '1'.repeat(64) });
      await pw.loadURL('data:text/html,<p>page check, a third time</p>');
      const other = await ask({ ...good, sha256: '1'.repeat(64) });
      // Keyboard Lock without stuck modifier keys (client/keylock.js): the preload puts the wrapper into every page's
      // own world, whatever the host's version, and it stays when a page is written in place (the loader); a window
      // without the focus is not told which modifier keys are held. A file of its own: Keyboard Lock exists only in a
      // secure context, which a file:// page (the loader) is and a data: page is not.
      const kbFile = path.join(dir, 'keylock-check.html');
      fs.writeFileSync(kbFile, '<!doctype html><meta charset="utf-8"><p>keyboard lock check</p>');
      await pw.loadFile(kbFile);
      const kbSafe = await pw.webContents.executeJavaScript('!!(window.Keyboard && Keyboard.prototype.__mrSafe)');
      const kbKept = await pw.webContents.executeJavaScript(`new Promise((res) => { document.open(); document.write('<p>written in place, as the loader does</p>'); document.close(); setTimeout(() => res(!!(window.Keyboard && Keyboard.prototype.__mrSafe)), 50); })`);
      const kbHeld = await pw.webContents.executeJavaScript('window.mrShell.modsHeld()');
      pw.destroy();
      // Administrator windows (client/adminkeys.js, the shell's adminKey/adminOpen/adminAnswer): only a window of the list,
      // and only for a page a release signed; the page is given the channel's keys, an answer counts once, and never for
      // another load of the window. The PC's helper as a stand-in (host/adminchan.js).
      {
        const chan = require('./adminchan'), AdminKeys = require('../client/adminkeys'), id = 'abcdef012345';
        const keys = AdminKeys.create({ file: path.join(dir, 'admin-check.json'), crypt: { ready: async () => true, encrypt: async (s) => 'enc:' + s, decrypt: async (s) => s.slice(4) } });
        shell.setList({ signedSeen: () => false, markSigned: () => {}, adminKey: (i) => keys.pub(i), adminHello: (i) => keys.hello(i), adminAnswered: (i, h, b) => keys.answered(i, h, b, async () => false) });
        const aw = new BrowserWindow({ show: false, webPreferences: { preload: shell.PRELOAD, partition: 'admin-check' } });
        shell.attach(aw, { host: id });
        const run = (code) => aw.webContents.executeJavaScript(`(async () => { const s = window.mrShell; ${code} })()`);
        let r = null, answer = null;
        try {
          await aw.loadURL('data:text/html,<p>administrator windows</p>');
          const unsigned = await run('return [await s.adminKey(), await s.adminOpen()];');
          await run(`return s.pageCheck(${JSON.stringify(good)});`);
          const pub = await run('return s.adminKey();'), hello = await run('return s.adminOpen();');
          let used = null;
          const helper = chan.standIn({ trusted: [pub], send: (k, b) => { if (k === 'h') answer = b; }, onInput: (l) => { used = l; } });
          helper.take('H', Buffer.from(hello, 'base64'));
          const got = await run(`const a = await s.adminAnswer(${JSON.stringify(answer.toString('base64'))}); return a.ok && { up: [...a.up], down: [...a.down] };`);
          const twice = await run(`return s.adminAnswer(${JSON.stringify(answer.toString('base64'))});`);
          helper.take('E', chan.sealer(Buffer.from(got.up))(chan.input(0, 0, [chan.key(0, 30, 8)])));
          await run('return s.adminOpen();');
          await aw.loadURL('data:text/html,<p>administrator windows, another page</p>');
          await run(`return s.pageCheck(${JSON.stringify(good)});`);
          const late = await run(`return s.adminAnswer(${JSON.stringify(answer.toString('base64'))});`);
          r = { unsigned, pub: chan.validPub(pub) && pub === (await keys.pub(id)), got: !!got && got.up.length === 32 && got.down.length === 32, used: !!used && used[0].key && used[0].key.scan === 30, twice: twice && twice.ok, late: late && late.ok };
        } catch (e) { r = { error: String(e && e.message || e) }; }
        aw.destroy();
        shell.setList(null);
        check('administrator windows: the client app gives its key and a channel only to a signed page of a window of its list, once for each question, never to the page that comes after',
          !!r && !r.error && r.unsigned.every((x) => x === null) && r.pub && r.got && r.used && !r.twice && !r.late, JSON.stringify(r));
      }
      check('client app: every window gets the safe Keyboard Lock, kept when a page is written in place; an unfocused window is not told which keys are held',
        kbSafe && kbKept && kbHeld === null, JSON.stringify({ wrapper: kbSafe, afterDocumentOpen: kbKept, modsHeldUnfocused: kbHeld }));
      check('client app: a page is taken as signed only by the first check of its load, with its own hash',
        !!ca.sig && first === false && second === false && fresh === true && forged === true && other === false,
        JSON.stringify({ signedHere: !!ca.sig, first, secondWithAGoodOne: second, freshLoad: fresh, askedAgain: forged, otherPage: other }));
    }

    // Linux (and macOS): a signal asking the host to end is a quit on purpose, which the watchdog leaves down
    // (main.js, taken at ready: a handler set up earlier is never called, and Electron quits naming nobody; then the
    // watchdog had a host running again a minute later, 2026-11-17). A local trial host of its own, ended with
    // SIGTERM once it is up, must say so. (What the watchdog does with each kind: release/test-watchdog.js.)
    if (process.platform !== 'win32') {
      const env = { ...process.env };
      delete env.ELECTRON_RUN_AS_NODE;
      const hostArgs = [global.__mrApp ? '--host' : __dirname, '--localtest', '--no-client', ...process.argv.filter((a) => a === '--no-sandbox' || a === '--disable-gpu')];
      const child = require('child_process').spawn(process.execPath, hostArgs, { env, stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      child.stdout.on('data', (b) => { out += b; });
      child.stderr.on('data', (b) => { out += b; });
      const ended = new Promise((r) => child.once('exit', (code, sig) => r({ code, sig })));
      const running = () => child.exitCode === null && child.signalCode === null; // a signal's end sets only signalCode
      for (let i = 0; i < 60 && !/시그널링 서버|signaling/i.test(out) && running(); i++) await sleep(500);
      await sleep(1500);
      const up = running();
      if (up) child.kill('SIGTERM');
      const how = await Promise.race([ended, sleep(15000).then(() => null)]);
      if (!how) { try { child.kill('SIGKILL'); } catch {} }
      const said = (/\[host\] quitting \(([^)]*)\)/.exec(out) || [])[1] || '';
      const pass = up && !!how && said === 'quit: SIGTERM';
      // Its last lines when it failed (the trial's output names no key).
      const tail = pass ? '' : '; its last lines: ' + out.trim().split('\n').slice(-3).map((l) => l.slice(0, 120)).join(' | ');
      check('a signal asking the host to end is a quit on purpose (the watchdog leaves it down)', pass,
        `up: ${up}; ended: ${how ? JSON.stringify(how) : 'no, killed'}; the host said: ${said || 'nothing'}${tail}`);
    }

    if (CLIENT_APP_CHECK) {
      // The client app as a program of its own, on a loader that knows this test's relay and key (view-only).
      // It counts as working when its measurements (sent to the host every 2 s, kept in the diagnostics
      // log) say it runs in the app's shell and shows the host's picture.
      const loader = path.join(dir, 'client-app-loader.html'), diag = path.join(app.getPath('userData'), 'diag.log');
      fs.writeFileSync(loader, buildLoaderHtml('k=' + cfg.key + '&auto&ro'));
      const from = fs.existsSync(diag) ? fs.statSync(diag).size : 0;
      const env = { ...process.env };
      delete env.ELECTRON_RUN_AS_NODE;
      // The installed app: one program, told which face. --trust-page-key: this host signs its page with a key of
      // its own (main.js pageSig), as a release does with the release key.
      const args = [global.__mrApp ? '--client' : path.join(__dirname, '..', 'client'), '--loader=' + loader, '--trust-page-key=' + pageKey(), ...process.argv.filter((a) => a === '--no-sandbox' || a === '--disable-gpu')];
      // This first one is not told the host's key: to it the page is one no release signed (see below).
      const child = require('child_process').spawn(process.execPath, args.filter((a) => !a.startsWith('--trust-page-key=')), { env, stdio: 'ignore' });
      let seen = null;
      for (let i = 0; i < 60 && !seen; i++) {
        await sleep(1000);
        let text = '';
        try { text = fs.readFileSync(diag, 'utf8').slice(from); } catch {}
        for (const line of text.split('\n')) {
          let e = null;
          try { e = JSON.parse(line); } catch {}
          if (e && e.client && e.client.shell === true && Object.values(e.client.fps || {}).some((f) => f > 0)) seen = e.client;
        }
      }
      check('client app (client/main.js, a program of its own) connects and shows the host\'s picture', !!seen,
        seen ? `fps ${JSON.stringify(seen.fps)}, decoder ${seen.dec}, windows ${JSON.stringify(seen.views)}` : 'no measurements from the app arrived');
      check('client app: a page signed by no key it trusts runs as in a browser (without the app\'s powers)', !!seen && seen.signed === false, seen ? `signed: ${seen.signed}` : 'no measurements');
      await quitGently(child); // before its profile (inside `dir`) is removed

      // The same through the app's list of PCs (--list): a profile of its own, and this test's key handed
      // to it as a PC to add and open (home-import.json). The loader in that PC's window has no key in it
      // and does not connect by itself: the app gives it the key. Passes when the app's measurements
      // arrive again, and its list then says what this host is, with the key in its file only encrypted.
      {
        const ldir = path.join(dir, 'list'), lloader = path.join(ldir, 'loader.html'), imp = path.join(ldir, 'home-import.json');
        fs.mkdirSync(ldir);
        fs.writeFileSync(lloader, buildLoaderHtml('ro'));
        fs.writeFileSync(imp, JSON.stringify([{ name: 'self-test', key: cfg.key, open: true }]));
        const from2 = fs.existsSync(diag) ? fs.statSync(diag).size : 0;
        const child2 = require('child_process').spawn(process.execPath, [args[0], '--loader=' + lloader, '--list', ...args.slice(2)], { env, stdio: 'ignore' });
        let seen2 = null, entry = null, text = '';
        for (let i = 0; i < 60 && !(seen2 && entry && entry.lastAt); i++) {
          await sleep(1000);
          let log = '';
          try { log = fs.readFileSync(diag, 'utf8').slice(from2); } catch {}
          for (const line of log.split('\n')) {
            let e = null;
            try { e = JSON.parse(line); } catch {}
            if (e && e.client && e.client.shell === true && Object.values(e.client.fps || {}).some((f) => f > 0)) seen2 = e.client;
          }
          try { text = fs.readFileSync(path.join(ldir, 'client-app-profile', 'hosts.json'), 'utf8'); entry = JSON.parse(text).hosts[0] || null; } catch {}
        }
        const os0 = cfg.hostOs || {};
        check('client app: the page its host signed (this test\'s key standing in for a release\'s) is taken as signed', !!seen2 && seen2.signed === true, seen2 ? `signed: ${seen2.signed}` : 'no measurements');
        check('client app: a PC of its list opens in a window of its own with the key from the app; the list notes when and what the host is',
          !!seen2 && !!entry && entry.lastAt > 0 && entry.os === os0.os && entry.osName === os0.name && entry.pc === os0.pc && typeof entry.keyEnc === 'string' && entry.keyEnc.length > 0 && !text.includes(cfg.key) && !fs.existsSync(imp),
          seen2 ? `fps ${JSON.stringify(seen2.fps)}; entry ${entry ? JSON.stringify({ name: entry.name, os: entry.os, osName: entry.osName, pc: !!entry.pc, lastAt: entry.lastAt > 0, monitors: entry.monitors }) : 'none'}; key as text in the file: ${text.includes(cfg.key)}` : 'no measurements from the app arrived');

        // The app keeps the steps of each try to connect (connect.log, shell:connLog): the request and the
        // connection with their times, and never the key, the relay's topics or a session's id.
        {
          let log = '';
          try { log = fs.readFileSync(path.join(ldir, 'client-app-profile', 'connect.log'), 'utf8'); } catch {}
          const tp = await hostWin.webContents.executeJavaScript('({ a: keys.topicClient, b: keys.topicHost })');
          const leaks = [cfg.key, tp.a, tp.b].filter((x) => x && log.includes(x)).length + (/\b[A-Za-z0-9_-]{16,}\b/.test(log.replace(/pc [0-9a-f]{1,16}/g, '')) ? 1 : 0);
          check('client app: it keeps the steps of a try to connect (connect.log), with no key, relay topic or id in it',
            /request key/.test(log) && /connected \+\d+ ms/.test(log) && leaks === 0, `${log.split('\n').filter(Boolean).length} lines${leaks ? `, ${leaks} secret-looking strings` : ''}: ${log.split('\n').filter(Boolean).slice(0, 4).map((l) => l.slice(25, 90)).join(' | ')}`);
        }
        // Devices (host/devices.js): connected with the key, the app was given a token of its own over that
        // connection, keeps it like the key, and lets the key go once the token has been seen to work.
        // The token is kept in tokens.json (by entry), and the key let go leaves 'none' in hosts.json.
        const prof = path.join(ldir, 'client-app-profile');
        const readEntry = () => {
          try {
            const t = fs.readFileSync(path.join(prof, 'hosts.json'), 'utf8'), e = JSON.parse(t).hosts[0] || null;
            let tt = '', d = null;
            try { tt = fs.readFileSync(path.join(prof, 'tokens.json'), 'utf8'); d = e ? (JSON.parse(tt).tokens || {})[e.id] || null : null; } catch {}
            return { text: t + tt, e, d };
          } catch { return { text: '', e: null, d: null }; }
        };
        let got = readEntry();
        for (let i = 0; i < 45 && !(got.e && got.d && got.e.keyEnc === 'none'); i++) { await sleep(1000); got = readEntry(); }
        const devList = devices.list(), secrets = await devices.secrets();
        const dev0 = devList[0], tok = secrets[0] ? secrets[0].secret : '';
        // The same token read back from devices.json by a store of its own (as the next start of the host
        // does), and the app's record of which token it keeps (its hash).
        const again = tok ? (await deviceStore().secrets())[0] : null;
        const fp = tok ? require('crypto').createHash('sha256').update('my-remote token\n' + tok).digest('hex').slice(0, 16) : '';
        check('devices: the app connected with the key is given a token of its own, keeps it encrypted, and lets go of the key once the token works',
          devList.length === 1 && !!got.e && !!got.d && got.d.id === dev0.id && got.d.fp === fp && got.e.keyEnc === 'none' && !!tok && !got.text.includes(tok) && !got.text.includes(cfg.key) && dev0.pc === os.hostname().slice(0, 60) && !!again && again.secret === tok,
          `host lists ${devList.length} device(s)${dev0 ? ` (${JSON.stringify({ pc: dev0.pc === os.hostname().slice(0, 60), osName: dev0.osName, app: dev0.app })})` : ''}; read back from devices.json: ${!!again && again.secret === tok}; app entry ${got.e ? JSON.stringify({ token: !!got.d, sameId: !!(got.d && dev0 && got.d.id === dev0.id), sameToken: !!(got.d && got.d.fp === fp), keyKept: got.e.keyEnc !== 'none' }) : 'none'}; token or key as text in the files: ${!!tok && got.text.includes(tok)}/${got.text.includes(cfg.key)}`);
        await quitGently(child2); // so that what it stored can be read by the next start (see quitGently)
        // The PC's address on this network (home.html "같은 망 주소", mrShell.bootLan): with the host's own relay for its
        // network open (lanrelay.js), the next start connects there, with its token (a topic the relay learns anew).
        let lanPort = 0, lanStats0 = null;
        if (lanSet) {
          const st = await lanSet({ on: true, only: false });
          lanPort = st && st.listening ? st.port : 0;
          await lanReady(hostWin); // the device's topics included
          lanStats0 = lanState().stats;
          try {
            const f = path.join(prof, 'hosts.json'), j = JSON.parse(fs.readFileSync(f, 'utf8'));
            j.hosts[0].lan = '127.0.0.1:' + lanPort;
            fs.writeFileSync(f, JSON.stringify(j, null, 1) + '\n');
          } catch (e) { info('could not give the PC its address on this network: ' + e.message); }
        }

        // Started again, the PC opens with its token: no key anywhere (the loader gets the token from the
        // app), on the token's own topics. The host notes the device and logs where it came from.
        const startList = () => require('child_process').spawn(process.execPath, [args[0], '--loader=' + lloader, '--list', '--open-all', ...args.slice(2)], { env, stdio: 'ignore' });
        const accessSince = (t0, f) => accessLog.read(100).filter((e) => e.t >= t0 && f(e));
        const t3 = Date.now(), from3 = fs.existsSync(diag) ? fs.statSync(diag).size : 0;
        const child3 = startList();
        let seen3 = null;
        for (let i = 0; i < 60 && !seen3; i++) {
          await sleep(1000);
          let log = '';
          try { log = fs.readFileSync(diag, 'utf8').slice(from3); } catch {}
          for (const line of log.split('\n')) { let e = null; try { e = JSON.parse(line); } catch {} if (e && e.client && e.client.shell === true && Object.values(e.client.fps || {}).some((f) => f > 0)) seen3 = e.client; }
        }
        await sleep(1500); // the host notes the device once the connection is up
        const conn3 = accessSince(t3, (e) => e.ev === 'connect' && e.via === 'device' && e.dev === (dev0 && dev0.id));
        const dev3 = dev0 ? devices.get(dev0.id) : null;
        check('devices: started again, the app connects with its token alone, and the host logs the device and where it came from',
          !!seen3 && conn3.length >= 1 && !!dev3 && dev3.n >= 1 && dev3.last >= t3,
          `${seen3 ? 'picture shown' : 'no measurements from the app arrived'}; access log ${JSON.stringify(conn3.map((e) => ({ ev: e.ev, via: e.via, ip: !!e.ip, kind: e.kind })))}; device seen ${dev3 ? dev3.n : '-'} time(s)`);
        if (lanSet) {
          check('same network: a PC of the client app\'s list with an address on this network connects there, with its token', lanPort > 0 && conn3.length >= 1 && conn3.every((e) => e.relay === 'lan'),
            `port ${lanPort}; relays of the connections: ${JSON.stringify(conn3.map((e) => e.relay || 'public'))}; relay counts before ${JSON.stringify(lanStats0)}, after ${JSON.stringify(lanState().stats)}; host routes ${JSON.stringify(await hostWin.webContents.executeJavaScript('[...routes.values()].map((r) => r.kind)'))}`);
          // Its connection ran on this network, so the host told the app its addresses there (lanLearned), kept for the PC.
          let learned = '';
          for (let i = 0; i < 10 && !learned; i++) { try { learned = (JSON.parse(fs.readFileSync(path.join(prof, 'hosts.json'), 'utf8')).hosts[0] || {}).lanAuto || ''; } catch {} if (!learned) await sleep(500); }
          const told = lanState().targets || [];
          check('same network: the host tells the client app its addresses on the network once the connection ran there, and the app keeps them for that PC',
            told.length > 0 && learned.split(', ').length === Math.min(4, told.length) && learned.split(', ').every((a) => told.includes(a)), `told ${told.length}, kept ${learned ? learned.split(', ').length : 0}`);
          await lanSet({ on: false, only: false }); // from here on its address answers nothing: the app falls back to the public relay
          await sleep(1000);
        }

        // Blocked at the host: the session under way ends, and the token no longer gets in (the host says so).
        const t4 = Date.now();
        devices.block(dev0 ? dev0.id : '', true);
        devicesChanged(true);
        let ended = [];
        for (let i = 0; i < 10 && !ended.length; i++) { await sleep(500); ended = accessSince(t4, (e) => e.ev === 'end' && e.via === 'device'); }
        await quitGently(child3);
        const t5 = Date.now();
        const child4 = startList();
        let denied = [];
        for (let i = 0; i < 40 && !denied.length; i++) { await sleep(1000); denied = accessSince(t5, (e) => e.ev === 'denied' && e.why === 'blocked'); }
        check('devices: a device blocked at the host is cut off at once and turned away when it comes again; the key was never needed for it',
          ended.length >= 1 && ended[0].why === '기기 차단' && denied.length >= 1 && accessSince(t5, (e) => e.ev === 'connect').length === 0,
          `session ended: ${ended.length ? ended[0].why : 'no'}; turned away: ${denied.length}; connected anyway: ${accessSince(t5, (e) => e.ev === 'connect').length}`);
        await quitGently(child4);

        // Removed at the host: its topic is not listened to any more, so the app hears nothing (and, with its
        // key let go, has nothing else to try: the person gives the key again to pair anew).
        devices.remove(dev0 ? dev0.id : '');
        devicesChanged(true);
        await sleep(1500);
        const t6 = Date.now();
        const child5 = startList();
        await sleep(20000); // the loader gives up after 15 s
        const heard = accessSince(t6, () => true);
        check('devices: a device removed at the host is not heard any more (no session, no answer)', devices.list().length === 0 && heard.length === 0, `access log since: ${JSON.stringify(heard.map((e) => e.ev))}`);
        await quitGently(child5);

        // A one-time code given to the app's "1회용 코드로 접속" (home.html; the app types it into the loader of a
        // window of its own, not in its list): the host asks, 허용 lets it in, the app shows the picture, no device.
        {
          const hjs = (code) => hostWin.webContents.executeJavaScript(code);
          await hjs('makeOneTimeCode()');
          const code = await hjs('oneTime ? oneTime.code : ""');
          const t7 = Date.now(), from7 = fs.existsSync(diag) ? fs.statSync(diag).size : 0;
          const child6 = require('child_process').spawn(process.execPath, [args[0], '--loader=' + lloader, '--list', `--home-js=mrHome.oneTime(${JSON.stringify(code.replace(/(.{4})(?=.)/g, '$1-'))})`, ...args.slice(2)], { env, stdio: 'ignore' });
          let asked7 = false;
          for (let i = 0; i < 40 && !asked7; i++) { await sleep(1000); asked7 = await hjs('!!(pending && pending.route.kind === "code")'); }
          if (asked7) await hjs(`document.getElementById('askYes').click()`);
          let seen7 = null;
          for (let i = 0; i < 40 && !seen7; i++) {
            await sleep(1000);
            let log = '';
            try { log = fs.readFileSync(diag, 'utf8').slice(from7); } catch {}
            for (const line of log.split('\n')) { let e = null; try { e = JSON.parse(line); } catch {} if (e && e.client && e.client.shell === true && Object.values(e.client.fps || {}).some((f) => f > 0)) seen7 = e.client; }
          }
          const viaCode7 = accessSince(t7, (e) => e.via === 'code').map((e) => e.ev);
          const live7 = await hjs('!!(session && session.route.kind === "code" && session.connectedAt)');
          await hjs('endOneTime("ended")');
          await sleep(1000);
          check('one-time code in the client app ("1회용 코드로 접속"): the host asks, 허용 lets it in, the picture is shown, and no device is made',
            asked7 && !!seen7 && live7 && viaCode7.includes('approved') && devices.list().length === 0,
            `asked: ${asked7}; ${seen7 ? 'picture shown' : 'no measurements from the app arrived'}; live on the code: ${live7}; access log (code): ${viaCode7.join(',')}; devices: ${devices.list().length}`);
          await quitGently(child6);
        }
      }

      // Connections that come back on themselves (host/cycle.js). The client app names the host of its own PC in
      // its hello (--local-host=: a stand-in for that host's running.json), and this host reads the client app's
      // live.json of this PC (a test: client-live.json in its own profile). Three runs of the app on the key:
      //  1. its PC's host is another one (A), and this PC's client app controls a third (B): it connects, and its
      //     own live.json says it controls this host (the case of everyone who runs both faces);
      //  2. its PC's host is B, the PC this PC's client app controls: turned away ('loop');
      //  3. its PC's host is this one: turned away ('self').
      {
        const A = 'SelfTestPCA_' + require('crypto').randomBytes(6).toString('hex'), B = 'SelfTestPCB_' + require('crypto').randomBytes(6).toString('hex');
        const liveHere = path.join(app.getPath('userData'), 'client-live.json'), stand = path.join(dir, 'local-host.json');
        const appLive = path.join(dir, 'client-app-profile', 'live.json');
        fs.writeFileSync(liveHere, JSON.stringify({ pid: process.pid, at: Date.now(), hosts: [B] }));
        const keepFresh = setInterval(() => { try { fs.writeFileSync(liveHere, JSON.stringify({ pid: process.pid, at: Date.now(), hosts: [B] })); } catch {} }, 5000);
        const accessSince = (t0, f) => accessLog.read(100).filter((e) => e.t >= t0 && f(e));
        const runAs = (instance) => {
          fs.writeFileSync(stand, JSON.stringify({ pid: process.pid, instance }));
          return require('child_process').spawn(process.execPath, [...args, '--local-host=' + stand], { env, stdio: 'ignore' });
        };
        try {
          const t1 = Date.now(), from1 = fs.existsSync(diag) ? fs.statSync(diag).size : 0;
          const c1 = runAs(A);
          let seen = null, live = null;
          for (let i = 0; i < 45 && !(seen && live); i++) {
            await sleep(1000);
            let log = '';
            try { log = fs.readFileSync(diag, 'utf8').slice(from1); } catch {}
            for (const line of log.split('\n')) { let e = null; try { e = JSON.parse(line); } catch {} if (e && e.client && e.client.shell === true && Object.values(e.client.fps || {}).some((f) => f > 0)) seen = e.client; }
            try { live = JSON.parse(fs.readFileSync(appLive, 'utf8')); } catch { live = null; }
          }
          const liveOk = !!live && Array.isArray(live.hosts) && live.hosts.length === 1 && live.hosts[0] === cfg.instance && live.pid === c1.pid && Date.now() - live.at < 30000;
          await quitGently(c1);
          // Removed when its windows close (Windows' taskkill closes them); where the end comes as a signal the
          // file may stay, and then counts for nothing: its process is gone (cycle.js).
          let alive1 = false;
          try { process.kill(c1.pid, 0); alive1 = true; } catch (e) { alive1 = !!e && e.code === 'EPERM'; }
          const gone = !fs.existsSync(appLive) || (process.platform !== 'win32' && !alive1);
          check('connections back on themselves: a client app whose PC runs another host connects, and keeps the host it controls in its live.json (gone when it quits)',
            !!seen && liveOk && gone && accessSince(t1, (e) => e.ev === 'denied').length === 0,
            `${seen ? 'picture shown' : 'no measurements from the app arrived'}; live.json while connected: ${live ? JSON.stringify({ hosts: (live.hosts || []).map((h) => (h === cfg.instance ? 'this host' : 'other')), itsPid: live.pid === c1.pid, fresh: Date.now() - live.at < 30000 }) : 'none'}; after quitting: ${gone ? 'removed' : 'still there'}; refusals: ${accessSince(t1, (e) => e.ev === 'denied').length}`);

          const turnedAway = async (instance, why) => {
            const t0 = Date.now();
            const c = runAs(instance);
            let d = [];
            for (let i = 0; i < 40 && !d.length; i++) { await sleep(1000); d = accessSince(t0, (e) => e.ev === 'denied' && e.why === why); }
            await sleep(4000); // a page that tried again would be heard meanwhile
            const said = await hostWin.webContents.executeJavaScript(`cycleN.get(${JSON.stringify(why)}) || 0`);
            const conn = accessSince(t0, (e) => e.ev === 'connect' || e.ev === 'asked').length;
            await quitGently(c);
            return { d: d.length, said, conn };
          };
          const before = await hostWin.webContents.executeJavaScript('({ loop: cycleN.get("loop") || 0, self: cycleN.get("self") || 0 })');
          const loop = await turnedAway(B, 'loop'), self = await turnedAway(cfg.instance, 'self');
          check('connections back on themselves: the client app of the PC this PC\'s client app controls is turned away (loop), and so is one on this very PC (self), once, without asking',
            loop.d === 1 && loop.conn === 0 && loop.said - before.loop === 1 && self.d === 1 && self.conn === 0 && self.said - before.self === 1,
            `loop: logged ${loop.d}, hellos ${loop.said - before.loop}, connected or asked ${loop.conn}; self: logged ${self.d}, hellos ${self.said - before.self}, connected or asked ${self.conn}`);
        } finally {
          clearInterval(keepFresh);
          fs.rmSync(liveHere, { force: true });
        }
      }
    }

    // --caret-check (Windows, a test PC: a window of its own takes the focus): the text caret found for real, in another
    // program, as a host asks programs it does not own: an Electron program started for it, with a text field that has
    // the focus, which it then leaves. Asked a few times as host.js does (a Chromium program tells only from a moment
    // after the first question); whether the program then reports its accessibility support as on (what VS Code takes
    // for a screen reader) is said as INFO. Linux (X11): through ibus, which must run on the test's display (a daemon of
    // its own there); it tells whether a field has the focus, not where.
    if (caretNow && (process.platform === 'win32' || process.platform === 'linux')) {
      const { app } = require('electron');
      const dir = path.join(app.getPath('userData'), 'caret-check');
      fs.mkdirSync(dir, { recursive: true });
      const appJs = path.join(dir, 'main.js'), logf = path.join(dir, 'log.txt');
      fs.writeFileSync(appJs, `const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const note = (o) => fs.appendFileSync(${JSON.stringify(logf)}, JSON.stringify(o) + '\\n');
app.whenReady().then(async () => {
  const w = new BrowserWindow({ width: 560, height: 260, x: 80, y: 80, title: 'caret-check' });
  await w.loadURL('data:text/html,' + encodeURIComponent('<!doctype html><body style="margin:40px"><input id=f style="font-size:20px"><p>plain text</p></body>'));
  w.focus();
  await w.webContents.executeJavaScript('document.getElementById("f").focus(); 1');
  note({ ready: true, bounds: w.getBounds() });
  let left = false;
  setInterval(async () => {
    try {
      const c = fs.readFileSync(${JSON.stringify(logf)}, 'utf8');
      if (!left && c.includes('"leave"')) { left = true; await w.webContents.executeJavaScript('document.getElementById("f").blur(); 1'); note({ left: true }); }
      if (c.includes('"quit"')) { note({ a11y: app.isAccessibilitySupportEnabled() }); app.quit(); }
    } catch {}
  }, 100);
  setTimeout(() => app.quit(), 30000);
});
`);
      fs.writeFileSync(logf, '');
      const lines = () => { try { return fs.readFileSync(logf, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
      const waitFor = async (k, secs) => { for (let i = 0; i < secs * 10; i++) { const x = lines().find((o) => o[k] !== undefined); if (x) return x; await sleep(100); } return null; };
      const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
      const child = require('child_process').spawn(process.execPath, [appJs, '--user-data-dir=' + path.join(dir, 'profile'), ...process.argv.filter((a) => a === '--no-sandbox')], { env, stdio: 'ignore' });
      try {
        const ready = await waitFor('ready', 20);
        const looks = async (want) => { let c = null; for (let i = 0; i < 8; i++) { c = await caretNow(); if (c && c.on === want) return { c, tries: i + 1 }; await sleep(400); } return { c, tries: 8 }; };
        const field = ready ? await looks(true) : null;
        fs.appendFileSync(logf, JSON.stringify({ leave: true }) + '\n');
        await waitFor('left', 5);
        await sleep(300);
        const none = ready ? await looks(false) : null;
        fs.appendFileSync(logf, JSON.stringify({ quit: true }) + '\n');
        const a11y = await waitFor('a11y', 5);
        const b = ready && ready.bounds, f = field && field.c;
        const inside = !!(b && f && f.on && (f.x === undefined ? process.platform === 'linux' : f.x >= b.x && f.x < b.x + b.width && f.y >= b.y && f.y < b.y + b.height));
        check('the text caret of another program is found (an Electron program\'s text field: inside its window, or through ibus on Linux), and none once it left the field', inside && none && none.c && none.c.on === false,
          JSON.stringify({ field, none, window: b }));
        info(`the program asked reports its accessibility support as ${a11y ? a11y.a11y : '?'} afterwards (VS Code takes "true" for a screen reader)`);
      } finally { try { child.kill(); } catch {} }
    }

    // No spell checker, and so no dictionary fetched for it from Google's servers (PRIVACY.md; main.js,
    // session-created). Minutes into the run, Chromium would have put the language's Hunspell dictionary into
    // this throwaway profile (it did before, with or without a text field).
    {
      const { app, session } = require('electron');
      const dicts = (() => { try { return fs.readdirSync(path.join(app.getPath('userData'), 'Dictionaries')).filter((f) => /\.bdic$/i.test(f)); } catch { return []; } })();
      const langs = session.defaultSession.getSpellCheckerLanguages();
      check('no spell-check dictionary is fetched (the engine\'s spell checker has no language in any session)', dicts.length === 0 && langs.length === 0,
        `languages ${JSON.stringify(langs)}; dictionaries in the profile: ${dicts.join(', ') || 'none'}`);
    }
    {
      const now = signIn.look();
      check('an isolated run leaves this PC\'s start at sign-in alone (host/autostart.js; the client apps it starts too)', now === signIn.start, `before: ${signIn.start}; after: ${now}`);
    }
  } catch (e) {
    console.log('[selftest] aborted:', e.message);
    results.push(false);
  }
  const pass = results.every(Boolean);
  console.log(pass ? '[selftest] ALL PASS' : '[selftest] SOME FAILED');
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  app.exit(pass ? 0 : 1);
};
