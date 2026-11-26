/**
 * Unit tests — scripts/metrics.ts (pure record building, caller and parent rules).
 *
 * Category: unit — pure functions, no filesystem, no subprocesses.
 *
 * Why these exist: every mise task writes one JSONL line per run, read back
 * by scripts/metrics-report.ts. A writer that emits invalid JSON, the wrong
 * caller, or a wrong nested flag silently corrupts the usage report (and
 * the hk/ci/human split it is used for) without failing any task.
 *
 * Run: pnpm run test:unit
 */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { buildMetricRecord, detectCaller, metricsFilePath, resolveParent } from '../../scripts/metrics.ts';

describe('metrics — buildMetricRecord', () => {
  it('serializes the exact JSONL line the reader expects', () => {
    const line = buildMetricRecord({
      ts: '2026-08-29T10:00:00.000Z',
      task: 'up',
      argv: ['--fix'],
      durMs: 18234,
      exit: 0,
      caller: 'human',
      parent: 'up',
      isNested: false,
    });
    assert.equal(
      line,
      '{"ts":"2026-08-29T10:00:00.000Z","task":"up","argv":["--fix"],"dur_ms":18234,"exit":0,"caller":"human","parent":"up","is_nested":false}',
    );
  });

  it('JSON-escapes argv entries containing quotes, newlines and backslashes', () => {
    const line = buildMetricRecord({
      ts: '2026-08-29T10:00:00.000Z',
      task: 'mullvad',
      argv: ['a"b', 'line\nbreak', 'back\\slash'],
      durMs: 1,
      exit: 1,
      caller: 'hk',
      parent: 'lint',
      isNested: true,
    });
    const parsed = JSON.parse(line) as { argv: string[]; caller: string; parent: string; is_nested: boolean };
    assert.deepEqual(parsed.argv, ['a"b', 'line\nbreak', 'back\\slash']);
    assert.equal(parsed.caller, 'hk');
    assert.equal(parsed.parent, 'lint');
    assert.equal(parsed.is_nested, true);
  });
});

describe('metrics — detectCaller', () => {
  it('prefers the explicit METRICS_CALLER over everything', () => {
    assert.equal(detectCaller({ METRICS_CALLER: 'hk', CI: '1' }, 'hk run'), 'hk');
    assert.equal(detectCaller({ METRICS_CALLER: 'ci' }, 'bash'), 'ci');
  });

  it('detects CI from any of the CI env vars', () => {
    assert.equal(detectCaller({ CI: '1' }, 'bash'), 'ci');
    assert.equal(detectCaller({ GITHUB_ACTIONS: 'true' }, 'bash'), 'ci');
    assert.equal(detectCaller({ GITLAB_CI: 'true' }, 'bash'), 'ci');
  });

  it('detects hk from the parent command line, on a word boundary', () => {
    assert.equal(detectCaller({}, 'hk run pre-commit'), 'hk');
    assert.equal(detectCaller({}, '/usr/bin/hk check'), 'hk');
    assert.equal(detectCaller({}, 'myhk-tool'), 'human');
    assert.equal(detectCaller({}, 'bash'), 'human');
    assert.equal(detectCaller({}, ''), 'human');
  });

  it('treats blank env values as unset', () => {
    assert.equal(detectCaller({ METRICS_CALLER: '', CI: '' }, 'bash'), 'human');
  });
});

describe('metrics — resolveParent', () => {
  it('is top-level (parent = task) when no parent is propagated', () => {
    assert.deepEqual(resolveParent('up', undefined), { parent: 'up', isNested: false });
    assert.deepEqual(resolveParent('up', ''), { parent: 'up', isNested: false });
  });

  it('is not nested when the propagated parent is the task itself', () => {
    assert.deepEqual(resolveParent('lint', 'lint'), { parent: 'lint', isNested: false });
  });

  it('is nested under a different propagated parent', () => {
    assert.deepEqual(resolveParent('lint-js', 'lint'), { parent: 'lint', isNested: true });
  });
});

describe('metrics — metricsFilePath', () => {
  it('defaults to <root>/.local/mise-metrics.jsonl', () => {
    assert.equal(metricsFilePath('/repo', {}), join('/repo', '.local', 'mise-metrics.jsonl'));
  });

  it('honours the METRICS_FILE override, blank means unset', () => {
    assert.equal(metricsFilePath('/repo', { METRICS_FILE: '/tmp/m.jsonl' }), '/tmp/m.jsonl');
    assert.equal(metricsFilePath('/repo', { METRICS_FILE: '' }), join('/repo', '.local', 'mise-metrics.jsonl'));
  });
});
