// The problem report (host/report.js) in plain Node: the log's tail, what scrub() takes out (keys, tokens, topics,
// one-time codes, the home folder, the account's and the computer's names, e-mail addresses, the ends of addresses)
// and what it must leave (versions, times, file:line, loopback), and make() keeping the report under its size.
// Made-up values only; addresses and folders are put together from parts (the leak scan takes written-out ones).
//   node release/test-report.js
'use strict';
const fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto');
const { tail, scrub, make, MAX } = require('../host/report');

let failed = 0, passed = 0;
const ok = (name, cond, extra) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  (' + extra + ')' : ''}`); if (cond) passed++; else failed++; };
const ip = (...p) => p.join('.');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pangmote-report-test-'));

try {
  // ---- tail ----
  const log = path.join(dir, 'host.log');
  fs.writeFileSync(log, Array.from({ length: 500 }, (_, i) => `line ${i + 1}`).join('\r\n') + '\r\n');
  const t = tail(log, 50);
  ok('tail: the last lines, CRLF taken off, no empty last line', t.length === 50 && t[0] === 'line 451' && t[49] === 'line 500', t[0] + ' .. ' + t[49]);
  const cut = tail(log, 1000, 100);
  ok('tail: read from the end only, a line cut by that left out', cut.length > 0 && cut.length < 20 && /^line \d+$/.test(cut[0]) && cut[cut.length - 1] === 'line 500', cut[0]);
  ok('tail: no file is no lines', Array.isArray(tail(path.join(dir, 'none.log'), 10)) && tail(path.join(dir, 'none.log'), 10).length === 0);
  fs.writeFileSync(path.join(dir, 'ko.log'), '한글 줄 하나\n두 번째 줄\n');
  ok('tail: Korean text comes back whole', tail(path.join(dir, 'ko.log'), 5).join('|') === '한글 줄 하나|두 번째 줄');

  // ---- scrub: what goes ----
  const key = crypto.randomBytes(32).toString('base64url');
  const token = crypto.randomBytes(32).toString('base64url');
  const topic = 'mr' + crypto.randomBytes(16).toString('hex');
  const home = ['C:', 'Users', 'Kim' + 'Test'].join('\\');
  const o = { secrets: [key], home, user: 'Kim' + 'Test', pc: 'DESKTOP-TEST01', win: true };
  const has = (s, x) => s.includes(x);
  let s = scrub(`key ${key} token ${token} topic ${topic}`, o);
  ok('the access key, a token and a relay topic are taken out', !has(s, key) && !has(s, token) && !has(s, topic) && has(s, '[secret]') && has(s, '[id]'), s);
  s = scrub('code 7K3M-Q9TB-W2HD typed 7k3mq9tbw2hd, 7k3m-q9tb-w2hd or 7K3MQ9TBW2HD', o);
  ok('a one-time code, shown or typed together, in either case, is taken out', !/7K3M|Q9TB|W2HD/i.test(s) && (s.match(/\[code\]/g) || []).length === 4, s);
  s = scrub(`${home}\\AppData\\Roaming\\my-remote-host\\host.log and ${home.replace(/\\/g, '/')}/x and ${home.replace(/\\/g, '\\\\')}\\\\y`, o);
  ok('the home folder, in each of its spellings, becomes ~', !/Kim/i.test(s) && (s.match(/~/g) || []).length === 3, s);
  s = scrub(['c:', 'users', 'kimtest', 'Desktop'].join('\\') + ' user KIMTEST on desktop-test01', o);
  ok('on Windows the names are compared without case', !/kimtest/i.test(s) && !/desktop-test01/i.test(s) && has(s, '[user]') && has(s, '[pc]'), s);
  s = scrub('from someone.name+tag@example.com', o);
  ok('an e-mail address is taken out', !has(s, 'someone') && has(s, '[email]'), s);
  s = scrub(`candidate ${ip(192, 168, 37, 201)} and ${ip(10, 4, 5, 6)}:7264 and ${ip(203, 0, 113, 9)}`, o);
  ok('IPv4 addresses keep only their first two parts', has(s, '192.168.x.x') && has(s, '10.4.x.x:7264') && has(s, '203.0.x.x') && !has(s, '37.201'), s);
  s = scrub('v6 2001:db8:85a3:8d3:1319:8a2e:370:7348 and fe80::1c2b:3d4e:5f60:7a8b%12', o);
  ok('IPv6 addresses keep only their first part', !has(s, '7348') && !has(s, '7a8b') && has(s, '2001:x:x') && has(s, 'fe80:x:x'), s);
  s = scrub('mdns 3f2a9c1e-7b4d-4e8f-a1c2-9d8e7f6a5b4c.local', o);
  ok('an mDNS name is taken out', !has(s, '9d8e7f6a5b4c') && has(s, '[id].local'), s);

  // ---- scrub: what stays ----
  const keep = 'Pangmote 0.16.3, Electron 45.3.4, Chrome/156.0.8078.100, Windows 10.0.19045.5737, at 12:34:56.789, ' +
    'host.js:1234:56, 2026-12-08T10:20:30.123Z, loopback 127.0.0.1, any 0.0.0.0, error 231, session 1, AV1 1920x1080 60fps';
  ok('versions, times, file:line, loopback and plain numbers stay', scrub(keep, o) === keep, scrub(keep, o));
  ok('a short word or a run of letters only is no id', scrub('abcdefghijklmnopqrstuvwxyzabcdef and capture_native_monitor_loop_closed', o) === 'abcdefghijklmnopqrstuvwxyzabcdef and capture_native_monitor_loop_closed');
  ok('without names given nothing is taken for one', scrub('user ab on pc x', {}) === 'user ab on pc x');
  ok('a secret shorter than 8 characters is not looked for (it would hit words)', scrub('the key is here', { secrets: ['the'] }) === 'the key is here');

  // ---- make ----
  const r = make(['Pangmote problem report', 'Version 0.16.3'], [['Settings', ['a: 1', 'b: 2']], ['Empty', ''], ['', 'no title: left out'], ['Log', [`token ${token}`, 'last line']]], o);
  ok('make: the head, each section under its title, an empty one says so, one without a title is left out',
    r.startsWith('Pangmote problem report\nVersion 0.16.3\n') && has(r, '\n== Settings ==\na: 1\nb: 2') && has(r, '== Empty ==\n(nothing)') && !has(r, 'no title') && has(r, '== Log ==\ntoken [id]\nlast line'), JSON.stringify(r.slice(0, 120)));
  ok('make: every section is scrubbed', !has(r, token));
  const big = Array.from({ length: 12000 }, (_, i) => `log line ${i + 1} with some words in it`);
  const r2 = make('Head', [['Settings', 'kept: yes'], ['Diagnostics', big.slice(0, 2000)], ['Log', big]], o);
  ok('make: a report over the limit stays under it', r2.length <= MAX, `${r2.length} of ${MAX}`);
  ok('make: the last section is cut from its start (the newest lines stay)', has(r2, '== Log ==\n(the start left out)\n') && r2.trimEnd().endsWith('log line 12000 with some words in it') && has(r2, 'kept: yes') && has(r2, '== Diagnostics ==\nlog line 1 '));
  const r3 = make('Head', [['A', big], ['B', big], ['C', big]], o);
  ok('make: sections before it give way too when it is not enough', r3.length <= MAX && has(r3, '== C ==\n(left out: the report is too long)') && has(r3, '== B ==\n(left out: the report is too long)') && has(r3, '== A ==\n(the start left out)\n'), `${r3.length}`);
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log(failed ? `\n${failed} FAILED, ${passed} passed` : `\nALL PASS (${passed})`);
process.exit(failed ? 1 : 0);
