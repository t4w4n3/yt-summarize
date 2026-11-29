#!/usr/bin/env node
//MISE description="Run only the UI e2e specs (mocked API; no servers needed)"
//MISE alias="test-ui"
import { join } from 'node:path';
import { startMetrics } from '../../scripts/metrics.ts';
import { createDefaultDeps, runTestUi } from '../../scripts/test-ui.ts';

const ROOT = process.env.MISE_PROJECT_ROOT ?? join(import.meta.dirname, '..', '..');
process.chdir(ROOT);

const metrics = startMetrics('test-ui', process.argv.slice(2));
let exitCode = 0;
try {
  exitCode = runTestUi(createDefaultDeps(ROOT));
} finally {
  metrics.end(exitCode);
}
process.exit(exitCode);
