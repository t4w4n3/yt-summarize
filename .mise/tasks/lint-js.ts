#!/usr/bin/env node
//MISE description="Lint/format JS, TS and JSON with Biome (recommended rules + assist, error-on-warnings)"
//MISE sources=["mise.toml", "biome.json", "package.json", "tsconfig.json", "src/**/*.js", "src/**/*.ts", "src/**/*.tsx", "src/**/*.json", "tests/**/*.js", "tests/**/*.ts", "tests/**/*.tsx", "tests/**/*.json", "scripts/**/*.js", "scripts/**/*.ts", "scripts/**/*.json", "e2e/**/*.js", "e2e/**/*.ts", "e2e/**/*.json", ".mise/tasks/**/*.ts", "scripts/lint-lib.ts", "scripts/lint-js.ts"]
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
