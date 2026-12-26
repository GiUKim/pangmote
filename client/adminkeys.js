// This app's keys for administrator windows on Windows hosts (host/adminchan.js): one key pair for each PC of the list,
// and that PC's own public key as first seen (`pc`), so that a changed one is noticed. In admin.json in the app's profile;
// the private half only as the system's store made it (see hosts.js), and no function here hands it to a page. A file of
// its own: versions from before 2026-12-26 rewrite tokens.json and hosts.json with the fields they know.
// Electron-free (release/test-hosts.js); `crypt` as in hosts.js.
'use strict';
const fs = require('fs');
const path = require('path');
const chan = require('../host/adminchan');

const validId = (id) => typeof id === 'string' && /^[0-9a-f]{12}$/.test(id);

function create({ file, crypt }) {
  let apps = null; // entry id -> { pub, dEnc, pc }; null: not read (yet), and then never written over
  function load() {
    if (apps) return true;
    let t;
    try { t = fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') return false; apps = {}; return true; }
    apps = {};
    let j = null;
    try { j = JSON.parse(t); } catch { try { fs.copyFileSync(file, file + '.bad-' + Date.now()); } catch {} }
    for (const [id, a] of Object.entries((j && j.apps) || {})) {
      if (validId(id) && a && chan.validPub(a.pub) && typeof a.dEnc === 'string' && a.dEnc) apps[id] = { pub: a.pub, dEnc: a.dEnc, pc: chan.validPub(a.pc) ? a.pc : '' };
    }
    return true;
  }
  function save() {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file + '.tmp', JSON.stringify({ v: 1, apps }, null, 1) + '\n', { mode: 0o600 });
    fs.renameSync(file + '.tmp', file);
  }
  const making = new Map(); // one new key at a time for an entry
  async function own(id) {
    if (!validId(id) || !load()) return null;
    if (apps[id]) return apps[id];
    if (!making.has(id)) {
      making.set(id, (async () => {
        if (!(await crypt.ready())) return null;
        const k = chan.newKey(), dEnc = await crypt.encrypt(k.d);
        if ((await crypt.decrypt(dEnc)) !== k.d) return null; // never keep what cannot be read back
        apps[id] = { pub: k.pub, dEnc, pc: '' };
        save();
        return apps[id];
      })().finally(() => making.delete(id)));
    }
    return making.get(id);
  }
  return {
    // This app's public key for that PC (made when first asked), or null.
    async pub(id) { const a = await own(id).catch(() => null); return a ? a.pub : null; },
    // A new hello: { bytes, ... } for answered(), or null.
    async hello(id) {
      try { const a = await own(id); return a ? chan.hello({ pub: a.pub, d: await crypt.decrypt(a.dEnc) }) : null; } catch { return null; }
    },
    // The helper's answer: { ok: true, up, down } (the keys of this channel), or { ok: false, why }. `changed`: asked when
    // the PC's own key is another than before (-> whether to go on with the new one).
    async answered(id, h, bytes, changed) {
      const r = h ? chan.answered(h, bytes) : { ok: false, why: 'bad' }, a = apps && apps[id];
      if (!r.ok) return r;
      if (!a) return { ok: false, why: 'bad' };
      if (a.pc !== r.pc) {
        if (a.pc && !(await changed())) return { ok: false, why: 'changed' };
        a.pc = r.pc;
        try { save(); } catch {}
      }
      return { ok: true, up: r.up, down: r.down };
    },
    // The PC was given a new access key: its own key may be another one now, and a key pair of ours that can no longer be
    // read is made anew.
    async renew(id) {
      if (!load() || !apps[id]) return;
      try { await crypt.decrypt(apps[id].dEnc); apps[id].pc = ''; } catch { delete apps[id]; }
      try { save(); } catch {}
    },
    // The PC left the list.
    forget(id) { if (load() && apps[id]) { delete apps[id]; try { save(); } catch {} } },
  };
}
module.exports = { create };
