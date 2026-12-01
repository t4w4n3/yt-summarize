#!/usr/bin/env node
//MISE description="Typecheck all TypeScript with tsc --noEmit (strict, erasable-syntax-only)"
//MISE sources=["mise.toml", "package.json", "pnpm-lock.yaml", "tsconfig.json", "src/**/*.ts", "tests/**/*.ts", "scripts/**/*.ts", "e2e/**/*.ts", ".mise/tasks/**/*.ts"]
//USAGE arg "[files]" var=#true help="Accepted for symmetry with the other lint tasks; typechecking is always whole-project"
import { join } from 'node:path';
import { createDefaultDeps, runLintTypes } from '../../scripts/lint-types.ts';
import { startMetrics } from '../../scripts/metrics.ts';

const ROOT = process.env.MISE_PROJECT_ROOT ?? join(import.meta.dirname, '..', '..');
process.chdir(ROOT);

const metrics = startMetrics('lint-types', process.argv.slice(2));
let exitCode = 0;
try {
  exitCode = runLintTypes(createDefaultDeps(ROOT));
} finally {
  metrics.end(exitCode);
}
process.exit(exitCode);
