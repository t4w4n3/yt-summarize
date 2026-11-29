#!/usr/bin/env node
//MISE description="Report mise task usage metrics from .local/mise-metrics.jsonl"
//USAGE flag "--since <since>" help="Only records at or after date (e.g. 30d or 2026-08-01)"
//USAGE flag "--all" help="Include nested + hk/ci calls (default: human top-level only)"
//USAGE flag "--json" help="Output JSON instead of table"
//USAGE flag "--unused" help="Also list known tasks with zero calls in window"
//USAGE flag "--caller <caller>" help="Filter by caller (human|hk|ci)"
//USAGE flag "--include-nested" help="Include nested calls (keep caller filter)"
//USAGE flag "--help -h" help="Show help"
import { join } from 'node:path';
import { createDefaultDeps, resolveMetricsArgs, runMetricsReport } from '../../scripts/metrics-task.ts';

const ROOT = process.env.MISE_PROJECT_ROOT ?? join(import.meta.dirname, '..', '..');
process.chdir(ROOT);

process.exit(runMetricsReport(resolveMetricsArgs(process.env), createDefaultDeps(ROOT)));
