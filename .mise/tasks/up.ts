#!/usr/bin/env node
//MISE description="Build and start the full stack (app + worker) with podman-compose"
//MISE alias="start"
import fs from 'node:fs';
import { join } from 'node:path';
import { startMetrics } from '../../scripts/metrics.ts';
import { createDefaultDeps, parseDotEnv, resolveStackPort, runUp } from '../../scripts/up.ts';

const ROOT = process.env.MISE_PROJECT_ROOT ?? join(import.meta.dirname, '..', '..');
process.chdir(ROOT);

// Like the shell `set -a; . ./.env; set +a`: .env values are exported to
// every subprocess (compose interpolation, sync-secrets) and override the
// inherited environment.
const dotEnvPath = join(ROOT, '.env');
if (fs.existsSync(dotEnvPath)) {
  for (const [key, value] of Object.entries(parseDotEnv(fs.readFileSync(dotEnvPath, 'utf8')))) {
    process.env[key] = value;
  }
}

const metrics = startMetrics('up', process.argv.slice(2));
let exitCode = 0;
try {
  exitCode = runUp(resolveStackPort(process.env), createDefaultDeps(ROOT));
} finally {
  metrics.end(exitCode);
}
process.exit(exitCode);
