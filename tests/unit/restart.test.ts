/**
 * Unit tests — scripts/restart.ts (container restart, phase 7).
 *
 * Category: unit — the podman-compose restart exit-code propagation and
 * service resolution with a stubbed runner. The real podman-compose run
 * stays manual (`mise run restart`).
 *
 * Why these exist: a restart task that swallows the exit code (always 0)
 * would report a healthy stack when podman-compose itself failed.
 *
 * Run: pnpm run test:unit
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type RestartDeps, resolveRestartOptions, runRestart } from '../../scripts/restart.ts';

describe('restart — runRestart', () => {
  it('restarts the service and exits 0 when it succeeds', () => {
    const seen: string[] = [];
    const deps: RestartDeps = {
      runRestart: (service) => {
        seen.push(service);
        return 0;
      },
    };
    const status = runRestart({ service: 'worker' }, deps);
    assert.equal(status, 0, `exit must be 0, got ${status}`);
    assert.deepEqual(seen, ['worker'], `podman-compose restart must target "worker", got: ${seen.join(',')}`);
  });

  it('resolves the service from usage_service, defaulting to worker', () => {
    assert.deepEqual(resolveRestartOptions({}), { service: 'worker' }, 'no usage_service must default to "worker"');
    assert.deepEqual(
      resolveRestartOptions({ usage_service: 'app' }),
      { service: 'app' },
      'usage_service must override the default',
    );
    assert.deepEqual(
      resolveRestartOptions({ usage_service: '' }),
      { service: 'worker' },
      'empty usage_service must count as unset (shell default form)',
    );
  });

  it('propagates the podman-compose exit code', () => {
    const deps: RestartDeps = {
      runRestart: () => 2,
    };
    const status = runRestart({ service: 'app' }, deps);
    assert.equal(status, 2, `a podman-compose failure must propagate, got ${status}`);
  });
});
