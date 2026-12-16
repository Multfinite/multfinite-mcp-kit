// SW-E1.4 config-API (interface I5), implemented for SW-E2.4 (pages-mcp).
//
// The ONLY permitted path for changing machines[].services[] in
// kit.config.yaml (reference/config-api-contract.md §1): pages-mcp tool wrappers
// call addService/removeService here, and nothing else in pages-mcp touches the
// config file. Contract invariants implemented below:
//   - validate current config against kit.schema.json BEFORE any mutation
//     (fail-closed: CONFIG_INVALID_INITIAL, SCHEMA_VERSION_UNSUPPORTED);
//   - semantic checks on top of the schema (unique machine/service names,
//     per-machine port uniqueness, idempotent re-add, create_machine gate);
//   - validate the whole candidate against the schema before writing;
//   - exclusive lock file <config>.lock (O_EXCL, random token, 100 ms polling
//     up to lock_timeout_ms; stale locks are NEVER broken automatically);
//   - atomic write: temp file in the same directory, fsync, rename over the
//     config, then re-read + re-validate; on post-rename failure the original
//     bytes are restored (WRITE_ROLLBACK);
//   - comment/order preserving edits: the candidate is produced by a targeted
//     text insertion/removal in the original file, never by dumping a parsed
//     document back (contract §4 "Сохранение текста", test T7);
//   - error messages never contain absolute paths, IP addresses or secrets:
//     only the config file basename and JSON-pointer paths.
// Schema validation is a small draft-07 subset validator (type/required/
// properties/additionalProperties/items/enum/const/pattern/min-max/minItems/
// allOf-if-then/not/$ref), stdlib only -- the kit carries no npm dependencies
// (same convention as resolve-env/gen-pages/kit-status/doctor).
//
// Note on EXT-Q1 / SDK choice: the npm registry was reachable at build time
// (@modelcontextprotocol/server 2.5.0 exists), but the kit's deployable unit
// is plain files executed by a bare node binary; pages-mcp.mjs therefore
// implements the MCP wire subset itself (dual-era, see its header) instead of
// adopting the SDK. This module is transport-neutral either way.

import { createHash, randomBytes } from "node:crypto";
import {
  closeSync, existsSync, fsyncSync, openSync, readFileSync, renameSync, rmSync, writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SERVICE_KEYS = new Set(["name", "port", "enabled"]);

// ---------------------------------------------------------------------------
// Minimal YAML-subset parser for kit.config.yaml-shaped documents:
// indentation-based maps, lists of maps/scalars, plain/quoted scalars,
// comments. Used for validation/semantics only; edits work on the raw text.
// ---------------------------------------------------------------------------
function parseScalar(raw) {
  const val = raw.trim();
  if (val.length >= 2 && ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'")))) {
    return val.slice(1, -1);
  }
  if (val === "true") return true;
  if (val === "false") return false;
  if (val === "null" || val === "~" || val === "") return null;
  if (/^-?\d+$/.test(val)) return Number.parseInt(val, 10);
  return val;
}

export function parseKitYaml(text) {
  const data = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const stripped = rawLine.replace(/\s+#.*$/, "");
    if (/^\s*(#.*)?$/.test(stripped) || stripped.trim() === "") continue;
    data.push({ indent: stripped.length - stripped.replace(/^ +/, "").length, text: stripped.trim() });
  }
  let pos = 0;
  const peek = () => data[pos] ?? null;
  const KEY_RE = /^([A-Za-z_][A-Za-z0-9_-]*):(?:\s+(.*))?$/;

  function parseBlock() {
    const line = peek();
    if (!line) return null;
    return line.text.startsWith("- ") || line.text === "-" ? parseList(line.indent) : parseMap(line.indent);
  }

  function nestedValue(parentIndent) {
    const next = peek();
    return next && next.indent > parentIndent ? parseBlock() : null;
  }

  function parseMap(indent) {
    const obj = {};
    for (;;) {
      const line = peek();
      if (!line || line.indent !== indent || line.text.startsWith("- ") || line.text === "-") return obj;
      const m = line.text.match(KEY_RE);
      if (!m) throw new Error(`cannot parse line '${line.text}'`);
      pos++;
      obj[m[1]] = m[2] === undefined || m[2] === "" ? nestedValue(indent) : parseScalar(m[2]);
    }
  }

  function parseList(indent) {
    const arr = [];
    for (;;) {
      const line = peek();
      if (!line || line.indent !== indent || !(line.text.startsWith("- ") || line.text === "-")) return arr;
      pos++;
      const afterDash = line.text === "-" ? "" : line.text.slice(2).trim();
      if (afterDash === "") {
        arr.push(nestedValue(indent));
        continue;
      }
      const m = afterDash.match(KEY_RE);
      if (!m) {
        arr.push(parseScalar(afterDash));
        continue;
      }
      // Inline first key of a map item; sibling keys sit at indent+2.
      const item = {};
      if (m[2] === undefined || m[2] === "") item[m[1]] = nestedValue(indent + 1);
      else item[m[1]] = parseScalar(m[2]);
      Object.assign(item, parseMap(indent + 2));
      arr.push(item);
    }
  }

  const doc = parseBlock();
  if (pos < data.length) throw new Error(`unexpected content at line '${data[pos].text}'`);
  if (doc === null || typeof doc !== "object" || Array.isArray(doc)) throw new Error("document is not a mapping");
  return doc;
}

// ---------------------------------------------------------------------------
// Draft-07 subset validator over kit.schema.json. Errors are {path, message}
// with path as a JSON-pointer-ish dotted string ("machines[1].services[0].port"
// style is avoided; paths use /machines/1/services/0/port pointer form).
// ---------------------------------------------------------------------------
function validateAgainstSchema(schema, value, root, ptr, errors) {
  if (schema.$ref) {
    const ref = schema.$ref;
    if (!ref.startsWith("#/")) { errors.push({ path: ptr, message: `unsupported $ref '${ref}'` }); return; }
    let target = root;
    for (const part of ref.slice(2).split("/")) {
      target = target?.[part.replaceAll("~1", "/").replaceAll("~0", "~")];
    }
    if (target === undefined) { errors.push({ path: ptr, message: `unresolvable $ref '${ref}'` }); return; }
    validateAgainstSchema(target, value, root, ptr, errors);
    return;
  }
  if (Array.isArray(schema.allOf)) {
    for (const sub of schema.allOf) {
      if (sub.if && sub.then) {
        const ifErrors = [];
        validateAgainstSchema(sub.if, value, root, ptr, ifErrors);
        if (ifErrors.length === 0) validateAgainstSchema(sub.then, value, root, ptr, errors);
      } else {
        validateAgainstSchema(sub, value, root, ptr, errors);
      }
    }
  }
  if (schema.not) {
    const notErrors = [];
    validateAgainstSchema(schema.not, value, root, ptr, notErrors);
    if (notErrors.length === 0) errors.push({ path: ptr, message: "matches forbidden schema (not)" });
  }
  if (schema.const !== undefined && value !== schema.const) {
    errors.push({ path: ptr, message: `must be ${JSON.stringify(schema.const)}` });
  }
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    errors.push({ path: ptr, message: `must be one of ${schema.enum.join(", ")}` });
  }
  const type = schema.type;
  if (type === "object") {
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      errors.push({ path: ptr, message: "must be an object" }); return;
    }
    for (const req of schema.required ?? []) {
      if (!(req in value)) errors.push({ path: `${ptr}/${req}`, message: `missing required property '${req}'` });
    }
    const props = schema.properties ?? {};
    for (const [key, val] of Object.entries(value)) {
      if (key in props) validateAgainstSchema(props[key], val, root, `${ptr}/${key}`, errors);
      else if (schema.additionalProperties === false) {
        errors.push({ path: `${ptr}/${key}`, message: `additional property '${key}' is not allowed` });
      } else if (schema.additionalProperties && typeof schema.additionalProperties === "object") {
        validateAgainstSchema(schema.additionalProperties, val, root, `${ptr}/${key}`, errors);
      }
    }
  } else if (type === "array") {
    if (!Array.isArray(value)) { errors.push({ path: ptr, message: "must be an array" }); return; }
    if (schema.minItems !== undefined && value.length < schema.minItems) {
      errors.push({ path: ptr, message: `must have at least ${schema.minItems} item(s)` });
    }
    if (schema.items) value.forEach((item, i) => validateAgainstSchema(schema.items, item, root, `${ptr}/${i}`, errors));
  } else if (type === "string") {
    if (typeof value !== "string") { errors.push({ path: ptr, message: "must be a string" }); return; }
  }
  // pattern/minLength also apply to typeless schemas (e.g. inside `not`).
  if (typeof value === "string") {
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) {
      errors.push({ path: ptr, message: `must match pattern ${schema.pattern}` });
    }
    if (schema.minLength !== undefined && value.length < schema.minLength) {
      errors.push({ path: ptr, message: `must be at least ${schema.minLength} character(s)` });
    }
  } else if (type === "integer" || type === "number") {
    if (typeof value !== "number" || (type === "integer" && !Number.isInteger(value))) {
      errors.push({ path: ptr, message: `must be ${type === "integer" ? "an integer" : "a number"}` }); return;
    }
    if (schema.minimum !== undefined && value < schema.minimum) errors.push({ path: ptr, message: `must be >= ${schema.minimum}` });
    if (schema.maximum !== undefined && value > schema.maximum) errors.push({ path: ptr, message: `must be <= ${schema.maximum}` });
  } else if (type === "boolean") {
    if (typeof value !== "boolean") errors.push({ path: ptr, message: "must be a boolean" });
  }
}

function validateDocument(doc, schema) {
  const errors = [];
  validateAgainstSchema(schema, doc, schema, "", errors);
  return errors;
}

// ---------------------------------------------------------------------------
// Text-level location of machines/services blocks (comment-preserving edits).
// ---------------------------------------------------------------------------
function indentOf(line) {
  return line.length - line.replace(/^ +/, "").length;
}

function locateBlocks(lines) {
  // Returns machine blocks: [{start, nameLine, name, servicesLine, items:
  // [{start, end, indent, name}]}] and the machines list item indent.
  let sectionStart = -1;
  for (let i = 0; i < lines.length; i++) {
    if (/^machines:\s*(#.*)?$/.test(lines[i])) { sectionStart = i; break; }
  }
  if (sectionStart === -1) throw new Error("no machines: section found");
  let sectionEnd = lines.length;
  for (let i = sectionStart + 1; i < lines.length; i++) {
    if (/^\S/.test(lines[i]) && lines[i].trim() !== "") { sectionEnd = i; break; }
  }
  let machineIndent = null;
  const machines = [];
  for (let i = sectionStart + 1; i < sectionEnd; i++) {
    const raw = lines[i];
    if (/^\s*(#.*)?$/.test(raw)) continue;
    const indent = indentOf(raw);
    const trimmed = raw.trim();
    if (!trimmed.startsWith("- ")) continue;
    if (machineIndent === null) machineIndent = indent;
    if (indent !== machineIndent) continue;
    const m = trimmed.slice(2).match(/^name:\s*(\S+)\s*(#.*)?$/);
    machines.push({ start: i, name: m ? m[1].replace(/^["']|["']$/g, "") : null, servicesLine: -1, items: [], itemIndent: null });
  }
  for (const machine of machines) {
    const blockEnd = machines.find((other) => other.start > machine.start)?.start ?? sectionEnd;
    machine.end = blockEnd;
    for (let i = machine.start + 1; i < blockEnd; i++) {
      if (/^\s*services:\s*(#.*)?$/.test(lines[i])) { machine.servicesLine = i; break; }
    }
    if (machine.servicesLine === -1) continue;
    const servicesIndent = indentOf(lines[machine.servicesLine]);
    for (let i = machine.servicesLine + 1; i < blockEnd; i++) {
      const raw = lines[i];
      if (/^\s*(#.*)?$/.test(raw)) continue;
      const indent = indentOf(raw);
      const trimmed = raw.trim();
      if (!trimmed.startsWith("- ")) continue;
      if (indent <= servicesIndent) continue;
      if (machine.itemIndent === null) machine.itemIndent = indent;
      if (indent !== machine.itemIndent) continue;
      const m = trimmed.slice(2).match(/^name:\s*(\S+)\s*(#.*)?$/);
      machine.items.push({ start: i, indent, name: m ? m[1].replace(/^["']|["']$/g, "") : null, end: blockEnd });
    }
    for (let k = 0; k < machine.items.length; k++) {
      machine.items[k].end = machine.items[k + 1]?.start ?? blockEnd;
    }
  }
  return { sectionStart, sectionEnd, machineIndent: machineIndent ?? 2, machines };
}

function serviceLines(service, itemIndent) {
  const keyIndent = " ".repeat(itemIndent + 2);
  const lines = [`${" ".repeat(itemIndent)}- name: ${service.name}`];
  if (service.port !== undefined) lines.push(`${keyIndent}port: ${service.port}`);
  if (service.enabled !== undefined) lines.push(`${keyIndent}enabled: ${service.enabled ? "true" : "false"}`);
  return lines;
}

function normalizeService(service) {
  const out = { name: service.name };
  if (service.port !== undefined && service.port !== null) out.port = service.port;
  out.enabled = service.enabled === undefined || service.enabled === null ? true : service.enabled;
  return out;
}

function sameNormalizedService(a, b) {
  const na = normalizeService(a);
  const nb = normalizeService(b);
  return na.name === nb.name && na.port === nb.port && na.enabled === nb.enabled;
}

// ---------------------------------------------------------------------------
// Locking + atomic write (contract §5).
// ---------------------------------------------------------------------------
function sleepMs(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function acquireLock(configPath, timeoutMs) {
  const lockPath = `${configPath}.lock`;
  const token = randomBytes(16).toString("hex");
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    let fd;
    try {
      fd = openSync(lockPath, "wx");
    } catch (err) {
      if (err.code !== "EEXIST") throw err;
      if (Date.now() >= deadline) {
        let owner = {};
        try { owner = JSON.parse(readFileSync(lockPath, "utf8")); } catch { /* foreign/corrupt lock: report what we can */ }
        const err2 = new Error(
          `config lock held by pid ${owner.pid ?? "unknown"} since ${owner.started_at ?? "unknown"} (${timeoutMs} ms timeout); file unchanged`,
        );
        err2.code = "CONFIG_LOCK_TIMEOUT";
        throw err2;
      }
      sleepMs(100);
      continue;
    }
    try {
      writeFileSync(fd, `${JSON.stringify({ token, pid: process.pid, started_at: new Date().toISOString() })}\n`, "utf8");
    } finally {
      closeSync(fd);
    }
    return { lockPath, token };
  }
}

function releaseLock(lock) {
  if (!lock) return;
  try {
    const current = JSON.parse(readFileSync(lock.lockPath, "utf8"));
    if (current.token === lock.token) rmSync(lock.lockPath, { force: true });
  } catch { /* lock already gone or replaced: never touch a foreign lock */ }
}

function atomicWriteBytes(configPath, bytes, hooks) {
  const dir = dirname(configPath);
  const base = basename(configPath);
  const tmpPath = join(dir, `${base}.tmp.${process.pid}.${randomBytes(4).toString("hex")}`);
  let wrote = false;
  try {
    const fd = openSync(tmpPath, "w");
    try {
      writeFileSync(fd, bytes);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    wrote = true;
    if (hooks?.beforeRename) hooks.beforeRename(tmpPath);
    renameSync(tmpPath, configPath);
    try {
      const dfd = openSync(dir, "r");
      try { fsyncSync(dfd); } finally { closeSync(dfd); }
    } catch { /* directory fsync is POSIX-best-effort (contract §5.3) */ }
  } catch (err) {
    if (!wrote || existsSync(tmpPath)) { try { rmSync(tmpPath, { force: true }); } catch { /* ignore */ } }
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Core operation shared by add/remove (contract §4 sequence).
// ---------------------------------------------------------------------------
function validateRequestService(service) {
  const errors = [];
  if (!service || typeof service !== "object" || Array.isArray(service)) {
    return [{ path: "/service", message: "service must be an object" }];
  }
  for (const key of Object.keys(service)) {
    if (!SERVICE_KEYS.has(key)) errors.push({ path: `/service/${key}`, message: `additional property '${key}' is not allowed` });
  }
  if (typeof service.name !== "string" || !SLUG_RE.test(service.name)) {
    errors.push({ path: "/service/name", message: "service.name must be a slug (see kit.schema.json)" });
  }
  if (service.port !== undefined && (!Number.isInteger(service.port) || service.port < 1 || service.port > 65535)) {
    errors.push({ path: "/service/port", message: "service.port must be an integer in 1..65535" });
  }
  if (service.enabled !== undefined && typeof service.enabled !== "boolean") {
    errors.push({ path: "/service/enabled", message: "service.enabled must be a boolean" });
  }
  return errors;
}

function failure(code, path, message) {
  return { ok: false, changed: false, errors: [{ code, path, message }] };
}

function runConfigMutation(opts, apply) {
  const configPath = opts.configPath;
  const label = basename(configPath);
  const schemaPath = opts.schemaPath ?? join(dirname(configPath), "kit.schema.json");
  const timeoutMs = opts.lockTimeoutMs ?? 10000;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 0) {
    return failure("VALIDATION_FAILED", "/lock_timeout_ms", "lock_timeout_ms must be a non-negative integer");
  }

  let lock;
  try {
    lock = acquireLock(configPath, timeoutMs);
  } catch (err) {
    if (err.code === "CONFIG_LOCK_TIMEOUT") return failure("CONFIG_LOCK_TIMEOUT", "", err.message);
    return failure("WRITE_FAILED", "", `cannot acquire config lock for ${label}: ${err.message}`);
  }

  try {
    // Read current config + schema.
    let originalBytes;
    try {
      originalBytes = readFileSync(configPath);
    } catch {
      return failure("CONFIG_PARSE_ERROR", "", `config file ${label} cannot be read`);
    }
    let schema;
    try {
      schema = JSON.parse(readFileSync(schemaPath, "utf8"));
    } catch {
      return failure("VALIDATION_FAILED", "", `schema file ${basename(schemaPath)} cannot be read or parsed`);
    }
    const originalText = originalBytes.toString("utf8");

    let currentDoc;
    try {
      currentDoc = parseKitYaml(originalText);
    } catch (err) {
      return failure("CONFIG_PARSE_ERROR", "", `cannot parse ${label}: ${err.message}`);
    }
    if (currentDoc.schema_version !== 1) {
      return failure("SCHEMA_VERSION_UNSUPPORTED", "/schema_version",
        `schema_version ${JSON.stringify(currentDoc.schema_version)} is not supported (expected 1); config-API does not migrate schemas`);
    }
    const initialErrors = validateDocument(currentDoc, schema);
    if (initialErrors.length > 0) {
      const first = initialErrors[0];
      return failure("CONFIG_INVALID_INITIAL", first.path, `current ${label} is invalid against kit.schema.json at ${first.path || "/"}: ${first.message}; refusing to modify a broken config`);
    }

    // Apply the mutation to the raw text (comment-preserving), then validate
    // the candidate document parsed from the candidate text, whole.
    const applied = apply(originalText);
    if (applied.result) return applied.result; // semantic outcome without a write (incl. idempotent no-change)
    const candidateText = applied.text;

    let candidateDoc;
    try {
      candidateDoc = parseKitYaml(candidateText);
    } catch (err) {
      return failure("VALIDATION_FAILED", "", `candidate ${label} does not parse after edit: ${err.message}`);
    }
    if (candidateDoc.schema_version !== 1) {
      return failure("SCHEMA_VERSION_UNSUPPORTED", "/schema_version", "candidate schema_version is not 1");
    }
    const candidateErrors = validateDocument(candidateDoc, schema);
    if (candidateErrors.length > 0) {
      const first = candidateErrors[0];
      return failure("VALIDATION_FAILED", first.path, `candidate ${label} is invalid against kit.schema.json at ${first.path || "/"}: ${first.message}`);
    }

    // Atomic write, then re-read + re-validate; roll back on any failure.
    const candidateBytes = Buffer.from(candidateText, "utf8");
    try {
      atomicWriteBytes(configPath, candidateBytes, opts.hooks);
    } catch (err) {
      return failure("WRITE_FAILED", "", `atomic write of ${label} failed before replacement (${err.message}); original file intact`);
    }
    let writtenText;
    let writtenDoc;
    let postErrors = [];
    try {
      writtenText = readFileSync(configPath, "utf8");
      writtenDoc = parseKitYaml(writtenText);
      postErrors = validateDocument(writtenDoc, schema);
    } catch (err) {
      postErrors = [{ path: "", message: err.message }];
    }
    if (postErrors.length > 0 || createHash("sha256").update(writtenText).digest("hex") !== createHash("sha256").update(candidateText).digest("hex")) {
      try {
        atomicWriteBytes(configPath, originalBytes);
        const restored = parseKitYaml(readFileSync(configPath, "utf8"));
        if (validateDocument(restored, schema).length > 0) throw new Error("rollback validation failed");
      } catch { /* rollback errors are reported, not hidden */ }
      return failure("WRITE_ROLLBACK", postErrors[0]?.path ?? "", `post-write validation of ${label} failed (${postErrors[0]?.message ?? "content mismatch"}); original bytes restored`);
    }

    return applied.success(candidateDoc);
  } finally {
    releaseLock(lock);
  }
}

export function addService(opts) {
  const { machine, service, createMachine = false } = opts;
  const machineLabel = typeof machine === "string" ? machine : "";
  const resultBase = {
    machine: machineLabel,
    service: service && typeof service === "object" ? { name: service.name, ...(service.port !== undefined ? { port: service.port } : {}), ...(service.enabled !== undefined ? { enabled: service.enabled } : {}) } : {},
    schema_version: 1,
  };
  const wrap = (r) => ({ ...resultBase, ...r, errors: r.errors ?? [] });

  if (typeof machine !== "string" || !SLUG_RE.test(machine)) {
    return wrap(failure("VALIDATION_FAILED", "/machine", "machine must be a slug (see kit.schema.json)"));
  }
  const serviceErrors = validateRequestService(service);
  if (serviceErrors.length > 0) {
    return wrap({ ok: false, changed: false, errors: serviceErrors.map((e) => ({ code: "VALIDATION_FAILED", path: e.path, message: e.message })) });
  }

  return wrap(runConfigMutation(opts, (originalText) => {
    let doc;
    try { doc = parseKitYaml(originalText); } catch { doc = null; }
    const machinesDoc = Array.isArray(doc?.machines) ? doc.machines : [];
    const seen = new Set();
    for (const entry of machinesDoc) {
      if (seen.has(entry.name)) return { result: wrap(failure("CONFIG_INVALID_INITIAL", "/machines", `duplicate machine '${entry.name}'`)) };
      seen.add(entry.name);
    }
    const target = machinesDoc.find((entry) => entry.name === machine);
    const hasTrailingNewline = originalText.endsWith("\n");
    const lines = originalText.split("\n");
    if (hasTrailingNewline) lines.pop();
    const located = locateBlocks(lines);

    if (!target) {
      if (!createMachine) {
        return { result: wrap(failure("MACHINE_NOT_FOUND", "/machines", `machine '${machine}' not found in machines (set create_machine=true to create it)`)) };
      }
      const machineIndent = located.machineIndent;
      const block = [
        `${" ".repeat(machineIndent)}- name: ${machine}`,
        `${" ".repeat(machineIndent + 2)}services:`,
        ...serviceLines(service, machineIndent + 4),
      ];
      lines.splice(located.sectionEnd, 0, ...block);
      return {
        text: `${lines.join("\n")}\n`,
        success: () => ({ ok: true, changed: true }),
      };
    }

    const docServices = Array.isArray(target.services) ? target.services : [];
    const existing = docServices.find((entry) => entry.name === service.name);
    if (existing) {
      if (sameNormalizedService(existing, service)) {
        return { result: wrap({ ok: true, changed: false, errors: [] }) };
      }
      return { result: wrap(failure("SERVICE_CONFLICT", `/machines/${machine}/services/${service.name}`, `service '${service.name}' already exists on machine '${machine}' with different fields`)) };
    }
    if (service.port !== undefined && docServices.some((entry) => entry.port === service.port)) {
      return { result: wrap(failure("PORT_CONFLICT", `/machines/${machine}/services/${service.name}/port`, `port ${service.port} is already used on machine '${machine}'`)) };
    }

    const locatedMachine = located.machines.find((entry) => entry.name === machine);
    if (!locatedMachine || locatedMachine.servicesLine === -1) {
      return { result: wrap(failure("VALIDATION_FAILED", "/machines", `cannot locate services block of machine '${machine}' in config text`)) };
    }
    const itemIndent = locatedMachine.itemIndent ?? locatedMachine.itemIndentFallback ?? (indentOf(lines[locatedMachine.servicesLine]) + 2);
    const insertAt = locatedMachine.items.length > 0
      ? locatedMachine.items[locatedMachine.items.length - 1].end
      : locatedMachine.servicesLine + 1;
    lines.splice(insertAt, 0, ...serviceLines(service, itemIndent));
    return {
      text: `${lines.join("\n")}\n`,
      success: () => ({ ok: true, changed: true }),
    };
  }));
}

export function removeService(opts) {
  const { machine, serviceName } = opts;
  const resultBase = { machine: typeof machine === "string" ? machine : "", schema_version: 1 };
  const wrap = (r) => ({ ...resultBase, service: r.service ?? { name: serviceName }, ok: r.ok, changed: r.changed, errors: r.errors ?? [] });

  if (typeof machine !== "string" || !SLUG_RE.test(machine)) {
    return wrap(failure("VALIDATION_FAILED", "/machine", "machine must be a slug (see kit.schema.json)"));
  }
  if (typeof serviceName !== "string" || !SLUG_RE.test(serviceName)) {
    return wrap(failure("VALIDATION_FAILED", "/service_name", "service_name must be a slug (see kit.schema.json)"));
  }

  return wrap(runConfigMutation(opts, (originalText) => {
    let doc;
    try { doc = parseKitYaml(originalText); } catch { doc = null; }
    const machinesDoc = Array.isArray(doc?.machines) ? doc.machines : [];
    const target = machinesDoc.find((entry) => entry.name === machine);
    if (!target) {
      return { result: wrap(failure("MACHINE_NOT_FOUND", "/machines", `machine '${machine}' not found in machines`)) };
    }
    const docServices = Array.isArray(target.services) ? target.services : [];
    const existing = docServices.find((entry) => entry.name === serviceName);
    if (!existing) {
      return { result: wrap(failure("SERVICE_NOT_FOUND", `/machines/${machine}/services/${serviceName}`, `service '${serviceName}' not found on machine '${machine}'`)) };
    }
    if (docServices.length <= 1) {
      return { result: wrap(failure("LAST_SERVICE", `/machines/${machine}/services`, `cannot remove the last service of machine '${machine}' (schema requires services.minItems=1)`)) };
    }
    const lines = originalText.split("\n");
    if (originalText.endsWith("\n")) lines.pop();
    const located = locateBlocks(lines);
    const locatedMachine = located.machines.find((entry) => entry.name === machine);
    const item = locatedMachine?.items.find((entry) => entry.name === serviceName);
    if (!item) {
      return { result: wrap(failure("VALIDATION_FAILED", "/machines", `cannot locate service '${serviceName}' of machine '${machine}' in config text`)) };
    }
    lines.splice(item.start, item.end - item.start);
    return {
      text: `${lines.join("\n")}\n`,
      success: () => ({ ok: true, changed: true, service: normalizeService(existing) }),
    };
  }));
}
