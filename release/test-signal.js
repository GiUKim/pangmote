// The signaling channel (host/signal.js) in plain Node, against a relay of its own that behaves as ntfy.sh does
// (a body over 4096 bytes, or one with a file name, is kept as an attachment): messages in chunks that fit the relay's
// limit, a long message as one attachment when asked (and chunks when the relay keeps no files or names another
// address for them), the attachment taken only from the relay's own file address, chunks of 3000 characters (senders
// before 2026-12-01) still put together, a refusal (429) told; and what natOf reads from gathered candidates.
//   node release/test-signal.js
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

let failed = 0, passed = 0;
const ok = (name, cond, extra) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  (' + extra + ')' : ''}`); if (cond) passed++; else failed++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- a relay in memory: fetch and EventSource as signal.js uses them --------------------------------------
const BASE = 'https://relay.test';
const relay = {
  subs: new Set(), files: new Map(), posts: [], fetched: [],
  keepFiles: true, fileBase: BASE, refuse: false, // what the relay does with a long body; its file address; HTTP 429
};
function publish(topic, ev) {
  for (const es of relay.subs) if (es.topics.includes(topic) && es.onmessage) es.onmessage({ data: JSON.stringify(ev) });
}
async function fakeFetch(url, init = {}) {
  const u = new URL(url);
  const parts = u.pathname.split('/').filter(Boolean);
  if ((init.method || 'GET') === 'GET') {
    relay.fetched.push(url);
    const body = u.origin === BASE && parts[0] === 'file' ? relay.files.get(parts[1]) : undefined;
    return { ok: body !== undefined, status: body !== undefined ? 200 : 404, text: async () => body, json: async () => JSON.parse(body) };
  }
  const body = String(init.body);
  relay.posts.push({ topic: parts[0], bytes: Buffer.byteLength(body), query: u.search });
  if (relay.refuse) return { ok: false, status: 429, json: async () => ({ http: 429 }), text: async () => '' };
  const id = 'id' + relay.posts.length;
  let ev = { id, event: 'message', topic: parts[0], message: body };
  const fname = u.searchParams.get('f');
  if (Buffer.byteLength(body) > 4096 || fname) {
    if (!relay.keepFiles) {
      // A relay that keeps no files: ntfy then refuses the body (here: takes it as a message, which is worse).
      ev = { ...ev, message: body };
    } else {
      relay.files.set(id + '.txt', body);
      ev = { ...ev, message: u.searchParams.get('m') || 'You received a file: attachment.txt',
        attachment: { name: fname || 'attachment.txt', type: 'text/plain; charset=utf-8', size: Buffer.byteLength(body), url: `${relay.fileBase}/file/${id}.txt` } };
    }
  }
  publish(parts[0], ev);
  return { ok: true, status: 200, json: async () => ev, text: async () => JSON.stringify(ev) };
}
class FakeEventSource {
  constructor(url) {
    this.url = url;
    this.topics = new URL(url).pathname.split('/').filter(Boolean)[0].split(',');
    this.readyState = 0;
    relay.subs.add(this);
    setTimeout(() => { if (this.readyState === 0) { this.readyState = 1; if (this.onopen) this.onopen(); } }, 0);
  }
  addEventListener() {}
  close() { this.readyState = 2; relay.subs.delete(this); }
}
FakeEventSource.OPEN = 1; FakeEventSource.CLOSED = 2;

// signal.js as the pages run it, with these in place of the browser's.
const ctx = vm.createContext({
  TextEncoder, TextDecoder, crypto: require('crypto').webcrypto, CompressionStream, DecompressionStream, Response, Blob, ReadableStream,
  atob, btoa, fetch: fakeFetch, EventSource: FakeEventSource, setTimeout, clearTimeout, console,
});
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'host', 'signal.js'), 'utf8') + '\n;globalThis.RD = RD;', ctx);
const RD = ctx.RD;

(async () => {
  const keys = await RD.derive(RD.rand(32));
  const got = [];
  const rx = RD.channel({ server: BASE, subTopic: keys.topicClient, pubTopic: keys.topicHost, rxKey: keys.h2c, txKey: keys.c2h, onMessage: (m) => got.push(m) });
  const tx = RD.channel({ server: BASE, subTopic: keys.topicHost, pubTopic: keys.topicClient, rxKey: keys.c2h, txKey: keys.h2c, onMessage: () => {} });
  await Promise.all([rx.ready, tx.ready]);
  const to = { pubTopic: keys.topicClient, txKey: keys.h2c };
  // Something long that deflate cannot shrink much: as long as the client page is when sealed (some 80 000 characters).
  const page = require('crypto').randomBytes(60000).toString('base64');
  const wait = async (n) => { for (let i = 0; i < 100 && got.length < n; i++) await sleep(10); };

  // Short: chunks (one here), whatever `attach` says.
  relay.posts.length = 0;
  let n = await tx.send({ t: 'offer', sid: 'a', x: 'short' }, { ...to, attach: true });
  await wait(1);
  ok('a short message goes as one chunk, also when an attachment is allowed', n === 1 && relay.posts.length === 1 && !relay.posts[0].query && got[0] && got[0].x === 'short', `n=${n}`);

  // Long, as chunks: each body within ntfy's 4096 bytes.
  relay.posts.length = 0; got.length = 0;
  n = await tx.send({ t: 'app', sid: 'b', html: page }, to);
  await wait(1);
  const most = Math.max(...relay.posts.map((p) => p.bytes));
  ok('a long message goes in chunks of at most 4096 bytes each, and is put together', n > 15 && relay.posts.length === n && most <= 4096 && most > 3900 && got[0] && got[0].html === page,
    `${n} chunks, the largest ${most} bytes`);

  // Long, as an attachment: one message.
  relay.posts.length = 0; relay.fetched.length = 0; got.length = 0;
  n = await tx.send({ t: 'app', sid: 'c', html: page }, { ...to, attach: true });
  await wait(1);
  ok('a long message goes as one attachment when asked, and the receiver fetches and opens it', n === 1 && relay.posts.length === 1 && /^\?m=mra\.[\w-]{8}&f=/.test(relay.posts[0].query) && relay.fetched.length === 1 && got[0] && got[0].html === page,
    `${n} message(s), ${relay.fetched.length} fetch(es)`);

  // The relay keeps no files: chunks after all (one message lost to the try).
  relay.keepFiles = false; relay.posts.length = 0; got.length = 0;
  n = await tx.send({ t: 'app', sid: 'd', html: page }, { ...to, attach: true });
  await wait(1);
  ok('a relay that keeps no files gets the chunks after all', n > 15 && relay.posts.length === n + 1 && got.length === 1 && got[0].html === page, `${relay.posts.length} posts`);
  relay.keepFiles = true;

  // The relay names another address for its files: the sender does not count on it, the receiver would not fetch it.
  relay.fileBase = 'https://elsewhere.test'; relay.posts.length = 0; relay.fetched.length = 0; got.length = 0;
  n = await tx.send({ t: 'app', sid: 'e', html: page }, { ...to, attach: true });
  await wait(1);
  ok('an attachment at an address other than the relay\'s own is not fetched; the chunks go instead', n > 15 && relay.fetched.length === 0 && got.length === 1 && got[0].html === page, `${relay.fetched.length} fetch(es)`);
  relay.fileBase = BASE;

  // A message on the topic that points somewhere else (anyone can post there): never fetched.
  relay.fetched.length = 0; got.length = 0;
  for (const url of ['https://evil.test/file/x.txt', `${BASE}/v1/account`, `${BASE}/file/../v1/account`, `${BASE}/file/x.txt?y`]) {
    publish(keys.topicClient, { event: 'message', topic: keys.topicClient, message: 'mra.abcdefgh', attachment: { url, size: 100 } });
  }
  publish(keys.topicClient, { event: 'message', topic: keys.topicClient, message: 'mra.abcdefgh', attachment: { url: `${BASE}/file/big.txt`, size: 5e6 } });
  await sleep(50);
  ok('an attachment message naming another address, a path out of the file folder or a huge size is never fetched', relay.fetched.length === 0 && got.length === 0, relay.fetched.join(' '));

  // An attachment that is not sealed with the key: fetched (the relay's own), then dropped.
  relay.files.set('junk.txt', 'not-sealed');
  publish(keys.topicClient, { event: 'message', topic: keys.topicClient, message: 'mra.abcdefgh', attachment: { url: `${BASE}/file/junk.txt`, size: 10 } });
  await sleep(50);
  ok('an attachment that does not open with the key is dropped', got.length === 0);

  // Chunks of 3000 characters, as senders before 2026-12-01 make them: put together all the same.
  got.length = 0;
  {
    const ctx2 = vm.createContext({ ...ctx });
    const old = fs.readFileSync(path.join(__dirname, '..', 'host', 'signal.js'), 'utf8').replace('const CHUNK = 4000;', 'const CHUNK = 3000;');
    vm.runInContext(old + '\n;globalThis.RD = RD;', ctx2);
    const tx3 = ctx2.RD.channel({ server: BASE, subTopic: 'none', pubTopic: keys.topicClient, rxKey: keys.c2h, txKey: keys.h2c, onMessage: () => {} });
    relay.posts.length = 0;
    const n3 = await tx3.send({ t: 'app', sid: 'f', html: page });
    await wait(1);
    const most3 = Math.max(...relay.posts.map((p) => p.bytes));
    ok('chunks of 3000 characters (older senders) are still put together', old.includes('const CHUNK = 3000;') && most3 < 3100 && n3 > 25 && got.length === 1 && got[0].html === page, `${n3} chunks`);
    tx3.close();
  }

  // A refusal (the day's messages used up) is told, also for an attachment.
  relay.refuse = true;
  let err = '';
  try { await tx.send({ t: 'app', sid: 'g', html: page }, { ...to, attach: true }); } catch (e) { err = e.message; }
  ok('a refusal (HTTP 429) is told for an attachment too', /HTTP 429/.test(err), err);
  relay.refuse = false;
  rx.close(); tx.close();

  // ---- natOf ----
  const STUN = [{ urls: ['stun:a.test:19302', 'stun:b.test:3478'] }];
  const pcOf = (iceServers, cands) => ({
    getConfiguration: () => ({ iceServers }),
    getStats: async () => new Map(cands.map((c, i) => [`c${i}`, { type: 'local-candidate', protocol: 'udp', ...c }])),
  });
  const host = (port) => ({ candidateType: 'host', address: '', port });
  const srflx = (ip, port, url) => ({ candidateType: 'srflx', address: ip, port, url });
  const nat = (ice, cands) => RD.natOf(pcOf(ice, cands));
  ok('natOf: no STUN server asked says nothing', (await nat([], [host(1)])) === '' && (await nat([{ urls: 'turn:t.test' }], [host(1)])) === '');
  ok('natOf: no STUN server answered is none', (await nat(STUN, [host(1), host(2)])) === 'none');
  ok('natOf: one mapping for both servers (one candidate kept) is cone', (await nat(STUN, [host(1), srflx('203.0.113.5', 4000, 'stun:a.test:19302')])) === 'cone');
  ok('natOf: another port for each server is symmetric', (await nat(STUN, [host(1), srflx('203.0.113.5', 4000, 'stun:a.test:19302'), srflx('203.0.113.5', 4100, 'stun:b.test:3478')])) === 'symmetric');
  ok('natOf: two network cards, each with one mapping, is cone',
    (await nat(STUN, [host(1), host(2), srflx('203.0.113.5', 4000, 'stun:a.test:19302'), srflx('203.0.113.5', 4002, 'stun:a.test:19302')])) === 'cone');
  ok('natOf: two network cards, each with a mapping per server, is symmetric',
    (await nat(STUN, [host(1), host(2), srflx('203.0.113.5', 4000, 'stun:a.test:19302'), srflx('203.0.113.5', 4002, 'stun:a.test:19302'), srflx('203.0.113.5', 4001, 'stun:b.test:3478'), srflx('203.0.113.5', 4003, 'stun:b.test:3478')])) === 'symmetric');
  ok('natOf: without the servers\' names, more mappings than sockets is symmetric, as many is cone',
    (await nat(STUN, [host(1), srflx('203.0.113.5', 4000), srflx('203.0.113.5', 4100)])) === 'symmetric' && (await nat(STUN, [host(1), srflx('203.0.113.5', 4000)])) === 'cone');
  ok('natOf: TCP candidates do not count', (await nat(STUN, [host(1), { ...srflx('203.0.113.5', 4000, 'stun:a.test:19302') }, { ...srflx('203.0.113.5', 4100, 'stun:b.test:3478'), protocol: 'tcp' }])) === 'cone');
  ok('natOf: stats that cannot be read say nothing', (await RD.natOf({ getConfiguration: () => ({ iceServers: STUN }), getStats: async () => { throw new Error('closed'); } })) === '');

  console.log(failed ? `\n${failed} FAILED, ${passed} passed` : `\nALL PASS (${passed})`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
