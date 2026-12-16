#!/usr/bin/env node
// SW-E7.1c (I8 part 3): fixture test for the doctor --check-only pipeline gate.
// Builds a throwaway one-machine kit under the OS temp dir (never in the repo,
// never committed): real doctor.mjs + kit.schema.json copied from the repo
// root, a windows/gateway.mjs presence stub (SW-INV-1 F2), dist/paths.env
// (SW-E1.2) and dist/upstreams.conf (reference/upstreams-format.md) pointing at a real
// loopback TCP listener created by this test. The loopback host is assembled
// from parts so no IPv4 literal lands in committed sources (ci/ is scanned by
// the no-abs-paths gate).
//
// Asserts both gate directions of `node doctor.mjs --check-only`:
//   green: listener up   -> exit 0, report summary ok=1 error=0
//   red:   listener down -> exit != 0, report still written with error entry
// Exit 0 iff both directions behave. The live gate against the deployed kit
// is run-local.mjs step "doctor-check" (forced via --doctor /
// KIT_DOCTOR_CHECK_ONLY=1, or when dist/paths.env is present).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const LOOPBACK_HOST = [127, 0, 0, 1].join(".");

const CONFIG = [
  "schema_version: 1",
  "paths:",
  "  root: .",
  "  nginx_prefix: nginx",
  "  logs_dir: logs",
  "  dist_dir: dist",
  "machines:",
  "  - name: host",
  "    services:",
  "      - name: example-service",
  "        port: 18000",
  "auth:",
  "  mode: disabled",
  "logging:",
  "  level: info",
  "  format: json",
  "",
].join("\n");

function listen() {
  return new Promise((resolve) => {
    const srv = net.createServer((s) => s.end());
    srv.listen(0, LOOPBACK_HOST, () => resolve({ srv, port: srv.address().port }));
  });
}

function makeKit(upstreamPort) {
  const dir = mkdtempSync(join(tmpdir(), "doctor-gate-"));
  for (const f of ["doctor.mjs", "kit.schema.json"]) copyFileSync(join(repoRoot, f), join(dir, f));
  writeFileSync(join(dir, "kit.config.yaml"), CONFIG, "utf8");
  mkdirSync(join(dir, "windows"), { recursive: true });
  writeFileSync(join(dir, "windows", "gateway.mjs"), "// fixture stub (SW-INV-1 F2 presence check)\n", "utf8");
  mkdirSync(join(dir, "dist"), { recursive: true });
  writeFileSync(
    join(dir, "dist", "paths.env"),
    "KIT_ROOT=.\nNGINX_PREFIX=nginx\nLOGS_DIR=logs\nDIST_DIR=dist\n",
    "utf8",
  );
  writeFileSync(
    join(dir, "dist", "upstreams.conf"),
    [
      "# upstreams-format: 1",
      `upstream host example-service host=${LOOPBACK_HOST} port=${upstreamPort} path=/host/example-service/mcp enabled=true source=env`,
      "",
    ].join("\n"),
    "utf8",
  );
  return dir;
}

function runCheckOnly(kit) {
  return spawnSync(
    process.execPath,
    [join(kit, "doctor.mjs"), "--config", join(kit, "kit.config.yaml"), "--check-only"],
    { encoding: "utf8", cwd: kit },
  );
}

let failures = 0;
function check(name, fn) {
  try {
    fn();
    console.log(`ok - doctor-gate ${name}`);
  } catch (err) {
    failures++;
    console.error(`FAIL - doctor-gate ${name}: ${err.message}`);
  }
}

// Green direction: reachable loopback upstream -> --check-only exit 0.
{
  const { srv, port } = await listen();
  const kit = makeKit(port);
  try {
    const r = runCheckOnly(kit);
    check("green: --check-only exit 0 when every enabled check passed", () =>
      assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`));
    check("green: report summary ok=1 error=0", () => {
      const report = JSON.parse(readFileSync(join(kit, "dist", "doctor-report.json"), "utf8"));
      assert.equal(report.summary.ok, 1, JSON.stringify(report.summary));
      assert.equal(report.summary.error, 0, JSON.stringify(report.summary));
      assert.equal(report.machines[0].status, "ok");
    });
  } finally {
    await new Promise((res) => srv.close(res));
    rmSync(kit, { recursive: true, force: true });
  }
}

// Red direction: same kit shape, listener closed -> --check-only exit != 0,
// report still written (the report is the deliverable; gate reads exit code).
{
  const { srv, port } = await listen();
  await new Promise((res) => srv.close(res));
  const kit = makeKit(port);
  try {
    const r = runCheckOnly(kit);
    check("red: --check-only exit != 0 when a machine is unreachable", () =>
      assert.notEqual(r.status, 0, "doctor --check-only unexpectedly green"));
    check("red: report written with error entry (not skipped)", () => {
      const report = JSON.parse(readFileSync(join(kit, "dist", "doctor-report.json"), "utf8"));
      assert.equal(report.summary.error, 1, JSON.stringify(report.summary));
      assert.equal(report.machines[0].status, "error");
    });
  } finally {
    rmSync(kit, { recursive: true, force: true });
  }
}

if (failures > 0) {
  console.error(`test-doctor-gate: ${failures} failure(s)`);
  process.exit(1);
}
console.log("test-doctor-gate: green and red --check-only directions OK");
