// DevEx telemetry report — reads mise task runs from Grafana Tempo
// (native mise OpenTelemetry export) and aggregates them per task.
//
// The Tempo search API returns traces whose spans carry the mise
// attributes (mise.task.name, mise.task.args, mise.task.skipped,
// process.exit.code). This module maps those spans to records and
// aggregates them like the former JSONL reader did.
//
// No direct I/O in the pure helpers — fetch and printing live in
// runMetricsReport / main, wired with real deps by the mise task.
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

export interface MetricRecord {
  ts: string;
  task: string;
  argv: string[];
  dur_ms: number;
  exit: number;
  skipped: boolean;
}

export interface TaskAggregate {
  task: string;
  calls: number;
  lastUsed: string | null;
  avgDurMs: number | null;
  failCount: number;
  failRate: number;
}

type AnyValue = { stringValue?: string; intValue?: string; boolValue?: boolean; doubleValue?: number };

function attrMap(span: Record<string, unknown>): Map<string, unknown> {
  const out = new Map<string, unknown>();
  const attrs = span.attributes;
  if (!Array.isArray(attrs)) return out;
  for (const attr of attrs) {
    if (typeof attr !== 'object' || attr === null) continue;
    const { key, value } = attr as { key?: unknown; value?: AnyValue };
    if (typeof key !== 'string') continue;
    if (value?.stringValue !== undefined) out.set(key, value.stringValue);
    else if (value?.intValue !== undefined) out.set(key, Number(value.intValue));
    else if (value?.boolValue !== undefined) out.set(key, value.boolValue);
    else if (value?.doubleValue !== undefined) out.set(key, value.doubleValue);
  }
  return out;
}

/** Trace IDs of a Tempo /api/search payload, deduplicated, in order. */
export function tempoSearchTraceIds(payload: unknown): string[] {
  if (typeof payload !== 'object' || payload === null) return [];
  const traces = (payload as { traces?: unknown }).traces;
  if (!Array.isArray(traces)) return [];
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const trace of traces) {
    if (typeof trace !== 'object' || trace === null) continue;
    const id = (trace as { traceID?: unknown }).traceID;
    if (typeof id === 'string' && id !== '' && !seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  }
  return ids;
}

/**
 * Maps a full Tempo trace (/api/v2/traces/{id}) to one record per
 * mise task span. Root run spans, setup spans and any span without
 * mise.task.name are ignored — only task spans count as calls.
 * Search results alone are not enough: Tempo search only returns the
 * queried attribute per span, so exit codes, skipped flags and
 * arguments require the full trace.
 */
export function tempoTraceToRecords(payload: unknown): MetricRecord[] {
  if (typeof payload !== 'object' || payload === null) return [];
  const trace = (payload as { trace?: unknown }).trace;
  if (typeof trace !== 'object' || trace === null) return [];
  const resourceSpans = (trace as { resourceSpans?: unknown }).resourceSpans;
  if (!Array.isArray(resourceSpans)) return [];
  const out: MetricRecord[] = [];
  for (const resourceSpan of resourceSpans) {
    if (typeof resourceSpan !== 'object' || resourceSpan === null) continue;
    const scopeSpans = (resourceSpan as { scopeSpans?: unknown }).scopeSpans;
    if (!Array.isArray(scopeSpans)) continue;
    for (const scopeSpan of scopeSpans) {
      if (typeof scopeSpan !== 'object' || scopeSpan === null) continue;
      const spans = (scopeSpan as { spans?: unknown }).spans;
      if (!Array.isArray(spans)) continue;
      for (const rawSpan of spans) {
        if (typeof rawSpan !== 'object' || rawSpan === null) continue;
        const span = rawSpan as Record<string, unknown>;
        const attrs = attrMap(span);
        const task = attrs.get('mise.task.name');
        if (typeof task !== 'string' || task === '') continue;
        const startNs = span.startTimeUnixNano;
        const endNs = span.endTimeUnixNano;
        const startMs =
          typeof startNs === 'string' ? Number(startNs) / 1e6 : typeof startNs === 'number' ? startNs / 1e6 : 0;
        const endMs = typeof endNs === 'string' ? Number(endNs) / 1e6 : typeof endNs === 'number' ? endNs / 1e6 : 0;
        const durationMs = Math.max(0, endMs - startMs);
        const exitCode = attrs.get('process.exit.code');
        const args = attrs.get('mise.task.args');
        out.push({
          ts: new Date(startMs).toISOString(),
          // mise names file tasks with their extension ("lint-js.ts");
          // the canonical task name drops it.
          task: task.replace(/\.(?:ts|sh)$/, ''),
          argv: typeof args === 'string' && args !== '' ? [args] : [],
          dur_ms: durationMs,
          exit: typeof exitCode === 'number' && Number.isFinite(exitCode) ? exitCode : 0,
          skipped: attrs.get('mise.task.skipped') === true,
        });
      }
    }
  }
  return out;
}

export interface AggregateOptions {
  includeSkipped?: boolean;
}

/**
 * Aggregate records by task. Skipped (cache-hit) spans are excluded
 * unless includeSkipped is set — they are not real calls.
 * Sorted by calls descending, then task name ascending.
 */
export function aggregateByTask(records: MetricRecord[], options: AggregateOptions = {}): TaskAggregate[] {
  const includeSkipped = options.includeSkipped ?? false;
  const map = new Map<
    string,
    { calls: number; lastUsedMs: number; lastUsed: string; sumDur: number; failCount: number }
  >();

  for (const r of records) {
    if (r.skipped && !includeSkipped) continue;
    const ms = Date.parse(r.ts);
    const existing = map.get(r.task);
    if (!existing) {
      map.set(r.task, {
        calls: 1,
        lastUsedMs: ms,
        lastUsed: r.ts,
        sumDur: r.dur_ms,
        failCount: r.exit === 0 ? 0 : 1,
      });
    } else {
      existing.calls += 1;
      existing.sumDur += r.dur_ms;
      if (ms > existing.lastUsedMs) {
        existing.lastUsedMs = ms;
        existing.lastUsed = r.ts;
      }
      if (r.exit !== 0) existing.failCount += 1;
    }
  }

  const aggregates: TaskAggregate[] = [];
  for (const [task, v] of map) {
    aggregates.push({
      task,
      calls: v.calls,
      lastUsed: v.lastUsed,
      avgDurMs: v.calls > 0 ? v.sumDur / v.calls : null,
      failCount: v.failCount,
      failRate: v.calls > 0 ? v.failCount / v.calls : 0,
    });
  }

  aggregates.sort((a, b) => {
    if (b.calls !== a.calls) return b.calls - a.calls;
    return a.task.localeCompare(b.task);
  });

  return aggregates;
}

/** Find known tasks with zero calls in the aggregates. */
export function findUnusedTasks(aggregates: TaskAggregate[], knownTasks: string[]): string[] {
  const seen = new Set(aggregates.map((a) => a.task));
  return knownTasks.filter((t) => !seen.has(t));
}

/**
 * Every mise task name, shell or TypeScript. A name present as both
 * `.sh` and `.ts` during a migration counts once.
 */
export function listKnownTasks(rootDir: string): string[] {
  try {
    const dir = join(rootDir, '.mise/tasks');
    const names = new Set<string>();
    for (const entry of readdirSync(dir)) {
      if (entry.endsWith('.sh')) names.add(entry.slice(0, -3));
      else if (entry.endsWith('.ts')) names.add(entry.slice(0, -3));
    }
    return [...names].sort();
  } catch {
    return [];
  }
}

export function formatTable(aggregates: TaskAggregate[]): string {
  if (aggregates.length === 0) return 'No mise task runs in Tempo yet.';
  const header = `${'task'.padEnd(20)} ${'calls'.padStart(5)}  ${'lastUsed'.padEnd(24)} ${'avg'.padStart(7)}  ${'fail%'.padStart(5)}`;
  const sep = '-'.repeat(header.length);
  const rows = aggregates.map((a) => {
    const avg = a.avgDurMs === null ? '  —  ' : `${(a.avgDurMs / 1000).toFixed(1).padStart(5)}s`;
    const fail = `${(a.failRate * 100).toFixed(0).padStart(4)}%`;
    const last = (a.lastUsed ?? '—').slice(0, 24).padEnd(24);
    return `${a.task.padEnd(20)} ${String(a.calls).padStart(5)}  ${last} ${avg}  ${fail}`;
  });
  return [header, sep, ...rows].join('\n');
}

// ── Report arguments ────────────────────────────────────────────────

export interface ReportOptions {
  since: Date | null;
  includeSkipped: boolean;
  format: 'table' | 'json';
  showUnused: boolean;
  knownTasks: string[];
}

export function parseReportArgs(argv: string[]): ReportOptions {
  let since: Date | null = null;
  let includeSkipped = false;
  let format: 'table' | 'json' = 'table';
  let showUnused = false;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--since' || a === '-s') {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${a} expects a value (e.g. 30d or 2026-08-01)`);
      since = parseSinceValue(v);
    } else if (a?.startsWith('--since=')) {
      since = parseSinceValue(a.slice('--since='.length));
    } else if (a === '--all') {
      includeSkipped = true;
    } else if (a === '--json') {
      format = 'json';
    } else if (a === '--unused') {
      showUnused = true;
    } else if (a === '--caller' || a === '--include-nested') {
      throw new Error(
        `${a} is no longer supported: the caller (human/hk/ci) is not tracked by native mise OpenTelemetry`,
      );
    } else if (a === '--help' || a === '-h') {
      throw new Error('help');
    } else {
      throw new Error(`Unknown argument: ${a}`);
    }
  }

  return { since, includeSkipped, format, showUnused, knownTasks: [] };
}

export function parseSinceValue(v: string): Date {
  const trimmed = v.trim();
  const m = /^(\d+)d$/.exec(trimmed);
  if (m) {
    const days = Number(m[1]);
    if (!Number.isFinite(days)) throw new Error(`Invalid --since value: ${v}`);
    return new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  }
  const d = new Date(trimmed);
  if (!Number.isNaN(d.getTime())) return d;
  throw new Error(`Invalid --since value: ${v} (use 30d or YYYY-MM-DD)`);
}

/** Tempo search refuses ranges over 168h: split [start, until] into chunks. */
export function searchWindows(start: Date, until: Date): { start: Date; end: Date }[] {
  const CHUNK_MS = 168 * 60 * 60 * 1000;
  const windows: { start: Date; end: Date }[] = [];
  let cursor = start.getTime();
  const endMs = until.getTime();
  while (cursor < endMs) {
    const chunkEnd = Math.min(cursor + CHUNK_MS, endMs);
    windows.push({ start: new Date(cursor), end: new Date(chunkEnd) });
    cursor = chunkEnd;
  }
  return windows.length > 0 ? windows : [{ start, end: until }];
}

/** Tempo /api/search URL for mise task spans in [since, until]. */
export function buildTempoSearchUrl(baseUrl: string, since: Date | null, until: Date): string {
  const base = baseUrl.replace(/\/+$/, '');
  const url = new URL(`${base}/api/search`);
  url.searchParams.set('q', '{ span.mise.task.name != "" }');
  // Tempo defaults to the last hour without a start; the default window
  // here is the last 30 days (chunked by searchWindows when fetched).
  const start = since ?? new Date(until.getTime() - 30 * 24 * 60 * 60 * 1000);
  // Tempo search takes unix epoch seconds, not RFC3339.
  url.searchParams.set('start', String(Math.floor(start.getTime() / 1000)));
  url.searchParams.set('end', String(Math.floor(until.getTime() / 1000)));
  url.searchParams.set('limit', '10000');
  return url.toString();
}

// ── Runner (I/O) ────────────────────────────────────────────────────

export interface MetricsDeps {
  fetchJson: (url: string) => Promise<unknown>;
  print: (line: string) => void;
  printErr: (line: string) => void;
  knownTasks: () => string[];
  tempoUrl: string;
  now: () => Date;
}

export function printHelp(): void {
  console.log(`mise task metrics — report usage from DevEx telemetry in Grafana Tempo

Usage: mise run metrics [-- <options>]

Options:
  --since <30d|YYYY-MM-DD>  only task runs at or after date (default: last 30 days)
  --all                     include skipped (cache-hit) runs (default: real runs only)
  --json                    output JSON instead of table
  --unused                  also list known tasks with zero calls in the window
  --help, -h                show this help

Requires the obs stack: mise run obs up (Tempo on 127.0.0.1:3200).
Tempo is queried at $TEMPO_URL (default http://127.0.0.1:3200).

Examples:
  mise run metrics
  mise run metrics -- --since 30d
  mise run metrics -- --all --json | jq
  mise run metrics -- --unused --since 90d`);
}

/** Fetches Tempo search results and prints the report. Returns the exit code. */
export async function runMetricsReport(args: string[], deps: MetricsDeps): Promise<number> {
  let opts: ReportOptions;
  try {
    opts = parseReportArgs(args);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (msg === 'help') {
      printHelp();
      return 0;
    }
    deps.printErr(`Error: ${msg}`);
    printHelp();
    return 1;
  }

  const until = deps.now();
  const windowStart = opts.since ?? new Date(until.getTime() - 30 * 24 * 60 * 60 * 1000);
  let traceIds: string[];
  try {
    const payloads = await Promise.all(
      searchWindows(windowStart, until).map((w) => deps.fetchJson(buildTempoSearchUrl(deps.tempoUrl, w.start, w.end))),
    );
    traceIds = [...new Set(payloads.flatMap((p) => tempoSearchTraceIds(p)))];
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    deps.printErr(`Tempo query failed at ${deps.tempoUrl} (${msg}) — is the obs stack up? Run: mise run obs up`);
    return 1;
  }

  // Search only returns the queried attribute per span, so each trace
  // is fetched in full for exit codes, skipped flags and arguments.
  let records: MetricRecord[];
  try {
    const base = deps.tempoUrl.replace(/\/+$/, '');
    const traces = await Promise.all(traceIds.map((id) => deps.fetchJson(`${base}/api/v2/traces/${id}`)));
    records = traces.flatMap((t) => tempoTraceToRecords(t));
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    deps.printErr(`Tempo trace lookup failed at ${deps.tempoUrl} (${msg}) — is the obs stack up? Run: mise run obs up`);
    return 1;
  }
  const aggregates = aggregateByTask(records, { includeSkipped: opts.includeSkipped });

  if (opts.format === 'json') {
    const unused = opts.showUnused ? findUnusedTasks(aggregates, deps.knownTasks()) : undefined;
    const out: Record<string, unknown> = { aggregates };
    if (unused !== undefined) out.unused = unused;
    if (opts.since) out.since = opts.since.toISOString();
    out.includeSkipped = opts.includeSkipped;
    out.totalRecords = records.length;
    deps.print(JSON.stringify(out, null, 2));
    return 0;
  }

  if (aggregates.length === 0) {
    deps.print('No mise task runs in Tempo yet — run some tasks with the obs stack up (mise run obs up).');
    if (opts.showUnused) {
      const unused = findUnusedTasks(aggregates, deps.knownTasks());
      if (unused.length > 0) {
        deps.print(`\nUnused tasks (${unused.length}):`);
        deps.print(unused.join(', '));
      }
    }
    return 0;
  }

  const label: string[] = [];
  if (opts.since) label.push(`since ${opts.since.toISOString().slice(0, 10)}`);
  label.push(opts.includeSkipped ? 'incl. skipped' : 'real runs only');
  deps.print(`Metrics — ${label.join(' · ')} — ${records.length} records → ${aggregates.length} tasks`);
  deps.print(formatTable(aggregates));
  if (opts.showUnused) {
    const known = deps.knownTasks();
    const unused = findUnusedTasks(aggregates, known);
    deps.print('');
    if (unused.length === 0) {
      deps.print(`All ${known.length} known tasks have been used in this window.`);
    } else {
      deps.print(`Unused tasks (${unused.length}/${known.length} known) in this window:`);
      deps.print(unused.join(', '));
    }
  }
  return 0;
}

function main(): void {
  const rootDir = process.cwd();
  void runMetricsReport(process.argv.slice(2), {
    fetchJson: async (url) => {
      const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw new Error(`Tempo search failed: HTTP ${res.status}`);
      return (await res.json()) as unknown;
    },
    print: (line) => console.log(line),
    printErr: (line) => console.error(line),
    knownTasks: () => listKnownTasks(rootDir),
    tempoUrl: process.env.TEMPO_URL ?? 'http://127.0.0.1:3200',
    now: () => new Date(),
  }).then((code) => process.exit(code));
}

// ESM entrypoint guard — run when invoked directly via `node scripts/metrics-report.ts`
const isDirectRun = process.argv[1]?.endsWith('metrics-report.ts');
if (isDirectRun) main();
