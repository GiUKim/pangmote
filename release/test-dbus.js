// The D-Bus client (host/dbus.js) and GNOME's remote desktop through it (host/platform/mutter.js), in plain Node against
// a fake session bus of its own (a unix socket): signatures, the wire format both ways (structs, dicts, variants, the
// display layout Mutter answers with), a call's reply, an error, a signal; then mutter.js's session as the host starts
// it - the layout read, every monitor recorded, the PipeWire nodes taken from their signals - and what each kind of
// input sends (the stream of the monitor a point is on, its coordinates on that stream, buttons, the wheel, keys,
// keysyms), and the session stopped.
//   node release/test-dbus.js
'use strict';
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const dbus = require('../host/dbus');

let failed = 0, passed = 0;
const ok = (name, cond, extra) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  (' + extra + ')' : ''}`); if (cond) passed++; else failed++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- the wire format ----
ok('signatures split into their complete types', JSON.stringify(dbus.split('a{sv}(ii)uasa(sa{sv})')) === JSON.stringify(['a{sv}', '(ii)', 'u', 'as', 'a(sa{sv})']));
{
  const layout = [7, [[['Meta-0', 'v', 'p', 's'], [['1920x1080@60', 1920, 1080, 60, 1, [1, 2], { 'is-current': ['b', true] }]], { 'display-name': ['s', 'Built-in'] }]],
    [[0, 0, 1, 0, true, [['Meta-0', 'v', 'p', 's']], {}]], { 'layout-mode': ['u', 1] }];
  const sig = 'ua((ssss)a(siiddada{sv})a{sv})a(iiduba(ssss)a{sv})a{sv}';
  const buf = dbus.encode(2, 5, { replySerial: 3 }, sig, layout);
  const m = dbus.decode(buf);
  const [serial, monitors, logical, props] = m.msg.args;
  ok('a reply with the display layout reads back as written (structs, arrays, dicts, variants)', m.used === buf.length && serial === 7 && monitors[0][0][0] === 'Meta-0'
    && monitors[0][1][0][1] === 1920 && monitors[0][1][0][6]['is-current'] === true && monitors[0][2]['display-name'] === 'Built-in' && logical[0][4] === true && props['layout-mode'] === 1,
    JSON.stringify(m.msg.args).slice(0, 120));
  const c = dbus.encode(1, 9, { path: '/a', interface: 'x.y', member: 'M', destination: 'x.y' }, 'sdd', ['/s/1', 1.5, 2.25]);
  const d = dbus.decode(c);
  ok('a method call carries its path, interface, member and arguments', d.msg.type === 1 && d.msg.path === '/a' && d.msg.member === 'M' && d.msg.args[0] === '/s/1' && d.msg.args[2] === 2.25);
  ok('a message that is not complete yet waits for more bytes', dbus.decode(c.subarray(0, c.length - 1)) === null);
}

// ---- a fake session bus ----
// (Windows has no unix sockets for Node: a named pipe stands in, which net.connect takes the same way.)
const sock = process.platform === 'win32' ? `\\\\.\\pipe\\pangmote-dbus-test-${process.pid}` : path.join(os.tmpdir(), `pangmote-dbus-test-${process.pid}.sock`);
if (process.platform !== 'win32') try { fs.unlinkSync(sock); } catch {}
const calls = [];
let serial = 100;
const LAYOUT = [1,
  [[['DP-1', 'a', 'b', 'c'], [['m', 1920, 1080, 60, 1, [1], { 'is-current': ['b', true] }]], {}], [['HDMI-1', 'a', 'b', 'c'], [['m', 1280, 1024, 60, 1, [1], { 'is-current': ['b', true] }]], {}]],
  [[0, 0, 1, 0, true, [['DP-1', 'a', 'b', 'c']], {}], [1920, 0, 1, 0, false, [['HDMI-1', 'a', 'b', 'c']], {}]], {}];
const server = net.createServer((c) => {
  let buf = Buffer.alloc(0), authed = false;
  const reply = (m, sig, args) => c.write(dbus.encode(2, ++serial, { replySerial: m.serial, destination: m.sender }, sig, args));
  const error = (m, name, text) => c.write(dbus.encode(3, ++serial, { replySerial: m.serial, error: name }, 's', [text]));
  const signal = (p, iface, member, sig, args) => c.write(dbus.encode(4, ++serial, { path: p, interface: iface, member }, sig, args));
  c.on('data', (d) => {
    buf = Buffer.concat([buf, d]);
    if (!authed) {
      const s = buf.toString('latin1');
      if (!s.includes('BEGIN\r\n')) { if (/AUTH EXTERNAL [0-9a-f]+\r\n/.test(s) && !c.okSent) { c.okSent = true; c.write('OK 0123456789abcdef0123456789abcdef\r\n'); } return; }
      buf = buf.subarray(s.indexOf('BEGIN\r\n') + 7);
      authed = true;
    }
    for (let m; (m = dbus.decode(buf)); ) {
      buf = buf.subarray(m.used);
      const msg = m.msg;
      calls.push(msg);
      const noReply = msg.flags & 1;
      if (msg.member === 'Hello') reply(msg, 's', [':1.42']);
      else if (msg.member === 'Echo') reply(msg, 'sa{sv}', [msg.args[0], { a: ['u', msg.args[1].a], b: ['as', msg.args[1].b] }]); // read variants are bare values
      else if (msg.member === 'Fail') error(msg, 'org.example.Error.Nope', 'no such thing');
      else if (msg.member === 'NameHasOwner') reply(msg, 'b', [/Mutter/.test(msg.args[0])]);
      else if (msg.member === 'AddMatch' || msg.member === 'RemoveMatch') reply(msg, '', []);
      else if (msg.member === 'GetCurrentState') reply(msg, 'ua((ssss)a(siiddada{sv})a{sv})a(iiduba(ssss)a{sv})a{sv}', LAYOUT);
      else if (msg.member === 'CreateSession' && msg.interface === 'org.gnome.Mutter.RemoteDesktop') reply(msg, 'o', ['/org/gnome/Mutter/RemoteDesktop/Session/u7']);
      else if (msg.member === 'Get') reply(msg, 'v', [['s', 'the-session-id']]);
      else if (msg.member === 'CreateSession') reply(msg, 'o', ['/org/gnome/Mutter/ScreenCast/Session/u7']);
      else if (msg.member === 'RecordMonitor' && msg.args[0] === 'GONE') error(msg, 'org.freedesktop.DBus.Error.Failed', 'Unknown monitor'); // unplugged since the layout was read
      else if (msg.member === 'RecordMonitor') reply(msg, 'o', ['/org/gnome/Mutter/ScreenCast/Stream/' + msg.args[0]]);
      else if (msg.member === 'Start') {
        reply(msg, '', []);
        setTimeout(() => { signal('/org/gnome/Mutter/ScreenCast/Stream/DP-1', 'org.gnome.Mutter.ScreenCast.Stream', 'PipeWireStreamAdded', 'u', [51]); signal('/org/gnome/Mutter/ScreenCast/Stream/HDMI-1', 'org.gnome.Mutter.ScreenCast.Stream', 'PipeWireStreamAdded', 'u', [52]); }, 20);
      } else if (msg.member === 'Stop') reply(msg, '', []);
      else if (msg.member === 'Ping') signal('/x', 'org.example', 'Pong', 'su', ['hi', 3]);
      else if (!noReply) error(msg, 'org.freedesktop.DBus.Error.UnknownMethod', msg.member);
    }
  });
});

(async () => {
  await new Promise((r) => server.listen(sock, r));
  process.env.DBUS_SESSION_BUS_ADDRESS = `unix:path=${sock}`;
  ok('the bus address is read from DBUS_SESSION_BUS_ADDRESS (a path or an abstract name)', dbus.addressOf() === sock && dbus.addressOf({ DBUS_SESSION_BUS_ADDRESS: 'unix:abstract=/tmp/dbus-x,guid=1' }) === '\0/tmp/dbus-x');
  const c = await dbus.connect();
  ok('connects with EXTERNAL and says Hello', c.name === ':1.42' && calls[0].member === 'Hello');
  const echo = await c.call('org.example', '/e', 'org.example', 'Echo', 'sa{sv}', ['x', { a: ['u', 5], b: ['as', ['p', 'q']] }]);
  ok('a call\'s reply comes back with its arguments', echo[0] === 'x' && echo[1].a === 5 && echo[1].b[1] === 'q', JSON.stringify(echo));
  let err = '';
  try { await c.call('org.example', '/e', 'org.example', 'Fail'); } catch (e) { err = e.message + ' / ' + e.dbus; }
  ok('an error reply rejects with its name and text', /Nope: no such thing/.test(err) && /org\.example\.Error\.Nope$/.test(err), err);
  const got = [];
  const off = c.signal((m) => got.push(m));
  await c.call('org.example', '/e', 'org.example', 'Ping', '', [], { noReply: true });
  await sleep(50);
  off();
  ok('signals reach their listeners; a call without reply waits for nothing', got.length === 1 && got[0].member === 'Pong' && got[0].args[1] === 3);
  c.close();

  // ---- mutter.js through it ----
  const mutter = require('../host/platform/mutter');
  calls.length = 0;
  ok('Mutter available when its names have owners', await mutter.available());
  const lay = await mutter.layout();
  ok('the layout: each monitor with its connector, place and current mode', lay.length === 2 && lay[0].connector === 'DP-1' && lay[1].x === 1920 && lay[1].w === 1280 && lay[1].h === 1024 && lay[0].primary, JSON.stringify(lay));
  const s = await mutter.start({ cursor: 'hidden' });
  const rec = calls.filter((m) => m.member === 'RecordMonitor');
  const sc = calls.find((m) => m.member === 'CreateSession' && m.interface === 'org.gnome.Mutter.ScreenCast');
  ok('a session: every monitor recorded (cursor hidden), tied to the remote desktop session, the nodes from the signals',
    rec.length === 2 && rec[0].args[1]['cursor-mode'] === 0 && sc.args[0]['remote-desktop-session-id'] === 'the-session-id' && s.streams.map((x) => x.node).join() === '51,52', JSON.stringify(s.streams.map((x) => x.node)));
  calls.length = 0;
  s.move(2000, 100); s.move(100, 50); s.move(-5, 5000);
  s.button(0, true); s.button(2, false); s.button(9, true);
  s.wheel(0, -2); s.wheel(1, 0);
  s.key(30, true); s.keysym(0x1000000 + 0xd55c, true);
  await sleep(80);
  const sent = calls.map((m) => [m.member, ...m.args]);
  const moves = sent.filter((x) => x[0] === 'NotifyPointerMotionAbsolute');
  ok('a point goes to the stream of its monitor, in that stream\'s coordinates (a point off every monitor: the nearest edge)',
    moves.length === 3 && moves[0][1].endsWith('HDMI-1') && moves[0][2] === 80 && moves[1][1].endsWith('DP-1') && moves[1][2] === 100 && moves[2][1].endsWith('DP-1') && moves[2][2] === 0 && moves[2][3] === 1079, JSON.stringify(moves));
  const btn = sent.filter((x) => x[0] === 'NotifyPointerButton');
  ok('buttons as evdev codes (left, right); one it does not know is not sent', btn.length === 2 && btn[0][1] === 0x110 && btn[0][2] === true && btn[1][1] === 0x111 && btn[1][2] === false);
  ok('the wheel in notches; nothing for none', JSON.stringify(sent.filter((x) => x[0] === 'NotifyPointerAxisDiscrete')) === JSON.stringify([['NotifyPointerAxisDiscrete', 0, -2]]));
  ok('a key by its evdev code, a character by its keysym', sent.some((x) => x[0] === 'NotifyKeyboardKeycode' && x[1] === 30 && x[2] === true) && sent.some((x) => x[0] === 'NotifyKeyboardKeysym' && x[1] === 0x100d55c));
  ok('the input waits for no answer (each call marked so)', calls.filter((m) => /^Notify/.test(m.member)).every((m) => m.flags & 1));
  calls.length = 0;
  await s.stop();
  const removed = calls.filter((m) => m.member === 'RemoveMatch').map((m) => m.args[0]);
  ok('the session is stopped, and the signal rules it added are taken off the bus (the host\'s connection lives on)',
    calls.some((m) => m.member === 'Stop' && m.path === '/org/gnome/Mutter/RemoteDesktop/Session/u7') && s.closed
    && removed.length === 2 && removed.some((r) => /PipeWireStreamAdded/.test(r)) && removed.some((r) => /member='Closed'/.test(r)), JSON.stringify(removed));
  // A monitor unplugged between the layout and RecordMonitor: the call fails, and the sessions already made must not
  // stay open (GNOME's "screen is shared" until the host quits, the bus connection being the host's for its life).
  calls.length = 0;
  let why = '';
  try { await mutter.start({ monitors: [{ connector: 'DP-1', x: 0, y: 0, w: 1920, h: 1080 }, { connector: 'GONE', x: 1920, y: 0, w: 1280, h: 1024 }] }); } catch (e) { why = e.message; }
  ok('a start that fails half way stops the session it made and passes the error on',
    /Unknown monitor/.test(why) && calls.some((m) => m.member === 'Stop' && m.path === '/org/gnome/Mutter/RemoteDesktop/Session/u7'), why + ' / ' + calls.map((m) => m.member).join());

  // ---- platform/wayland.js on that session ----
  const wl = require('../host/platform/wayland');
  const s2 = await mutter.start({ cursor: 'hidden' });
  wl.setSession(s2);
  calls.length = 0;
  wl.move({ px: 10.4, py: 20.6 });
  wl.wheel(120, false); wl.wheel(-60, true); wl.wheel(-60, true);
  const kc = wl.keyOf('KeyA', 'a');
  wl.sendKey(kc, false); wl.sendKey(kc, true);
  wl.typeText('a한\n');
  wl.koreanKey('HangulMode');
  await sleep(80);
  const w = calls.map((m) => [m.member, ...m.args]);
  ok('wayland.js: a point rounded, the wheel up is a notch up, two half notches left one notch left',
    w.some((x) => x[0] === 'NotifyPointerMotionAbsolute' && x[2] === 10 && x[3] === 21)
    && JSON.stringify(w.filter((x) => x[0] === 'NotifyPointerAxisDiscrete')) === JSON.stringify([['NotifyPointerAxisDiscrete', 0, -1], ['NotifyPointerAxisDiscrete', 1, -1]]), JSON.stringify(w.filter((x) => /Axis|Motion/.test(x[0]))));
  const syms = w.filter((x) => x[0] === 'NotifyKeyboardKeysym' && x[2]).map((x) => x[1]);
  ok('wayland.js: KeyA as evdev 30 pressed and let go; text as keysyms (Latin, Hangul, Return); the Hangul key by its keysym',
    kc === 30 && w.some((x) => x[0] === 'NotifyKeyboardKeycode' && x[1] === 30 && x[2] === true) && w.some((x) => x[0] === 'NotifyKeyboardKeycode' && x[1] === 30 && x[2] === false)
    && JSON.stringify(syms) === JSON.stringify([0x61, 0x100d55c, 0xff0d, 0xff31]), JSON.stringify(syms.map((x) => x.toString(16))));
  wl.setSession(null);
  calls.length = 0;
  wl.move({ px: 1, py: 1 });
  await sleep(30);
  ok('wayland.js: no session, nothing sent', calls.length === 0);
  await s2.stop();

  server.close();
  try { fs.unlinkSync(sock); } catch {}
  console.log(failed ? `\n${failed} FAILED, ${passed} passed` : `\nALL PASS (${passed})`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
