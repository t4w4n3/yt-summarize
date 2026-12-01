// Metrics report task — forwards the mise usage_* flags to the Tempo
// report (scripts/metrics-report.ts) and propagates its exit code.
// Unlike the former JSONL task it needs no metric of its own: mise's
// native OpenTelemetry export already records this invocation.
import { listKnownTasks, runMetricsReport as runTempoReport } from './metrics-report.ts';

export interface MetricsTaskDeps {
  runReport: (args: string[]) => Promise<number>;
}

/** Forwards the mise usage_* flags to metrics-report args. */
export function resolveMetricsArgs(env: Record<string, string | undefined>): string[] {
  const args: string[] = [];
  if (env.usage_since !== undefined && env.usage_since !== '') args.push('--since', env.usage_since);
  if (env.usage_all === 'true') args.push('--all');
  if (env.usage_json === 'true') args.push('--json');
  if (env.usage_unused === 'true') args.push('--unused');
  if (env.usage_help === 'true') args.push('--help');
  return args;
}

/** Runs the report and returns its exit code. */
export async function runMetricsReport(args: string[], deps: MetricsTaskDeps): Promise<number> {
  return deps.runReport(args);
}

/** Real deps for the mise task (Tempo report in-process). */
export function createDefaultDeps(root: string): MetricsTaskDeps {
  return {
    runReport: (args) =>
      runTempoReport(args, {
        fetchJson: async (url) => {
          const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
          if (!res.ok) throw new Error(`Tempo search failed: HTTP ${res.status}`);
          return (await res.json()) as unknown;
        },
        print: (line) => console.log(line),
        printErr: (line) => console.error(line),
        knownTasks: () => listKnownTasks(root),
        tempoUrl: process.env.TEMPO_URL ?? 'http://127.0.0.1:3200',
        now: () => new Date(),
      }),
  };
}
