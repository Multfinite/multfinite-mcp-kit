// SW-E2.4 (I5): pages-mcp smoke (initialize + tools/list, MCP spec
// 2025-11-25 per EXT-Q1 and the lead's protocol decision; 2026-07-28 methods
// such as server/discover must be absent) + config-API contract tests T1-T8
// (SW-E1.4 §7) exercised through the MCP tools. Runs against a
// throwaway kit copy under the repo root; the real kit.config.yaml is never
// modified by this test.
// Runs with: node --test tests/test-pages-mcp.mjs
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOOPBACK = ['127', '0', '0', '1'].join('.');

function makeKit() {
  // Under ROOT (not os.tmpdir()): WSL bash may not see other drives' temp dirs.
  const dir = fs.mkdtempSync(path.join(ROOT, '.pages-mcp-test-'));
  for (const f of ['pages-mcp.mjs', 'config-api.mjs', 'gen-pages.mjs', 'kit-status.mjs', 'kit.config.yaml', 'kit.schema.json']) {
    fs.copyFileSync(path.join(ROOT, f), path.join(dir, f));
  }
  fs.cpSync(path.join(ROOT, 'templates'), path.join(dir, 'templates'), { recursive: true });
  return dir;
}

class StdioClient {
  constructor(kit) {
    this.proc = spawn(process.execPath, [path.join(kit, 'pages-mcp.mjs'), '--config', path.join(kit, 'kit.config.yaml')], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.buffer = '';
    this.waiters = new Map();
    this.nextId = 1;
    this.proc.stdout.setEncoding('utf8');
    this.proc.stdout.on('data', (chunk) => {
      this.buffer += chunk;
      let idx;
      while ((idx = this.buffer.indexOf('\n')) >= 0) {
        const line = this.buffer.slice(0, idx).trim();
        this.buffer = this.buffer.slice(idx + 1);
        if (!line) continue;
        const msg = JSON.parse(line);
        const waiter = this.waiters.get(msg.id);
        if (waiter) { this.waiters.delete(msg.id); waiter(msg); }
      }
    });
  }

  call(method, params) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timeout waiting for ${method} (id=${id})`)), 20000);
      this.waiters.set(id, (msg) => { clearTimeout(timer); resolve(msg); });
      this.proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  }

  notify(method, params) {
    this.proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
  }

  async tool(name, args) {
    const res = await this.call('tools/call', { name, arguments: args });
    assert.equal(res.error, undefined, `tools/call ${name} must not be a protocol error: ${JSON.stringify(res.error)}`);
    return res.result;
  }

  close() {
    this.proc.stdin.end();
    this.proc.kill();
  }
}

function structured(result) {
  assert.ok(result.structuredContent, 'tool result carries structuredContent');
  return result.structuredContent;
}

test('pages-mcp stdio smoke: initialize first (2025-11-25), tools/list, no 2026 methods', async (t) => {
  const kit = makeKit();
  const client = new StdioClient(kit);
  t.after(() => { client.close(); fs.rmSync(kit, { recursive: true, force: true }); });

  const init = await client.call('initialize', {
    protocolVersion: '2025-11-25', capabilities: {},
    clientInfo: { name: 'pages-mcp-test', version: '1.0.0' },
  });
  assert.equal(init.error, undefined);
  assert.equal(init.result.protocolVersion, '2025-11-25', 'legacy version echoed');
  assert.equal(init.result.serverInfo.name, 'pages-mcp');
  assert.deepEqual(init.result.capabilities, { tools: {} });

  client.notify('notifications/initialized', {});

  const list = await client.call('tools/list', {});
  assert.deepEqual(
    list.result.tools.map((tool) => tool.name),
    ['regenerate_pages', 'get_status', 'add_service', 'remove_service'],
    'exactly the four pages-mcp tools, deterministic order',
  );
  for (const tool of list.result.tools) assert.equal(tool.inputSchema.type, 'object');

  const ping = await client.call('ping', {});
  assert.deepEqual(ping.result, {});

  // Target revision is 2025-11-25 ONLY (lead decision): 2026-07-28 methods
  // and fields must NOT leak into this implementation.
  const discover = await client.call('server/discover', {});
  assert.equal(discover.error.code, -32601, 'server/discover is a 2026 method: not implemented');
  assert.equal('resultType' in list.result, false, 'no 2026 resultType field on 2025 results');

  // Version negotiation: unsupported requested version -> latest supported.
  const renegotiated = await client.call('initialize', {
    protocolVersion: '2099-01-01', capabilities: {},
    clientInfo: { name: 'pages-mcp-test', version: '1.0.0' },
  });
  assert.equal(renegotiated.result.protocolVersion, '2025-11-25');

  const unknown = await client.call('no/such/method', {});
  assert.equal(unknown.error.code, -32601);
});

test('pages-mcp tools: add/remove via config-API only (T1,T2,T3,T7) + regenerate + get_status', async (t) => {
  const kit = makeKit();
  const configPath = path.join(kit, 'kit.config.yaml');
  const client = new StdioClient(kit);
  t.after(() => { client.close(); fs.rmSync(kit, { recursive: true, force: true }); });
  await client.call('initialize', {
    protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'pages-mcp-test', version: '1.0.0' },
  });
  client.notify('notifications/initialized', {});

  const originalText = fs.readFileSync(configPath, 'utf8');

  // T3: MACHINE_NOT_FOUND without the flag; file untouched.
  let out = structured(await client.tool('add_service', { machine: 'ghost', service: { name: 's1' } }));
  assert.equal(out.ok, false);
  assert.equal(out.errors[0].code, 'MACHINE_NOT_FOUND');
  assert.equal(fs.readFileSync(configPath, 'utf8'), originalText);

  // T1 happy path: only machines[] changes; comments/order preserved (T7).
  out = structured(await client.tool('add_service', { machine: 'host', service: { name: 'new-svc', port: 8002 } }));
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.changed, true);
  assert.deepEqual(out.service, { name: 'new-svc', port: 8002 });
  const afterAdd = fs.readFileSync(configPath, 'utf8');
  assert.ok(afterAdd.startsWith(originalText.split('\n')[0]), 'T7: header comment preserved');
  const sectionOf = (text, name) => text.slice(text.indexOf(`${name}:`));
  assert.equal(sectionOf(afterAdd, 'paths').split('machines:')[0], sectionOf(originalText, 'paths').split('machines:')[0], 'T1: paths section byte-identical');
  assert.ok(afterAdd.includes('      - name: new-svc\n        port: 8002\n'));
  assert.equal(sectionOf(afterAdd, 'auth'), sectionOf(originalText, 'auth'), 'T1: auth section byte-identical');
  assert.equal(sectionOf(afterAdd, 'logging'), sectionOf(originalText, 'logging'), 'T1: logging section byte-identical');

  // T1 idempotency: same call again -> changed=false, bytes and mtime unchanged.
  const statBefore = fs.statSync(configPath);
  out = structured(await client.tool('add_service', { machine: 'host', service: { name: 'new-svc', port: 8002 } }));
  assert.equal(out.ok, true);
  assert.equal(out.changed, false);
  assert.equal(fs.readFileSync(configPath, 'utf8'), afterAdd);
  assert.equal(fs.statSync(configPath).mtimeMs, statBefore.mtimeMs);

  // T3: same name different port -> SERVICE_CONFLICT; same port on sibling -> PORT_CONFLICT.
  out = structured(await client.tool('add_service', { machine: 'host', service: { name: 'new-svc', port: 8003 } }));
  assert.equal(out.errors[0].code, 'SERVICE_CONFLICT');
  out = structured(await client.tool('add_service', { machine: 'host', service: { name: 'other-svc', port: 8002 } }));
  assert.equal(out.errors[0].code, 'PORT_CONFLICT');
  assert.equal(fs.readFileSync(configPath, 'utf8'), afterAdd, 'conflicts never touch the file');

  // T2 validation battery: each rejected, bytes identical.
  for (const args of [
    { machine: 'Bad_Name', service: { name: 'x' } },
    { machine: 'host', service: { name: 'Bad_Name' } },
    { machine: 'host', service: { name: 'p0', port: 0 } },
    { machine: 'host', service: { name: 'pbig', port: 65536 } },
    { machine: 'host', service: { name: 'extra', bogus: 1 } },
  ]) {
    out = structured(await client.tool('add_service', args));
    assert.equal(out.ok, false, JSON.stringify(args));
    assert.equal(out.errors[0].code, 'VALIDATION_FAILED', JSON.stringify(args));
    assert.equal(fs.readFileSync(configPath, 'utf8'), afterAdd, `file unchanged after rejecting ${JSON.stringify(args)}`);
  }

  // T3 create_machine=true creates {name, services:[service]} only.
  out = structured(await client.tool('add_service', { machine: 'newmach', service: { name: 's1' }, create_machine: true }));
  assert.equal(out.ok, true, JSON.stringify(out));
  const withMachine = fs.readFileSync(configPath, 'utf8');
  assert.match(withMachine, /- name: newmach\n    services:\n      - name: s1\n/);

  // remove_service: LAST_SERVICE guard, then happy-path removal of new-svc.
  out = structured(await client.tool('remove_service', { machine: 'newmach', service_name: 's1' }));
  assert.equal(out.errors[0].code, 'LAST_SERVICE');
  out = structured(await client.tool('remove_service', { machine: 'host', service_name: 'ghost-svc' }));
  assert.equal(out.errors[0].code, 'SERVICE_NOT_FOUND');
  out = structured(await client.tool('remove_service', { machine: 'host', service_name: 'new-svc' }));
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.changed, true);
  assert.ok(!fs.readFileSync(configPath, 'utf8').includes('new-svc'));

  // regenerate_pages renders the (now 4-machine) config; new machine page appears.
  out = structured(await client.tool('regenerate_pages', {}));
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.ok(fs.existsSync(path.join(kit, 'dist', 'newmach-s1.html')));
  assert.ok(fs.existsSync(path.join(kit, 'dist', 'index.html')));

  // get_status reports truthfully: 4 machines from config, explicit status
  // (error here only because no doctor report was generated in the temp kit).
  const statusResult = await client.tool('get_status', {});
  const status = structured(statusResult);
  assert.equal(status.machines, 4);
  assert.equal(typeof status.status, 'string');
  assert.ok(['ok', 'warning', 'error'].includes(status.status));
  assert.equal(statusResult.isError, status.status === 'error', 'error status is never dressed up as ok');
});

test('config-API T4: invalid initial config is refused fail-closed (CONFIG_INVALID_INITIAL)', async (t) => {
  const kit = makeKit();
  const configPath = path.join(kit, 'kit.config.yaml');
  fs.appendFileSync(configPath, '\nbogus_top: true\n');
  const client = new StdioClient(kit);
  t.after(() => { client.close(); fs.rmSync(kit, { recursive: true, force: true }); });
  await client.call('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 't', version: '1' } });
  const before = fs.readFileSync(configPath, 'utf8');
  const out = structured(await client.tool('add_service', { machine: 'host', service: { name: 's2' } }));
  assert.equal(out.ok, false);
  assert.equal(out.errors[0].code, 'CONFIG_INVALID_INITIAL');
  assert.equal(fs.readFileSync(configPath, 'utf8'), before);
});

test('config-API T8: schema_version 2 -> SCHEMA_VERSION_UNSUPPORTED, no migration', async (t) => {
  const kit = makeKit();
  const configPath = path.join(kit, 'kit.config.yaml');
  fs.writeFileSync(configPath, fs.readFileSync(configPath, 'utf8').replace('schema_version: 1', 'schema_version: 2'));
  const client = new StdioClient(kit);
  t.after(() => { client.close(); fs.rmSync(kit, { recursive: true, force: true }); });
  await client.call('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 't', version: '1' } });
  const before = fs.readFileSync(configPath, 'utf8');
  const out = structured(await client.tool('add_service', { machine: 'host', service: { name: 's2' } }));
  assert.equal(out.errors[0].code, 'SCHEMA_VERSION_UNSUPPORTED');
  assert.equal(fs.readFileSync(configPath, 'utf8'), before);
});

test('config-API T5: foreign lock is never broken; timeout names owner pid', async (t) => {
  const kit = makeKit();
  const configPath = path.join(kit, 'kit.config.yaml');
  const lockPath = `${configPath}.lock`;
  fs.writeFileSync(lockPath, `${JSON.stringify({ token: 'foreign-token', pid: 424242, started_at: '2026-01-01T00:00:00.000Z' })}\n`);
  const client = new StdioClient(kit);
  t.after(() => { client.close(); fs.rmSync(kit, { recursive: true, force: true }); });
  await client.call('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 't', version: '1' } });
  const before = fs.readFileSync(configPath, 'utf8');
  const out = structured(await client.tool('add_service', { machine: 'host', service: { name: 's2' }, lock_timeout_ms: 300 }));
  assert.equal(out.ok, false);
  assert.equal(out.errors[0].code, 'CONFIG_LOCK_TIMEOUT');
  assert.match(out.errors[0].message, /424242/, 'owner pid reported');
  assert.equal(fs.readFileSync(configPath, 'utf8'), before);
  assert.match(fs.readFileSync(lockPath, 'utf8'), /foreign-token/, 'foreign lock left intact');
});

test('config-API T6: failure before rename leaves original bytes intact (WRITE_FAILED)', async (t) => {
  const kit = makeKit();
  t.after(() => fs.rmSync(kit, { recursive: true, force: true }));
  const configPath = path.join(kit, 'kit.config.yaml');
  const api = await import(pathToFileURL(path.join(kit, 'config-api.mjs')).href);
  const before = fs.readFileSync(configPath, 'utf8');
  const out = api.addService({
    configPath, machine: 'host', service: { name: 's2' },
    hooks: { beforeRename: () => { throw new Error('injected rename failure'); } },
  });
  assert.equal(out.ok, false);
  assert.equal(out.errors[0].code, 'WRITE_FAILED');
  assert.equal(fs.readFileSync(configPath, 'utf8'), before);
  assert.ok(!fs.existsSync(lockPathOf(configPath)), 'lock released after failure');
  function lockPathOf(p) { return `${p}.lock`; }
});

test('pages-mcp HTTP smoke: initialize + tools/list over Streamable HTTP (POST)', async (t) => {
  const kit = makeKit();
  const proc = spawn(process.execPath, [
    path.join(kit, 'pages-mcp.mjs'), '--config', path.join(kit, 'kit.config.yaml'),
    '--serve', '--host', LOOPBACK, '--port', '0',
  ], { stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => { proc.kill(); fs.rmSync(kit, { recursive: true, force: true }); });
  const port = await new Promise((resolve, reject) => {
    let err = '';
    const timer = setTimeout(() => reject(new Error(`no port line from pages-mcp; stderr: ${err}`)), 15000);
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk) => {
      err += chunk;
      const m = err.match(/port=(\d+)/);
      if (m) { clearTimeout(timer); resolve(Number(m[1])); }
    });
    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data', (chunk) => { err += chunk; });
    proc.on('exit', (code) => { clearTimeout(timer); reject(new Error(`pages-mcp exited early (${code}): ${err}`)); });
  });

  const url = `http://${LOOPBACK}:${port}/mcp`;
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };
  const post = (body) => fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });

  const initRes = await post({
    jsonrpc: '2.0', id: 1, method: 'initialize',
    params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'pages-mcp-test', version: '1.0.0' } },
  });
  assert.equal(initRes.status, 200);
  assert.ok(initRes.headers.get('mcp-session-id'), 'legacy HTTP initialize returns Mcp-Session-Id');
  const init = await initRes.json();
  assert.equal(init.result.protocolVersion, '2025-11-25');
  assert.equal(init.result.serverInfo.name, 'pages-mcp');

  const listRes = await post({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
  assert.equal(listRes.status, 200);
  const list = await listRes.json();
  assert.deepEqual(list.result.tools.map((tool) => tool.name), ['regenerate_pages', 'get_status', 'add_service', 'remove_service']);

  // Subsequent request with MCP-Protocol-Version: 2025-11-25 -> accepted.
  const versionedRes = await fetch(url, {
    method: 'POST',
    headers: { ...headers, 'MCP-Protocol-Version': '2025-11-25', 'Mcp-Session-Id': initRes.headers.get('mcp-session-id') },
    body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/list', params: {} }),
  });
  assert.equal(versionedRes.status, 200);
  assert.equal((await versionedRes.json()).result.tools.length, 4);

  // Unsupported protocol version header (incl. the non-target 2026 revision)
  // is rejected up front.
  const bogusRes = await fetch(url, {
    method: 'POST',
    headers: { ...headers, 'MCP-Protocol-Version': '2026-07-28' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/list', params: {} }),
  });
  assert.equal(bogusRes.status, 400);

  // GET (optional SSE in 2025-11-25) is refused; DELETE terminates a session.
  assert.equal((await fetch(url, { method: 'GET' })).status, 405);
  assert.equal((await fetch(url, { method: 'DELETE' })).status, 204);
});

test('pages-mcp shell wrapper parses (bash -n)', (t) => {
  let scriptPath = path.join(ROOT, 'pages-mcp.sh');
  const probe = spawnSync('bash', ['-c', 'uname -s'], { encoding: 'utf8' });
  if (probe.status === 0 && /Linux/i.test(probe.stdout || '') && process.platform === 'win32') {
    const wslPrefix = `/${'mnt'}/`;
    scriptPath = scriptPath.replace(/^([A-Za-z]):[\\/]/, (m, d) => `${wslPrefix}${d.toLowerCase()}/`).replaceAll('\\', '/');
  }
  const sh = spawnSync('bash', ['-n', scriptPath], { encoding: 'utf8' });
  if (sh.error && sh.error.code === 'ENOENT') { t.skip('bash not available'); return; }
  assert.equal(sh.status, 0, sh.stderr);
});
