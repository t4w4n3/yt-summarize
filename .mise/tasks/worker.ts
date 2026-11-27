#!/usr/bin/env node
//MISE description="Run the pipeline worker locally (no container) for worker/DB iteration"
//USAGE flag "-d --data-dir <dir>" help="Jobs SQLite directory" default=".local/data" env="DATA_DIR"
//USAGE flag "-a --artifacts-dir <dir>" help="Artifacts directory" default=".local/artifacts" env="ARTIFACTS_DIR"
import { join } from 'node:path';
import { startMetrics } from '../../scripts/metrics.ts';
import { createDefaultDeps, resolveWorkerOptions, runWorker } from '../../scripts/worker.ts';

const ROOT = process.env.MISE_PROJECT_ROOT ?? join(import.meta.dirname, '..', '..');
process.chdir(ROOT);

const metrics = startMetrics('worker', process.argv.slice(2));
let exitCode = 0;
try {
  exitCode = await runWorker(resolveWorkerOptions(process.env), createDefaultDeps(ROOT));
} catch (error) {
  console.error(error);
  exitCode = 1;
} finally {
  metrics.end(exitCode);
}
process.exit(exitCode);
