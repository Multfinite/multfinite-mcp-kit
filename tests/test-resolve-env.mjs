// SW-E1.2 (I2): resolve-env.ps1 / resolve-env.sh -> dist/paths.env.
// Runs both shells against a throwaway kit copy with a stubbed `nginx`
// executable. Asserts: full key set (KIT_ROOT, NGINX_PREFIX, LOGS_DIR,
// DIST_DIR) with values resolved only from kit.config.yaml; without nginx a
// clear error, exit != 0, and no valid paths.env left behind; missing/invalid
// config inputs likewise fail loudly. Skips a shell only if it is absent.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const KEYS = ['KIT_ROOT', 'NGINX_PREFIX', 'LOGS_DIR', 'DIST_DIR'];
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

function parseEnv(file) {
  const out = {};
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^([A-Z_]+)=(.*)$/);
    if (!m) continue;
    let v = m[2];
    if (v.startsWith('"') && v.endsWith('"')) v = v.slice(1, -1).replace(/\\([\"$`\\])/g, '$1');
    out[m[1]] = v;
  }
  return out;
}

const createdKits = [];
function makeKit(label, configText) {
  // Under ROOT (not os.tmpdir()): WSL bash may not see other drives' temp dirs.
  const dir = fs.mkdtempSync(path.join(ROOT, `.resolve-env-test-${label}-`));
  createdKits.push(dir);
  fs.copyFileSync(path.join(ROOT, 'resolve-env.ps1'), path.join(dir, 'resolve-env.ps1'));
  fs.copyFileSync(path.join(ROOT, 'resolve-env.sh'), path.join(dir, 'resolve-env.sh'));
  fs.writeFileSync(path.join(dir, 'kit.config.yaml'), configText, 'utf8');
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  // Stub nginx executables for both PATH lookup styles.
  fs.writeFileSync(path.join(bin, 'nginx'), '#!/usr/bin/env bash\nexit 0\n', { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'nginx.cmd'), '@exit /b 0\r\n');
  fs.writeFileSync(path.join(bin, 'nginx.exe'), '');
  return { dir, bin };
}

const goodConfig = [
  'schema_version: 1',
  'paths:',
  '  root: .',
  '  nginx_prefix: nginx',
  '  logs_dir: logs',
  '  dist_dir: dist',
  'machines:',
  '  - name: host',
  '    services:',
  '      - name: example-service',
  'auth:',
  '  mode: disabled',
  'logging:',
  '  level: info',
  '  format: json',
  '',
].join('\n');

function expected(dir) {
  return {
    KIT_ROOT: path.resolve(dir),
    NGINX_PREFIX: path.resolve(dir, 'nginx'),
    LOGS_DIR: path.resolve(dir, 'logs'),
    DIST_DIR: path.resolve(dir, 'dist'),
  };
}

const normPath = (v) => path.resolve(
  String(v).replace(/^\/mnt\/([a-z])\//i, (m, d) => `${d.toUpperCase()}:/`));

function assertEnvFile(kitDir, want) {
  const file = path.join(kitDir, 'dist', 'paths.env');
  assert.ok(fs.existsSync(file), `paths.env exists at ${file}`);
  const got = parseEnv(file);
  assert.deepEqual(Object.keys(got).sort(), [...KEYS].sort(), 'full key set, no extras');
  for (const k of KEYS) {
    assert.equal(normPath(got[k]), normPath(want[k]), `${k} resolved from config`);
  }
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
  // bash is WSL (Linux) rather than MSYS/Git Bash. `cmd` is resolved to an
  // absolute path so spawning still works with a Linux-style PATH in env.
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

const pwsh = findPwsh();
const bash = findBash();
const pathEnv = (extra) => `${extra}${path.delimiter}${process.env.PATH || ''}`;
// WSL bash needs a fully Linux-style PATH; a mixed Windows/POSIX value is not
// converted reliably by the interop layer.
const bashPathEnv = (extraNative) => (bash && bash.isWsl)
  ? [extraNative, ...(process.env.PATH || '').split(';').filter(Boolean).map((p) => bash.toNative(p))].join(':')
  : pathEnv(extraNative);

// --- PowerShell: happy path --------------------------------------------------
if (pwsh) {
  const kit = makeKit('ps1', goodConfig);
  const run = () => spawnSync(pwsh, ['-NoProfile', '-NonInteractive', '-File',
    path.join(kit.dir, 'resolve-env.ps1')],
    { encoding: 'utf8', env: { ...process.env, PATH: pathEnv(kit.bin) } });
  let r = run();
  check('ps1 exit 0 with stubbed nginx on PATH', () => assert.equal(r.status, 0, r.stderr));
  check('ps1 paths.env full key set, values from config', () => assertEnvFile(kit.dir, expected(kit.dir)));
  check('ps1 re-run is idempotent', () => {
    const before = fs.readFileSync(path.join(kit.dir, 'dist', 'paths.env'), 'utf8');
    r = run();
    assert.equal(r.status, 0, r.stderr);
    assert.equal(fs.readFileSync(path.join(kit.dir, 'dist', 'paths.env'), 'utf8'), before);
  });
  check('ps1 without nginx: exit != 0, names nginx, stale paths.env removed', () => {
    const res = spawnSync(pwsh, ['-NoProfile', '-NonInteractive', '-File',
      path.join(kit.dir, 'resolve-env.ps1')],
      { encoding: 'utf8', env: { ...process.env, KIT_NGINX_BIN: 'missing-nginx-for-resolve-env-test' } });
    assert.notEqual(res.status, 0, 'exit != 0');
    assert.match(res.stderr, /nginx/i, 'error names the missing input');
    assert.ok(!fs.existsSync(path.join(kit.dir, 'dist', 'paths.env')), 'no valid paths.env left behind');
  });
  check('ps1 missing paths.dist_dir: exit != 0 naming the key', () => {
    const bad = makeKit('ps1bad', goodConfig.replace('  dist_dir: dist\n', ''));
    const res = spawnSync(pwsh, ['-NoProfile', '-NonInteractive', '-File', path.join(bad.dir, 'resolve-env.ps1')],
      { encoding: 'utf8', env: { ...process.env, PATH: pathEnv(bad.bin) } });
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /dist_dir/);
    assert.ok(!fs.existsSync(path.join(bad.dir, 'dist', 'paths.env')));
  });
  check('ps1 absolute config path rejected', () => {
    const bad = makeKit('ps1abs', goodConfig.replace('  logs_dir: logs', `  logs_dir: ${path.sep}etc${path.sep}logs`));
    const res = spawnSync(pwsh, ['-NoProfile', '-NonInteractive', '-File', path.join(bad.dir, 'resolve-env.ps1')],
      { encoding: 'utf8', env: { ...process.env, PATH: pathEnv(bad.bin) } });
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /logs_dir/);
  });
} else {
  console.log('skip - pwsh/powershell not available');
}

// --- POSIX shell: happy path + failure paths ---------------------------------
if (bash) {
  const kit = makeKit('sh', goodConfig);
  const script = bash.toNative(path.join(kit.dir, 'resolve-env.sh'));
  const env = { ...process.env };
  // PATH must be set inside bash: the WSL bash.exe launcher drops both the
  // environment PATH and extra -c arguments. A wrapper script file works:
  // arguments after the script name do reach it.
  const wrapper = path.join(kit.dir, 'run-with-path.sh');
  fs.writeFileSync(wrapper,
    '#!/usr/bin/env bash\nexport PATH="$1:$PATH"\nshift\nexec bash "$@"\n', { mode: 0o755 });
  const runSh = (scriptPath, args = [], binDir = null) => spawnSync(
    bash.cmd,
    [bash.toNative(wrapper), bash.toNative(binDir || path.join(kit.dir, 'no-stub-bin')), scriptPath, ...args],
    { encoding: 'utf8', env });
  let r = runSh(script, [], kit.bin);
  check('sh exit 0 with stubbed nginx on PATH', () => assert.equal(r.status, 0, r.stderr));
  check('sh paths.env full key set, values from config', () => assertEnvFile(kit.dir, expected(kit.dir)));
  check('sh paths.env is sourceable', () => {
    const printer = path.join(kit.dir, 'print-env.sh');
    fs.writeFileSync(printer,
      '#!/usr/bin/env bash\nset -a; . "$1"; set +a; '
      + "printf '%s|%s|%s|%s' \"$KIT_ROOT\" \"$NGINX_PREFIX\" \"$LOGS_DIR\" \"$DIST_DIR\"\n",
      { mode: 0o755 });
    const file = bash.toNative(path.join(kit.dir, 'dist', 'paths.env'));
    const res = spawnSync(bash.cmd, [bash.toNative(printer), file], { encoding: 'utf8', env });
    assert.equal(res.status, 0, res.stderr);
    const want = expected(kit.dir);
    const got = res.stdout.split('|').map((p) => path.resolve(p.replace(/^\/mnt\/([a-z])\//i, (m, d) => `${d.toUpperCase()}:/`)));
    const exp = KEYS.map((k) => path.resolve(want[k]));
    assert.deepEqual(got, exp);
  });
  check('sh without nginx: exit != 0, names nginx, stale paths.env removed', () => {
    const res = runSh(script, ['--nginx-bin', bash.toNative(path.join(kit.dir, 'no-such-nginx'))]);
    assert.notEqual(res.status, 0, 'exit != 0');
    assert.match(res.stderr, /nginx/i, 'error names the missing input');
    assert.ok(!fs.existsSync(path.join(kit.dir, 'dist', 'paths.env')), 'no valid paths.env left behind');
  });
  check('sh missing config file: exit != 0 naming the file', () => {
    const res = runSh(script, ['--config', bash.toNative(path.join(kit.dir, 'absent.yaml'))], kit.bin);
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /absent\.yaml/);
  });
  check('sh missing paths.dist_dir: exit != 0 naming the key', () => {
    const bad = makeKit('shbad', goodConfig.replace('  dist_dir: dist\n', ''));
    const res = runSh(bash.toNative(path.join(bad.dir, 'resolve-env.sh')), [], bad.bin);
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /dist_dir/);
    assert.ok(!fs.existsSync(path.join(bad.dir, 'dist', 'paths.env')));
  });
  check('sh absolute config path rejected', () => {
    const bad = makeKit('shabs', goodConfig.replace('  logs_dir: logs', `  logs_dir: ${path.sep}etc${path.sep}logs`));
    const res = runSh(bash.toNative(path.join(bad.dir, 'resolve-env.sh')), [], bad.bin);
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /logs_dir/);
  });
} else {
  console.log('skip - bash not available');
}

for (const d of createdKits) fs.rmSync(d, { recursive: true, force: true });
if (failures > 0) {
  console.error(`test-resolve-env: ${failures} failure(s)`);
  process.exit(1);
}
console.log('test-resolve-env: all checks passed');
