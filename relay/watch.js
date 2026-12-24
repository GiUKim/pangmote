'use strict';
// Does the relay do what Pangmote needs of it? Asked from outside, as the apps ask it: a message published on a
// topic of Pangmote's form comes back to a subscriber, a website is turned away, the certificate is not about to end.
//
//   node relay/watch.js              says so and ends with 1 when something is wrong
//   node relay/watch.js --issue      in GitHub Actions (.github/workflows/relay-watch.yml): opens an issue when it is
//                                    wrong three times in a row, closes it when it is right again; never fails.
//                                    The inquiries (inquiry.py) and the TURN server on the same machine have issues of
//                                    their own
//   --drill                          the issue says that it is only a trial of the alert (its own title, so that a real
//                                    outage meanwhile opens its own); the workflow's `drill` runs it with a relay that is none
//
// What is sent is a random word on a random topic: nothing of anybody's.
const https = require('https');
const http = require('http');
const crypto = require('crypto');
const turncheck = require('./turncheck');

const arg = (name, def) => { const a = process.argv.find((x) => x.startsWith(`--${name}=`)); return a ? a.slice(name.length + 3) : def; };
const RELAY = arg('relay', 'https://relay.pangmote.com');
const DRILL = process.argv.includes('--drill');
const TITLE = DRILL ? 'Drill: trying out the alert about the relay (nothing is wrong)' : 'The relay does not answer as it should';
const TITLE_INQUIRY = 'Inquiries do not arrive as they should';
const TITLE_TURN = 'The fallback for blocked networks (TURN) does not work as it should';
const CERT_DAYS = 14; // Caddy renews a 90-day certificate 30 days before its end
const TIMEOUT = Number(arg('timeout', 15000)), WAIT = Number(arg('wait', 40000));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function ask(method, path, origin, body) {
  return new Promise((resolve, reject) => {
    const url = new URL(path, RELAY);
    const req = (url.protocol === 'https:' ? https : http).request(url, { method, headers: { Origin: origin }, agent: false }, (res) => {
      const cert = res.socket.getPeerCertificate ? res.socket.getPeerCertificate() : null;
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { text += d; });
      res.on('end', () => { clearTimeout(timer); resolve({ status: res.statusCode, text, certEnds: cert && cert.valid_to ? Date.parse(cert.valid_to) : 0 }); });
    });
    const timer = setTimeout(() => req.destroy(new Error(`no answer in ${TIMEOUT / 1000} s`)), TIMEOUT);
    req.on('error', (e) => { clearTimeout(timer); reject(e); });
    req.end(body);
  });
}

// What is wrong, in words; an empty list when nothing is.
async function look() {
  const topic = 'mr' + crypto.randomBytes(16).toString('hex'), word = crypto.randomBytes(12).toString('hex');
  const wrong = [];
  try {
    const put = await ask('POST', `/${topic}`, 'null', word);
    if (put.status !== 200) return [`a message is refused (HTTP ${put.status})`];
    const got = await ask('GET', `/${topic}/sse?poll=1&since=all`, 'null');
    if (got.status !== 200) wrong.push(`a subscription is refused (HTTP ${got.status})`);
    else if (!got.text.includes(word)) wrong.push('a message does not reach its subscriber');
    const site = await ask('POST', `/${topic}`, 'https://example.com', word);
    if (site.status !== 403) wrong.push(`a website is not turned away (HTTP ${site.status} instead of 403)`);
    const days = Math.floor((put.certEnds - Date.now()) / 86400000);
    if (put.certEnds && days < CERT_DAYS) wrong.push(`the certificate ends in ${days} days and was not renewed`);
  } catch (e) { wrong.push(`no connection (${e.code || e.message})`); }
  return wrong;
}

// The inquiries: do they answer, and does what was sent become issues? How many wait, and for how long, is all that is
// asked; until the owner has put a token in (ok: false, nothing waiting) there is nothing to say.
async function lookInquiry() {
  if (DRILL) return [];
  try {
    const got = await ask('GET', '/inquiry', 'null');
    if (got.status !== 200) return [`the inquiries do not answer (HTTP ${got.status})`];
    const s = JSON.parse(got.text), wrong = [];
    if (s.waiting && s.oldest > 7200) wrong.push(`${s.waiting} inquiries could not be handed to GitHub for ${Math.floor(s.oldest / 3600)} hours`);
    if (s.failed) wrong.push(`GitHub refused ${s.failed} inquiries within a day: they lie in the service's folder for a month`);
    if (s.tokenDays !== null && s.tokenDays < 14) wrong.push(`the token ends in ${s.tokenDays} days`);
    return wrong;
  } catch (e) { return [`the inquiries do not answer (${e.code || e.message})`]; }
}

// The TURN server, tried as two PCs would use it: a name and password, a place each, a word from one to the other, and no
// way to anywhere else.
async function lookTurn() {
  if (DRILL) return [];
  try {
    const got = await ask('GET', '/turn', 'null');
    if (got.status !== 200) return [`no name and password are handed out (HTTP ${got.status})`];
    const s = JSON.parse(got.text), wrong = [];
    if (!s.ok) return s.why === 'limit' ? [] : [s.why === 'month' || s.why === 'day' ? `its share of this ${s.why}'s traffic is used up: it is closed until the next (relay/turn-guard.sh)` : `it does not run (${s.why})`];
    for (const e of s.ice) for (const url of e.urls) for (const w of await turncheck.check(url, e.username, e.credential)) wrong.push(`${url}: ${w}`);
    return wrong;
  } catch (e) { return [`no name and password are handed out (${e.code || e.message})`]; }
}

// Three looks in a row: a restart for updates (some twenty seconds) or one lost packet is nothing to tell anybody.
async function lookAgain(look) {
  let wrong = [];
  for (let i = 0; i < 3; i++) {
    if (i) await sleep(WAIT);
    wrong = await look();
    console.log(`${new Date().toISOString()} ${wrong.length ? wrong.join('; ') : 'ok'}`);
    if (!wrong.length) break;
  }
  return wrong;
}

async function github(method, path, body) {
  const res = await fetch((process.env.GITHUB_API_URL || 'https://api.github.com') + `/repos/${process.env.GITHUB_REPOSITORY}${path}`, {
    method, body: body && JSON.stringify(body),
    headers: { Authorization: `Bearer ${process.env.GITHUB_TOKEN}`, Accept: 'application/vnd.github+json', 'User-Agent': 'pangmote-relay-watch' } });
  if (!res.ok) throw new Error(`GitHub answered ${res.status} to ${method} ${path}`);
  return res.json();
}
async function tell(TITLE, wrong) {
  // Only an issue this workflow opened itself is its own to close: a person's of the same title is left alone.
  const open = (await github('GET', '/issues?state=open&per_page=100&creator=' + encodeURIComponent('github-actions[bot]')))
    .find((i) => i.title === TITLE && i.user && i.user.login === 'github-actions[bot]');
  if (wrong.length && !open) {
    const owner = process.env.GITHUB_REPOSITORY_OWNER;
    const i = await github('POST', '/issues', { title: TITLE, assignees: [owner], body:
      `@${owner}\n\n` + (DRILL ? '**시험입니다. 알림이 도착하는지 보려고 만든 이슈이고, 중계 서버는 정상입니다. / A drill: nothing is wrong.** 실제 장애라면 아래처럼 나옵니다.\n\n' : '')
      + (TITLE === TITLE_INQUIRY ? '문의 접수를 세 번 연달아 확인했지만 정상이 아니었습니다. 원격 접속에는 영향이 없습니다.\n\nInquiries were looked at three times in a row and were not right. Remote connections are not affected.\n\n'
      : TITLE === TITLE_TURN ? '직접 연결이 막힌 PC들이 거쳐 가는 예비 중계(TURN)를 세 번 연달아 확인했지만 정상이 아니었습니다. 직접 연결되는 대부분의 접속에는 영향이 없습니다.\n\nThe fallback for PCs that cannot reach each other directly was tried three times in a row and was not right. Direct connections, nearly all of them, are not affected.\n\n'
      : `중계 서버를 세 번 연달아 확인했지만 정상이 아니었습니다. 이 상태가 이어지는 동안에는 새로 접속하지 못할 수 있습니다(이미 연결된 원격 화면과 같은 망 접속은 그대로입니다).\n\n`
      + `The relay was asked three times in a row and was not right. New connections may fail while this lasts (sessions already up and connections on the same network go on).\n\n`)
      + wrong.map((w) => `- ${w}`).join('\n') + '\n\nWhere to look: `relay/README.md`, "When it is down". This issue closes itself once all is right again.' });
    console.log(`issue #${i.number} opened`);
  } else if (!wrong.length && open) {
    await github('POST', `/issues/${open.number}/comments`, { body: DRILL ? '시험을 마쳤습니다. / The drill is over.' : '다시 정상입니다. / All is right again.' });
    await github('PATCH', `/issues/${open.number}`, { state: 'closed', state_reason: 'completed' });
    console.log(`issue #${open.number} closed`);
  }
}

(async () => {
  const relay = await lookAgain(look), inquiry = await lookAgain(lookInquiry), turn = await lookAgain(lookTurn), wrong = [...relay, ...inquiry, ...turn];
  if (!process.argv.includes('--issue')) process.exit(wrong.length ? 1 : 0);
  if (wrong.length) console.log(`::warning title=Relay::${wrong.join('; ')}`);
  await tell(TITLE, relay);
  if (!DRILL) { await tell(TITLE_INQUIRY, inquiry); await tell(TITLE_TURN, turn); }
})().catch((e) => { console.log(`::warning title=Relay watch::${e.message}`); process.exit(process.argv.includes('--issue') ? 0 : 1); });
