#!/usr/bin/env node
//MISE description="Full gate: doctor + lint + test + security"
import { join } from 'node:path';
import { createDefaultDeps, runCheck } from '../../scripts/check.ts';
import { startMetrics } from '../../scripts/metrics.ts';

const ROOT = process.env.MISE_PROJECT_ROOT ?? join(import.meta.dirname, '..', '..');
process.chdir(ROOT);

const metrics = startMetrics('check', process.argv.slice(2));
let exitCode = 0;
try {
  exitCode = runCheck(createDefaultDeps(ROOT));
} finally {
  metrics.end(exitCode);
}
process.exit(exitCode);
