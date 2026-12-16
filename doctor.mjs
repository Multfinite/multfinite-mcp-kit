// SW-E5.1 (interface I7 part 1): doctor report generator -> dist/doctor-report.json.
//
// Reads kit.config.yaml (I1), validates it against kit.schema.json, reads
// dist/paths.env (I2, SW-E1.2) when present and dist/upstreams.conf
// (reference/upstreams-format.md, SW-E1.3/SW-E3.1) when present, probes each configured
// machine/service with a real TCP connect, and writes dist/doctor-report.json
// atomically. SW-INV-1 facts used: gateway core is windows/gateway.mjs (F2);
// there is no separate kit-gateway component and no frontal
// /{machine}/{service}/mcp route in current code (F1/F13), so doctor probes
// the configured upstreams and reports component presence factually instead
// of assuming a kit-gateway service.
//
// Acceptance (v4): exactly one report entry per configured machine (the
// committed config has exactly 3 machines); an invalid config fails with a
// clear error naming the offending section/field, exit != 0, and no stale
// report is left behind to look green; an unreachable machine is a report
// entry with status "error", never skipped and never a crash.
//
// Modes:
//   default       generate the report; exit 0 once the report is written,
//                 even when some machines are in error (the report is the
//                 deliverable; consumers read its statuses).
//   --check-only  also write the report, but exit 0 only when every enabled
//                 machine/service check and component check passed
//                 (used by the CI gate SW-E7.1c / test-deploy SW-E7.2).
//   --restart-gateway
//                 SW-E5.3 (I7 part 3): when the initial probe finds enabled
//                 services in error, run ONE gateway restart command, then
//                 re-probe until green or the restart budget expires. The
//                 command comes from env KIT_RESTART_GATEWAY_CMD as a JSON
//                 array of strings (argv, spawned without a shell; never
//                 logged, never hardcoded here). A lifecycle wrapper is
//                 expected to start the gateway detached and exit, e.g. the
//                 LOCAL `gateway-restart` action or a Compose restart for
//                 GLOBAL (SW-INV-1 §"Что это значит"). Doctor never signals
//                 a PID read from disk (that stays the lifecycle wrappers'
//                 authenticated-control job). Total restart+reprobe budget
//                 defaults to 50000 ms and is capped at 60000 ms, so the
//                 acceptance "kill gateway -> doctor green within 60 s"
//                 is bounded by construction. If no service is in error the
//                 restart is skipped (`not-needed`); a missing/invalid
//                 command or a non-zero exit is a report error, not a crash.
//
// No absolute paths, IP literals or secret values are hardcoded here or
// written into the report: config/paths/upstream values come from
// kit.config.yaml, dist/paths.env and dist/upstreams.conf at runtime, and
// the report names only file basenames. secrets/ is never read.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opts = {
  config: process.env.KIT_CONFIG || '',
  schema: '',
  pathsEnv: '',
  upstreams: '',
  output: '',
  timeoutMs: 2000,
  checkOnly: false,
  restartGateway: false,
  restartTimeoutMs: 50000,
};

function fail(message, targetPath) {
  console.error(`doctor: error: ${message}`);
  // A stale report must never look valid (or green) after a failed run.
  if (targetPath && fs.existsSync(targetPath)) {
    fs.rmSync(targetPath, { force: true });
  }
  process.exit(1);
}

for (let i = 0; i < args.length; i++) {
  const a = args[i];
  const need = (flag) => {
    if (i + 1 >= args.length) fail(`${flag} requires a value`);
    return args[++i];
  };
  if (a === '--config') opts.config = need(a);
  else if (a === '--schema') opts.schema = need(a);
  else if (a === '--paths-env') opts.pathsEnv = need(a);
  else if (a === '--upstreams') opts.upstreams = need(a);
  else if (a === '--output') opts.output = need(a);
  else if (a === '--timeout-ms') {
    const v = Number(need(a));
    if (!Number.isInteger(v) || v < 1 || v > 60000) fail('--timeout-ms must be an integer in 1..60000');
    opts.timeoutMs = v;
  } else if (a === '--check-only') opts.checkOnly = true;
  else if (a === '--restart-gateway') opts.restartGateway = true;
  else if (a === '--restart-timeout-ms') {
    const v = Number(need(a));
    if (!Number.isInteger(v) || v < 1 || v > 60000) fail('--restart-timeout-ms must be an integer in 1..60000');
    opts.restartTimeoutMs = v;
  } else if (a === '-h' || a === '--help') {
    console.log('Usage: doctor.mjs [--config <path>] [--schema <path>] [--paths-env <path>] '
      + '[--upstreams <path>] [--output <path>] [--timeout-ms <n>] [--check-only] '
      + '[--restart-gateway] [--restart-timeout-ms <n>]');
    process.exit(0);
  } else fail(`unknown argument: ${a} (usage: doctor.mjs [--config <path>] [--check-only])`);
}

const resolveFrom = (p, base) => (path.isAbsolute(p) ? p : path.resolve(base, p));
const configPath = resolveFrom(opts.config || path.join(SCRIPT_DIR, 'kit.config.yaml'), process.cwd());
const kitBase = path.dirname(configPath);
const schemaPath = resolveFrom(opts.schema || path.join(kitBase, 'kit.schema.json'), process.cwd());
// Fallback target known before the config is parsed, so a stale report under
// the default dist/ can be removed even when the config itself is invalid.
let targetPath = resolveFrom(opts.output || path.join(kitBase, 'dist', 'doctor-report.json'), process.cwd());

// --- Minimal YAML subset parser ---------------------------------------------
// Supports exactly the shapes used by kit.config.yaml / kit.config.example.yaml:
// nested block maps, block lists (incl. "- key: value" first pair), scalars
// (plain/quoted string, integer, boolean, null), full-line and trailing
// comments. Anything else is a parse error naming the line, which doctor
// reports as an invalid config (section/field unknown -> file + line).
function parseScalar(raw) {
  const v = raw.trim();
  if (v === '' || v === '~' || v === 'null') return null;
  if (/^-?\d+$/.test(v)) return Number(v);
  if (v === 'true') return true;
  if (v === 'false') return false;
  if (v.length >= 2 && v.startsWith('"') && v.endsWith('"')) {
    try { return JSON.parse(v); } catch { return v.slice(1, -1); }
  }
  if (v.length >= 2 && v.startsWith("'") && v.endsWith("'")) return v.slice(1, -1).replace(/''/g, "'");
  if (v.startsWith('[') || v.startsWith('{')) throw new Error(`flow collections are not supported (value: ${v})`);
  return v;
}

function parseYaml(text, label) {
  const lines = [];
  const rawLines = text.split(/\r?\n/);
  for (let n = 0; n < rawLines.length; n++) {
    let line = rawLines[n];
    if (/^\s*(#.*)?$/.test(line)) continue;
    // Strip trailing comment outside quotes (simple scan; config values here
    // contain no '#').
    let inS = false; let inD = false; let cut = -1;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (c === "'" && !inD) inS = !inS;
      else if (c === '"' && !inS) inD = !inD;
      else if (c === '#' && !inS && !inD && (i === 0 || /\s/.test(line[i - 1]))) { cut = i; break; }
    }
    if (cut >= 0) line = line.slice(0, cut);
    if (!/\S/.test(line)) continue;
    const indent = line.match(/^\s*/)[0].length;
    if (line.includes('\t')) throw new Error(`${label} line ${n + 1}: tab indentation is not supported`);
    lines.push({ indent, text: line.trim(), lineNo: n + 1 });
  }
  let pos = 0;
  function parseBlock(indent) {
    if (pos >= lines.length) return null;
    if (lines[pos].text.startsWith('- ') || lines[pos].text === '-') return parseList(indent);
    return parseMap(indent);
  }
  function parseMap(indent) {
    const obj = {};
    while (pos < lines.length && lines[pos].indent === indent && !lines[pos].text.startsWith('- ')) {
      const { text, lineNo } = lines[pos];
      const m = text.match(/^([^:\s][^:]*?):(?:\s+(.*))?$/);
      if (!m) throw new Error(`${label} line ${lineNo}: expected 'key: value', got '${text}'`);
      const key = m[1].trim();
      if (Object.hasOwn(obj, key)) throw new Error(`${label} line ${lineNo}: duplicate key '${key}'`);
      pos++;
      if (m[2] !== undefined && m[2] !== '') {
        obj[key] = parseScalar(m[2]);
      } else if (pos < lines.length && lines[pos].indent > indent) {
        // Nested block may be a list at deeper indent, or (YAML allows) a
        // list whose dashes sit at the same indent as the key; the committed
        // configs indent list items, so deeper-indent is the supported shape.
        obj[key] = parseBlock(lines[pos].indent);
      } else if (pos < lines.length && lines[pos].indent === indent && lines[pos].text.startsWith('- ')) {
        obj[key] = parseList(indent);
      } else {
        obj[key] = null;
      }
    }
    return obj;
  }
  function parseList(indent) {
    const arr = [];
    while (pos < lines.length && lines[pos].indent === indent && (lines[pos].text.startsWith('- ') || lines[pos].text === '-')) {
      const first = lines[pos].text.slice(1).trim();
      const lineNo = lines[pos].lineNo;
      pos++;
      if (first === '') {
        arr.push(pos < lines.length && lines[pos].indent > indent ? parseBlock(lines[pos].indent) : null);
        continue;
      }
      const m = first.match(/^([^:\s][^:]*?):(?:\s+(.*))?$/);
      if (!m) { arr.push(parseScalar(first)); continue; }
      // Inline first key of a list-item map; following keys sit at indent+2.
      const item = {};
      const keyIndent = indent + 2;
      const key = m[1].trim();
      if (m[2] !== undefined && m[2] !== '') item[key] = parseScalar(m[2]);
      else if (pos < lines.length && lines[pos].indent > keyIndent) item[key] = parseBlock(lines[pos].indent);
      else item[key] = null;
      void lineNo;
      if (pos < lines.length && lines[pos].indent === keyIndent && !lines[pos].text.startsWith('- ')) {
        Object.assign(item, parseMap(keyIndent));
      }
      arr.push(item);
    }
    return arr;
  }
  if (lines.length === 0) throw new Error(`${label}: file is empty`);
  const doc = parseBlock(lines[0].indent);
  if (pos < lines.length) {
    throw new Error(`${label} line ${lines[pos].lineNo}: inconsistent indentation near '${lines[pos].text}'`);
  }
  return doc;
}

// --- JSON Schema (draft-07 subset used by kit.schema.json) -------------------
function validate(schema, value, root, ptr, errors) {
  if (schema.$ref) {
    const ref = schema.$ref;
    const m = ref.match(/^#\/definitions\/(.+)$/);
    if (!m || !root.definitions || !root.definitions[m[1]]) {
      errors.push(`${ptr || '(root)'}: unresolved $ref ${ref}`);
      return;
    }
    validate(root.definitions[m[1]], value, root, ptr, errors);
    return;
  }
  const at = ptr || '(root)';
  if (schema.const !== undefined && value !== schema.const) {
    errors.push(`${at}: must be ${JSON.stringify(schema.const)}, got ${JSON.stringify(value)}`);
  }
  if (schema.enum && !schema.enum.includes(value)) {
    errors.push(`${at}: must be one of ${schema.enum.join(', ')}, got ${JSON.stringify(value)}`);
  }
  if (schema.type) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    const ok = types.some((t) => (t === 'object' ? (value !== null && typeof value === 'object' && !Array.isArray(value))
      : t === 'array' ? Array.isArray(value)
      : t === 'integer' ? Number.isInteger(value)
      : t === 'string' ? typeof value === 'string'
      : t === 'boolean' ? typeof value === 'boolean'
      : t === 'null' ? value === null
      : false));
    if (!ok) { errors.push(`${at}: expected type ${types.join('|')}, got ${JSON.stringify(value)}`); return; }
  }
  if (typeof value === 'string') {
    if (schema.minLength !== undefined && value.length < schema.minLength) errors.push(`${at}: shorter than minLength ${schema.minLength}`);
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) errors.push(`${at}: ${JSON.stringify(value)} does not match pattern ${schema.pattern}`);
  }
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) errors.push(`${at}: ${value} below minimum ${schema.minimum}`);
    if (schema.maximum !== undefined && value > schema.maximum) errors.push(`${at}: ${value} above maximum ${schema.maximum}`);
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) errors.push(`${at}: fewer than minItems ${schema.minItems}`);
    if (schema.items) value.forEach((v, i) => validate(schema.items, v, root, `${ptr}[${i}]`, errors));
  }
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    if (schema.required) {
      for (const r of schema.required) {
        if (!Object.hasOwn(value, r)) errors.push(`${ptr ? `${ptr}.` : ''}${r}: required field is missing`);
      }
    }
    const props = schema.properties || {};
    if (schema.additionalProperties === false) {
      for (const k of Object.keys(value)) {
        if (!Object.hasOwn(props, k)) errors.push(`${ptr ? `${ptr}.` : ''}${k}: additional property is not allowed`);
      }
    }
    for (const [k, sub] of Object.entries(props)) {
      if (Object.hasOwn(value, k)) validate(sub, value[k], root, ptr ? `${ptr}.${k}` : k, errors);
    }
    if (schema.additionalProperties && typeof schema.additionalProperties === 'object') {
      for (const k of Object.keys(value)) {
        if (!Object.hasOwn(props, k)) validate(schema.additionalProperties, value[k], root, ptr ? `${ptr}.${k}` : k, errors);
      }
    }
  }
  if (schema.allOf) for (const sub of schema.allOf) validate(sub, value, root, ptr, errors);
  if (schema.if) {
    const ifErrors = [];
    validate(schema.if, value, root, ptr, ifErrors);
    if (ifErrors.length === 0 && schema.then) validate(schema.then, value, root, ptr, errors);
    if (ifErrors.length > 0 && schema.else) validate(schema.else, value, root, ptr, errors);
  }
  if (schema.not) {
    const notErrors = [];
    validate(schema.not, value, root, ptr, notErrors);
    if (notErrors.length === 0) errors.push(`${at}: matches forbidden schema (not)`);
  }
}

// --- Load, parse, validate the config (fail closed) --------------------------
const configName = path.basename(configPath);
let configText;
try {
  configText = fs.readFileSync(configPath, 'utf8');
} catch {
  fail(`config file not found: ${configName} (pass --config <path> or set KIT_CONFIG); doctor-report cannot be generated`, targetPath);
}
let config;
try {
  config = parseYaml(configText, configName);
} catch (err) {
  fail(`invalid config in ${configName}: ${err.message} (see kit.schema.json)`, targetPath);
}
let schema;
try {
  schema = JSON.parse(fs.readFileSync(schemaPath, 'utf8'));
} catch {
  fail(`schema file not found or not JSON: ${path.basename(schemaPath)} (doctor validates the config against it before reporting)`, targetPath);
}
const schemaErrors = [];
validate(schema, config, schema, '', schemaErrors);
// Semantic checks the schema alone does not express (config-API contract S3.2):
if (Array.isArray(config?.machines)) {
  const seenMachines = new Set();
  config.machines.forEach((machine, mi) => {
    if (machine && typeof machine.name === 'string') {
      if (seenMachines.has(machine.name)) schemaErrors.push(`machines[${mi}].name: duplicate machine name '${machine.name}'`);
      seenMachines.add(machine.name);
    }
    if (machine && Array.isArray(machine.services)) {
      const seenServices = new Set();
      machine.services.forEach((svc, si) => {
        if (svc && typeof svc.name === 'string') {
          if (seenServices.has(svc.name)) schemaErrors.push(`machines[${mi}].services[${si}].name: duplicate service name '${svc.name}'`);
          seenServices.add(svc.name);
        }
      });
    }
  });
}
if (schemaErrors.length > 0) {
  fail(`invalid config in ${configName} (kit.schema.json): ${schemaErrors.join('; ')}`, targetPath);
}

// --- Resolve dist dir: paths.env (I2) wins, else config paths.dist_dir -------
const kitRoot = path.resolve(kitBase, config.paths.root);
const configDistDir = path.resolve(kitRoot, config.paths.dist_dir);
const pathsEnvPath = resolveFrom(opts.pathsEnv || path.join(configDistDir, 'paths.env'), process.cwd());
const pathsEnv = {};
let pathsEnvPresent = false;
if (fs.existsSync(pathsEnvPath)) {
  pathsEnvPresent = true;
  for (const line of fs.readFileSync(pathsEnvPath, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^([A-Z_]+)=(.*)$/);
    if (!m) continue;
    let v = m[2].trim();
    if (v.startsWith('"') && v.endsWith('"')) v = v.slice(1, -1).replace(/\\([\\"$`])/g, '$1');
    pathsEnv[m[1]] = v;
  }
}
const distDir = pathsEnv.DIST_DIR ? resolveFrom(pathsEnv.DIST_DIR, kitRoot) : configDistDir;
if (!opts.output) targetPath = path.join(distDir, 'doctor-report.json');

// --- Parse dist/upstreams.conf (reference/upstreams-format.md) when present ------------
const upstreamsPath = resolveFrom(opts.upstreams || path.join(distDir, 'upstreams.conf'), process.cwd());
const upstreams = new Map(); // "machine service" -> entry
const upstreamErrors = [];
let upstreamsPresent = false;
if (fs.existsSync(upstreamsPath)) {
  upstreamsPresent = true;
  const lines = fs.readFileSync(upstreamsPath, 'utf8').split(/\r?\n/);
  let headerSeen = false;
  lines.forEach((line, idx) => {
    const ln = idx + 1;
    if (!line.trim()) return;
    if (!headerSeen) {
      headerSeen = true;
      if (line.trim() !== '# upstreams-format: 1') {
        upstreamErrors.push(`upstreams.conf line ${ln}: first non-empty line must be '# upstreams-format: 1'`);
      }
      return;
    }
    if (line.startsWith('#')) return;
    const m = line.match(/^upstream (\S+) (\S+) host=(\S+) port=(\d+) path=(\/\S*) enabled=(true|false) source=(env|mdns|specific|fallback)$/);
    if (!m) { upstreamErrors.push(`upstreams.conf line ${ln}: entry does not match reference/upstreams-format.md grammar`); return; }
    const key = `${m[1]} ${m[2]}`;
    if (upstreams.has(key)) { upstreamErrors.push(`upstreams.conf line ${ln}: duplicate entry for ${m[1]}/${m[2]}`); return; }
    const port = Number(m[4]);
    if (port < 1 || port > 65535) { upstreamErrors.push(`upstreams.conf line ${ln}: port out of range 1..65535`); return; }
    upstreams.set(key, { machine: m[1], service: m[2], host: m[3], port, path: m[5], enabled: m[6] === 'true', source: m[7] });
  });
  if (!headerSeen) upstreamErrors.push('upstreams.conf: file has no header line');
}

// --- Probe -------------------------------------------------------------------
function probeTcp(host, port, timeoutMs) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    let settled = false;
    const done = (ok, code) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve({ ok, code });
    };
    socket.once('connect', () => done(true, null));
    socket.once('error', (err) => done(false, err.code || 'ERROR'));
    socket.setTimeout(timeoutMs, () => done(false, 'ETIMEDOUT'));
  });
}

async function checkService(machine, svc) {
  const base = { name: svc.name, status: 'error', error: null, host: null, port: null, source: null, path: null };
  const upstream = upstreams.get(`${machine.name} ${svc.name}`);
  if (upstream) {
    base.host = upstream.host; base.port = upstream.port; base.source = upstream.source; base.path = upstream.path;
    if (!upstream.enabled || svc.enabled === false) { base.status = 'disabled'; return base; }
    const r = await probeTcp(upstream.host, upstream.port, opts.timeoutMs);
    if (r.ok) { base.status = 'ok'; return base; }
    base.error = `upstream ${upstream.host}:${upstream.port} unreachable (${r.code}) via ${upstream.source}; route /${machine.name}/${svc.name}/mcp`;
    return base;
  }
  if (svc.enabled === false) { base.status = 'disabled'; return base; }
  // Fallback (I3 specific step): config hostname + configured port.
  const host = machine.host || null;
  const port = Number.isInteger(svc.port) ? svc.port : null;
  base.host = host; base.port = port; base.source = host ? 'specific' : null;
  base.path = `/${machine.name}/${svc.name}/mcp`;
  if (!host || !port) {
    const missing = [!host ? 'host (no dist/upstreams.conf entry and no machines[].host)' : null,
      !port ? 'port (no dist/upstreams.conf entry and no machines[].services[].port)' : null].filter(Boolean).join('; ');
    base.error = `not resolved by discovery: missing ${missing}`;
    return base;
  }
  const r = await probeTcp(host, port, opts.timeoutMs);
  if (r.ok) { base.status = 'ok'; return base; }
  base.error = `${host}:${port} unreachable (${r.code})`;
  return base;
}

const gatewayCorePresent = fs.existsSync(path.join(kitRoot, 'windows', 'gateway.mjs'));
async function computeMachines(probeTimeoutMs) {
  const saved = opts.timeoutMs;
  opts.timeoutMs = probeTimeoutMs;
  try {
    const result = [];
    for (const machine of config.machines) {
      const services = [];
      for (const svc of machine.services) services.push(await checkService(machine, svc));
      const enabled = services.filter((s) => s.status !== 'disabled');
      const status = enabled.length === 0 ? 'disabled'
        : enabled.some((s) => s.status === 'error') ? 'error' : 'ok';
      const error = status === 'error'
        ? enabled.filter((s) => s.status === 'error').map((s) => `${machine.name}/${s.name}: ${s.error}`).join('; ')
        : null;
      result.push({ name: machine.name, status, error, services });
    }
    return result;
  } finally {
    opts.timeoutMs = saved;
  }
}
let machines = await computeMachines(opts.timeoutMs);
const hasEnabledError = (list) => list.some((m) => m.status === 'error');

// --- SW-E5.3: optional gateway restart + bounded re-probe -------------------
function runRestartCommand(argv, budgetMs) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(argv[0], argv.slice(1), { shell: false, stdio: ['ignore', 'ignore', 'ignore'] });
    } catch {
      resolve({ ok: false, reason: 'spawn failed' });
      return;
    }
    const timer = setTimeout(() => {
      try { child.kill('SIGTERM'); } catch { /* already gone */ }
      resolve({ ok: false, reason: `restart command exceeded ${budgetMs} ms budget` });
    }, budgetMs);
    let settled = false;
    const done = (value) => { if (!settled) { settled = true; clearTimeout(timer); resolve(value); } };
    child.once('error', () => done({ ok: false, reason: 'restart command could not be started' }));
    child.once('close', (code) => done(code === 0
      ? { ok: true, reason: null }
      : { ok: false, reason: `restart command exited with code ${code}` }));
  });
}

let restartResult = null;
const restartErrors = [];
if (opts.restartGateway) {
  const startedAt = Date.now();
  const deadline = startedAt + opts.restartTimeoutMs;
  if (!hasEnabledError(machines)) {
    restartResult = { gateway: 'not-needed', duration_ms: 0, error: null };
  } else {
    let argv = null;
    const rawCmd = process.env.KIT_RESTART_GATEWAY_CMD || '';
    try {
      const parsed = rawCmd ? JSON.parse(rawCmd) : null;
      if (Array.isArray(parsed) && parsed.length > 0 && parsed.every((p) => typeof p === 'string' && p.length > 0)) argv = parsed;
    } catch { argv = null; }
    if (!argv) {
      restartResult = { gateway: 'error', duration_ms: Date.now() - startedAt, error: 'KIT_RESTART_GATEWAY_CMD is missing or not a JSON array of strings; gateway not restarted' };
    } else {
      const run = await runRestartCommand(argv, Math.max(1, deadline - Date.now()));
      if (!run.ok) {
        restartResult = { gateway: 'error', duration_ms: Date.now() - startedAt, error: run.reason };
      } else {
        // Re-probe until green or the same 60 s-capped budget expires.
        while (hasEnabledError(machines) && Date.now() < deadline) {
          const remaining = deadline - Date.now();
          machines = await computeMachines(Math.min(opts.timeoutMs, Math.max(1, remaining)));
          if (!hasEnabledError(machines)) break;
          const sleepMs = Math.min(500, Math.max(0, deadline - Date.now()));
          if (sleepMs > 0) await new Promise((r) => setTimeout(r, sleepMs));
        }
        restartResult = hasEnabledError(machines)
          ? { gateway: 'error', duration_ms: Date.now() - startedAt, error: `services still in error after gateway restart within ${opts.restartTimeoutMs} ms budget` }
          : { gateway: 'ok', duration_ms: Date.now() - startedAt, error: null };
      }
    }
    if (restartResult.gateway === 'error') restartErrors.push(`gateway restart: ${restartResult.error}`);
  }
}

const componentErrors = [...restartErrors];
if (!pathsEnvPresent) componentErrors.push(`paths.env missing (${path.basename(pathsEnvPath)} from SW-E1.2 resolve-env); DIST_DIR taken from kit.config.yaml paths.dist_dir`);
if (upstreamErrors.length > 0) componentErrors.push(...upstreamErrors);
if (!gatewayCorePresent) componentErrors.push('gateway core missing: windows/gateway.mjs not found (SW-INV-1 F2)');
const okCount = machines.filter((m) => m.status === 'ok').length;
const errCount = machines.filter((m) => m.status === 'error').length;
const disabledCount = machines.filter((m) => m.status === 'disabled').length;

const report = {
  schema_version: 1,
  generated_at: new Date().toISOString(),
  config: configName,
  components: {
    paths_env: pathsEnvPresent ? 'ok' : 'error',
    upstreams_conf: upstreamErrors.length > 0 ? 'error' : upstreamsPresent ? 'ok' : 'missing',
    gateway_core: gatewayCorePresent ? 'ok' : 'error',
    errors: componentErrors,
  },
  machines,
  summary: { machines: machines.length, ok: okCount, error: errCount, disabled: disabledCount },
  // SW-E5.3: present only when --restart-gateway was requested. Additive
  // field; SW-E5.1 consumers ignore it. No command line or paths recorded.
  ...(restartResult ? { restart: restartResult } : {}),
};

// --- Write atomically ---------------------------------------------------------
try {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
} catch {
  fail(`cannot create report directory for doctor-report.json under ${path.basename(path.dirname(targetPath))}`, targetPath);
}
const tmpPath = path.join(path.dirname(targetPath), `.doctor-report.json.tmp.${process.pid}`);
try {
  fs.writeFileSync(tmpPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  fs.renameSync(tmpPath, targetPath);
} catch {
  fs.rmSync(tmpPath, { force: true });
  fail(`cannot write doctor-report.json in ${path.basename(path.dirname(targetPath))}`, targetPath);
}

console.log(`doctor: wrote ${path.basename(targetPath)} (${machines.length} machines: ${okCount} ok, ${errCount} error, ${disabledCount} disabled)`);
if (opts.checkOnly && (errCount > 0 || componentErrors.length > 0)) {
  console.error(`doctor: error: ${errCount} machine(s) in error; components: ${componentErrors.join('; ') || 'ok'}`);
  process.exit(1);
}
process.exit(0);
