#!/usr/bin/env node
//MISE description="Lint/format JS, TS and JSON with Biome (recommended rules + assist, error-on-warnings)"
//USAGE flag "--fix" help="Apply safe fixes and formatting"
//USAGE flag "--changed" help="Only lint uncommitted files (staged + unstaged + untracked)"
//USAGE arg "[files]" var=#true help="Files or directories (default: whole repo)"
import { join } from 'node:path';
import { createDefaultDeps, type LintJsFlags, runLintJs } from '../../scripts/lint-js.ts';
import { splitUsageFiles } from '../../scripts/lint-lib.ts';
import { startMetrics } from '../../scripts/metrics.ts';

const ROOT = process.env.MISE_PROJECT_ROOT ?? join(import.meta.dirname, '..', '..');
process.chdir(ROOT);

const flags: LintJsFlags = {
  fix: process.env.usage_fix === 'true',
  changed: process.env.usage_changed === 'true',
};
const metrics = startMetrics('lint-js', process.argv.slice(2));
let exitCode = 0;
try {
  exitCode = runLintJs(flags, splitUsageFiles(process.env.usage_files), createDefaultDeps(ROOT));
} finally {
  metrics.end(exitCode);
}
process.exit(exitCode);
