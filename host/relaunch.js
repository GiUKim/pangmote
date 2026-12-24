// app.relaunch() on Linux, done here instead of by Electron (installed and from a source folder).
// Electron starts the program again through a helper process of its own that Chromium starts with Linux's
// "no new privileges" set, which every program after it keeps: Chromium's setuid sandbox helper, which Ubuntu
// 23.10 and later need, then gets no privileges and the new program ends at once, without a word ("The setuid
// sandbox is not running as root ... PR_SET_NO_NEW_PRIVS", seen on Ubuntu 26.04 with Electron 45.8.2 on
// 2026-12-24: the first start showed nothing, and a program restarted by an update stayed away). A shell started
// by Node has no such mark: it waits for this process to end and starts the program in its place.
// The shell (app/boot.js) does the same for its own restarts; this is for the shells from before that.
'use strict';
const { spawn } = require('child_process');

// $1: the process to wait for (gone, or ended and not yet collected by its parent), the rest: what to start.
const AFTER = 'p=$1; shift; while [ -d "/proc/$p" ]; do case "$(cat "/proc/$p/stat" 2>/dev/null)" in *") Z "*) break ;; esac; sleep 0.1; done; exec "$@"';

function again({ execPath = process.execPath, args = process.argv.slice(1), pid = process.pid, stdio = ['ignore', 'inherit', 'inherit'] } = {}) {
  const c = spawn('/bin/sh', ['-c', AFTER, 'sh', String(pid), execPath, ...args], { detached: true, stdio });
  c.on('error', (e) => console.error('[relaunch] ' + e.message));
  c.unref();
  return c;
}
function patch(app, platform = process.platform) {
  if (platform !== 'linux' || app.relaunch.own) return;
  app.relaunch = (o) => { again(o || {}); };
  app.relaunch.own = true;
}
module.exports = { patch, again, AFTER };
