#!/usr/bin/env node
// SW-E2.2 (interface I4): gen-pages -- generate HTML pages from templates/*.html.tmpl.
//
// Reads the machines/services of kit.config.yaml (default: the file next to
// this script; override with --config or KIT_CONFIG) plus the `paths.dist_dir`
// output directory (override with --out-dir), renders templates/index.html.tmpl,
// templates/service.html.tmpl and templates/doctor-report.html.tmpl, and writes
// dist/index.html, dist/<machine>-<service>.html and dist/doctor-report.html.
// Generated HTML is build output (git-ignored), never committed. Templates are
// the single source of HTML (SW-E2.1, templates/README.md placeholder contract):
// verbatim {{token}} substitution, every value HTML-escaped except tokens ending
// in _rows (pre-rendered by this generator from already-escaped cells), and the
// generator fails instead of emitting an unresolved {{token}}.
//
// Values come only from kit.config.yaml: route_path is built from config names
// using the /{machine}/{service}/mcp pattern, statuses derive from the config
// `enabled` flags, and the doctor page consumes dist/doctor-report.json when it
// already exists (SW-E5.1). No network requests are made, and no absolute paths,
// hostnames or IP addresses are written into the generated pages.
//
// Reproducibility (acceptance: two runs in a row produce an empty diff): the
// generated_at token is NOT the wall clock. It is, in order: the --generated-at
// value, else SOURCE_DATE_EPOCH (seconds), else the newest modification time of
// the inputs (config, templates, doctor-report.json when used), in UTC ISO-8601.
// Same inputs therefore always produce byte-identical pages. Output line endings
// are normalized to LF and writing is atomic (temp file + rename), like
// resolve-env (SW-E1.2). Requires: node (>= 18), standard library only.
//
// Usage: node gen-pages.mjs [--config <path>] [--out-dir <path>]
//                            [--templates-dir <path>] [--generated-at <ISO-8601>]
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const KIT_TITLE = "Multfinite MCP Kit";
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?$/;

function fail(message) {
  console.error(`gen-pages: error: ${message}`);
  process.exit(1);
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function unquote(raw) {
  let val = raw.trim();
  if (
    val.length >= 2 &&
    ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'")))
  ) {
    val = val.slice(1, -1);
  } else {
    val = val.replace(/\s+#.*$/, "").trim();
  }
  return val;
}

function validateRelativeDistDir(value, configPath) {
  if (!value) {
    fail(`paths.dist_dir is missing in ${configPath} (set it in kit.config.yaml or pass --out-dir)`);
  }
  if (/\s/.test(value) || value.startsWith("/") || value.startsWith("\\") || /^[A-Za-z]:/.test(value) || value.includes("://")) {
    fail(`paths.dist_dir '${value}' in ${configPath} is absolute or contains whitespace; config paths must be relative`);
  }
  if (value.split(/[/\\]/).includes("..")) {
    fail(`paths.dist_dir '${value}' in ${configPath} contains a '..' segment; output must stay inside the kit root`);
  }
  if (IPV4_RE.test(value)) {
    fail(`paths.dist_dir '${value}' in ${configPath} looks like an IPv4 address; it must be a relative path`);
  }
}

// Minimal parser for the frozen kit.config.yaml subset this generator consumes
// (paths.dist_dir and machines[].services[]), mirroring the line-based approach
// of resolve-env (SW-E1.2). Unknown keys are ignored; structural problems fail.
function parseConfig(text, configPath) {
  const paths = {};
  const machines = [];
  let section = null;
  let currentMachine = null;
  let currentService = null;
  let inServices = false;
  let servicesKeyIndent = -1;

  const checkSlug = (kind, value) => {
    if (!SLUG_RE.test(value)) {
      fail(`${kind} name '${value}' in ${configPath} is not a slug (see kit.schema.json)`);
    }
  };

  for (const rawLine of text.split(/\r?\n/)) {
    if (/^\s*(#.*)?$/.test(rawLine)) continue;
    const indent = rawLine.length - rawLine.replace(/^ +/, "").length;
    const line = rawLine.trim();

    if (indent === 0) {
      section = line.startsWith("paths:") ? "paths" : line.startsWith("machines:") ? "machines" : null;
      inServices = false;
      servicesKeyIndent = -1;
      currentMachine = null;
      currentService = null;
      continue;
    }
    if (section === "paths") {
      const m = line.match(/^(root|nginx_prefix|logs_dir|dist_dir):\s*(.+)$/);
      if (m) paths[m[1]] = unquote(m[2]);
      continue;
    }
    if (section !== "machines") continue;

    if (line.startsWith("- ")) {
      const item = line.slice(2).trim();
      const m = item.match(/^([A-Za-z_]+):\s*(.*)$/);
      if (!m) fail(`cannot parse machines entry '${line}' in ${configPath}`);
      const key = m[1];
      const val = unquote(m[2]);
      const isServiceItem = inServices && indent > servicesKeyIndent;
      if (isServiceItem) {
        if (key !== "name") fail(`service entry must start with 'name:', got '${line}' in ${configPath}`);
        checkSlug("service", val);
        currentService = { name: val, enabled: true };
        currentMachine.services.push(currentService);
      } else {
        if (key !== "name") fail(`machine entry must start with 'name:', got '${line}' in ${configPath}`);
        checkSlug("machine", val);
        currentMachine = { name: val, services: [] };
        machines.push(currentMachine);
        currentService = null;
        inServices = false;
        servicesKeyIndent = -1;
      }
      continue;
    }
    if (line === "services:") {
      if (!currentMachine || inServices) fail(`misplaced 'services:' in ${configPath}`);
      inServices = true;
      servicesKeyIndent = indent;
      continue;
    }
    const m = line.match(/^([A-Za-z_]+):\s*(.+)$/);
    if (!m) fail(`cannot parse line '${line}' in ${configPath}`);
    const [, key, rawVal] = m;
    const val = unquote(rawVal);
    if (inServices) {
      if (key === "enabled") {
        if (!currentService) fail(`'enabled' before service 'name' in ${configPath}`);
        if (val === "true") currentService.enabled = true;
        else if (val === "false") currentService.enabled = false;
        else fail(`services.enabled must be true or false, got '${val}' in ${configPath}`);
      }
      // port and other service keys are not needed for page generation.
    }
    // host/platform and other machine keys are not needed for page generation.
  }

  if (machines.length === 0) {
    fail(`no machines defined in ${configPath} (section machines, required by kit.schema.json)`);
  }
  const machineNames = new Set();
  for (const machine of machines) {
    if (machineNames.has(machine.name)) fail(`duplicate machine '${machine.name}' in ${configPath}`);
    machineNames.add(machine.name);
    if (machine.services.length === 0) {
      fail(`machine '${machine.name}' in ${configPath} has no services (minItems 1 in kit.schema.json)`);
    }
    const serviceNames = new Set();
    for (const service of machine.services) {
      if (serviceNames.has(service.name)) {
        fail(`duplicate service '${service.name}' for machine '${machine.name}' in ${configPath}`);
      }
      serviceNames.add(service.name);
      if (service.enabled === undefined) service.enabled = true;
    }
  }
  return { paths, machines };
}

function formatIsoSeconds(date) {
  return date.toISOString().replace(/\.000Z$/, "Z");
}

function resolveGeneratedAt(explicit, inputFiles) {
  if (explicit) {
    const parsed = new Date(explicit);
    if (Number.isNaN(parsed.getTime())) fail(`--generated-at '${explicit}' is not a valid date/time`);
    return formatIsoSeconds(parsed);
  }
  const epoch = process.env.SOURCE_DATE_EPOCH;
  if (epoch !== undefined && epoch !== "") {
    if (!/^\d+$/.test(epoch)) fail(`SOURCE_DATE_EPOCH '${epoch}' must be non-negative integer seconds`);
    return formatIsoSeconds(new Date(Number(epoch) * 1000));
  }
  let newest = 0;
  for (const file of inputFiles) {
    newest = Math.max(newest, Math.floor(statSync(file).mtimeMs / 1000));
  }
  return formatIsoSeconds(new Date(newest * 1000));
}

function serviceStatus(service) {
  return service.enabled
    ? { status: "ok", statusClass: "ok", detail: "configured in kit.config.yaml" }
    : { status: "disabled", statusClass: "warning", detail: "disabled in kit.config.yaml" };
}

function statusClassOf(status) {
  const normalized = String(status ?? "").toLowerCase();
  if (normalized === "ok") return "ok";
  if (normalized === "error") return "error";
  return "warning";
}

function tableRows(rows) {
  return rows
    .map((cells) => `      <tr><td>${cells.map(escapeHtml).join("</td><td>")}</td></tr>`)
    .join("\n");
}

// Doctor page values (SW-E5.2, interface I7 part 2): this page is built
// ONLY from templates/doctor-report.html.tmpl and dist/doctor-report.json
// (SW-E5.1, reference/doctor-report-format.md). When that JSON is present, every token derives
// from it -- generated_at verbatim, summary from its summary/components
// objects, and one checks_rows entry per component check plus one per
// machine service -- so the HTML cannot disagree with the JSON it renders.
// When the JSON is absent, deterministic "configured" rows come from
// kit.config.yaml instead. Legacy checks[]/array shapes keep working.
function doctorValues(machines, outDir, generatedAt) {
  const doctorJsonPath = join(outDir, "doctor-report.json");
  let checks = null;
  let summary = null;
  let overall = null;
  let pageGeneratedAt = generatedAt;

  if (existsSync(doctorJsonPath)) {
    let doc;
    try {
      doc = JSON.parse(readFileSync(doctorJsonPath, "utf8"));
    } catch (err) {
      fail(`cannot parse ${doctorJsonPath}: ${err.message}`);
    }
    const isE51 = !Array.isArray(doc) && doc && typeof doc === "object"
      && Array.isArray(doc.machines) && doc.components && typeof doc.components === "object"
      && doc.summary && typeof doc.summary === "object";
    if (isE51) {
      if (typeof doc.generated_at !== "string" || !doc.generated_at) {
        fail(`${doctorJsonPath}: doctor-report.json (schema_version 1) has no generated_at string`);
      }
      pageGeneratedAt = doc.generated_at;
      const compErrors = Array.isArray(doc.components.errors) ? doc.components.errors.map(String) : [];
      const usedErrors = new Set();
      const errorsFor = (needle) => compErrors.filter((e) => {
        if (!e.includes(needle) || usedErrors.has(e)) return false;
        usedErrors.add(e);
        return true;
      }).join("; ");
      checks = [];
      for (const key of ["paths_env", "upstreams_conf", "gateway_core"]) {
        if (!(key in doc.components)) fail(`${doctorJsonPath}: components.${key} is missing (reference/doctor-report-format.md)`);
        const needle = key === "paths_env" ? "paths.env" : key === "upstreams_conf" ? "upstreams.conf" : "gateway";
        checks.push({
          component: key, machine: "", check: "component",
          status: String(doc.components[key]), detail: errorsFor(needle),
        });
      }
      for (const e of compErrors.filter((x) => !usedErrors.has(x))) {
        checks.push({ component: "components", machine: "", check: "error", status: "error", detail: e });
      }
      for (const machine of doc.machines) {
        const services = Array.isArray(machine.services) ? machine.services : [];
        if (services.length === 0) {
          checks.push({
            component: "doctor", machine: String(machine.name ?? ""), check: "machine",
            status: String(machine.status ?? "unknown"), detail: String(machine.error ?? ""),
          });
        }
        for (const svc of services) {
          const detail = svc.error
            ? String(svc.error)
            : [svc.source ? `via ${svc.source}` : "", svc.path ?? ""].filter(Boolean).join(" ");
          checks.push({
            component: "doctor", machine: String(machine.name ?? ""), check: String(svc.name ?? ""),
            status: String(svc.status ?? "unknown"), detail,
          });
        }
      }
      const s = doc.summary;
      summary = `${s.machines} machines: ${s.ok} ok, ${s.error} error, ${s.disabled} disabled; `
        + `components: paths_env=${doc.components.paths_env}, upstreams_conf=${doc.components.upstreams_conf}, `
        + `gateway_core=${doc.components.gateway_core}.`;
      const compStatuses = ["paths_env", "upstreams_conf", "gateway_core"].map((k) => String(doc.components[k]));
      overall = compStatuses.includes("error") || checks.some((c) => statusClassOf(c.status) === "error")
        ? "error"
        : compStatuses.includes("missing") || checks.some((c) => statusClassOf(c.status) === "warning")
          ? "warning" : "ok";
    } else if (Array.isArray(doc)) {
      checks = doc;
    } else if (Array.isArray(doc.checks)) {
      checks = doc.checks;
      summary = typeof doc.summary === "string" ? doc.summary : null;
      overall = doc.overall_status ?? doc.overall ?? doc.status ?? null;
    } else if (Array.isArray(doc.machines)) {
      checks = doc.machines.map((entry) => ({
        component: entry.component ?? "doctor",
        machine: entry.name ?? entry.machine ?? "",
        check: entry.check ?? "machine",
        status: entry.status ?? "unknown",
        detail: entry.detail ?? entry.error ?? "",
      }));
      summary = typeof doc.summary === "string" ? doc.summary : null;
      overall = doc.overall_status ?? doc.overall ?? doc.status ?? null;
    } else {
      fail(`${doctorJsonPath} has no recognized shape (expected an array, or an object with checks[] or machines[])`);
    }
  }

  let rows;
  if (checks) {
    rows = checks.map((entry) => [
      entry.component ?? "",
      entry.machine ?? "",
      entry.check ?? entry.name ?? "",
      entry.status ?? "",
      entry.detail ?? entry.error ?? "",
    ]);
    if (overall === null || overall === undefined || overall === "") {
      const classes = checks.map((entry) => statusClassOf(entry.status));
      overall = classes.includes("error") ? "error" : classes.includes("warning") ? "warning" : "ok";
    }
    if (!summary) {
      summary = `${checks.length} checks: ${checks.filter((c) => statusClassOf(c.status) === "ok").length} ok, ` +
        `${checks.filter((c) => statusClassOf(c.status) === "warning").length} warning, ` +
        `${checks.filter((c) => statusClassOf(c.status) === "error").length} error.`;
    }
  } else {
    rows = [];
    for (const machine of machines) {
      for (const service of machine.services) {
        const s = serviceStatus(service);
        rows.push(["gen-pages", machine.name, "configured", s.status, s.detail]);
      }
    }
    overall = rows.some((r) => r[3] !== "ok") ? "warning" : "ok";
    const machineCount = machines.length;
    const serviceCount = machines.reduce((n, m) => n + m.services.length, 0);
    summary = `${machineCount} machines, ${serviceCount} services configured; ` +
      "live doctor checks are written separately to dist/doctor-report.json.";
  }

  return {
    title: "Doctor report",
    generated_at: pageGeneratedAt,
    overall_status: String(overall),
    overall_status_class: statusClassOf(overall),
    summary,
    checks_rows: tableRows(rows),
  };
}

function renderTemplate(templatePath, values) {
  const template = readFileSync(templatePath, "utf8");
  const missing = new Set();
  for (const match of template.matchAll(/\{\{([a-z_]+)\}\}/g)) {
    if (!(match[1] in values)) missing.add(match[1]);
  }
  if (missing.size > 0) {
    fail(`${templatePath}: no value supplied for token(s) ${[...missing].sort().join(", ")} (generator bug; see templates/README.md)`);
  }
  let rendered = template.replace(/\{\{([a-z_]+)\}\}/g, (_whole, token) => {
    const value = String(values[token]);
    return token.endsWith("_rows") ? value : escapeHtml(value);
  });
  if (rendered.includes("{{")) {
    fail(`${templatePath}: unresolved placeholder remains after substitution`);
  }
  rendered = rendered.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (!rendered.endsWith("\n")) rendered += "\n";
  return rendered;
}

function writeAtomic(outDir, fileName, content) {
  const target = join(outDir, fileName);
  const tmpPath = join(outDir, `.${fileName}.tmp.${process.pid}`);
  try {
    writeFileSync(tmpPath, content, "utf8");
    renameSync(tmpPath, target);
  } catch (err) {
    fail(`cannot write ${fileName} in output directory: ${err.message}`);
  }
}

// --- CLI ---------------------------------------------------------------------
const scriptDir = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
let configArg = null;
let outDirArg = null;
let templatesDirArg = null;
let generatedAtArg = null;

for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  const takeValue = (flag) => {
    if (i + 1 >= args.length) fail(`${flag} requires a value`);
    return args[++i];
  };
  if (arg === "--config") configArg = takeValue(arg);
  else if (arg === "--out-dir") outDirArg = takeValue(arg);
  else if (arg === "--templates-dir") templatesDirArg = takeValue(arg);
  else if (arg === "--generated-at") generatedAtArg = takeValue(arg);
  else if (arg === "-h" || arg === "--help") {
    console.log("Usage: node gen-pages.mjs [--config <path>] [--out-dir <path>] [--templates-dir <path>] [--generated-at <ISO-8601>]");
    process.exit(0);
  } else {
    fail(`unknown argument '${arg}' (usage: gen-pages.mjs [--config <path>] [--out-dir <path>] [--templates-dir <path>] [--generated-at <ISO-8601>])`);
  }
}

if (!configArg && process.env.KIT_CONFIG) configArg = process.env.KIT_CONFIG;
const configPath = resolve(configArg ?? join(scriptDir, "kit.config.yaml"));
if (!existsSync(configPath)) {
  fail(`config file not found: ${configPath} (pass --config <path> or set KIT_CONFIG)`);
}
const kitBase = dirname(configPath);
const templatesDir = resolve(templatesDirArg ?? join(kitBase, "templates"));

const config = parseConfig(readFileSync(configPath, "utf8"), configPath);

let outDir;
if (outDirArg) {
  outDir = resolve(outDirArg);
} else {
  validateRelativeDistDir(config.paths.dist_dir, configPath);
  outDir = resolve(kitBase, config.paths.dist_dir);
}

const indexTemplate = join(templatesDir, "index.html.tmpl");
const serviceTemplate = join(templatesDir, "service.html.tmpl");
const doctorTemplate = join(templatesDir, "doctor-report.html.tmpl");
for (const templatePath of [indexTemplate, serviceTemplate, doctorTemplate]) {
  if (!existsSync(templatePath)) {
    fail(`template not found: ${templatePath} (templates/*.html.tmpl is the single source of HTML, SW-E2.1)`);
  }
}

const inputFiles = [configPath, indexTemplate, serviceTemplate, doctorTemplate];
const doctorJsonPath = join(outDir, "doctor-report.json");
if (existsSync(doctorJsonPath)) inputFiles.push(doctorJsonPath);
const generatedAt = resolveGeneratedAt(generatedAtArg, inputFiles);

const services = [];
for (const machine of config.machines) {
  for (const service of machine.services) {
    const s = serviceStatus(service);
    services.push({
      machine: machine.name,
      service: service.name,
      routePath: `/${machine.name}/${service.name}/mcp`,
      enabled: service.enabled,
      ...s,
    });
  }
}
const overallStatus = services.some((s) => !s.enabled) ? "warning" : "ok";

const pages = new Map();
pages.set("index.html", renderTemplate(indexTemplate, {
  title: KIT_TITLE,
  generated_at: generatedAt,
  overall_status: overallStatus,
  overall_status_class: overallStatus,
  machines_count: String(config.machines.length),
  services_count: String(services.length),
  machines_rows: tableRows(services.map((s) => [s.machine, s.service, s.routePath, s.status])),
}));

for (const s of services) {
  pages.set(`${s.machine}-${s.service}.html`, renderTemplate(serviceTemplate, {
    title: KIT_TITLE,
    generated_at: generatedAt,
    machine_name: s.machine,
    service_name: s.service,
    route_path: s.routePath,
    status: s.status,
    status_class: s.statusClass,
    detail: s.detail,
  }));
}

pages.set("doctor-report.html", renderTemplate(doctorTemplate, doctorValues(config.machines, outDir, generatedAt)));

try {
  mkdirSync(outDir, { recursive: true });
} catch (err) {
  fail(`cannot create output directory: ${err.message}`);
}
for (const [fileName, content] of pages) {
  writeAtomic(outDir, fileName, content);
}

const written = [...pages.keys()].sort().join(", ");
console.log(`gen-pages: wrote ${pages.size} page(s) to ${outDir.split(sep).join("/")} (${written})`);
