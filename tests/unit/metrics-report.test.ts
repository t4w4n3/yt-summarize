/**
 * Unit tests — scripts/metrics-report.ts (Tempo search + trace lookup → records).
 *
 * Fixtures are shaped like the real Tempo responses: /api/search for
 * trace IDs, and /api/v2/traces/{id} (trace.resourceSpans[].scopeSpans[]
 * .spans[] with OTel AnyValue attributes) for the full span attributes.
 * Search alone only returns the queried attribute, so the report must
 * fetch each trace to see exit codes, skipped flags and arguments.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  aggregateByTask,
  buildTempoSearchUrl,
  findUnusedTasks,
  parseReportArgs,
  runMetricsReport,
  searchWindows,
  tempoSearchTraceIds,
  tempoTraceToRecords,
} from '../../scripts/metrics-report.ts';

function span(
  name: string,
  attrs: Record<string, string | number | boolean>,
  startSec: number,
  durMs: number,
): Record<string, unknown> {
  return {
    traceId: 'dGVzdA==',
    spanId: 'c3Bhbg==',
    name,
    startTimeUnixNano: String(startSec * 1_000_000_000),
    endTimeUnixNano: String((startSec + durMs / 1000) * 1_000_000_000),
    attributes: Object.entries(attrs).map(([key, v]) => ({
      key,
      value:
        typeof v === 'string' ? { stringValue: v } : typeof v === 'number' ? { intValue: String(v) } : { boolValue: v },
    })),
  };
}

/** Full-trace payload as returned by Tempo /api/v2/traces/{id}. */
function tracePayload(spans: Record<string, unknown>[]): Record<string, unknown> {
  return {
    trace: {
      resourceSpans: [{ resource: { attributes: [] }, scopeSpans: [{ scope: { name: 'mise.tasks' }, spans }] }],
    },
  };
}

function searchPayload(traceIds: string[]): Record<string, unknown> {
  return { traces: traceIds.map((id) => ({ traceID: id })), metrics: {} };
}

describe('metrics-report — tempoSearchTraceIds', () => {
  it('extracts trace IDs from a search payload, deduplicated', () => {
    assert.deepEqual(tempoSearchTraceIds(searchPayload(['a', 'b', 'a'])), ['a', 'b']);
    assert.deepEqual(tempoSearchTraceIds({ traces: [] }), []);
    assert.deepEqual(tempoSearchTraceIds(null), []);
    assert.deepEqual(tempoSearchTraceIds({}), []);
  });
});

describe('metrics-report — tempoTraceToRecords', () => {
  it('maps mise task spans to records with task, duration, exit, args and skipped', () => {
    const records = tempoTraceToRecords(
      tracePayload([
        span('check', { 'mise.task.name': 'check.ts', 'process.exit.code': 0 }, 1_700_000_000, 5000),
        span(
          'lint-js --fix',
          { 'mise.task.name': 'lint-js.ts', 'mise.task.args': '--fix', 'process.exit.code': 1 },
          1_700_000_001,
          1200,
        ),
        span(
          'lint-md',
          { 'mise.task.name': 'lint-md.ts', 'mise.task.skipped': true, 'process.exit.code': 0 },
          1_700_000_002,
          3,
        ),
      ]),
    );
    assert.equal(records.length, 3, `expected 3 records from 3 task spans, got ${records.length}`);
    assert.equal(records[0]?.task, 'check');
    assert.equal(records[0]?.dur_ms, 5000);
    assert.equal(records[0]?.exit, 0);
    assert.equal(records[0]?.skipped, false);
    assert.equal(records[1]?.task, 'lint-js');
    assert.deepEqual(records[1]?.argv, ['--fix']);
    assert.equal(records[1]?.exit, 1, 'lint-js span with process.exit.code=1 must count as a failure');
    assert.equal(records[2]?.task, 'lint-md');
    assert.equal(records[2]?.skipped, true, 'mise.task.skipped=true must mark the record skipped');
    assert.equal(records[0]?.ts, new Date(1_700_000_000_000).toISOString());
  });

  it('ignores spans without mise.task.name (root run span, setup spans)', () => {
    const records = tempoTraceToRecords(
      tracePayload([
        span('mise run check', { 'mise.span_type': 'run' }, 1_700_000_000, 9000),
        span('check', { 'mise.task.name': 'check.ts', 'process.exit.code': 0 }, 1_700_000_000, 5000),
      ]),
    );
    assert.equal(records.length, 1, 'only the task span must become a record');
    assert.equal(records[0]?.task, 'check');
  });

  it('returns [] for a payload without a trace', () => {
    assert.deepEqual(tempoTraceToRecords({}), []);
    assert.deepEqual(tempoTraceToRecords(null), []);
    assert.deepEqual(tempoTraceToRecords({ trace: { resourceSpans: [] } }), []);
  });
});

describe('metrics-report — aggregateByTask', () => {
  const records = [
    { ts: '2026-08-29T10:00:00.000Z', task: 'up', argv: [] as string[], dur_ms: 10000, exit: 0, skipped: false },
    { ts: '2026-08-29T11:00:00.000Z', task: 'up', argv: [] as string[], dur_ms: 20000, exit: 1, skipped: false },
    { ts: '2026-08-29T12:00:00.000Z', task: 'up', argv: [] as string[], dur_ms: 0, exit: 0, skipped: true },
    { ts: '2026-08-29T10:30:00.000Z', task: 'lint-js', argv: [] as string[], dur_ms: 3000, exit: 0, skipped: false },
  ];

  it('excludes skipped (cache-hit) spans by default', () => {
    const agg = aggregateByTask(records);
    const up = agg.find((a) => a.task === 'up');
    assert.ok(up);
    assert.equal(up.calls, 2, 'skipped up span must not count as a call by default');
    assert.equal(up.avgDurMs, 15000);
    assert.equal(up.failCount, 1);
    assert.equal(up.failRate, 0.5);
    assert.equal(up.lastUsed, '2026-08-29T11:00:00.000Z');
  });

  it('includes skipped spans when asked (--all)', () => {
    const agg = aggregateByTask(records, { includeSkipped: true });
    const up = agg.find((a) => a.task === 'up');
    assert.ok(up);
    assert.equal(up.calls, 3, 'with includeSkipped the cache-hit span must count');
  });

  it('sorts by calls descending then name ascending', () => {
    const agg = aggregateByTask(records);
    assert.deepEqual(
      agg.map((a) => a.task),
      ['up', 'lint-js'],
    );
  });
});

describe('metrics-report — findUnusedTasks', () => {
  it('lists known tasks absent from the aggregates', () => {
    const agg = aggregateByTask([
      { ts: '2026-08-29T10:00:00.000Z', task: 'up', argv: [], dur_ms: 1, exit: 0, skipped: false },
    ]);
    assert.deepEqual(findUnusedTasks(agg, ['up', 'down', 'status']), ['down', 'status']);
  });
});

describe('metrics-report — parseReportArgs', () => {
  it('defaults to table, excluding skipped, all time', () => {
    const opts = parseReportArgs([]);
    assert.equal(opts.format, 'table');
    assert.equal(opts.includeSkipped, false);
    assert.equal(opts.since, null);
    assert.equal(opts.showUnused, false);
  });

  it('parses --since, --all, --json, --unused', () => {
    const opts = parseReportArgs(['--since', '30d', '--all', '--json', '--unused']);
    assert.equal(opts.includeSkipped, true);
    assert.equal(opts.format, 'json');
    assert.equal(opts.showUnused, true);
    assert.ok(opts.since instanceof Date);
  });

  it('rejects --caller: the caller is no longer tracked by native mise OTel', () => {
    assert.throws(() => parseReportArgs(['--caller', 'hk']), /caller.*not tracked/);
  });

  it('rejects unknown arguments', () => {
    assert.throws(() => parseReportArgs(['--bogus']), /Unknown argument/);
  });
});

describe('metrics-report — searchWindows', () => {
  it('splits a 20-day window into 168h chunks', () => {
    const windows = searchWindows(new Date('2026-08-01T00:00:00.000Z'), new Date('2026-08-21T00:00:00.000Z'));
    assert.equal(windows.length, 3, `20 days must split into 3 chunks, got ${windows.length}`);
    assert.equal(windows[0]?.start.getTime(), Date.parse('2026-08-01T00:00:00.000Z'));
    assert.equal(windows[2]?.end.getTime(), Date.parse('2026-08-21T00:00:00.000Z'));
  });

  it('returns a single window when the range fits in 168h', () => {
    const windows = searchWindows(new Date('2026-08-01T00:00:00.000Z'), new Date('2026-08-03T00:00:00.000Z'));
    assert.equal(windows.length, 1);
  });
});

describe('metrics-report — runMetricsReport chunking', () => {
  function spanPayload(task: string, durMs: number): Record<string, unknown> {
    return tracePayload([span(task, { 'mise.task.name': `${task}.ts`, 'process.exit.code': 0 }, 1_700_000_000, durMs)]);
  }

  it('fetches every 168h chunk, then each trace, and merges the records', async () => {
    const calls: string[] = [];
    const printed: string[] = [];
    const code = await runMetricsReport(['--json', '--since', '2026-08-01'], {
      fetchJson: async (url: string) => {
        calls.push(url);
        if (url.includes('/api/search')) {
          return searchPayload([
            calls.filter((u) => u.includes('/api/search')).length === 1 ? 'trace-up' : 'trace-lint',
          ]);
        }
        return url.includes('trace-up') ? spanPayload('up', 1000) : spanPayload('lint-js', 2000);
      },
      print: (line) => printed.push(line),
      printErr: (line) => printed.push(`ERR:${line}`),
      knownTasks: () => ['up', 'lint-js'],
      tempoUrl: 'http://127.0.0.1:3200',
      now: () => new Date('2026-08-21T00:00:00.000Z'),
    });
    assert.equal(code, 0);
    assert.equal(
      calls.filter((u) => u.includes('/api/search')).length,
      3,
      `a 20-day since must fetch 3 search chunks, got: ${calls.join(', ')}`,
    );
    assert.equal(
      calls.filter((u) => u.includes('/api/v2/traces/')).length,
      2,
      `each found trace must be fetched once for its full attributes, got: ${calls.join(', ')}`,
    );
    const parsed = JSON.parse(printed.join('\n')) as { aggregates: { task: string }[] };
    assert.deepEqual(
      parsed.aggregates.map((a) => a.task).sort(),
      ['lint-js', 'up'],
      'records from all chunks must be merged into one report',
    );
  });
});

describe('metrics-report — buildTempoSearchUrl', () => {
  it('builds a Tempo search URL scoped to mise task spans with a time window', () => {
    const url = buildTempoSearchUrl(
      'http://127.0.0.1:3200',
      new Date('2026-08-01T00:00:00.000Z'),
      new Date('2026-08-02T00:00:00.000Z'),
    );
    assert.ok(url.startsWith('http://127.0.0.1:3200/api/search?q='), `unexpected url: ${url}`);
    assert.ok(url.includes('mise.task.name'), `query must target mise task spans: ${url}`);
    assert.ok(
      url.includes(`start=${String(Date.parse('2026-08-01T00:00:00.000Z') / 1000)}`),
      `start window missing: ${url}`,
    );
    assert.ok(
      url.includes(`end=${String(Date.parse('2026-08-02T00:00:00.000Z') / 1000)}`),
      `end window missing: ${url}`,
    );
  });

  it('defaults the start window to 30 days ago when no since is given', () => {
    const url = buildTempoSearchUrl('http://127.0.0.1:3200', null, new Date('2026-08-02T00:00:00.000Z'));
    assert.ok(
      url.includes(`start=${String(Date.parse('2026-07-03T00:00:00.000Z') / 1000)}`),
      `a 30-day default start is required: ${url}`,
    );
  });
});
