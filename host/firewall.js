// Whether Windows Firewall lets other PCs reach this program's TCP port (the host's own relay, lanrelay.js), for the
// host window to say, next to each of this PC's addresses, whether a client of that network can come in. Read only:
// the firewall's own COM object (HNetCfg.FwPolicy2) and the network profiles (Get-NetConnectionProfile), asked
// through PowerShell, which a normal user may do; changing a rule needs an administrator, and Windows asks the
// person itself (its prompt the first time the program listens), so nothing here changes one.
// Windows applies the profile of the network a connection arrives on (domain, private, public), and the rules its
// prompt makes are per profile: on this PC (2026-11-30) electron.exe had TCP and UDP allowed on private networks and
// blocked on public ones. So the answer is per profile, and the networks say which profile each adapter is on.
// A company's group policy may hold rules this does not see; the host window says so.
// -> { profiles: [{ p: 'domain'|'private'|'public', v }], nets: [{ iface, p }] } | null (not Windows, or it could not
// be asked); v: 'off' (no firewall in the way), 'blockall' ("block all incoming connections"), 'blocked' (a rule of
// this program says no: in Windows Firewall a block rule wins over an allow rule), 'allowed', 'none' (no rule yet:
// Windows asks once the port is opened).
'use strict';
const { execFile } = require('child_process');
const path = require('path');

const SCRIPT = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$p = New-Object -ComObject HNetCfg.FwPolicy2
$cur = [int]$p.CurrentProfileTypes
$exe = $env:MR_FW_EXE; $port = $env:MR_FW_PORT
$rules = @()
foreach ($r in $p.Rules) {
  if ($r.Direction -ne 1 -or -not $r.Enabled) { continue }
  if ($r.Protocol -ne 6 -and $r.Protocol -ne 256) { continue }
  $app = [string]$r.ApplicationName
  if ($app -and ($app -ine $exe)) { continue }
  $lp = [string]$r.LocalPorts
  $any = (-not $lp) -or $lp -eq '*'
  if (-not $any -and -not (($lp -split ',') -contains $port)) { continue }
  if (-not $app -and $any) { continue }
  $rules += $r
}
$names = @{ 1 = 'domain'; 2 = 'private'; 4 = 'public' }
$prof = @()
foreach ($b in 1, 2, 4) {
  if (-not ($cur -band $b)) { continue }
  $on = [bool]$p.FirewallEnabled($b)
  $all = $on -and [bool]$p.BlockAllInboundTraffic($b)
  $allow = 0; $block = 0
  foreach ($r in $rules) { if ($r.Profiles -band $b) { if ($r.Action -eq 0) { $block++ } else { $allow++ } } }
  $prof += @{ p = $names[$b]; on = $on; blockAll = $all; allow = $allow; block = $block }
}
$nets = @()
try { foreach ($n in (Get-NetConnectionProfile)) { $nets += @{ iface = [string]$n.InterfaceAlias; cat = [string]$n.NetworkCategory } } } catch {}
@{ profiles = $prof; nets = $nets } | ConvertTo-Json -Compress -Depth 4
`;

function verdict(x) {
  if (!x) return '';
  if (!x.on) return 'off';
  if (x.blockAll) return 'blockall';
  if (x.block > 0) return 'blocked';
  return x.allow > 0 ? 'allowed' : 'none';
}
const CAT = { public: 'public', private: 'private', domainauthenticated: 'domain' };
// The script's answer, read (a list of one comes from ConvertTo-Json as the object itself).
function parse(text) {
  const j = JSON.parse(String(text).trim().split(/\r?\n/).pop());
  const list = (v) => (Array.isArray(v) ? v : v ? [v] : []);
  return {
    profiles: list(j.profiles).map((x) => ({ p: String(x.p || ''), v: verdict({ on: !!x.on, blockAll: !!x.blockAll, allow: Number(x.allow) | 0, block: Number(x.block) | 0 }) })),
    nets: list(j.nets).map((n) => ({ iface: String(n.iface || ''), p: CAT[String(n.cat || '').toLowerCase()] || '' })).filter((n) => n.iface && n.p),
  };
}
function check(exe, port, { timeoutMs = 15000 } = {}) {
  if (process.platform !== 'win32') return Promise.resolve(null);
  return new Promise((resolve) => {
    const ps = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    execFile(ps, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', SCRIPT], {
      windowsHide: true, timeout: timeoutMs, env: { ...process.env, MR_FW_EXE: String(exe || ''), MR_FW_PORT: String(port | 0) },
    }, (err, out) => {
      if (err) return resolve(null);
      try { resolve(parse(out)); } catch { resolve(null); }
    });
  });
}
// For one of this PC's addresses (its adapter's name, as os.networkInterfaces gives it, which is Windows' alias): the
// network's profile and what the firewall does there { p, v }, or null when that cannot be told (an adapter without a
// network profile, a virtual one).
function forIface(r, iface) {
  if (!r) return null;
  const n = r.nets.find((x) => x.iface.toLowerCase() === String(iface || '').toLowerCase());
  const pr = n && r.profiles.find((x) => x.p === n.p);
  return pr ? { p: pr.p, v: pr.v } : null;
}
module.exports = { check, verdict, parse, forIface };
