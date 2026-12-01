#!/usr/bin/env node
//MISE description="Full hermetic gate: typecheck + unit (domain) + arch + integration + e2e (no tokens)"
//MISE alias="t"
//MISE sources=["mise.toml", "package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "tsconfig.json", "biome.json", "src/**", "tests/**", "e2e/**", "scripts/**", ".mise/tasks/test.ts"]
import { join } from 'node:path';
import { startMetrics } from '../../scripts/metrics.ts';
import { createDefaultDeps, runTest } from '../../scripts/test.ts';

const ROOT = process.env.MISE_PROJECT_ROOT ?? join(import.meta.dirname, '..', '..');
process.chdir(ROOT);

const metrics = startMetrics('test', process.argv.slice(2));
let exitCode = 0;
try {
  exitCode = runTest(createDefaultDeps(ROOT));
} finally {
  metrics.end(exitCode);
}
process.exit(exitCode);
