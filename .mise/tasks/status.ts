#!/usr/bin/env node
//MISE description="Show the stack's container status"
//MISE alias="ps"
import { join } from 'node:path';
import { startMetrics } from '../../scripts/metrics.ts';
import { createDefaultDeps, runStatus } from '../../scripts/status.ts';

const ROOT = process.env.MISE_PROJECT_ROOT ?? join(import.meta.dirname, '..', '..');
process.chdir(ROOT);

const metrics = startMetrics('status', process.argv.slice(2));
let exitCode = 0;
try {
  exitCode = runStatus(createDefaultDeps(ROOT));
} finally {
  metrics.end(exitCode);
}
process.exit(exitCode);
