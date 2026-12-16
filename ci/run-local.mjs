#!/usr/bin/env node
// Local CI runner (SW-E7.1a, I8 part 1; SW-E7.1c doctor gate, I8 part 3;
// SW-E7.1b skeleton gates, I8 part 2):
// ajv-equivalent config validation, no-abs-paths (+ its negative test),
// shellcheck, pwsh-lint, doctor --check-only (+ its fixture gate test),
// gen-pages repro (+ fixture test), mkdocs build --strict on the skeleton.
// SW-E7.1b scope is S2 skeleton only (acceptance v4): the
// MIGRATION-without-pending gate is deliberately absent here and moves
// to SW-E7.FIN after T-MIG-W5-REG.
// Missing optional tools (shellcheck / PSScriptAnalyzer) are reported as
// SKIP locally; in GitHub Actions both are installed, so SKIP there means
// a real configuration error. The live doctor gate runs only against a
// deployed kit (dist/paths.env present) or when forced (--doctor /
// KIT_DOCTOR_CHECK_ONLY=1); otherwise explicit SKIP — a bare checkout has no
// reachable machines to probe, and SW-E7.2 host emulation is what forces
// the live check green/red there. Exit 0 iff no FAIL.
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const repoRoot = join(here, "..");
const gates = JSON.parse(readFileSync(join(here, "gates.json"), "utf8"));
const results = [];

function run(name, cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, { cwd: repoRoot, encoding: "utf8", ...opts });
  if (res.error && res.error.code === "ENOENT") {
    console.log(`SKIP ${name}: ${cmd} not on PATH`);
    results.push("SKIP");
    return;
  }
  process.stdout.write(res.stdout || "");
  process.stderr.write(res.stderr || "");
  const ok = res.status === 0;
  console.log(`${ok ? "PASS" : "FAIL"} ${name} exit=${res.status}`);
  results.push(ok ? "PASS" : "FAIL");
}

function which(cmd) {
  const probe = spawnSync(process.platform === "win32" ? "where" : "which", [cmd], { encoding: "utf8" });
  return probe.status === 0;
}
function findFiles(dir, exts) {
  const out = [];
  if (!existsSync(join(repoRoot, dir))) return out;
  for (const name of readdirSync(join(repoRoot, dir), { recursive: true })) {
    if (exts.some((e) => String(name).endsWith(e))) out.push(join(dir, String(name)));
  }
  return out;
}

// 1. Schema validation: ajv CLI if present, else python jsonschema gate.
if (which("ajv")) {
  for (const data of gates.ajv.data) run(`ajv:${data}`, "ajv", ["validate", "-s", gates.ajv.schema, "-d", data]);
} else {
  const py = which("python") ? "python" : "python3";
  const res = spawnSync(py, [join("ci", "validate-config.py")], { cwd: repoRoot, encoding: "utf8" });
  process.stdout.write(res.stdout || "");
  process.stderr.write(res.stderr || "");
  if (res.status === 2) {
    console.log("SKIP ajv-equivalent: python deps missing (install: pip install pyyaml jsonschema)");
    results.push("SKIP");
  } else {
    const ok = res.status === 0;
    console.log(`${ok ? "PASS" : "FAIL"} ajv-equivalent (jsonschema) exit=${res.status}`);
    results.push(ok ? "PASS" : "FAIL");
  }
}

// 2. no-abs-paths + negative test.
run("no-abs-paths", "node", [join("ci", "no-abs-paths.mjs")]);
run("no-abs-paths-negative-test", "node", [join("ci", "test-no-abs-paths.mjs")]);

// 3. shellcheck over configured paths.
const shFiles = gates.shellcheck.paths.flatMap((p) => findFiles(p, [".sh"]));
if (shFiles.length && which("shellcheck")) {
  run("shellcheck", "shellcheck", shFiles);
} else {
  console.log(`SKIP shellcheck: ${shFiles.length ? "shellcheck not on PATH" : "no .sh files in scope"}`);
  results.push("SKIP");
}

// 4. PSScriptAnalyzer over configured paths (pwsh + module required).
const psFiles = gates.pwsh_lint.paths.flatMap((p) => findFiles(p, [".ps1"]));
if (psFiles.length && which("pwsh")) {
  const script =
    "if (-not (Get-Module -ListAvailable PSScriptAnalyzer)) { exit 2 }; " +
    "$r = Invoke-ScriptAnalyzer -Path @(" +
    psFiles.map((f) => `'${f.replace(/'/g, "''")}'`).join(",") +
    ") -Recurse:$false; if ($r) { $r | Format-Table -AutoSize | Out-String | Write-Output; exit 1 }";
  const res = spawnSync("pwsh", ["-NoProfile", "-Command", script], { cwd: repoRoot, encoding: "utf8" });
  if (res.status === 2) {
    console.log("SKIP pwsh-lint: PSScriptAnalyzer module not installed");
    results.push("SKIP");
  } else {
    process.stdout.write(res.stdout || "");
    process.stderr.write(res.stderr || "");
    const ok = res.status === 0;
    console.log(`${ok ? "PASS" : "FAIL"} pwsh-lint exit=${res.status}`);
    results.push(ok ? "PASS" : "FAIL");
  }
} else {
  console.log("SKIP pwsh-lint: pwsh not on PATH or no .ps1 files in scope");
  results.push("SKIP");
}

// 5. doctor --check-only gate (SW-E7.1c, I8 part 3) + fixture gate test.
// Live gate: forced (--doctor CLI flag or force_env=1) or deployed kit
// (deployed_marker present, written by resolve-env SW-E1.2). Unforced on a
// bare checkout = explicit SKIP (nothing deployed to probe); the fixture
// test below always exercises both exit directions of --check-only.
const doctorCfg = gates.doctor || {};
const forceEnvVal = String(process.env[doctorCfg.force_env || "KIT_DOCTOR_CHECK_ONLY"] || "").toLowerCase();
const doctorForced = process.argv.includes("--doctor") || forceEnvVal === "1" || forceEnvVal === "true";
const doctorDeployed = existsSync(join(repoRoot, doctorCfg.deployed_marker || "dist/paths.env"));
if (doctorForced || doctorDeployed) {
  run("doctor-check", "node", [doctorCfg.script || "doctor.mjs", doctorCfg.flag || "--check-only"]);
} else {
  console.log(
    `SKIP doctor-check: kit not deployed (${doctorCfg.deployed_marker || "dist/paths.env"} absent); ` +
      `force with --doctor or ${doctorCfg.force_env || "KIT_DOCTOR_CHECK_ONLY"}=1`,
  );
  results.push("SKIP");
}
run("doctor-gate-test", "node", [join("ci", "test-doctor-gate.mjs")]);

// 6. gen-pages repro gate (SW-E7.1b, I8 part 2): two real generator runs on
// a fixture kit must leave every generated page byte-identical (empty diff).
run("gen-pages-repro", "node", [join("ci", "test-gen-pages-repro.mjs")]);

// 7. mkdocs --strict on the skeleton (SW-E7.1b, I8 part 2): mkdocs.yml is
// the wave-2 skeleton (T-DOCS-W2-SKEL). Tool resolution mirrors the ajv
// gate: mkdocs on PATH, else python -m mkdocs; neither = explicit SKIP
// locally (GitHub Actions installs mkdocs, so SKIP there is an error).
const mkdocsCfg = gates.mkdocs || {};
const mkdocsArgs = [...(mkdocsCfg.args || ["build", "--strict"]), "-f", mkdocsCfg.config || "mkdocs.yml"];
if (which("mkdocs")) {
  run("mkdocs-strict", "mkdocs", mkdocsArgs);
} else {
  const py = which("python") ? "python" : which("python3") ? "python3" : null;
  const probe = py ? spawnSync(py, ["-m", "mkdocs", "--version"], { cwd: repoRoot, encoding: "utf8" }) : null;
  if (probe && probe.status === 0) {
    run("mkdocs-strict", py, ["-m", "mkdocs", ...mkdocsArgs]);
  } else {
    console.log("SKIP mkdocs-strict: mkdocs not on PATH and python -m mkdocs unavailable (install: pip install mkdocs)");
    results.push("SKIP");
  }
}

const failed = results.filter((r) => r === "FAIL").length;
console.log(`SUMMARY pass=${results.filter((r) => r === "PASS").length} skip=${results.filter((r) => r === "SKIP").length} fail=${failed}`);
process.exit(failed ? 1 : 0);
