/**
 * Unit tests — scripts/down.ts (stack down, phase 7).
 *
 * Category: unit — the benign-noise filtering and idempotent-success rule
 * with a stubbed compose runner. The real down stays manual (`mise run down`).
 *
 * Why these exist: printing the benign "no such container" noise breaks the
 * zero-noise promise, and treating a benign-only failure as an error would
 * make an idempotent down report failure; the opposite bug would hide a
 * real compose error.
 *
 * Run: pnpm run test:unit
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  type ComposeDownResult,
  type DownDeps,
  filterDownOutput,
  hasRealDownError,
  runDown,
} from '../../scripts/down.ts';

const BENIGN_CONTAINER = 'Error: no container with name or ID abc found: no such container\n';
const BENIGN_POD = 'Error: no pod with ID or name xyz found: no such pod\n';
const BENIGN_NETAVARK = 'Error: removing container abc netavark: setns: IO error: Invalid argument\n';
const REAL = 'Error: something broke\n';
const INFO = 'Container summarize-yt-app-1 Stopped\n';

describe('down — filterDownOutput', () => {
  it('drops every benign line and keeps real and info lines', () => {
    assert.equal(
      filterDownOutput(BENIGN_CONTAINER + BENIGN_NETAVARK + INFO + REAL),
      `${INFO}${REAL}`,
      'only the benign container/netavark lines must be dropped',
    );
    assert.equal(filterDownOutput(BENIGN_POD), '', 'a benign-only output must filter to empty');
    assert.equal(filterDownOutput(''), '', 'empty output must stay empty');
  });
});

describe('down — hasRealDownError', () => {
  it('is true only for a non-benign Error line', () => {
    assert.equal(hasRealDownError(REAL), true, 'a plain Error line must be a real error');
    assert.equal(hasRealDownError(BENIGN_CONTAINER + BENIGN_NETAVARK), false, 'benign errors must not count as real');
    assert.equal(hasRealDownError(INFO), false, 'info lines must not count as errors');
  });
});

function stubDeps(result: ComposeDownResult): { deps: DownDeps; printed: string[] } {
  const printed: string[] = [];
  const deps: DownDeps = {
    runComposeDown: () => result,
    print: (line) => printed.push(line),
  };
  return { deps, printed };
}

describe('down — runDown', () => {
  it('prints only the filtered output and exits 0 on success', () => {
    const s = stubDeps({ status: 0, output: BENIGN_CONTAINER + INFO });
    const status = runDown(s.deps);
    assert.equal(status, 0, `exit must be 0, got ${status}`);
    assert.deepEqual(
      s.printed,
      ['Container summarize-yt-app-1 Stopped'],
      `only the info line must print, got: ${JSON.stringify(s.printed)}`,
    );
  });

  it('treats a benign-only failure as idempotent success', () => {
    const s = stubDeps({ status: 1, output: BENIGN_CONTAINER + BENIGN_NETAVARK });
    const status = runDown(s.deps);
    assert.equal(status, 0, `a benign-only failure must exit 0, got ${status}`);
    assert.deepEqual(s.printed, [], 'benign-only output must print nothing');
  });

  it('propagates a real compose failure and prints the real error', () => {
    const s = stubDeps({ status: 2, output: BENIGN_CONTAINER + REAL });
    const status = runDown(s.deps);
    assert.equal(status, 2, `a real failure must propagate, got ${status}`);
    assert.deepEqual(
      s.printed,
      ['Error: something broke'],
      `the real error must print, got: ${JSON.stringify(s.printed)}`,
    );
  });
});
