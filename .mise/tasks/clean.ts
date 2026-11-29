#!/usr/bin/env node
//MISE description="Stop the stack and DELETE all data (jobs DB + artifacts)"
//USAGE flag "-y --yes" help="Skip the confirmation prompt"
import { join } from 'node:path';
import { createDefaultDeps, resolveCleanOptions, runClean } from '../../scripts/clean.ts';
import { startMetrics } from '../../scripts/metrics.ts';

const ROOT = process.env.MISE_PROJECT_ROOT ?? join(import.meta.dirname, '..', '..');
process.chdir(ROOT);

const metrics = startMetrics('clean', process.argv.slice(2));
let exitCode = 0;
try {
  exitCode = await runClean(resolveCleanOptions(process.env), createDefaultDeps(ROOT));
} finally {
  metrics.end(exitCode);
}
process.exit(exitCode);
