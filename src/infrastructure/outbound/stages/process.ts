import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { StageError } from '../../../application/errors.ts';
import type { StageContext as AppStageContext } from '../../../application/ports/stage-ports.ts';

export type { StageContext as AppStageContext } from '../../../application/ports/stage-ports.ts';
export { StageError };

/**
 * Per-stage inputs shared by every pipeline stage. `jobDir` and `logPath`
 * are always provided by the pipeline; `signal` carries job cancellation,
 * `onHeartbeat` keeps the SQLite lease alive during long subprocesses.
 */
export interface StageContext extends AppStageContext {
  /** ISO 639-1 code for the summary output language (summarize stage only). */
  lang?: string;
}

export interface RunProcessOptions {
  cwd?: string;
  env?: Record<string, string>;
  timeoutMs?: number;
  logPath?: string;
  /** Per-job cap in bytes on the stage log file (default MAX_STAGE_LOG_BYTES). */
  logMaxBytes?: number;
  inputPath?: string;
  stage?: string;
  onHeartbeat?: () => void;
  signal?: AbortSignal;
}

/**
 * Upper bound on waiting for the stage log to flush when a subprocess settles.
 * The log is best-effort, so a stuck flush must never hold a stage (and with it
 * the worker's single queue) hostage.
 */
const LOG_CLOSE_TIMEOUT_MS = 5000;

/** Per-stream cap (stdout and stderr) on child output held in memory. */
const MAX_STREAM_BYTES = 25 * 1024 * 1024;

/** Default per-job cap on the stage log file (1 MiB, mirrors MAX_STAGE_LOG_BYTES). */
export const MAX_STAGE_LOG_BYTES = 1 * 1024 * 1024;

export interface ProcessResult {
  code: number | null;
  signal: string | null;
  stdout: string;
  stderr: string;
  durationMs: number;
}

export function runProcess(command: string, args: string[], options: RunProcessOptions = {}): Promise<ProcessResult> {
  const {
    cwd,
    env,
    timeoutMs = 600000,
    logPath,
    logMaxBytes = MAX_STAGE_LOG_BYTES,
    inputPath,
    stage = 'pipeline',
    onHeartbeat,
    signal,
  } = options;
  if (signal?.aborted) {
    return Promise.reject(new StageError(`${stage} was cancelled.`, stage));
  }
  return new Promise<ProcessResult>((resolve, reject) => {
    // yt-dlp/ffmpeg parse untrusted media and must never inherit the paid-stage
    // credential (the env-var fallback in secrets/openrouter.ts reads it from
    // process.env; the podman-secret path does not set it, but children of a
    // locally-run worker could still see it). Strip it from the child env.
    const childEnv = { ...process.env, ...env };
    delete childEnv.OPENROUTER_API_KEY;
    const child = spawn(command, args, { cwd, env: childEnv, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const started = Date.now();
    let heartbeatTimer: NodeJS.Timeout | undefined;
    let timeout: NodeJS.Timeout | undefined;
    const log = logPath ? fs.createWriteStream(logPath, { flags: 'a' }) : null;
    // Stage logs are best-effort: the job directory can disappear under the
    // stream (operator wiping a volume, a caller cleaning up), and an
    // unhandled 'error' event would take the whole worker down.
    log?.on('error', () => {});
    // Per-job log cap: the file is shared by every stage of the job (and
    // across retries), so count the bytes already on disk and drop output
    // past the cap instead of letting stage.log grow without bound.
    let logRemaining = logMaxBytes;
    if (logPath) {
      try {
        logRemaining = Math.max(0, logMaxBytes - fs.statSync(logPath).size);
      } catch {}
    }
    const writeLog = (text: string): void => {
      if (!log || logRemaining <= 0) return;
      const buf = Buffer.from(text);
      const slice = buf.length > logRemaining ? buf.subarray(0, logRemaining) : buf;
      logRemaining -= slice.length;
      log.write(slice);
    };
    /** Resolves once the log stream is closed, so callers can safely delete the job dir. */
    const closeLog = (): Promise<void> => {
      // A stream that already closed (open failed, autoDestroy) never emits
      // 'close' again: waiting for it would cost the full bound on every job.
      if (!log || log.closed) return Promise.resolve();
      return new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, LOG_CLOSE_TIMEOUT_MS).unref();
        log.once('close', () => {
          clearTimeout(timer);
          resolve();
        });
        log.end();
      });
    };
    const finish = ((fn: (value: never) => void, value: never) => {
      if (settled) return;
      settled = true;
      if (timeout !== undefined) clearTimeout(timeout);
      if (heartbeatTimer !== undefined) clearInterval(heartbeatTimer);
      signal?.removeEventListener('abort', onAbort);
      // Settle only after the log is flushed and closed: the promise is the
      // caller's signal that the job directory is no longer in use.
      void closeLog().then(() => fn(value));
    }) as unknown as {
      (fn: (value: ProcessResult) => void, value: ProcessResult): void;
      (fn: (error: Error) => void, error: Error): void;
    };
    heartbeatTimer = setInterval(() => onHeartbeat?.(), 10000);
    timeout = setTimeout(() => {
      child.kill('SIGTERM');
      setTimeout(() => child.kill('SIGKILL'), 3000).unref();
      finish(reject, new StageError(`${stage} timed out after ${Math.round(timeoutMs / 60000)} minutes.`, stage));
    }, timeoutMs);
    const onAbort = () => {
      child.kill('SIGTERM');
      setTimeout(() => child.kill('SIGKILL'), 3000).unref();
      finish(reject, new StageError(`${stage} was cancelled.`, stage));
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });

    writeLog(`\n$ ${command} ${args.map((arg) => JSON.stringify(arg)).join(' ')}\n`);
    child.stdout.on('data', (chunk: Buffer) => {
      const text = chunk.toString();
      stdout += text;
      if (stdout.length > MAX_STREAM_BYTES) {
        child.kill('SIGTERM');
        finish(reject, new StageError(`${stage} produced too much output.`, stage));
      }
      writeLog(text);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      const text = chunk.toString();
      stderr += text;
      if (stderr.length > MAX_STREAM_BYTES) {
        child.kill('SIGTERM');
        finish(reject, new StageError(`${stage} produced too much output.`, stage));
      }
      writeLog(text);
    });
    child.on('error', (error: Error) =>
      finish(reject, new StageError(`${stage} could not start: ${error.message}`, stage)),
    );
    child.on('close', (code, exitSignal) => {
      if (settled) return;
      const result: ProcessResult = { code, signal: exitSignal, stdout, stderr, durationMs: Date.now() - started };
      if (code === 0) return finish(resolve, result);
      const detail = (stderr || stdout).trim().split('\n').slice(-8).join('\n');
      finish(
        reject,
        new StageError(
          `${stage} failed${code == null ? ` (${exitSignal || 'terminated'})` : ` with exit code ${code}`}.`,
          stage,
          detail,
        ),
      );
    });

    if (inputPath) {
      const input = fs.createReadStream(inputPath);
      input.on('error', (error) => {
        child.stdin.destroy(error);
      });
      input.pipe(child.stdin);
    } else {
      child.stdin.end();
    }
  });
}
