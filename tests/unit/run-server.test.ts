/**
 * Unit tests — scripts/run-server.ts (shared local-server runner).
 *
 * Category: unit — the signal→exit-code mapping. The real spawn, signal
 * forwarding and orphan check stay in the app/worker integration specs
 * (real subprocess, fake `node` binary).
 *
 * Why this exists: a server killed by a signal must report the shell
 * convention (128 + signo), otherwise the mise task and its metrics
 * record a misleading exit code.
 *
 * Run: pnpm run test:unit
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { exitCodeForSignal } from '../../scripts/run-server.ts';

describe('run-server — exitCodeForSignal', () => {
  it('maps SIGTERM to 143 (128 + 15)', () => {
    assert.equal(exitCodeForSignal('SIGTERM'), 143, 'SIGTERM must map to 143');
  });

  it('maps SIGINT to 130 (128 + 2)', () => {
    assert.equal(exitCodeForSignal('SIGINT'), 130, 'SIGINT must map to 130');
  });

  it('maps SIGKILL to 137 (128 + 9)', () => {
    assert.equal(exitCodeForSignal('SIGKILL'), 137, 'SIGKILL must map to 137');
  });
});
