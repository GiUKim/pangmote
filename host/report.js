// The problem report: what a person sends when something does not work (the host window's 문제 보고서 button, the
// tray, and the client's 진단, which asks the host for it over the session's channel). Plain text in English, made
// for whoever helps: versions, the system, the settings that matter, the lock screen helper's view of things, the
// last measurements and the tail of the host's own log.
//
// It must hold nothing that lets anyone in or says who the person is: the access key, device tokens, one-time codes
// and relay topics never are in host.log (see main.js), and on top of that everything goes through scrub(), which
// takes out long random strings (keys, tokens, topics, hashes, mDNS names), one-time codes, the home folder, the
// account's and the computer's names, e-mail addresses and the last two parts of IPv4 addresses (the last parts of
// IPv6 ones). The window shows the whole text before it is copied, saved or, when the person
// presses "개발자에게 보내기" (inquiry.js), sent; nothing sends it by itself.
// Electron-free, so release/test-report.js runs it in plain Node.
'use strict';
const fs = require('fs');

const MAX = 200 * 1024; // the whole report, in characters (it also goes to the client in one data channel message)

// The last `lines` lines of a text file (at most `bytes` read from its end; a line cut by that is left out). -> [] when
// there is no such file.
function tail(file, lines, bytes = 256 * 1024) {
  let fd = -1;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size, n = Math.min(size, bytes), buf = Buffer.alloc(n);
    fs.readSync(fd, buf, 0, n, size - n);
    let text = buf.toString('utf8');
    if (n < size) text = text.slice(text.indexOf('\n') + 1);
    const all = text.split(/\r?\n/);
    if (all.length && all[all.length - 1] === '') all.pop();
    return all.slice(-lines);
  } catch { return []; } finally { if (fd >= 0) try { fs.closeSync(fd); } catch {} }
}

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const ipv4 = (m, a, b, c, d) => {
  const p = [a, b, c, d].map(Number);
  if (p.some((x) => x > 255) || p[0] === 127 || p.every((x) => x === 0)) return m; // not an address (a version), loopback, any
  return `${a}.${b}.x.x`;
};
// o: { secrets: [strings], home, user, pc, win } (win: names compared without case, as Windows does)
function scrub(text, o = {}) {
  let s = String(text);
  for (const x of o.secrets || []) if (typeof x === 'string' && x.length >= 8) s = s.split(x).join('[secret]');
  const flags = o.win ? 'gi' : 'g';
  if (o.home && o.home.length >= 3) {
    const forms = new Set([o.home, o.home.replace(/\\/g, '/'), o.home.replace(/\\/g, '\\\\')]);
    for (const f of [...forms].sort((a, b) => b.length - a.length)) s = s.replace(new RegExp(esc(f), flags), '~');
  }
  if (o.user && o.user.length >= 4) s = s.replace(new RegExp(esc(o.user), flags), '[user]');
  if (o.pc && o.pc.length >= 3) s = s.replace(new RegExp(esc(o.pc), 'gi'), '[pc]');
  s = s.replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '[email]');
  // A one-time code as shown (XXXX-XXXX-XXXX) or typed together, in either case (it is typed in lower case too), before
  // the long strings; only standing alone (a code in a longer run, a UUID's parts, goes with that run below).
  s = s.replace(/(?<![\w-])[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}(?![\w-])/gi, '[code]');
  s = s.replace(/(?<![\w-])(?=[0-9A-HJKMNP-TV-Z]*\d)(?=[0-9A-HJKMNP-TV-Z]*[A-Z])[0-9A-HJKMNP-TV-Z]{12}(?![\w-])/gi, '[code]');
  // Keys and tokens (43 characters of base64url), relay topics ('mr' + 32 hex), hashes, mDNS names: any run of 24 or more
  // such characters with a digit and a letter in it.
  s = s.replace(/[A-Za-z0-9_-]{24,}/g, (m) => (/\d/.test(m) && /[A-Za-z]/.test(m) ? '[id]' : m));
  s = s.replace(/\b(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\b/g, ipv4);
  // IPv6, with "::" or at least four colons (a time of day has two, file:line:column three with a letter before).
  s = s.replace(/(?<![\w:.])([0-9a-f]{1,4})((?::[0-9a-f]{0,4}){2,7})(?![\w:])/gi, (m, first, rest) => (m.includes('::') || (rest.match(/:/g) || []).length >= 4 ? first + ':x:x' : m));
  return s;
}

// sections: [[title, string | string[]], ...] -> the report, scrubbed; a section that would pass MAX is cut from its
// start (the newest lines of a log are at its end), the last section first.
function make(head, sections, o) {
  const body = (x) => (Array.isArray(x) ? x.join('\n') : String(x == null ? '' : x)).replace(/\s+$/, '');
  const parts = sections.filter((x) => x && x[0]).map(([title, text]) => ({ title, text: scrub(body(text) || '(nothing)', o) }));
  const top = scrub(body(head), o);
  const size = () => top.length + parts.reduce((n, p) => n + p.title.length + p.text.length + 12, 0);
  for (let i = parts.length - 1; i >= 0 && size() > MAX; i--) {
    const over = size() - MAX, p = parts[i];
    if (over >= p.text.length) p.text = '(left out: the report is too long)';
    else { const cut = p.text.slice(over + 40); p.text = '(the start left out)\n' + cut.slice(cut.indexOf('\n') + 1); }
  }
  return [top, ...parts.map((p) => `\n== ${p.title} ==\n${p.text}`)].join('\n') + '\n';
}

module.exports = { tail, scrub, make, MAX };
