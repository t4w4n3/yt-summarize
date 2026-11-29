#!/usr/bin/env node
//MISE description="Run live tests that consume real API tokens (opt-in; needs the OpenRouter secret)"
//MISE alias="tl"
import { join } from 'node:path';
import { startMetrics } from '../../scripts/metrics.ts';
import { createDefaultDeps, runTestLive } from '../../scripts/test-live.ts';

const ROOT = process.env.MISE_PROJECT_ROOT ?? join(import.meta.dirname, '..', '..');
process.chdir(ROOT);

const metrics = startMetrics('test-live', process.argv.slice(2));
let exitCode = 0;
try {
  exitCode = runTestLive(createDefaultDeps(ROOT));
} finally {
  metrics.end(exitCode);
}
process.exit(exitCode);
