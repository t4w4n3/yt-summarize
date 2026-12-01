#!/usr/bin/env node
//MISE description="Report mise task usage from DevEx telemetry in Grafana Tempo (requires: mise run obs up)"
//USAGE flag "--since <since>" help="Only task runs at or after date (e.g. 30d or 2026-08-01)"
//USAGE flag "--all" help="Include skipped (cache-hit) runs (default: real runs only)"
//USAGE flag "--json" help="Output JSON instead of table"
//USAGE flag "--unused" help="Also list known tasks with zero calls in window"
//USAGE flag "--help -h" help="Show help"
import { join } from 'node:path';
import { createDefaultDeps, resolveMetricsArgs, runMetricsReport } from '../../scripts/metrics-task.ts';

const ROOT = process.env.MISE_PROJECT_ROOT ?? join(import.meta.dirname, '..', '..');
process.chdir(ROOT);

process.exit(await runMetricsReport(resolveMetricsArgs(process.env), createDefaultDeps(ROOT)));
