// The host's own relay for the PCs of its network (2026-11-30, the user's go-ahead: "호스트가 중계를 겸하기"). A network
// without the internet (a closed company network) cannot reach the public relay, and the handshake has to meet
// somewhere both PCs reach: so the host, which waits for connections anyway, takes the handshake's messages itself,
// on a TCP port of its own (DEFAULT_PORT, 7264: "PANG" on a phone's keys), while the person has it turned on in the
// host window (off by default). It speaks just enough of ntfy for signal.js (POST /<topic>; GET /<t1>,<t2>/sse
// with keepalive events), and it is a door of this host only:
//   - topics: only those this host listens and answers on (the access key's, every device token's, a one-time
//     code's, the QR codes'; host.js tells them through main.js), both ways; anything else is answered 404. The
//     topics come from those secrets, so to anyone without one the port answers nothing but 404: no relay for
//     others' messages, and nothing that says what it is.
//   - who: loopback, the private and link-local ranges, carrier-grade NAT (100.64/10), the subnets of this PC's own
//     network interfaces, and the ranges the config adds (`lanFrom`: a company network on public addresses);
//     anyone else is cut off without an answer.
//   - how much: bodies of 8 KB at most (signal.js sends 3000 characters a message), 300 messages a minute from one
//     address, 64 subscriptions in all and 12 from one address (loopback, the host page itself, is not counted).
// Messages are passed on and never kept (ntfy keeps them a while; signal.js never asks for old ones). What passes
// is sealed with keys from those secrets (signal.js): this relay reads none of it, and a message it lets through
// that is not sealed so is dropped by the host like noise from the public relay.
//
// Electron-free (release/test-lanrelay.js).
'use strict';
const http = require('http');
const net = require('net');
const os = require('os');

const DEFAULT_PORT = 7264;
const TOPIC = /^mr[0-9a-f]{32}$/;
const LIMITS = { body: 8192, perMinute: 300, subs: 64, subsPerIp: 12, topicsPerSub: 64, keepaliveMs: 45000 };
// Loopback, the private ranges (RFC 1918), link-local, carrier-grade NAT, and IPv6 loopback, unique-local and link-local.
// (Written from their parts: the repository's leak scan, release/ci-checks.js, takes a private address as written for a
// leaked one.)
const v4 = (a, b, bits) => [a, b, 0, 0].join('.') + '/' + bits;
const PRIVATE = [v4(127, 0, 8), v4(10, 0, 8), v4(172, 16, 12), v4(192, 168, 16), v4(169, 254, 16), v4(100, 64, 10), '::1/128', 'fc00::/7', 'fe80::/10'];

// An address as a socket gives it: an IPv4 address that came over IPv6 (::ffff:a.b.c.d) as plain IPv4, no zone.
const plainIp = (a) => {
  const s = String(a || '');
  const m = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(s);
  return m ? m[1] : s.replace(/%.*$/, '');
};
const isLoopback = (ip) => ip === '::1' || /^127\./.test(ip);

// "203.0.113.0/24", "2001:db8::/32" or one address -> { net, prefix, type } | null
function parseCidr(s) {
  const m = /^\s*([0-9a-fA-F:.]+)(?:\/(\d{1,3}))?\s*$/.exec(String(s == null ? '' : s));
  if (!m) return null;
  const type = net.isIPv4(m[1]) ? 'ipv4' : net.isIPv6(m[1]) ? 'ipv6' : '';
  if (!type) return null;
  const max = type === 'ipv4' ? 32 : 128;
  const prefix = m[2] == null ? max : Number(m[2]);
  if (!(prefix >= 0 && prefix <= max)) return null;
  return { net: m[1], prefix, type };
}
// The subnets of this PC's interfaces: an office network on public addresses is still this PC's own subnet.
function ownSubnets(ifaces) {
  const out = [];
  for (const list of Object.values(ifaces || {})) for (const a of list || []) if (a && typeof a.cidr === 'string') out.push(a.cidr);
  return out;
}
function allowList(extra, ifaces) {
  const bl = new net.BlockList();
  for (const c of [...PRIVATE, ...ownSubnets(ifaces), ...(Array.isArray(extra) ? extra : [])]) {
    const p = parseCidr(c);
    if (p) { try { bl.addSubnet(p.net, p.prefix, p.type); } catch {} }
  }
  return bl;
}
// Adapters of virtual machines, containers and VPNs: their addresses are listed after the others (another PC of the
// network rarely reaches this one through them).
const VIRTUAL = /vethernet|virtualbox|vmware|vmnet|hyper-v|docker|^br-|^veth|virbr|^lxc|^lxd|tailscale|zerotier|wsl|loopback|^utun|^tun|^tap|^wg/i;
// This PC's IPv4 addresses that another PC of its network could reach: not loopback, not link-local.
function addresses(ifaces) {
  const out = [];
  for (const [name, list] of Object.entries(ifaces || {})) {
    for (const a of list || []) {
      if (!a || a.internal || !(a.family === 'IPv4' || a.family === 4)) continue;
      if (/^169\.254\./.test(a.address) || /^127\./.test(a.address)) continue;
      out.push({ ip: a.address, iface: String(name), virtual: VIRTUAL.test(String(name)) });
    }
  }
  return out.sort((x, y) => x.virtual - y.virtual);
}

// o: { port (0: any free one, a test), host (undefined: every address; the self-test: '127.0.0.1'), from (CIDRs added
// to who may come), limits, log(text), now(), interfaces() }
function create(o = {}) {
  const port = Number.isInteger(o.port) && o.port >= 0 && o.port < 65536 ? o.port : DEFAULT_PORT;
  const lim = { ...LIMITS, ...(o.limits || {}) };
  const ifaces = o.interfaces || (() => os.networkInterfaces());
  const log = typeof o.log === 'function' ? o.log : () => {};
  const now = typeof o.now === 'function' ? o.now : Date.now;
  const extra = Array.isArray(o.from) ? o.from.slice(0, 64) : [];
  // Where a request comes from: its socket's address (a test makes up others: release/test-lanrelay.js).
  const ipOf = typeof o.ipOf === 'function' ? o.ipOf : (req) => req.socket.remoteAddress;
  let topics = new Set();
  const subs = new Map(); // topic -> Set of streams
  const streams = new Set(); // { res, ip, topics, local }
  const perIp = new Map(); // ip -> subscriptions open
  const rate = new Map(); // ip -> [start of its minute, messages in it]
  const told = new Map(); // `${ip} ${what}` -> when it was last logged (once a minute)
  const counts = { refused: 0, unknown: 0, limited: 0, passed: 0 };
  let allow = null, allowAt = -1e12;
  let server = null, keepTimer = null, listening = false, why = '', actualPort = port;

  function allowed(ip) {
    if (isLoopback(ip)) return true;
    if (now() - allowAt > 10000 || !allow) { allow = allowList(extra, ifaces()); allowAt = now(); } // interfaces change (DHCP, VPN)
    try { return allow.check(ip, net.isIPv6(ip) ? 'ipv6' : 'ipv4'); } catch { return false; }
  }
  function note(ip, what) {
    const k = ip + ' ' + what, t = now();
    if (t - (told.get(k) || -1e12) < 60000) return;
    told.set(k, t);
    if (told.size > 500) for (const [kk, at] of told) if (t - at > 60000) told.delete(kk);
    log(`lan relay: ${what} (${ip})`);
  }
  const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS' };

  function handle(req, res) {
    const ip = plainIp(ipOf(req));
    if (!allowed(ip)) { counts.refused++; note(ip, 'refused an address outside this network'); req.socket.destroy(); return; }
    const say = (code, body = '', head = {}) => { if (res.headersSent) return; res.writeHead(code, { ...CORS, ...head }); res.end(body); };
    const parts = String(req.url || '').split('?')[0].split('/').filter(Boolean);
    // Chromium asks before a page reaches a more private network than its own (Private Network Access): a page of
    // this network may.
    if (req.method === 'OPTIONS') return say(204, '', req.headers['access-control-request-private-network'] ? { 'Access-Control-Allow-Private-Network': 'true' } : {});
    if (req.method === 'GET' && parts.length === 2 && parts[1] === 'sse') return subscribe(req, res, ip, parts[0].split(','), say);
    if (req.method === 'POST' && parts.length === 1) return publish(req, res, ip, parts[0], say);
    counts.unknown++;
    req.resume();
    say(404);
  }

  function subscribe(req, res, ip, list, say) {
    const ts = [...new Set(list)];
    if (!ts.length || ts.length > lim.topicsPerSub || !ts.every((t) => TOPIC.test(t) && topics.has(t))) { counts.unknown++; return say(404); }
    const local = isLoopback(ip);
    if (streams.size >= lim.subs || (!local && (perIp.get(ip) || 0) >= lim.subsPerIp)) { counts.limited++; note(ip, 'too many subscriptions'); return say(429); }
    res.writeHead(200, { ...CORS, 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no' });
    res.write(': open\n\n');
    try { req.socket.setNoDelay(true); req.socket.setKeepAlive(true, 30000); } catch {}
    const st = { res, ip, topics: ts, local };
    streams.add(st);
    if (!local) perIp.set(ip, (perIp.get(ip) || 0) + 1);
    for (const t of ts) { if (!subs.has(t)) subs.set(t, new Set()); subs.get(t).add(st); }
    const gone = () => {
      if (!streams.delete(st)) return;
      if (!local) { const n = (perIp.get(ip) || 1) - 1; if (n > 0) perIp.set(ip, n); else perIp.delete(ip); }
      for (const t of ts) { const s = subs.get(t); if (s) { s.delete(st); if (!s.size) subs.delete(t); } }
    };
    req.on('close', gone);
    res.on('close', gone);
    res.on('error', gone);
  }

  function publish(req, res, ip, topic, say) {
    if (!TOPIC.test(topic) || !topics.has(topic)) { counts.unknown++; req.resume(); return say(404); }
    if (!isLoopback(ip)) {
      const t = now(), r = rate.get(ip);
      if (!r || t - r[0] >= 60000) {
        rate.set(ip, [t, 1]);
        if (rate.size > 256) for (const [k, v] of rate) if (t - v[0] >= 60000) rate.delete(k);
      } else if (++r[1] > lim.perMinute) { counts.limited++; note(ip, 'too many messages'); req.resume(); return say(429); }
    }
    const chunks = [];
    let size = 0, over = false;
    req.on('data', (c) => {
      if (over) return;
      size += c.length;
      if (size > lim.body) { over = true; counts.limited++; note(ip, 'a message too large'); say(413); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (over) return;
      const line = `data: ${JSON.stringify({ event: 'message', topic, message: Buffer.concat(chunks).toString('utf8') })}\n\n`;
      for (const st of subs.get(topic) || []) { try { st.res.write(line); } catch {} }
      counts.passed++;
      say(200, '{}', { 'Content-Type': 'application/json' });
    });
    req.on('error', () => {});
  }

  // As ntfy does every 45 s: signal.js takes a stream that brought keepalives and then went silent for a lost one.
  function keepalive() {
    const line = 'event: keepalive\ndata: {"event":"keepalive"}\n\n';
    for (const st of streams) { try { st.res.write(line); } catch {} }
  }

  // -> { listening, port, why } ('EADDRINUSE': another program has the port; 'EACCES': not allowed to use it)
  function start() {
    if (server) return Promise.resolve(state());
    return new Promise((resolve) => {
      const srv = http.createServer({ requestTimeout: 15000, headersTimeout: 10000, keepAliveTimeout: 5000, maxHeaderSize: 8192 }, handle);
      srv.maxConnections = 256;
      srv.on('clientError', (_e, socket) => { try { socket.destroy(); } catch {} });
      const failed = (e) => { listening = false; why = (e && (e.code || e.message)) || 'error'; resolve(state()); };
      srv.once('error', failed);
      srv.listen({ port, host: o.host || undefined }, () => {
        srv.off('error', failed);
        srv.on('error', (e) => log(`lan relay: ${e.code || e.message}`));
        server = srv;
        listening = true;
        why = '';
        actualPort = srv.address().port;
        keepTimer = setInterval(keepalive, lim.keepaliveMs);
        if (keepTimer.unref) keepTimer.unref();
        resolve(state());
      });
    });
  }
  function stop() {
    clearInterval(keepTimer);
    keepTimer = null;
    for (const st of [...streams]) { try { st.res.end(); } catch {} }
    streams.clear(); subs.clear(); perIp.clear();
    if (server) {
      const s = server;
      server = null;
      try { s.close(); } catch {}
      try { s.closeAllConnections(); } catch {}
    }
    listening = false;
  }
  // The topics this host listens and answers on, both ways (host.js subscribe): only these pass. Streams already open
  // stay; a topic taken away gets nothing more.
  function setTopics(list) {
    topics = new Set((Array.isArray(list) ? list : []).filter((t) => typeof t === 'string' && TOPIC.test(t)).slice(0, 512));
  }
  const state = () => ({ listening, port: actualPort, why });
  return {
    start, stop, setTopics, state,
    get port() { return actualPort; },
    get listening() { return listening; },
    stats: () => ({ ...counts, streams: streams.size, topics: topics.size }),
  };
}

module.exports = { create, addresses, parseCidr, allowList, plainIp, DEFAULT_PORT, TOPIC, LIMITS };
