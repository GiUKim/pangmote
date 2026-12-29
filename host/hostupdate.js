// An older host updated from the client (2026-12-29; the user's go-ahead for "호스트가 이전 버전입니다" with a button).
// Two PCs never have to run the same version: the host serves the page that controls it, so that always fits, and each PC
// takes its updates by itself. But a PC reached only from afar has nobody at its window to press "지금 업데이트", and its
// client could not see that one waits there. So the host tells its client which version it runs and which one its own
// updater found (app/updater.js: a release signed by the release key, never an older one), and the client may say "now".
// The client names no version and no address: it can only make this host do what its own window offers.
//
// offer(): what the client is told; run(): the update. Never for a one-time code or a QR pairing: those end with the
// host, so their client could not come back. Electron-free: release/test-hostupdate.js. In an isolated run (the
// self-test) T.update stands in for the updater, and nothing is fetched, installed or started again.
'use strict';

const T = { update: null, version: '', restart: null };
const VIAS = new Set(['key', 'device']);
const VERSION = /^\d{1,5}\.\d{1,5}\.\d{1,5}$/;
const parts = (v) => String(v).split('.').map(Number);
// Is a older than b? (False when either is no version.)
function older(a, b) {
  if (!VERSION.test(String(a)) || !VERSION.test(String(b))) return false;
  const x = parts(a), y = parts(b);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i];
  return false;
}

// o: { version (this host's), status (the updater's, or null), newer (a version the client app of this PC installed, which
// this host starts into once no session is on), via (the session's route), confirmNew, paired (the session gave its client a
// token) } -> { v, to ('' = nothing on offer), st ('offer' | 'busy': on its way already), ask }
// ask: this client comes back on the key with a new page, so the person at this PC has to allow it again.
function offer({ version, status, newer, via, confirmNew, paired }) {
  const o = { v: String(version || ''), to: '', st: '', ask: false };
  if (!VIAS.has(via)) return o;
  const a = status && status.available;
  if (newer && older(version, newer)) { o.to = newer; o.st = 'offer'; }
  else if (a && a.kind === 'bundle' && older(version, a.version) && ['available', 'checking', 'downloading', 'ready'].includes(status.state)) {
    o.to = a.version;
    // A required one installs by itself and then waits for the session to end: its client may say "now" at any time.
    o.st = a.required || status.state === 'available' || status.state === 'checking' ? 'offer' : 'busy';
  }
  o.ask = !!o.to && via === 'key' && !!confirmNew && !paired;
  return o;
}

// Installs what is on offer and starts the host again. Rejects when there is nothing or it failed (the host goes on).
async function run({ update, newer, restart }) {
  if (newer) return restart(); // installed already: only the restart is missing
  if (!update) throw new Error('no updater');
  if (update.status().state === 'checking') await update.check();
  const s = update.status(), a = s.available;
  if (!a || a.kind !== 'bundle') throw new Error('nothing on offer');
  if (s.state === 'ready') return restart();
  const installed = update.install(); // an ordinary one starts the host again by itself
  if (!a.required) return installed;
  let off = null;
  const ready = new Promise((r) => { off = update.onChange((x) => { if (x.state === 'ready') r(); }); });
  if (update.status().state === 'ready') { off(); return restart(); }
  try { await Promise.race([ready, installed]); } finally { off(); }
  return restart();
}

module.exports = { offer, run, older, T };
