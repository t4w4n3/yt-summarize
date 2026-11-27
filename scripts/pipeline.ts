// Poll a submitted job — TypeScript port of .mise/tasks/pipeline.sh.
// Submits a YouTube URL to the running stack (POST /api/summarize) and
// polls the job until done, printing the live status/stage line.
// The curl exit codes are preserved: 7 connect failure, 22 HTTP error
// (--fail), 28 timeout; JSON parsing replaces the sed extraction.
import { resolveStackPort } from './up.ts';

export const POLL_INTERVAL_MS = 2000;
export const REQUEST_TIMEOUT_MS = 30_000;

export interface HttpResult {
  status: number;
  text: string;
}

export interface HttpRequestInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}

export type HttpRequest = (url: string, init?: HttpRequestInit) => Promise<HttpResult>;

export interface PipelineDeps {
  request: HttpRequest;
  sleep: (ms: number) => void;
  print: (line: string) => void;
  printErr: (line: string) => void;
  pollWrite: (text: string) => void;
}

/** The jobId of a summarize response, or null when it carries none. */
export function extractJobId(responseText: string): string | null {
  try {
    const parsed: unknown = JSON.parse(responseText);
    if (typeof parsed !== 'object' || parsed === null) return null;
    const jobId = (parsed as Record<string, unknown>).jobId;
    return typeof jobId === 'string' && jobId !== '' ? jobId : null;
  } catch {
    return null;
  }
}

/** The stage to display (shell `${STAGE:-—}`). */
export function displayStage(stage: unknown): string {
  return typeof stage === 'string' && stage !== '' ? stage : '—';
}

/** The error to display (shell `${ERROR:-unknown error}`). */
export function displayError(error: unknown): string {
  return typeof error === 'string' && error !== '' ? error : 'unknown error';
}

/** The live poll line (shell `printf '\rstatus=%-6s stage=%-12s'`). */
export function formatPollLine(status: string, stage: string): string {
  return `\rstatus=${status.padEnd(6)} stage=${stage.padEnd(12)}`;
}

/** The stack base URL on localhost (shell `http://localhost:${PORT:-8080}`). */
export function resolveBaseUrl(env: Record<string, string | undefined>): string {
  return `http://localhost:${resolveStackPort(env)}`;
}

interface JobFields {
  status: string;
  stage: unknown;
  error: unknown;
}

/** Parses a poll body; a malformed body yields empty fields (shell sed). */
function parseJobFields(text: string): JobFields {
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== 'object' || parsed === null) return { status: '', stage: undefined, error: undefined };
    const record = parsed as Record<string, unknown>;
    return {
      status: typeof record.status === 'string' ? record.status : '',
      stage: record.stage,
      error: record.error,
    };
  } catch {
    return { status: '', stage: undefined, error: undefined };
  }
}

type RequestOutcome = { result: HttpResult } | { exitCode: number; line: string };

/** Runs one request, mapping fetch/curl failures to curl exit codes. */
async function requestOrError(url: string, init: HttpRequestInit, deps: PipelineDeps): Promise<RequestOutcome> {
  let result: HttpResult;
  try {
    result = await deps.request(url, init);
  } catch (error) {
    if (error instanceof Error && error.name === 'TimeoutError') {
      return { exitCode: 28, line: `curl: (28) Operation timed out after ${REQUEST_TIMEOUT_MS} milliseconds` };
    }
    const cause = (error as { cause?: unknown } | null)?.cause;
    const message = cause instanceof Error ? cause.message : error instanceof Error ? error.message : String(error);
    return { exitCode: 7, line: `curl: (7) ${message}` };
  }
  if (result.status >= 400) {
    return { exitCode: 22, line: `curl: (22) The requested URL returned error: ${result.status}` };
  }
  return { result };
}

/**
 * Submits the URL and polls until the job is done. Returns 0 on success,
 * 1 on a job/response failure, or the curl exit code (7/22/28) on an
 * HTTP-layer failure.
 */
export async function runPipeline(url: string, baseUrl: string, deps: PipelineDeps): Promise<number> {
  const submit = await requestOrError(
    `${baseUrl}/api/summarize`,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url }) },
    deps,
  );
  if (!('result' in submit)) {
    deps.printErr(submit.line);
    return submit.exitCode;
  }
  const jobId = extractJobId(submit.result.text);
  if (jobId === null) {
    deps.printErr(`Unexpected response: ${submit.result.text}`);
    return 1;
  }
  deps.print(`Submitted job ${jobId} — polling (Ctrl-C to stop watching; the job keeps running)...`);
  for (;;) {
    const poll = await requestOrError(`${baseUrl}/api/jobs/${jobId}`, {}, deps);
    if (!('result' in poll)) {
      deps.printErr(poll.line);
      return poll.exitCode;
    }
    const fields = parseJobFields(poll.result.text);
    deps.pollWrite(formatPollLine(fields.status, displayStage(fields.stage)));
    if (fields.status === 'done') break;
    if (fields.status === 'failed') {
      deps.print('');
      deps.printErr(`Job failed: ${displayError(fields.error)}`);
      return 1;
    }
    deps.sleep(POLL_INTERVAL_MS);
  }
  deps.print('');
  deps.print(`Done. Markdown download: ${baseUrl}/api/jobs/${jobId}/result.md`);
  deps.print(`Open the app:           ${baseUrl}`);
  return 0;
}

/** Real deps for the mise task (fetch with a bounded timeout + real sleep). */
export function createDefaultDeps(): PipelineDeps {
  return {
    request: async (url, init) => {
      const response = await fetch(url, {
        method: init?.method ?? 'GET',
        headers: init?.headers,
        body: init?.body,
        redirect: 'manual',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      return { status: response.status, text: await response.text() };
    },
    sleep: (ms) => {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
    },
    print: (line) => console.log(line),
    printErr: (line) => console.error(line),
    pollWrite: (text) => process.stdout.write(text),
  };
}
