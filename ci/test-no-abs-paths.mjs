#!/usr/bin/env node
// Negative test for the no-abs-paths gate (SW-E7.1a acceptance v4).
// Fixtures are generated at runtime in a temp dir (never committed, so no
// literal absolute path / IPv4 address appears in this source):
//   1. file with an absolute path      -> checker must exit != 0
//   2. templates/*.tmpl (allowlisted)  -> checker must exit 0
//   3. clean relative file             -> checker must exit 0
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const checker = fileURLToPath(new URL("./no-abs-paths.mjs", import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), "kit-noabs-test-"));

// Bad values assembled dynamically: no literal abs path / IPv4 in source.
const badWin = "root: " + "C:" + "\\" + "kit" + "\\" + "secret.txt";
const badUnix = "path: " + "/" + "etc" + "/" + "passwd";
const badIp = "host: " + [192, 168, 0, 1].join(".");
const clean = "root: relative/path\nlog: logs/app.log";

function runOn(root) {
  return spawnSync(process.execPath, [checker, root], { encoding: "utf8" });
}
function check(name, files, expectFail) {
  const dir = join(tmp, name.replace(/[^a-z0-9-]/gi, "_"));
  mkdirSync(dir, { recursive: true });
  for (const [rel, content] of Object.entries(files)) {
    const p = join(dir, rel);
    mkdirSync(join(p, ".."), { recursive: true });
    writeFileSync(p, content);
  }
  // The checker resolves roots against the repo root; pass the relative
  // path from the repo root when inside it, else run with the abs root via
  // a scan-root argument that the checker joins to repo root. To keep the
  // fixture outside the repo, temporarily scan via cwd-relative trick:
  // the checker accepts any root path; absolute roots are joined by
  // path.join(repoRoot, abs) which returns abs unchanged on POSIX/Win32
  // when the second segment is absolute.
  const res = runOn(dir);
  const pass = expectFail ? res.status !== 0 : res.status === 0;
  console.log(`${pass ? "PASS" : "FAIL"} negative:${name} exit=${res.status} expected=${expectFail ? "!=0" : "0"}`);
  if (!pass) console.log(res.stdout, res.stderr);
  return pass;
}

let ok = true;
try {
  ok = check("abs-paths-fail", { "bad.txt": [badWin, badUnix, badIp].join("\n") }, true) && ok;
  ok = check("allowlist-tmpl-passes", { "templates/page.html.tmpl": badWin }, false) && ok;
  ok = check("clean-passes", { "ok.txt": clean }, false) && ok;
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
console.log(ok ? "PASS no-abs-paths negative test" : "FAIL no-abs-paths negative test");
process.exit(ok ? 0 : 1);
