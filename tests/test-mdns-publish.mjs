// SW-E3.2 (I3 part 2): mDNS _kit._tcp registration/deregistration.
// Real publisher/browser binaries (avahi-publish-service/avahi-browse on
// Linux, dns-sd on macOS/Windows) are not present on every dev host, so the
// lifecycle is proven against a fake long-lived publisher + fake browser
// that share a marker file - the same spawn/kill/browse code paths, with
// the platform tool substituted via the `command` option. Live visibility
// (avahi-browse/dns-sd against a real record) is the documented manual
// check in reference/mdns-integration.md; nothing here assumes it exists.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  MDNS_SERVICE_TYPE, browseMdnsServices, buildBrowseArgs, buildPublishArgs,
  extractServiceNames, isMdnsServiceVisible, mdnsEnvVarsForMachines,
  mdnsHostForMachine, registerMdnsService, serviceNameForMachine,
} from '../windows/mdns-publish.mjs';
import { startGateway } from '../windows/gateway.mjs';

const fixture = fileURLToPath(new URL('./fixtures/fake-stdio-mcp.cjs', import.meta.url));
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

function makeFakeTools(root) {
  // Visibility = publisher pid alive. (On Windows SIGTERM is not delivered
  // to the child, so a marker-cleanup handler cannot be the signal; the
  // real avahi/dns-sd record likewise vanishes because the publisher died,
  // not because it ran a handler.)
  const marker = path.join(root, 'published.marker');
  const pidFile = path.join(root, 'published.pid');
  const publisher = path.join(root, 'fake-publisher.mjs');
  fs.writeFileSync(publisher, `
    import fs from 'node:fs';
    const marker = ${JSON.stringify(marker)};
    fs.writeFileSync(marker, JSON.stringify(process.argv.slice(2)));
    fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
    setInterval(() => {}, 1000);
  `);
  const browser = path.join(root, 'fake-browser.mjs');
  fs.writeFileSync(browser, `
    import fs from 'node:fs';
    const marker = ${JSON.stringify(marker)};
    const pidFile = ${JSON.stringify(pidFile)};
    let alive = false;
    try { const pid = Number(fs.readFileSync(pidFile, 'utf8')); process.kill(pid, 0); alive = true; } catch {}
    if (alive && fs.existsSync(marker)) {
      const args = JSON.parse(fs.readFileSync(marker, 'utf8'));
      const name = args[args.indexOf('_kit._tcp') - 1] || args[1];
      console.log('_kit._tcp ' + name);
    }
  `);
  return { marker, pidFile, publisherPrelude: publisher, browser };
}
function pidAlive(pidFile) {
  try { process.kill(Number(fs.readFileSync(pidFile, 'utf8')), 0); return true; } catch { return false; }
}

// Publisher/browser are single node scripts: register via a wrapper spawn
// is unnecessary - pass `command: process.execPath` and prepend script via
// buildPublishArgs override is not supported, so wrap in tiny shims that
// node runs. Simpler: spawnFn injection is not used; instead command is a
// .mjs run as `node <script>` through a generated .cmd/.sh shim is messy
// cross-platform. Use spawnFn option path: registerMdnsService accepts
// spawnFn, so tests pass a spawnFn that inserts the script path.
function nodeScriptSpawn(script) {
  return (cmd, args, opts) => spawn(process.execPath, [script, ...args], opts);
}

test('3 configured machines map to kit-<machine> _kit._tcp names and resolve-hosts mdns env', () => {
  const machines = ['host', 'workstation', 'wsl-debian']; // kit.config.yaml machines:
  assert.deepEqual(machines.map(serviceNameForMachine), ['kit-host', 'kit-workstation', 'kit-wsl-debian']);
  assert.deepEqual(machines.map(mdnsHostForMachine), ['host.local', 'workstation.local', 'wsl-debian.local']);
  assert.deepEqual(mdnsEnvVarsForMachines(machines), {
    KIT_MDNS_HOST_HOST: 'host.local',
    KIT_MDNS_HOST_WORKSTATION: 'workstation.local',
    KIT_MDNS_HOST_WSL_DEBIAN: 'wsl-debian.local',
  });
  assert.equal(MDNS_SERVICE_TYPE, '_kit._tcp');
  assert.deepEqual(buildPublishArgs('linux', { name: 'kit-host', port: 13001, txt: ['machine=host'] }),
    ['-s', 'kit-host', '_kit._tcp', '13001', 'machine=host']);
  assert.deepEqual(buildPublishArgs('darwin', { name: 'kit-host', port: 13001, txt: ['machine=host'] }),
    ['-R', 'kit-host', '_kit._tcp', 'local', '13001', 'machine=host']);
  assert.deepEqual(buildBrowseArgs('linux'), ['-t', '_kit._tcp']);
  assert.deepEqual(buildBrowseArgs('win32'), ['-B', '_kit._tcp', 'local']);
  assert.deepEqual(extractServiceNames('_kit._tcp kit-host\nAdd 0 2 kit-wsl _kit._tcp local\nnoise'), ['kit-host', 'kit-wsl']);
  assert.throws(() => serviceNameForMachine('Bad_Name'), /invalid machine/);
});

test('registration is visible while running and deregisters on close', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mcpkit-mdns-'));
  const tools = makeFakeTools(root);
  let handle;
  try {
    handle = await registerMdnsService({
      machine: 'host', port: 13001,
      command: process.execPath,
      spawnFn: nodeScriptSpawn(tools.publisherPrelude),
      graceMs: 300,
    });
    assert.equal(handle.name, 'kit-host');
    assert.ok(fs.existsSync(tools.marker), 'publisher wrote its marker (record live)');
    const argv = JSON.parse(fs.readFileSync(tools.marker, 'utf8'));
    assert.ok(argv.includes('_kit._tcp') && argv.includes('machine=host') && argv.includes('13001'), `publisher argv: ${argv}`);

    const browseViaFake = (opts) => browseMdnsServices({
      ...opts, command: process.execPath,
      execFn: (cmd, args, o) => import('node:child_process').then(({ execFile }) => new Promise((res, rej) =>
        execFile(process.execPath, [tools.browser, ...args], o, (e, stdout) => e ? rej(e) : res({ stdout })))),
    });
    assert.deepEqual(await browseViaFake({}), ['kit-host'], 'visible via browser while registered');
    assert.equal(await isMdnsServiceVisible('kit-host', {
      command: process.execPath,
      execFn: (cmd, args, o) => import('node:child_process').then(({ execFile }) => new Promise((res, rej) =>
        execFile(process.execPath, [tools.browser, ...args], o, (e, stdout) => e ? rej(e) : res({ stdout })))),
    }), true);

    await handle.close();
    await delay(100);
    assert.ok(handle.exited(), 'publisher exited on close');
    assert.ok(!pidAlive(tools.pidFile), 'publisher terminated (record deregistered)');
    assert.deepEqual(await browseViaFake({}), [], 'no longer visible after close');
    await handle.close(); // idempotent
  } finally {
    if (handle) await handle.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('missing publisher rejects clearly (gateway turns this into warning+fallback)', async () => {
  await assert.rejects(
    registerMdnsService({ machine: 'host', port: 13001, command: 'definitely-not-a-real-mdns-publisher-binary', graceMs: 300 }),
    /failed/,
  );
});

test('gateway registers _kit._tcp on start and deregisters on stop when mdns enabled', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mcpkit-mdns-gw-'));
  const tools = makeFakeTools(root);
  const settings = { listenHost: '127.0.0.1', port: 0, tlsCertFile: '', tlsKeyFile: '', allowInsecureLan: false };
  // The gateway forwards mdns.spawnFn to registerMdnsService, so the fake
  // publisher runs as `node <script>` on every platform.
  let gateway;
  try {
    gateway = await startGateway({
      settings, gatewayKey: 'a'.repeat(64), controlKey: 'b'.repeat(64),
      instanceId: 'mdns-test', specs: [], proxyPath: fixture, logDir: root,
      mdns: { machine: 'host', command: process.execPath, spawnFn: nodeScriptSpawn(tools.publisherPrelude), txt: {} },
    });
    const snap = gateway.snapshot();
    assert.equal(snap.mdns.status, 'registered', JSON.stringify(snap.mdns));
    assert.equal(snap.mdns.name, 'kit-host');
    assert.equal(snap.mdns.port, gateway.address.port);
    assert.ok(fs.existsSync(tools.marker), 'publisher running after gateway start');
    await gateway.close();
    gateway = null;
    assert.ok(!pidAlive(tools.pidFile), 'publisher stopped after gateway close (deregistered)');
  } finally {
    if (gateway) await gateway.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('gateway without mdns config stays disabled and unchanged', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mcpkit-mdns-off-'));
  const settings = { listenHost: '127.0.0.1', port: 0, tlsCertFile: '', tlsKeyFile: '', allowInsecureLan: false };
  const saved = process.env.KIT_MDNS_ENABLED;
  delete process.env.KIT_MDNS_ENABLED;
  let gateway;
  try {
    gateway = await startGateway({
      settings, gatewayKey: 'a'.repeat(64), controlKey: 'b'.repeat(64),
      instanceId: 'no-mdns', specs: [], proxyPath: fixture, logDir: root,
    });
    assert.equal(gateway.snapshot().mdns.status, 'disabled');
  } finally {
    if (gateway) await gateway.close();
    if (saved !== undefined) process.env.KIT_MDNS_ENABLED = saved;
    fs.rmSync(root, { recursive: true, force: true });
  }
});
