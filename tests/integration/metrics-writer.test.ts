/**
 * Integration tests for the metrics writer (scripts/metrics.ts).
 *
 * Drives startMetrics/end against a temporary metrics file and re-reads the
 * written line with the real reader (scripts/metrics-report.ts), so the
 * writer/reader contract is pinned from both sides. Fake clocks make the
 * duration deterministic.
 *
 * Category: integration — real filesystem, faked time/env.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { startMetrics } from '../../scripts/metrics.ts';
import { parseMetricsFile } from '../../scripts/metrics-report.ts';

let root: string | undefined;

afterEach(() => {
  if (root !== undefined) {
    try {
      fs.rmSync(root, { recursive: true, force: true });
    } catch {}
  }
  root = undefined;
});

function freshRoot(): string {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'metrics-writer-'));
  return root;
}

function readRecords(file: string) {
  return parseMetricsFile(fs.readFileSync(file, 'utf8'));
}

describe('metrics — startMetrics/end', () => {
  it('writes one parseable line with the measured duration, argv and exit code', () => {
    const dir = freshRoot();
    const file = path.join(dir, 'out.jsonl');
    let now = 1000;
    const m = startMetrics('up', ['--build', 'a"b'], {
      env: { METRICS_FILE: file },
      now: () => now,
    });
    now = 1000 + 18234;
    m.end(0);
    const records = readRecords(file);
    assert.equal(records.length, 1, 'exactly one record must be written');
    assert.equal(records[0]?.task, 'up');
    assert.deepEqual(records[0]?.argv, ['--build', 'a"b']);
    assert.equal(records[0]?.dur_ms, 18234, `dur_ms must be 18234 (fake clock), got ${records[0]?.dur_ms}`);
    assert.equal(records[0]?.exit, 0);
    assert.equal(records[0]?.caller, 'human');
    assert.equal(records[0]?.parent, 'up');
    assert.equal(records[0]?.is_nested, false);
  });

  it('creates the metrics directory when it does not exist', () => {
    const dir = freshRoot();
    const file = path.join(dir, 'nested', 'deep', 'out.jsonl');
    let now = 0;
    const m = startMetrics('status', [], { env: { METRICS_FILE: file }, now: () => now });
    now = 5;
    m.end(0);
    assert.equal(readRecords(file).length, 1, 'the record must be written even when parent dirs are new');
  });

  it('writes nothing when MISE_METRICS=0 (opt-out)', () => {
    const dir = freshRoot();
    const file = path.join(dir, 'out.jsonl');
    const m = startMetrics('up', [], { env: { METRICS_FILE: file, MISE_METRICS: '0' }, now: () => 0 });
    m.end(0);
    assert.equal(fs.existsSync(file), false, 'with MISE_METRICS=0 no metrics file must be created');
  });

  it('is idempotent: a second end() writes no second line', () => {
    const dir = freshRoot();
    const file = path.join(dir, 'out.jsonl');
    const m = startMetrics('up', [], { env: { METRICS_FILE: file }, now: () => 0 });
    m.end(0);
    m.end(1);
    assert.equal(readRecords(file).length, 1, 'end() called twice must still write exactly one line');
  });

  it('clamps a negative duration to 0 (clock moved backwards)', () => {
    const dir = freshRoot();
    const file = path.join(dir, 'out.jsonl');
    let now = 5000;
    const m = startMetrics('up', [], { env: { METRICS_FILE: file }, now: () => now });
    now = 1000;
    m.end(2);
    const records = readRecords(file);
    assert.equal(records.length, 1);
    assert.equal(records[0]?.dur_ms, 0, `dur_ms must be clamped to 0, got ${records[0]?.dur_ms}`);
    assert.equal(records[0]?.exit, 2);
  });

  it('propagates METRICS_PARENT so nested tasks are flagged', () => {
    const dir = freshRoot();
    const file = path.join(dir, 'out.jsonl');
    let now = 0;
    const m = startMetrics('lint-js', [], {
      env: { METRICS_FILE: file, METRICS_PARENT: 'lint' },
      now: () => now,
    });
    now = 10;
    m.end(0);
    const records = readRecords(file);
    assert.equal(records[0]?.parent, 'lint');
    assert.equal(records[0]?.is_nested, true, 'lint-js under METRICS_PARENT=lint must be nested');
  });
});
