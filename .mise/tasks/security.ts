#!/usr/bin/env node
//MISE description="Run every security static analysis: pnpm audit, Trivy (vulns/secrets/misconfig), Gitleaks (worktree + git history)"
//MISE sources=["mise.toml", "package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "compose.yaml", "e2e/compose.e2e.yaml", "image/**", ".hadolint.yaml", "biome.json", "tsconfig.json", "src/**", "scripts/**", ".mise/tasks/security.ts"]
import { join } from 'node:path';
import { startMetrics } from '../../scripts/metrics.ts';
import { createDefaultDeps, runSecurity } from '../../scripts/security.ts';

const ROOT = process.env.MISE_PROJECT_ROOT ?? join(import.meta.dirname, '..', '..');
process.chdir(ROOT);

const metrics = startMetrics('security', process.argv.slice(2));
let exitCode = 0;
try {
  exitCode = runSecurity(ROOT, createDefaultDeps(ROOT));
} finally {
  metrics.end(exitCode);
}
process.exit(exitCode);
