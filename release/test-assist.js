// The host's side of the Windows assist service (host/assist.js) against a fake service and helper in
// this process: the pipes, the protocol and its version, the check of which session serves a pipe, where
// input goes in each state and how it is encoded, pictures put together from pieces, Ctrl+Alt+Del,
// connecting again after the helper went away, and installing: never during a remote session, and the
// offer at the host's first start. Plain Node, Windows only (named pipes, session ids).
// Nothing is installed (a stand-in runs instead of the elevated winassist.exe), and no input can reach
// this PC: input.setSink is replaced by a recorder before anything starts, so the platform layer never
// sees the sink.
//   node release/test-assist.js
'use strict';
if (process.platform !== 'win32') { console.log('SKIP  test-assist runs on Windows only'); process.exit(0); }
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const input = require('../host/input');
const assist = require('../host/assist');

let failed = 0, passed = 0;
function ok(name, cond, extra) {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  (' + extra + ')' : ''}`);
  if (cond) passed++; else failed++;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(cond, ms) { const t = Date.now(); while (!cond()) { if (Date.now() - t > ms) return false; await sleep(15); } return true; }

// The sink assist.js hands to input.js, recorded here and never passed on.
let sink = 'unset';
input.setSink = (fn) => { sink = fn; };

const T = assist._test, tag = 'mrtest-assist-' + process.pid;
T.control = `\\\\.\\pipe\\${tag}-control`;
T.data = `\\\\.\\pipe\\${tag}-data`;
T.controlSession = 'own'; // the fake service runs in this test's session
T.serviceState = () => 'running';
T.retryMs = 100;

// The fake service: answers 'S' with "ok" and a protocol byte, and `caps` as a fourth byte when set (a
// service of 2026-11-18 on: 'M', every monitor; one from before answers three bytes).
let protocolByte = assist.PROTOCOL, caps = null, caps2 = null, controlConnections = 0, controlAsked = 0;
const controlServer = net.createServer((sock) => {
  controlConnections++;
  sock.on('data', (d) => { if (d[0] === 0x53) { controlAsked++; sock.write(Buffer.from(caps == null ? [0x6f, 0x6b, protocolByte] : [0x6f, 0x6b, protocolByte, caps].concat(caps2 == null ? [] : [caps2]))); } });
  sock.on('error', () => {});
});
// The fake helper: records what the host sends; the test writes states and pictures through it.
let helper = null, helperConnections = 0, received = Buffer.alloc(0), helperEnded = false;
const dataServer = net.createServer((sock) => {
  helper = sock; helperConnections++; helperEnded = false;
  sock.on('data', (d) => { received = Buffer.concat([received, d]); });
  sock.on('end', () => { helperEnded = true; });
  sock.on('close', () => { helperEnded = true; });
  sock.on('error', () => {});
});

const toPage = [];
const pageSend = (m) => toPage.push(m);
const lastState = () => [...toPage].reverse().find((m) => m.t === 'state');
const frames = () => toPage.filter((m) => m.t === 'frame');

(async () => {
  await new Promise((r) => controlServer.listen(T.control, r));
  await new Promise((r) => dataServer.listen(T.data, r));

  // 1. connecting
  assist.start(pageSend);
  ok('connects to the service and then to its helper', await until(() => helper && controlConnections === 1, 4000));
  await sleep(150);
  ok('a service of before 2026-11-18 (three bytes) is not asked for every monitor (its helper would end on it)', received.length === 0, `${received.length} bytes`);

  // 2. the lock screen: input to the helper
  helper.write(Buffer.from([0x53, 1 | 2 | 4]));
  ok('the lock screen is reported to the page', await until(() => { const s = lastState(); return s && s.secure && s.locked && s.input; }, 2000));
  ok('on the lock screen input goes to the helper (a sink is set)', typeof sink === 'function');
  received = Buffer.alloc(0);
  sink([{ key: { vk: 0, scan: 0x1e, flags: 0x8 } }, { mouse: { flags: 0x8001 | 0x4000, dx: 1000, dy: 64000, data: 0 } }, { mouse: { flags: 0x800, dx: 0, dy: 0, data: -120 } }, { key: { vk: 0, scan: 0x1e, flags: 0x8 | 0x2 } }]);
  await until(() => received.length >= 9 + 17 + 17 + 9, 2000);
  const r = received;
  const encoded = r.length === 52 && r[0] === 0x4b && r.readUInt16LE(1) === 0 && r.readUInt16LE(3) === 0x1e && r.readUInt32LE(5) === 0x8 &&
    r[9] === 0x4d && r.readUInt32LE(10) === (0x8001 | 0x4000) && r.readInt32LE(14) === 1000 && r.readInt32LE(18) === 64000 && r.readInt32LE(22) === 0 &&
    r[26] === 0x4d && r.readUInt32LE(27) === 0x800 && r.readInt32LE(39) === -120 &&
    r[43] === 0x4b && r.readUInt16LE(46) === 0x1e && r.readUInt32LE(48) === 0xa;
  ok('keys and mouse go as SendInput records, in order (a wheel turn keeps its sign)', encoded, `${r.length} bytes`);

  // 3. pictures: put together from pieces, an unchanged one not passed on again
  const w = 4, h = 2, px = Buffer.alloc(w * h * 4);
  for (let i = 0; i < px.length; i++) px[i] = (i * 7) & 0xff;
  const head = Buffer.alloc(9); head[0] = 0x46; head.writeUInt16LE(w, 1); head.writeUInt16LE(h, 3); head.writeUInt32LE(px.length, 5);
  const whole = Buffer.concat([head, px]);
  helper.write(whole.subarray(0, 5)); await sleep(30); helper.write(whole.subarray(5, 20)); await sleep(30); helper.write(whole.subarray(20));
  ok('a picture sent in pieces reaches the page whole', await until(() => frames().length === 1, 2000) && Buffer.from(frames()[0].data).equals(px) && frames()[0].w === w && frames()[0].h === h);
  helper.write(whole); await sleep(150);
  ok('the same picture again (the helper repeats it once a second) is not passed on', frames().length === 1);
  const px2 = Buffer.from(px); px2[0] ^= 0xff;
  helper.write(Buffer.concat([head, px2]));
  ok('a changed picture is', await until(() => frames().length === 2, 2000));

  // 4. Ctrl+Alt+Del
  received = Buffer.alloc(0);
  assist.sas();
  ok('Ctrl+Alt+Del is sent on the lock screen', await until(() => received.length === 1 && received[0] === 0x41, 1500));

  // 5. a UAC prompt: shown, never answered
  helper.write(Buffer.from([0x53, 1]));
  ok('another secure desktop (UAC) is reported as view only', await until(() => { const s = lastState(); return s && s.secure && !s.locked && !s.input; }, 2000));
  received = Buffer.alloc(0);
  if (typeof sink === 'function') sink([{ key: { vk: 0, scan: 0x1c, flags: 0x8 } }]);
  assist.sas();
  await sleep(200);
  ok('on it, input and Ctrl+Alt+Del go nowhere', typeof sink === 'function' && received.length === 0);

  // 6. the ordinary desktop: SendInput as always, and the helper's pictures are not its business
  helper.write(Buffer.from([0x53, 0]));
  ok('the ordinary desktop gives input back to SendInput', await until(() => sink === null, 2000));
  const before = frames().length;
  helper.write(Buffer.concat([head, px])); await sleep(150);
  ok('pictures that arrive then are not shown', frames().length === before);

  // 7. the helper goes away (a sign-out, a user switch): connected again
  helper.destroy();
  ok('when the helper goes away, the page is told the desktop is back', await until(() => { const s = lastState(); return s && !s.secure; }, 2000));
  ok('and the host connects again by itself', await until(() => helperConnections === 2, 5000));

  // 8. a service of another protocol version is not used
  assist.stop();
  await until(() => helperEnded, 2000);
  protocolByte = assist.PROTOCOL + 1;
  const conns = helperConnections;
  assist.start(pageSend);
  await sleep(900);
  ok('a service that speaks another protocol version is not used', helperConnections === conns);
  assist.stop();
  protocolByte = assist.PROTOCOL;

  // 9. a control pipe served from another session (someone else's pipe of that name) is refused
  T.controlSession = 999999;
  const c2 = controlConnections, asked = controlAsked;
  assist.start(pageSend);
  await sleep(900);
  ok('a control pipe whose server runs in another session is refused before anything is sent',
    controlConnections > c2 && controlAsked === asked && helperConnections === conns, `${controlConnections - c2} tries, ${controlAsked - asked} requests`);
  assist.stop();
  T.controlSession = 'own';

  // 10. stopping lets go of the helper
  assist.start(pageSend);
  await until(() => helperConnections === conns + 1, 4000);
  assist.stop();
  ok('stopping closes the connection to the helper', await until(() => helperEnded, 2000) && sink === null);

  // 10b. a service that can send every monitor: asked at once ('V'), and its pictures ('R') carry their place
  caps = 0x4d;
  received = Buffer.alloc(0);
  const c3 = helperConnections;
  assist.start(pageSend);
  ok('a service that can send every monitor is asked to at once, before anything else is sent',
    await until(() => helperConnections === c3 + 1 && received.length >= 1, 4000) && received[0] === 0x56 && received.length === 1, `${received.length} bytes, first ${received[0]}`);
  helper.write(Buffer.from([0x53, 1 | 2 | 4]));
  await until(() => { const s = lastState(); return s && s.secure && s.locked; }, 2000);
  const rf = (x, y, pw, ph, p) => { const hd = Buffer.alloc(17); hd[0] = 0x52; hd.writeInt32LE(x, 1); hd.writeInt32LE(y, 5); hd.writeUInt16LE(pw, 9); hd.writeUInt16LE(ph, 11); hd.writeUInt32LE(p.length, 13); return Buffer.concat([hd, p]); };
  const n0 = frames().length;
  const two = Buffer.concat([rf(0, 0, w, h, px), rf(-1920, -200, w, h, px)]); // two monitors showing the same pixels
  helper.write(two.subarray(0, 10)); await sleep(30); helper.write(two.subarray(10));
  const f2 = () => frames().slice(n0);
  ok('each monitor\'s picture reaches the page with its place, also the same pixels at another place',
    await until(() => f2().length === 2, 2000) && f2()[0].x === 0 && f2()[0].y === 0 && f2()[1].x === -1920 && f2()[1].y === -200 && f2()[1].w === w && Buffer.from(f2()[1].data).equals(px),
    JSON.stringify(f2().map((f) => [f.x, f.y, f.w, f.h])));
  helper.write(rf(-1920, -200, w, h, px)); await sleep(150);
  ok('an unchanged picture of a monitor is not passed on again; a changed one is', f2().length === 2 && (helper.write(rf(-1920, -200, w, h, px2)), await until(() => f2().length === 3, 2000)));
  assist.stop();
  await until(() => helperEnded, 2000);
  caps = null;

  // 10c. A new connection's first word goes to the page also when it is the ordinary desktop (the state a
  // connection starts from): the page may still have what the connection before said last - here the lock
  // screen of 10b, as when a session ended on the lock screen and the PC was unlocked at the PC before the next.
  const c4 = helperConnections, said = toPage.filter((m) => m.t === 'state').length;
  assist.start(pageSend);
  await until(() => helperConnections === c4 + 1, 4000);
  helper.write(Buffer.from([0x53, 0]));
  ok('a new connection tells the page how the screen is, also when that is the ordinary desktop',
    await until(() => toPage.filter((m) => m.t === 'state').length > said, 2000) && !lastState().secure, JSON.stringify(lastState()));
  assist.stop();
  await until(() => helperEnded, 2000);

  // 10d. a service that is installed but not up yet when the session begins (the PC was just turned on): connected to
  // as soon as it runs, the page told meanwhile; one that is not installed is not asked for at all.
  {
    let st = 'other', looks = 0;
    T.serviceState = () => { looks++; return st; };
    const c5 = helperConnections, from = toPage.length;
    assist.start(pageSend);
    const told = await until(() => toPage.slice(from).some((m) => m.t === 'trouble' && m.why === 'service'), 2000);
    st = 'running';
    ok('a service that comes up after the session began is connected to, and the page heard why not until then',
      told && await until(() => helperConnections === c5 + 1, 4000) && await until(() => toPage.slice(from).some((m) => m.t === 'trouble' && m.why === ''), 2000), JSON.stringify(toPage.slice(from).filter((m) => m.t === 'trouble')));
    assist.stop();
    await until(() => helperEnded, 2000);
    st = 'none'; looks = 0;
    const from2 = toPage.length;
    assist.start(pageSend);
    await sleep(700);
    ok('a PC without the service: looked for once, nothing said', looks === 1 && toPage.length === from2 && helperConnections === c5 + 1, `${looks} looks`);
    assist.stop();
    T.serviceState = () => 'running';
  }

  // 11. installing and removing: never during a remote session (Windows' consent prompt cannot be answered
  // from the client); the offer at the host's first start asks once, and only where the service is not
  // there yet. Nothing runs elevated here: T.elevate stands in for winassist.exe.
  {
    const calls = [];
    T.elevate = (verb) => { calls.push(verb); return 0; };
    const mark = path.join(os.tmpdir(), tag + '-offered.json');
    fs.rmSync(mark, { force: true });
    const r1 = await assist.install({ remote: true }), r2 = await assist.uninstall({ remote: true });
    ok('installing or removing is refused during a remote session, before anything runs elevated', r1.why === 'remote' && r2.why === 'remote' && calls.length === 0, JSON.stringify(calls));
    const asked = [], notes = [];
    const offer = (answer, remote) => assist.offer({ mark, remote: () => !!remote, ask: async () => { asked.push(answer); return answer; }, notify: (m) => notes.push(m.busy ? 'busy' : m.result && m.result.ok ? 'done' : 'not done') });
    T.serviceState = () => 'none';
    const a = await offer(false); // "later"
    const b = await offer(true); // asked before: not again
    fs.rmSync(mark, { force: true });
    const c = await offer(true, true); // a remote session is on: not asked
    const d = await offer(true); // yes: installed at once
    fs.rmSync(mark, { force: true });
    T.serviceState = () => 'running';
    const e = await offer(true); // the service is there already
    ok('the first start offers the lock screen support once and installs it on yes; not during a remote session, not when it is there',
      a === 'later' && b === 'asked before' && c === 'remote session' && d === 'installed' && e === 'installed already' && asked.join() === 'false,true' && calls.join() === 'install' && notes.join() === 'busy,done',
      JSON.stringify({ a, b, c, d, e, asked, calls, notes }));
    fs.rmSync(mark, { force: true });
    T.elevate = null;
    // From a package just downloaded (its files carry the download's mark, under which Windows starts nothing it does
    // not know without a word: 2026-12-24) the program the person let run asks for the rights, not winassist.exe.
    const before = assist.howElevated('install', true);
    assist.setProgram('C:\\Pangmote\\Pangmote.exe', ['--host']);
    const fresh = assist.howElevated('install', true), plain = assist.howElevated('uninstall', false);
    ok('from a downloaded package the program itself asks for administrator rights; started that way it runs its own winassist.exe and nothing else',
      before.file === assist.BUNDLED && fresh.file === 'C:\\Pangmote\\Pangmote.exe' && fresh.args.join(' ') === '--host --assist=install' && plain.file === assist.BUNDLED && plain.args.join(' ') === 'uninstall' &&
      assist.errand(['--host']) === null && assist.errand(['--host', '--assist=status']) === 2 && assist.errand(['--assist=C:\\x.exe']) === 2, JSON.stringify({ before, fresh, plain }));
  }

  // 12. administrator windows (host/adminchan.js; the helper itself: release/test-admin.js): what the client's app and the
  // helper say to each other is passed on as it is, only to a service that knows it ('I', the fifth byte), and which apps
  // may is a list only an administrator writes: never during a remote session, and not while such a channel is up.
  {
    const chan = require('../host/adminchan'), key = chan.newKey().pub, key2 = chan.newKey().pub;
    const adm = () => toPage.filter((m) => m.t === 'admin');
    caps = 0x4d; // the service of before: four bytes
    let c0 = helperConnections, from = toPage.length;
    assist.start(pageSend);
    await until(() => helperConnections === c0 + 1, 3000);
    await sleep(150);
    received = Buffer.alloc(0);
    assist.admin('H', Buffer.from('abc'));
    await sleep(150);
    ok('administrator windows: a service from before is sent nothing of it', received.length === 0 && !toPage.slice(from).some((m) => m.t === 'admin') && !assist.adminUp(), `${received.length} bytes`);
    assist.stop();
    await until(() => helperEnded, 2000);
    caps2 = 0x49;
    c0 = helperConnections; from = toPage.length;
    assist.start(pageSend);
    await until(() => helperConnections === c0 + 1 && toPage.slice(from).some((m) => m.t === 'admin' && m.k === 'on'), 3000);
    await sleep(150);
    received = Buffer.alloc(0);
    const hello = Buffer.alloc(134, 7), sealed = Buffer.alloc(3000, 9);
    assist.admin('H', hello); assist.admin('E', sealed); assist.admin('Z', hello); assist.admin('E', Buffer.alloc(4001)); assist.admin('E', 'text');
    await until(() => received.length >= 3 + 134 + 3 + 3000, 2000);
    await sleep(100);
    ok('administrator windows: a hello and sealed messages reach the helper whole, nothing else does',
      received.equals(Buffer.concat([Buffer.from([0x48, 134, 0]), hello, Buffer.from([0x45, 3000 & 255, 3000 >> 8]), sealed])), `${received.length} bytes`);
    const answer = Buffer.alloc(135, 3); answer[4] = 0;
    const msg = (k, b) => Buffer.concat([Buffer.from([k.charCodeAt(0), b.length & 255, b.length >> 8]), b]);
    const n0 = adm().length, whole = Buffer.concat([msg('h', answer), msg('e', Buffer.from('one')), Buffer.from([0x53, 0]), msg('e', Buffer.from('two'))]);
    helper.write(whole.subarray(0, 2)); await sleep(30); helper.write(whole.subarray(2, 140)); await sleep(30); helper.write(whole.subarray(140));
    await until(() => adm().length === n0 + 3, 2000);
    const up = assist.adminUp();
    ok('administrator windows: the helper\'s answer and sealed messages reach the page whole and in order, between its other messages',
      adm().slice(n0).map((m) => m.k + ':' + (m.k === 'h' ? Buffer.from(m.b, 'base64').equals(answer) : Buffer.from(m.b, 'base64').toString())).join() === 'h:true,e:one,e:two' && up, JSON.stringify(adm().slice(n0).map((m) => m.k)));
    helper.write(msg('x', Buffer.alloc(0)));
    await until(() => !assist.adminUp(), 2000);
    ok('administrator windows: the channel\'s end is told', !assist.adminUp() && adm().at(-1).k === 'x');
    const calls = [];
    T.elevate = (verb, apps) => { calls.push([verb, apps]); return verb === 'trust' && calls.length > 2 ? 6 : 0; };
    const r1 = await assist.trust({ remote: true, apps: [] });
    const r2 = await assist.trust({ apps: [{ admin: key, name: '집 노트북\n' + key2 }, { admin: 'nonsense', name: 'x' }, { name: 'no key' }] });
    const r3 = await assist.install({ apps: [{ admin: key, name: 'A' }] });
    const r4 = await assist.trust({ apps: [] }); // winassist.exe says a channel is up
    const lines = calls.map(([v, a]) => [v, Buffer.from(a, 'base64url').toString('utf8').split('\n')]);
    const sid = lines[0][1][0], mine = require('child_process').spawnSync(path.join(process.env.SystemRoot, 'System32', 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'], { encoding: 'latin1' }).stdout.split('"')[3];
    ok('administrator windows: the list is written with administrator rights only, never during a remote session: this account, then a line for each key that is one, a name never a line of its own',
      r1.why === 'remote' && r2.ok && r3.ok && r4.why === 'live' && lines.length === 3 && sid === mine && lines[0][0] === 'trust' && lines[0][1].length === 3 && lines[0][1][1] === `${key} 집 노트북 ${key2}`.slice(0, 87 + 1 + 40) && lines[1][0] === 'install' && lines[1][1][1] === key + ' A',
      JSON.stringify({ why: [r1.why, r4.why], verbs: lines.map((l) => l[0]), sid: sid === mine }));
    // The list as winassist.exe writes it: this account's lines only.
    T.list = `pangmote-trusted 1\nhost ${key2}\n${sid} ${key} A\nS-1-5-21-1-2-3-1001 ${key2} B\n`;
    const read = assist.trusted();
    ok('administrator windows: the list is read back, this account\'s part only', read.host === key2 && read.apps.join() === key, JSON.stringify(read.apps.length));
    T.list = null;
    // 30 devices with the longest names still fit on Windows' command line, also through the downloaded program.
    T.elevate = null;
    let args = null;
    T.run = (a) => { args = a; return 0; };
    await assist.trust({ apps: Array.from({ length: 30 }, () => ({ admin: key, name: '가'.repeat(60) })) });
    T.run = null;
    const long = args.join(' ').length, ps = Buffer.from(args.at(-1), 'base64').toString('utf16le');
    ok('administrator windows: thirty devices with long names fit on the command line', long < 32000 && (ps.match(/ trust /g) || ps.match(/trust /g) || []).length === 1, `${long} characters`);
    ok('administrator windows: started again with administrator rights the program takes only the three errands, a list only in its own form',
      assist.errand(['--assist=trust']) === 2 && assist.errand(['--assist=uninstall:abc']) === 2 && assist.errand(['--assist=trust:a b']) === 2 && assist.errand(['--assist=status:abc']) === 2);
    assist.stop();
    caps = caps2 = null;
  }

  // 13. the service manager is read (this PC's state is whatever it is: only that it answers)
  const fake = T.serviceState;
  T.serviceState = null;
  const st = assist.status();
  T.serviceState = fake;
  ok('status answers from the service manager', st.supported === true && typeof st.state === 'string' && st.bundled === true, JSON.stringify(st));

  controlServer.close(); dataServer.close();
  console.log(failed ? `\n${failed} FAILED, ${passed} passed` : `\nALL PASS (${passed})`);
  setTimeout(() => process.exit(failed ? 1 : 0), 600); // let a pending wait on a worker thread end
})().catch((e) => { console.log('FAIL  ' + (e && e.stack || e)); process.exit(1); });
