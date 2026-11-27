#!/usr/bin/env node
//MISE description="Run the web app locally (no container) for UI/API iteration"
//USAGE flag "-p --port <port>" help="Listen port" default="8080" env="PORT"
//USAGE flag "--host <addr>" help="Bind address (default 127.0.0.1; 0.0.0.0 exposes on the LAN)" default="127.0.0.1" env="HOST"
import { join } from 'node:path';
import { createDefaultDeps, resolveAppOptions, runApp } from '../../scripts/app.ts';
import { startMetrics } from '../../scripts/metrics.ts';

const ROOT = process.env.MISE_PROJECT_ROOT ?? join(import.meta.dirname, '..', '..');
process.chdir(ROOT);

const metrics = startMetrics('app', process.argv.slice(2));
let exitCode = 0;
try {
  exitCode = await runApp(resolveAppOptions(process.env), createDefaultDeps(ROOT));
} catch (error) {
  console.error(error);
  exitCode = 1;
} finally {
  metrics.end(exitCode);
}
process.exit(exitCode);
