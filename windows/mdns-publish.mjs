// SW-E3.2 (interface I3, part 2): mDNS/DNS-SD publication of the gateway.
//
// One gateway instance publishes one DNS-SD service while it runs:
//   service type : _kit._tcp
//   service name : kit-<machine>          (see serviceNameForMachine)
//   SRV port     : the gateway listen port
//   TXT          : machine=<machine> port=<port> [extra key=value ...]
//
// Registration is the lifetime of a long-lived publisher child process:
//   Linux          avahi-publish-service -s <name> _kit._tcp <port> k=v ...
//   macOS / Windows dns-sd -R <name> _kit._tcp local <port> k=v ...
// Killing that child (handle.close()) is the deregistration: after the
// gateway stops, the record disappears (avahi-browse / dns-sd -B no longer
// list it). No new dependency is introduced: both tools are the platform
// mDNS stacks. KIT_MDNS_PUBLISH_CMD (runtime env only, never a tracked
// value) may name an alternative publisher binary; tests inject a fake
// publisher through the `command` option instead.
//
// Visibility / discovery helpers use the matching browsers:
//   Linux          avahi-browse -t _kit._tcp
//   macOS / Windows dns-sd -B _kit._tcp local
// browseMdnsServices() runs the browser for a bounded time and returns the
// service names seen; isMdnsServiceVisible() is the acceptance probe.
//
// Host resolution (I3) stays owned by resolve-hosts (SW-E3.1): once a
// machine's _kit._tcp record is visible, its host is "<machine>.local"
// (mdnsHostForMachine), optionally injected as
// KIT_MDNS_HOST_<MACHINE>=<machine>.local, which is exactly the `mdns`
// step (2) of resolve-hosts, below env-override and above `specific`.
// mdnsEnvVarsForMachines() builds that map for the three configured
// machines. A missing publisher/browser is a warning with fallback to the
// next I3 step, never a gateway start failure (see gateway.mjs).
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';

const execFileAsync = promisify(execFile);

export const MDNS_SERVICE_TYPE = '_kit._tcp';
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const TXT_KEY_RE = /^[A-Za-z0-9-]+$/;

export function serviceNameForMachine(machine) {
  assertSlug(machine, 'machine');
  return `kit-${machine}`;
}

export function mdnsHostForMachine(machine) {
  assertSlug(machine, 'machine');
  // Same "<machine>.local" name resolve-hosts --mdns-lookup probes (SW-E3.1).
  return `${machine}.local`;
}

export function mdnsEnvSegment(machine) {
  assertSlug(machine, 'machine');
  return machine.toUpperCase().replace(/-/g, '_');
}

// { KIT_MDNS_HOST_<MACHINE>: "<machine>.local", ... } for resolve-hosts step 2.
export function mdnsEnvVarsForMachines(machines) {
  const out = {};
  for (const machine of machines) out[`KIT_MDNS_HOST_${mdnsEnvSegment(machine)}`] = mdnsHostForMachine(machine);
  return out;
}

function assertSlug(value, label) {
  if (typeof value !== 'string' || !SLUG_RE.test(value)) {
    throw new Error(`mDNS: invalid ${label} '${value}' (expected a lowercase slug).`);
  }
}

function assertPort(port) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`mDNS: invalid port '${port}' (expected 1..65535).`);
  }
}

function txtPairs(machine, port, extra = {}) {
  const pairs = [`machine=${machine}`, `port=${port}`];
  for (const [key, value] of Object.entries(extra)) {
    if (!TXT_KEY_RE.test(key)) throw new Error(`mDNS: invalid TXT key '${key}'.`);
    const v = String(value);
    if (/[\s"]/.test(v)) throw new Error(`mDNS: invalid TXT value for '${key}' (no whitespace or quotes).`);
    if (key !== 'machine' && key !== 'port') pairs.push(`${key}=${v}`);
  }
  return pairs;
}

// Build argv for the platform publisher. Exported for tests/inspection.
export function buildPublishArgs(platform, { name, port, txt }) {
  if (platform === 'linux') return ['-s', name, MDNS_SERVICE_TYPE, String(port), ...txt];
  // macOS and Windows (Bonjour) dns-sd share the -R shape.
  return ['-R', name, MDNS_SERVICE_TYPE, 'local', String(port), ...txt];
}

export function defaultPublishCommand(platform, env = process.env) {
  if (env.KIT_MDNS_PUBLISH_CMD) return env.KIT_MDNS_PUBLISH_CMD;
  return platform === 'linux' ? 'avahi-publish-service' : 'dns-sd';
}

// Build argv for the platform browser. Exported for tests/inspection.
export function buildBrowseArgs(platform) {
  if (platform === 'linux') return ['-t', MDNS_SERVICE_TYPE];
  return ['-B', MDNS_SERVICE_TYPE, 'local'];
}

export function defaultBrowseCommand(platform, env = process.env) {
  if (env.KIT_MDNS_BROWSE_CMD) return env.KIT_MDNS_BROWSE_CMD;
  return platform === 'linux' ? 'avahi-browse' : 'dns-sd';
}

/**
 * Register one _kit._tcp service. Resolves with a handle once the publisher
 * has stayed alive for `graceMs` (an immediate exit = registration failed).
 * handle.close() deregisters by terminating the publisher and awaiting its
 * exit; it is idempotent. Missing publisher binary rejects with ENOENT in
 * the message - callers (gateway) turn that into a warning + I3 fallback.
 */
export async function registerMdnsService({
  machine,
  name = undefined,
  port,
  txt = {},
  command = undefined,
  platform = process.platform,
  env = process.env,
  graceMs = 250,
  killTimeoutMs = 2000,
  spawnFn = spawn,
} = {}) {
  assertSlug(machine, 'machine');
  assertPort(port);
  const serviceName = name || serviceNameForMachine(machine);
  if (typeof serviceName !== 'string' || !serviceName || /[\s"]/.test(serviceName)) {
    throw new Error(`mDNS: invalid service name '${serviceName}'.`);
  }
  const cmd = command || defaultPublishCommand(platform, env);
  const args = buildPublishArgs(platform, { name: serviceName, port, txt: txtPairs(machine, port, txt) });
  const child = spawnFn(cmd, args, { env, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
  let exited = null;
  let stderr = '';
  const exitPromise = new Promise((resolve) => {
    child.once('exit', (code, signal) => { exited = { code, signal }; resolve(exited); });
    child.once('error', (err) => { exited = { error: err }; resolve(exited); });
  });
  if (child.stderr) child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-2000); });
  await new Promise((r) => setTimeout(r, graceMs));
  if (exited) {
    const why = exited.error ? exited.error.message : `publisher exited early (code ${exited.code}, signal ${exited.signal})`;
    throw new Error(`mDNS: registration of ${serviceName} ${MDNS_SERVICE_TYPE} via '${cmd}' failed: ${why}${stderr ? `; ${stderr.trim()}` : ''}`);
  }
  let closePromise = null;
  async function close() {
    if (closePromise) return closePromise;
    closePromise = (async () => {
      if (exited) return;
      try { child.kill('SIGTERM'); } catch { /* already gone */ }
      const done = await Promise.race([
        exitPromise.then(() => true),
        new Promise((r) => setTimeout(() => r(false), killTimeoutMs)),
      ]);
      if (!done) {
        try { child.kill('SIGKILL'); } catch { /* already gone */ }
        await exitPromise;
      }
    })();
    return closePromise;
  }
  return { machine, name: serviceName, type: MDNS_SERVICE_TYPE, port, command: cmd, args, child, close, exited: () => exited };
}

/**
 * Run the platform browser for `timeoutMs` and return the _kit._tcp service
 * names seen. avahi-browse prints "<type> <name> ..." lines, dns-sd -B
 * prints "Add ... <name> _kit._tcp local"; both contain the name followed
 * by the type, which extractServiceNames parses. A missing browser rejects
 * (ENOENT) so callers can distinguish "not visible" from "cannot browse".
 */
export async function browseMdnsServices({
  timeoutMs = 3000,
  command = undefined,
  platform = process.platform,
  env = process.env,
  execFn = execFileAsync,
} = {}) {
  const cmd = command || defaultBrowseCommand(platform, env);
  const args = buildBrowseArgs(platform);
  let stdout = '';
  try {
    const out = await execFn(cmd, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 1024 * 1024 });
    stdout = String(out.stdout || '');
  } catch (err) {
    // Browsers are killed by the timeout once enough records are collected;
    // that is success with partial output, not failure.
    if (err && (err.killed || err.code === 'ETIMEDOUT' || err.signal === 'SIGTERM') && err.stdout) {
      stdout = String(err.stdout);
    } else {
      throw new Error(`mDNS: browse via '${cmd}' failed: ${err.message}`);
    }
  }
  return extractServiceNames(stdout);
}

export function extractServiceNames(output) {
  const names = [];
  for (const line of String(output).split(/\r?\n/)) {
    // avahi-browse: "_kit._tcp <name> …" / dns-sd -B: "… Add … <name> _kit._tcp …"
    const m = line.match(/^\s*_kit\._tcp\s+([^\s]+)/) || line.match(/(?:^|\s)([^\s]+)\s+_kit\._tcp(?:\s|$)/);
    const name = m ? m[1] : null;
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
}

export async function isMdnsServiceVisible(name, options = {}) {
  const seen = await browseMdnsServices(options);
  return seen.includes(name);
}

// --- CLI ---------------------------------------------------------------------
//   node mdns-publish.mjs publish --machine <slug> --port <n> [--name <n>] [--txt k=v ...]
//                                 registers, prints one JSON line, waits for
//                                 SIGINT/SIGTERM, then deregisters (exit 0).
//   node mdns-publish.mjs browse  [--timeout-ms <n>]  prints visible names.
//   node mdns-publish.mjs verify --machine <slug> [--timeout-ms <n>]
//                                 exit 0 iff kit-<machine> is visible.
async function main(argv) {
  const [mode, ...rest] = argv;
  const opts = { txt: {} };
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    const need = () => { if (i + 1 >= rest.length) throw new Error(`${a} requires a value`); return rest[++i]; };
    if (a === '--machine') opts.machine = need();
    else if (a === '--port') opts.port = Number(need());
    else if (a === '--name') opts.name = need();
    else if (a === '--timeout-ms') opts.timeoutMs = Number(need());
    else if (a === '--txt') { const kv = need(); const eq = kv.indexOf('='); if (eq < 1) throw new Error('--txt expects k=v'); opts.txt[kv.slice(0, eq)] = kv.slice(eq + 1); }
    else if (a === '-h' || a === '--help') { console.log('usage: mdns-publish.mjs publish|browse|verify --machine <slug> --port <n> [--name <n>] [--txt k=v] [--timeout-ms <n>]'); return 0; }
    else throw new Error(`unknown argument: ${a}`);
  }
  if (mode === 'publish') {
    if (!opts.machine || !opts.port) throw new Error('publish requires --machine <slug> and --port <n>');
    const handle = await registerMdnsService(opts);
    console.log(JSON.stringify({ event: 'mdns-registered', name: handle.name, type: MDNS_SERVICE_TYPE, machine: handle.machine, port: handle.port, via: handle.command }));
    await new Promise((resolve) => {
      const stop = () => resolve();
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
      handle.exited() && resolve();
    });
    await handle.close();
    console.log(JSON.stringify({ event: 'mdns-deregistered', name: handle.name, type: MDNS_SERVICE_TYPE }));
    return 0;
  }
  if (mode === 'browse') {
    const names = await browseMdnsServices(opts);
    for (const n of names) console.log(n);
    return 0;
  }
  if (mode === 'verify') {
    if (!opts.machine && !opts.name) throw new Error('verify requires --machine <slug> (or --name)');
    const name = opts.name || serviceNameForMachine(opts.machine);
    const visible = await isMdnsServiceVisible(name, opts);
    console.log(JSON.stringify({ name, type: MDNS_SERVICE_TYPE, visible }));
    return visible ? 0 : 1;
  }
  throw new Error('mode must be publish, browse or verify');
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  main(process.argv.slice(2)).then(
    (code) => { process.exitCode = code; },
    (err) => { console.error(`mdns-publish: error: ${err.message}`); process.exitCode = 1; },
  );
}
