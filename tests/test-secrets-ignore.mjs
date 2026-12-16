import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function git(args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' });
}

// Plain `git check-ignore` exits 0 only when the path is actually ignored.
// (`-v` also lists negated matches, so it is used only to inspect the rule.)
function checkIgnore(target) {
  try {
    return { ignored: true, output: git(['check-ignore', '--no-index', '--', target]) };
  } catch (err) {
    if (err.status === 1) return { ignored: false, output: '' };
    throw err;
  }
}

test('real secret files under secrets/ are git-ignored (I6)', () => {
  for (const target of ['secrets/api-key', 'secrets/api-key.txt', 'secrets/nested/key']) {
    const { ignored, output } = checkIgnore(target);
    assert.equal(ignored, true, `${target} must be ignored: ${output}`);
  }
  const detail = git(['check-ignore', '-v', '--no-index', '--', 'secrets/api-key']);
  assert.match(detail, /^[^\t]*secrets\/\*\t[^\t]*secrets\/api-key$/m);
});

test('example templates under secrets/ are not ignored', () => {
  for (const target of ['secrets/api-key.example', 'secrets/api-key.tmpl']) {
    assert.equal(checkIgnore(target).ignored, false, `${target} must not be ignored`);
  }
});

test('only *.example/*.tmpl may be tracked under secrets/', () => {
  const tracked = git(['ls-files', '--', 'secrets/']).split(/\r?\n/).filter(Boolean);
  for (const file of tracked) {
    assert.match(file, /^secrets\/[^/]+\.(example|tmpl)$/, `unexpected tracked secret file: ${file}`);
  }
});

test('api-key.example exists and holds a placeholder only', () => {
  const example = path.join(root, 'secrets', 'api-key.example');
  assert.equal(existsSync(example), true);
  const body = readFileSync(example, 'utf8');
  assert.match(body, /REPLACE_WITH_REAL_API_KEY/);
  assert.doesNotMatch(body, /[A-Za-z]:\\|(?:\d{1,3}\.){3}\d{1,3}/);
});
