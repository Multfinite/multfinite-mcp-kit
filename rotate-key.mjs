#!/usr/bin/env node
// SW-E4.2 (interface I6 part 2): rotate-key + reload nginx + client config.
//
// Generates a new gateway API key, atomically writes it to the file named by
// auth.secret_file in kit.config.yaml (key_env gives the env var name, default
// KIT_API_KEY), optionally updates an env-style client config file with the
// new value, reloads nginx (`nginx -t` first, then `nginx -s reload`), and
// probes the protected endpoint: the new key must pass auth (any status other
// than 401) and the old key must get 401. On any failure after the write the
// previous secret and client config are restored and nginx is reloaded again.
//
// Safety: refuses to write a `*.example` file (the committed placeholder in
// secrets/ stays untouched), never prints key material, and uses only
// relative paths / hostnames from the config — no absolute paths or IP
// literals are hardcoded. Probe URL and nginx prefix/binary come from CLI
// args or KIT_* environment variables.
//
// Usage:
//   node rotate-key.mjs --probe-url http://localhost:PORT/servers/one/mcp
//   node rotate-key.mjs --config kit.config.yaml --client-config <path>
//                       --probe-url <url> [--nginx-prefix <dir>] [--nginx-conf <file>]
//                       [--nginx-bin <exe>] [--skip-nginx-reload] [--skip-probe]
// Exit 0 only when rotation, reload (unless skipped) and probes all pass.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

function fail(message) {
  console.error(`rotate-key: error: ${message}`);
  process.exit(1);
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--skip-nginx-reload') args.skipNginxReload = true;
    else if (a === '--skip-probe') args.skipProbe = true;
    else if (a === '-h' || a === '--help') args.help = true;
    else if (['--config', '--secret-file', '--client-config', '--probe-url', '--nginx-prefix', '--nginx-conf', '--nginx-bin'].includes(a)) {
      if (i + 1 >= argv.length) fail(`${a} requires a value`);
      args[a.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = argv[++i];
    } else fail(`unknown argument: ${a}`);
  }
  return args;
}

// Minimal `key: value` reader for the frozen kit.config.yaml sections
// (paths:/auth:), mirroring resolve-env: no YAML dependency, duplicate or
// missing required keys are hard errors.
function readConfigSection(configPath, section, keys) {
  const values = {};
  let inSection = false;
  for (const line of readFileSync(configPath, 'utf8').split(/\r?\n/)) {
    if (/^\s*(#.*)?$/.test(line)) continue;
    if (new RegExp(`^${section}:\\s*(#.*)?$`).test(line)) { inSection = true; continue; }
    if (/^\S/.test(line)) { inSection = false; continue; }
    if (!inSection) continue;
    const m = line.match(/^\s+([a-z_]+):\s*(.+?)\s*$/);
    if (!m || !keys.includes(m[1])) continue;
    let val = m[2].replace(/\s+#.*$/, '').trim();
    if (val.length >= 2 && ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'")))) {
      val = val.slice(1, -1);
    }
    if (m[1] in values) fail(`duplicate ${section}.${m[1]} entry in ${configPath}`);
    values[m[1]] = val;
  }
  return values;
}

function atomicWrite(file, content, mode = 0o600) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = join(dirname(file), `.rotate-key.tmp.${process.pid}`);
  try {
    writeFileSync(tmp, content, { mode });
    renameSync(tmp, file);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
}

function readSecret(file) {
  if (!existsSync(file)) return null;
  const body = readFileSync(file, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  return body.length ? body[0] : null;
}

function nginxArgs(args, prefix, conf, signal) {
  const out = [];
  if (conf) out.push('-c', conf);
  if (prefix) out.push('-p', prefix);
  if (signal) out.push('-s', signal);
  return out;
}

function runNginx(bin, argv) {
  try {
    execFileSync(bin, argv, { stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (err) {
    const detail = `${err.stderr ?? ''}${err.stdout ?? ''}`.trim();
    throw new Error(`nginx ${argv.join(' ')} failed${detail ? `: ${detail}` : ''}`);
  }
}

async function probe(url, key) {
  const res = await fetch(url, { headers: { 'X-API-Key': key }, redirect: 'manual' });
  await res.arrayBuffer().catch(() => {});
  return res.status;
}

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log('Usage: node rotate-key.mjs [--config <path>] [--secret-file <path>] [--client-config <path>] [--probe-url <url>] [--nginx-prefix <dir>] [--nginx-conf <file>] [--nginx-bin <exe>] [--skip-nginx-reload] [--skip-probe]');
  process.exit(0);
}

const scriptDir = dirname(fileURLToPath(import.meta.url));
const configPath = resolve(args.config ?? process.env.KIT_CONFIG ?? join(scriptDir, 'kit.config.yaml'));
if (!existsSync(configPath)) fail(`config file not found: ${configPath} (pass --config <path> or set KIT_CONFIG)`);
const kitBase = dirname(configPath);

const auth = readConfigSection(configPath, 'auth', ['mode', 'key_env', 'secret_file']);
if (auth.mode && auth.mode !== 'api_key') fail(`auth.mode '${auth.mode}' is not supported by rotate-key (expected api_key)`);
const keyEnv = auth.key_env ?? 'KIT_API_KEY';
if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(keyEnv)) fail(`auth.key_env '${keyEnv}' is not a valid environment variable name`);

const secretFile = resolve(args.secretFile ?? join(kitBase, auth.secret_file ?? 'secrets/api-key'));
if (/\.example$/.test(secretFile)) {
  fail(`refusing to overwrite an example file: ${secretFile} (point auth.secret_file / --secret-file at the real, git-ignored secret file)`);
}

const paths = readConfigSection(configPath, 'paths', ['root', 'nginx_prefix']);
const kitRoot = resolve(kitBase, paths.root ?? '.');
const nginxPrefix = args.nginxPrefix ?? process.env.NGINX_PREFIX ?? (paths.nginx_prefix ? resolve(kitRoot, paths.nginx_prefix) : undefined);
const nginxBin = args.nginxBin ?? process.env.KIT_NGINX_BIN ?? 'nginx';

// Preflight: nginx must exist and its config must test clean BEFORE any
// secret material changes, so a broken reload path never rotates the key.
if (!args.skipNginxReload) {
  try {
    runNginx(nginxBin, ['-t', ...nginxArgs(args, nginxPrefix, args.nginxConf, null)]);
  } catch (err) {
    fail(`preflight failed, key NOT rotated: ${err.message}`);
  }
}

const oldKey = readSecret(secretFile);
const newKey = randomBytes(32).toString('hex');
if (oldKey !== null && oldKey.length === newKey.length &&
    timingSafeEqual(Buffer.from(oldKey), Buffer.from(newKey))) {
  fail('generated key collided with the current key; retry');
}

const clientConfig = args.clientConfig ? resolve(args.clientConfig) : null;
const oldClientBody = clientConfig && existsSync(clientConfig) ? readFileSync(clientConfig, 'utf8') : null;

function writeClientConfig() {
  if (!clientConfig) return;
  const line = `${keyEnv}=${newKey}`;
  const body = oldClientBody === null ? `${line}\n` :
    new RegExp(`^${keyEnv}=.*$`, 'm').test(oldClientBody)
      ? oldClientBody.replace(new RegExp(`^${keyEnv}=.*$`, 'm'), line)
      : `${oldClientBody.replace(/\n?$/, '\n')}${line}\n`;
  atomicWrite(clientConfig, body);
}

function rollback(reason) {
  const problems = [];
  try {
    if (oldKey === null) rmSync(secretFile, { force: true });
    else atomicWrite(secretFile, `${oldKey}\n`);
  } catch (err) { problems.push(`secret restore: ${err.message}`); }
  try {
    if (clientConfig) {
      if (oldClientBody === null) rmSync(clientConfig, { force: true });
      else atomicWrite(clientConfig, oldClientBody);
    }
  } catch (err) { problems.push(`client config restore: ${err.message}`); }
  if (!args.skipNginxReload) {
    try { runNginx(nginxBin, [...nginxArgs(args, nginxPrefix, args.nginxConf, 'reload')]); }
    catch (err) { problems.push(`nginx reload after rollback: ${err.message}`); }
  }
  fail(`rotation rolled back (${reason}); previous key restored${problems.length ? `; rollback problems: ${problems.join('; ')}` : ''}`);
}

try {
  atomicWrite(secretFile, `${newKey}\n`);
  writeClientConfig();
} catch (err) {
  rollback(`write failed: ${err.message}`);
}

if (!args.skipNginxReload) {
  try {
    runNginx(nginxBin, [...nginxArgs(args, nginxPrefix, args.nginxConf, 'reload')]);
  } catch (err) {
    rollback(err.message);
  }
}

if (!args.skipProbe) {
  const probeUrl = args.probeUrl ?? process.env.KIT_PROBE_URL;
  if (!probeUrl) rollback('no probe URL given (--probe-url or KIT_PROBE_URL); pass one or --skip-probe explicitly');
  let newStatus;
  try {
    newStatus = await probe(probeUrl, newKey);
  } catch (err) {
    rollback(`probe with new key failed to connect: ${err.message}`);
  }
  if (newStatus === 401) rollback('probe with new key returned 401 (new key not accepted yet)');
  if (oldKey !== null) {
    let oldStatus;
    try {
      oldStatus = await probe(probeUrl, oldKey);
    } catch (err) {
      rollback(`probe with old key failed to connect: ${err.message}`);
    }
    if (oldStatus !== 401) rollback(`old key probe returned ${oldStatus}, expected 401`);
  }
}

console.log(`rotate-key: rotated ${keyEnv} in ${secretFile}` +
  `${clientConfig ? `, updated client config ${clientConfig}` : ''}` +
  `${args.skipNginxReload ? ', nginx reload skipped' : ', nginx reloaded'}` +
  `${args.skipProbe ? ', probe skipped' : ', probe passed (new key accepted, old key 401)'}`);
process.exit(0);
