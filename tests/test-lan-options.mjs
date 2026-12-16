// Legacy LAN/publication options were removed with the old stack.
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const stack = path.join(root, 'common', 'stack.mjs');
const run = (...args) => spawnSync(process.execPath, [stack, ...args], { encoding: 'utf8', timeout: 60000 });

test('removed legacy LAN options are rejected', () => {
  const result = run('start', '--dir', path.join(root, 'does-not-exist'), '--lan-ip', '192.168.100.10', '--allow-insecure-lan');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr + result.stdout, /Unknown argument|ERROR/);
});
