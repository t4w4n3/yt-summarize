/**
 * Unit tests — scripts/pipeline.ts (job submission + polling, phase 5).
 *
 * Category: unit — pure helpers and the pipeline orchestration with a
 * stubbed HTTP layer. The real stack stays manual (`mise run pipeline`).
 *
 * Why these exist: pipeline is the operator's window into a running job —
 * a wrong jobId extraction, a mangled poll line, or a swallowed server
 * error would leave the user watching the wrong job (or no job) with no
 * explanation. The curl-compatible exit codes (7/22/28) and messages are
 * pinned here.
 *
 * Run: pnpm run test:unit
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  displayError,
  displayStage,
  extractJobId,
  formatPollLine,
  type HttpResult,
  type PipelineDeps,
  resolveBaseUrl,
  runPipeline,
} from '../../scripts/pipeline.ts';

describe('pipeline — extractJobId', () => {
  it('returns the jobId of a summarize response', () => {
    assert.equal(extractJobId('{"jobId":"abc-123"}'), 'abc-123');
    assert.equal(extractJobId('{"jobId":"abc-123","deduped":true}'), 'abc-123');
  });

  it('returns null when the response carries no usable jobId', () => {
    assert.equal(extractJobId('{"error":"bad url"}'), null);
    assert.equal(extractJobId('{"jobId":""}'), null, 'an empty jobId is no jobId (shell sed + -z check)');
    assert.equal(extractJobId('{"jobId":42}'), null, 'a non-string jobId is no jobId');
    assert.equal(extractJobId('not json'), null);
    assert.equal(extractJobId(''), null);
  });
});

describe('pipeline — displayStage / displayError', () => {
  it('falls back to an em dash for a missing stage (shell default)', () => {
    assert.equal(displayStage('downloading'), 'downloading');
    assert.equal(displayStage(null), '—');
    assert.equal(displayStage(undefined), '—');
    assert.equal(displayStage(''), '—');
    assert.equal(displayStage(42), '—');
  });

  it('falls back to "unknown error" for a missing error (shell default)', () => {
    assert.equal(displayError('boom'), 'boom');
    assert.equal(displayError(null), 'unknown error');
    assert.equal(displayError(undefined), 'unknown error');
    assert.equal(displayError(''), 'unknown error');
    assert.equal(displayError(42), 'unknown error');
  });
});

describe('pipeline — formatPollLine', () => {
  it('matches the shell printf widths (status 6, stage 12)', () => {
    assert.equal(formatPollLine('running', 'downloading'), '\rstatus=running stage=downloading ');
    assert.equal(formatPollLine('done', '—'), '\rstatus=done   stage=—           ');
    assert.equal(formatPollLine('', '—'), '\rstatus=       stage=—           ');
  });

  it('never truncates values longer than the printf width', () => {
    assert.equal(
      formatPollLine('running-long', 'transcribing-chunks'),
      '\rstatus=running-long stage=transcribing-chunks',
    );
  });
});

describe('pipeline — resolveBaseUrl', () => {
  it('targets localhost on the .env PORT (8080 by default)', () => {
    assert.equal(resolveBaseUrl({ PORT: '9090' }), 'http://localhost:9090');
    assert.equal(resolveBaseUrl({}), 'http://localhost:8080');
    assert.equal(resolveBaseUrl({ PORT: '' }), 'http://localhost:8080');
  });
});

// --- Orchestration with stubbed HTTP ----------------------------------------

interface Stub {
  deps: PipelineDeps;
  calls: Array<{ url: string; method: string; body?: string }>;
  out: string[];
  err: string[];
  polls: string[];
  sleeps: number[];
  script: Array<HttpResult | Error>;
}

function stubDeps(script: Array<HttpResult | Error>): Stub {
  const calls: Stub['calls'] = [];
  const out: string[] = [];
  const err: string[] = [];
  const polls: string[] = [];
  const sleeps: number[] = [];
  let index = 0;
  const deps: PipelineDeps = {
    request: (url, init) => {
      calls.push({ url, method: init?.method ?? 'GET', body: init?.body });
      const next = script[index++];
      if (next === undefined) return Promise.reject(new Error('unexpected extra request'));
      if (next instanceof Error) return Promise.reject(next);
      return Promise.resolve(next);
    },
    sleep: (ms) => sleeps.push(ms),
    print: (line) => out.push(line),
    printErr: (line) => err.push(line),
    pollWrite: (text) => polls.push(text),
  };
  return { deps, calls, out, err, polls, sleeps, script };
}

function networkError(): Error {
  const cause = new Error('connect ECONNREFUSED 127.0.0.1:8080');
  (cause as Error & { code?: string }).code = 'ECONNREFUSED';
  const error = new Error('fetch failed');
  (error as Error & { cause?: unknown }).cause = cause;
  return error;
}

function timeoutError(): Error {
  const error = new Error('The operation was aborted due to timeout');
  error.name = 'TimeoutError';
  return error;
}

describe('pipeline — runPipeline', () => {
  it('submits, polls pending→running→done and prints the download link', async () => {
    const s = stubDeps([
      { status: 201, text: '{"jobId":"job-1"}' },
      { status: 200, text: '{"status":"pending","stage":null,"error":null}' },
      { status: 200, text: '{"status":"running","stage":"downloading","error":null}' },
      { status: 200, text: '{"status":"done","stage":"summarizing","error":null}' },
    ]);
    const status = await runPipeline('https://youtu.be/x', 'http://localhost:8080', s.deps);
    assert.equal(status, 0, `exit must be 0, got ${status}`);
    assert.equal(s.calls[0]?.url, 'http://localhost:8080/api/summarize');
    assert.equal(s.calls[0]?.method, 'POST');
    assert.equal(s.calls[0]?.body, '{"url":"https://youtu.be/x"}', 'the submit body must carry the URL as JSON');
    assert.deepEqual(
      s.calls.slice(1).map((c) => c.url),
      [
        'http://localhost:8080/api/jobs/job-1',
        'http://localhost:8080/api/jobs/job-1',
        'http://localhost:8080/api/jobs/job-1',
      ],
    );
    assert.deepEqual(s.out, [
      'Submitted job job-1 — polling (Ctrl-C to stop watching; the job keeps running)...',
      '',
      'Done. Markdown download: http://localhost:8080/api/jobs/job-1/result.md',
      'Open the app:           http://localhost:8080',
    ]);
    assert.deepEqual(s.polls, [
      '\rstatus=pending stage=—           ',
      '\rstatus=running stage=downloading ',
      '\rstatus=done   stage=summarizing ',
    ]);
    assert.deepEqual(s.sleeps, [2000, 2000], 'one 2s sleep between polls, none after done');
    assert.deepEqual(s.err, []);
  });

  it('reports a failed job on stderr and exits 1', async () => {
    const s = stubDeps([
      { status: 201, text: '{"jobId":"job-1"}' },
      { status: 200, text: '{"status":"failed","stage":"downloading","error":"yt-dlp blew up"}' },
    ]);
    const status = await runPipeline('https://youtu.be/x', 'http://localhost:8080', s.deps);
    assert.equal(status, 1, `a failed job must exit 1, got ${status}`);
    assert.deepEqual(s.err, ['Job failed: yt-dlp blew up']);
    assert.deepEqual(s.out, ['Submitted job job-1 — polling (Ctrl-C to stop watching; the job keeps running)...', '']);
  });

  it('falls back to "unknown error" when the failed job carries none', async () => {
    const s = stubDeps([
      { status: 201, text: '{"jobId":"job-1"}' },
      { status: 200, text: '{"status":"failed","stage":null,"error":null}' },
    ]);
    const status = await runPipeline('https://youtu.be/x', 'http://localhost:8080', s.deps);
    assert.equal(status, 1);
    assert.deepEqual(s.err, ['Job failed: unknown error']);
  });

  it('exits 1 with the raw response when the submit carries no jobId', async () => {
    const s = stubDeps([{ status: 200, text: '{"error":"bad url"}' }]);
    const status = await runPipeline('https://example.com/nope', 'http://localhost:8080', s.deps);
    assert.equal(status, 1, `a jobId-less response must exit 1, got ${status}`);
    assert.deepEqual(s.err, ['Unexpected response: {"error":"bad url"}']);
    assert.equal(s.calls.length, 1, 'no polling without a jobId');
  });

  it('exits 22 (curl --fail) when the submit is rejected with an HTTP error', async () => {
    const s = stubDeps([{ status: 400, text: '{"error":"Invalid YouTube URL."}' }]);
    const status = await runPipeline('https://example.com/nope', 'http://localhost:8080', s.deps);
    assert.equal(status, 22, `an HTTP error must exit with curl's 22, got ${status}`);
    assert.deepEqual(s.err, ['curl: (22) The requested URL returned error: 400']);
  });

  it('exits 22 (curl --fail) when a poll hits an HTTP error, without a poll line', async () => {
    const s = stubDeps([
      { status: 201, text: '{"jobId":"gone"}' },
      { status: 404, text: '{"error":"Job not found."}' },
    ]);
    const status = await runPipeline('https://youtu.be/x', 'http://localhost:8080', s.deps);
    assert.equal(status, 22);
    assert.deepEqual(s.err, ['curl: (22) The requested URL returned error: 404']);
    assert.deepEqual(s.polls, [], 'the failed poll must not print a status line');
  });

  it('exits 7 (curl connect failure) when the stack is unreachable', async () => {
    const s = stubDeps([networkError()]);
    const status = await runPipeline('https://youtu.be/x', 'http://localhost:8080', s.deps);
    assert.equal(status, 7, `a connection failure must exit with curl's 7, got ${status}`);
    assert.deepEqual(s.err, ['curl: (7) connect ECONNREFUSED 127.0.0.1:8080']);
  });

  it('exits 28 (curl timeout) when a request times out', async () => {
    const s = stubDeps([timeoutError()]);
    const status = await runPipeline('https://youtu.be/x', 'http://localhost:8080', s.deps);
    assert.equal(status, 28, `a timeout must exit with curl's 28, got ${status}`);
    assert.ok(s.err[0]?.startsWith('curl: (28)'), `the timeout must be reported curl-style, got: ${s.err[0]}`);
  });

  it('keeps polling through a malformed poll body (shell sed yielded empty fields)', async () => {
    const s = stubDeps([
      { status: 201, text: '{"jobId":"job-1"}' },
      { status: 200, text: 'garbage' },
      { status: 200, text: '{"status":"done","stage":null,"error":null}' },
    ]);
    const status = await runPipeline('https://youtu.be/x', 'http://localhost:8080', s.deps);
    assert.equal(status, 0, `a malformed poll body must not stop the polling, got ${status}`);
    assert.equal(s.polls[0], '\rstatus=       stage=—           ', 'empty fields must render like the shell');
  });
});
