/**
 * Unit tests — scripts/status.ts (container status, phase 7).
 *
 * Category: unit — the podman-compose ps exit-code propagation with a
 * stubbed runner. The real podman-compose run stays manual (`mise run status`).
 *
 * Why these exist: a status task that swallows the exit code (always 0)
 * would report a healthy stack when podman-compose itself failed.
 *
 * Run: pnpm run test:unit
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runStatus, type StatusDeps } from '../../scripts/status.ts';

function stubDeps(status: number): { deps: StatusDeps; calls: number } {
  let calls = 0;
  const deps: StatusDeps = {
    runPs: () => {
      calls += 1;
      return status;
    },
  };
  return {
    deps,
    get calls() {
      return calls;
    },
  };
}

describe('status — runStatus', () => {
  it('runs podman-compose ps and exits 0 when it succeeds', () => {
    const s = stubDeps(0);
    const status = runStatus(s.deps);
    assert.equal(status, 0, `exit must be 0, got ${status}`);
    assert.equal(s.calls, 1, 'runPs must be called exactly once');
  });

  it('propagates the podman-compose exit code', () => {
    const s = stubDeps(2);
    const status = runStatus(s.deps);
    assert.equal(status, 2, `a podman-compose failure must propagate, got ${status}`);
    assert.equal(s.calls, 1, 'runPs must be called exactly once');
  });
});
