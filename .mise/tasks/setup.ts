#!/usr/bin/env node
//MISE description="One-time setup: create .env, install pnpm deps, Playwright browser, generate the Mullvad WireGuard keypair"
//MISE alias="install"
import { join } from 'node:path';
import { startMetrics } from '../../scripts/metrics.ts';
import { createDefaultDeps, runSetup } from '../../scripts/setup.ts';

const ROOT = process.env.MISE_PROJECT_ROOT ?? join(import.meta.dirname, '..', '..');
process.chdir(ROOT);

const metrics = startMetrics('setup', process.argv.slice(2));
let exitCode = 0;
try {
  exitCode = runSetup(createDefaultDeps(ROOT));
} finally {
  metrics.end(exitCode);
}
process.exit(exitCode);
