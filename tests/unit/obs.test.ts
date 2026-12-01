/**
 * Unit tests — scripts/obs.ts (obs stack orchestration, pure cores).
 *
 * ensureGrafanaSecret and runObs are driven with fake deps so the
 * secret-sync order, the tailscale best-effort rule and the prune plan
 * are pinned without podman or a running stack.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ensureGrafanaSecret, type ObsDeps, planPrune, resolveObsMode, runObs } from '../../scripts/obs.ts';

describe('obs — resolveObsMode', () => {
  it('defaults to status when no mode is given', () => {
    assert.equal(resolveObsMode(undefined), 'status');
    assert.equal(resolveObsMode(''), 'status');
  });

  it('accepts the known modes', () => {
    for (const mode of ['up', 'down', 'status', 'logs', 'prune'] as const) {
      assert.equal(resolveObsMode(mode), mode);
    }
  });

  it('rejects an unknown mode', () => {
    assert.throws(() => resolveObsMode('bogus'), /Unknown obs mode/);
  });
});

describe('obs — planPrune', () => {
  const entries = [
    { path: '/data/blocks/oldest', sizeBytes: 600, mtimeMs: 1000 },
    { path: '/data/blocks/middle', sizeBytes: 600, mtimeMs: 2000 },
    { path: '/data/blocks/newest', sizeBytes: 600, mtimeMs: 3000 },
  ];

  it('deletes nothing when the total is under the cap', () => {
    assert.deepEqual(planPrune(entries, 2000), [], '1800 bytes under a 2000 cap must prune nothing');
  });

  it('deletes oldest blocks first until under the cap', () => {
    assert.deepEqual(planPrune(entries, 1000), ['/data/blocks/oldest', '/data/blocks/middle']);
  });

  it('deletes everything when the cap is 0', () => {
    assert.equal(planPrune(entries, 0).length, 3);
  });
});

describe('obs — ensureGrafanaSecret', () => {
  function fakeDeps(overrides: { file: string | null; secretExists: boolean; calls: string[] }) {
    return {
      readPasswordFile: () => overrides.file,
      writePasswordFile: (password: string) => {
        overrides.calls.push(`write-file:${password.length}`);
        overrides.file = password;
      },
      generatePassword: () => 'generated-password-123',
      secretExists: () => overrides.secretExists,
      createSecret: (password: string) => {
        overrides.calls.push(`create-secret:${password}`);
        overrides.secretExists = true;
      },
      print: (line: string) => overrides.calls.push(`print:${line}`),
    };
  }

  it('generates a password, stores it in the source file and creates the secret on first run', () => {
    const state = { file: null as string | null, secretExists: false, calls: [] as string[] };
    ensureGrafanaSecret(fakeDeps(state));
    assert.equal(state.file, 'generated-password-123');
    assert.ok(state.calls.some((c) => c === 'create-secret:generated-password-123'));
  });

  it('reuses the source file password and only creates a missing secret', () => {
    const state = { file: 'existing-password', secretExists: false, calls: [] as string[] };
    ensureGrafanaSecret(fakeDeps(state));
    assert.ok(state.calls.some((c) => c === 'create-secret:existing-password'));
    assert.ok(!state.calls.some((c) => c.startsWith('write-file')), 'existing password file must not be rewritten');
  });

  it('keeps an existing secret and writes nothing when both exist', () => {
    const state = { file: 'existing-password', secretExists: true, calls: [] as string[] };
    ensureGrafanaSecret(fakeDeps(state));
    assert.ok(!state.calls.some((c) => c.startsWith('create-secret')), 'existing secret must be kept, not recreated');
    assert.ok(!state.calls.some((c) => c.startsWith('write-file')));
  });

  it('rotates the password when the source file is gone but the secret exists', () => {
    const state = { file: null as string | null, secretExists: true, calls: [] as string[] };
    ensureGrafanaSecret(fakeDeps(state));
    assert.equal(state.file, 'generated-password-123');
    assert.ok(state.calls.some((c) => c === 'create-secret:generated-password-123'));
    assert.ok(
      state.calls.some((c) => c.startsWith('print:WARNING')),
      'a rotation must be announced, the old password no longer works',
    );
  });
});

describe('obs — runObs', () => {
  function fakeObsDeps(calls: string[], composeStatus = 0, tailscaleStatus = 0): ObsDeps {
    return {
      ensureSecret: () => calls.push('secret'),
      compose: (args) => {
        calls.push(`compose:${args.join(' ')}`);
        return composeStatus;
      },
      tailscaleServe: () => {
        calls.push('tailscale');
        return tailscaleStatus;
      },
      prune: () => {
        calls.push('prune');
        return 0;
      },
      print: (line) => calls.push(`print:${line}`),
      printErr: (line) => calls.push(`err:${line}`),
    };
  }

  it('up syncs the secret, starts compose, then exposes Grafana via tailscale', () => {
    const calls: string[] = [];
    assert.equal(runObs('up', fakeObsDeps(calls)), 0);
    assert.deepEqual(calls.slice(0, 3), ['secret', 'compose:up -d', 'tailscale']);
    assert.ok(calls.some((c) => c.startsWith('print:') && c.includes('Grafana')));
  });

  it('up still succeeds when tailscale serve fails (best-effort exposure)', () => {
    const calls: string[] = [];
    assert.equal(runObs('up', fakeObsDeps(calls, 0, 1)), 0, 'tailscale failure must not fail obs up');
    assert.ok(
      calls.some((c) => c.startsWith('err:')),
      'the tailscale failure must still be reported',
    );
  });

  it('up fails and skips tailscale when compose fails', () => {
    const calls: string[] = [];
    assert.equal(runObs('up', fakeObsDeps(calls, 1)), 1);
    assert.ok(!calls.includes('tailscale'), 'tailscale must not run when the stack did not start');
  });

  it('down, status and logs only run compose', () => {
    for (const [mode, expected] of [
      ['down', 'compose:down'],
      ['status', 'compose:ps'],
      ['logs', 'compose:logs -f'],
    ] as const) {
      const calls: string[] = [];
      assert.equal(runObs(mode, fakeObsDeps(calls)), 0);
      assert.deepEqual(calls, [expected], `${mode} must only run ${expected}`);
    }
  });

  it('prune delegates to the prune dep and propagates its status', () => {
    const calls: string[] = [];
    assert.equal(runObs('prune', fakeObsDeps(calls)), 0);
    assert.deepEqual(calls, ['prune']);
  });
});
