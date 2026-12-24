'use strict';
// The inquiries (relay/inquiry.py) against a GitHub of its own on 127.0.0.1: what is taken and what is turned away, the
// issue and its comments, GitHub away for a while, a restart half way, the limits, that no address is kept, and the
// owner's token script. Needs Python 3 (skipped without one); the token script is tried where bash and curl are.
//
//   node release/test-inquiry.js
const http = require('http');
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const PY = ['python3', 'python'].find((p) => { const r = spawnSync(p, ['-c', 'import sys; print(sys.version_info[0])'], { encoding: 'utf8' }); return r.status === 0 && r.stdout.trim() === '3'; });
if (!PY) { console.log('[inquiry] SKIP: no Python 3 here'); process.exit(0); }

let failed = 0, count = 0;
const check = (name, ok, more) => { count++; if (!ok) failed++; console.log(`[inquiry] ${ok ? 'PASS' : 'FAIL'} ${name}${ok || more === undefined ? '' : ' -- ' + (typeof more === 'string' ? more : JSON.stringify(more)).slice(0, 600)}`); };
const { send, T: SEND, URL: SERVER } = require('../host/inquiry'); // the app's side
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 8000) => { for (const end = Date.now() + ms; Date.now() < end;) { const v = await fn(); if (v) return v; await sleep(50); } return null; };
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pangmote-inquiry-'));
const TOKEN = 'github_pat_' + 'madeup0'.repeat(5);

// ---- GitHub
let mode = 'ok', failAfter = -1;
const issues = [], asked = [];
const gh = http.createServer((req, res) => {
  let t = '';
  req.on('data', (d) => { t += d; });
  req.on('end', () => {
    const b = t ? JSON.parse(t) : null, end = (code, o) => { res.writeHead(code, { 'Content-Type': 'application/json', 'github-authentication-token-expiration': '2099-01-01 00:00:00 +0900' }); res.end(JSON.stringify(o)); };
    asked.push({ method: req.method, url: req.url, auth: req.headers.authorization, agent: req.headers['user-agent'] });
    if (mode === 'down') return end(502, {});
    if (failAfter === 0) return end(500, {});
    if (failAfter > 0) failAfter--;
    if (req.method === 'GET' && req.url === '/repos/o/r') return mode === 'gone' ? end(404, {}) : end(200, { private: mode !== 'public' });
    if (req.method === 'POST' && req.url === '/repos/o/r/issues') {
      if (mode === 'readonly') return end(403, {});
      if (!b.title || mode === 'refuses') return end(422, {});
      const i = { number: issues.length + 1, ...b, comments: [] };
      issues.push(i);
      return end(201, i);
    }
    const m = /^\/repos\/o\/r\/issues\/(\d+)\/comments$/.exec(req.url);
    if (req.method === 'POST' && m) { issues[m[1] - 1].comments.push(b.body); return end(201, {}); }
    end(404, {});
  });
});

// ---- the service
let port = 0, proc = null, out = '';
const DIR = path.join(TMP, 'state'), TOKENFILE = path.join(TMP, 'token');
async function start(env = {}) {
  out = '';
  proc = spawn(PY, ['-I', '-B', path.join(ROOT, 'relay', 'inquiry.py')], { stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, INQUIRY_DIR: DIR, INQUIRY_TOKEN_FILE: TOKENFILE, INQUIRY_REPO: 'o/r', INQUIRY_PORT: '0', INQUIRY_API: `http://127.0.0.1:${gh.address().port}`, INQUIRY_RETRY: '0.2', INQUIRY_BODY_TIME: '1.5', ...env } });
  proc.stdout.on('data', (d) => { out += d; }); proc.stderr.on('data', (d) => { out += d; });
  const m = await until(() => /127\.0\.0\.1:(\d+)/.exec(out), 15000);
  if (!m) throw new Error('the service did not start: ' + out);
  port = Number(m[1]);
}
const stop = () => new Promise((r) => { if (!proc || proc.exitCode !== null || proc.signalCode) return r(); proc.once('exit', () => r()); proc.kill('SIGKILL'); });
function ask(method, body, { ip = '198.51.100.7', type = 'application/json', url = '/inquiry', length } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
    const req = http.request({ host: '127.0.0.1', port, path: url, method, agent: false, headers: { 'X-Forwarded-For': ip, ...(data ? { 'Content-Type': type, 'Content-Length': length || data.length } : {}) } }, (res) => {
      let t = '';
      res.on('data', (d) => { t += d; });
      res.on('end', () => { let o = null; try { o = JSON.parse(t); } catch {} resolve({ code: res.statusCode, o, headers: res.headers }); });
    });
    req.on('error', reject);
    req.end(data);
  });
}
const inq = (over = {}) => ({ from: 'web', text: 'The picture stands still after a minute.', ...over });
const files = () => fs.readdirSync(path.join(DIR, 'waiting'));
const everything = (dir) => fs.readdirSync(dir, { withFileTypes: true }).map((e) => (e.isDirectory() ? everything(path.join(dir, e.name)) : fs.readFileSync(path.join(dir, e.name), 'utf8'))).join('\n');

(async () => {
  await new Promise((r) => gh.listen(0, '127.0.0.1', r));
  // Without a token: says so, takes nothing.
  await start();
  let r = await ask('GET');
  check('without a token it says that nothing can be sent', r.code === 200 && r.o.ok === false && r.o.waiting === 0 && r.o.tokenDays === null, r);
  r = await ask('POST', inq());
  check('... and takes nothing', r.code === 503 && r.o.why === 'off' && !files().length, r);
  await stop();

  fs.writeFileSync(TOKENFILE, TOKEN + '\n');
  await start();
  r = await ask('GET');
  check('with a token it is open', r.o.ok === true, r);

  // An inquiry with all of it.
  const nasty = 'It stops.\n```\n@somebody see #1 ![x](https://example.com/x.png)\n````\n<!-- pangmote:email -->\u202e\u0000 한글도 됩니다';
  const line = 'x'.repeat(99) + '\n', report = 'Pangmote problem report (host)\n' + line.repeat(1500);
  r = await ask('POST', inq({ from: 'host', text: nasty, email: ' person@example.com ', report, lang: 'ko', app: '0.21.0`@x', os: 'Windows 11' }), { ip: '203.0.113.9' });
  check('an inquiry is answered with its number', r.code === 200 && /^PM-[0-9A-HJKMNP-TV-Z]{6}$/.test(r.o.id), r);
  check('... which a page may read', r.headers['access-control-allow-origin'] === '*');
  let i = await until(() => issues[0] && !files().length && issues[0]);
  check('it becomes one issue, titled with that number and its first line', !!i && issues.length === 1 && i.title === `[${r.o.id}] It stops.` && i.labels[0] === 'host', i && i.title);
  const block = /\n(`{3,})text\n([\s\S]*)\n\1$/.exec(i.body);
  check('what was written stands in a code block nothing in it can end', !!block && block[1].length === 5 && block[2] === nasty.replace('\u202e', '').replace('\u0000', ''), i.body);
  check('the rest of the issue holds no word of the sender', !/person@|@x|`@/.test(i.body.replace(block[0], '')) && /Version: `0\.21\.0x`/.test(i.body), i.body.slice(0, 400));
  check('the address is a comment of its own, marked for deletion', i.comments[0].startsWith('<!-- pangmote:email -->\n') && i.comments[0].includes('\nperson@example.com\n') && i.comments.filter((c) => c.includes('person@')).length === 1);
  const rep = i.comments.slice(1);
  check('the report follows whole, in comments GitHub takes', rep.length === 3 && rep.every((c) => c.startsWith('<!-- pangmote:report -->\n') && c.length < 65536)
    && rep.map((c) => /\n```text\n([\s\S]*)\n```$/.exec(c)[1]).join('\n') === report.trim(), rep.map((c) => c.length));
  check('the token goes to GitHub alone', asked.every((a) => a.auth === 'Bearer ' + TOKEN) && !out.includes(TOKEN));
  check('nothing is left here, and no address of the internet anywhere', !files().length && !(everything(DIR) + out + JSON.stringify(issues)).includes('203.0.113.9'), out);
  r = await ask('GET');
  check('the days of the token are known from GitHub', r.o.tokenDays > 20000, r);

  // Turned away.
  const refused = async (name, body, code, why, o) => { const x = await ask('POST', body, o); check(name, x.code === code && (!why || (x.o && x.o.why === why)), x); };
  await refused('too short', inq({ text: '  short  ' }), 400, 'text');
  await refused('too long', inq({ text: 'x'.repeat(5001) }), 413, 'size');
  await refused('no address', inq({ email: 'not an address' }), 400, 'email');
  await refused('an address with more in it', inq({ email: 'a@example.com\nBcc: c@example.org' }), 400, 'email');
  await refused('from nowhere', inq({ from: 'other' }), 400, 'form');
  await refused('no JSON', '{', 400, 'form');
  await refused('a list', '[]', 400, 'form');
  await refused('nested without end', '['.repeat(200000), 400, 'form');
  await refused('a field of another kind', inq({ report: { a: 1 } }), 400, 'form');
  await refused('a form as a website can send it without being asked', 'text=x', 415, 'form', { type: 'text/plain' });
  await refused('a body too large, before it is read', inq(), 413, 'size', { length: 5000000 });
  await refused('another path', inq(), 404, '', { url: '/inquiry/x' });
  r = await ask('OPTIONS');
  check('a browser that asks first is told what may be sent', r.code === 204 && /POST/.test(r.headers['access-control-allow-methods']) && /content-type/i.test(r.headers['access-control-allow-headers']), r);
  const slow = await new Promise((done) => {
    const s = net.connect(port, '127.0.0.1', () => s.write('POST /inquiry HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: 500\r\n\r\n{'));
    const t0 = Date.now(), drip = setInterval(() => s.write(' '), 200);
    s.on('error', () => {}); s.on('data', () => {}); s.on('close', () => { clearInterval(drip); done(Date.now() - t0); });
    setTimeout(() => s.destroy(), 9000);
  });
  check('a body that trickles in is given up', slow < 5000, slow + ' ms');
  r = await ask('POST', inq({ website: 'https://example.com', text: 'buy this now, buy it' }));
  check('a robot is told it went through, and nothing is kept', r.code === 200 && r.o.ok && issues.length === 1 && !files().length, r);

  // The same once more, and the limits.
  const a = await ask('POST', inq(), { ip: '2001:db8:1:2::5' }), b = await ask('POST', inq(), { ip: '2001:db8:1:2:9::7' });
  check('the same words from the same place again are the same inquiry', a.o.ok && a.o.id === b.o.id, [a.o, b.o]);
  const codes = [];
  for (let n = 0; n < 5; n++) codes.push((await ask('POST', inq({ text: 'Another question, number ' + n }), { ip: '2001:db8:1:2::' + n })).code);
  check('five an hour from one place, then no more', codes.join() === '200,200,200,200,429', codes);
  r = await ask('POST', inq({ text: 'From somewhere else, please' }), { ip: '192.0.2.1, 198.51.100.99' });
  check('... while others are taken', r.code === 200, r);
  await until(() => !files().length);
  check('each of them became one issue', issues.length === 7, issues.map((x) => x.title));

  // A file the carrier takes away between the list and the look at it: once this cut a sender off without an answer (CI, 2026-12-23).
  const gone = spawnSync(PY, ['-I', '-B', '-c', [
    'import importlib.util, sys', "s = importlib.util.spec_from_file_location('inquiry', sys.argv[1])", 'm = importlib.util.module_from_spec(s)', 's.loader.exec_module(m)',
    'spool = m.Spool(sys.argv[2])', "m.os.listdir = lambda d: ['1-PM-GONE00.json']", 'print(spool.full(), spool.state()[2])'].join('\n'), path.join(ROOT, 'relay', 'inquiry.py'), path.join(TMP, 'gone')], { encoding: 'utf8' });
  check('a file that goes while it is looked at does no harm', gone.stdout.trim() === 'False 0', gone.stdout + gone.stderr);
  fs.rmdirSync(path.join(DIR, 'waiting'));
  r = await ask('POST', inq({ text: 'Nowhere to put this one' }), { ip: '192.0.2.77' });
  fs.mkdirSync(path.join(DIR, 'waiting'));
  check('a disk that will not take it: the sender is told', r.code === 503 && r.o.why === 'off' && !out.includes('Nowhere to put'), [r, out.slice(-300)]);

  // The app's side (host/inquiry.js): this service, one that is not there, one that answers nonsense, an isolated run.
  check('the app sends to the project\'s own server over https', SERVER === 'https://relay.pangmote.com/inquiry');
  SEND.url = `http://127.0.0.1:${port}/inquiry`;
  const mine = await send({ from: 'host', text: 'Sent by the app itself', email: '', report: 'Pangmote problem report (host)\nline', lang: 'en', app: '0.21.0', os: 'Windows 10' }, fetch);
  const sentIssue = await until(() => issues.find((x) => x.title.startsWith(`[${mine.id}]`)));
  await until(() => !files().length);
  check('the app: taken, with its number and the report', mine.ok === true && !!sentIssue && sentIssue.comments.some((c) => c.includes('Pangmote problem report (host)')), mine);
  const bad = await send({ from: 'host', text: 'short', report: '' }, fetch);
  check('the app: told why it was not', bad.ok === false && bad.why === 'text', bad);
  SEND.url = 'http://127.0.0.1:9/inquiry';
  check('the app: no answer', (await send({ from: 'host', text: 'Nobody there to read' }, fetch)).why === 'net');
  const said = (status, body) => async () => new Response(body, { status });
  const odd = [];
  for (const [st, b] of [[200, '<html>'], [200, '{"ok":true,"id":"<b>"}'], [502, ''], [413, ''], [429, '{"ok":false,"why":"limit"}'], [503, '{"ok":false,"why":"__proto__"}']]) odd.push((await send({ from: 'host', text: 'What comes back' }, said(st, b))).why);
  check('the app: an answer that is none is no number', odd.join() === 'off,off,off,size,limit,off', odd);
  let went = false;
  SEND.url = '';
  check('the app: an isolated run sends nothing', (await send({ from: 'host', text: 'From a self-test' }, async () => { went = true; })).why === 'off' && !went);
  SEND.url = null;
  await stop();

  // GitHub away, a restart meanwhile, and one that breaks off between the comments.
  mode = 'down';
  await start();
  r = await ask('POST', inq({ text: 'While GitHub is away', email: 'later@example.com', report: 'a report' }));
  await until(() => /HTTP 502/.test(out));
  const st = (await ask('GET')).o;
  check('GitHub away: taken all the same, and it waits here', r.o.ok && files().length === 1 && st.waiting === 1 && st.ok === true, st);
  await stop();
  mode = 'ok'; failAfter = 2;
  const before = issues.length;
  await start();
  await until(() => /HTTP 500/.test(out));
  await stop();
  failAfter = -1;
  await start();
  await until(() => !files().length);
  i = issues[issues.length - 1];
  check('after restarts, one broken off half way: one issue, each comment once', issues.length === before + 1 && i.title.startsWith(`[${r.o.id}]`) && i.comments.length === 2, i);
  mode = 'refuses';
  await ask('POST', inq({ text: 'GitHub will not have this one' }));
  await until(async () => (await ask('GET')).o.failed);
  mode = 'ok';
  await ask('POST', inq({ text: 'But it takes the next one' }));
  await until(() => issues.length === before + 2 && !files().length); // the issue is there a moment before the service lets go of its file
  r = await ask('GET');
  check('one GitHub refuses is put aside, and the next goes on', issues.length === before + 2 && r.o.failed === 1 && r.o.waiting === 0, r.o);
  await stop();

  // The owner's token script (where there is a bash with curl: Linux, and Git's on Windows).
  const has = spawnSync('bash', ['-c', 'command -v curl python3 >/dev/null && echo yes'], { encoding: 'utf8' });
  if (process.platform === 'win32' || !/yes/.test(has.stdout || '')) console.log('[inquiry] INFO the token script is tried on Linux only');
  else {
    const etc = path.join(TMP, 'etc');
    const put = (m, input) => new Promise((done) => {
      mode = m;
      const p = spawn('bash', [path.join(ROOT, 'relay', 'inquiry-token.sh')], { env: { ...process.env, INQUIRY_REPO: 'o/r', INQUIRY_API: `http://127.0.0.1:${gh.address().port}`, INQUIRY_ETC: etc, INQUIRY_SERVICE: '' } });
      let t = '';
      p.stdout.on('data', (d) => { t += d; }); p.stderr.on('data', (d) => { t += d; });
      p.on('close', (code) => done({ code, t, kept: fs.existsSync(path.join(etc, 'token')) }));
      p.stdin.end(input + '\n');
    });
    let x = await put('ok', 'hello');
    check('token script: something else is no token', x.code === 1 && !x.kept, x);
    x = await put('gone', TOKEN);
    check('token script: a repository the token does not see', x.code === 1 && /HTTP 404/.test(x.t) && !x.kept, x);
    x = await put('public', TOKEN);
    check('token script: a public repository is refused', x.code === 1 && /is public/.test(x.t) && !x.kept, x);
    x = await put('readonly', TOKEN);
    check('token script: a token that may not write issues', x.code === 1 && /HTTP 403/.test(x.t) && !x.kept, x);
    const n = issues.length;
    x = await put('ok', TOKEN);
    check('token script: kept for root alone, never shown, no issue made', x.code === 0 && x.kept && fs.readFileSync(path.join(etc, 'token'), 'utf8') === TOKEN + '\n'
      && (fs.statSync(path.join(etc, 'token')).mode & 0o777) === 0o600 && !x.t.includes(TOKEN) && issues.length === n, x);
    fs.rmSync(path.join(etc, 'token'));
    x = await put('ok', ` \x1b[200~${TOKEN}\x1b[201~\r`);
    check("token script: a terminal's marks around the pasted token are left out", x.code === 0 && x.kept && fs.readFileSync(path.join(etc, 'token'), 'utf8') === TOKEN + '\n', x);
  }
})().catch((e) => check('the test ran to its end', false, (e.stack || String(e)) + '\n' + out)).finally(async () => {
  await stop();
  gh.close(); gh.closeAllConnections();
  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(failed ? `[inquiry] ${failed} of ${count} FAILED` : `[inquiry] ALL PASS (${count})`);
  process.exit(failed ? 1 : 0);
});
