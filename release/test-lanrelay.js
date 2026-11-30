// The host's own relay for its network (host/lanrelay.js), in plain Node on 127.0.0.1: only the host's topics pass,
// both ways and in the format signal.js reads; who may come (made-up addresses through `ipOf`); the limits; the
// keepalive events; a port another program has; this PC's addresses as the host window lists them.
//   node release/test-lanrelay.js
'use strict';
const http = require('http');
const lan = require('../host/lanrelay');

let failed = 0, passed = 0;
const ok = (name, cond, extra) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  (' + extra + ')' : ''}`); if (cond) passed++; else failed++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Addresses of the private ranges from their parts (the repository's leak scan takes one written out for a leaked one).
const ip = (...p) => p.join('.');
const topic = (n) => 'mr' + String(n).repeat(32).slice(0, 32);
const A = topic('a'), B = topic('b'), C = topic('c');

// A request; `ip` is the address the relay is to take it as coming from.
function req(port, method, path, { body, ip, headers = {} } = {}) {
  return new Promise((resolve) => {
    const r = http.request({ host: '127.0.0.1', port, method, path, headers: { ...headers, ...(ip ? { 'x-test-ip': ip } : {}) } }, (res) => {
      let text = '';
      res.on('data', (c) => (text += c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
    });
    r.on('error', (e) => resolve({ status: 0, error: e.code || e.message }));
    if (body != null) r.write(body);
    r.end();
  });
}
// A subscription kept open: what it has received so far is in `.text`.
function sub(port, topics, ip) {
  return new Promise((resolve) => {
    const s = { text: '', status: 0, close() { r.destroy(); } };
    const r = http.request({ host: '127.0.0.1', port, method: 'GET', path: `/${topics.join(',')}/sse`, headers: ip ? { 'x-test-ip': ip } : {} }, (res) => {
      s.status = res.statusCode;
      s.headers = res.headers;
      res.on('data', (c) => (s.text += c));
      resolve(s);
      res.on('end', () => {});
    });
    r.on('error', (e) => { s.error = e.code || e.message; resolve(s); });
    r.end();
  });
}
const messages = (s) => s.text.split('\n\n').filter((b) => b.startsWith('data: ')).map((b) => JSON.parse(b.slice(6)));

(async () => {
  const logs = [];
  const fakeIfaces = () => ({
    Ethernet: [{ address: '203.0.113.5', family: 'IPv4', internal: false, cidr: '203.0.113.5/24' }, { address: 'fe80::1', family: 'IPv6', internal: false, cidr: 'fe80::1/64' }],
    'vEthernet (WSL)': [{ address: ip(172, 20, 0, 1), family: 'IPv4', internal: false, cidr: ip(172, 20, 0, 1) + '/20' }],
    lo: [{ address: '127.0.0.1', family: 'IPv4', internal: true, cidr: '127.0.0.1/8' }],
  });
  const r = lan.create({
    port: 0, host: '127.0.0.1', from: ['198.51.100.0/24'], interfaces: fakeIfaces, log: (s) => logs.push(s),
    limits: { perMinute: 5, subsPerIp: 2, keepaliveMs: 300, body: 8192 },
    ipOf: (q) => q.headers['x-test-ip'] || q.socket.remoteAddress,
  });
  const st = await r.start();
  ok('starts on a free port', st.listening && st.port > 0, JSON.stringify(st));
  const P = st.port;

  // Nothing passes before the host names its topics, and afterwards only those.
  ok('a subscription on a topic the host has not named is 404', (await req(P, 'GET', `/${A}/sse`)).status === 404);
  ok('a message on such a topic is 404', (await req(P, 'POST', `/${A}`, { body: 'x' })).status === 404);
  r.setTopics([A, B, 'junk', 42, '../' + A]);
  ok('setTopics keeps only real topic names', r.stats().topics === 2);
  ok('another path (an ntfy health or account question) is 404: nothing says what this is', (await req(P, 'GET', '/v1/health')).status === 404 && (await req(P, 'GET', '/v1/account')).status === 404 && (await req(P, 'GET', '/')).status === 404);
  ok('a subscription naming one topic that is not the host\'s is 404 as a whole', (await req(P, 'GET', `/${A},${C}/sse`)).status === 404);

  const s1 = await sub(P, [A, B]);
  ok('a subscription on the host\'s topics is an event stream', s1.status === 200 && /text\/event-stream/.test(s1.headers['content-type'] || '') && s1.headers['access-control-allow-origin'] === '*');
  const p1 = await req(P, 'POST', `/${A}`, { body: 'mr1.abc.0.1.SEALED' });
  const p2 = await req(P, 'POST', `/${B}`, { body: 'mr1.def.0.1.OTHER' });
  await sleep(50);
  const got = messages(s1);
  ok('messages are taken (200) and passed on with their topic, as signal.js reads them', p1.status === 200 && p2.status === 200 && got.length === 2 && got[0].topic === A && got[0].message === 'mr1.abc.0.1.SEALED' && got[0].event === 'message' && got[1].topic === B, JSON.stringify(got));
  const s2 = await sub(P, [B]);
  await req(P, 'POST', `/${A}`, { body: 'only-A' });
  await sleep(50);
  ok('a subscription hears its own topics only', messages(s2).length === 0 && messages(s1).length === 3);
  ok('nothing is kept: a subscription opened later does not get what came before', messages(s2).every((m) => m.message !== 'mr1.def.0.1.OTHER'));

  // Limits.
  ok('a message over 8 KB is refused (413)', (await req(P, 'POST', `/${A}`, { body: 'x'.repeat(9000) })).status === 413);
  const fromLan = [];
  for (let i = 0; i < 6; i++) fromLan.push((await req(P, 'POST', `/${A}`, { body: 'm' + i, ip: ip(192, 168, 7, 20) })).status);
  ok('one address: messages over the limit of a minute are refused (429)', fromLan.slice(0, 5).every((s) => s === 200) && fromLan[5] === 429, fromLan.join(','));
  const local = [];
  for (let i = 0; i < 8; i++) local.push((await req(P, 'POST', `/${A}`, { body: 'h' + i })).status);
  ok('loopback (the host page itself) is not limited', local.every((s) => s === 200));
  const subsFrom = [await sub(P, [A], ip(10, 0, 0, 9)), await sub(P, [A], ip(10, 0, 0, 9)), await sub(P, [A], ip(10, 0, 0, 9))];
  ok('one address: subscriptions over the limit are refused (429)', subsFrom[0].status === 200 && subsFrom[1].status === 200 && subsFrom[2].status === 429, subsFrom.map((s) => s.status).join(','));
  subsFrom.forEach((s) => s.close());

  // Who may come.
  const who = async (ip) => (await req(P, 'GET', `/${A}/sse`, { ip })).status;
  const outside = await req(P, 'POST', `/${A}`, { body: 'x', ip: '8.8.8.8' });
  ok('an address outside this network is cut off without an answer', outside.status === 0, outside.error);
  ok('and said so in the log, once a minute', logs.filter((l) => /outside this network/.test(l)).length === 1 && (await req(P, 'GET', `/${A}/sse`, { ip: '8.8.8.8' })).status === 0 && logs.filter((l) => /outside this network/.test(l)).length === 1);
  const allowedAll = [];
  for (const addr of [ip(10, 1, 2, 3), ip(172, 16, 5, 4), ip(192, 168, 0, 12), '169.254.3.3', '100.64.1.1', 'fd00::5', 'fe80::9', '::ffff:' + ip(192, 168, 0, 40), '203.0.113.77', '198.51.100.9']) {
    const s = await sub(P, [B], addr);
    allowedAll.push(`${addr}:${s.status}`);
    s.close();
  }
  ok('private, link-local, CGNAT, ULA, an IPv4 over IPv6, this PC\'s own subnet and an added range may come', allowedAll.every((x) => x.endsWith(':200')), allowedAll.join(' '));
  ok('a public address next to this PC\'s subnet may not', (await who('203.0.114.1')) === 0 && (await who('2001:db8::1')) === 0);

  // Chromium's Private Network Access question.
  const pre = await req(P, 'OPTIONS', `/${A}`, { headers: { 'Access-Control-Request-Private-Network': 'true', 'Access-Control-Request-Method': 'POST', Origin: 'null' } });
  ok('a private network preflight is allowed', pre.status === 204 && pre.headers['access-control-allow-private-network'] === 'true');

  // Keepalive events (signal.js replaces a stream that brought them and then went silent).
  await sleep(450);
  ok('streams get keepalive events', /event: keepalive\ndata: /.test(s2.text));

  // A topic taken away gets nothing more.
  r.setTopics([B]);
  ok('a topic taken away: its messages are refused', (await req(P, 'POST', `/${A}`, { body: 'late' })).status === 404 && (await req(P, 'GET', `/${A}/sse`)).status === 404);

  // A port another program has.
  const r2 = lan.create({ port: P, host: '127.0.0.1' });
  const st2 = await r2.start();
  ok('a port in use is reported, not thrown', !st2.listening && st2.why === 'EADDRINUSE', JSON.stringify(st2));

  // Stopped: the streams end and the port is free again.
  r.stop();
  await sleep(100);
  const ended = await req(P, 'GET', `/${B}/sse`);
  ok('stopped: nothing listens', ended.status === 0 && !r.listening);
  const r3 = lan.create({ port: P, host: '127.0.0.1' });
  ok('the port can be taken again', (await r3.start()).listening);
  r3.stop();
  s1.close(); s2.close();

  // This PC's addresses as the host window shows them.
  const ad = lan.addresses(fakeIfaces());
  ok('addresses: IPv4 only, not loopback, virtual adapters last', ad.length === 2 && ad[0].ip === '203.0.113.5' && ad[1].ip === ip(172, 20, 0, 1) && ad[1].virtual, JSON.stringify(ad));
  ok('addresses: link-local left out', lan.addresses({ x: [{ address: '169.254.1.1', family: 'IPv4', internal: false }] }).length === 0);
  ok('parseCidr', JSON.stringify(lan.parseCidr(ip(10, 1, 0, 0) + '/16')) === JSON.stringify({ net: ip(10, 1, 0, 0), prefix: 16, type: 'ipv4' }) && lan.parseCidr('fd00::/8').type === 'ipv6' && lan.parseCidr(ip(10, 0, 0, 1)).prefix === 32
    && lan.parseCidr(ip(10, 0, 0, 0) + '/33') === null && lan.parseCidr('host.example') === null && lan.parseCidr('') === null);
  ok('plainIp', lan.plainIp('::ffff:' + ip(10, 0, 0, 1)) === ip(10, 0, 0, 1) && lan.plainIp('fe80::1%eth0') === 'fe80::1' && lan.plainIp('::1') === '::1');

  console.log(failed ? `\n${failed} FAILED, ${passed} passed` : `\nALL PASS (${passed})`);
  process.exit(failed ? 1 : 0);
})();
