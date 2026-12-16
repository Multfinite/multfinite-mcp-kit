#!/usr/bin/env node
// no-abs-paths gate (SW-E7.1a, SEMANTIC-MAP I8).
// Fails (exit 1) when a scanned file contains an absolute path or an IPv4
// literal. Committed kit files must use relative paths and hostnames only;
// real values come from kit.config.yaml via resolve-env (KIT_* env vars).
//
// Usage: node ci/no-abs-paths.mjs [root ...]
//   Default roots come from ci/gates.json (no_abs_paths.scan_roots).
//   Allowlist patterns (gates.json) are matched against the path relative
//   to each scan root and against the cwd-relative path; matching files are
//   skipped. Always skipped: .git/, node_modules/, dist/, secrets/ (never
//   read), binary files (NUL byte in content).
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const repoRoot = join(here, "..");
const gates = JSON.parse(readFileSync(join(here, "gates.json"), "utf8"));
const cfg = gates.no_abs_paths;

// Patterns are assembled so this source file itself contains no literal
// absolute path / IPv4 address and passes its own scan.
const unixPrefixes = ["home", "etc", "usr", "var", "opt", "mnt", "root", "srv", "Users"];
const PATTERNS = [
  // Drive letter must start a token (quote/space/= etc. before it), so
  // "http://" and regex text like "(?![A-Za-z]:)" do not match.
  { name: "windows-drive", re: /(^|[\s"'`=:([])[A-Za-z]:[\\/]/ },
  // UNC: double backslash not preceded by a backslash (escaped regex text
  // in JSON/JS sources), followed by a host name and a path separator.
  // Built from char codes so this file holds no double-backslash literal.
  {
    name: "unc-path",
    re: new RegExp(
      "(?<![A-Za-z0-9" + String.fromCharCode(92, 92) + "])" +
        String.fromCharCode(92, 92, 92, 92) +
        "[A-Za-z0-9_-]+[" + String.fromCharCode(92) + "/]"
    ),
  },
  { name: "unix-abs", re: new RegExp("(^|[\\s\"'`=:(\\[])\\/(?:" + unixPrefixes.join("|") + ")\\/") },
  { name: "ipv4", re: /\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/ },
];
const SKIP_DIRS = new Set([".git", "node_modules", "dist", "secrets"]);

function globToRegExp(glob) {
  const esc = glob.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*");
  return new RegExp("^" + esc + "$");
}
const allowRes = cfg.allowlist.map(globToRegExp);

function relPosix(p) {
  return relative(repoRoot, p).split(sep).join("/");
}
function isAllowlisted(absPath, root) {
  const relToRoot = relative(root, absPath).split(sep).join("/");
  const relToRepo = relPosix(absPath);
  return allowRes.some((re) => re.test(relToRoot) || re.test(relToRepo));
}

function* walk(absPath, root) {
  if (isAllowlisted(absPath, root)) return;
  const st = statSync(absPath);
  if (st.isDirectory()) {
    if (SKIP_DIRS.has(absPath.split(sep).pop())) return;
    for (const name of readdirSync(absPath)) yield* walk(join(absPath, name), root);
  } else {
    yield absPath;
  }
}

const roots = process.argv.slice(2).map((a) => (isAbsolute(a) ? a : join(repoRoot, a)));
const scanRoots = roots.length ? roots : cfg.scan_roots.map((r) => join(repoRoot, r));
let violations = 0;
let scanned = 0;

for (const root of scanRoots) {
  if (!existsSync(root)) {
    console.log(`SKIP missing root: ${relPosix(root)}`);
    continue;
  }
  for (const file of walk(root, root)) {
    const buf = readFileSync(file);
    if (buf.includes(0)) continue; // binary
    scanned++;
    const lines = buf.toString("utf8").split(/\r?\n/);
    lines.forEach((line, i) => {
      for (const p of PATTERNS) {
        if (p.re.test(line)) {
          violations++;
          console.log(`FAIL ${relPosix(file)}:${i + 1} [${p.name}] ${line.trim().slice(0, 120)}`);
        }
      }
    });
  }
}
console.log(`no-abs-paths: scanned ${scanned} files, ${violations} violations`);
process.exit(violations ? 1 : 0);
