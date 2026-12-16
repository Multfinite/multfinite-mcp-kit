// SW-E2.3 (I5 part 3): kit-status from generated data, /status JSON.
// Runs the real gen-pages generator in a throwaway kit copy, plus a
// dist/doctor-report.json (doctor shape, 3 machines), then asserts:
//   - CLI writes dist/kit-status.json with machines=3 and status matching
//     the generated pages + doctor report; no absolute paths / IPv4 in it;
//   - doctor machines in error -> overall "warning", never a false "ok";
//   - missing generated pages -> status "error", exit != 0;
//   - unavailable generator (gen-pages.mjs removed) -> explicit error,
//     exit != 0, JSON status "error" (false ok forbidden);
//   - --serve: GET /status returns the same JSON (200 when ok/warning,
//     503 when the generator is unavailable), other paths 404.
// Runs with: node --test tests/test-kit-status.mjs
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeKit({ doctorStatus = 'ok' } = {}) {
  const dir = fs.mkdtempSync(path.join(ROOT, '.kit-status-test-'));
  for (const f of ['gen-pages.mjs', 'kit-status.mjs', 'kit.config.yaml']) {
    fs.copyFileSync(path.join(ROOT, f), path.join(dir, f));
  }
  fs.cpSync(path.join(ROOT, 'templates'), path.join(dir, 'templates'), { recursive: true });
  const distDir = path.join(dir, 'dist');
  const gen = spawnSync(process.execPath, [path.join(dir, 'gen-pages.mjs')], { encoding: 'utf8' });
  assert.equal(gen.status, 0, gen.stderr);
  const names = ['host', 'workstation', 'wsl-debian'];
  fs.writeFileSync(path.join(distDir, 'doctor-report.json'), `${JSON.stringify({
    schema_version: 1,
    generated_at: '2026-01-01T00:00:00Z',
    config: 'kit.config.yaml',
    machines: names.map((name) => ({
      name,
      status: doctorStatus,
      error: doctorStatus === 'ok' ? null : `${name}/example-service unreachable`,
      services: [{ name: 'example-service', status: doctorStatus, path: `/${name}/example-service/mcp` }],
    })),
    summary: { machines: 3, ok: doctorStatus === 'ok' ? 3 : 0, error: doctorStatus === 'ok' ? 0 : 3, disabled: 0 },
  }, null, 2)}\n`);
  // Re-render doctor page from the report so pages stay consistent (SW-E5.2 path is gen-pages).
  const gen2 = spawnSync(process.execPath, [path.join(dir, 'gen-pages.mjs')], { encoding: 'utf8' });
  assert.equal(gen2.status, 0, gen2.stderr);
  return { dir, distDir };
}

function runStatus(dir, extraArgs = []) {
  return spawnSync(process.execPath, [path.join(dir, 'kit-status.mjs'), ...extraArgs], { encoding: 'utf8' });
}

function readStatus(distDir) {
  const text = fs.readFileSync(path.join(distDir, 'kit-status.json'), 'utf8');
  assert.doesNotMatch(text, /[A-Za-z]:[\\/]/, 'no windows absolute path in kit-status.json');
  assert.doesNotMatch(text, /\b(?:\d{1,3}\.){3}\d{1,3}\b/, 'no IPv4 address in kit-status.json');
  return JSON.parse(text);
}

test('kit-status: machines=3 and status matches generated pages + doctor (SW-E2.3)', (t) => {
  const { dir, distDir } = makeKit();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const r = runStatus(dir);
  assert.equal(r.status, 0, r.stderr);
  const body = readStatus(distDir);
  assert.equal(body.status, 'ok');
  assert.equal(body.machines, 3);
  assert.equal(body.machine_details.length, 3);
  assert.deepEqual(body.machine_details.map((m) => m.name), ['host', 'workstation', 'wsl-debian']);
  assert.equal(body.generator.status, 'ok');
  assert.equal(body.pages.files.length, 5);
  assert.ok(body.pages.files.every((p) => p.status === 'ok'));
  assert.equal(body.doctor.status, 'ok');
  const check = runStatus(dir, ['--check-only']);
  assert.equal(check.status, 0, check.stderr);
});

test('kit-status: doctor machines in error downgrade to warning, never false ok', (t) => {
  const { dir, distDir } = makeKit({ doctorStatus: 'error' });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const r = runStatus(dir);
  assert.equal(r.status, 0, r.stderr);
  const body = readStatus(distDir);
  assert.equal(body.status, 'warning');
  assert.equal(body.machines, 3);
  const check = runStatus(dir, ['--check-only']);
  assert.notEqual(check.status, 0, '--check-only must fail on warning');
});

test('kit-status: missing generated page is an explicit error, exit != 0', (t) => {
  const { dir, distDir } = makeKit();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.rmSync(path.join(distDir, 'index.html'));
  const r = runStatus(dir);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /kit-status: error:/);
  const body = readStatus(distDir);
  assert.equal(body.status, 'error');
  assert.equal(body.machines, 3);
});

test('kit-status: unavailable generator is an explicit error, false ok forbidden', (t) => {
  const { dir, distDir } = makeKit();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.rmSync(path.join(dir, 'gen-pages.mjs'));
  const r = runStatus(dir);
  assert.notEqual(r.status, 0);
  const body = readStatus(distDir);
  assert.equal(body.status, 'error');
  assert.equal(body.generator.status, 'error');
  assert.match(body.errors.join(' '), /generator unavailable/);
});

async function serveStatus(dir) {
  const child = spawn(process.execPath, [path.join(dir, 'kit-status.mjs'), '--serve', '--port', '0'], { encoding: 'utf8' });
  try {
    const port = await new Promise((resolvePort, reject) => {
      let buf = '';
      const timer = setTimeout(() => reject(new Error(`no listen line: ${buf}`)), 10000);
      child.stdout.on('data', (chunk) => {
        buf += chunk;
        const m = buf.match(/port=(\d+)/);
        if (m) { clearTimeout(timer); resolvePort(Number(m[1])); }
      });
      child.on('error', (err) => { clearTimeout(timer); reject(err); });
      child.on('exit', (code) => { clearTimeout(timer); reject(new Error(`server exited early (${code}): ${buf}`)); });
    });
    const base = `http://localhost:${port}`;
    const res = await fetch(`${base}/status`);
    const json = await res.json();
    const notFound = await fetch(`${base}/nope`);
    return { code: res.status, json, notFoundCode: notFound.status };
  } finally {
    child.kill();
  }
}

test('kit-status --serve: GET /status serves JSON with machines=3 (SW-E2.3)', async (t) => {
  const { dir } = makeKit();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { code, json, notFoundCode } = await serveStatus(dir);
  assert.equal(code, 200);
  assert.equal(json.machines, 3);
  assert.equal(json.status, 'ok');
  assert.equal(notFoundCode, 404);
});

test('kit-status --serve: unavailable generator -> /status 503 with explicit error', async (t) => {
  const { dir } = makeKit();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.rmSync(path.join(dir, 'gen-pages.mjs'));
  const { code, json } = await serveStatus(dir);
  assert.equal(code, 503);
  assert.equal(json.status, 'error');
  assert.equal(json.generator.status, 'error');
});

test('kit-status wrappers exist and the shell wrapper parses', (t) => {
  assert.ok(fs.existsSync(path.join(ROOT, 'kit-status.mjs')));
  assert.ok(fs.existsSync(path.join(ROOT, 'kit-status.ps1')));
  let scriptPath = path.join(ROOT, 'kit-status.sh');
  const probe = spawnSync('bash', ['-c', 'uname -s'], { encoding: 'utf8' });
  if (probe.status === 0 && /Linux/i.test(probe.stdout || '') && process.platform === 'win32') {
    scriptPath = scriptPath.replace(/^([A-Za-z]):[\\/]/, (m, d) => `/mnt/${d.toLowerCase()}/`).replaceAll('\\', '/');
  }
  const sh = spawnSync('bash', ['-n', scriptPath], { encoding: 'utf8' });
  if (sh.error && sh.error.code === 'ENOENT') {
    t.skip('bash not available');
    return;
  }
  assert.equal(sh.status, 0, sh.stderr);
});
