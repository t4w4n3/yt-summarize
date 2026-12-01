/**
 * Integration tests for the metrics mise task (.mise/tasks/metrics.ts).
 *
 * Drives the real task (real node binary) against a stub Tempo HTTP
 * server serving a fixed /api/search payload, then asserts the table
 * and JSON reports. A second case points at a closed port to pin the
 * "obs stack down" failure mode.
 *
 * Category: integration — real subprocess (node task) + real HTTP.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

const ROOT = path.join(import.meta.dirname, '..', '..');
const TASK = path.join(ROOT, '.mise', 'tasks', 'metrics.ts');

function tempoSpan(name: string, task: string, exit: string, startSec: number, durSec: number) {
  return {
    traceId: 'dGVzdA==',
    spanId: 'c3Bhbg==',
    name,
    startTimeUnixNano: String(startSec * 1_000_000_000),
    endTimeUnixNano: String((startSec + durSec) * 1_000_000_000),
    attributes: [
      { key: 'mise.task.name', value: { stringValue: task } },
      { key: 'process.exit.code', value: { intValue: exit } },
    ],
  };
}

const SEARCH_PAYLOAD = { traces: [{ traceID: 'trace1' }], metrics: {} };
const TRACE_PAYLOAD = {
  trace: {
    resourceSpans: [
      {
        resource: { attributes: [] },
        scopeSpans: [
          {
            scope: { name: 'mise.tasks' },
            spans: [
              tempoSpan('up', 'up.ts', '0', 1_700_000_000, 10),
              tempoSpan('lint-js', 'lint-js.ts', '1', 1_700_000_001, 3),
            ],
          },
        ],
      },
    ],
  },
};

let server: http.Server | undefined;
let tempoUrl = '';

beforeEach(async () => {
  server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(req.url?.includes('/api/v2/traces/') ? TRACE_PAYLOAD : SEARCH_PAYLOAD));
  });
  await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  tempoUrl = `http://127.0.0.1:${typeof address === 'object' && address !== null ? address.port : 0}`;
});

afterEach(async () => {
  await new Promise<void>((resolve) => server?.close(() => resolve()));
  server = undefined;
});

function runTask(extraEnv: Record<string, string>): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [TASK], {
      cwd: ROOT,
      env: { ...process.env, MISE_PROJECT_ROOT: ROOT, TEMPO_URL: tempoUrl, ...extraEnv },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on('error', reject);
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}

describe('metrics task — Tempo report', () => {
  it('prints a per-task table aggregated from Tempo spans', async () => {
    const { status, stdout } = await runTask({});
    assert.equal(status, 0, `table report must exit 0, stderr/stdout: ${stdout}`);
    assert.ok(stdout.includes('up'), `table must list the up task: ${stdout}`);
    assert.ok(stdout.includes('lint-js'), `table must list the lint-js task: ${stdout}`);
    assert.ok(stdout.includes('10.0s'), `up avg must be 10.0s: ${stdout}`);
    assert.ok(stdout.includes('3.0s'), `lint-js avg must be 3.0s: ${stdout}`);
  });

  it('prints machine-readable JSON with --json', async () => {
    // --since 1d keeps the stub to a single 168h chunk (it returns the
    // same payload for every chunk, which would multiply the counts).
    const { status, stdout } = await runTask({ usage_json: 'true', usage_since: '1d' });
    assert.equal(status, 0);
    const parsed = JSON.parse(stdout) as {
      aggregates: { task: string; calls: number; avgDurMs: number; failCount: number }[];
    };
    assert.equal(parsed.aggregates.length, 2);
    const up = parsed.aggregates.find((a) => a.task === 'up');
    assert.ok(up);
    assert.equal(up.calls, 1);
    assert.equal(up.avgDurMs, 10000);
    const lint = parsed.aggregates.find((a) => a.task === 'lint-js');
    assert.ok(lint);
    assert.equal(lint.failCount, 1, 'lint-js exit code 1 must count as a failure');
  });

  it('fails with a clear message when Tempo is unreachable', async () => {
    tempoUrl = 'http://127.0.0.1:1';
    const { status, stderr } = await runTask({});
    assert.equal(status, 1, 'unreachable Tempo must exit 1');
    assert.ok(stderr.includes('mise run obs up'), `error must point at obs up: ${stderr}`);
  });
});
