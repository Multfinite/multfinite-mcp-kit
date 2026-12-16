#!/usr/bin/env node
// Independent GLOBAL Compose project manager for Linux and Windows.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline/promises';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [action, ...argv] = process.argv.slice(2);
function fail(message) { throw new Error(message); }
function parseArgs(argv) {
  const out = { deleteVolumes: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const flag = { '--delete-volumes': 'deleteVolumes' }[arg];
    if (flag) {
      out[flag] = true;
      continue;
    }
    const key = { '--dir': 'dir', '--port': 'port', '--server': 'server', '--expect-type': 'expectType' }[arg];
    if (!key) fail(`Unknown argument: ${arg}`);
    i += 1;
    if (i >= argv.length) fail(`Missing value for ${arg}`);
    out[key] = argv[i];
  }
  return out;
}
function privateWrite(file, text) {
  const fd = fs.openSync(file, 'wx', 0o600);
  try { fs.writeFileSync(fd, text); } finally { fs.closeSync(fd); }
}
function privateReplace(file, text) {
  const temp = path.join(path.dirname(file), `.tmp-${process.pid}-${path.basename(file)}`);
  const fd = fs.openSync(temp, 'wx', 0o600);
  try {
    fs.writeFileSync(fd, text);
    fs.fsyncSync(fd);
  } finally { fs.closeSync(fd); }
  fs.renameSync(temp, file);
}
function random() { return crypto.randomBytes(32).toString('hex'); }
function validPort(value) {
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) fail('Port must be an integer between 1 and 65535.');
  return port;
}
function cleanEnv(extra = {}) {
  const env = { ...process.env };
  for (const name of Object.keys(env)) {
    const upper = name.toUpperCase();
    if (/^(MCPKIT_|COMPOSE_|GIT_)/.test(upper) ||
        ['DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_TLS_VERIFY', 'DOCKER_CERT_PATH'].includes(upper)) delete env[name];
  }
  return { ...env, GIT_TERMINAL_PROMPT: '0', ...extra };
}
function run(exe, args, { capture = false, allowFailure = false, env = cleanEnv() } = {}) {
  const result = spawnSync(exe, args, { env, encoding: 'utf8', stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit', windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
  if (result.error) fail(`Cannot start ${exe}: ${result.error.message}`);
  if (result.status !== 0 && !allowFailure) {
    const detail = capture ? `: ${(result.stderr || '').trim().slice(-1200)}` : '';
    fail(`${exe} failed (exit ${result.status})${detail}`);
  }
  return result;
}
function dockerContext() {
  // An explicitly requested context is a hard requirement. Falling back to the
  // default context would run against an arbitrary Docker endpoint.
  const requested = process.env.DOCKER_CONTEXT;
  if (requested) {
    const probe = run('docker', ['--context', requested, 'context', 'inspect', requested], { capture: true, allowFailure: true });
    if (probe.status !== 0) fail(`Docker context ${requested} is not available. Create/select it or unset DOCKER_CONTEXT.`);
    return requested;
  }
  const probe = run('docker', ['--context', 'default', 'context', 'inspect', 'default'], { capture: true, allowFailure: true });
  if (probe.status !== 0) fail('Docker context "default" is not available. Create/select it or set DOCKER_CONTEXT.');
  return 'default';
}
function originState(base, { allowRelocated = false } = {}) {
  const f = path.join(base, '.mcpkit', 'state.json');
  if (!fs.existsSync(f)) fail(`Independent kit state not found: ${f}. Existing/legacy files were not changed.`);
  const s = JSON.parse(fs.readFileSync(f, 'utf8'));
  if (!s || typeof s !== 'object' || Array.isArray(s) || s.version !== 1 || s.type !== 'global' ||
      typeof s.id !== 'string' || !/^[a-f0-9]{16}$/.test(s.id) || s.project !== `mcpkit-global-${s.id}` ||
      typeof s.base !== 'string' || !path.isAbsolute(s.base) || path.resolve(s.base) !== s.base || validPort(s.port) !== s.port) {
    fail(`Invalid kit state in ${f}; no Docker resource was changed.`);
  }
  if (!allowRelocated && s.base !== base) {
    fail(`Kit state in ${f} refers to ${s.base}, not ${base}. On Linux, use linux/relocate-kit.sh after reviewing the move; no Docker resource was changed.`);
  }
  return s;
}
function readEnv(base) {
  const file = path.join(base, '.mcpkit', '.env');
  if (!fs.existsSync(file)) fail(`Missing private credentials: ${file}. Restore from backup; secrets are not regenerated.`);
  const values = {};
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const match = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line);
    if (match) {
      if (Object.hasOwn(values, match[1])) fail(`Duplicate key in private env: ${match[1]}`);
      values[match[1]] = match[2];
    }
  }
  const required = ['MCPKIT_GATEWAY_KEY', 'MCPKIT_CONTROL_KEY', 'MCPKIT_NEO4J_PASSWORD'];
  for (const key of required) {
    if (!/^[a-f0-9]{64}$/.test(values[key] || '')) {
      fail(`Invalid or missing ${key} in the private .env: expected the original 64 lowercase hexadecimal characters without quotes or spaces. Restore the exact original value from a private backup; existing credentials were not changed.`);
    }
  }
  if (values.MCPKIT_GATEWAY_KEY === values.MCPKIT_CONTROL_KEY) fail('Gateway and control credentials must differ.');
  return values;
}
function initialize(opts) {
  const base = path.resolve(opts.dir || '');
  if (!opts.dir) fail('Pass --dir for the new independent installation.');
  if (fs.existsSync(base) && fs.lstatSync(base).isSymbolicLink()) fail('The installation directory must not itself be a symlink.');
  fs.mkdirSync(base, { recursive: true, mode: 0o700 });
  const existing = fs.readdirSync(base);
  if (existing.includes('.mcpkit') && fs.existsSync(path.join(base, '.mcpkit', 'state.json'))) {
    const state = originState(base);
    readEnv(base);
    console.log(`Existing GLOBAL installation preserved; port ${state.port} remains unchanged.`);
    return state;
  }
  if (existing.length) fail(`Directory is not empty and has no matching kit state; nothing was overwritten: ${base}`);
  const port = validPort(opts.port); // An explicit port is mandatory for every new instance.
  const id = crypto.randomBytes(8).toString('hex');
  const state = { version: 1, type: 'global', id, project: `mcpkit-global-${id}`, base, port };
  const priv = path.join(base, '.mcpkit');
  fs.mkdirSync(priv, { mode: 0o700 });
  const env = `MCPKIT_GATEWAY_KEY=${random()}\nMCPKIT_CONTROL_KEY=${random()}\nNEO4J_PASSWORD=${random()}\n# Edit these values, then run apply. Keep this file private.\nLLM_API_KEY=\nLLM_API_ENDPOINT=https://api.openai.com/v1\nLLM_API_MODEL=gpt-4o-mini\nLLM_API_PROVIDER=openai\nEMBEDDING_MODEL=text-embedding-3-small\nEMBEDDING_DIMENSIONS=1536\nCONTEXT7_API_KEY=\n`;
  privateWrite(path.join(priv, '.env'), env);
  const build = path.join(priv, 'build');
  const nodeBuild = path.join(priv, 'node-build');
  fs.mkdirSync(build, { mode: 0o700 });
  fs.mkdirSync(nodeBuild, { mode: 0o700 });
  for (const [source, dest] of [
    ['common/global/Dockerfile', path.join(build, 'Dockerfile')],
    ['common/global/global-kit.mjs', path.join(build, 'global-kit.mjs')],
    ['windows/gateway.mjs', path.join(build, 'gateway.mjs')],
    ['linux/services/node-mcp/Dockerfile', path.join(nodeBuild, 'Dockerfile')],
  ]) fs.copyFileSync(path.join(root, source), dest, fs.constants.COPYFILE_EXCL);
  privateWrite(path.join(priv, 'state.json'), `${JSON.stringify(state, null, 2)}\n`);
  console.log(`Created global state at ${base}. Docker project: ${state.project}.`);
  return state;
}
function config(state) {
  const priv = path.join(state.base, '.mcpkit');
  return {
    MCPKIT_INSTANCE: state.id,
    MCPKIT_PROJECT: state.project,
    MCPKIT_PORT: String(state.port),
    MCPKIT_IMAGE: `${state.project}-gateway:1`,
    MCPKIT_BUILD_DIR: path.join(priv, 'build'),
    MCPKIT_NODE_BUILD_DIR: path.join(priv, 'node-build'),
    MCPKIT_NODE_IMAGE: `${state.project}-node:1`,
    MCPKIT_LLM_PROXY_CONF: path.join(root, 'common', 'llm-proxy', 'nginx.conf.template'),
    MCPKIT_GRAPHITI_CONFIG: path.join(root, 'common', 'graphiti', 'config.yaml'),
    MCPKIT_EMBEDDINGS_BUILD_DIR: path.join(root, 'common', 'embeddings'),
    MCPKIT_EMBEDDINGS_IMAGE: `${state.project}-embeddings:1`,
  };
}
function composeArgs(ctx, state, command) {
  return ['--context', ctx, 'compose', '--project-name', state.project, '--project-directory', state.base,
    '--env-file', path.join(state.base, '.mcpkit', '.env'), '-f', path.join(root, 'common', 'global-compose.yml'), ...command];
}
function compose(ctx, state, args, capture = false) {
  return run('docker', composeArgs(ctx, state, args), { capture, env: cleanEnv(config(state)) });
}
function inspect(ctx, kind, name) {
  const format = kind === 'container' || kind === 'image' ? '{{json .Config.Labels}}' : '{{json .Labels}}';
  const result = run('docker', ['--context', ctx, kind, 'inspect', '--format', format, name], { capture: true, allowFailure: true });
  if (result.status !== 0) {
    const error = (result.stderr || '').trim();
    // Docker Engine also reports a missing network as "network NAME not
    // found" rather than "No such network". Match the requested kind and
    // exact name so unrelated daemon/permission errors still fail closed.
    const namedMissing = `Error response from daemon: ${kind} ${name} not found`;
    if (/no such (?:container|image|network|volume|object)/i.test(error) ||
        error.toLowerCase() === namedMissing.toLowerCase()) return null;
    fail(`Cannot inspect ${kind} ${name}: ${error.slice(-500)}`);
  }
  try { return JSON.parse(result.stdout.trim()) || {}; } catch { fail(`Invalid labels on ${kind} ${name}.`); }
}
function checkLabel(labels, state, kind, name) {
  if (labels && (labels['com.multfinite.mcpkit.instance'] !== state.id ||
      (kind !== 'image' && labels['com.docker.compose.project'] !== state.project))) {
    fail(`${kind} ${name} is not owned by this kit instance; it was not changed.`);
  }
}
function checkResources(ctx, state) {
  const list = run('docker', ['--context', ctx, 'container', 'ls', '-aq', '--filter', `label=com.docker.compose.project=${state.project}`], { capture: true });
  for (const id of list.stdout.trim().split(/\s+/).filter(Boolean)) checkLabel(inspect(ctx, 'container', id), state, 'container', id);
  for (const suffix of state.type === 'global' ? ['default', 'client'] : ['default']) {
    const network = `${state.project}_${suffix}`;
    checkLabel(inspect(ctx, 'network', network), state, 'network', network);
  }
  const volumes = state.type === 'meta' ? ['postgres_data', 'uv_cache'] : ['gateway_data', 'neo4j_data', 'qdrant_data', 'embeddings_data', 'ollama_data', 'cognee_system', 'cognee_data', 'memory_data', 'gdrive_data'];
  for (const suffix of volumes) {
    const name = `${state.project}_${suffix}`;
    checkLabel(inspect(ctx, 'volume', name), state, 'volume', name);
  }
}
function stopOwnedContainers(ctx, state) {
  // Stopping running containers must work even when the private .env is
  // missing or invalid. Select only this instance's Compose services, verify
  // ownership of every candidate before stopping anything, and leave one-off
  // containers alone. No credentials, networks or volumes are changed.
  const order = state.type === 'meta'
    ? ['app', 'postgres']
    : ['gateway', 'graphiti', 'cognee', 'llm-proxy', 'embeddings', 'gdrive', 'memory', 'ollama', 'neo4j', 'qdrant'];
  const result = run('docker', ['--context', ctx, 'container', 'ls', '-q', '--filter', `label=com.docker.compose.project=${state.project}`], { capture: true });
  const ids = result.stdout.trim().split(/\s+/).filter(Boolean);
  const groups = new Map(order.map((service) => [service, []]));
  let oneOffs = 0;
  for (const id of ids) {
    if (!/^[a-f0-9]{12,64}$/.test(id)) fail('Unexpected Docker container ID; no containers were stopped.');
    const labels = inspect(ctx, 'container', id);
    if (!labels) fail(`Container ${id} disappeared during preflight; no containers were stopped. Retry after checking status.`);
    checkLabel(labels, state, 'container', id);
    if (String(labels['com.docker.compose.oneoff'] || '').toLowerCase() === 'true') { oneOffs++; continue; }
    const service = labels['com.docker.compose.service'];
    if (!groups.has(service)) fail(`Unexpected service for container ${id}; no containers were stopped.`);
    groups.get(service).push(id);
  }
  if (oneOffs) console.log(`Leaving ${oneOffs} Compose one-off container(s) unchanged.`);
  if (![...groups.values()].some((group) => group.length)) {
    console.log(`No running kit service containers found for ${state.project}.`);
    return;
  }
  // Stop clients first, then their dependencies, preserving Compose's usual
  // dependency order. Already-stopped containers were not included above.
  for (const service of order) {
    const group = groups.get(service);
    if (group.length) run('docker', ['--context', ctx, 'container', 'stop', ...group]);
  }
  console.log('Kit service containers stopped. Credentials, files and volumes were not changed.');
}
function networkMembers(ctx, name) {
  const result = run('docker', ['--context', ctx, 'network', 'inspect', '--format', '{{json .Containers}}', name], { capture: true });
  let containers;
  try { containers = JSON.parse(result.stdout.trim()) || {}; } catch { fail(`Cannot inspect network membership: ${name}`); }
  if (typeof containers !== 'object' || Array.isArray(containers) || Object.keys(containers).some((id) => !/^[a-f0-9]{12,64}$/.test(id))) {
    fail(`Unexpected network membership: ${name}`);
  }
  return Object.keys(containers);
}
function sameContainer(a, b) { return a.startsWith(b) || b.startsWith(a); }
function requireUnusedByOthers(ctx, state) {
  // Compose down may remove project containers before discovering that a
  // different project's container still uses the network. Check first.
  for (const suffix of ['default', 'client']) {
    const name = `${state.project}_${suffix}`;
    if (!inspect(ctx, 'network', name)) continue;
    for (const id of networkMembers(ctx, name)) {
      const labels = inspect(ctx, 'container', id);
      if (!labels || labels['com.multfinite.mcpkit.instance'] !== state.id || labels['com.docker.compose.project'] !== state.project) {
        fail(`Network ${name} is used by another container (${id}). Disconnect it explicitly before removal; nothing was removed.`);
      }
    }
  }
}
// /data is the only writable location inside the gateway container (docker-compose
// mounts a named volume there). Server logs live under /data/logs to survive
// read-only root filesystems and predictable restarts.
const KIT_BUILD_FILES = [
  ['gateway', 'windows/gateway.mjs', 'build/gateway.mjs'],
  ['gateway', 'common/global/global-kit.mjs', 'build/global-kit.mjs'],
  ['memory', 'linux/services/node-mcp/Dockerfile', 'node-build/Dockerfile'],
];

function syncKitBuild(state) {
  const changed = new Set();
  for (const [service, source, target] of KIT_BUILD_FILES) {
    const from = path.join(root, source);
    if (!fs.existsSync(from)) continue;
    const to = path.join(state.base, '.mcpkit', target);
    const desired = fs.readFileSync(from);
    let current = null;
    try { current = fs.readFileSync(to); } catch { current = null; }
    if (current && current.equals(desired)) continue;
    fs.mkdirSync(path.dirname(to), { recursive: true, mode: 0o700 });
    // 0644: файлы копируются в образ и читаются процессом под пользователем node.
    fs.writeFileSync(to, desired, { mode: 0o644 });
    changed.add(service);
    console.log(`Updated ${target} from ${source}; the ${service} image will be rebuilt.`);
  }
  return changed;
}
function ensureImages(ctx, state) {
  const images = [[config(state).MCPKIT_IMAGE, 'gateway'], [config(state).MCPKIT_NODE_IMAGE, 'memory'], [config(state).MCPKIT_EMBEDDINGS_IMAGE, 'embeddings']];
  const stale = syncKitBuild(state);
  for (const [image, service] of images) {
    const labels = inspect(ctx, 'image', image);
    checkLabel(labels, state, 'image', image);
    if (labels && !stale.has(service)) continue;
    console.log(`Building the isolated ${service} image; this can take a while.`);
    compose(ctx, state, ['build', service]);
    const built = inspect(ctx, 'image', image);
    if (!built) fail(`Built image is missing: ${image}`);
    checkLabel(built, state, 'image', image);
  }
}
async function start(ctx, state) {
  readEnv(state.base);
  checkResources(ctx, state);
  ensureImages(ctx, state);
  checkResources(ctx, state);
  compose(ctx, state, ['up', '-d', '--no-recreate', '--no-build']);
  console.log(`GLOBAL gateway is bound to 127.0.0.1:${state.port}. Servers may still be starting or waiting for credentials.`);
  console.log(`Private configuration: ${path.join(state.base, '.mcpkit', '.env')}`);
}
async function confirm(message, expected) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) fail('Confirmation requires an interactive terminal.');
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try { return (await rl.question(`${message}\nType ${expected}: `)) === expected; } finally { rl.close(); }
}
function requirePrivateDirectory(dir) {
  const item = fs.lstatSync(dir);
  if (!item.isDirectory() || item.isSymbolicLink()) fail('The private kit directory is not a real directory; no file was changed.');
  if (process.platform !== 'win32' && (item.mode & 0o077) !== 0) fail('The private kit directory permissions are not private enough; no file was changed.');
}
function privateRegularFile(file) {
  let item;
  try { item = fs.lstatSync(file); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  if (!item.isFile() || item.isSymbolicLink() || item.size > 1024 * 1024) fail('A private configuration file is not a regular file or is too large; it was not changed.');
  return fs.readFileSync(file);
}
function relocationContainerIds(ctx, state, values) {
  checkResources(ctx, state);
  const id = compose(ctx, state, ['ps', '-q', 'gateway'], true).stdout.trim();
  if (!/^[a-f0-9]{12,64}$/.test(id)) fail('The GLOBAL gateway container is not running or cannot be identified; no file was changed.');
  const labels = inspect(ctx, 'container', id);
  checkLabel(labels, state, 'container', id);
  const env = (() => {
    const result = run('docker', ['--context', ctx, 'container', 'inspect', '--format', '{{json .Config.Env}}', id], { capture: true });
    let items;
    try { items = JSON.parse(result.stdout); } catch { fail('Cannot inspect the GLOBAL gateway environment; no file was changed.'); }
    const out = {};
    for (const item of Array.isArray(items) ? items : []) {
      const index = String(item).indexOf('=');
      if (index > 0) out[item.slice(0, index)] = item.slice(index + 1);
    }
    return out;
  })();
  if (env.MCPKIT_INSTANCE_ID !== state.id || env.MCPKIT_GATEWAY_KEY !== values.MCPKIT_GATEWAY_KEY ||
      env.MCPKIT_CONTROL_KEY !== values.MCPKIT_CONTROL_KEY || env.MCPKIT_NEO4J_PASSWORD !== values.MCPKIT_NEO4J_PASSWORD) {
    fail('GLOBAL gateway credentials differ from the private configuration; no file was changed.');
  }
  const result = run('docker', ['--context', ctx, 'container', 'inspect', '--format', '{{json .Mounts}}', id], { capture: true });
  let mounts;
  try { mounts = JSON.parse(result.stdout); } catch { fail('Cannot inspect the GLOBAL gateway mount; no file was changed.'); }
  const mounted = Array.isArray(mounts) ? mounts.filter((item) => item?.Destination === '/data') : [];
  const volume = `${state.project}_gateway_data`;
  if (mounted.length !== 1 || mounted[0].Type !== 'volume' || mounted[0].Name !== volume) {
    fail('Unexpected GLOBAL gateway data mount; no file was changed.');
  }
  const volumeLabels = inspect(ctx, 'volume', volume);
  if (!volumeLabels) fail('The GLOBAL gateway data volume is missing; no file was changed.');
  checkLabel(volumeLabels, state, 'volume', volume);
  if (volumeLabels['com.docker.compose.volume'] !== 'gateway_data') fail('Unexpected GLOBAL gateway volume identity; no file was changed.');
  return [id];
}
async function relocateKit(ctx, saved, base) {
  if (process.platform !== 'linux') fail('relocate is only available on Linux.');
  if (saved.base === base) { console.log(`The GLOBAL directory is already registered at ${base}; nothing was changed.`); return; }
  const dir = fs.lstatSync(base);
  const priv = path.join(base, '.mcpkit');
  if (!dir.isDirectory() || dir.isSymbolicLink()) fail('The new installation directory must be a real directory, not a link.');
  requirePrivateDirectory(priv);
  const stateFile = path.join(priv, 'state.json');
  const envFile = path.join(priv, '.env');
  const stateBytes = privateRegularFile(stateFile);
  const envBytes = privateRegularFile(envFile);
  if (!stateBytes || !envBytes || JSON.stringify(JSON.parse(stateBytes)) !== JSON.stringify(saved)) {
    fail('The state or private configuration is missing or changed; no file was changed.');
  }
  const ensureOldPath = () => {
    let previous;
    try { previous = fs.statSync(saved.base); }
    catch (error) { if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return; throw error; }
    const current = fs.statSync(base);
    if (previous.dev !== current.dev || previous.ino !== current.ino) {
      fail('The previous directory still exists as a different location. Inspect both copies before relocating; no file was changed.');
    }
  };
  const state = { ...saved, base };
  const values = readEnv(base);
  ensureOldPath();
  const ids = relocationContainerIds(ctx, state, values);
  const unchanged = () => {
    requirePrivateDirectory(priv);
    const currentState = privateRegularFile(stateFile);
    const currentEnv = privateRegularFile(envFile);
    if (!currentState || !currentState.equals(stateBytes) || !currentEnv || !currentEnv.equals(envBytes)) {
      fail('The state or private configuration changed; no relocation was applied.');
    }
    ensureOldPath();
    const currentIds = relocationContainerIds(ctx, state, values);
    if (JSON.stringify(currentIds) !== JSON.stringify(ids)) fail('The kit containers changed; no relocation was applied.');
  };
  const message = `Update the saved directory of ${saved.project}?\nFrom: ${saved.base}\nTo:   ${base}\n` +
    'Only state.json will be updated after a private backup. Containers, volumes, databases and secrets are not changed.\n' +
    'Do not start, stop, apply, or relocate this project concurrently. A later Compose start/apply may recreate containers; preserve their writable layers first.';
  if (!(await confirm(message, 'MOVE GLOBAL'))) { console.log('Cancelled; no file was changed.'); process.exit(1); }
  unchanged();
  const backup = path.join(priv, `state.before-move-${crypto.randomBytes(8).toString('hex')}.backup`);
  privateWrite(backup, stateBytes);
  const temp = path.join(priv, `state.move-${crypto.randomBytes(8).toString('hex')}.tmp`);
  let tempCreated = false;
  try {
    privateWrite(temp, `${JSON.stringify(state, null, 2)}\n`);
    tempCreated = true;
    unchanged();
    fs.renameSync(temp, stateFile);
    tempCreated = false;
  } finally { if (tempCreated) { try { fs.unlinkSync(temp); } catch { /* left for inspection */ } } }
  console.log(`Updated ${saved.project} directory to ${base}. Previous state: ${backup}. No Docker resource was changed.`);
}
function showGlobalStatus(ctx, state) {
  const id = compose(ctx, state, ['ps', '-q', 'gateway'], true).stdout.trim();
  if (!/^[a-f0-9]{12,64}$/.test(id)) { console.log('GLOBAL gateway is not running; no individual status is available.'); return; }
  const labels = inspect(ctx, 'container', id);
  if (!labels) fail('The GLOBAL gateway disappeared before status could be read.');
  checkLabel(labels, state, 'container', id);
  const script = "fetch('http://127.0.0.1:13001/_mcpkit/status',{headers:{'X-Mcpkit-Control':process.env.MCPKIT_CONTROL_KEY},signal:AbortSignal.timeout(5000)})" +
    ".then(async r=>{if(!r.ok)throw Error('gateway status unavailable');process.stdout.write(JSON.stringify(await r.json()))})" +
    ".catch(e=>{console.error(e.message);process.exitCode=1})";
  const result = compose(ctx, state, ['exec', '-T', 'gateway', 'node', '-e', script], true);
  let snapshot;
  try { snapshot = JSON.parse(result.stdout.trim()); } catch { fail('Invalid GLOBAL gateway status response.'); }
  if (snapshot.instanceId !== state.id || !Array.isArray(snapshot.servers)) fail('GLOBAL gateway status belongs to a different instance.');
  console.log('\nGLOBAL MCP servers (ready means MCP initialize succeeded):');
  for (const item of snapshot.servers) {
    if (typeof item.id !== 'string' || typeof item.status !== 'string' || typeof item.detail !== 'string') fail('Invalid GLOBAL server status.');
    console.log(`${item.status.padEnd(9)} ${item.id}${item.detail ? ': ' + item.detail : ''}`);
  }
}
function showGlobalLog(ctx, state, id) {
  const allowed = new Set(['sequentialthinking', 'graphiti', 'cognee', 'memory-bank-mcp', 'context7', 'duckduckgo', 'fetch', 'io-draw', 'mcp-compass', 'gdrive', 'neo4j-global', 'qdrant-global', 'playwright']);
  if (!allowed.has(id)) fail(`Unknown GLOBAL server: ${id}`);
  // HTTP sidecars log through their own Compose services; stdio servers log
  // into the gateway's named volume. No host path is accepted as input.
  const service = { graphiti: 'graphiti', cognee: 'cognee', 'memory-bank-mcp': 'memory', gdrive: 'gdrive' }[id];
  if (service) { compose(ctx, state, ['logs', '--tail', '100', service]); return; }
  const gatewayId = compose(ctx, state, ['ps', '-q', 'gateway'], true).stdout.trim();
  if (!/^[a-f0-9]{12,64}$/.test(gatewayId)) fail('Start the GLOBAL gateway to read its server log.');
  const labels = inspect(ctx, 'container', gatewayId);
  if (!labels) fail('The GLOBAL gateway disappeared before logs could be read.');
  checkLabel(labels, state, 'container', gatewayId);
  const script = "const fs=require('node:fs');const f='/data/logs/'+process.argv[1]+'.log';" +
    "if(!fs.existsSync(f)){console.log('No log yet.');process.exit(0)}" +
    "console.log(fs.readFileSync(f,'utf8').split('\\n').slice(-100).join('\\n'))";
  compose(ctx, state, ['exec', '-T', 'gateway', 'node', '-e', script, id]);
}
try {
  if (Number(process.versions.node.split('.')[0]) < 20) fail('Node.js 20 or newer is required.');
  if (!['init-global', 'start', 'stop', 'status', 'logs', 'apply', 'remove', 'relocate'].includes(action)) {
    fail('Usage: stack.mjs {init-global|start|stop|status|logs|apply|remove|relocate} --dir DIR [options]');
  }
  const opts = parseArgs(argv);
  if (opts.expectType && opts.expectType !== 'global') fail('Unknown expected kit type.');
  if (opts.deleteVolumes && action !== 'remove') fail('--delete-volumes is only valid for remove.');
  if (opts.server && action !== 'logs') fail('--server is only valid for logs.');
  if (!opts.dir) fail('--dir is required.');

  const isInit = action === 'init-global';
  if (!isInit && opts.port) fail('Ports are only accepted for new installations.');
  const base = path.resolve(opts.dir);
  const saved = isInit ? initialize(opts) : originState(base, { allowRelocated: action === 'relocate' });
  const state = saved;
  if (opts.expectType && state.type !== opts.expectType) fail(`Expected a ${opts.expectType} project at ${base}; no Docker resource was changed.`);
  if (state.type !== 'global') fail('This branch supports only GLOBAL projects.');
  if (opts.server && state.type !== 'global') fail('--server is only available for GLOBAL logs.');

  let envError = null;
  if (action === 'status') {
    try { readEnv(state.base); } catch (error) { envError = error; }
  } else if (!['stop', 'relocate'].includes(action)) {
    readEnv(state.base);
  }

  const ctx = dockerContext();
  if (isInit || action === 'start') await start(ctx, state);
  else if (action === 'stop') stopOwnedContainers(ctx, state);
  else if (action === 'relocate') await relocateKit(ctx, saved, base);
  else if (action === 'apply') {
    checkResources(ctx, state);
    ensureImages(ctx, state);
    // Every service whose container embeds kit files or env-driven settings
    // must be recreated here: a mounted template can reference a variable the
    // existing container was never given, and the proxy then crash-loops.
    console.log('Recreating only the kit gateway, Graphiti, Cognee, llm-proxy and embeddings containers to apply configuration. Named volumes are preserved.');
    compose(ctx, state, ['up', '-d', '--no-deps', '--force-recreate', '--no-build', 'gateway', 'llm-proxy', 'embeddings', 'graphiti', 'cognee']);
  } else if (action === 'remove') {
    const expected = `${opts.deleteVolumes ? 'DELETE' : 'REMOVE'} ${state.project}`;
    const warning = opts.deleteVolumes
      ? `WARNING: removing containers AND ALL named volumes of ${state.project}, including database and user data. Back them up first. Files in ${state.base} remain.`
      : `Removing containers and network of ${state.project}; writable container layers are lost. Named volumes and files in ${state.base} remain.`;
    // A cancelled removal must fail shell chains: otherwise a following
    // reinstall or directory deletion could run despite the cancellation.
    if (!(await confirm(warning, expected))) { console.log('Cancelled; nothing was removed.'); process.exit(1); }
    checkResources(ctx, state);
    requireUnusedByOthers(ctx, state);
    compose(ctx, state, opts.deleteVolumes ? ['down', '--volumes'] : ['down']);
    console.log('Removal completed. No other projects or system packages were intentionally removed.');
  } else {
    checkResources(ctx, state);
    if (action === 'status') {
      if (envError) {
        // Compose needs a parseable env file even for `ps`. Fall back to
        // Docker's label-filtered container list without printing secrets.
        run('docker', ['--context', ctx, 'container', 'ls', '-a',
          '--filter', `label=com.docker.compose.project=${state.project}`,
          '--filter', `label=com.multfinite.mcpkit.instance=${state.id}`,
          '--format', 'table {{.Names}}\t{{.Status}}\t{{.Ports}}']);
        console.warn(`Private configuration needs attention; showing only container status: ${envError.message}`);
      } else compose(ctx, state, ['ps', '-a']);
      console.log(`Project: ${state.project}; port: ${state.port}; directory: ${state.base}`);
      if (!envError) showGlobalStatus(ctx, state);
    } else if (opts.server) showGlobalLog(ctx, state, opts.server);
    else {
      compose(ctx, state, ['logs', '--tail', '100']);
      console.log('For an individual MCP server log use logs with its server ID. Logs may contain secrets or private data.');
    }
  }
} catch (error) {
  console.error(`ERROR: ${error.message}`);
  process.exitCode = 1;
}
