// Native screen capture on GNOME Wayland for preload.js: the pictures of a monitor from the PipeWire stream that Mutter's
// screen cast gives (platform/mutter.js starts it in the main process and says the stream's node), with the same calls
// as capture.dll and x11capture.js (open, size, next, close, error), so the loops in preload.js work as elsewhere.
//
// How: libpipewire through koffi, without callbacks into JavaScript. PipeWire runs its own thread (pw_thread_loop);
// a stream is connected to the node asking for 32-bit BGRx (or BGRA) pictures in memory (no DMA-BUF: no modifiers are
// offered, so Mutter hands over memfd buffers, which MAP_BUFFERS maps), and the loop's timer takes the newest buffer
// out with the thread loop locked (pw_stream_dequeue_buffer), copies its picture with memcpy (Electron's V8 allows no
// ArrayBuffer over outside memory, see x11capture.js) and gives the buffer back. Mutter sends a picture when something
// changed, so a buffer is news. libpipewire is the system's (Electron loads it for its own capturer too).
'use strict';
const koffi = require('koffi');

const MAX = 8, POLL_MS = 4, PARK_MS = 50000;
// A stream let go is kept connected a while (PARK_MS, under main.js's minute before it stops Mutter's session), with its
// last picture: Mutter sends a picture only when something changes, so a stream opened again on a still screen (the
// client reconnecting, the session made anew for a new monitor layout) would otherwise show nothing until then; seen
// 2026-12-01 in the self-test on a headless GNOME 46. The same node opened again takes it over, last picture first.
// While parked a stream keeps taking its buffers (DRAIN_MS; the newest copied as its last picture when one came): a
// consumer that took none would hold up Mutter's stream for every other one (measured: 49 pictures in 1.5 s, then 16,
// then 3, with a parked stream and a new one on the same node). A capturer closed while its read is under way is parked
// at once all the same: the next session opens the same node at once, and must find it there, not a second consumer.
const parked = new Map(); // node -> capturer
const DRAIN_MS = 40;
let L = null, lastError = '';
// The screen is locked (preload.js, from main.js's waylock.js): Mutter has ended its screen cast, and nothing can be read
// until the lock is gone. Every read answers 2 then, as the DLL does for the lock screen: the session stays, and a new one
// is made after the unlock. A stream that fails is given LOST_MS for that word to come (Mutter ends the cast first).
let screenLocked = false;
const LOST_MS = 5000, IDLE_MS = 50;
let loop = null, core = null, ctx = null; // one PipeWire thread and connection for every capturer of this page
const caps = new Array(MAX).fill(null);
let live = 0;
const fail = (why) => { lastError = why; return -1; };

function libs() {
  if (L !== null) return L;
  L = false;
  if (process.platform !== 'linux') return L;
  try {
    const pw = koffi.load('libpipewire-0.3.so.0'), c = koffi.load('libc.so.6');
    // Types without names: the page may load this file again (a reload).
    const PwBuffer = koffi.struct({ buffer: 'void *' });
    const SpaBuffer = koffi.struct({ n_metas: 'uint32_t', n_datas: 'uint32_t', metas: 'void *', datas: 'void *' });
    const SpaData = koffi.struct({ type: 'uint32_t', flags: 'uint32_t', fd: 'int64_t', mapoffset: 'uint32_t', maxsize: 'uint32_t', data: 'void *', chunk: 'void *' });
    const SpaChunk = koffi.struct({ offset: 'uint32_t', size: 'uint32_t', stride: 'int32_t', flags: 'int32_t' });
    L = {
      PwBuffer, SpaBuffer, SpaData, SpaChunk,
      pw_init: pw.func('void pw_init(void *argc, void *argv)'),
      pw_thread_loop_new: pw.func('void *pw_thread_loop_new(const char *name, void *props)'),
      pw_thread_loop_get_loop: pw.func('void *pw_thread_loop_get_loop(void *loop)'),
      pw_thread_loop_start: pw.func('int pw_thread_loop_start(void *loop)'),
      pw_thread_loop_stop: pw.func('void pw_thread_loop_stop(void *loop)'),
      pw_thread_loop_destroy: pw.func('void pw_thread_loop_destroy(void *loop)'),
      pw_thread_loop_lock: pw.func('void pw_thread_loop_lock(void *loop)'),
      pw_thread_loop_unlock: pw.func('void pw_thread_loop_unlock(void *loop)'),
      pw_context_new: pw.func('void *pw_context_new(void *loop, void *props, size_t user)'),
      pw_context_destroy: pw.func('void pw_context_destroy(void *ctx)'),
      pw_context_connect: pw.func('void *pw_context_connect(void *ctx, void *props, size_t user)'),
      pw_core_disconnect: pw.func('int pw_core_disconnect(void *core)'),
      pw_stream_new: pw.func('void *pw_stream_new(void *core, const char *name, void *props)'),
      pw_stream_connect: pw.func('int pw_stream_connect(void *stream, int direction, uint32_t target, int flags, void **params, uint32_t n)'),
      pw_stream_get_state: pw.func('int pw_stream_get_state(void *stream, _Out_ const char **error)'),
      pw_stream_dequeue_buffer: pw.func('void *pw_stream_dequeue_buffer(void *stream)'),
      pw_stream_queue_buffer: pw.func('int pw_stream_queue_buffer(void *stream, void *buffer)'),
      pw_stream_disconnect: pw.func('int pw_stream_disconnect(void *stream)'),
      pw_stream_destroy: pw.func('void pw_stream_destroy(void *stream)'),
      memcpy: c.func('void *memcpy(void *dst, uintptr_t src, size_t n)'),
    };
    L.pw_init(null, null);
  } catch (e) { L = false; lastError = 'no libpipewire here: ' + e.message; }
  return L;
}

// ---- the format asked for: a SPA POD (spa/pod/pod.h), written by hand ------------------------------------
const T = { Id: 3, Int: 4, Rectangle: 10, Fraction: 11, Object: 15, Choice: 19 };
const CHOICE = { Range: 1, Enum: 3 };
const pad8 = (b) => (b.length % 8 ? Buffer.concat([b, Buffer.alloc(8 - (b.length % 8))]) : b);
const pod = (type, body) => { const h = Buffer.alloc(8); h.writeUInt32LE(body.length, 0); h.writeUInt32LE(type, 4); return pad8(Buffer.concat([h, body])); };
const u32s = (...v) => { const b = Buffer.alloc(v.length * 4); v.forEach((x, i) => b.writeUInt32LE(x >>> 0, i * 4)); return b; };
const id = (v) => pod(T.Id, u32s(v));
// A choice: its kind, then the values of one type (each `size` bytes) in a row: the default first.
const choice = (kind, type, size, values) => { const h = Buffer.alloc(16); h.writeUInt32LE(kind, 0); h.writeUInt32LE(0, 4); h.writeUInt32LE(size, 8); h.writeUInt32LE(type, 12); return pod(T.Choice, Buffer.concat([h, ...values])); };
const prop = (key, value) => Buffer.concat([u32s(key, 0), value]);
function formatPod(w, h) {
  const SPA_TYPE_OBJECT_Format = 0x40003, SPA_PARAM_EnumFormat = 3;
  const MEDIA_TYPE = 1, MEDIA_SUBTYPE = 2, VIDEO_FORMAT = 0x20001, VIDEO_SIZE = 0x20003, VIDEO_FRAMERATE = 0x20004;
  const VIDEO = 2, RAW = 1, BGRx = 8, BGRA = 12;
  const body = Buffer.concat([
    u32s(SPA_TYPE_OBJECT_Format, SPA_PARAM_EnumFormat),
    prop(MEDIA_TYPE, id(VIDEO)),
    prop(MEDIA_SUBTYPE, id(RAW)),
    prop(VIDEO_FORMAT, choice(CHOICE.Enum, T.Id, 4, [u32s(BGRx), u32s(BGRx), u32s(BGRA)])),
    prop(VIDEO_SIZE, choice(CHOICE.Range, T.Rectangle, 8, [u32s(w, h), u32s(1, 1), u32s(16384, 16384)])),
    prop(VIDEO_FRAMERATE, choice(CHOICE.Range, T.Fraction, 8, [u32s(0, 1), u32s(0, 1), u32s(360, 1)])),
  ]);
  return pod(T.Object, body);
}

function ensureLoop() {
  const f = libs();
  if (!f) return false;
  if (core) return true;
  loop = f.pw_thread_loop_new('pangmote-capture', null);
  if (!loop) return !!fail('pw_thread_loop_new failed');
  ctx = f.pw_context_new(f.pw_thread_loop_get_loop(loop), null, 0);
  if (!ctx || f.pw_thread_loop_start(loop) < 0) { teardownLoop(); return !!fail('cannot start PipeWire\'s thread'); }
  f.pw_thread_loop_lock(loop);
  core = f.pw_context_connect(ctx, null, 0);
  f.pw_thread_loop_unlock(loop);
  if (!core) { teardownLoop(); return !!fail('cannot connect to PipeWire'); }
  return true;
}
function teardownLoop() {
  const f = L;
  if (!f || !loop) return;
  try {
    f.pw_thread_loop_lock(loop);
    if (core) f.pw_core_disconnect(core);
    f.pw_thread_loop_unlock(loop);
    f.pw_thread_loop_stop(loop);
    if (ctx) f.pw_context_destroy(ctx);
    f.pw_thread_loop_destroy(loop);
  } catch (e) { console.error('closing PipeWire', e.message); }
  loop = core = ctx = null;
}

// A capturer of the stream `node` (Mutter's screen cast of one monitor), whose pictures are rect.w x rect.h; its
// handle, or -1 (error() says why).
const DEBUG = !!process.env.PANGMOTE_PW_DEBUG;
const dbg = (s) => { if (DEBUG) console.log(`[pwcapture] ${performance.now().toFixed(0)} ${s}`); };
// cast: the screen cast the node belongs to (mutter.js scPath). PipeWire gives a node's number again once it is free, so
// after a new screen cast (the monitors changed) the same number is another stream: what was kept of an older cast is
// dead and must not be taken over (its last picture would stay for good).
let castNow = '';
function openNode(node, rect, cast) {
  if ((cast || '') !== castNow) {
    castNow = cast || '';
    for (const [n, c] of [...parked]) if (c.cast !== castNow) { parked.delete(n); close1(c); }
  }
  dbg(`open ${node} (parked: ${[...parked.keys()].join() || "none"}, live ${live})`);
  try { return openNode1(node, rect); } catch (e) { return fail('opening the PipeWire stream: ' + (e && e.stack ? e.stack.split(/\r?\n/).slice(0, 3).join(' | ') : e)); }
}
function openNode1(node, rect) {
  const f = libs();
  if (!f) return -1;
  const h = caps.indexOf(null);
  if (h < 0) return fail('too many capturers');
  if (!(node > 0) || !(rect && rect.w > 0 && rect.h > 0)) return fail('no PipeWire stream to read');
  const kept = parked.get(node);
  if (kept) {
    parked.delete(node);
    clearTimeout(kept.parkTimer);
    clearInterval(kept.drain);
    if (kept.w === (rect.w | 0) && kept.h === (rect.h | 0) && !kept.freed) {
      kept.gen++; // a read of the loop before that is still under way ends without touching it
      Object.assign(kept, { closed: false, fresh: !!kept.lastBuf });
      caps[h] = kept;
      return h;
    }
    close1(kept);
  }
  if (!ensureLoop()) return -1;
  const c = { node, w: rect.w | 0, h: rect.h | 0, stream: null, busy: false, closed: false, lastBuf: null, fresh: false, gen: 0, parkBuf: null, drain: 0, cast: castNow };
  let opened = false;
  try {
    f.pw_thread_loop_lock(loop);
    try {
      c.stream = f.pw_stream_new(core, 'pangmote-monitor', null);
      if (!c.stream) return fail('pw_stream_new failed');
      const AUTOCONNECT = 1 << 0, MAP_BUFFERS = 1 << 2, INPUT = 0;
      const r = f.pw_stream_connect(c.stream, INPUT, node, AUTOCONNECT | MAP_BUFFERS, [formatPod(c.w, c.h)], 1);
      if (r < 0) { f.pw_stream_destroy(c.stream); c.stream = null; return fail('pw_stream_connect failed: ' + r); }
    } finally { f.pw_thread_loop_unlock(loop); }
    caps[h] = c; live++; opened = true;
    return h;
  } finally {
    // A failed open after ensureLoop left PipeWire's thread running for the page's life (live stayed 0).
    if (!opened && live === 0) teardownLoop();
  }
}

// A monitor of a locked screen (main.js lockedSources): there is no stream to read, only its size. Its reads say 2.
function openLocked(rect) {
  const h = caps.indexOf(null);
  if (h < 0) return fail('too many capturers');
  if (!(rect && rect.w > 0 && rect.h > 0)) return fail('no monitor');
  caps[h] = { node: 0, none: true, w: rect.w | 0, h: rect.h | 0, stream: null, busy: false, closed: false, gen: 0, cast: castNow };
  return h;
}

// The newest picture waiting, copied to buf: 1, or 0 when none; -3 a size other than asked; -4 the stream failed.
function take(c, buf, info) {
  const f = L;
  f.pw_thread_loop_lock(loop);
  try {
    const err = [null];
    const st = f.pw_stream_get_state(c.stream, err);
    if (st < 0) { lastError = 'the PipeWire stream failed: ' + (err[0] || ''); return -4; }
    let b = f.pw_stream_dequeue_buffer(c.stream);
    if (!b) return 0;
    // Only the newest matters: older ones go back at once.
    for (let n; (n = f.pw_stream_dequeue_buffer(c.stream)); ) { f.pw_stream_queue_buffer(c.stream, b); b = n; }
    let got = 0;
    try {
      const pb = koffi.decode(b, f.PwBuffer), sb = koffi.decode(pb.buffer, f.SpaBuffer);
      if (sb.n_datas > 0) {
        const d = koffi.decode(sb.datas, f.SpaData), ch = d.chunk ? koffi.decode(d.chunk, f.SpaChunk) : null;
        if (d.data && ch && ch.size > 0) {
          const stride = ch.stride || c.w * 4, rows = Math.floor(ch.size / stride);
          if (stride < c.w * 4 || rows < c.h) { lastError = `the stream's pictures are ${Math.floor(stride / 4)}x${rows}, not ${c.w}x${c.h}`; got = -3; }
          else {
            const src = koffi.address(d.data) + BigInt(ch.offset);
            if (stride === c.w * 4) f.memcpy(buf, src, c.w * c.h * 4);
            else for (let y = 0; y < c.h; y++) f.memcpy(buf.subarray(y * c.w * 4), src + BigInt(y * stride), c.w * 4);
            got = 1;
          }
        }
      }
    } finally { f.pw_stream_queue_buffer(c.stream, b); }
    if (got === 1) { c.lastBuf = buf; const now = Date.now(); info[0] = now; info[1] = now; info[2] = now; info[3] = 1; info[4] = 1; }
    return got;
  } finally { f.pw_thread_loop_unlock(loop); }
}

// preload.js: next.async(handle, buf, len, timeoutMs, info, callback), as for the DLL: waits up to timeoutMs for a
// picture; 1 a new one in buf, 0 none, -1 closed, -3 a size other than the loop's buffer, -4 failed.
function nextAsync(h, buf, len, timeoutMs, info, cb) {
  const c = caps[h];
  if (!c || c.closed) return void cb(null, -1);
  if (c.busy) return void cb(null, 0);
  if (len < c.w * c.h * 4 || buf.length < c.w * c.h * 4) return void cb(null, -3);
  c.busy = true;
  const gen = c.gen, deadline = performance.now() + timeoutMs;
  const away = () => { lastError = screenLocked || c.none ? 'the screen is locked' : lastError; setTimeout(() => done(2), IDLE_MS); };
  const done = (r) => { if (c.gen === gen) c.busy = false; cb(null, c.closed || c.gen !== gen ? -1 : r); };
  const tick = () => {
    if (c.closed || c.gen !== gen) return done(-1);
    if (screenLocked || c.none) return away();
    let r;
    try { r = take(c, buf, info); } catch (e) { lastError = e.message; r = -4; }
    if (r === -4) { c.lostAt = c.lostAt || performance.now(); if (performance.now() - c.lostAt < LOST_MS) return away(); }
    // Taken over from a stream let go a moment ago: its last picture first, unless a newer one came.
    // (The loop's buffer is a Uint8Array in the page, not a Node Buffer: set(), which both have.)
    if (r === 0 && c.fresh && c.lastBuf && c.lastBuf !== buf) { buf.set(c.lastBuf.subarray(0, c.w * c.h * 4), 0); c.lastBuf = buf; const now = Date.now(); info[0] = now; info[1] = now; info[2] = now; info[3] = 1; info[4] = 1; r = 1; }
    c.fresh = false;
    if (r !== 0) return done(r);
    if (performance.now() >= deadline) return done(0);
    setTimeout(tick, POLL_MS);
  };
  tick();
}

function close1(c) {
  const f = L;
  if (c.none) { c.freed = c.closed = true; return; }
  if (!f || c.freed) return;
  const t0 = performance.now();
  c.freed = true; c.closed = true; live--;
  clearTimeout(c.parkTimer); clearInterval(c.drain);
  try {
    if (c.stream) { f.pw_thread_loop_lock(loop); f.pw_stream_disconnect(c.stream); f.pw_stream_destroy(c.stream); f.pw_thread_loop_unlock(loop); }
  } catch (e) { console.error('closing a PipeWire stream', e.message); }
  c.stream = null;
  dbg(`freed node ${c.node} in ${(performance.now() - t0).toFixed(0)} ms, live ${live}`);
  if (!live) teardownLoop(); // no thread of PipeWire's is left running when the page goes away
}
// Let go of by its loop: kept connected a while for the same node opened again (see PARK_MS).
function park(c) {
  if (c.freed) return;
  if (c.cast !== castNow) return close1(c); // its screen cast has been replaced: nobody opens it again
  const old = parked.get(c.node);
  if (old && old !== c) close1(old);
  parked.set(c.node, c);
  clearTimeout(c.parkTimer); clearInterval(c.drain);
  c.parkTimer = setTimeout(() => { if (parked.get(c.node) === c) { parked.delete(c.node); close1(c); } }, PARK_MS);
  const scratch = new Float64Array(5);
  c.drain = setInterval(() => {
    if (c.freed || parked.get(c.node) !== c) return clearInterval(c.drain);
    if (!c.parkBuf) c.parkBuf = new Uint8Array(c.w * c.h * 4);
    try { if (take(c, c.parkBuf, scratch) < 0) { parked.delete(c.node); close1(c); } } catch { parked.delete(c.node); close1(c); }
  }, DRAIN_MS);
}
function close(h) {
  const c = caps[h];
  dbg(`close ${h} (${c ? "node " + c.node + (c.busy ? ", busy" : "") : "none"})`);
  if (!c) return;
  caps[h] = null;
  c.closed = true;
  c.gen++; // a read under way ends (-1) without touching it again
  c.busy = false;
  if (c.none) close1(c); else park(c);
}
// Everything let go at once, kept streams too (the page goes away).
function dispose() {
  for (let h = 0; h < MAX; h++) if (caps[h]) { const c = caps[h]; caps[h] = null; close1(c); }
  for (const c of parked.values()) close1(c);
  parked.clear();
}

module.exports = {
  available: () => !!libs(),
  openCount: () => live,
  openNode,
  openLocked,
  setLocked: (on) => { screenLocked = !!on; },
  size: (h, w, hh) => { const c = caps[h]; if (!c) return -1; w[0] = c.w; hh[0] = c.h; return c.none ? 2 : 0; }, // 2: opened on a locked screen
  next: { async: nextAsync },
  close,
  dispose,
  error: () => lastError,
  formatPod, // for its test
};
