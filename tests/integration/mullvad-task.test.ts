/**
 * Integration tests for the Mullvad mise task (.mise/tasks/mullvad.ts).
 *
 * Drives the real task via `node .mise/tasks/mullvad.ts` against a
 * temporary HOME and fake `curl`/`podman` binaries placed first on PATH,
 * with a seeded relays cache, so no real Mullvad account, network or
 * podman daemon is involved. Only the hermetic modes are exercised here
 * (status, init -i, scan/dryrun with a fake podman, run argument checks);
 * the real tunnel modes stay manual (`mise run mullvad scan/dryrun`).
 *
 * Category: integration — real subprocess (node task), faked external tools.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { buildWgConf } from '../../scripts/mullvad.ts';

const ROOT = path.join(import.meta.dirname, '..', '..');

interface Fixture {
  home: string;
  bin: string;
  state: string;
  relaysCache: string;
}

let fixtureRoot: string | undefined;

afterEach(() => {
  if (fixtureRoot !== undefined) {
    try {
      fs.rmSync(fixtureRoot, { recursive: true, force: true });
    } catch {}
  }
  fixtureRoot = undefined;
});

function writeFakeBin(bin: string, name: string, body: string): void {
  fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
}

function makeFixture(): Fixture {
  fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mullvad-task-'));
  const home = path.join(fixtureRoot, 'home');
  const bin = path.join(fixtureRoot, 'bin');
  const state = path.join(fixtureRoot, 'state');
  fs.mkdirSync(path.join(home, '.local', 'mullvad-poc'), { recursive: true });
  fs.mkdirSync(bin, { recursive: true });
  fs.mkdirSync(state, { recursive: true });
  writeFakeBin(
    bin,
    'curl',
    [
      'echo "$@" >> "$FAKE_STATE/curl.log"',
      'for a in "$@"; do case "$a" in *ipify*) printf "203.0.113.7"; exit 0;; esac; done',
      'exit 0',
    ].join('\n'),
  );
  writeFakeBin(
    bin,
    'podman',
    [
      'echo "$@" >> "$FAKE_STATE/podman.log"',
      'if [ "$1" = "image" ]; then exit 0; fi',
      'if [ "$1" = "run" ]; then printf "203.0.113.9|200"; exit $FAKE_PODMAN_EXIT; fi',
      'exit 0',
    ].join('\n'),
  );
  const relaysCache = path.join(state, 'relays.json');
  fs.writeFileSync(
    relaysCache,
    JSON.stringify([
      {
        type: 'wireguard',
        active: true,
        hostname: 'fr-mrs-wg-001',
        ipv4_addr_in: '1.2.3.4',
        pubkey: 'RPUB',
      },
    ]),
  );
  return { home, bin, state, relaysCache };
}

function runTask(
  f: Fixture,
  args: string[],
  extraEnv: Record<string, string> = {},
): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync('node', [path.join(ROOT, '.mise', 'tasks', 'mullvad.ts'), ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 30_000,
    env: {
      ...process.env,
      HOME: f.home,
      PATH: `${f.bin}:${process.env.PATH ?? ''}`,
      FAKE_STATE: f.state,
      MULLVAD_RELAYS_CACHE: f.relaysCache,
      MULLVAD_DIR: '',
      STATE_DIR: '',
      MULLVAD_ACCOUNT: '',
      MULLVAD_ADDR: '',
      MISE_METRICS: '0',
      ...extraEnv,
    },
  });
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function podmanLog(f: Fixture): string {
  try {
    return fs.readFileSync(path.join(f.state, 'podman.log'), 'utf8');
  } catch {
    return '';
  }
}

function stateDir(f: Fixture): string {
  return path.join(f.home, '.local', 'mullvad-poc');
}

describe('mullvad task — status', () => {
  it('prints the environment, the exit IP and the modes', () => {
    const f = makeFixture();
    const run = runTask(f, ['status']);
    assert.equal(run.status, 0, `exit code must be 0, got ${run.status}; stderr: ${run.stderr}`);
    assert.ok(run.stdout.includes('MULLVAD_ACCOUNT: NON défini'), 'account must be reported as unset');
    assert.ok(run.stdout.includes('Config WireGuard: absente'), 'missing config must be reported');
    assert.ok(run.stdout.includes('Image projet: construite'), 'fake podman image exists must read as built');
    assert.ok(run.stdout.includes('Relais par défaut: fr-mrs-wg-001:51820'), 'default relay/port must be printed');
    assert.ok(run.stdout.includes('203.0.113.7'), 'exit IP from fake curl must be printed');
    assert.ok(run.stdout.includes('=== Modes ==='), 'modes section must be printed');
  });
});

describe('mullvad task — argument handling', () => {
  it('rejects an unknown mode', () => {
    const f = makeFixture();
    const run = runTask(f, ['bogus']);
    assert.equal(run.status, 1, `exit code must be 1, got ${run.status}`);
    assert.ok(
      run.stderr.includes('Mode inconnu: bogus (run|test|init|scan|dryrun|status)'),
      `stderr must name the mode, got: ${run.stderr}`,
    );
  });

  it('rejects run without a command', () => {
    const f = makeFixture();
    const run = runTask(f, ['run']);
    assert.equal(run.status, 1, `exit code must be 1, got ${run.status}`);
    assert.ok(
      run.stderr.includes('Usage: mise run mullvad run -- <commande...>'),
      `stderr must show usage, got: ${run.stderr}`,
    );
  });

  it('rejects a bad account before any keypair is created', () => {
    const f = makeFixture();
    const run = runTask(f, ['init'], { MULLVAD_ACCOUNT: '123' });
    assert.equal(run.status, 1, `exit code must be 1, got ${run.status}`);
    assert.ok(
      run.stderr.includes("MULLVAD_ACCOUNT doit être un nombre à 16 chiffres (reçu: '123')."),
      `stderr must show the account rule, got: ${run.stderr}`,
    );
    assert.equal(fs.existsSync(path.join(stateDir(f), 'privkey')), false, 'no keypair must be created');
  });
});

describe('mullvad task — init -i', () => {
  it('writes the exact wg0.conf (0600) for a given tunnel address', () => {
    const f = makeFixture();
    fs.writeFileSync(path.join(stateDir(f), 'privkey'), 'PRIV\n', { mode: 0o600 });
    fs.writeFileSync(path.join(stateDir(f), 'pubkey'), 'PUB\n', { mode: 0o600 });
    const run = runTask(f, ['init'], { MULLVAD_ADDR: '10.64.0.100/32' });
    assert.equal(run.status, 0, `exit code must be 0, got ${run.status}; stderr: ${run.stderr}`);
    const conf = path.join(stateDir(f), 'wg0.conf');
    assert.equal(
      fs.readFileSync(conf, 'utf8'),
      buildWgConf({
        privateKey: 'PRIV',
        address: '10.64.0.100/32',
        relayIp: '1.2.3.4',
        relayPubkey: 'RPUB',
        wgPort: '51820',
      }),
    );
    assert.equal(fs.statSync(conf).mode & 0o777, 0o600, 'wg0.conf mode must be 600');
    assert.ok(run.stdout.includes('Config écrite:'), 'stdout must confirm the written config');
  });
});

describe('mullvad task — scan / dryrun / run (fake podman)', () => {
  it('scan marks the reachable relay PASS and skips unknown ones', () => {
    const f = makeFixture();
    fs.writeFileSync(path.join(stateDir(f), 'privkey'), 'PRIV\n', { mode: 0o600 });
    const run = runTask(f, ['scan']);
    assert.equal(run.status, 0, `exit code must be 0, got ${run.status}; stderr: ${run.stderr}`);
    assert.ok(
      run.stdout.includes('fr-mrs-wg-001 | 203.0.113.9 | 200 | ✅ PASS'),
      `scan must PASS fr-mrs-wg-001, got:\n${run.stdout}`,
    );
    assert.ok(
      run.stdout.includes('fr-bod-wg-001 | (introuvable dans la liste)'),
      `scan must skip relays absent from the cache, got:\n${run.stdout}`,
    );
  });

  it('dryrun validates the plumbing with the fake podman', () => {
    const f = makeFixture();
    const run = runTask(f, ['dryrun']);
    assert.equal(run.status, 0, `exit code must be 0, got ${run.status}; stderr: ${run.stderr}`);
    assert.ok(run.stdout.includes('dryrun OK'), `stdout must confirm dryrun, got:\n${run.stdout}`);
    const log = podmanLog(f);
    assert.ok(
      log.includes('--cap-add NET_ADMIN') && log.includes('/dev/net/tun'),
      `podman must get NET_ADMIN + tun, got:\n${log}`,
    );
    // The vpn image ships node but no curl: the in-container probe must
    // be a node fetch, never a curl call (pre-existing bug: `curl: not found`).
    assert.ok(log.includes('node') && log.includes('fetch('), `the probe must use node fetch, got:\n${log}`);
    assert.ok(!log.includes('curl'), `the in-container script must not call curl, got:\n${log}`);
  });

  it('scan probes each relay with node fetch, never curl (the vpn image has no curl)', () => {
    const f = makeFixture();
    fs.writeFileSync(path.join(stateDir(f), 'privkey'), 'PRIV\n', { mode: 0o600 });
    const run = runTask(f, ['scan']);
    assert.equal(run.status, 0, `exit code must be 0, got ${run.status}; stderr: ${run.stderr}`);
    const log = podmanLog(f);
    assert.ok(log.includes('node') && log.includes('fetch('), `scan must probe with node fetch, got:\n${log}`);
    assert.ok(!log.includes('curl'), `the in-container scan script must not call curl, got:\n${log}`);
  });

  it('test probes the tunnel with node fetch, never curl or yt-dlp (neither is in the vpn image)', () => {
    const f = makeFixture();
    fs.writeFileSync(path.join(stateDir(f), 'wg0.conf'), '[Interface]\n', { mode: 0o600 });
    const run = runTask(f, ['test']);
    assert.equal(run.status, 0, `exit code must be 0, got ${run.status}; stderr: ${run.stderr}`);
    const log = podmanLog(f);
    assert.ok(log.includes('node') && log.includes('fetch('), `test must probe with node fetch, got:\n${log}`);
    assert.ok(!log.includes('curl'), `the in-container test script must not call curl, got:\n${log}`);
    assert.ok(!log.includes('yt-dlp'), `the in-container test script must not exec yt-dlp, got:\n${log}`);
  });

  it('run forwards the command into the VPN container and propagates its exit code', () => {
    const f = makeFixture();
    fs.writeFileSync(path.join(stateDir(f), 'wg0.conf'), '[Interface]\n', { mode: 0o600 });
    const run = runTask(f, ['run', '--', 'echo', 'hello'], { FAKE_PODMAN_EXIT: '7' });
    assert.equal(run.status, 7, `exit code must propagate podman (7), got ${run.status}; stderr: ${run.stderr}`);
    assert.ok(run.stdout.includes('>> Dans le container VPN Mullvad: echo hello'), 'stdout must echo the command');
    const log = podmanLog(f);
    assert.ok(
      log.includes('wg-quick up') && log.includes('echo') && log.includes('hello'),
      `podman args must carry the command, got:\n${log}`,
    );
    assert.ok(
      log.includes('--cap-add NET_ADMIN') && log.includes('/dev/net/tun') && log.includes('--dns 10.64.0.1'),
      `podman args must grant NET_ADMIN + tun + Mullvad DNS, got:\n${log}`,
    );
    assert.ok(log.includes('wg0.conf:ro'), `podman args must mount the config read-only, got:\n${log}`);
  });
});
