/**
 * Integration tests for the pipeline mise task (.mise/tasks/pipeline.ts).
 *
 * Drives the real task via the real node binary against a local HTTP
 * server that mimics POST /api/summarize + GET /api/jobs/:id. The real
 * stack stays manual (`mise run pipeline <url>`).
 *
 * Category: integration — real subprocess (node task + fetch), fake API.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';

const ROOT = path.join(import.meta.dirname, '..', '..');

interface FakeApi {
  port: number;
  requests: Array<{ method: string; url: string; body: string }>;
  submitStatus: number;
  submitBody: string;
  polls: Array<{ status: number; body: string }>;
  close: () => Promise<void>;
}

let server: FakeApi | undefined;
let fixtureRoot: string | undefined;

async function startFakeApi(): Promise<FakeApi> {
  const requests: FakeApi['requests'] = [];
  const api = {} as FakeApi;
  const httpServer = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(chunk as Buffer));
    req.on('end', () => {
      requests.push({ method: req.method ?? '', url: req.url ?? '', body: Buffer.concat(chunks).toString('utf8') });
      res.setHeader('Content-Type', 'application/json');
      if (req.method === 'POST' && req.url === '/api/summarize') {
        res.statusCode = api.submitStatus;
        res.end(api.submitBody);
        return;
      }
      if (req.method === 'GET' && req.url?.startsWith('/api/jobs/')) {
        const next = api.polls.shift() ?? { status: 200, body: '{"status":"done","stage":null,"error":null}' };
        res.statusCode = next.status;
        res.end(next.body);
        return;
      }
      res.statusCode = 404;
      res.end('{"error":"not found"}');
    });
  });
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const address = httpServer.address();
  api.port = typeof address === 'object' && address !== null ? address.port : 0;
  api.requests = requests;
  api.submitStatus = 201;
  api.submitBody = '{"jobId":"job-42"}';
  api.polls = [];
  api.close = () => new Promise((resolve) => httpServer.close(() => resolve()));
  server = api;
  return api;
}

afterEach(async () => {
  if (server !== undefined) await server.close();
  server = undefined;
  if (fixtureRoot !== undefined) {
    try {
      fs.rmSync(fixtureRoot, { recursive: true, force: true });
    } catch {}
  }
  fixtureRoot = undefined;
});

function makeRoot(): string {
  fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pipeline-task-'));
  return fixtureRoot;
}

// Async spawn: the fake API server lives in this process, so a blocking
// spawnSync would freeze the event loop and the server could never answer.
async function runTask(
  port: number,
  extraEnv: Record<string, string> = {},
): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(ROOT, '.mise', 'tasks', 'pipeline.ts')], {
      cwd: ROOT,
      env: {
        ...process.env,
        MISE_PROJECT_ROOT: makeRoot(),
        MISE_METRICS: '0',
        PORT: String(port),
        usage_url: 'https://youtu.be/dQw4w9WgXcQ',
        ...extraEnv,
      },
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('pipeline task timed out after 30s'));
    }, 30_000);
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (status) => {
      clearTimeout(timer);
      resolve({ status, stdout, stderr });
    });
  });
}

describe('pipeline task — happy path', () => {
  it('submits, polls to done and prints the download link', async () => {
    const api = await startFakeApi();
    api.polls = [
      { status: 200, body: '{"status":"running","stage":"downloading","error":null}' },
      { status: 200, body: '{"status":"done","stage":"summarizing","error":null}' },
    ];
    const run = await runTask(api.port);
    assert.equal(run.status, 0, `exit code must be 0, got ${run.status}; stdout: ${run.stdout}; stderr: ${run.stderr}`);
    assert.equal(api.requests[0]?.method, 'POST');
    assert.equal(api.requests[0]?.url, '/api/summarize');
    assert.equal(api.requests[0]?.body, '{"url":"https://youtu.be/dQw4w9WgXcQ"}');
    assert.ok(
      api.requests.slice(1).every((r) => r.url === '/api/jobs/job-42'),
      'every poll must target the submitted job',
    );
    assert.ok(
      run.stdout.includes('Submitted job job-42 — polling (Ctrl-C to stop watching; the job keeps running)...'),
      `the submitted line must name the job, got: ${run.stdout}`,
    );
    assert.ok(run.stdout.includes('\rstatus=running stage=downloading '), 'the live poll line must be printed');
    assert.ok(
      run.stdout.includes(`Done. Markdown download: http://localhost:${api.port}/api/jobs/job-42/result.md`),
      'the download link must point at the result',
    );
    assert.ok(
      run.stdout.includes(`Open the app:           http://localhost:${api.port}`),
      'the app link must close the report',
    );
  });
});

describe('pipeline task — failures', () => {
  it('reports a failed job on stderr and exits 1', async () => {
    const api = await startFakeApi();
    api.polls = [{ status: 200, body: '{"status":"failed","stage":"downloading","error":"network down"}' }];
    const run = await runTask(api.port);
    assert.equal(run.status, 1, `a failed job must exit 1, got ${run.status}`);
    assert.ok(run.stderr.includes('Job failed: network down'), `the job error must reach stderr, got: ${run.stderr}`);
  });

  it('exits 22 when the submit is rejected with an HTTP error', async () => {
    const api = await startFakeApi();
    api.submitStatus = 400;
    api.submitBody = '{"error":"Invalid YouTube URL."}';
    const run = await runTask(api.port);
    assert.equal(run.status, 22, `an HTTP error must exit 22, got ${run.status}`);
    assert.ok(run.stderr.includes('curl: (22) The requested URL returned error: 400'), `got: ${run.stderr}`);
  });

  it('exits 1 with the raw response when the submit carries no jobId', async () => {
    const api = await startFakeApi();
    api.submitStatus = 200;
    api.submitBody = '{"error":"Invalid YouTube URL."}';
    const run = await runTask(api.port);
    assert.equal(run.status, 1, `a jobId-less response must exit 1, got ${run.status}`);
    assert.ok(run.stderr.includes('Unexpected response: {"error":"Invalid YouTube URL."}'), `got: ${run.stderr}`);
  });

  it('exits 7 when the stack is unreachable', async () => {
    const api = await startFakeApi();
    const port = api.port;
    await api.close();
    server = undefined;
    const run = await runTask(port);
    assert.equal(run.status, 7, `a connection failure must exit 7, got ${run.status}`);
    assert.ok(run.stderr.includes('curl: (7)'), `the failure must be reported curl-style, got: ${run.stderr}`);
  });

  it('prints the usage when no URL is given', async () => {
    const api = await startFakeApi();
    const run = await runTask(api.port, { usage_url: '' });
    assert.equal(run.status, 1, `a missing URL must exit 1, got ${run.status}`);
    assert.ok(run.stderr.includes('Usage: mise run pipeline <url>'), `got: ${run.stderr}`);
    assert.equal(api.requests.length, 0, 'no request must be made without a URL');
  });
});
