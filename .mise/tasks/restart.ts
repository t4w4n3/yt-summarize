#!/usr/bin/env node
//MISE description="Restart a service (default: worker)"
//USAGE arg "[service]" help="Compose service name" default="worker"
import { join } from 'node:path';
import { createDefaultDeps, resolveRestartOptions, runRestart } from '../../scripts/restart.ts';

const ROOT = process.env.MISE_PROJECT_ROOT ?? join(import.meta.dirname, '..', '..');
process.chdir(ROOT);

let exitCode = 0;
exitCode = runRestart(resolveRestartOptions(process.env), createDefaultDeps(ROOT));
process.exit(exitCode);
