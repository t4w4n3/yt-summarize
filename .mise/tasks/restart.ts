#!/usr/bin/env node
//MISE description="Restart a service (default: worker)"
//USAGE arg "[service]" help="Compose service name" default="worker"
import { join } from 'node:path';
import { startMetrics } from '../../scripts/metrics.ts';
import { createDefaultDeps, resolveRestartOptions, runRestart } from '../../scripts/restart.ts';

const ROOT = process.env.MISE_PROJECT_ROOT ?? join(import.meta.dirname, '..', '..');
process.chdir(ROOT);

const metrics = startMetrics('restart', process.argv.slice(2));
let exitCode = 0;
try {
  exitCode = runRestart(resolveRestartOptions(process.env), createDefaultDeps(ROOT));
} finally {
  metrics.end(exitCode);
}
process.exit(exitCode);
