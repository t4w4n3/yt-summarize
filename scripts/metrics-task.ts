// Metrics report task — TypeScript port of .mise/tasks/metrics.sh.
// Forwards the mise usage_* flags to `node scripts/metrics-report.ts`
// and propagates its exit code. Unlike most tasks it records no metric
// itself (the shell version did not either).
import { spawnSync } from 'node:child_process';

export interface MetricsTaskDeps {
  runReport: (args: string[]) => number;
}

/** Forwards the mise usage_* flags to metrics-report.ts args. */
export function resolveMetricsArgs(env: Record<string, string | undefined>): string[] {
  const args: string[] = [];
  if (env.usage_since !== undefined && env.usage_since !== '') args.push('--since', env.usage_since);
  if (env.usage_all === 'true') args.push('--all');
  if (env.usage_json === 'true') args.push('--json');
  if (env.usage_unused === 'true') args.push('--unused');
  if (env.usage_caller !== undefined && env.usage_caller !== '') args.push('--caller', env.usage_caller);
  if (env.usage_include_nested === 'true') args.push('--include-nested');
  if (env.usage_help === 'true') args.push('--help');
  return args;
}

/** Runs the report and returns its exit code. */
export function runMetricsReport(args: string[], deps: MetricsTaskDeps): number {
  return deps.runReport(args);
}

/** Real deps for the mise task (metrics-report subprocess). */
export function createDefaultDeps(root: string): MetricsTaskDeps {
  return {
    runReport: (args) =>
      spawnSync('node', ['scripts/metrics-report.ts', ...args], { cwd: root, stdio: 'inherit' }).status ?? 1,
  };
}
