import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const templatesDir = path.join(root, 'templates');
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');

const expectedTemplates = ['doctor-report.html.tmpl', 'index.html.tmpl', 'service.html.tmpl'];

const SKIP_NAMES = new Set(['.git', 'node_modules', '__pycache__']);
// B-4: transient fixture kits created under the repo root by parallel
// tests (mkdtempSync prefixes .gen-pages-test-, .gen-pages-repro-test-,
// .kit-status-test-, .doctor-test-<label>-, .resolve-env-test-<label>-,
// .resolve-hosts-test-<label>-; see tests/test-*.mjs and
// ci/test-gen-pages-repro.mjs). They contain generated .html by design
// and may appear/disappear mid-walk during a parallel `node --test`.
const isTestTempDir = (name) => name.startsWith('.') && name.includes('-test-');
// B-4: mkdocs build output (mkdocs.yml docs_dir/site_dir; CI gate
// mkdocs-strict in ci/run-local.mjs). site/ and dist/site are git-ignored
// generated trees, not kit HTML pages, so they are out of scope here.
function isGeneratedOutputDir(dir, name) {
  if (name !== 'site') return false;
  const rel = path.relative(root, dir);
  return rel === '' || rel === 'dist';
}

function walk(dir) {
  const out = [];
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    if (err.code === 'ENOENT') return out; // temp dir removed by a parallel test
    throw err;
  }
  for (const entry of entries) {
    if (SKIP_NAMES.has(entry.name)) continue;
    if (entry.isDirectory() && (isTestTempDir(entry.name) || isGeneratedOutputDir(dir, entry.name))) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else out.push(path.relative(root, full));
  }
  return out;
}

test('templates/*.html.tmpl is the single source of HTML (I4, SW-E2.1)', () => {
  const files = walk(root);
  // No generated .html anywhere in the working tree (dist/ included),
  // except git-ignored generated output (site/, dist/site from mkdocs)
  // and transient parallel-test fixture kits (.*-test-*/), which walk()
  // skips by construction (B-4).
  assert.deepEqual(files.filter((f) => f.endsWith('.html')), [], 'no .html files may exist in the repo tree; HTML lives only in templates/*.html.tmpl');
  // The three templates exist and are exactly the *.html.tmpl set.
  const tmpls = fs.readdirSync(templatesDir).filter((f) => f.endsWith('.html.tmpl')).sort();
  assert.deepEqual(tmpls, expectedTemplates);
});

test('every template token is documented in templates/README.md contract', () => {
  const readme = read('templates/README.md');
  for (const name of expectedTemplates) {
    const body = read(`templates/${name}`);
    assert.match(body, /^<!doctype html>/i, `${name} must start with doctype`);
    assert.match(body, /<\/html>\s*$/, `${name} must close html`);
    const tokens = [...body.matchAll(/\{\{([a-z_]+)\}\}/g)].map((m) => m[1]);
    assert.ok(tokens.length > 0, `${name} has placeholders`);
    for (const token of new Set(tokens)) {
      assert.ok(readme.includes(`\`${token}\``), `${name}: token ${token} documented in templates/README.md`);
    }
  }
});

test('templates contain no absolute paths or IP addresses', () => {
  for (const name of expectedTemplates) {
    const body = read(`templates/${name}`);
    assert.doesNotMatch(body, /[a-zA-Z]:[\\\/]/, `${name}: windows absolute path`);
    assert.doesNotMatch(body, /(^|[\s"'(=])(\/|~\/)[^\s"']/, `${name}: absolute unix path`);
    assert.doesNotMatch(body, /\b(?:\d{1,3}\.){3}\d{1,3}\b/, `${name}: IP address`);
  }
});

test('generated dist/*.html is git-ignored and placeholder substitution smoke passes', () => {
  const gitignore = read('.gitignore');
  assert.match(gitignore, /^\/dist\/\*\.html$/m, '.gitignore must ignore /dist/*.html');

  const body = read('templates/index.html.tmpl');
  const values = {
    title: 'Kit', generated_at: '2026-01-01T00:00:00Z', overall_status: 'ok',
    overall_status_class: 'ok', machines_count: '3', services_count: '3',
    machines_rows: '<tr><td>host</td></tr>',
  };
  const rendered = body.replace(/\{\{([a-z_]+)\}\}/g, (m, k) => {
    assert.ok(k in values, `unexpected token ${k}`);
    return values[k];
  });
  assert.doesNotMatch(rendered, /\{\{/, 'no unresolved tokens after substitution');
  assert.match(rendered, /<title>Kit<\/title>/);
});
