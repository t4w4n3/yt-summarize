#!/usr/bin/env node
//MISE description="Run only the stack e2e specs (real API + fake worker against SQLite)"
//MISE alias="test-stack"
import { join } from 'node:path';
import { startMetrics } from '../../scripts/metrics.ts';
import { createDefaultDeps, runTestStack } from '../../scripts/test-stack.ts';

const ROOT = process.env.MISE_PROJECT_ROOT ?? join(import.meta.dirname, '..', '..');
process.chdir(ROOT);

const metrics = startMetrics('test-stack', process.argv.slice(2));
let exitCode = 0;
try {
  exitCode = runTestStack(createDefaultDeps(ROOT));
} finally {
  metrics.end(exitCode);
}
process.exit(exitCode);
