#!/usr/bin/env node
//MISE description="Stop the stack (keeps the jobs DB and artifacts volumes)"
//MISE alias="stop"
import { join } from 'node:path';
import { createDefaultDeps, runDown } from '../../scripts/down.ts';
import { startMetrics } from '../../scripts/metrics.ts';

const ROOT = process.env.MISE_PROJECT_ROOT ?? join(import.meta.dirname, '..', '..');
process.chdir(ROOT);

const metrics = startMetrics('down', process.argv.slice(2));
let exitCode = 0;
try {
  exitCode = runDown(createDefaultDeps(ROOT));
} finally {
  metrics.end(exitCode);
}
process.exit(exitCode);
