/**
 * Unit tests — scripts/boot-guard.ts (boot-time host-network guard installer)
 * and scripts/wait-host-network.sh (its polling wait script).
 *
 * Category: unit — install logic with stubbed filesystem/systemctl, and the
 * wait script against stubbed `ip`/`getent` binaries in PATH. The real
 * install stays manual (`mise run install-boot-guard`); the real reboot
 * ordering is proven by `mise run test-dns` after an actual reboot.
 *
 * Why these exist: a guard that writes to the wrong target, skips the
 * daemon-reload, or stops waiting for the default route/DNS would let pasta
 * spawn degraded at boot again — every bridge loses external egress and
 * downloads fail with network timeouts until pasta is restarted by hand.
 *
 * Run: pnpm run test:unit
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { type BootGuardDeps, runInstallBootGuard } from '../../scripts/boot-guard.ts';

const ROOT = '/repo';
const SCRIPT_SOURCE = '/repo/scripts/wait-host-network.sh';
const CONF_SOURCE = '/repo/scripts/wait-host-network.conf';
const SCRIPT_TARGET = '/home/test/.config/systemd/user/scripts/wait-host-network.sh';
const CONF_TARGET = '/home/test/.config/systemd/user/podman-restart.service.d/wait-host-network.conf';
const SCRIPT_CONTENT = 'SCRIPT-CONTENT\n';
const CONF_CONTENT = 'CONF-CONTENT\n';

interface FakeBootGuard {
  deps: BootGuardDeps;
  dirs: string[];
  writes: [string, string, number][];
  executable: string[];
  printed: string[];
  reloadCount: () => number;
}

function fakeBootGuard(options: { existing?: Record<string, string>; reloadStatus?: number } = {}): FakeBootGuard {
  const files = new Map<string, string>([
    [SCRIPT_SOURCE, SCRIPT_CONTENT],
    [CONF_SOURCE, CONF_CONTENT],
    ...Object.entries(options.existing ?? {}),
  ]);
  const dirs: string[] = [];
  const writes: [string, string, number][] = [];
  const executable: string[] = [];
  const printed: string[] = [];
  let reloads = 0;
  const deps: BootGuardDeps = {
    homeDir: () => '/home/test',
    ensureDir: (dir) => dirs.push(dir),
    readFile: (path) => files.get(path) ?? null,
    writeFile: (path, content, mode) => {
      writes.push([path, content, mode]);
      files.set(path, content);
    },
    makeExecutable: (path) => executable.push(path),
    reloadUserUnits: () => {
      reloads += 1;
      return options.reloadStatus ?? 0;
    },
    print: (line) => printed.push(line),
  };
  return { deps, dirs, writes, executable, printed, reloadCount: () => reloads };
}

describe('boot-guard — runInstallBootGuard', () => {
  it('installs both files, makes the script executable and reloads user units', () => {
    const fake = fakeBootGuard();
    const status = runInstallBootGuard(fake.deps, ROOT);
    assert.equal(status, 0, `fresh install must exit 0, got ${status}`);
    assert.deepEqual(
      fake.writes,
      [
        [SCRIPT_TARGET, SCRIPT_CONTENT, 0o755],
        [CONF_TARGET, CONF_CONTENT, 0o644],
      ],
      `fresh install must write both targets with their source contents, got: ${JSON.stringify(fake.writes)}`,
    );
    assert.deepEqual(
      fake.dirs,
      ['/home/test/.config/systemd/user/scripts', '/home/test/.config/systemd/user/podman-restart.service.d'],
      `install must create both target directories, got: ${JSON.stringify(fake.dirs)}`,
    );
    assert.deepEqual(
      fake.executable,
      [SCRIPT_TARGET],
      `the wait script must be made executable, got: ${JSON.stringify(fake.executable)}`,
    );
    assert.equal(fake.reloadCount(), 1, 'changed install must reload user units exactly once');
    assert.deepEqual(
      fake.printed,
      [`installed ${SCRIPT_TARGET}`, `installed ${CONF_TARGET}`],
      `each install must print its target, got: ${JSON.stringify(fake.printed)}`,
    );
  });

  it('is idempotent: identical targets are left unchanged and units are not reloaded', () => {
    const fake = fakeBootGuard({
      existing: { [SCRIPT_TARGET]: SCRIPT_CONTENT, [CONF_TARGET]: CONF_CONTENT },
    });
    const status = runInstallBootGuard(fake.deps, ROOT);
    assert.equal(status, 0, `idempotent re-run must exit 0, got ${status}`);
    assert.deepEqual(fake.writes, [], 'identical targets must not be rewritten');
    assert.deepEqual(
      fake.executable,
      [SCRIPT_TARGET],
      'the script must still be ensured executable on an unchanged install',
    );
    assert.equal(fake.reloadCount(), 0, 'unchanged install must not reload user units');
    assert.deepEqual(
      fake.printed,
      [`unchanged ${SCRIPT_TARGET}`, `unchanged ${CONF_TARGET}`],
      `each unchanged target must be reported, got: ${JSON.stringify(fake.printed)}`,
    );
  });

  it('rewrites only the drifted file and reloads', () => {
    const fake = fakeBootGuard({
      existing: { [SCRIPT_TARGET]: SCRIPT_CONTENT, [CONF_TARGET]: 'STALE\n' },
    });
    const status = runInstallBootGuard(fake.deps, ROOT);
    assert.equal(status, 0, `drift repair must exit 0, got ${status}`);
    assert.deepEqual(
      fake.writes,
      [[CONF_TARGET, CONF_CONTENT, 0o644]],
      `only the drifted drop-in must be rewritten, got: ${JSON.stringify(fake.writes)}`,
    );
    assert.equal(fake.reloadCount(), 1, 'a repaired file must trigger a daemon-reload');
  });

  it('exits 1 and writes nothing when a source file is missing', () => {
    const fake = fakeBootGuard();
    const deps: BootGuardDeps = {
      ...fake.deps,
      readFile: (path) => (path === CONF_SOURCE ? null : fake.deps.readFile(path)),
    };
    const status = runInstallBootGuard(deps, ROOT);
    assert.equal(status, 1, `a missing source must exit 1, got ${status}`);
    assert.deepEqual(fake.writes, [], 'nothing must be written when a source is missing');
    assert.equal(fake.reloadCount(), 0, 'user units must not be reloaded when a source is missing');
  });

  it('exits 1 when systemctl --user daemon-reload fails', () => {
    const fake = fakeBootGuard({ reloadStatus: 1 });
    const status = runInstallBootGuard(fake.deps, ROOT);
    assert.equal(status, 1, `a failed daemon-reload must exit 1, got ${status}`);
    assert.equal(fake.reloadCount(), 1, 'the reload must have been attempted exactly once');
  });
});

describe('boot-guard — versioned drop-in', () => {
  it('hooks podman-restart with the %h script path and a 300s start timeout', () => {
    const conf = fs.readFileSync(join(import.meta.dirname, '..', '..', 'scripts', 'wait-host-network.conf'), 'utf8');
    assert.ok(
      conf.includes('ExecStartPre=%h/.config/systemd/user/scripts/wait-host-network.sh'),
      'the drop-in must run the installed wait script via %h (portable across user names)',
    );
    assert.ok(
      conf.includes('TimeoutStartSec=300s'),
      'the drop-in must raise TimeoutStartSec to 300s so the wait is not killed at 90s',
    );
  });
});

const WAIT_SCRIPT = join(import.meta.dirname, '..', '..', 'scripts', 'wait-host-network.sh');

interface StubRun {
  status: number;
  stdout: string;
  stderr: string;
  elapsedMs: number;
}

function runWaitScript(ipBody: string, getentBody: string): { run: StubRun; tmp: string } {
  const tmp = fs.mkdtempSync(join(os.tmpdir(), 'boot-guard-test-'));
  const bin = join(tmp, 'bin');
  fs.mkdirSync(bin);
  for (const [name, body] of [
    ['ip', ipBody],
    ['getent', getentBody],
  ] as const) {
    const path = join(bin, name);
    fs.writeFileSync(path, body);
    fs.chmodSync(path, 0o755);
  }
  const start = Date.now();
  const result = spawnSync('/bin/sh', [WAIT_SCRIPT], {
    encoding: 'utf8',
    timeout: 20_000,
    env: {
      ...process.env,
      PATH: `${bin}:/usr/bin:/bin`,
      WAIT_HOST_NETWORK_TIMEOUT_SECS: '2',
      WAIT_HOST_NETWORK_POLL_SECS: '0.2',
    },
  });
  return {
    tmp,
    run: {
      status: result.status ?? -1,
      stdout: result.stdout ?? '',
      stderr: result.stderr ?? '',
      elapsedMs: Date.now() - start,
    },
  };
}

describe('boot-guard — wait-host-network.sh', () => {
  it('exits 0 immediately when route and DNS are already ready', () => {
    const { run, tmp } = runWaitScript(
      '#!/bin/sh\necho "default via 203.0.113.1 dev ens3 proto dhcp"\n',
      '#!/bin/sh\nexit 0\n',
    );
    try {
      assert.equal(run.status, 0, `ready network must exit 0, got ${run.status}: ${run.stderr}`);
      assert.ok(run.elapsedMs < 2_000, `ready network must not wait (elapsed=${run.elapsedMs}ms, expected < 2000ms)`);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('waits until the default route appears (4th ip poll)', () => {
    const tmp = fs.mkdtempSync(join(os.tmpdir(), 'boot-guard-test-'));
    const counter = join(tmp, 'ipcount');
    const ipBody = [
      '#!/bin/sh',
      `n=$(cat "${counter}" 2>/dev/null || echo 0)`,
      'n=$((n+1))',
      `echo "$n" > "${counter}"`,
      'if [ "$n" -lt 4 ]; then exit 1; fi',
      'echo "default via 203.0.113.1 dev ens3 proto dhcp"',
      '',
    ].join('\n');
    const made = runWaitScript(ipBody, '#!/bin/sh\nexit 0\n');
    try {
      assert.equal(made.run.status, 0, `delayed route must end in exit 0, got ${made.run.status}`);
      const polls = Number(fs.readFileSync(counter, 'utf8').trim());
      assert.ok(polls >= 4, `the script must poll ip until the route appears (polls=${polls}, expected >= 4)`);
      assert.ok(
        made.run.elapsedMs >= 400,
        `the script must actually wait between polls (elapsed=${made.run.elapsedMs}ms, expected >= 400ms)`,
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
      fs.rmSync(made.tmp, { recursive: true, force: true });
    }
  });

  it('fails open at the timeout bound when DNS never resolves', () => {
    const { run, tmp } = runWaitScript(
      '#!/bin/sh\necho "default via 203.0.113.1 dev ens3 proto dhcp"\n',
      '#!/bin/sh\nexit 2\n',
    );
    try {
      assert.equal(run.status, 0, `DNS never ready must fail open with exit 0, got ${run.status}: ${run.stderr}`);
      assert.ok(
        run.elapsedMs >= 900,
        `the script must wait until its 2s bound (elapsed=${run.elapsedMs}ms, expected >= 900ms; the bound is in whole seconds, so it can fire ~1s early)`,
      );
      assert.ok(
        run.stderr.includes('timed out'),
        `a timeout warning must explain the fail-open (stderr=${JSON.stringify(run.stderr)})`,
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
