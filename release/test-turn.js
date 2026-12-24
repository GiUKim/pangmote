'use strict';
// The way around for two PCs that cannot reach each other directly, the server's side, on 127.0.0.1: who gets a name and
// password (relay/turn.py), how much traffic the TURN server may use (relay/turn-guard.sh, with a made-up counter and
// systemctl), and, where coturn is installed (CI), the TURN server itself with this repository's settings
// (relay/turnserver.conf): two clients reach each other through it and nothing else.
//
//   node release/test-turn.js        needs Python 3; the guard's part sh, the last part coturn (skipped without)
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { check: tryTurn, Client } = require('../relay/turncheck');

const DIR = path.join(__dirname, '..', 'relay');
const PY = ['python3', 'python'].find((p) => { const r = spawnSync(p, ['-c', 'import sys; print(sys.version_info[0])'], { encoding: 'utf8' }); return r.status === 0 && r.stdout.trim() === '3'; });
let failed = 0, count = 0;
const check = (name, ok, more) => { count++; if (!ok) failed++; console.log(`[turn] ${ok ? 'PASS' : 'FAIL'} ${name}${ok || more === undefined ? '' : ' -- ' + (typeof more === 'string' ? more : JSON.stringify(more))}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => r(port)); }); });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pangmote-turn-'));
const kids = [];
const SECRET = crypto.randomBytes(32).toString('hex');

function ask(port, { path: p = '/turn', method = 'GET', ip = '' } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: p, method, agent: false, headers: ip ? { 'X-Forwarded-For': ip } : {} }, (res) => {
      let t = ''; res.on('data', (d) => { t += d; }); res.on('end', () => { let j = null; try { j = JSON.parse(t); } catch {} resolve({ status: res.statusCode, head: res.headers, j }); });
    });
    req.on('error', reject); req.end();
  });
}
async function service(env) {
  const port = await freePort();
  const p = spawn(PY, ['-I', '-B', path.join(DIR, 'turn.py')], { env: { ...process.env, TURN_PORT: String(port), TURN_SECRET_FILE: path.join(tmp, 'secret'), TURN_STATE: path.join(tmp, 'state'), ...env }, stdio: ['ignore', 'pipe', 'inherit'] });
  kids.push(p);
  await new Promise((r, no) => { p.stdout.once('data', r); p.once('exit', () => no(new Error('turn.py ended'))); });
  return { port, stop: () => p.kill() };
}
const word = (w) => fs.writeFileSync(path.join(tmp, 'state'), w + '\n');

async function names() {
  fs.writeFileSync(path.join(tmp, 'secret'), SECRET + '\n');
  const s = await service({ TURN_URLS: 'turn:a.example:3478?transport=udp, turn:a.example:80?transport=tcp' });
  check('before the guard has said anything, nothing is handed out', (await ask(s.port)).j.why === 'down');
  word('open');
  const a = await ask(s.port, { ip: '203.0.113.1' }), e = a.j.ice && a.j.ice[0];
  check('a name and password for both addresses, for half an hour', a.status === 200 && a.j.ok && e.urls.length === 2 && e.urls[1] === 'turn:a.example:80?transport=tcp' && Math.abs(Number(e.username.split(':')[0]) - Date.now() / 1000 - 1800) < 5, a.j);
  check('... the password is what coturn computes from the shared secret (HMAC-SHA1)', e.credential === crypto.createHmac('sha1', SECRET).update(e.username).digest('base64'));
  check('... readable by Pangmote\'s pages, kept by nobody', a.head['access-control-allow-origin'] === '*' && a.head['cache-control'] === 'no-store');
  check('another name each time', (await ask(s.port, { ip: '203.0.113.1' })).j.ice[0].username !== e.username);
  const other = [await ask(s.port, { path: '/' }), await ask(s.port, { path: '/turn/x' }), await ask(s.port, { method: 'POST' }), await ask(s.port, { method: 'OPTIONS' })].map((x) => x.status);
  check('only GET /turn', JSON.stringify(other) === '[404,404,405,200]', other);
  let ok = 0;
  for (let i = 0; i < 40; i++) if ((await ask(s.port, { ip: '203.0.113.2' })).j.ok) ok++;
  check('30 an hour from one address, and others are not affected', ok === 30 && (await ask(s.port, { ip: '203.0.113.2' })).j.why === 'limit' && (await ask(s.port, { ip: '203.0.113.3' })).j.ok, ok);
  ok = 0;
  for (let i = 0; i < 40; i++) if ((await ask(s.port, { ip: `2001:db8:1:2::${(i + 1).toString(16)}` })).j.ok) ok++;
  check('one household\'s IPv6 addresses count together, another household\'s do not', ok === 30 && (await ask(s.port, { ip: '2001:db8:1:3::1' })).j.ok, ok);
  const why = [];
  for (const w of ['month', 'day', 'down', 'nonsense']) { word(w); why.push((await ask(s.port, { ip: '203.0.113.4' })).j.why); }
  check('closed by the guard: nothing is handed out, with the reason', why.join() === 'month,day,down,down', why);
  word('open');
  const old = new Date(Date.now() - 3600e3);
  fs.utimesSync(path.join(tmp, 'state'), old, old);
  check('a guard that no longer runs counts as closed', (await ask(s.port, { ip: '203.0.113.4' })).j.why === 'down');
  word('open');
  const slow = net.connect(s.port, '127.0.0.1'); slow.on('error', () => {}); slow.write('GET /turn');
  check('a client that says nothing does not hold the others up', (await ask(s.port, { ip: '203.0.113.5' })).j.ok);
  slow.destroy(); s.stop();
  const day = await service({ TURN_HOUR: '0.4' });
  ok = 0;
  for (let i = 0; i < 170; i++) { if ((await ask(day.port, { ip: '203.0.113.6' })).j.ok) ok++; if (i % 25 === 24) await sleep(410); }
  check('150 a day from one address', ok === 150, ok);
  day.stop();
}

function guard() {
  const sh = spawnSync('sh', ['-c', 'echo yes'], { encoding: 'utf8' });
  if (process.platform === 'win32' || sh.stdout !== 'yes\n') { console.log('[turn] INFO the traffic guard: skipped here (Linux only)'); return; }
  const G = path.join(tmp, 'guard'), MB = 1048576;
  fs.mkdirSync(G);
  const ctl = path.join(G, 'systemctl'), calls = path.join(G, 'calls'), active = path.join(G, 'active');
  fs.writeFileSync(ctl, `#!/bin/sh\ncase "$*" in *is-active*) [ -f ${active} ];; "stop coturn") echo stop >> ${calls}; rm -f ${active};; "start coturn") echo start >> ${calls}; : > ${active};; esac\n`, { mode: 0o755 });
  fs.writeFileSync(active, ''); fs.writeFileSync(calls, '');
  const run = (sentMb, day) => {
    fs.writeFileSync(path.join(G, 'tx'), String(Math.round(sentMb * MB)) + '\n');
    const r = spawnSync('sh', [path.join(DIR, 'turn-guard.sh')], { encoding: 'utf8', env: { ...process.env, DEV: 'x', COUNTER: path.join(G, 'tx'), DIR: path.join(G, 'lib'), RUN: path.join(G, 'run'), SYSTEMCTL: ctl, MONTH_MB: '1000', DAY_MB: '300', DAY: day, MONTH: day.slice(0, 7) } });
    if (r.status !== 0) return `exit ${r.status} ${r.stderr}`;
    return fs.readFileSync(path.join(G, 'run', 'state'), 'utf8').trim();
  };
  const did = () => fs.readFileSync(calls, 'utf8').trim().split('\n').filter(Boolean).join();
  const a = [run(5000, '2026-12-01'), run(5200, '2026-12-01')];
  check('the guard: what the server sent before it was there does not count; open below the day\'s share', a.join() === 'open,open' && did() === '', a);
  const b = [run(5310, '2026-12-01'), run(5311, '2026-12-01')];
  check('... the day\'s share used up: stopped, once, and said so', b.join() === 'day,day' && did() === 'stop', { b, did: did() });
  const c = run(5312, '2026-12-02');
  check('... started again the next day', c === 'open' && did() === 'stop,start', { c, did: did() });
  const d = [run(100, '2026-12-02'), run(390, '2026-12-03'), run(680, '2026-12-04'), run(790, '2026-12-05')];
  check('... a restarted server\'s counter begins at 0, and the month adds up', d.join() === 'open,open,open,month' && did() === 'stop,start,stop', { d, usage: fs.readFileSync(path.join(G, 'lib', 'usage'), 'utf8') });
  const e = run(791, '2027-01-01');
  check('... open again in the next month', e === 'open' && did() === 'stop,start,stop,start', e);
  fs.rmSync(active);
  const f = run(792, '2027-01-01');
  check('... stopped by a person: said to be down, not started', f === 'down' && did() === 'stop,start,stop,start', f);
}

async function server() {
  const has = process.platform !== 'win32' && spawnSync('sh', ['-c', 'command -v turnserver'], { encoding: 'utf8' }).stdout.trim();
  const ip = Object.values(os.networkInterfaces()).flat().filter((a) => a.family === 'IPv4' && !a.internal).map((a) => a.address)[0];
  if (!has || !ip) { console.log('[turn] INFO the TURN server itself: skipped (coturn is not installed here)'); return; }
  const [p1, p2] = [await freePort(), await freePort()], conf = path.join(tmp, 'turnserver.conf');
  fs.writeFileSync(conf, fs.readFileSync(path.join(DIR, 'turnserver.conf'), 'utf8').replaceAll('@IP@:80', `${ip}:${p2}`).replaceAll('@IP@', ip).replace('listening-port=3478', `listening-port=${p1}`) + `static-auth-secret=${SECRET}\npidfile=${path.join(tmp, 'pid')}\n`);
  const p = spawn('turnserver', ['-c', conf], { stdio: 'ignore', cwd: tmp });
  kids.push(p);
  await sleep(1500);
  const cred = (end, id = crypto.randomBytes(4).toString('hex')) => { const u = `${Math.floor(Date.now() / 1000) + end}:${id}`; return [u, crypto.createHmac('sha1', SECRET).update(u).digest('base64')]; };
  const udp = `turn:${ip}:${p1}?transport=udp`, tcp = `turn:${ip}:${p2}?transport=tcp`;
  const both = [await tryTurn(udp, ...cred(600)), await tryTurn(tcp, ...cred(600))];
  check('two clients reach each other through it, over UDP and over TCP on the second port, and no address outside', !both.flat().length && p.exitCode === null, both);
  const c = new Client(tcp, ...cred(600)); await c.open(); await c.allocate();
  const to = {};
  for (const a of ['127.0.0.1', [10, 0, 0, 1].join('.'), '192.0.2.1', '169.254.169.254', '224.0.0.1', '0.0.0.0']) to[a] = await c.permit(a, 53);
  check('... nor this machine\'s own programs, private networks or a cloud\'s metadata address', Object.values(to).every((x) => x === 403), to);
  c.close();
  const no = async (...k) => { const x = new Client(udp, ...k); x.timeout = 3000; await x.open(); try { await x.allocate(); return 'let in'; } catch (e) { return e.code || e.message; } finally { x.close(); } };
  const refused = [await no(cred(600)[0], 'x'.repeat(28)), await no(...cred(-5))];
  check('... a wrong password and a name that has ended are refused', refused.join() === '401,401', refused);
}

(async () => {
  if (!PY) { console.log('[turn] INFO skipped: no Python 3 here'); return; }
  try { await names(); guard(); await server(); } catch (e) { check('ran through', false, e.stack); }
  for (const p of kids) p.kill();
  await sleep(200);
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(failed ? `[turn] ${failed} of ${count} FAILED` : `[turn] ALL PASS (${count})`);
  process.exit(failed ? 1 : 0);
})();
