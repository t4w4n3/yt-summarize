#!/usr/bin/env node
//MISE description="markdownlint on all Markdown files (config: .markdownlint.yaml)"
//MISE sources=["mise.toml", ".markdownlint.yaml", "package.json", "**/*.md", "!node_modules/**", "!test-results/**", "!.local/**", "!**/prompts/**", "scripts/lint-md.ts", "scripts/lint-lib.ts"]
//USAGE flag "--changed" help="Only lint uncommitted files (staged + unstaged + untracked)"
//USAGE arg "[files]" var=#true help="Markdown files (default: every *.md tracked by git)"
import { join } from 'node:path';
import { splitUsageFiles } from '../../scripts/lint-lib.ts';
import { createDefaultDeps, runLintMd } from '../../scripts/lint-md.ts';
import { startMetrics } from '../../scripts/metrics.ts';

const ROOT = process.env.MISE_PROJECT_ROOT ?? join(import.meta.dirname, '..', '..');
process.chdir(ROOT);

const metrics = startMetrics('lint-md', process.argv.slice(2));
let exitCode = 0;
try {
  exitCode = runLintMd(
    splitUsageFiles(process.env.usage_files),
    process.env.usage_changed === 'true',
    createDefaultDeps(ROOT),
  );
} finally {
  metrics.end(exitCode);
}
process.exit(exitCode);
