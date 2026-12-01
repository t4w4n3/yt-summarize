#!/usr/bin/env node
//MISE description="Back up both volumes (SQLite job DB + artifacts) to ~/.local/backups"
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createDefaultDeps, resolveBackupEnv, runBackup } from '../../scripts/backup.ts';

const ROOT = process.env.MISE_PROJECT_ROOT ?? join(import.meta.dirname, '..', '..');
process.chdir(ROOT);

const home = process.env.HOME ?? homedir();
let exitCode = 0;
exitCode = runBackup(resolveBackupEnv(process.env, home), home, createDefaultDeps());
process.exit(exitCode);
