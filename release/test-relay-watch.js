'use strict';
// The relay's watch (relay/watch.js) in plain Node against a relay and a GitHub of its own on 127.0.0.1: what it takes
// for wrong, that one bad look tells nobody, the one issue opened and closed, and a person's issue left alone.
//
//   node release/test-relay-watch.js
const http = require('http');
const path = require('path');
const { spawn } = require('child_process');

let failed = 0, count = 0;
const check = (name, ok, more) => { count++; if (!ok) failed++; console.log(`[relay-watch] ${ok ? 'PASS' : 'FAIL'} ${name}${ok || !more ? '' : ' -- ' + more}`); };
const listen = (handler) => new Promise((r) => { const s = http.createServer(handler); s.listen(0, '127.0.0.1', () => r(s)); });
const body = (req) => new Promise((r) => { let t = ''; req.on('data', (d) => { t += d; }); req.on('end', () => r(t)); });

let mode = 'ok', looks = 0;
const QUIET = { ok: true, waiting: 0, oldest: 0, failed: 0, tokenDays: 200 };
let inquiries = QUIET; // what /inquiry says; null: not there
let turn = null; // what /turn says; null: a server that says 'limit', which is nobody's fault
const kept = new Map();
async function relay(req, res) {
  const t = await body(req), url = new URL(req.url, 'http://x'), end = (code, text) => { res.statusCode = code; res.end(text); };
  const ours = /^\/(mr[0-9a-f]{32})(\/sse)?$/.exec(url.pathname);
  if (req.method === 'POST' && req.headers.origin === 'null') looks++;
  if (mode === 'silent') return;
  if (mode === 'down' || (mode === 'once' && looks === 1)) return end(502, 'bad gateway');
  if (url.pathname === '/inquiry') return inquiries ? end(200, JSON.stringify(inquiries)) : end(502, '');
  if (url.pathname === '/turn') return turn === 404 ? end(404, '') : end(200, JSON.stringify(turn || { ok: false, why: 'limit' }));
  if (req.headers.origin !== 'null' && mode !== 'open') return end(403, 'This relay serves Pangmote only.');
  if (!ours) return end(404, 'Not found.');
  if (req.method === 'POST') { if (mode !== 'loses') kept.set(ours[1], t); return end(200, '{}'); }
  end(200, `event: message\ndata: ${JSON.stringify({ event: 'message', message: kept.get(ours[1]) || '' })}\n\n`);
}
// The watch runs on main's head commit twice an hour: a release must neither wait for it nor lose the CI jobs behind it.
async function gate() {
  const { ciPassed } = require('./build.js'), real = global.fetch;
  const run = (name, conclusion = 'success') => ({ name, conclusion, status: conclusion ? 'completed' : 'in_progress' });
  const jobs = ['checks', 'native', 'Windows self-test', 'Windows packaged app', 'Linux X11 self-test', 'Linux X11 packaged app', 'performance gate'].map((n) => run(n + ' (made up)'));
  const watch = Array.from({ length: 250 }, () => run('relay watch', 'failure'));
  const ask = async (all) => {
    global.fetch = async (u) => { const p = Number(new URL(u).searchParams.get('page')); return { ok: true, status: 200, json: async () => ({ check_runs: all.slice((p - 1) * 100, p * 100) }) }; };
    try { return await ciPassed('0'.repeat(40)); } finally { global.fetch = real; }
  };
  let c = await ask([run('relay watch', null), ...watch, ...jobs]);
  check('a release: the CI jobs are found behind 251 runs of the watch, whose own results do not count', c.ok, c.why);
  c = await ask([...watch, ...jobs, run('analyze', 'failure')]);
  check('a release: a failed job on the third page still stops it', !c.ok && /analyze: failure/.test(c.why), c.why);
  c = await ask(watch);
  check('a release: the watch alone is no CI', !c.ok && /has not run these jobs/.test(c.why), c.why);
  c = await ask(Array.from({ length: 4100 }, () => run('relay watch')));
  check('a release: more runs than are read stop it', !c.ok && /more check runs/.test(c.why), c.why);
}
const calls = [];
let issues = [];
async function github(req, res) {
  const t = await body(req), b = t ? JSON.parse(t) : null, url = new URL(req.url, 'http://x');
  calls.push({ method: req.method, path: url.pathname, creator: url.searchParams.get('creator'), auth: req.headers.authorization, body: b });
  let out = {};
  if (req.method === 'GET') out = issues.filter((i) => i.state === 'open');
  else if (req.method === 'POST' && url.pathname.endsWith('/issues')) { out = { number: 90 + issues.length, state: 'open', user: { login: 'github-actions[bot]' }, ...b }; issues.push(out); }
  else if (req.method === 'PATCH') { out = issues.find((i) => url.pathname.endsWith('/' + i.number)); Object.assign(out, b); }
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(out));
}

(async () => {
  const r = await listen(relay), g = await listen(github), gitHubPort = g.address().port;
  const run = (m, ...args) => new Promise((done) => {
    mode = m; looks = 0; calls.length = 0;
    const p = spawn(process.execPath, [path.join(__dirname, '..', 'relay', 'watch.js'), `--relay=http://127.0.0.1:${r.address().port}`, '--wait=50', '--timeout=400', ...args],
      { env: { ...process.env, GITHUB_API_URL: `http://127.0.0.1:${gitHubPort}`, GITHUB_REPOSITORY: 'o/r', GITHUB_REPOSITORY_OWNER: 'o', GITHUB_TOKEN: 'made-up' } });
    let text = '';
    p.stdout.on('data', (d) => { text += d; }); p.stderr.on('data', (d) => { text += d; });
    p.on('close', (code) => done({ code, text, calls: calls.slice(), looks }));
  });
  let x = await run('ok');
  check('a relay that works: one look, nothing said to GitHub, exit 0', x.code === 0 && x.looks === 1 && !x.calls.length, x.text);
  x = await run('once');
  check('one bad look is no outage', x.code === 0 && x.looks === 2, x.text);
  x = await run('loses');
  check('a message that does not arrive is found', x.code === 1 && /does not reach its subscriber/.test(x.text) && x.looks === 3, x.text);
  x = await run('open');
  check('a relay open to websites is found', x.code === 1 && /website is not turned away/.test(x.text), x.text);
  x = await run('silent');
  check('no answer at all is found, in time', x.code === 1 && /no answer in/.test(x.text), x.text);
  issues = [{ number: 7, title: 'The relay does not answer as it should', state: 'open', user: { login: 'somebody' } }];
  x = await run('down', '--issue');
  const made = issues[1];
  check('down: one issue about the relay, assigned to the owner and naming them, and the job does not fail', x.code === 0 && issues.length === 4 && issues[2].title === 'Inquiries do not arrive as they should' && /TURN/.test(issues[3].title) && made.assignees[0] === 'o' && made.body.startsWith('@o\n') && /HTTP 502/.test(made.body), x.text);
  check('the token goes to GitHub only', x.calls.every((c) => c.auth === 'Bearer made-up') && !/made-up/.test(x.text));
  x = await run('down', '--issue');
  check('still down: no second issue', x.code === 0 && issues.length === 4, x.text);
  x = await run('ok', '--issue');
  check('back: said and closed', x.code === 0 && made.state === 'closed' && x.calls.some((c) => c.path.endsWith('/comments')), x.text);
  check('a person\'s issue of the same title is left alone', issues[0].state === 'open' && !x.calls.some((c) => /\/7(\/|$)/.test(c.path)));
  issues = [];
  inquiries = { ok: false, waiting: 0, oldest: 0, failed: 0, tokenDays: null };
  x = await run('ok', '--issue');
  check('inquiries without a token yet: nothing to say', x.code === 0 && !issues.length, x.text);
  inquiries = { ...QUIET, waiting: 2, oldest: 11000 };
  x = await run('ok', '--issue');
  const stuck = issues[0];
  check('inquiries that do not get to GitHub: an issue of their own, which says that connections are not affected', issues.length === 1 && stuck.title === 'Inquiries do not arrive as they should'
    && /2 inquiries could not be handed to GitHub for 3 hours/.test(stuck.body) && /not affected/.test(stuck.body) && !/New connections may fail/.test(stuck.body), x.text);
  inquiries = null;
  x = await run('ok');
  check('inquiries that do not answer are found', x.code === 1 && /inquiries do not answer \(HTTP 502\)/.test(x.text), x.text);
  inquiries = { ...QUIET, tokenDays: 9 };
  x = await run('ok');
  check('a token about to end is found', x.code === 1 && /token ends in 9 days/.test(x.text), x.text);
  inquiries = QUIET;
  x = await run('ok', '--issue');
  check('... and the issue is closed once they do', stuck.state === 'closed' && issues.length === 1, x.text);
  issues = [];
  turn = { ok: false, why: 'month' };
  x = await run('ok', '--issue');
  const around = issues[0];
  check('the fallback closed for the rest of the month: an issue of its own, which says that direct connections go on', issues.length === 1 && /TURN/.test(around.title) && /this month's traffic is used up/.test(around.body) && /are not affected/.test(around.body), x.text);
  turn = { ok: true, ice: [{ urls: ['turn:127.0.0.1:1?transport=tcp'], username: 'made', credential: 'up' }] };
  x = await run('ok');
  check('a TURN server that does not answer is found', x.code === 1 && /turn:127\.0\.0\.1:1\?transport=tcp: /.test(x.text), x.text);
  turn = null;
  x = await run('ok', '--issue');
  check('... and the issue is closed once it does', around.state === 'closed', x.text);
  issues = [];
  x = await run('down', '--issue', '--drill');
  const drill = issues[issues.length - 1];
  check('a drill: an issue of its own that says so', issues.length === 1 && /^Drill:/.test(drill.title) && /A drill: nothing is wrong/.test(drill.body), x.text);
  x = await run('ok', '--issue');
  check('... which the watch itself leaves alone, and the drill closes', drill.state === 'open' && (await run('ok', '--issue', '--drill')).code === 0 && drill.state === 'closed', x.text);
  g.close(); g.closeAllConnections();
  await new Promise((d) => setTimeout(d, 50));
  x = await run('down', '--issue');
  check('GitHub out of reach: a warning, no failure', x.code === 0 && /::warning title=Relay watch::/.test(x.text), x.text);
  r.close(); r.closeAllConnections();
  await gate();
  console.log(failed ? `[relay-watch] ${failed} of ${count} FAILED` : `[relay-watch] ALL PASS (${count})`);
  process.exit(failed ? 1 : 0);
})();
