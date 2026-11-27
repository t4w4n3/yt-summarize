#!/usr/bin/env node
//MISE description="Back up both volumes (SQLite job DB + artifacts) to ~/.local/backups"
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createDefaultDeps, resolveBackupEnv, runBackup } from '../../scripts/backup.ts';
import { startMetrics } from '../../scripts/metrics.ts';

const ROOT = process.env.MISE_PROJECT_ROOT ?? join(import.meta.dirname, '..', '..');
process.chdir(ROOT);

const home = process.env.HOME ?? homedir();
const metrics = startMetrics('backup', process.argv.slice(2));
let exitCode = 0;
try {
  exitCode = runBackup(resolveBackupEnv(process.env, home), home, createDefaultDeps());
} finally {
  metrics.end(exitCode);
}
process.exit(exitCode);
