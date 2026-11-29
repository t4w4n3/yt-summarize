#!/usr/bin/env node
//MISE description="Build the container image only (no restart)"
//MISE alias="b"
import { join } from 'node:path';
import { createDefaultDeps, runBuild } from '../../scripts/build.ts';
import { startMetrics } from '../../scripts/metrics.ts';

const ROOT = process.env.MISE_PROJECT_ROOT ?? join(import.meta.dirname, '..', '..');
process.chdir(ROOT);

const metrics = startMetrics('build', process.argv.slice(2));
let exitCode = 0;
try {
  exitCode = runBuild(createDefaultDeps(ROOT));
} finally {
  metrics.end(exitCode);
}
process.exit(exitCode);
