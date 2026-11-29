/**
 * Unit tests — scripts/logs.ts (container logs, phase 7).
 *
 * Category: unit — the service resolution and exit-code propagation with a
 * stubbed runner. The real log follow stays manual (`mise run logs`).
 *
 * Why these exist: logs follows the wrong services (or none) would hide the
 * service the operator asked for; a swallowed exit code would hide a
 * podman-compose failure.
 *
 * Run: pnpm run test:unit
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type LogsDeps, resolveLogsOptions, runLogs } from '../../scripts/logs.ts';

describe('logs — resolveLogsOptions', () => {
  it('defaults to app and worker when no service is given', () => {
    assert.deepEqual(
      resolveLogsOptions({}),
      { services: ['app', 'worker'] },
      'no usage_service must default to app + worker',
    );
  });

  it('splits a space-separated usage_service into several services', () => {
    assert.deepEqual(
      resolveLogsOptions({ usage_service: 'app worker' }),
      { services: ['app', 'worker'] },
      'usage_service "app worker" must split into two services',
    );
    assert.deepEqual(
      resolveLogsOptions({ usage_service: 'vpn' }),
      { services: ['vpn'] },
      'a single service must stay a single service',
    );
  });

  it('treats an empty usage_service as unset', () => {
    assert.deepEqual(
      resolveLogsOptions({ usage_service: '' }),
      { services: ['app', 'worker'] },
      'empty usage_service must count as unset (shell default form)',
    );
    assert.deepEqual(
      resolveLogsOptions({ usage_service: '  ' }),
      { services: ['app', 'worker'] },
      'blank usage_service must count as unset',
    );
  });
});

describe('logs — runLogs', () => {
  it('follows the resolved services and exits 0 when it succeeds', () => {
    const seen: string[][] = [];
    const deps: LogsDeps = {
      runLogs: (services) => {
        seen.push(services);
        return 0;
      },
    };
    const status = runLogs({ services: ['app', 'worker'] }, deps);
    assert.equal(status, 0, `exit must be 0, got ${status}`);
    assert.deepEqual(
      seen,
      [['app', 'worker']],
      `podman-compose logs must target app + worker, got: ${JSON.stringify(seen)}`,
    );
  });

  it('propagates the podman-compose exit code', () => {
    const deps: LogsDeps = { runLogs: () => 2 };
    const status = runLogs({ services: ['vpn'] }, deps);
    assert.equal(status, 2, `a podman-compose failure must propagate, got ${status}`);
  });
});
