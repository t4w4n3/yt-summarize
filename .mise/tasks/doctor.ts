#!/usr/bin/env node
//MISE description="Check prerequisites: tools, Node version, .env, GPG secrets"
import { join } from 'node:path';
import { createDefaultDeps, runDoctor } from '../../scripts/doctor.ts';
import { startMetrics } from '../../scripts/metrics.ts';

const ROOT = process.env.MISE_PROJECT_ROOT ?? join(import.meta.dirname, '..', '..');
process.chdir(ROOT);

const metrics = startMetrics('doctor', process.argv.slice(2));
let exitCode = 0;
try {
  exitCode = runDoctor(createDefaultDeps(ROOT));
} finally {
  metrics.end(exitCode);
}
process.exit(exitCode);
