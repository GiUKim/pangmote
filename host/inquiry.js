'use strict';
// An inquiry sent from the host window's problem report (host.js, "개발자에게 보내기"): what the person wrote, their
// e-mail address if they left one, and the report exactly as it was shown. It goes to Pangmote's own server
// (relay/inquiry.py), whichever relay this host uses, and only when the person pressed the button: nothing here runs by
// itself, not even a look at whether the server is there. An isolated run has no address to send to (T.url).
// Electron-free, so release/test-inquiry.js runs it in plain Node.

const URL = 'https://relay.pangmote.com/inquiry';
const T = { url: null }; // an isolated run's stand-in ('' : nowhere)
const WHY = new Set(['text', 'email', 'size', 'limit', 'off']);

// o: { from, text, email, report, lang, app, os } -> { ok: true, id } or { ok: false, why }: 'text' | 'email' | 'size' |
// 'limit' | 'off' (not taken now) | 'net' (no answer)
async function send(o, fetchFn, ms = 60000) {
  const url = T.url === null ? URL : T.url;
  if (!url) return { ok: false, why: 'off' };
  const str = (v, n) => String(v == null ? '' : v).slice(0, n);
  const body = JSON.stringify({ from: o.from, text: str(o.text, 20000), email: str(o.email, 500), report: str(o.report, 400000), lang: str(o.lang, 12), app: str(o.app, 40), os: str(o.os, 80) });
  try {
    const res = await fetchFn(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, signal: AbortSignal.timeout(ms) });
    const a = await res.json().catch(() => null);
    if (res.ok && a && a.ok === true && /^PM-[0-9A-Z]{6}$/.test(a.id)) return { ok: true, id: a.id };
    return { ok: false, why: a && WHY.has(a.why) ? a.why : res.status === 413 ? 'size' : 'off' };
  } catch { return { ok: false, why: 'net' }; }
}

module.exports = { send, URL, T };
