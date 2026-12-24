// Asks PAM whether a password is the one of the account this program runs as, for waylock.js: { service, pw } as JSON on
// stdin, { code } on stdout (0: it is; PAM's own numbers otherwise) or { error }. Run as a process of its own (this
// program as Node): PAM's modules block for seconds after a wrong password, and may keep what they like in it.
// No root: pam_unix has its setuid helper unix_chkpwd check the caller's own password.
'use strict';
const os = require('os');
const say = (o) => { process.stdout.write(JSON.stringify(o), () => process.exit(0)); };

function ask({ service, pw }) {
  const koffi = require('koffi');
  const pam = koffi.load('libpam.so.0');
  // The replies are freed by PAM's modules with this program's own free(): allocated with the same one (Chromium's
  // programs bring their own; libc's calloc looked up in libc would not be it).
  const own = koffi.load(null);
  const calloc = own.func('void *calloc(size_t n, size_t size)'), strdup = own.func('void *strdup(const char *s)');
  const Conv = koffi.proto('int PamConv(int n, void *msg, void *resp, void *data)');
  const PamConvS = koffi.struct('PamConvS', { conv: koffi.pointer(Conv), data: 'void *' });
  const start = pam.func('int pam_start(const char *service, const char *user, const PamConvS *conv, _Out_ void **h)');
  const authenticate = pam.func('int pam_authenticate(void *h, int flags)'), end = pam.func('int pam_end(void *h, int status)');
  const ECHO_OFF = 1, ECHO_ON = 2;
  // struct pam_message { int style; const char *msg; } **msg, struct pam_response { char *resp; int retcode; } **resp
  const conv = koffi.register((n, msg, resp) => {
    const a = calloc(n, 16);
    for (let i = 0; i < n; i++) {
      const style = koffi.decode(koffi.decode(msg, i * 8, 'void *'), 'int');
      if (style === ECHO_OFF) koffi.encode(a, i * 16, 'void *', strdup(pw));
      else if (style === ECHO_ON) koffi.encode(a, i * 16, 'void *', strdup('')); // a question other than the password: no answer
    }
    koffi.encode(resp, 'void *', a);
    return 0;
  }, koffi.pointer(Conv));
  const h = [null];
  let rc = start(service, os.userInfo().username, { conv, data: null }, h);
  if (rc !== 0) return { error: 'pam_start: ' + rc };
  rc = authenticate(h[0], 0);
  end(h[0], rc);
  return { code: rc };
}

let text = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => { text += d; });
process.stdin.on('end', () => {
  try {
    const o = JSON.parse(text);
    text = '';
    if (process.platform !== 'linux' || !/^[\w.-]{1,40}$/.test(String(o.service)) || typeof o.pw !== 'string') return say({ error: 'nothing to check' });
    say(ask(o));
  } catch (e) { say({ error: String(e.message).split('\n')[0] }); }
});
