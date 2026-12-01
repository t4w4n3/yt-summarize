#!/usr/bin/env node
//MISE description="Validate compose files render with podman-compose (config must succeed)"
//MISE sources=["mise.toml", ".env", "**/*compose*.yml", "**/*compose*.yaml", "!node_modules/**", "!test-results/**", "!.local/**", "scripts/lint-compose.ts", "scripts/lint-lib.ts"]
//USAGE flag "--changed" help="Only lint uncommitted files (staged + unstaged + untracked)"
//USAGE arg "[files]" var=#true help="Compose YAML files (default: every *compose*.y*ml tracked by git)"
import { join } from 'node:path';
import { createDefaultDeps, runLintCompose } from '../../scripts/lint-compose.ts';
import { splitUsageFiles } from '../../scripts/lint-lib.ts';
import { startMetrics } from '../../scripts/metrics.ts';

const ROOT = process.env.MISE_PROJECT_ROOT ?? join(import.meta.dirname, '..', '..');
process.chdir(ROOT);

const metrics = startMetrics('lint-compose', process.argv.slice(2));
let exitCode = 0;
try {
  exitCode = runLintCompose(
    ROOT,
    splitUsageFiles(process.env.usage_files),
    process.env.usage_changed === 'true',
    createDefaultDeps(ROOT),
  );
} finally {
  metrics.end(exitCode);
}
process.exit(exitCode);
