// Whether a restart Windows plans brings the host back (host/comeback.js): Automatic Restart Sign-On read from made-up
// answers of reg.exe and whoami - the policy, the person's own switch, a domain account, nothing readable.
//   node release/test-comeback.js
'use strict';
const { arso, dword, sidOf, POLICY, USERS } = require('../host/comeback');

let failed = 0, passed = 0;
const ok = (name, cond, extra) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  (' + extra + ')' : ''}`); if (cond) passed++; else failed++; };
const SID = 'S-1-5-21-1111111111-2222222222-3333333333-1001';
// A made-up Windows: `policy` and `optOut` are the DWORDs (undefined: not there), `who` whoami's answer.
function windows({ policy, optOut, who = `"pc\\person","${SID}"\r\n` } = {}) {
  const asked = [];
  const run = async (file, args) => {
    asked.push([file, ...args].join(' '));
    if (file === 'whoami') return who === null ? { code: 1, out: '' } : { code: 0, out: who };
    const [, key, , name] = args;
    const v = key === POLICY && name === 'DisableAutomaticRestartSignOn' ? policy : key === USERS + '\\' + SID && name === 'OptOut' ? optOut : undefined;
    if (v === undefined) return { code: 1, out: '' }; // ERROR: The system was unable to find the specified registry key or value.
    return { code: 0, out: `\r\n${key}\r\n    ${name}    REG_DWORD    0x${v.toString(16)}\r\n\r\n` };
  };
  return { run, asked };
}
const on = (o, env = {}) => arso({ ...windows(o), env, platform: 'win32' });

(async () => {
  ok('reading a DWORD and a SID', dword('    OptOut    REG_DWORD    0x1\r\n', 'OptOut') === 1 && dword('x', 'OptOut') === null && sidOf(`"a\\b","${SID}"`) === SID && sidOf('nothing') === '');
  ok('a PC nobody manages, nothing set: on', (await on({})) === 'on');
  ok('the person turned it off (OptOut 1): user', (await on({ optOut: 1 })) === 'user');
  ok('the person turned it on (OptOut 0): on', (await on({ optOut: 0 })) === 'on');
  ok('a policy turns it off for everyone: policy (before the person\'s switch)', (await on({ policy: 1, optOut: 0 })) === 'policy' && (await on({ policy: 0 })) === 'on');
  ok('signed in with a domain account: managed (it needs TPM, Secure Boot and BitLocker there)', (await on({}, { USERDNSDOMAIN: 'CORP.EXAMPLE' })) === 'managed'
    && (await on({ optOut: 1 }, { USERDNSDOMAIN: 'CORP.EXAMPLE' })) === 'user');
  ok('whoami gives nothing usable: unknown', (await on({ who: null })) === '' && (await on({ who: 'garbage' })) === '');
  const w = windows({});
  await arso({ ...w, env: {}, platform: 'win32' });
  ok('only reads (reg query, whoami)', w.asked.every((a) => /^reg query |^whoami /.test(a)) && w.asked.length === 3, w.asked.join(' | '));
  ok('not Windows: nothing asked, unknown', (await arso({ run: async () => { throw new Error('asked'); }, platform: 'linux' })) === '');
  if (process.platform === 'win32') {
    const real = await arso();
    ok('this PC answers one of the known states', ['on', 'user', 'policy', 'managed', ''].includes(real), real || '(unknown)');
  }
  console.log(failed ? `\n${failed} FAILED, ${passed} passed` : `\nALL PASS (${passed})`);
  process.exit(failed ? 1 : 0);
})();
