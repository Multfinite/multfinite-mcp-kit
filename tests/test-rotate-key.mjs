import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const script = path.join(root, 'rotate-key.mjs');

// Async spawn is required: a synchronous exec would block this process's
// event loop, and the stub server below could never answer the child's probe.
function runRotate(args) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(process.execPath, [script, ...args], { cwd: root });
    let stdout = '', stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', rejectPromise);
    child.on('close', (code) => {
      if (code === 0) resolvePromise(stdout);
      else rejectPromise(Object.assign(new Error(`rotate-key exited ${code}`), { stdout, stderr, code }));
    });
  });
}
async function runRotateExpectFail(args) {
  try {
    await runRotate(args);
  } catch (err) {
    return err;
  }
  assert.fail('rotate-key must exit != 0');
}

// Stub protected endpoint: accepts only the key currently in the secret file
// (stands in for nginx/gateway after reload re-reads the secret).
async function startStub(secretFile) {
  const server = http.createServer((req, res) => {
    const current = readFileSync(secretFile, 'utf8').trim();
    if (req.headers['x-api-key'] !== current) {
      res.writeHead(401, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ error: 'unauthorized' }));
    }
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'not_found' }));
  });
  await new Promise((resolvePromise) => server.listen(0, 'localhost', resolvePromise));
  return { server, url: `http://localhost:${server.address().port}/servers/one/mcp` };
}

test('rotation: new key passes probe, old key 401, client config updated (SW-E4.2)', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'rotate-key-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const secretFile = path.join(dir, 'api-key');
  const clientConfig = path.join(dir, 'client.env');
  const oldKey = 'old-test-key-for-rotation';
  writeFileSync(secretFile, `${oldKey}\n`);
  writeFileSync(clientConfig, 'SOME_OTHER=value\nKIT_API_KEY=stale\n');

  const { server, url } = await startStub(secretFile);
  t.after(async () => { server.closeAllConnections?.(); await new Promise((r) => server.close(r)); });

  const out = await runRotate([
    '--secret-file', secretFile,
    '--client-config', clientConfig,
    '--probe-url', url,
    '--skip-nginx-reload',
  ]);
  assert.match(out, /nginx reload skipped/);
  assert.match(out, /probe passed/);
  assert.doesNotMatch(out, /old-test-key/, 'key material must never be printed');

  const newKey = readFileSync(secretFile, 'utf8').trim();
  assert.notEqual(newKey, oldKey);
  assert.match(newKey, /^[0-9a-f]{64}$/);
  const clientBody = readFileSync(clientConfig, 'utf8');
  assert.match(clientBody, /^KIT_API_KEY=[0-9a-f]{64}$/m);
  assert.ok(clientBody.includes(newKey), 'client config must carry the new key (checked without printing it)');
  assert.ok(clientBody.includes('SOME_OTHER=value'), 'unrelated client config lines must survive');

  // Independent re-check of the acceptance probes.
  assert.equal((await fetch(url, { headers: { 'X-API-Key': oldKey } })).status, 401);
  assert.notEqual((await fetch(url, { headers: { 'X-API-Key': newKey } })).status, 401);
});

test('rollback: endpoint accepting the old key restores the previous secret', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'rotate-key-rollback-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const secretFile = path.join(dir, 'api-key');
  const oldKey = 'rollback-test-key';
  writeFileSync(secretFile, `${oldKey}\n`);
  // Broken stub: accepts everything, so the old key never gets 401.
  const server = http.createServer((req, res) => { res.writeHead(404); res.end('{}'); });
  await new Promise((resolvePromise) => server.listen(0, 'localhost', resolvePromise));
  t.after(async () => { server.closeAllConnections?.(); await new Promise((r) => server.close(r)); });
  const url = `http://localhost:${server.address().port}/servers/one/mcp`;

  const err = await runRotateExpectFail([
    '--secret-file', secretFile,
    '--probe-url', url,
    '--skip-nginx-reload',
  ]);
  assert.match(`${err.stdout}${err.stderr}`, /rolled back/);
  assert.equal(readFileSync(secretFile, 'utf8').trim(), oldKey);
});

test('refuses to overwrite an *.example file', async () => {
  const example = path.join(root, 'secrets', 'api-key.example');
  const before = readFileSync(example, 'utf8');
  await runRotateExpectFail([
    '--secret-file', example,
    '--probe-url', 'http://localhost:1/servers/one/mcp',
    '--skip-nginx-reload',
    '--skip-probe',
  ]);
  assert.equal(readFileSync(example, 'utf8'), before);
  assert.equal(existsSync(path.join(root, 'secrets', 'api-key.example')), true);
});
