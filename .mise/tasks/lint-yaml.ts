#!/usr/bin/env node
//MISE description="yamllint in strict mode (warnings fail) on all YAML files"
//MISE sources=["mise.toml", "**/*.yml", "**/*.yaml", "!**/*compose*.yml", "!**/*compose*.yaml", "!pnpm-lock.yaml", "!pnpm-workspace.yaml", "!node_modules/**", "!test-results/**", "!.local/**", "scripts/lint-yaml.ts", "scripts/lint-lib.ts"]
//USAGE flag "--changed" help="Only lint uncommitted files (staged + unstaged + untracked)"
//USAGE arg "[files]" var=#true help="YAML files (default: every *.yml/*.yaml tracked by git)"
import { join } from 'node:path';
import { splitUsageFiles } from '../../scripts/lint-lib.ts';
import { createDefaultDeps, runLintYaml } from '../../scripts/lint-yaml.ts';
import { startMetrics } from '../../scripts/metrics.ts';

const ROOT = process.env.MISE_PROJECT_ROOT ?? join(import.meta.dirname, '..', '..');
process.chdir(ROOT);

const metrics = startMetrics('lint-yaml', process.argv.slice(2));
let exitCode = 0;
try {
  exitCode = runLintYaml(
    splitUsageFiles(process.env.usage_files),
    process.env.usage_changed === 'true',
    createDefaultDeps(ROOT),
  );
} finally {
  metrics.end(exitCode);
}
process.exit(exitCode);
