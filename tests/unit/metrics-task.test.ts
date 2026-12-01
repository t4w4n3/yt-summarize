/**
 * Unit tests — scripts/metrics-task.ts (metrics report task).
 *
 * The usage_* → report-args forwarding is pinned with literal
 * expectations. The caller and include-nested flags are gone with the
 * JSONL system: native mise OTel does not track the caller, so those
 * env vars must forward nothing.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { resolveMetricsArgs } from '../../scripts/metrics-task.ts';

describe('metrics-task — resolveMetricsArgs', () => {
  it('forwards no arg when no flag is set', () => {
    assert.deepEqual(resolveMetricsArgs({}), [], 'no usage_* set must forward no arg');
  });

  it('forwards since/all/json/unused/help in order', () => {
    assert.deepEqual(
      resolveMetricsArgs({
        usage_since: '30d',
        usage_all: 'true',
        usage_json: 'true',
        usage_unused: 'true',
        usage_help: 'true',
      }),
      ['--since', '30d', '--all', '--json', '--unused', '--help'],
      'flags must forward in since/all/json/unused/help order',
    );
  });

  it('ignores the removed caller and include-nested flags', () => {
    assert.deepEqual(
      resolveMetricsArgs({ usage_caller: 'hk', usage_include_nested: 'true' }),
      [],
      'caller/include-nested env vars must forward nothing (no longer tracked)',
    );
  });

  it('ignores unset and non-true flags', () => {
    assert.deepEqual(
      resolveMetricsArgs({ usage_since: '', usage_all: 'false', usage_json: 'false' }),
      [],
      'empty since and false booleans must forward nothing',
    );
    assert.deepEqual(
      resolveMetricsArgs({ usage_since: '2026-08-01' }),
      ['--since', '2026-08-01'],
      'a lone since must forward as "--since <value>"',
    );
  });
});
