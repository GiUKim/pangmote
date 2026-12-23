'use strict';
// How much a relay set up like relay.pangmote.com carries: a copy of ntfy and Caddy with this folder's own
// server.yml and Caddyfile on this machine (loopback only), held to the size of the real server, with made-up hosts
// waiting on it and made-up clients connecting. Never against the real relay: this starts its own and talks to that.
//
//   node relay/loadtest.js --bin=<folder with ntfy and caddy> --hosts=2000 --rate=5 [--seconds=15] [--port=9000]
//                          [--config=<folder with another server.yml and Caddyfile>]
//                          [--memory=300M] [--swap=0] [--cpu=33%] [--caddy-env=A=1,B=2] [--ntfy-env=...]
//
// Linux with systemd (systemd-run --user --scope holds the two programs to --memory and --cpu). A host is what the
// app's is to the relay: one HTTP/2 connection with one subscription on two topics, open all the time. A client
// connecting is six sealed messages (ver, app, hello, offer, answer, one more), and for one in five the page as an
// attachment of 100 KB, each client from an address of its own. Prints one line of JSON.
const http2 = require('http2');
const tls = require('tls');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFileSync } = require('child_process');

const arg = (name, def) => { const a = process.argv.find((x) => x.startsWith(`--${name}=`)); return a ? a.slice(name.length + 3) : def; };
const BIN = path.resolve(arg('bin', '.'));
const HOSTS = Number(arg('hosts', 2000)), RATE = Number(arg('rate', 5)), SECONDS = Number(arg('seconds', 15));
const PORT = Number(arg('port', 9000)), MEMORY = arg('memory', '300M'), CPU = arg('cpu', '33%'), SWAP = arg('swap', '0');
const CADDY_ENV = arg('caddy-env', '').split(',').filter(Boolean), NTFY_ENV = arg('ntfy-env', '').split(',').filter(Boolean);
const CONFIG = path.resolve(arg('config', __dirname));
const NAME = 'relay.pangmote.com';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const topic = () => 'mr' + crypto.randomBytes(16).toString('hex');
const pct = (a, p) => (a.length ? Math.round([...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * p))]) : null);

// ---- the copy of the relay ----
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relayload-'));
function writeConfig() {
  const yml = fs.readFileSync(path.join(CONFIG, 'server.yml'), 'utf8')
    .replace('127.0.0.1:2586', `127.0.0.1:${PORT + 1}`).replaceAll('/var/cache/ntfy', dir);
  fs.writeFileSync(path.join(dir, 'server.yml'), yml);
  fs.mkdirSync(path.join(dir, 'attachments'), { recursive: true });
  const caddy = fs.readFileSync(path.join(CONFIG, 'Caddyfile'), 'utf8').replace(/\r/g, '')
    .replace(/^\{\n/, `{\n\tadmin off\n\tauto_https disable_redirects\n\tskip_install_trust\n\thttps_port ${PORT}\n`)
    .replace(`${NAME} {\n`, `${NAME} {\n\tbind 127.0.0.1\n\ttls internal\n`)
    .replace('127.0.0.1:2586', `127.0.0.1:${PORT + 1}`);
  if (!caddy.includes('tls internal') || !caddy.includes(`127.0.0.1:${PORT + 1}`) || !yml.includes(`:${PORT + 1}`)) throw new Error('the relay\'s files no longer look as this script expects');
  fs.writeFileSync(path.join(dir, 'Caddyfile'), caddy);
}
const unit = `relayload-${PORT}-${process.pid}.scope`;
let relay;
function startRelay() {
  // The open-file limits are those of the two services on the real server.
  const run = `(ulimit -n 10000; exec env ${NTFY_ENV.join(' ')} "${BIN}/ntfy" serve --config "${dir}/server.yml") & (ulimit -n 1048576; exec env ${CADDY_ENV.join(' ')} "${BIN}/caddy" run --adapter caddyfile --config "${dir}/Caddyfile") & wait`;
  relay = spawn('systemd-run', ['--user', '--scope', '-q', `--unit=${unit}`, '-p', `MemoryMax=${MEMORY}`, '-p', `MemorySwapMax=${SWAP}`, '-p', `CPUQuota=${CPU}`, 'bash', '-c', run],
    { env: { ...process.env, XDG_DATA_HOME: dir, XDG_CONFIG_HOME: dir }, stdio: ['ignore', fs.openSync(path.join(dir, 'log.txt'), 'a'), fs.openSync(path.join(dir, 'log.txt'), 'a')] });
}
function stopRelay() {
  try { execFileSync('systemctl', ['--user', 'stop', unit], { stdio: 'ignore' }); } catch (e) { /* gone already */ }
  fs.rmSync(dir, { recursive: true, force: true });
}
const scope = (prop) => { try { return execFileSync('systemctl', ['--user', 'show', unit, '-p', prop, '--value']).toString().trim(); } catch (e) { return ''; } };
function rss() { // MB of the two programs
  const out = {};
  try {
    const pids = fs.readFileSync(`/sys/fs/cgroup${scope('ControlGroup')}/cgroup.procs`, 'utf8').trim().split('\n');
    for (const p of pids) {
      const s = fs.readFileSync(`/proc/${p}/status`, 'utf8');
      const n = /Name:\s+(\S+)/.exec(s)[1], kb = /VmRSS:\s+(\d+)/.exec(s);
      if (n !== 'bash' && kb) out[n] = Math.round(kb[1] / 1024);
    }
  } catch (e) { /* ended */ }
  return out;
}

// ---- hosts and clients ----
let addr = 0;
const nextAddr = () => { addr++; return `127.${10 + (addr >> 16)}.${(addr >> 8) & 255}.${addr & 255}`; };
function connect() {
  return new Promise((resolve, reject) => {
    const from = nextAddr();
    const s = http2.connect(`https://${NAME}:${PORT}`, { createConnection: () => tls.connect({ host: '127.0.0.1', port: PORT, localAddress: from, servername: NAME, ALPNProtocols: ['h2'], rejectUnauthorized: false }) });
    const t = setTimeout(() => { s.destroy(); reject(new Error('connect timed out')); }, 20000);
    s.once('connect', () => { clearTimeout(t); resolve(s); });
    s.once('error', (e) => { clearTimeout(t); reject(e); });
    s.on('error', () => {});
  });
}
function request(s, method, p, body) {
  return new Promise((resolve, reject) => {
    const r = s.request({ ':method': method, ':path': p, ':authority': NAME, origin: 'null' });
    let status = 0; const parts = [];
    r.setTimeout(20000, () => { r.close(); reject(new Error('request timed out')); });
    r.on('response', (h) => { status = h[':status']; });
    r.on('data', (d) => parts.push(d));
    r.on('end', () => (status === 200 ? resolve(Buffer.concat(parts)) : reject(new Error('HTTP ' + status))));
    r.on('error', reject);
    r.end(body);
  });
}
function subscribe(s, topics, onMessage) {
  return new Promise((resolve, reject) => {
    const r = s.request({ ':method': 'GET', ':path': `/${topics.join(',')}/sse`, ':authority': NAME, origin: 'null' });
    let buf = '';
    const t = setTimeout(() => { r.close(); reject(new Error('subscription timed out')); }, 20000);
    r.on('response', (h) => { if (h[':status'] !== 200) { clearTimeout(t); r.close(); reject(new Error('HTTP ' + h[':status'])); } });
    r.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        if (!line.startsWith('data:')) continue;
        const m = JSON.parse(line.slice(5));
        if (m.event === 'open') { clearTimeout(t); resolve(r); } else if (m.event === 'message') onMessage(m);
      }
    });
    r.on('error', (e) => { clearTimeout(t); reject(e); });
    r.on('close', () => { if (r.onEnd) r.onEnd(); });
  });
}
const sealed = (n) => crypto.randomBytes(Math.ceil(n * 0.75)).toString('base64').slice(0, n);
const page = sealed(100000);

const hosts = [], errors = {}, delays = [], flows = [];
let lostSubscriptions = 0, ending = false;
const fail = (e) => { const k = e.message.slice(0, 60); errors[k] = (errors[k] || 0) + 1; };
async function openHost() {
  const h = { topics: [topic(), topic()], waiting: new Map() };
  try {
    h.s = await connect();
    const r = await subscribe(h.s, h.topics, (m) => { const id = m.message.slice(0, 16); const w = h.waiting.get(id); if (w) { h.waiting.delete(id); w(m); } });
    r.onEnd = () => { if (!ending) lostSubscriptions++; };
    hosts.push(h);
  } catch (e) { fail(e); }
}
// One message from one side to the other: how long until it is there.
async function pass(from, to, t, bytes) {
  const id = crypto.randomBytes(8).toString('hex'), at = Date.now();
  const got = new Promise((resolve, reject) => { const x = setTimeout(() => { to.waiting.delete(id); reject(new Error('message not delivered in 20 s')); }, 20000); to.waiting.set(id, (m) => { clearTimeout(x); resolve(m); }); });
  got.catch(() => {});
  const big = bytes > 4096;
  await request(from.s, 'POST', big ? `/${t}?m=${id}&f=${id}.txt` : `/${t}`, big ? page : id + sealed(bytes - 16));
  const m = await got;
  if (big) await request(to.s, 'GET', new URL(m.attachment.url).pathname);
  delays.push(Date.now() - at);
}
async function flow(n) {
  const h = hosts[Math.floor(Math.random() * hosts.length)], at = Date.now();
  const c = { waiting: new Map() }, mine = topic();
  try {
    c.s = await connect();
    await subscribe(c.s, [mine], (m) => { const id = m.message.slice(0, 16); const w = c.waiting.get(id); if (w) { c.waiting.delete(id); w(m); } });
    await pass(c, h, h.topics[0], 300);
    await pass(h, c, mine, n % 5 ? 300 : 100000);
    await pass(c, h, h.topics[0], 700);
    await pass(h, c, mine, 3500);
    await pass(c, h, h.topics[0], 3500);
    await pass(h, c, mine, 300);
    flows.push(Date.now() - at);
  } catch (e) { fail(e); }
  if (c.s) c.s.close(), setTimeout(() => c.s.destroy(), 500);
}

(async () => {
  writeConfig();
  startRelay();
  for (let i = 0; ; i++) { // up?
    try { const s = await connect(); await request(s, 'GET', '/v1/account'); s.destroy(); break; } catch (e) { if (i > 40) throw new Error('the copy of the relay did not start: ' + fs.readFileSync(path.join(dir, 'log.txt'), 'utf8').slice(-800)); await sleep(250); }
  }
  const idle = rss(), t0 = Date.now();
  let next = 0;
  await Promise.all(Array.from({ length: 50 }, async () => { while (next < HOSTS && Date.now() - t0 < 60000) { next++; await openHost(); } }));
  const opened = Date.now() - t0, openErrors = { ...errors };
  await sleep(1500);
  const waiting = rss(), cpu0 = Number(scope('CPUUsageNSec')), t1 = Date.now();
  const running = [];
  for (let i = 0; i < RATE * SECONDS && hosts.length; i++) { running.push(flow(i)); await sleep(1000 / RATE); }
  await Promise.all(running);
  const cpu = (Number(scope('CPUUsageNSec')) - cpu0) / 1e6 / (Date.now() - t1);
  const busy = rss();
  let kills = ''; try { kills = fs.readFileSync(`/sys/fs/cgroup${scope('ControlGroup')}/memory.events`, 'utf8').match(/oom_kill (\d+)/)[1]; } catch (e) { kills = 'ended'; }
  ending = true;
  console.log(JSON.stringify({ hosts: HOSTS, open: hosts.length, openSeconds: Math.round(opened / 100) / 10, lostSubscriptions, rate: RATE, tries: running.length, connected: flows.length,
    tryMs: { p50: pct(flows, 0.5), p95: pct(flows, 0.95), max: pct(flows, 1) }, messageMs: { p50: pct(delays, 0.5), p95: pct(delays, 0.95), max: pct(delays, 1) },
    cpuOfOneCore: Math.round(cpu * 100) + '%', cpuLimit: CPU, memoryMB: { idle, waiting, busy }, memoryLimit: MEMORY, oomKills: kills, openErrors, errors }));
  stopRelay();
  process.exit(0);
})().catch((e) => { console.error('loadtest: ' + e.message); stopRelay(); process.exit(1); });
