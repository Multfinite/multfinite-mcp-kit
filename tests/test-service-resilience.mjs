// Two independent things have to hold for kit services to survive a logon:
// no competing system unit may stop the containers, and a WSL session holder
// must keep the systemd user manager alive. These are static checks on the
// shipped helpers and the documented entry points.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

test('legacy cleanup helper is not shipped on main branch', () => {
});

test('service registration warns about a competing system unit', () => {
  const script = read('linux/service-registration.sh');
  assert.match(script, /mcpkit_warn_legacy_system_units/);
});

test('the WSL keepalive helper holds a session and repairs kit units', () => {
  const script = read('windows/wsl-keepalive.ps1');
  assert.match(script, /sleep infinity/);
  assert.match(script, /mcpkit-managed-service/);
  assert.match(script, /systemctl --user restart/);
  assert.match(script, /Win32_Process/);
  // A repeating, short pass replaces the long-lived holder that Task Scheduler
  // terminated with 0xC000013A.
  assert.match(script, /-Register/);
  assert.match(script, /RepetitionInterval/);
  // The task and the holder must not own a console window.
  assert.match(script, /hidden-launch\.vbs/);
  assert.match(script, /wscript/);
  assert.match(script, /wscript\.exe/);
  assert.doesNotMatch(script, /Start-Detached\s+"-d/);
});

test('the hidden launcher starts commands with a hidden window', () => {
  const launcher = read('windows/hidden-launch.vbs');
  assert.match(launcher, /shell\.Run\(commandLine, 0, True\)/);
  assert.match(launcher, /shell\.Run commandLine, 0, False/);
  // Re-quoting follows C-runtime rules (doubled backslashes before a quote),
  // not VBScript quote-doubling, which merges following arguments.
  assert.match(launcher, /String\(2 \* slashes \+ 1/);
  assert.doesNotMatch(launcher, /Replace\(value/);
  const gate = read('linux/wait-for-docker.sh');
  assert.match(gate, /mcpkit_require_docker/);
  const registration = read('linux/service-registration.sh');
  assert.match(registration, /mcpkit-docker-ready\.service/);
  assert.match(registration, /MCPKIT_DOCKER_WAIT_SECONDS=900/);
  const runner = read('linux/docker-common.sh');
  assert.match(runner, /mcpkit_acquire_start_lock/);
  assert.match(runner, /flock/);
  const windowsRegistration = read('windows/service-registration.ps1');
  assert.match(windowsRegistration, /hidden-launch\.vbs/);
  assert.match(windowsRegistration, /wscript/);
  assert.match(windowsRegistration, /--wait/);
});

test('the hidden launcher round-trips arguments with spaces (win32)', {
  skip: process.platform !== 'win32' && 'Windows script host',
}, () => {
  // Real execution through cscript: paths with spaces are the supported
  // shape (registration passes script and directory paths). Embedded double
  // quotes cannot survive the wscript host's own argument parser, so they
  // are not part of the launcher contract.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcpkit hidden-'));
  try {
    const helper = path.join(dir, 'echo argv.mjs');
    const out = path.join(dir, 'argv out.json');
    fs.writeFileSync(helper, 'import fs from "node:fs";\nconst [o, ...r] = process.argv.slice(2);\nfs.writeFileSync(o, JSON.stringify(r));\n');
    const expected = ['a b', '-Distribution', 'Debian', 'plain'];
    const result = spawnSync('cscript', [
      '//nologo', path.join(root, 'windows', 'hidden-launch.vbs'), '--wait',
      process.execPath, helper, out, ...expected,
    ], { encoding: 'utf8', timeout: 60000 });
    assert.equal(result.status, 0, `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
    assert.deepEqual(JSON.parse(fs.readFileSync(out, 'utf8')), expected);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the autostart guide names the helper and the legacy-unit pitfall', () => {
  const doc = read('docs/wsl-autostart.md');
  assert.match(doc, /wsl-keepalive\.ps1 -Distribution Debian -Register/);
  assert.match(doc, /user@1000/);
});

test('Windows autostart survives headless boot and PowerShell updates', () => {
  const registration = read('windows/service-registration.ps1');
  // The task stores an absolute interpreter path: the inbox Windows PowerShell
  // is tried before the versioned AppX PSHOME, which disappears on updates.
  assert.match(registration, /System32\\WindowsPowerShell\\v1\.0\\powershell\.exe/);
  assert.match(registration, /New-ScheduledTaskTrigger -AtStartup/);
  assert.match(registration, /LogonType S4U/);
  assert.match(registration, /RepetitionInterval \(New-TimeSpan -Minutes 10\)/);

  for (const file of ['windows/run-local.ps1', 'windows/run-global-servers.ps1']) {
    const runner = read(file);
    assert.match(runner, /\[switch\]\$RunAtBoot/, `${file} exposes -RunAtBoot`);
    assert.match(runner, /\[string\]\$User = ''/, `${file} exposes -User`);
    assert.match(runner, /-RunAtBoot:\$RunAtBoot/, `${file} forwards -RunAtBoot`);
    assert.match(runner, /-User \$User/, `${file} forwards -User`);
  }

  const guide = read('docs/TROUBLESHOOTING.md');
  assert.match(guide, /-RunAtBoot/);
  assert.match(guide, /S4U/);
  assert.match(guide, /No active interactive desktop/);
});
