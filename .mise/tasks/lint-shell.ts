#!/usr/bin/env node
//MISE description="shellcheck (severity=style, all optional checks) + shfmt formatting check on shell scripts"
//MISE sources=["mise.toml", "**/*.sh", "!node_modules/**", "!test-results/**", "!.local/**", "!e2e/.tmp/**", "scripts/lint-shell.ts", "scripts/lint-lib.ts"]
//USAGE flag "--fix" help="Rewrite scripts with shfmt (shellcheck findings are not auto-fixable)"
//USAGE flag "--changed" help="Only lint uncommitted files (staged + unstaged + untracked)"
//USAGE arg "[files]" var=#true help="Shell scripts (default: every tracked *.sh)"
import { join } from 'node:path';
import { splitUsageFiles } from '../../scripts/lint-lib.ts';
import { createDefaultDeps, type LintShellFlags, runLintShell } from '../../scripts/lint-shell.ts';
import { startMetrics } from '../../scripts/metrics.ts';

const ROOT = process.env.MISE_PROJECT_ROOT ?? join(import.meta.dirname, '..', '..');
process.chdir(ROOT);

const flags: LintShellFlags = {
  fix: process.env.usage_fix === 'true',
  changed: process.env.usage_changed === 'true',
};
const metrics = startMetrics('lint-shell', process.argv.slice(2));
let exitCode = 0;
try {
  exitCode = runLintShell(flags, splitUsageFiles(process.env.usage_files), createDefaultDeps(ROOT));
} finally {
  metrics.end(exitCode);
}
process.exit(exitCode);
