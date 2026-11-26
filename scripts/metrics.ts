// Shared helper for mise task metrics — imported by TypeScript tasks.
// Appends one JSONL line to .local/mise-metrics.jsonl (best-effort, silent).
// The shell tasks keep using scripts/metrics.sh until they are migrated;
// both writers produce the same format, which scripts/metrics-report.ts reads.
//
// Usage in a TS task:
//   const metrics = startMetrics('task-name', process.argv.slice(2));
//   try { ... } finally { metrics.end(process.exitCode ?? 0); }
//
// Opt-out: MISE_METRICS=0
// Caller tagging: METRICS_CALLER=hk (set by hk.pkl), CI=1, or auto-detected via ppid.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { dirname, join } from 'node:path';

export interface MetricRecordInput {
  ts: string;
  task: string;
  argv: string[];
  durMs: number;
  exit: number;
  caller: string;
  parent: string;
  isNested: boolean;
}

/** Serializes one record exactly as the JSONL reader expects it. */
export function buildMetricRecord(input: MetricRecordInput): string {
  return JSON.stringify({
    ts: input.ts,
    task: input.task,
    argv: input.argv,
    dur_ms: input.durMs,
    exit: input.exit,
    caller: input.caller,
    parent: input.parent,
    is_nested: input.isNested,
  });
}

const CI_ENV_VARS = ['CI', 'GITHUB_ACTIONS', 'GITLAB_CI'] as const;

/** Caller precedence: explicit env > CI env > hk parent process > human. */
export function detectCaller(env: Record<string, string | undefined>, parentCmdline: string): string {
  const explicit = env.METRICS_CALLER;
  if (explicit !== undefined && explicit.trim() !== '') return explicit;
  if (
    CI_ENV_VARS.some((name) => {
      const value = env[name];
      return value !== undefined && value.trim() !== '';
    })
  ) {
    return 'ci';
  }
  if (/(^|[ /])hk([ /]|$)/.test(parentCmdline)) return 'hk';
  return 'human';
}

/** Parent propagation: first caller wins (top-level). */
export function resolveParent(task: string, envParent: string | undefined): { parent: string; isNested: boolean } {
  if (envParent === undefined || envParent === '') return { parent: task, isNested: false };
  return { parent: envParent, isNested: envParent !== task };
}

/** Metrics file location: METRICS_FILE override, else <root>/.local/mise-metrics.jsonl. */
export function metricsFilePath(rootDir: string, env: Record<string, string | undefined>): string {
  const override = env.METRICS_FILE;
  if (override !== undefined && override !== '') return override;
  return join(rootDir, '.local', 'mise-metrics.jsonl');
}

/**
 * Appends one line under a bounded flock (1 s wait); falls back to a direct
 * append when flock is unavailable or the wait expires. Best-effort: metrics
 * must never fail the task, so every error is swallowed.
 */
export function appendMetricRecord(filePath: string, line: string): void {
  try {
    fs.mkdirSync(dirname(filePath), { recursive: true });
    const lockPath = join(dirname(filePath), 'metrics.lock');
    const flocked = spawnSync('flock', ['-w', '1', lockPath, 'sh', '-c', 'cat >> "$1"', '--', filePath], {
      input: `${line}\n`,
      encoding: 'utf8',
      timeout: 5000,
    });
    if (flocked.error === undefined && flocked.status === 0) return;
    fs.appendFileSync(filePath, `${line}\n`, 'utf8');
  } catch {}
}

export interface StartMetricsOptions {
  rootDir?: string;
  env?: Record<string, string | undefined>;
  now?: () => number;
}

/** Reads the parent process command line (Linux /proc), '' when unreadable. */
function parentCmdline(): string {
  try {
    return fs.readFileSync(`/proc/${process.ppid}/cmdline`, 'utf8').split('\0').filter(Boolean).join(' ');
  } catch {
    return '';
  }
}

/** Starts a metric measurement; call `end(exitCode)` in a finally block. */
export function startMetrics(
  task: string,
  argv: string[],
  options: StartMetricsOptions = {},
): { end: (exitCode: number) => void } {
  const env = options.env ?? process.env;
  const now = options.now ?? Date.now;
  const startedAt = now();
  const { parent, isNested } = resolveParent(task, env.METRICS_PARENT);
  let ended = false;
  return {
    end(exitCode: number): void {
      if (ended) return;
      ended = true;
      try {
        if (env.MISE_METRICS === '0') return;
        const endedAt = now();
        const file = metricsFilePath(options.rootDir ?? process.cwd(), env);
        const line = buildMetricRecord({
          ts: new Date(endedAt).toISOString(),
          task,
          argv,
          durMs: Math.max(0, endedAt - startedAt),
          exit: exitCode,
          caller: detectCaller(env, parentCmdline()),
          parent,
          isNested,
        });
        appendMetricRecord(file, line);
      } catch {}
    },
  };
}
