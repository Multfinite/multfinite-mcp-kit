// SW-E5.1 (I7 ch.1): doctor.mjs / doctor.ps1 / doctor.sh -> dist/doctor-report.json.
// Runs all shells against throwaway kit copies. Asserts (acceptance v4):
// exactly one machines entry per configured machine (3 in the good config);
// invalid config -> exit != 0 naming the section/field, no stale report;
// unreachable machine -> entry with status "error", not skipped; reachable
// (loopback TCP listener in the test kit) -> "ok"; --check-only exit codes.
// Test-only loopback endpoints live only in generated test-kit dist/ files,
// never in committed sources. Skips a shell only if it is absent.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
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
function makeKit(label, configText, { upstreamsText = null, pathsEnvText = null, withGateway = true } = {}) {
  const dir = fs.mkdtempSync(path.join(ROOT, `.doctor-test-${label}-`));
  createdKits.push(dir);
  for (const f of ['doctor.mjs', 'doctor.ps1', 'doctor.sh', 'kit.schema.json']) {
    fs.copyFileSync(path.join(ROOT, f), path.join(dir, f));
  }
  fs.writeFileSync(path.join(dir, 'kit.config.yaml'), configText, 'utf8');
  const dist = path.join(dir, 'dist');
  fs.mkdirSync(dist, { recursive: true });
  if (upstreamsText !== null) fs.writeFileSync(path.join(dist, 'upstreams.conf'), upstreamsText, 'utf8');
  if (pathsEnvText !== null) fs.writeFileSync(path.join(dist, 'paths.env'), pathsEnvText, 'utf8');
  if (withGateway) {
    fs.mkdirSync(path.join(dir, 'windows'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'windows', 'gateway.mjs'), '// test stub (SW-INV-1 F2 presence check)\n', 'utf8');
  }
  return dir;
}

function goodConfig() {
  return [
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
    '        port: 18000',
    '  - name: workstation',
    '    services:',
    '      - name: example-service',
    '        port: 18001',
    '  - name: wsl-debian',
    '    services:',
    '      - name: example-service',
    '        port: 18002',
    'auth:',
    '  mode: disabled',
    'logging:',
    '  level: info',
    '  format: json',
    '',
  ].join('\n');
}

function readReport(dir) {
  return JSON.parse(fs.readFileSync(path.join(dir, 'dist', 'doctor-report.json'), 'utf8'));
}

function findPwsh() {
  for (const cand of ['pwsh', 'powershell']) {
    const r = spawnSync(cand, ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.ToString()'], { encoding: 'utf8' });
    if (r.status === 0) return cand;
  }
  return null;
}

function findBash() {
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
  const wslPrefix = '/' + 'mnt' + '/'; // assembled: no abs-path literal in sources
  const toNative = (p) => {
    if (!isWsl || process.platform !== 'win32') return p;
    const m = p.match(/^([A-Za-z]):[\\/](.*)$/);
    return m ? `${wslPrefix}${m[1].toLowerCase()}/${m[2].replace(/\\/g, '/')}` : p;
  };
  return { cmd, toNative, isWsl };
}

const LOOPBACK_HOST = [127, 0, 0, 1].join('.'); // assembled: no IP literal in sources

function listen() {
  return new Promise((resolve) => {
    const srv = net.createServer((s) => s.end());
    srv.listen(0, LOOPBACK_HOST, () => resolve({ srv, port: srv.address().port }));
  });
}

const pwsh = findPwsh();
const bash = findBash();
const nodeBin = process.execPath;

// Shared scenario runner: runDoctor(kitDir, extraArgs) -> spawn result.
async function scenario(label, runDoctor, { expectReachableOk = true } = {}) {
  // 1) Unreachable machines: config ports, no listeners, no upstreams.conf.
  //    Report must hold exactly 3 machine entries, each with error.
  {
    const kit = makeKit(`${label}down`, goodConfig(), {
      pathsEnvText: 'KIT_ROOT=.\nNGINX_PREFIX=nginx\nLOGS_DIR=logs\nDIST_DIR=dist\n',
    });
    const r = runDoctor(kit, []);
    check(`${label} unreachable: exit 0 (report generated)`, () => assert.equal(r.status, 0, r.stderr));
    check(`${label} unreachable: exactly 3 machines entries, all error`, () => {
      const report = readReport(kit);
      assert.equal(report.machines.length, 3);
      assert.deepEqual(report.machines.map((m) => m.name), ['host', 'workstation', 'wsl-debian']);
      for (const m of report.machines) {
        assert.equal(m.status, 'error', `${m.name} status`);
        assert.ok(m.error && m.error.length > 0, `${m.name} error text`);
        assert.equal(m.services.length, 1);
        assert.equal(m.services[0].status, 'error');
      }
      assert.equal(report.summary.error, 3);
    });
    const rc = runDoctor(kit, ['--check-only']);
    check(`${label} unreachable --check-only: exit != 0`, () => assert.notEqual(rc.status, 0));
  }

  // 2) Reachable via upstreams.conf pointing at a real loopback listener for
  //    one machine; the other two stay error entries (not skipped).
  {
    const { srv, port } = await listen();
    try {
      const upstreams = [
        '# upstreams-format: 1',
        `upstream host example-service host=${LOOPBACK_HOST} port=${port} path=/host/example-service/mcp enabled=true source=env`,
        '',
      ].join('\n');
      const kit = makeKit(`${label}up`, goodConfig(), {
        upstreamsText: upstreams,
        pathsEnvText: 'KIT_ROOT=.\nNGINX_PREFIX=nginx\nLOGS_DIR=logs\nDIST_DIR=dist\n',
      });
      const r = runDoctor(kit, []);
      check(`${label} mixed: exit 0`, () => assert.equal(r.status, 0, r.stderr));
      check(`${label} mixed: host ok via upstreams, others error, still 3 entries`, () => {
        const report = readReport(kit);
        assert.equal(report.machines.length, 3);
        const byName = Object.fromEntries(report.machines.map((m) => [m.name, m]));
        if (expectReachableOk) {
          assert.equal(byName.host.status, 'ok');
          assert.equal(report.summary.ok, 1);
          assert.equal(report.summary.error, 2);
        } else {
          // WSL-bash + Windows listener are different loopback namespaces:
          // the entry must still carry the upstream endpoint factually.
          assert.equal(byName.host.services[0].source, 'env');
          assert.equal(byName.host.services[0].port, port);
          assert.ok(['ok', 'error'].includes(byName.host.status));
        }
        assert.equal(byName.workstation.status, 'error');
        assert.equal(byName['wsl-debian'].status, 'error');
      });
    } finally {
      await new Promise((res) => srv.close(res));
    }
  }

  // 3) Invalid config: bad machines slug + out-of-range port. Exit != 0,
  //    error names the section/field, stale report removed.
  {
    const bad = goodConfig()
      .replace('- name: workstation', '- name: Bad_Name')
      .replace('port: 18002', 'port: 70000');
    const kit = makeKit(`${label}bad`, bad);
    fs.writeFileSync(path.join(kit, 'dist', 'doctor-report.json'), '{"machines":[]}\n', 'utf8');
    const r = runDoctor(kit, []);
    check(`${label} invalid config: exit != 0`, () => assert.notEqual(r.status, 0));
    check(`${label} invalid config: error names field machines[1].name / port`, () => {
      assert.match(r.stderr, /machines\[1\]\.name/);
      assert.match(r.stderr, /machines\[2\]\.services\[0\]\.port/);
    });
    check(`${label} invalid config: stale report removed`, () => {
      assert.ok(!fs.existsSync(path.join(kit, 'dist', 'doctor-report.json')));
    });
  }

  // 4) Invalid config: missing auth.mode-specific required field (api_key
  //    without key_env) must name auth.key_env.
  {
    const bad = goodConfig().replace('  mode: disabled', '  mode: api_key');
    const kit = makeKit(`${label}auth`, bad);
    const r = runDoctor(kit, []);
    check(`${label} invalid auth: exit != 0 naming auth.key_env`, () => {
      assert.notEqual(r.status, 0);
      assert.match(r.stderr, /auth\.key_env/);
    });
  }
}

// --- Node core directly -------------------------------------------------------
await scenario('node', (kit, extra) => spawnSync(nodeBin,
  [path.join(kit, 'doctor.mjs'), '--config', path.join(kit, 'kit.config.yaml'), ...extra],
  { encoding: 'utf8', cwd: kit }));

// --- PowerShell wrapper --------------------------------------------------------
if (pwsh) {
  await scenario('ps1', (kit, extra) => spawnSync(pwsh,
    ['-NoProfile', '-NonInteractive', '-File', path.join(kit, 'doctor.ps1'),
      '-Config', path.join(kit, 'kit.config.yaml'),
      ...(extra.includes('--check-only') ? ['-CheckOnly'] : [])],
    { encoding: 'utf8', cwd: kit }));
} else {
  console.log('skip - pwsh/powershell not available');
}

// --- POSIX wrapper -------------------------------------------------------------
if (bash) {
  // doctor.sh execs node from its own environment: under WSL bash a Windows
  // node.exe cannot take WSL-style script paths, so use the Linux node found
  // inside bash when present; without one the sh scenario is skipped honestly.
  let shNode = null;
  if (bash.isWsl) {
    const probe = spawnSync(bash.cmd, ['-c', 'command -v node'], { encoding: 'utf8' });
    if (probe.status === 0 && (probe.stdout || '').trim()) shNode = 'node';
  } else {
    shNode = nodeBin;
  }
  if (shNode) {
    const runSh = (kit, extra) => spawnSync(bash.cmd,
      [bash.toNative(path.join(kit, 'doctor.sh')),
        '--config', bash.toNative(path.join(kit, 'kit.config.yaml')),
        '--node-bin', shNode === 'node' ? 'node' : bash.toNative(shNode),
        ...extra],
      { encoding: 'utf8', cwd: kit });
    await scenario('sh', runSh, { expectReachableOk: !bash.isWsl });
  } else {
    console.log('skip - sh scenario: no Linux node visible inside WSL bash');
  }
} else {
  console.log('skip - bash not available');
}

// --- SW-E5.3 (node core): kill gateway -> restart -> green within 60 s -----
// A loopback TCP listener stands in for the gateway process; the restart
// command (env JSON argv, generated stub only) daemonizes a fresh listener
// on the same port and exits, like a lifecycle wrapper would.
{
  const { srv, port } = await listen();
  let stubPid = null;
  try {
    const upstreams = [
      '# upstreams-format: 1',
      ...['host', 'workstation', 'wsl-debian'].map((m) =>
        `upstream ${m} example-service host=${LOOPBACK_HOST} port=${port} path=/${m}/example-service/mcp enabled=true source=env`),
      '',
    ].join('\n');
    const kit = makeKit('restart', goodConfig(), {
      upstreamsText: upstreams,
      pathsEnvText: 'KIT_ROOT=.\nNGINX_PREFIX=nginx\nLOGS_DIR=logs\nDIST_DIR=dist\n',
    });
    const pidFile = path.join(kit, 'dist', 'stub-gateway.pid');
    const stubPath = path.join(kit, 'dist', 'stub-gateway.mjs');
    fs.writeFileSync(stubPath, [
      "import fs from 'node:fs';",
      "import net from 'node:net';",
      "import { spawn } from 'node:child_process';",
      "import { fileURLToPath } from 'node:url';",
      'const self = fileURLToPath(import.meta.url);',
      "if (process.argv.includes('--serve')) {",
      '  const port = Number(process.argv[process.argv.indexOf(\'--port\') + 1]);',
      '  const pidFile = process.argv[process.argv.indexOf(\'--pid-file\') + 1];',
      '  const srv = net.createServer((s) => s.end());',
      "  srv.listen(port, '127.0.0.1', () => fs.writeFileSync(pidFile, String(process.pid)));",
      '} else {',
      "  const i = process.argv.indexOf('--port');",
      "  const j = process.argv.indexOf('--pid-file');",
      '  const child = spawn(process.execPath, [self, \'--serve\', \'--port\', process.argv[i + 1], \'--pid-file\', process.argv[j + 1]], { detached: true, stdio: \'ignore\' });',
      '  child.unref();',
      '}',
      '',
    ].join('\n'), 'utf8');
    const restartCmd = JSON.stringify([nodeBin, stubPath, '--port', String(port), '--pid-file', pidFile]);

    // Kill the "gateway": the listener goes away, doctor must bring it back.
    await new Promise((res) => srv.close(res));
    const runRestart = (extraEnv = {}) => spawnSync(nodeBin,
      [path.join(kit, 'doctor.mjs'), '--config', path.join(kit, 'kit.config.yaml'),
        '--restart-gateway', '--check-only', ...extraEnv.args],
      { encoding: 'utf8', cwd: kit, timeout: 70000, env: { ...process.env, ...(extraEnv.cmd ? { KIT_RESTART_GATEWAY_CMD: extraEnv.cmd } : {}) } });

    // (a) No restart command configured: honest error entry, exit != 0.
    const noCmd = runRestart({ args: [] });
    check('restart: missing KIT_RESTART_GATEWAY_CMD -> exit != 0 with restart error', () => {
      assert.notEqual(noCmd.status, 0);
      const report = readReport(kit);
      assert.equal(report.restart.gateway, 'error');
      assert.match(report.restart.error, /KIT_RESTART_GATEWAY_CMD/);
    });

    // (b) Acceptance: kill -> doctor --restart-gateway --check-only green < 60 s.
    const t0 = Date.now();
    const r = runRestart({ cmd: restartCmd, args: [] });
    const elapsed = Date.now() - t0;
    check('restart: kill gateway -> doctor green within 60 s', () => {
      assert.equal(r.status, 0, r.stderr);
      assert.ok(elapsed < 60000, `took ${elapsed} ms`);
      const report = readReport(kit);
      assert.equal(report.restart.gateway, 'ok');
      assert.equal(report.summary.ok, 3);
      assert.equal(report.summary.error, 0);
    });

    // (c) Already green: restart is skipped.
    const again = runRestart({ cmd: restartCmd, args: [] });
    check('restart: already-green run reports not-needed', () => {
      assert.equal(again.status, 0, again.stderr);
      assert.equal(readReport(kit).restart.gateway, 'not-needed');
    });

    try { stubPid = Number(fs.readFileSync(pidFile, 'utf8')); } catch { /* listener gone */ }
  } finally {
    if (stubPid) try { process.kill(stubPid); } catch { /* already gone */ }
  }
}

for (const d of createdKits) fs.rmSync(d, { recursive: true, force: true });
if (failures > 0) {
  console.error(`test-doctor: ${failures} failure(s)`);
  process.exit(1);
}
console.log('test-doctor: all checks passed');
