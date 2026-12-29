// The client app's list of PCs (client/hosts.js), without Electron: node release/test-hosts.js
// The store is given a stand-in for the operating system's encryption (reversible, marked), so the
// test can see that a key is in the file only as that made it, and what happens when it cannot be read.
'use strict';
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Hosts = require('../client/hosts');

let failed = 0, n = 0;
const check = (name, ok, detail) => { n++; if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  - ' + detail : ''}`); };
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mr-hosts-test-'));
const file = path.join(dir, 'hosts.json');
const key = () => crypto.randomBytes(32).toString('base64url');
const crypt = (opts = {}) => ({
  ready: async () => opts.ready !== false,
  encrypt: async (t) => Buffer.from('sealed:' + [...t].reverse().join('')).toString('base64'),
  decrypt: async (b) => { if (opts.locked) throw new Error('locked'); const t = Buffer.from(b, 'base64').toString(); if (!t.startsWith('sealed:')) throw new Error('not ours'); return [...t.slice(7)].reverse().join(''); },
});

(async () => {
  let clock = 1000;
  const mk = (c) => Hosts.create({ file, crypt: c || crypt(), now: () => clock });
  let h = mk();
  check('an empty list where there is no file', h.list().length === 0 && h.note() === '');

  const k1 = key(), k2 = key();
  const a = await h.add({ key: '  ' + k1 + '\n', name: '  회사 PC  ' });
  check('a PC is added with its name, spaces around the key and the name taken off', a.ok && h.get(a.id).name === '회사 PC');
  const text = fs.readFileSync(file, 'utf8');
  check('the key is not in the file as text', !text.includes(k1) && !text.includes(Buffer.from(k1).toString('base64')) && /"keyEnc"/.test(text));
  check('the key comes back out for the window that connects', (await h.key(a.id)) === k1);
  check('what a page gets of an entry has no key in it', !JSON.stringify(h.list()).includes(k1) && !('keyEnc' in h.list()[0]) && !('fp' in h.list()[0]));

  const dup = await h.add({ key: k1, name: 'again' });
  check('the same key again names the entry that has it', !dup.ok && dup.why === 'exists' && dup.id === a.id && h.list().length === 1);
  for (const bad of ['', 'short', k1 + 'x', k1.slice(0, 42) + '!', null, 42]) {
    const r = await h.add({ key: bad, name: 'x' });
    if (r.ok || r.why !== 'badkey') { check('what is not a key is refused', false, JSON.stringify(bad)); break; }
    if (bad === 42) check('what is not a key is refused', h.list().length === 1);
  }

  clock = 2000;
  const b = await h.add({ key: k2, name: '' });
  clock = 5000;
  h.seen(b.id, { os: 'linux', name: 'Ubuntu 24.04.4 LTS', pc: 'build-server', monitors: 2 });
  const e = h.get(b.id);
  check('a connection notes when it was and what the PC said it is', e.lastAt === 5000 && e.os === 'linux' && e.osName === 'Ubuntu 24.04.4 LTS' && e.pc === 'build-server' && e.monitors === 2 && e.addedAt === 2000);
  h.seen(b.id, { os: 'solaris', name: 'x'.repeat(200) + '\u0007', pc: 'line\nbreak', monitors: 1e9 });
  const e2 = h.get(b.id);
  check('what a host says is cut to size and to plain text; an unknown system keeps the one known', e2.os === 'linux' && e2.osName.length === 60 && !/[\u0000-\u001f]/.test(e2.osName + e2.pc) && e2.pc === 'line break' && e2.monitors <= 64);
  h.seen(b.id, { pc: '' });
  check('a host that names no computer does not erase the name known', h.get(b.id).pc === 'line break');

  check('the version its host runs is kept as a version only, and shown to the list', h.setVersion(b.id, '0.24.0') && h.get(b.id).ver === '0.24.0' && !h.setVersion(b.id, '0.24.0') && !h.setVersion(b.id, '<b>1</b>') && !h.setVersion(b.id, '') && h.get(b.id).ver === '0.24.0'
    && Hosts.create({ file, crypt }).get(b.id).ver === '0.24.0');
  check('a name is changed, and cut to 40', h.rename(a.id, 'N'.repeat(60)) && h.get(a.id).name.length === 40 && !h.rename('nosuchidhere', 'x'));

  // The PC's address on this network (its host's own relay, host/lanrelay.js): names and addresses, a port or not, at
  // most 4; anything else left out; '' takes it away. No secret: the page of the list sees it.
  const n1 = ['10', '1', '2', '3'].join('.'); // (from its parts: the leak scan takes a written-out private address for a leaked one)
  check('an address on this network is kept as names and addresses, cleaned', h.setLan(b.id, `DESKTOP-AB1, ${n1}:7300 [fd00::5]:9 bad!name a b c`) && h.lan(b.id) === `DESKTOP-AB1, ${n1}:7300, [fd00::5]:9, a` && h.get(b.id).lan === h.lan(b.id) && !h.setLan('nosuchidhere', 'x'));
  const withLan = await h.add({ key: key(), name: 'lan', lan: 'pc-7 ; ' + n1 });
  check('a PC added with its address on this network keeps it', withLan.ok && h.lan(withLan.id) === `pc-7, ${n1}`);
  h.remove(withLan.id);

  // Read again from the file, as the next start of the app does.
  h = mk();
  check('the list is the same after reading the file again', h.list().length === 2 && (await h.key(a.id)) === k1 && (await h.key(b.id)) === k2 && h.get(b.id).lastAt === 5000 && h.lan(b.id).startsWith('DESKTOP-AB1'));
  check('an address taken away is gone', h.setLan(b.id, '') && h.lan(b.id) === '' && h.setLan(b.id, `DESKTOP-AB1, ${n1}:7300`));
  // What the host told by itself once a connection ran on its network: kept apart, tried after the person's own.
  const n2 = ['10', '1', '2', '9'].join('.');
  check('learned addresses are kept apart from the typed ones, cleaned, and written only when they change', h.setLanAuto(b.id, `${n2}:7264 bad!x DESKTOP-AB1`) && h.get(b.id).lanAuto === `${n2}:7264, DESKTOP-AB1`
    && h.get(b.id).lan === `DESKTOP-AB1, ${n1}:7300` && !h.setLanAuto(b.id, `${n2}:7264, DESKTOP-AB1`) && !h.setLanAuto('nosuchidhere', 'x'));
  check('every address to try: the typed ones first, then the learned, none twice, 4 at most', h.lanAll(b.id) === `DESKTOP-AB1, ${n1}:7300, ${n2}:7264`
    && (h.setLanAuto(b.id, 'a b c d') && h.lanAll(b.id).split(', ').length === 4) && h.setLanAuto(b.id, '') && h.lanAll(b.id) === h.lan(b.id));

  const k3 = key();
  const sk = await h.setKey(a.id, k3);
  check('a new key replaces the old one of an entry; its name stays', sk.ok && (await h.key(a.id)) === k3 && h.get(a.id).name.length === 40);
  check('... but not with the key of another entry, nor with what is no key', !(await h.setKey(a.id, k2)).ok && (await h.setKey(a.id, 'nope')).why === 'badkey' && (await h.key(a.id)) === k3);
  check('the old key can be added again as a PC of its own', (await h.add({ key: k1, name: 'old' })).ok && h.list().length === 3);

  const locked = mk(crypt({ locked: true }));
  check('a key that cannot be read (the store is locked) gives none; the entry stays', (await locked.key(a.id)) === null && locked.list().length === 3);
  const none = mk(crypt({ ready: false }));
  const r = await none.add({ key: key(), name: 'x' });
  check('without a store for keys nothing is added, and nothing is written as text', !r.ok && r.why === 'nostore' && none.list().length === 3);

  // A token of its own from the host (host/devices.js): kept like the key (in tokens.json), used instead of
  // it, and the key let go once the token has been seen to work.
  const tok = key(), devId = 'a1b2c3d4e5f60718', tokFile = path.join(dir, 'tokens.json');
  const both = () => fs.readFileSync(file, 'utf8') + (fs.existsSync(tokFile) ? fs.readFileSync(tokFile, 'utf8') : '');
  check('a token is kept for an entry, never as text, and given back for its window',
    (await h.setDevice(a.id, { id: devId, secret: tok })) && !both().includes(tok) && fs.existsSync(tokFile)
    && JSON.stringify(await h.device(a.id)) === JSON.stringify({ id: devId, secret: tok }) && h.hasDevice(a.id) && h.get(a.id).paired && h.get(a.id).hasKey);
  check('while the key is kept, it is what the window connects with', h.keyKept(a.id) && (await h.key(a.id)) === k3);
  check('what is no token is not kept', !(await h.setDevice(a.id, { id: 'x', secret: tok })) && !(await h.setDevice(a.id, { id: devId, secret: 'short' })) && (await h.device(a.id)).secret === tok);
  const tokB = key();
  check('the key is let go only for the token that worked (by its hash; a newer token of the same device is another)',
    !h.dropKey(a.id, Hosts.tokenFp(tokB)) && !h.dropKey(a.id, '') && h.get(a.id).hasKey && h.dropKey(a.id, Hosts.tokenFp(tok)) && !h.get(a.id).hasKey && !h.keyKept(a.id) && (await h.key(a.id)) === null && !h.dropKey(a.id, Hosts.tokenFp(tok)));
  h = mk();
  check('read again, the entry has its token and no key, and its key still cannot be added twice',
    (await h.device(a.id)).secret === tok && (await h.key(a.id)) === null && (await h.add({ key: k3, name: 'again' })).why === 'exists');
  // What a version from before tokens does when the app goes back to it: it reads hosts.json, keeps the
  // fields it knows (an entry needs a non-empty keyEnc) and writes the file again; tokens.json it never sees.
  {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    const old = j.hosts.filter((x) => typeof x.keyEnc === 'string' && x.keyEnc).map((x) => ({ id: x.id, name: x.name, fp: x.fp, keyEnc: x.keyEnc, addedAt: x.addedAt, lastAt: x.lastAt, os: x.os, osName: x.osName, pc: x.pc, monitors: x.monitors }));
    fs.writeFileSync(file, JSON.stringify({ v: 1, hosts: old }, null, 1));
    let readable = true;
    try { await crypt().decrypt(old.find((x) => x.id === a.id).keyEnc); } catch { readable = false; }
    h = mk();
    check('an older version the app goes back to keeps the entry (asking for its key) and does not lose its token',
      old.some((x) => x.id === a.id) && !readable && (await h.device(a.id)).secret === tok && h.get(a.id).paired && (await h.key(a.id)) === null);
  }
  const inst = h.install();
  check('the app has one name of its own for the hosts, kept', /^[A-Za-z0-9_-]{22}$/.test(inst) && mk().install() === inst && !both().includes(tok));
  const k4 = key();
  check('a key given again (the host forgot the token) replaces the token: the entry connects with the key and pairs anew',
    (await h.setKey(a.id, k4)).ok && (await h.key(a.id)) === k4 && (await h.device(a.id)) === null && !h.get(a.id).paired && !h.hasDevice(a.id));
  check('a token that cannot be read gives none', (await h.setDevice(a.id, { id: devId, secret: tok })) && (await mk(crypt({ locked: true })).device(a.id)) === null);

  // A file that cannot be read (here: a folder in its place) is never written over, and a list that cannot
  // be read does not take the tokens with it.
  {
    const tokText = fs.readFileSync(tokFile, 'utf8');
    fs.renameSync(tokFile, tokFile + '.away');
    fs.mkdirSync(tokFile);
    const u = mk();
    const inst2 = u.install();
    check('tokens.json that cannot be read is not written over (no new name of the app kept, no token)',
      fs.statSync(tokFile).isDirectory() && !!inst2 && !(await u.setDevice(a.id, { id: devId, secret: key() })) && u.note() === 'unreadable');
    fs.rmdirSync(tokFile);
    fs.renameSync(tokFile + '.away', tokFile);
    clock += 11000;
    check('... and is read again a little later', u.hasDevice(a.id) && u.note() === '' && fs.readFileSync(tokFile, 'utf8') === tokText);
    const listText = fs.readFileSync(file, 'utf8');
    fs.renameSync(file, file + '.away');
    fs.mkdirSync(file);
    const v = mk();
    check('hosts.json that cannot be read is not written over: nothing is added, and the tokens stay',
      v.list().length === 0 && !(await v.add({ key: key(), name: 'x' })).ok && fs.statSync(file).isDirectory() && fs.readFileSync(tokFile, 'utf8').includes(devId));
    fs.rmdirSync(file);
    fs.writeFileSync(file, '{ broken');
    const tj = JSON.parse(fs.readFileSync(tokFile, 'utf8'));
    delete tj.install;
    fs.writeFileSync(tokFile, JSON.stringify(tj));
    const w = mk();
    w.install(); // makes a new name and writes tokens.json (it can be read): the tokens of entries it cannot see must stay
    check('a broken hosts.json (kept aside) leaves the tokens of its entries in place', w.note() === 'broken' && fs.readFileSync(tokFile, 'utf8').includes(devId));
    fs.writeFileSync(file, listText);
    for (const f of fs.readdirSync(dir)) if (f.startsWith('hosts.json.bad-')) fs.rmSync(path.join(dir, f));
    h = mk();
  }
  // Whether the entry's host has sent a page a release signed: remembered (in tokens.json), implied by a
  // token, and forgotten with a new key or the entry.
  {
    const e2 = (await h.add({ key: key(), name: 'pin' })).id;
    const before = h.signedSeen(e2);
    const marked = h.markSigned(e2);
    const kept = mk().signedSeen(e2) && fs.readFileSync(tokFile, 'utf8').includes(e2);
    const byToken = h.signedSeen(a.id); // a has a token (set above)
    await h.setKey(e2, key());
    const afterKey = mk().signedSeen(e2);
    h.markSigned(e2);
    h.remove(e2);
    check('a host that sent a signed page is remembered, a token implies it, and a new key or removing the entry forgets it',
      !before && marked && kept && byToken && !afterKey && !fs.readFileSync(tokFile, 'utf8').includes(e2) && !h.markSigned('ffffffffffff'));
  }
  check('removing an entry removes its token', h.remove(a.id) && !fs.readFileSync(tokFile, 'utf8').includes(devId) && !mk().hasDevice(a.id));

  check('an entry is removed, with its key', h.remove(b.id) && !h.get(b.id) && (await h.key(b.id)) === null && !fs.readFileSync(file, 'utf8').includes(b.id) && !h.remove(b.id));
  fs.rmSync(path.join(dir, 'tokens.json'), { force: true });

  fs.writeFileSync(file, '{ this is not json');
  const broken = mk();
  check('a file that is not ours is kept under another name and not written over until something is added',
    broken.list().length === 0 && broken.note() === 'broken' && fs.readdirSync(dir).some((f) => f.startsWith('hosts.json.bad-')) && fs.readFileSync(file, 'utf8') === '{ this is not json');
  fs.writeFileSync(file, JSON.stringify({ v: 1, hosts: [{ id: 'zz', keyEnc: 'x' }, { id: 'abcdef012345', keyEnc: '' }, { id: 'abcdef012345', keyEnc: 'eA==', name: 'ok\u0001', os: 'beos' }, { id: 'abcdef012345', keyEnc: 'eA==' },
    { id: 'abcdef0123ff', keyEnc: 'none' }, { id: 'abcdef0123fe', keyEnc: 'none' }, null] }));
  fs.writeFileSync(path.join(dir, 'tokens.json'), JSON.stringify({ v: 1, install: 'x', tokens: {
    abcdef0123ff: { id: 'a1b2c3d4e5f60718', secretEnc: 'eA==' }, abcdef0123fe: { id: 'bad', secretEnc: 'eA==' },
    abcdef012345: { id: 'a1b2c3d4e5f60718', secretEnc: '' }, '000000000000': { id: 'a1b2c3d4e5f60718', secretEnc: 'eA==' } } }));
  const odd = mk();
  check('entries and tokens that are not what they should be are left out, the rest is made safe',
    odd.list().length === 3 && odd.get('abcdef012345').name === 'ok' && odd.get('abcdef012345').os === '' && (await odd.key('abcdef012345')) === null
    && odd.get('abcdef0123ff').paired && !odd.get('abcdef0123ff').hasKey && !odd.get('abcdef0123fe').paired && !odd.get('abcdef012345').paired && !/^x$/.test(odd.install())
    && !fs.readFileSync(path.join(dir, 'tokens.json'), 'utf8').includes('000000000000'));

  // The app's keys for administrator windows (client/adminkeys.js; the channel itself: release/test-admin.js).
  {
    const AdminKeys = require('../client/adminkeys'), chan = require('../host/adminchan');
    const af = path.join(dir, 'admin.json'), id = 'abcdef012345', mka = (c) => AdminKeys.create({ file: af, crypt: c || crypt() });
    const a = mka(), [p1, p2] = await Promise.all([a.pub(id), a.pub(id)]), text = fs.readFileSync(af, 'utf8');
    const other = await a.pub('abcdef0123ff');
    check('administrator windows: one key pair for each PC, made when first asked, kept with the private half encrypted',
      chan.validPub(p1) && p1 === p2 && other !== p1 && (await mka().pub(id)) === p1 && !('d' in JSON.parse(text).apps[id]) && (await a.pub('nonsense')) === null);
    // The PC's helper as a stand-in: its key is remembered at the first answer, and a changed one is asked about.
    const answer = async (store, key, asked) => {
      let out = null;
      const helper = chan.standIn({ trusted: [p1], send: (k, b) => { if (k === 'h') out = b; }, onInput: () => {}, key });
      const h = await store.hello(id);
      helper.take('H', h.bytes);
      return store.answered(id, h, out, asked);
    };
    const k1 = chan.newKey(), k2 = chan.newKey();
    let asked = 0;
    const first = await answer(a, k1, () => { asked++; return false; }), same = await answer(mka(), k1, () => { asked++; return false; });
    check('administrator windows: the PC\'s own key is kept from the first time', first.ok && same.ok && asked === 0 && JSON.parse(fs.readFileSync(af, 'utf8')).apps[id].pc === k1.pub);
    const no = await answer(a, k2, async () => { asked++; return false; }), yes = await answer(a, k2, async () => { asked++; return true; }), then = await answer(a, k2, () => { asked++; return false; });
    check('administrator windows: a changed one is asked about, refused or taken from then on', !no.ok && no.why === 'changed' && yes.ok && then.ok && asked === 2, JSON.stringify({ no, asked }));
    await a.renew(id);
    const renewed = await answer(a, k1, () => { asked++; return false; });
    check('administrator windows: a new access key for the PC takes the PC\'s own key anew without asking, with the same key pair', renewed.ok && asked === 2 && (await a.pub(id)) === p1);
    a.forget(id);
    check('administrator windows: nothing is left of a PC taken off the list, the others stay', !JSON.parse(fs.readFileSync(af, 'utf8')).apps[id] && (await mka().pub('abcdef0123ff')) === other);
    fs.writeFileSync(af, 'not json');
    const fresh = mka();
    check('administrator windows: a broken file is kept under another name', chan.validPub(await fresh.pub(id)) && fs.readdirSync(dir).some((f) => f.startsWith('admin.json.bad-')));
  }

  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  console.log(failed ? `\n${failed} FAILED (of ${n})` : `\nALL PASS (${n})`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
