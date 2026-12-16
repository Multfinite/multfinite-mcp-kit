#!/usr/bin/env node
// SW-E7.1b (I8 part 2): gen-pages reproducibility pipeline gate.
// Builds a throwaway kit copy (real gen-pages.mjs + templates/ +
// kit.config.yaml from the repo root, SW-E1.1/SW-E2.1/SW-E2.2) in a temp
// dir under the repo root (same placement rationale as
// tests/test-gen-pages.mjs: WSL bash may not see other drives' temp dirs),
// runs the generator twice across a >1s wall-clock gap, and asserts the
// second run leaves every generated page byte-identical (empty diff).
// generated_at must derive from inputs/SOURCE_DATE_EPOCH, never the clock
// (gen-pages.mjs header, SW-E2.2 acceptance: repro diff empty).
// Exit 0 iff the first run succeeds, produces pages, and the repro diff
// is empty. The gate fails (exit != 0) on any differing file.
// MIGRATION-without-pending is NOT part of this S2 gate: per acceptance
// v4 it moves to SW-E7.FIN after T-MIG-W5-REG.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, cpSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(fileURLToPath(new URL(".", import.meta.url)), "..");

function makeKit() {
  const dir = mkdtempSync(join(repoRoot, ".gen-pages-repro-test-"));
  copyFileSync(join(repoRoot, "gen-pages.mjs"), join(dir, "gen-pages.mjs"));
  copyFileSync(join(repoRoot, "kit.config.yaml"), join(dir, "kit.config.yaml"));
  cpSync(join(repoRoot, "templates"), join(dir, "templates"), { recursive: true });
  return dir;
}

function runGen(kit) {
  return spawnSync(process.execPath, [join(kit, "gen-pages.mjs")], {
    encoding: "utf8",
    cwd: kit,
  });
}

function snapshot(distDir) {
  const out = {};
  for (const name of readdirSync(distDir).sort()) {
    if (!name.endsWith(".html")) continue;
    out[name] = createHash("sha256").update(readFileSync(join(distDir, name))).digest("hex");
  }
  return out;
}

const sleep1s = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1100);

const kit = makeKit();
try {
  const first = runGen(kit);
  assert.equal(first.status, 0, `first gen-pages run failed:\n${first.stdout}\n${first.stderr}`);
  const before = snapshot(join(kit, "dist"));
  assert.ok(Object.keys(before).length > 0, "gen-pages produced no .html pages");

  sleep1s(); // cross a wall-clock second: a now()-based stamp would differ
  const second = runGen(kit);
  assert.equal(second.status, 0, `second gen-pages run failed:\n${second.stdout}\n${second.stderr}`);
  const after = snapshot(join(kit, "dist"));
  assert.deepEqual(after, before, "gen-pages repro: second run changed generated pages (diff not empty)");
  console.log(`ok - gen-pages-repro: ${Object.keys(before).length} page(s) byte-identical across two runs (empty diff)`);
} catch (err) {
  console.error(`FAIL - gen-pages-repro: ${err.message}`);
  process.exitCode = 1;
} finally {
  rmSync(kit, { recursive: true, force: true });
}
