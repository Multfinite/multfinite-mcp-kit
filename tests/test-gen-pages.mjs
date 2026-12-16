// SW-E2.2 (I4): gen-pages generator over templates/*.html.tmpl.
// Runs the real generator against a throwaway kit copy (gen-pages.mjs +
// templates/ + kit.config.yaml) under the repo root, then asserts:
//   - exit 0 and the expected page set (index, one page per service, doctor);
//   - no unresolved {{token}}, no absolute paths / IPv4 in generated pages;
//   - REPRO (acceptance): a second run after a >1s gap leaves every generated
//     file byte-identical (empty diff) -- generated_at must not be wall clock;
//   - SOURCE_DATE_EPOCH pins generated_at;
//   - values are HTML-escaped (doctor-report.json detail reaches the page escaped);
//   - an unresolved template token fails loudly (exit != 0, names the token)
//     instead of emitting a page containing {{token}}.
// Runs with: node --test tests/test-gen-pages.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeKit() {
  // Under ROOT (not os.tmpdir()): WSL bash may not see other drives' temp dirs.
  const dir = fs.mkdtempSync(path.join(ROOT, '.gen-pages-test-'));
  fs.copyFileSync(path.join(ROOT, 'gen-pages.mjs'), path.join(dir, 'gen-pages.mjs'));
  fs.copyFileSync(path.join(ROOT, 'kit.config.yaml'), path.join(dir, 'kit.config.yaml'));
  fs.cpSync(path.join(ROOT, 'templates'), path.join(dir, 'templates'), { recursive: true });
  return dir;
}

function runGen(dir, extraArgs = [], extraEnv = {}) {
  return spawnSync(process.execPath, [path.join(dir, 'gen-pages.mjs'), ...extraArgs], {
    encoding: 'utf8',
    env: { ...process.env, ...extraEnv },
  });
}

function snapshot(distDir) {
  const out = {};
  for (const name of fs.readdirSync(distDir).sort()) {
    if (!name.endsWith('.html')) continue;
    const buf = fs.readFileSync(path.join(distDir, name));
    out[name] = createHash('sha256').update(buf).digest('hex');
  }
  return out;
}

const sleep1s = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1100);

test('gen-pages renders index, service and doctor pages from templates (SW-E2.2)', (t) => {
  const kit = makeKit();
  t.after(() => fs.rmSync(kit, { recursive: true, force: true }));
  const distDir = path.join(kit, 'dist');

  const r = runGen(kit);
  assert.equal(r.status, 0, r.stderr);
  const files = fs.readdirSync(distDir).filter((f) => f.endsWith('.html')).sort();
  assert.deepEqual(files, [
    'doctor-report.html',
    'host-example-service.html',
    'index.html',
    'workstation-example-service.html',
    'wsl-debian-example-service.html',
  ]);

  for (const name of files) {
    const body = fs.readFileSync(path.join(distDir, name), 'utf8');
    assert.doesNotMatch(body, /\{\{/, `${name}: no unresolved tokens`);
    assert.doesNotMatch(body, /[A-Za-z]:[\\/]/, `${name}: no windows absolute path`);
    assert.doesNotMatch(body, /\b(?:\d{1,3}\.){3}\d{1,3}\b/, `${name}: no IPv4 address`);
    assert.match(body, /^<!doctype html>/i, `${name}: starts with doctype`);
    assert.match(body, /<\/html>\n$/, `${name}: closes html with LF newline`);
    assert.doesNotMatch(body, /\r/, `${name}: LF-only line endings`);
  }

  const index = fs.readFileSync(path.join(distDir, 'index.html'), 'utf8');
  assert.match(index, /<td>host<\/td><td>example-service<\/td><td>\/host\/example-service\/mcp<\/td><td>ok<\/td>/);
  assert.match(index, /Machines: 3 &middot; Services: 3/);
  const service = fs.readFileSync(path.join(distDir, 'host-example-service.html'), 'utf8');
  assert.match(service, /<code>\/host\/example-service\/mcp<\/code>/);
  assert.match(service, /<title>host \/ example-service/);
});

test('gen-pages repro: second run leaves every page byte-identical (empty diff)', (t) => {
  const kit = makeKit();
  t.after(() => fs.rmSync(kit, { recursive: true, force: true }));
  const distDir = path.join(kit, 'dist');

  let r = runGen(kit);
  assert.equal(r.status, 0, r.stderr);
  const before = snapshot(distDir);
  assert.ok(Object.keys(before).length > 0, 'pages were generated');

  sleep1s(); // cross a wall-clock second: a now()-based generated_at would differ
  r = runGen(kit);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(snapshot(distDir), before, 're-run must not change any generated page');
});

test('gen-pages: SOURCE_DATE_EPOCH pins generated_at deterministically', (t) => {
  const kit = makeKit();
  t.after(() => fs.rmSync(kit, { recursive: true, force: true }));
  const r = runGen(kit, [], { SOURCE_DATE_EPOCH: '1700000000' });
  assert.equal(r.status, 0, r.stderr);
  const index = fs.readFileSync(path.join(kit, 'dist', 'index.html'), 'utf8');
  assert.match(index, /datetime="2023-11-14T22:13:20Z"/);
});

test('gen-pages: doctor values are HTML-escaped, _rows stay raw markup', (t) => {
  const kit = makeKit();
  t.after(() => fs.rmSync(kit, { recursive: true, force: true }));
  const distDir = path.join(kit, 'dist');
  fs.mkdirSync(distDir, { recursive: true });
  fs.writeFileSync(path.join(distDir, 'doctor-report.json'), JSON.stringify({
    checks: [{
      component: 'gateway', machine: 'host', check: 'responds',
      status: 'error', detail: '<script>"x"</script> & more',
    }],
  }));
  const r = runGen(kit);
  assert.equal(r.status, 0, r.stderr);
  const doctor = fs.readFileSync(path.join(distDir, 'doctor-report.html'), 'utf8');
  assert.match(doctor, /&lt;script&gt;&quot;x&quot;&lt;\/script&gt; &amp; more/);
  assert.doesNotMatch(doctor, /<script>"x"<\/script>/);
  assert.match(doctor, /<tr><td>gateway<\/td><td>host<\/td>/, 'checks_rows cells are real table markup');
  assert.match(doctor, /status-error">error</, 'overall status derived from checks');
});

test('gen-pages: doctor page agrees with SW-E5.1 doctor-report.json (SW-E5.2)', (t) => {
  const kit = makeKit();
  t.after(() => fs.rmSync(kit, { recursive: true, force: true }));
  const distDir = path.join(kit, 'dist');
  fs.mkdirSync(distDir, { recursive: true });
  const report = {
    schema_version: 1,
    generated_at: '2026-12-14T10:49:39.746Z',
    config: 'kit.config.yaml',
    components: {
      paths_env: 'error', upstreams_conf: 'ok', gateway_core: 'ok',
      errors: ['paths.env missing (paths.env from SW-E1.2 resolve-env); DIST_DIR taken from kit.config.yaml paths.dist_dir'],
    },
    machines: [{
      name: 'host', status: 'error', error: 'host/example-service: <b>down</b>',
      services: [{
        name: 'example-service', status: 'error', error: 'not resolved by discovery: missing port',
        host: null, port: null, source: null, path: '/host/example-service/mcp',
      }],
    }, {
      name: 'workstation', status: 'disabled', error: null,
      services: [{
        name: 'example-service', status: 'disabled', error: null,
        host: null, port: null, source: null, path: '/workstation/example-service/mcp',
      }],
    }],
    summary: { machines: 2, ok: 0, error: 1, disabled: 1 },
  };
  fs.writeFileSync(path.join(distDir, 'doctor-report.json'), JSON.stringify(report));
  const r = runGen(kit);
  assert.equal(r.status, 0, r.stderr);
  const doctor = fs.readFileSync(path.join(distDir, 'doctor-report.html'), 'utf8');
  // generated_at and summary come from the JSON, not from file mtimes.
  assert.match(doctor, /datetime="2026-12-14T10:49:39\.746Z">2026-12-14T10:49:39\.746Z</);
  assert.match(doctor, /2 machines: 0 ok, 1 error, 1 disabled; components: paths_env=error, upstreams_conf=ok, gateway_core=ok\./);
  assert.match(doctor, /status-error">error</, 'overall error from components/machines');
  // One row per component check and per service; cell values are escaped.
  assert.match(doctor, /<td>paths_env<\/td><td><\/td><td>component<\/td><td>error<\/td><td>paths\.env missing/);
  assert.match(doctor, /<td>doctor<\/td><td>host<\/td><td>example-service<\/td><td>error<\/td><td>not resolved by discovery: missing port<\/td>/);
  assert.match(doctor, /<td>doctor<\/td><td>workstation<\/td><td>example-service<\/td><td>disabled<\/td>/);
  assert.doesNotMatch(doctor, /\{\{/);
});

test('gen-pages: unresolved template token fails instead of emitting {{token}}', (t) => {
  const kit = makeKit();
  t.after(() => fs.rmSync(kit, { recursive: true, force: true }));
  const indexTmpl = path.join(kit, 'templates', 'index.html.tmpl');
  fs.writeFileSync(indexTmpl, `${fs.readFileSync(indexTmpl, 'utf8')}\n{{bogus_token}}\n`);
  const r = runGen(kit);
  assert.notEqual(r.status, 0, 'exit != 0');
  assert.match(r.stderr, /bogus_token/);
  assert.ok(!fs.existsSync(path.join(kit, 'dist', 'index.html')), 'no page written on failure');
});

test('gen-pages wrappers exist and the shell wrapper parses', (t) => {
  assert.ok(fs.existsSync(path.join(ROOT, 'gen-pages.mjs')));
  assert.ok(fs.existsSync(path.join(ROOT, 'gen-pages.ps1')));
  let scriptPath = path.join(ROOT, 'gen-pages.sh');
  const probe = spawnSync('bash', ['-c', 'uname -s'], { encoding: 'utf8' });
  if (probe.status === 0 && /Linux/i.test(probe.stdout || '') && process.platform === 'win32') {
    // WSL bash needs the Linux-style path form of the script.
    const wslPrefix = `/${'mnt'}/`;
    scriptPath = scriptPath.replace(/^([A-Za-z]):[\\/]/, (m, d) => `${wslPrefix}${d.toLowerCase()}/`).replaceAll('\\', '/');
  }
  const sh = spawnSync('bash', ['-n', scriptPath], { encoding: 'utf8' });
  if (sh.error && sh.error.code === 'ENOENT') {
    t.skip('bash not available');
    return;
  }
  assert.equal(sh.status, 0, sh.stderr);
});
