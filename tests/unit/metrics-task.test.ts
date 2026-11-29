/**
 * Unit tests — scripts/metrics-task.ts (metrics report task, phase 7).
 *
 * Category: unit — the usage_* → report-args forwarding and exit-code
 * propagation with a stubbed runner. The real report stays manual
 * (`mise run metrics`).
 *
 * Why these exist: a dropped or mistranslated flag (--since, --all, --json,
 * --unused, --caller, --include-nested, --help) would silently report the
 * wrong window or format.
 *
 * Run: pnpm run test:unit
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type MetricsTaskDeps, resolveMetricsArgs, runMetricsReport } from '../../scripts/metrics-task.ts';

describe('metrics-task — resolveMetricsArgs', () => {
  it('forwards no arg when no flag is set', () => {
    assert.deepEqual(resolveMetricsArgs({}), [], 'no usage_* set must forward no arg');
  });

  it('forwards every flag in the shell order', () => {
    assert.deepEqual(
      resolveMetricsArgs({
        usage_since: '30d',
        usage_all: 'true',
        usage_json: 'true',
        usage_unused: 'true',
        usage_caller: 'hk',
        usage_include_nested: 'true',
        usage_help: 'true',
      }),
      ['--since', '30d', '--all', '--json', '--unused', '--caller', 'hk', '--include-nested', '--help'],
      'all flags set must forward in since/all/json/unused/caller/include-nested/help order',
    );
  });

  it('ignores unset and non-true flags', () => {
    assert.deepEqual(
      resolveMetricsArgs({ usage_since: '', usage_all: 'false', usage_json: 'false', usage_caller: '' }),
      [],
      'empty since/caller and false booleans must forward nothing',
    );
    assert.deepEqual(
      resolveMetricsArgs({ usage_since: '2026-08-01' }),
      ['--since', '2026-08-01'],
      'a lone since must forward as "--since <value>"',
    );
  });
});

describe('metrics-task — runMetricsReport', () => {
  it('runs the report with the forwarded args and exits 0 when it succeeds', () => {
    const seen: string[][] = [];
    const deps: MetricsTaskDeps = {
      runReport: (args) => {
        seen.push(args);
        return 0;
      },
    };
    const status = runMetricsReport(['--json'], deps);
    assert.equal(status, 0, `exit must be 0, got ${status}`);
    assert.deepEqual(seen, [['--json']], `the report must receive the forwarded args, got: ${JSON.stringify(seen)}`);
  });

  it('propagates the report exit code', () => {
    const deps: MetricsTaskDeps = { runReport: () => 2 };
    const status = runMetricsReport([], deps);
    assert.equal(status, 2, `a report failure must propagate, got ${status}`);
  });
});
