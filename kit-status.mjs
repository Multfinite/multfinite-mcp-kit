#!/usr/bin/env node
// SW-E2.3 (interface I5 part 3): kit-status from generated data.
//
// Computes status ONLY from actually generated artifacts:
//   - gen-pages generator presence/check (SW-E2.2): gen-pages.mjs must exist
//     next to this script (or --generator) and pass `node --check`;
//   - generated pages in dist/ (index.html, doctor-report.html and one
//     <machine>-<service>.html per configured service): each must exist, be
//     non-empty, contain no unresolved {{token}}, and share one generated_at;
//   - dist/doctor-report.json (SW-E5.1): must parse and list exactly the
//     configured machines, with no missing/unknown entries.
// Overall status is "ok" only when generator, pages and doctor all check
// out. An unavailable generator, missing/stale pages or a missing/mismatched
// doctor report are an explicit "error" (JSON status "error", CLI exit != 0,
// /status HTTP 503) -- a false "ok" is never emitted. Doctor machines in
// "error" while pages are intact downgrade to "warning", never "ok".
//
// Modes:
//   default        write dist/kit-status.json atomically; exit 0 for
//                  ok/warning, exit 1 for error.
//   --check-only   same write, but exit 0 only when overall status is "ok".
//   --serve        HTTP server: GET /status recomputes from disk on every
//                  request and returns the JSON (200 ok/warning, 503 error);
//                  any other path returns 404 JSON. Binds --host (default
//                  localhost) / --port (default 0 = ephemeral; the chosen
//                  port is printed as `port=<n>`). No auth here: this is a
//                  local status endpoint over already-generated, secret-free
//                  data; do not expose it beyond the kit host.
//
// No absolute paths, IP literals or secret values are written into the JSON
// or logs: only file basenames / relative dist paths and machine/service
// names from kit.config.yaml. secrets/ is never read. Requires node >= 18,
// standard library only.
//
// Usage: node kit-status.mjs [--config <path>] [--out-dir <path>]
//          [--generator <path>] [--output <path>] [--generated-at <ISO-8601>]
//          [--check-only] [--serve [--host <name>] [--port <n>]]
import { spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function cliFail(message) {
  console.error(`kit-status: error: ${message}`);
  process.exit(1);
}

function unquote(raw) {
  let val = raw.trim();
  if (val.length >= 2 && ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'")))) {
    val = val.slice(1, -1);
  } else {
    val = val.replace(/\s+#.*$/, "").trim();
  }
  return val;
}

// Minimal parser for the kit.config.yaml subset consumed here (paths.dist_dir,
// machines[].services[].name/enabled), mirroring gen-pages.mjs (SW-E2.2).
// Structural problems throw with the section/field named.
function parseConfig(text, label) {
  const paths = {};
  const machines = [];
  let section = null;
  let currentMachine = null;
  let currentService = null;
  let inServices = false;
  let servicesKeyIndent = -1;
  const checkSlug = (kind, value) => {
    if (!SLUG_RE.test(value)) throw new Error(`${kind} name '${value}' in ${label} is not a slug (see kit.schema.json)`);
  };
  for (const rawLine of text.split(/\r?\n/)) {
    if (/^\s*(#.*)?$/.test(rawLine)) continue;
    const indent = rawLine.length - rawLine.replace(/^ +/, "").length;
    const line = rawLine.trim();
    if (indent === 0) {
      section = line.startsWith("paths:") ? "paths" : line.startsWith("machines:") ? "machines" : null;
      inServices = false; servicesKeyIndent = -1; currentMachine = null; currentService = null;
      continue;
    }
    if (section === "paths") {
      const m = line.match(/^(root|nginx_prefix|logs_dir|dist_dir):\s*(.+)$/);
      if (m) paths[m[1]] = unquote(m[2]);
      continue;
    }
    if (section !== "machines") continue;
    if (line.startsWith("- ")) {
      const m = line.slice(2).trim().match(/^([A-Za-z_]+):\s*(.*)$/);
      if (!m) throw new Error(`cannot parse machines entry '${line}' in ${label}`);
      const val = unquote(m[2]);
      if (inServices && indent > servicesKeyIndent) {
        if (m[1] !== "name") throw new Error(`service entry must start with 'name:', got '${line}' in ${label}`);
        checkSlug("service", val);
        currentService = { name: val, enabled: true };
        currentMachine.services.push(currentService);
      } else {
        if (m[1] !== "name") throw new Error(`machine entry must start with 'name:', got '${line}' in ${label}`);
        checkSlug("machine", val);
        currentMachine = { name: val, services: [] };
        machines.push(currentMachine);
        currentService = null; inServices = false; servicesKeyIndent = -1;
      }
      continue;
    }
    if (line === "services:") {
      if (!currentMachine || inServices) throw new Error(`misplaced 'services:' in ${label}`);
      inServices = true; servicesKeyIndent = indent; continue;
    }
    const m = line.match(/^([A-Za-z_]+):\s*(.+)$/);
    if (!m) throw new Error(`cannot parse line '${line}' in ${label}`);
    if (inServices && m[1] === "enabled") {
      if (!currentService) throw new Error(`'enabled' before service 'name' in ${label}`);
      const val = unquote(m[2]);
      if (val === "true") currentService.enabled = true;
      else if (val === "false") currentService.enabled = false;
      else throw new Error(`services.enabled must be true or false, got '${val}' in ${label}`);
    }
  }
  if (machines.length === 0) throw new Error(`no machines defined in ${label} (section machines, required by kit.schema.json)`);
  const seenMachines = new Set();
  for (const machine of machines) {
    if (seenMachines.has(machine.name)) throw new Error(`duplicate machine '${machine.name}' in ${label}`);
    seenMachines.add(machine.name);
    if (machine.services.length === 0) throw new Error(`machine '${machine.name}' in ${label} has no services (minItems 1 in kit.schema.json)`);
    const seenServices = new Set();
    for (const service of machine.services) {
      if (seenServices.has(service.name)) throw new Error(`duplicate service '${service.name}' for machine '${machine.name}' in ${label}`);
      seenServices.add(service.name);
    }
  }
  return { paths, machines };
}

function validateRelativeDistDir(value, label) {
  if (!value) throw new Error(`paths.dist_dir is missing in ${label} (set it in kit.config.yaml or pass --out-dir)`);
  if (/\s/.test(value) || value.startsWith("/") || value.startsWith("\\") || /^[A-Za-z]:/.test(value) || value.includes("://")) {
    throw new Error(`paths.dist_dir '${value}' in ${label} is absolute or contains whitespace; config paths must be relative`);
  }
  if (value.split(/[/\\]/).includes("..")) throw new Error(`paths.dist_dir '${value}' in ${label} contains a '..' segment; output must stay inside the kit root`);
}

function formatIsoSeconds(date) { return date.toISOString().replace(/\.000Z$/, "Z"); }

function resolveGeneratedAt(explicit, inputFiles) {
  if (explicit) {
    const parsed = new Date(explicit);
    if (Number.isNaN(parsed.getTime())) throw new Error(`--generated-at '${explicit}' is not a valid date/time`);
    return formatIsoSeconds(parsed);
  }
  const epoch = process.env.SOURCE_DATE_EPOCH;
  if (epoch !== undefined && epoch !== "") {
    if (!/^\d+$/.test(epoch)) throw new Error(`SOURCE_DATE_EPOCH '${epoch}' must be non-negative integer seconds`);
    return formatIsoSeconds(new Date(Number(epoch) * 1000));
  }
  let newest = 0;
  for (const file of inputFiles) {
    if (existsSync(file)) newest = Math.max(newest, Math.floor(statSync(file).mtimeMs / 1000));
  }
  return formatIsoSeconds(new Date(newest * 1000));
}

function buildStatus(opts) {
  const errors = [];
  const warnings = [];
  const label = basename(opts.configPath);
  let config;
  try {
    config = parseConfig(readFileSync(opts.configPath, "utf8"), label);
  } catch (err) {
    return errorPayload(opts, null, [`invalid config in ${label}: ${err.message}`], [], {});
  }

  // Generator availability (SW-E2.2): missing or unparseable = explicit error.
  let generatorStatus = "ok";
  if (!existsSync(opts.generatorPath)) {
    generatorStatus = "error";
    errors.push(`generator unavailable: ${basename(opts.generatorPath)} not found (gen-pages SW-E2.2); pages cannot be verified`);
  } else {
    const check = spawnSync(process.execPath, ["--check", opts.generatorPath], { encoding: "utf8" });
    if (check.status !== 0) {
      generatorStatus = "error";
      errors.push(`generator unavailable: ${basename(opts.generatorPath)} failed node --check (${(check.stderr || "").trim().split(/\r?\n/)[0] || "exit " + check.status})`);
    }
  }

  // Generated pages actually present in dist/.
  const distRel = basename(opts.outDir);
  const expected = ["index.html", "doctor-report.html"];
  for (const machine of config.machines) {
    for (const service of machine.services) expected.push(`${machine.name}-${service.name}.html`);
  }
  const pages = [];
  const generatedAts = new Set();
  let pagesStatus = "ok";
  for (const name of expected.sort()) {
    const pagePath = join(opts.outDir, name);
    if (!existsSync(pagePath)) {
      pagesStatus = "error";
      pages.push({ file: name, status: "error", error: "missing generated page (run gen-pages SW-E2.2)" });
      continue;
    }
    const body = readFileSync(pagePath, "utf8");
    if (body.length === 0) {
      pagesStatus = "error";
      pages.push({ file: name, status: "error", error: "generated page is empty" });
      continue;
    }
    if (body.includes("{{")) {
      pagesStatus = "error";
      pages.push({ file: name, status: "error", error: "unresolved {{token}} in generated page" });
      continue;
    }
    const stamp = body.match(/datetime="([^"]+)"/);
    if (stamp) {
      // SW-E5.2 re-renders the doctor page from doctor-report.json, whose
      // generated_at carries milliseconds (doctor.mjs), while gen-pages
      // stamps pages at second precision: compare at second precision.
      const parsed = new Date(stamp[1]);
      generatedAts.add(Number.isNaN(parsed.getTime()) ? stamp[1] : formatIsoSeconds(new Date(Math.floor(parsed.getTime() / 1000) * 1000)));
    }
    pages.push({ file: name, status: "ok" });
  }
  if (generatedAts.size > 1) {
    pagesStatus = "error";
    errors.push(`generated pages disagree on generated_at (${[...generatedAts].sort().join(", ")}); re-run gen-pages SW-E2.2`);
  }
  if (pagesStatus === "error" && generatorStatus === "ok") {
    errors.push(`generated pages incomplete in ${distRel}/ (run gen-pages SW-E2.2)`);
  }

  // Doctor report (SW-E5.1): must exist, parse, and match the config exactly.
  const doctorRel = `${distRel}/doctor-report.json`;
  const doctorPath = join(opts.outDir, "doctor-report.json");
  let doctorStatus = "ok";
  let doctorMachines = [];
  let doctorSummary = null;
  if (!existsSync(doctorPath)) {
    doctorStatus = "error";
    errors.push(`doctor report missing: ${doctorRel} not found (run doctor SW-E5.1)`);
  } else {
    let doc;
    try { doc = JSON.parse(readFileSync(doctorPath, "utf8")); }
    catch (err) {
      doctorStatus = "error";
      errors.push(`doctor report unparseable: ${doctorRel}: ${err.message}`);
    }
    if (doc !== undefined) {
      if (!Array.isArray(doc.machines)) {
        doctorStatus = "error";
        errors.push(`doctor report mismatch: ${doctorRel} has no machines[] array (SW-E5.1 format)`);
      } else {
        doctorMachines = doc.machines;
        doctorSummary = doc.summary ?? null;
        const configNames = config.machines.map((m) => m.name);
        const doctorNames = doctorMachines.map((m) => m?.name);
        const sameSet = doctorNames.length === configNames.length &&
          configNames.every((n) => doctorNames.includes(n)) && new Set(doctorNames).size === doctorNames.length;
        if (!sameSet) {
          doctorStatus = "error";
          errors.push(`doctor report mismatch: ${doctorRel} machines [${doctorNames.join(", ")}] != config machines [${configNames.join(", ")}]`);
        }
      }
    }
  }

  const machineDetails = config.machines.map((machine) => {
    const doc = doctorMachines.find((m) => m?.name === machine.name);
    if (!doc) return { name: machine.name, status: "error", error: `no doctor-report entry for machine '${machine.name}'` };
    return {
      name: machine.name,
      status: typeof doc.status === "string" ? doc.status : "unknown",
      services: (machine.services || []).map((svc) => {
        const docSvc = (Array.isArray(doc.services) ? doc.services : []).find((s) => s?.name === svc.name);
        return {
          name: svc.name,
          path: `/${machine.name}/${svc.name}/mcp`,
          enabled: svc.enabled !== false,
          status: docSvc?.status ?? "unknown",
        };
      }),
    };
  });
  for (const detail of machineDetails) {
    if (detail.status === "error") warnings.push(`doctor machine '${detail.name}' in error (see ${doctorRel})`);
    else if (detail.status === "disabled") warnings.push(`doctor machine '${detail.name}' disabled`);
    else if (detail.status !== "ok") warnings.push(`doctor machine '${detail.name}' status '${detail.status}'`);
  }
  if (config.machines.some((m) => m.services.some((s) => s.enabled === false))) {
    warnings.push("some configured services are disabled in kit.config.yaml");
  }

  let status;
  if (errors.length > 0) status = "error";
  else if (warnings.length > 0) status = "warning";
  else status = "ok";

  const inputFiles = [opts.configPath, opts.generatorPath, doctorPath,
    ...pages.filter((p) => p.status === "ok").map((p) => join(opts.outDir, p.file))];
  return {
    schema_version: 1,
    status,
    generated_at: resolveGeneratedAt(opts.generatedAtArg, inputFiles),
    config: label,
    machines: config.machines.length,
    machine_details: machineDetails,
    summary: {
      machines: config.machines.length,
      services: config.machines.reduce((n, m) => n + m.services.length, 0),
      ok: machineDetails.filter((m) => m.status === "ok").length,
      error: machineDetails.filter((m) => m.status === "error" || m.status === "unknown").length,
      disabled: machineDetails.filter((m) => m.status === "disabled").length,
    },
    generator: { file: basename(opts.generatorPath), status: generatorStatus },
    pages: { dir: distRel, status: pagesStatus, files: pages },
    doctor: { file: doctorRel, status: doctorStatus, summary: doctorSummary },
    errors,
    warnings,
  };
}

function errorPayload(opts, _unused, errors, machineDetails, extra) {
  return {
    schema_version: 1,
    status: "error",
    generated_at: resolveGeneratedAt(opts.generatedAtArg, [opts.configPath].filter((f) => existsSync(f))),
    config: basename(opts.configPath),
    machines: 0,
    machine_details: machineDetails,
    summary: { machines: 0, services: 0, ok: 0, error: 0, disabled: 0 },
    generator: { file: basename(opts.generatorPath), status: existsSync(opts.generatorPath) ? "ok" : "error" },
    pages: { dir: basename(opts.outDir), status: "error", files: [] },
    doctor: { file: `${basename(opts.outDir)}/doctor-report.json`, status: "error", summary: null },
    errors,
    warnings: [],
    ...extra,
  };
}

function writeAtomic(targetPath, content) {
  mkdirSync(dirname(targetPath), { recursive: true });
  const tmpPath = join(dirname(targetPath), `.${basename(targetPath)}.tmp.${process.pid}`);
  try {
    writeFileSync(tmpPath, content, "utf8");
    renameSync(tmpPath, targetPath);
  } catch (err) {
    rmSync(tmpPath, { force: true });
    cliFail(`cannot write ${basename(targetPath)}: ${err.message}`);
  }
}

// --- CLI ---------------------------------------------------------------------
const scriptDir = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opts = {
  configArg: null, outDirArg: null, generatorArg: null, outputArg: null,
  generatedAtArg: null, checkOnly: false, serve: false, host: "localhost", port: 0,
};
for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  const takeValue = (flag) => {
    if (i + 1 >= args.length) cliFail(`${flag} requires a value`);
    return args[++i];
  };
  if (arg === "--config") opts.configArg = takeValue(arg);
  else if (arg === "--out-dir") opts.outDirArg = takeValue(arg);
  else if (arg === "--generator") opts.generatorArg = takeValue(arg);
  else if (arg === "--output") opts.outputArg = takeValue(arg);
  else if (arg === "--generated-at") opts.generatedAtArg = takeValue(arg);
  else if (arg === "--host") opts.host = takeValue(arg);
  else if (arg === "--port") {
    const v = Number(takeValue(arg));
    if (!Number.isInteger(v) || v < 0 || v > 65535) cliFail("--port must be an integer in 0..65535");
    opts.port = v;
  } else if (arg === "--check-only") opts.checkOnly = true;
  else if (arg === "--serve") opts.serve = true;
  else if (arg === "-h" || arg === "--help") {
    console.log("Usage: node kit-status.mjs [--config <path>] [--out-dir <path>] [--generator <path>] [--output <path>] [--generated-at <ISO-8601>] [--check-only] [--serve [--host <name>] [--port <n>]]");
    process.exit(0);
  } else cliFail(`unknown argument '${arg}' (usage: kit-status.mjs [--config <path>] [--serve])`);
}
if (!opts.configArg && process.env.KIT_CONFIG) opts.configArg = process.env.KIT_CONFIG;
opts.configPath = resolve(opts.configArg ?? join(scriptDir, "kit.config.yaml"));
if (!existsSync(opts.configPath)) cliFail(`config file not found: ${basename(opts.configPath)} (pass --config <path> or set KIT_CONFIG)`);
const kitBase = dirname(opts.configPath);
opts.generatorPath = resolve(opts.generatorArg ?? join(kitBase, "gen-pages.mjs"));

let distDir;
if (opts.outDirArg) {
  distDir = resolve(opts.outDirArg);
} else {
  let parsed;
  try {
    parsed = parseConfig(readFileSync(opts.configPath, "utf8"), basename(opts.configPath));
    validateRelativeDistDir(parsed.paths.dist_dir, basename(opts.configPath));
  } catch (err) {
    cliFail(err.message);
  }
  distDir = resolve(kitBase, parsed.paths.dist_dir);
}
opts.outDir = distDir;
const outputPath = resolve(opts.outputArg ?? join(distDir, "kit-status.json"));

if (!opts.serve) {
  let payload;
  try { payload = buildStatus(opts); }
  catch (err) { cliFail(err.message); }
  writeAtomic(outputPath, `${JSON.stringify(payload, null, 2)}\n`);
  console.log(`kit-status: wrote ${basename(outputPath)} (status=${payload.status}, machines=${payload.machines})`);
  if (payload.errors.length > 0) console.error(`kit-status: error: ${payload.errors.join("; ")}`);
  else if (payload.warnings.length > 0) console.error(`kit-status: warning: ${payload.warnings.join("; ")}`);
  if (payload.status === "error") process.exit(1);
  if (opts.checkOnly && payload.status !== "ok") process.exit(1);
  process.exit(0);
}

const server = createServer((req, res) => {
  const sendJson = (code, body) => {
    const text = `${JSON.stringify(body, null, 2)}\n`;
    res.writeHead(code, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(text) });
    res.end(text);
  };
  let pathname;
  try { pathname = new URL(req.url || "/", "http://localhost").pathname; }
  catch { sendJson(400, { status: "error", error: "bad request" }); return; }
  if (pathname !== "/status") {
    sendJson(404, { status: "error", error: `not found: ${pathname} (only GET /status is served)` });
    return;
  }
  if (req.method !== "GET") {
    sendJson(405, { status: "error", error: `method ${req.method} not allowed on /status (use GET)` });
    return;
  }
  let payload;
  try { payload = buildStatus(opts); }
  catch (err) { payload = errorPayload(opts, null, [err.message], [], {}); }
  // Keep dist/kit-status.json in step with the served payload (best effort:
  // a failed write must not turn a truthful error payload into a crash).
  try { writeAtomic(outputPath, `${JSON.stringify(payload, null, 2)}\n`); } catch { /* served payload already computed */ }
  sendJson(payload.status === "error" ? 503 : 200, payload);
});
server.on("error", (err) => cliFail(`cannot listen on ${opts.host}: ${err.message}`));
server.listen(opts.port, opts.host, () => {
  const actual = server.address()?.port ?? opts.port;
  console.log(`kit-status: listening port=${actual} path=/status`);
});
