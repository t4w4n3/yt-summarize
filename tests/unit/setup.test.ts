/**
 * Unit tests — scripts/setup.ts (one-time setup, phase 5).
 *
 * Category: unit — the setup orchestration with stubbed deps. The real
 * pnpm/GPG/Mullvad run stays manual (`mise run setup`).
 *
 * Why these exist: setup is the front door of a fresh checkout — a skipped
 * .env copy would leave compose without its defaults, a swallowed pnpm
 * failure would leave a half-installed tree, and the opposite mistake
 * (failing on the optional secrets/Mullvad steps) would block first-time
 * users who have no GPG key or Mullvad account yet.
 *
 * Run: pnpm run test:unit
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runSetup, type SetupDeps } from '../../scripts/setup.ts';

const CREATED = 'Created .env from .env.example (tune PORT / model settings there).';
const EXISTS = '.env already exists; leaving it untouched.';
const SECRETS_SKIPPED = '  (secrets sync skipped — GPG source absent, placeholders created)';
const MULLVAD_LATER = "  (configurable plus tard: 'mise run mullvad init' ou MULLVAD_ENABLED=false)";

interface Stub {
  deps: SetupDeps;
  calls: string[];
  out: string[];
  envExists: boolean;
  createEnvStatus: number;
  installStatus: number;
  playwrightStatus: number;
  secretsStatus: number;
  secretsExists: boolean;
  mullvadStatus: number;
}

function stubDeps(): Stub {
  const calls: string[] = [];
  const out: string[] = [];
  const holder = {
    envExists: false,
    createEnvStatus: 0,
    installStatus: 0,
    playwrightStatus: 0,
    secretsStatus: 0,
    secretsExists: true,
    mullvadStatus: 0,
  };
  const deps: SetupDeps = {
    envExists: () => {
      calls.push('envExists');
      return holder.envExists;
    },
    createEnvFile: () => {
      calls.push('createEnvFile');
      return holder.createEnvStatus;
    },
    installDeps: () => {
      calls.push('installDeps');
      return holder.installStatus;
    },
    installPlaywright: () => {
      calls.push('installPlaywright');
      return holder.playwrightStatus;
    },
    syncSecretsExists: () => {
      calls.push('syncSecretsExists');
      return holder.secretsExists;
    },
    runSyncSecrets: () => {
      calls.push('runSyncSecrets');
      return holder.secretsStatus;
    },
    initMullvad: () => {
      calls.push('initMullvad');
      return holder.mullvadStatus;
    },
    print: (line) => out.push(line),
  };
  return {
    deps,
    calls,
    out,
    get envExists() {
      return holder.envExists;
    },
    set envExists(value: boolean) {
      holder.envExists = value;
    },
    get createEnvStatus() {
      return holder.createEnvStatus;
    },
    set createEnvStatus(value: number) {
      holder.createEnvStatus = value;
    },
    get installStatus() {
      return holder.installStatus;
    },
    set installStatus(value: number) {
      holder.installStatus = value;
    },
    get playwrightStatus() {
      return holder.playwrightStatus;
    },
    set playwrightStatus(value: number) {
      holder.playwrightStatus = value;
    },
    get secretsStatus() {
      return holder.secretsStatus;
    },
    set secretsStatus(value: number) {
      holder.secretsStatus = value;
    },
    get secretsExists() {
      return holder.secretsExists;
    },
    set secretsExists(value: boolean) {
      holder.secretsExists = value;
    },
    get mullvadStatus() {
      return holder.mullvadStatus;
    },
    set mullvadStatus(value: number) {
      holder.mullvadStatus = value;
    },
  };
}

describe('setup — runSetup', () => {
  it('creates .env, installs deps + browser, syncs secrets, inits Mullvad and closes with the next steps', () => {
    const s = stubDeps();
    const status = runSetup(s.deps);
    assert.equal(status, 0, `exit must be 0, got ${status}`);
    assert.deepEqual(s.calls, [
      'envExists',
      'createEnvFile',
      'installDeps',
      'installPlaywright',
      'syncSecretsExists',
      'runSyncSecrets',
      'initMullvad',
    ]);
    assert.deepEqual(s.out, [
      CREATED,
      '',
      '',
      'Mullvad VPN (YouTube downloads) — paire de clés WireGuard:',
      '',
      'Setup complete.',
      '  Next: mise run up      # build and start the stack',
      '        mise run test    # run the hermetic e2e suite (no stack needed)',
    ]);
  });

  it('leaves an existing .env untouched (no copy)', () => {
    const s = stubDeps();
    s.envExists = true;
    const status = runSetup(s.deps);
    assert.equal(status, 0);
    assert.ok(!s.calls.includes('createEnvFile'), 'the example must not overwrite an existing .env');
    assert.equal(s.out[0], EXISTS);
  });

  it('aborts with the cp exit code when the .env copy fails (set -e)', () => {
    const s = stubDeps();
    s.createEnvStatus = 1;
    const status = runSetup(s.deps);
    assert.equal(status, 1, `a cp failure must stop setup, got ${status}`);
    assert.deepEqual(s.calls, ['envExists', 'createEnvFile'], 'nothing may run after a failed copy');
    assert.deepEqual(s.out, [], 'the Created message must not print after a failed copy');
  });

  it('aborts with the pnpm exit code when the install fails (set -e)', () => {
    const s = stubDeps();
    s.installStatus = 3;
    const status = runSetup(s.deps);
    assert.equal(status, 3, `the pnpm exit code must propagate, got ${status}`);
    assert.ok(!s.calls.includes('installPlaywright'), 'the browser install must not run after a failed install');
  });

  it('aborts with the playwright exit code when the browser install fails (set -e)', () => {
    const s = stubDeps();
    s.playwrightStatus = 2;
    const status = runSetup(s.deps);
    assert.equal(status, 2, `the playwright exit code must propagate, got ${status}`);
    assert.ok(!s.calls.includes('initMullvad'), 'Mullvad init must not run after a failed browser install');
  });

  it('reports a skipped secrets sync but continues when sync-secrets fails', () => {
    const s = stubDeps();
    s.secretsStatus = 1;
    const status = runSetup(s.deps);
    assert.equal(status, 0, `a secrets failure must not fail setup, got ${status}`);
    assert.ok(s.out.includes(SECRETS_SKIPPED), 'the skipped message must print');
    assert.ok(s.calls.includes('initMullvad'), 'Mullvad init must still run');
  });

  it('skips the secrets sync entirely when the script is absent', () => {
    const s = stubDeps();
    s.secretsExists = false;
    const status = runSetup(s.deps);
    assert.equal(status, 0);
    assert.ok(!s.calls.includes('runSyncSecrets'), 'sync-secrets must not run when absent');
    assert.ok(!s.out.includes(SECRETS_SKIPPED), 'no skipped message when the script is absent');
  });

  it('reports Mullvad as configurable later but succeeds when init fails', () => {
    const s = stubDeps();
    s.mullvadStatus = 1;
    const status = runSetup(s.deps);
    assert.equal(status, 0, `a Mullvad failure must not fail setup, got ${status}`);
    assert.ok(s.out.includes(MULLVAD_LATER), 'the later message must print');
    assert.ok(s.out.includes('Setup complete.'), 'setup must still complete');
  });
});
