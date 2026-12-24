// The clipboard and the drags of a GNOME Wayland host (host/xwl.js, a program of its own on Xwayland, and its half of
// host/platform/wayland.js), without GNOME:
//   node release/test-xwl.js           wayland.js with a stand-in for that program and for Mutter's session (any system)
//   node release/test-xwl.js --real    (Linux with an X server: under xvfb-run) the program itself as well: two of them
//                                      as two programs on one display, and a file dragged over its window by a third.
//                                      It replaces that display's clipboard and moves its pointer: never a person's.
'use strict';
const path = require('path'), { EventEmitter } = require('events');
const HOST = path.join(__dirname, '..', 'host');
const W = require(path.join(HOST, 'platform', 'wayland'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (name, ok, info) => { console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok || info === undefined ? '' : '  ' + JSON.stringify(info))); if (!ok) failed++; };
const until = async (f, ms = 3000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(10)) { const v = f(); if (v) return v; } return null; };

async function rules() {
  let started = 0, h = null, echo = true;
  W.T.again = 30;
  W.T.start = () => {
    started++;
    const p = new EventEmitter();
    p.got = [];
    p.stdout = Object.assign(new EventEmitter(), { setEncoding() {} });
    p.say = (o) => p.stdout.emit('data', JSON.stringify(o) + '\n');
    p.seq = 0;
    p.stdin = Object.assign(new EventEmitter(), {
      ended: false, end() { this.ended = true; },
      write(line) {
        const m = JSON.parse(line);
        p.got.push(m);
        if (echo && m.c === 'text') setTimeout(() => p.say({ e: 'clip', seq: ++p.seq, text: m.s, files: [], priv: false }), 20);
        if (echo && m.c === 'files') setTimeout(() => p.say({ e: 'clip', seq: ++p.seq, text: '', files: m.paths, priv: false }), 20);
      },
    });
    return (h = p);
  };
  check('nothing is started before the clipboard or a drag is asked for', started === 0);
  check('the clipboard is not known until the program has read it', W.clipReady() === false && started === 1);
  h.say({ e: 'ready' });
  check('and not by its being up alone', W.clipReady() === false);
  h.stdout.emit('data', '{"e":"clip","seq":7,"text":"a\\u00e9'); // a message in two pieces
  h.stdout.emit('data', 'b","files":[],"priv":false}\nnot json\n');
  const s1 = W.clipSeq();
  check('its text, read', W.clipReady() && s1 > 0 && (await W.clipText()) === 'a\u00e9b' && !(await W.clipboardFiles()).length);
  h.say({ e: 'clip', seq: 8, text: 'secret', files: [], priv: true });
  check('a password manager\'s text is marked and not given out', W.clipSeq() !== s1 && (await W.clipboardPrivate()) && (await W.clipText()) === '');
  let t = Date.now();
  check('a text put there is there when the call is over', (await W.setClipText('hello')) === true && Date.now() - t >= 15 && (await W.clipText()) === 'hello' && !(await W.clipboardPrivate()));
  check('an empty one too (the key taken off)', (await W.setClipText('')) === true && (await W.clipText()) === '');
  check('files put there', (await W.setClipboardFiles(['/a/b c', '/d'])) === true && (await W.clipboardFiles()).join() === '/a/b c,/d');
  W.clipIdle();
  check('kept running while its files are on the clipboard (nobody else hands them out)', !h.stdin.ended);
  h.say({ e: 'clip', seq: 20, text: 'copied here', files: [], priv: false });
  const last = W.clipSeq();
  W.clipIdle();
  check('ended when idle once something else is there', h.stdin.ended);
  W.clipReady();
  check('started again when it is needed, its changes counted on', started === 2 && W.clipReady() === false && (h.say({ e: 'clip', seq: 1, text: 'copied here', files: [], priv: false }), W.clipSeq() > last));

  // a drag, as host.js pollDrag looks: every other look with a nudge
  const moves = [], buttons = [];
  W.setSession({ closed: false, move: (x, y) => moves.push(x + ',' + y), button: (b, d) => buttons.push(b + (d ? '+' : '-')) });
  h.got.length = 0;
  W.nudge();
  check('no window under the pointer without a button held', !h.got.length);
  W.move({ px: 100, py: 50 }); W.button(0, true); W.move({ px: 140.4, py: 80 });
  check('nor while the client moves the pointer', !h.got.length && moves.join(' ') === '100,50 140,80');
  W.nudge();
  check('it comes under the pointer when the client asks', JSON.stringify(h.got) === '[{"c":"catch","x":140,"y":80}]');
  moves.length = 0;
  W.nudge(); W.nudge(); W.nudge();
  check('and the pointer goes a pixel aside and back, for programs that start a drag as it moves', moves.join(' ') === '141,80 140,80 141,80');
  check('no drag yet', !W.dragging() && (await W.dragData()) === null);
  h.say({ e: 'drag', on: true, text: '', files: ['/home/x/a.txt'] });
  check('a drag over it is seen, with its files', W.dragging() && (await W.dragData()).paths.join() === '/home/x/a.txt');
  h.got.length = 0;
  W.button(0, false);
  W.move({ px: 5, py: 5 });
  check('let go: the window stays a moment (what is let go falls on it, not on what lies there)', buttons.join() === '0+,0-' && !W.dragging() && !h.got.length);
  await sleep(220);
  check('then it goes', h.got.length === 1 && h.got[0].c === 'uncatch');
  W.button(0, true); W.nudge(); W.button(0, false); W.button(0, true); h.got.length = 0; W.nudge();
  check('asked again at once after a release: the window is put there anew', h.got.map((m) => m.c).join() === 'uncatch,catch');
  h.say({ e: 'drag', on: true, text: 'some words', files: [] });
  check('dragged text', W.dragging() && (await W.dragData()).text === 'some words');
  h.got.length = 0;
  W.move({ px: 10, py: 10 });
  check('back in the picture: the window goes, the drag is this PC\'s own again', !W.dragging() && h.got.length === 1 && h.got[0].c === 'uncatch');
  W.button(0, false);
  W.setSession(null);

  // the program gone, or not possible at all
  echo = false;
  t = Date.now();
  check('a text that does not get there is said so, in time', (await W.setClipText('lost')) === false && Date.now() - t < 2500);
  const before = started;
  h.emit('exit', 1);
  check('gone: not started again at once', W.clipReady() === false && started === before && (await W.setClipText('x')) === false);
  await sleep(80);
  check('but a moment later', W.clipReady() === false && started === before + 1);
  h.emit('exit', 1); await sleep(35);
  check('and ever later when it keeps going', W.clipReady() === false && started === before + 1);
  W.T.start = null;
}

async function real() {
  const { spawn } = require('child_process');
  const kids = [];
  const helper = () => {
    const p = spawn(process.execPath, [path.join(HOST, 'xwl.js')], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', XDG_SESSION_TYPE: 'x11' }, stdio: ['pipe', 'pipe', 'inherit'] });
    const o = { p, got: [], clip: null, drag: null, tell: (m) => p.stdin.write(JSON.stringify(m) + '\n') };
    let buf = '';
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', (d) => { const l = (buf + d).split('\n'); buf = l.pop(); for (const s of l) { const m = JSON.parse(s); o.got.push(m); if (m.e === 'clip') o.clip = m; if (m.e === 'drag') o.drag = m; } });
    p.on('exit', () => { o.gone = true; });
    kids.push(p);
    return o;
  };
  const a = helper(), b = helper();
  check('real: up, and the clipboard read', !!(await until(() => a.clip && b.clip, 8000)), [a.got, b.got]);
  a.tell({ c: 'text', s: '안녕 text\nof two lines' });
  check('real: a text from one program to another, without a window or the focus', !!(await until(() => b.clip.text === '안녕 text\nof two lines')), b.clip);
  const long = 'x\u00e9'.repeat(30000);
  b.tell({ c: 'text', s: long });
  check('real: a long one (60000 characters)', !!(await until(() => a.clip.text === long)), a.clip.text.length);
  const files = ['/tmp/a file.txt', '/tmp/한글.txt'];
  a.tell({ c: 'files', paths: files });
  check('real: files, their names as they are', !!(await until(() => b.clip.files.join('|') === files.join('|'))), b.clip);
  b.tell({ c: 'text', s: '' });
  check('real: emptied', !!(await until(() => a.clip.text === '' && !a.clip.files.length)), a.clip);
  // a drag by a third program (linux.js's own XDND source, which drops files where the pointer is)
  const drag = (x, y) => new Promise((done) => {
    const code = `const L=require(${JSON.stringify(path.join(HOST, 'platform', 'linux'))});L.move({px:${x},py:${y}});setTimeout(async()=>{let r;try{r=await L.dropFiles(['/tmp/a file.txt'],{x:${x},y:${y}});}catch(e){r=String(e)}console.log(JSON.stringify(r));process.exit(0);},200);`;
    const p = spawn(process.execPath, ['-e', code], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['ignore', 'pipe', 'inherit'] });
    let out = ''; p.stdout.on('data', (d) => { out += d; }); p.on('exit', () => done(out.trim()));
    kids.push(p);
  });
  a.tell({ c: 'catch', x: 300, y: 200 });
  await sleep(200);
  const r = await drag(300, 200);
  const seen = a.got.filter((m) => m.e === 'drag');
  check('real: a file dragged over its window is told, and that the drag is over', seen.length === 2 && seen[0].on && seen[0].files.join() === '/tmp/a file.txt' && !seen[1].on, [r, seen]);
  a.tell({ c: 'uncatch' });
  await sleep(200);
  await drag(300, 200);
  check('real: the window gone, nothing is told of a drag there', a.got.filter((m) => m.e === 'drag').length === 2);
  a.tell({ c: 'text', s: 'last' });
  a.p.stdin.end();
  check('real: ends with the host', !!(await until(() => a.gone)));
  for (const k of kids) try { k.kill(); } catch {}
}

(async () => {
  await rules();
  if (process.argv.includes('--real')) {
    if (process.platform !== 'linux' || !process.env.DISPLAY) check('real: needs an X server (xvfb-run)', false);
    else await real();
  }
  console.log(failed ? failed + ' FAILED' : 'ALL PASS');
  process.exit(failed ? 1 : 0);
})();
