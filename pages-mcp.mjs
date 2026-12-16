#!/usr/bin/env node
// SW-E2.4 (interface I5): pages-mcp -- MCP server for kit pages.
//
// Tools (exactly these, deterministic tools/list order):
//   regenerate_pages  run gen-pages (SW-E2.2) over templates/*.html.tmpl
//   get_status        run kit-status (SW-E2.3) and return its JSON payload
//   add_service       config-API only (config-api.mjs, SW-E1.4 contract)
//   remove_service    config-API only (config-api.mjs, SW-E1.4 contract)
// add_service/remove_service NEVER write kit.config.yaml directly: every
// config change goes through config-api.mjs (schema validation of the whole
// candidate, <config>.lock, atomic rename with rollback). regenerate_pages and
// get_status never write the config. No secrets are read; results contain no
// absolute paths or IP addresses (file basenames / JSON pointers only).
//
// Protocol (reference/mcp-spec-notes.md): TARGET is MCP spec 2025-11-25 over
// Streamable HTTP / stdio -- initialize FIRST, client replies
// notifications/initialized after InitializeResult, MCP-Protocol-Version
// header on subsequent HTTP requests, tools/list and tools/call as standard
// methods, Mcp-Session-Id issued at initialize over HTTP. Implemented methods:
// initialize, notifications/initialized, ping, tools/list, tools/call.
// Tool input-validation and config-API failures are Tool Execution Errors
// (isError), not protocol errors (SEP-1303, EXT-Q1 §4.1). Unknown methods
// (including server/discover) get JSON-RPC -32601: they are not part of the
// 2025-11-25 surface this server targets.
//
// KNOWN LIMITATION / upgrade candidate: the current MCP revision 2026-07-28
// REMOVES initialize in favour of server/discover plus per-request _meta
// version/capabilities, with no sessions, no GET/SSE resumability, and
// resultType on every result. That revision is deliberately NOT implemented
// here (only one wire semantics per server; do not mix eras). Supporting it
// is a separate upgrade task, candidate vehicle: official TS SDK v2
// (@modelcontextprotocol/server + client 2.5.0, implementing 2026-07-28) --
// the transport layer can then be swapped without touching config-api.mjs or
// the tool implementations. The SDK was not adopted for this task because the
// kit's deployable unit is plain files run by a bare node binary (every
// SW-E1/E2/E5 deliverable is stdlib-only, no package.json/node_modules in the
// kit; TS SDK v1.x would also be spec-acceptable per EXT-Q1 but adds the same
// dependency surface), and the SW-E2.4 acceptance smoke is initialize-based.
//
// Transports: stdio (default; newline-delimited JSON-RPC, logs to stderr) and
// Streamable HTTP (--serve; one POST endpoint; initialize over HTTP returns an
// Mcp-Session-Id response header, DELETE terminates a session, GET is refused
// with 405 since no SSE stream is offered, MCP-Protocol-Version is validated
// when present). Requires node >= 18, stdlib only.
//
// Usage: node pages-mcp.mjs [--config <path>] [--schema <path>]
//          [--serve [--host <name>] [--port <n>] [--path <route>]]
import { spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { addService, parseKitYaml, removeService } from "./config-api.mjs";

const SERVER_INFO = { name: "pages-mcp", version: "0.2.0" };
// Target wire semantics: MCP spec 2025-11-25 (see header limitation note).
const TARGET_VERSION = "2025-11-25";
const SUPPORTED_VERSIONS = [TARGET_VERSION, "2025-06-18", "2025-03-26", "2024-11-05"];
const CAPABILITIES = { tools: {} };

const TOOLS = [
  {
    name: "regenerate_pages",
    description: "Regenerate kit HTML pages from templates/*.html.tmpl via gen-pages (SW-E2.2). Does not modify kit.config.yaml.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {},
    },
  },
  {
    name: "get_status",
    description: "Return kit status computed from generated pages (kit-status, SW-E2.3): generator, pages and doctor report. Status is explicit (ok/warning/error), never a false ok.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {},
    },
  },
  {
    name: "add_service",
    description: "Add a service to a machine in kit.config.yaml through the config-API (SW-E1.4): full schema validation, locking, atomic write. Idempotent re-add of the identical service returns changed=false.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["machine", "service"],
      properties: {
        machine: { type: "string", description: "Machine slug, e.g. host" },
        service: {
          type: "object",
          additionalProperties: false,
          required: ["name"],
          properties: {
            name: { type: "string", description: "Service slug" },
            port: { type: "integer", minimum: 1, maximum: 65535 },
            enabled: { type: "boolean" },
          },
        },
        create_machine: { type: "boolean", default: false, description: "Create the machine with this single service when it does not exist" },
        lock_timeout_ms: { type: "integer", minimum: 0, description: "Config lock wait budget in ms (default 10000)" },
      },
    },
  },
  {
    name: "remove_service",
    description: "Remove a service from a machine in kit.config.yaml through the config-API (SW-E1.4). Removing the last service of a machine is refused (LAST_SERVICE).",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["machine", "service_name"],
      properties: {
        machine: { type: "string", description: "Machine slug, e.g. host" },
        service_name: { type: "string", description: "Service slug to remove" },
        lock_timeout_ms: { type: "integer", minimum: 0, description: "Config lock wait budget in ms (default 10000)" },
      },
    },
  },
];

// --- helpers -----------------------------------------------------------------
function sanitize(text, kitBase) {
  let out = String(text);
  if (kitBase) out = out.replaceAll(kitBase, ".").replaceAll(kitBase.replaceAll("\\", "/"), ".");
  return out;
}

function distDirOf(configPath) {
  const kitBase = dirname(configPath);
  try {
    const doc = parseKitYaml(readFileSync(configPath, "utf8"));
    const distDir = doc.paths?.dist_dir;
    if (typeof distDir === "string" && distDir && !distDir.startsWith("/") && !/^[A-Za-z]:/.test(distDir)) {
      const resolved = resolve(kitBase, distDir);
      if (resolved.startsWith(kitBase)) return resolved;
    }
  } catch { /* caller reports the config problem through the tool result */ }
  return join(kitBase, "dist");
}

function expectedPages(configPath) {
  try {
    const doc = parseKitYaml(readFileSync(configPath, "utf8"));
    const pages = ["index.html", "doctor-report.html"];
    for (const machine of doc.machines ?? []) {
      for (const service of machine.services ?? []) pages.push(`${machine.name}-${service.name}.html`);
    }
    return pages.sort();
  } catch {
    return [];
  }
}

function toolResult(structured, isError) {
  return {
    content: [{ type: "text", text: JSON.stringify(structured) }],
    structuredContent: structured,
    isError: Boolean(isError),
  };
}

function toolFailure(errors) {
  return toolResult({ ok: false, changed: false, errors }, true);
}

function runNodeScript(scriptPath, args, kitBase) {
  const res = spawnSync(process.execPath, [scriptPath, ...args], { encoding: "utf8" });
  return {
    status: res.status,
    stdout: sanitize(res.stdout || "", kitBase),
    stderr: sanitize(res.stderr || "", kitBase),
    error: res.error ? sanitize(res.error.message, kitBase) : null,
  };
}

// --- tool implementations ----------------------------------------------------
function callTool(name, args, ctx) {
  const input = args ?? {};
  if (typeof input !== "object" || Array.isArray(input)) {
    return toolFailure([{ code: "VALIDATION_FAILED", path: "", message: "tool arguments must be an object" }]);
  }
  switch (name) {
    case "regenerate_pages": {
      if (Object.keys(input).length > 0) {
        return toolFailure([{ code: "VALIDATION_FAILED", path: "", message: "regenerate_pages takes no arguments" }]);
      }
      const generatorPath = join(ctx.kitBase, "gen-pages.mjs");
      if (!existsSync(generatorPath)) {
        return toolFailure([{ code: "VALIDATION_FAILED", path: "", message: "generator unavailable: gen-pages.mjs not found (SW-E2.2)" }]);
      }
      const run = runNodeScript(generatorPath, ["--config", ctx.configPath], ctx.kitBase);
      const pages = expectedPages(ctx.configPath);
      if (run.status !== 0) {
        return toolResult({ ok: false, pages, error: (run.stderr || run.error || "gen-pages failed").trim() }, true);
      }
      return toolResult({ ok: true, changed: true, pages, pages_count: pages.length }, false);
    }
    case "get_status": {
      if (Object.keys(input).length > 0) {
        return toolFailure([{ code: "VALIDATION_FAILED", path: "", message: "get_status takes no arguments" }]);
      }
      const statusPath = join(ctx.kitBase, "kit-status.mjs");
      if (!existsSync(statusPath)) {
        return toolResult({ ok: false, status: "error", errors: ["kit-status unavailable: kit-status.mjs not found (SW-E2.3)"] }, true);
      }
      const outDir = distDirOf(ctx.configPath);
      const run = runNodeScript(statusPath, ["--config", ctx.configPath, "--out-dir", outDir], ctx.kitBase);
      const statusFile = join(outDir, "kit-status.json");
      let payload = null;
      try { payload = JSON.parse(readFileSync(statusFile, "utf8")); } catch { payload = null; }
      if (!payload) {
        return toolResult({ ok: false, status: "error", errors: [`kit-status produced no readable payload (${(run.stderr || run.error || "exit " + run.status).trim()})`] }, true);
      }
      return toolResult({ ok: payload.status !== "error", ...payload }, payload.status === "error");
    }
    case "add_service": {
      const result = addService({
        configPath: ctx.configPath,
        schemaPath: ctx.schemaPath,
        machine: input.machine,
        service: input.service,
        createMachine: input.create_machine === true,
        lockTimeoutMs: input.lock_timeout_ms,
      });
      return toolResult(result, !result.ok);
    }
    case "remove_service": {
      const result = removeService({
        configPath: ctx.configPath,
        schemaPath: ctx.schemaPath,
        machine: input.machine,
        serviceName: input.service_name,
        lockTimeoutMs: input.lock_timeout_ms,
      });
      return toolResult(result, !result.ok);
    }
    default:
      return null;
  }
}

// --- JSON-RPC dispatch (MCP 2025-11-25 semantics only) ----------------------
function handleMessage(msg, ctx) {
  if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
    return { error: { code: -32600, message: "invalid request: expected JSON-RPC 2.0 message with method" } };
  }
  const isNotification = msg.id === undefined;
  const method = msg.method;

  if (method === "initialize") {
    // Version negotiation (2025-11-25 lifecycle): echo the client's version
    // when supported, otherwise answer with our latest supported version.
    const requested = msg.params?.protocolVersion;
    const protocolVersion = SUPPORTED_VERSIONS.includes(requested) ? requested : TARGET_VERSION;
    return {
      result: {
        protocolVersion,
        capabilities: CAPABILITIES,
        serverInfo: SERVER_INFO,
      },
      session: true,
    };
  }
  if (method === "notifications/initialized" || method.startsWith("notifications/")) {
    return { notification: true };
  }
  // NOTE: server/discover is a 2026-07-28 method and is intentionally absent
  // here (falls through to -32601 below). See the limitation note in the header.
  if (method === "ping") {
    return { result: {} };
  }
  if (method === "tools/list") {
    return { result: { tools: TOOLS } };
  }
  if (method === "tools/call") {
    const toolName = msg.params?.name;
    if (typeof toolName !== "string" || !TOOLS.some((t) => t.name === toolName)) {
      return { error: { code: -32602, message: `unknown tool '${String(toolName)}'` } };
    }
    const result = callTool(toolName, msg.params?.arguments ?? {}, ctx);
    if (result === null) {
      return { error: { code: -32602, message: `unknown tool '${toolName}'` } };
    }
    return { result };
  }
  if (isNotification) return { notification: true };
  return { error: { code: -32601, message: `method not found: ${method}` } };
}

function respond(msg, outcome) {
  if (outcome.notification) return null;
  if (outcome.error) {
    return { jsonrpc: "2.0", id: msg?.id ?? null, error: outcome.error };
  }
  return { jsonrpc: "2.0", id: msg.id, result: outcome.result };
}

// --- CLI ---------------------------------------------------------------------
const scriptDir = dirname(fileURLToPath(import.meta.url));
const cliArgs = process.argv.slice(2);
const opts = { configArg: null, schemaArg: null, serve: false, host: "localhost", port: 0, path: "/mcp" };
function cliFail(message) {
  console.error(`pages-mcp: error: ${message}`);
  process.exit(1);
}
for (let i = 0; i < cliArgs.length; i++) {
  const arg = cliArgs[i];
  const takeValue = (flag) => {
    if (i + 1 >= cliArgs.length) cliFail(`${flag} requires a value`);
    return cliArgs[++i];
  };
  if (arg === "--config") opts.configArg = takeValue(arg);
  else if (arg === "--schema") opts.schemaArg = takeValue(arg);
  else if (arg === "--serve") opts.serve = true;
  else if (arg === "--host") opts.host = takeValue(arg);
  else if (arg === "--port") {
    const v = Number(takeValue(arg));
    if (!Number.isInteger(v) || v < 0 || v > 65535) cliFail("--port must be an integer in 0..65535");
    opts.port = v;
  } else if (arg === "--path") opts.path = takeValue(arg);
  else if (arg === "-h" || arg === "--help") {
    console.log("Usage: node pages-mcp.mjs [--config <path>] [--schema <path>] [--serve [--host <name>] [--port <n>] [--path /mcp]]");
    process.exit(0);
  } else cliFail(`unknown argument '${arg}' (usage: pages-mcp.mjs [--config <path>] [--serve])`);
}
if (!opts.configArg && process.env.KIT_CONFIG) opts.configArg = process.env.KIT_CONFIG;
const configPath = resolve(opts.configArg ?? join(scriptDir, "kit.config.yaml"));
if (!existsSync(configPath)) cliFail(`config file not found: ${basename(configPath)} (pass --config <path> or set KIT_CONFIG)`);
const kitBase = dirname(configPath);
const ctx = {
  configPath,
  schemaPath: resolve(opts.schemaArg ?? join(kitBase, "kit.schema.json")),
  kitBase,
};

if (!opts.serve) {
  let buffer = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    buffer += chunk;
    let idx;
    while ((idx = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (!line) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } })}\n`);
        continue;
      }
      const messages = Array.isArray(msg) ? msg : [msg];
      for (const m of messages) {
        let outcome;
        try {
          outcome = handleMessage(m, ctx);
        } catch (err) {
          outcome = { error: { code: -32603, message: `internal error: ${sanitize(err.message, kitBase)}` } };
        }
        const response = respond(m, outcome);
        if (response) process.stdout.write(`${JSON.stringify(response)}\n`);
      }
    }
  });
  console.error("pages-mcp: ready (stdio transport)");
} else {
  const server = createServer((req, res) => {
    const sendJson = (code, body, extraHeaders = {}) => {
      const text = `${JSON.stringify(body)}\n`;
      res.writeHead(code, { "Content-Type": "application/json", ...extraHeaders });
      res.end(text);
    };
    let pathname;
    try { pathname = new URL(req.url || "/", "http://localhost").pathname; }
    catch { sendJson(400, { jsonrpc: "2.0", id: null, error: { code: -32600, message: "bad request URL" } }); return; }
    if (pathname !== opts.path) {
      sendJson(404, { jsonrpc: "2.0", id: null, error: { code: -32600, message: `not found: ${pathname} (only POST ${opts.path} is served)` } });
      return;
    }
    if (req.method === "DELETE") {
      // 2025-11-25 session termination: the client may DELETE an initialized
      // session; this server is stateless beyond issuing the id, so the
      // termination is acknowledged with 204 and nothing else is required.
      res.writeHead(204);
      res.end();
      return;
    }
    if (req.method !== "POST") {
      // GET/SSE is optional in 2025-11-25; this server does not offer a
      // server-to-client SSE stream, so GET is refused with 405.
      sendJson(405, { jsonrpc: "2.0", id: null, error: { code: -32600, message: `method ${req.method} not allowed (use POST)` } }, { Allow: "POST, DELETE" });
      return;
    }
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", () => {
      let msg;
      try {
        msg = JSON.parse(body);
      } catch {
        sendJson(400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } });
        return;
      }
      const messages = Array.isArray(msg) ? msg : [msg];
      const headers = {};
      for (const [k, v] of Object.entries(req.headers)) headers[k.toLowerCase()] = v;
      // MCP-Protocol-Version (2025-11-25 Streamable HTTP): after initialize
      // the client sends this header on subsequent requests. A present but
      // unsupported value is rejected up front (MCP-Protocol-Version: 2026-07-28
      // belongs to the other, non-target revision -- see header note); a
      // missing header is accepted leniently for simple clients/smoke probes.
      const headerVersion = headers["mcp-protocol-version"];
      const isInitialize = messages.some((m) => m?.method === "initialize");
      if (!isInitialize && headerVersion !== undefined && !SUPPORTED_VERSIONS.includes(headerVersion)) {
        sendJson(400, {
          jsonrpc: "2.0", id: null,
          error: { code: -32600, message: `unsupported MCP-Protocol-Version '${headerVersion}' (supported: ${SUPPORTED_VERSIONS.join(", ")})` },
        });
        return;
      }
      const responses = [];
      let session = null;
      for (const m of messages) {
        let outcome;
        try {
          outcome = handleMessage(m, ctx);
        } catch (err) {
          outcome = { error: { code: -32603, message: `internal error: ${sanitize(err.message, kitBase)}` } };
        }
        if (outcome.session) session = randomBytes(16).toString("hex");
        const response = respond(m, outcome);
        if (response) responses.push(response);
      }
      const extra = session ? { "Mcp-Session-Id": session } : {};
      if (responses.length === 0) {
        res.writeHead(202, extra);
        res.end();
      } else if (responses.length === 1) {
        sendJson(200, responses[0], extra);
      } else {
        sendJson(200, responses, extra);
      }
    });
  });
  server.on("error", (err) => cliFail(`cannot listen on ${opts.host}: ${err.message}`));
  server.listen(opts.port, opts.host, () => {
    const actual = server.address()?.port ?? opts.port;
    console.log(`pages-mcp: listening port=${actual} path=${opts.path}`);
  });
}
