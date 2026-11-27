#!/usr/bin/env node
//MISE description="Run every linter (JS/TS/JSON, shell, YAML, Markdown, Containerfile, compose) — max strictness"
//USAGE flag "--fix" help="Auto-fix findings where the linter supports it"
//USAGE flag "--changed" help="Only lint uncommitted files (staged + unstaged + untracked)"
//USAGE flag "--fail-fast --ff" help="Stop at the first failing linter"
import { join } from 'node:path';
import { createDefaultDeps, type LintFlags, runLint } from '../../scripts/lint.ts';
import { startMetrics } from '../../scripts/metrics.ts';

const ROOT = process.env.MISE_PROJECT_ROOT ?? join(import.meta.dirname, '..', '..');
process.chdir(ROOT);

const flags: LintFlags = {
  fix: process.env.usage_fix === 'true',
  changed: process.env.usage_changed === 'true',
  failFast: process.env.usage_fail_fast === 'true',
};
const metrics = startMetrics('lint', process.argv.slice(2));
let exitCode = 0;
try {
  exitCode = runLint(flags, createDefaultDeps(ROOT));
} finally {
  metrics.end(exitCode);
}
process.exit(exitCode);
