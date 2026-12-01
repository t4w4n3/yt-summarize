#!/usr/bin/env node
//MISE description="Run every linter (JS/TS/JSON, shell, YAML, Markdown, Containerfile, compose) — max strictness"
//MISE depends=["lint-types", "lint-js", "lint-shell", "lint-yaml", "lint-md", "lint-containerfile", "lint-compose"]
//USAGE flag "--fix" help="Auto-fix findings where the linter supports it"
//USAGE flag "--changed" help="Only lint uncommitted files (staged + unstaged + untracked)"
//USAGE flag "--fail-fast --ff" help="Stop at the first failing linter"
import { join } from 'node:path';
import { createDefaultDeps, type LintFlags, runLint } from '../../scripts/lint.ts';
import { startMetrics } from '../../scripts/metrics.ts';

// mise runs the depends in parallel and caches each leaf by content hash.
// A flagged invocation (--fix/--changed/--fail-fast) cannot be forwarded
// through depends today (mise forwards parent usage values to dependencies
// but has no conditional boolean-flag forwarding), so the body falls back to
// the sequential spawner for flagged runs. Flagless runs rely solely on the
// depends graph: children are not spawned a second time.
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
  if (!flags.fix && !flags.changed && !flags.failFast) {
    console.log('all linters passed');
  } else {
    exitCode = runLint(flags, createDefaultDeps(ROOT));
  }
} finally {
  metrics.end(exitCode);
}
process.exit(exitCode);
