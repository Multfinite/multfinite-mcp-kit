// SW-E3.1 (I3): resolve-hosts.ps1 / resolve-hosts.sh -> dist/upstreams.conf.
// Asserts the frozen order env -> mdns -> specific -> fallback (first hit
// wins, `source` records the step), the reference/upstreams-format.md (SW-E1.3) line
// grammar, and the acceptance rule: a (machine, service) pair that cannot
// be fully resolved (no host from any step, or no valid port) is omitted
// with a warning, not an error. Runs each script against a throwaway kit
// copy; skips a shell only if it is absent.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;

function check(name, fn) {
  try {
    fn();
    console.log(`ok - ${name}`);
  } catch (err) {
    failures++;
    console.error(`FAIL - ${name}: ${err.message}`);
  }
}

const createdKits = [];
function makeKit(label, configText) {
  // Under ROOT (not os.tmpdir()): WSL bash may not see other drives' temp dirs.
  const dir = fs.mkdtempSync(path.join(ROOT, `.resolve-hosts-test-${label}-`));
  createdKits.push(dir);
  for (const f of ['resolve-hosts.ps1', 'resolve-hosts.sh']) {
    fs.copyFileSync(path.join(ROOT, f), path.join(dir, f));
  }
  fs.writeFileSync(path.join(dir, 'kit.config.yaml'), configText, 'utf8');
  return dir;
}

// One machine per source step, plus two unresolvable services:
//  - envhost:     KIT_HOST_ENVHOST set, also mdns+specific+fallback set -> env must win
//  - mdnshost:    mdns env set, also specific+fallback set -> mdns must win over specific
//  - specifichost: only machines[].host (+ fallback env set) -> specific must win
//  - fallbackhost: no machine host, only KIT_FALLBACK_HOST -> fallback
//  - losthost:     port present, no host anywhere -> warning, no entry, exit 0
//  - noport:       machine host present, no port -> warning, no entry, exit 0
const configText = [
  'schema_version: 1',
  'paths:',
  '  root: .',
  '  nginx_prefix: nginx',
  '  logs_dir: logs',
  '  dist_dir: dist',
  'machines:',
  '  - name: envhost',
  '    host: specific-envhost.example',
  '    services:',
  '      - name: svc',
  '        port: 8101',
  '  - name: mdnshost',
  '    host: specific-mdnshost.example',
  '    services:',
  '      - name: svc',
  '        port: 8102',
  '        enabled: false',
  '  - name: specifichost',
  '    host: specific.example',
  '    services:',
  '      - name: svc',
  '        port: 8103',
  '  - name: fallbackhost',
  '    services:',
  '      - name: svc',
  '        port: 8104',
  '  - name: losthost',
  '    services:',
  '      - name: svc',
  '        port: 8105',
  '  - name: noport',
  '    host: specific-noport.example',
  '    services:',
  '      - name: svc',
  'auth:',
  '  mode: disabled',
  'logging:',
  '  level: info',
  '  format: json',
  '',
].join('\n');

const STEP_ENV = {
  KIT_HOST_ENVHOST: 'env-wins.example',
  KIT_MDNS_HOST_ENVHOST: 'mdns-envhost.example',
  KIT_MDNS_HOST_MDNSHOST: 'mdns-wins.example',
  KIT_FALLBACK_HOST: 'fallback.example',
};
// Guard against leaking the real environment's KIT_* hosts into the result.
function cleanEnv(extra = {}) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) {
    if (/^KIT_(HOST|MDNS_HOST|FALLBACK_HOST|CONFIG)_/.test(k) || k === 'KIT_FALLBACK_HOST') delete env[k];
  }
  return { ...env, ...extra };
}

const ENTRY_RE = /^upstream ([a-z0-9-]+) ([a-z0-9-]+) host=(\S+) port=(\d+) path=\/([a-z0-9-]+)\/([a-z0-9-]+)\/mcp enabled=(true|false) source=(env|mdns|specific|fallback)$/;

function assertUpstreams(kitDir, stderr) {
  const file = path.join(kitDir, 'dist', 'upstreams.conf');
  assert.ok(fs.existsSync(file), `upstreams.conf exists at ${file}`);
  const text = fs.readFileSync(file, 'utf8');
  assert.ok(!text.includes('\r'), 'LF line endings only');
  const lines = text.split('\n');
  assert.equal(lines[0], '# upstreams-format: 1', 'format header is the first line');
  const entries = lines.filter((l) => l.startsWith('upstream '));
  const byPair = {};
  for (const line of entries) {
    const m = line.match(ENTRY_RE);
    assert.ok(m, `entry matches UPSTREAMS-FORMAT grammar: ${line}`);
    assert.equal(m[1], m[5], 'path machine matches entry machine');
    assert.equal(m[2], m[6], 'path service matches entry service');
    byPair[`${m[1]}/${m[2]}`] = { host: m[3], port: m[4], enabled: m[7], source: m[8] };
  }
  assert.deepEqual(byPair['envhost/svc'], { host: 'env-wins.example', port: '8101', enabled: 'true', source: 'env' },
    'env-override beats mdns, specific and fallback');
  assert.deepEqual(byPair['mdnshost/svc'], { host: 'mdns-wins.example', port: '8102', enabled: 'false', source: 'mdns' },
    'mdns beats specific and fallback; enabled=false preserved');
  assert.deepEqual(byPair['specifichost/svc'], { host: 'specific.example', port: '8103', enabled: 'true', source: 'specific' },
    'specific (machines[].host) beats fallback');
  assert.deepEqual(byPair['fallbackhost/svc'], { host: 'fallback.example', port: '8104', enabled: 'true', source: 'fallback' },
    'fallback used when env/mdns/specific are empty');
  // NOTE: losthost still resolves via the generic KIT_FALLBACK_HOST above, so
  // in this run it is a fallback entry; the warning-only case is asserted in
  // the second run without KIT_FALLBACK_HOST.
  assert.equal(byPair['losthost/svc']?.source, 'fallback', 'generic fallback host applies to every machine');
  assert.ok(!('noport/svc' in byPair), 'service without port has no entry (format requires port)');
  assert.match(stderr, /noport\/svc.*warning|warning.*noport\/svc/, 'missing port is a warning naming the pair');
  return text;
}

function findPwsh() {
  for (const cand of ['pwsh', 'powershell']) {
    const r = spawnSync(cand, ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.ToString()'], { encoding: 'utf8' });
    if (r.status === 0) return cand;
  }
  return null;
}

function findBash() {
  // Returns { cmd, toNative } where toNative converts a Windows path if the
  // bash is WSL (Linux) rather than MSYS/Git Bash.
  let cmd = 'bash';
  if (process.platform === 'win32') {
    for (const dir of (process.env.PATH || '').split(';')) {
      const cand = path.join(dir, 'bash.exe');
      if (dir && fs.existsSync(cand)) { cmd = cand; break; }
    }
  }
  const probe = spawnSync(cmd, ['-c', 'uname -s'], { encoding: 'utf8' });
  if (probe.status !== 0) return null;
  const isWsl = /Linux/i.test(probe.stdout || '');
  const toNative = (p) => {
    if (!isWsl || process.platform !== 'win32') return p;
    const m = p.match(/^([A-Za-z]):[\\/](.*)$/);
    return m ? `/mnt/${m[1].toLowerCase()}/${m[2].replace(/\\/g, '/')}` : p;
  };
  return { cmd, toNative, isWsl };
}

// --- PowerShell ----------------------------------------------------------------
const pwsh = findPwsh();
if (pwsh) {
  const kit = makeKit('ps1', configText);
  const runPs = (env) => spawnSync(pwsh, ['-NoProfile', '-NonInteractive', '-File',
    path.join(kit, 'resolve-hosts.ps1')], { encoding: 'utf8', env: cleanEnv(env) });
  let r = runPs(STEP_ENV);
  check('ps1 exit 0 on full resolution', () => assert.equal(r.status, 0, r.stderr));
  check('ps1 order env>mdns>specific>fallback, grammar, noport warning', () => assertUpstreams(kit, r.stderr || ''));
  check('ps1 re-run is idempotent', () => {
    const before = fs.readFileSync(path.join(kit, 'dist', 'upstreams.conf'), 'utf8');
    r = runPs(STEP_ENV);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(fs.readFileSync(path.join(kit, 'dist', 'upstreams.conf'), 'utf8'), before);
  });
  check('ps1 no host anywhere: exit 0, warning, entry omitted', () => {
    const env = { ...STEP_ENV };
    delete env.KIT_FALLBACK_HOST;
    r = runPs(env);
    assert.equal(r.status, 0, r.stderr);
    const text = fs.readFileSync(path.join(kit, 'dist', 'upstreams.conf'), 'utf8');
    assert.ok(!/^upstream losthost /m.test(text), 'losthost omitted');
    assert.ok(!/^upstream fallbackhost /m.test(text), 'fallbackhost omitted');
    assert.match(r.stderr, /losthost\/svc/, 'warning names losthost/svc');
  });
  check('ps1 missing config: exit != 0 naming the file', () => {
    const res = spawnSync(pwsh, ['-NoProfile', '-NonInteractive', '-File',
      path.join(kit, 'resolve-hosts.ps1'), '-Config', path.join(kit, 'absent.yaml')],
      { encoding: 'utf8', env: cleanEnv() });
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /absent\.yaml/);
  });
} else {
  console.log('skip - pwsh/powershell not available');
}

// --- POSIX shell ---------------------------------------------------------------
const bash = findBash();
if (bash) {
  const kit = makeKit('sh', configText);
  // Env vars cannot be passed reliably through the WSL bash.exe launcher
  // (it accepts only the script path as first argument in our spawn), so
  // export them inside the wrapper script.
  const envLines = Object.entries(STEP_ENV).map(([k, v]) => `export ${k}='${v}'`).join('\n');
  const wrapper = path.join(kit, 'run-resolve-hosts.sh');
  fs.writeFileSync(wrapper,
    `#!/usr/bin/env bash\n${envLines}\nexec bash "$@"\n`, { mode: 0o755 });
  const script = bash.toNative(path.join(kit, 'resolve-hosts.sh'));
  const runSh = () => spawnSync(bash.cmd, [bash.toNative(wrapper), script],
    { encoding: 'utf8', env: cleanEnv() });
  let r = runSh();
  check('sh exit 0 on full resolution', () => assert.equal(r.status, 0, `${r.stderr}\n${r.error || ''}`));
  check('sh order env>mdns>specific>fallback, grammar, noport warning', () => assertUpstreams(kit, r.stderr || ''));
  check('sh re-run is idempotent', () => {
    const before = fs.readFileSync(path.join(kit, 'dist', 'upstreams.conf'), 'utf8');
    r = runSh();
    assert.equal(r.status, 0, r.stderr);
    assert.equal(fs.readFileSync(path.join(kit, 'dist', 'upstreams.conf'), 'utf8'), before);
  });
  check('sh no host anywhere: exit 0, warning, entry omitted', () => {
    const wrapper2 = path.join(kit, 'run-resolve-hosts-nofb.sh');
    const lines = Object.entries(STEP_ENV).filter(([k]) => k !== 'KIT_FALLBACK_HOST')
      .map(([k, v]) => `export ${k}='${v}'`).join('\n');
    fs.writeFileSync(wrapper2, `#!/usr/bin/env bash\n${lines}\nexec bash "$@"\n`, { mode: 0o755 });
    const res = spawnSync(bash.cmd, [bash.toNative(wrapper2), script],
      { encoding: 'utf8', env: cleanEnv() });
    assert.equal(res.status, 0, res.stderr);
    const text = fs.readFileSync(path.join(kit, 'dist', 'upstreams.conf'), 'utf8');
    assert.ok(!/^upstream losthost /m.test(text), 'losthost omitted');
    assert.ok(!/^upstream fallbackhost /m.test(text), 'fallbackhost omitted');
    assert.match(res.stderr, /losthost\/svc/, 'warning names losthost/svc');
  });
  check('sh missing config: exit != 0 naming the file', () => {
    const res = spawnSync(bash.cmd, [bash.toNative(wrapper), script, '--config', bash.toNative(path.join(kit, 'absent.yaml'))],
      { encoding: 'utf8', env: cleanEnv() });
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /absent\.yaml/);
  });
} else {
  console.log('skip - bash not available');
}

for (const d of createdKits) fs.rmSync(d, { recursive: true, force: true });
if (failures > 0) {
  console.error(`test-resolve-hosts: ${failures} failure(s)`);
  process.exit(1);
}
console.log('test-resolve-hosts: all checks passed');
