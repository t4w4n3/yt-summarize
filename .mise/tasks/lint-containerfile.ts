#!/usr/bin/env node
//MISE description="hadolint on Containerfiles/Dockerfiles (failure-threshold: style)"
//MISE sources=["mise.toml", ".hadolint.yaml", "**/Containerfile*", "**/Dockerfile*", "!node_modules/**", "!test-results/**", "!.local/**", "scripts/lint-containerfile.ts", "scripts/lint-lib.ts"]
//USAGE flag "--changed" help="Only lint uncommitted files (staged + unstaged + untracked)"
//USAGE arg "[files]" var=#true help="Containerfile/Dockerfile paths (default: all tracked)"
import { join } from 'node:path';
import { createDefaultDeps, runLintContainerfile } from '../../scripts/lint-containerfile.ts';
import { splitUsageFiles } from '../../scripts/lint-lib.ts';
import { startMetrics } from '../../scripts/metrics.ts';

const ROOT = process.env.MISE_PROJECT_ROOT ?? join(import.meta.dirname, '..', '..');
process.chdir(ROOT);

const metrics = startMetrics('lint-containerfile', process.argv.slice(2));
let exitCode = 0;
try {
  exitCode = runLintContainerfile(
    splitUsageFiles(process.env.usage_files),
    process.env.usage_changed === 'true',
    createDefaultDeps(ROOT),
  );
} finally {
  metrics.end(exitCode);
}
process.exit(exitCode);
