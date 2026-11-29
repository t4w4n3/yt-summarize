#!/usr/bin/env node
//MISE description="Follow container logs (default: app + worker)"
//USAGE arg "[service]" help="Compose service name(s), space-separated" default="app worker"
import { join } from 'node:path';
import { createDefaultDeps, resolveLogsOptions, runLogs } from '../../scripts/logs.ts';
import { startMetrics } from '../../scripts/metrics.ts';

const ROOT = process.env.MISE_PROJECT_ROOT ?? join(import.meta.dirname, '..', '..');
process.chdir(ROOT);

const metrics = startMetrics('logs', process.argv.slice(2));
let exitCode = 0;
try {
  exitCode = runLogs(resolveLogsOptions(process.env), createDefaultDeps(ROOT));
} finally {
  metrics.end(exitCode);
}
process.exit(exitCode);
