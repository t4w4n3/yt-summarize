#!/usr/bin/env node
//MISE description="Restore both volumes from a backup archive (stops the stack, restores, restarts)"
//USAGE arg "<file>" help="Path to a summarize-yt-*.tar.gz backup"
//USAGE flag "-y --yes" help="Skip the confirmation prompt"
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createDefaultDeps, parseRestoreArgs, runRestore } from '../../scripts/restore.ts';

const ROOT = process.env.MISE_PROJECT_ROOT ?? join(import.meta.dirname, '..', '..');
process.chdir(ROOT);

const home = process.env.HOME ?? homedir();
const args = parseRestoreArgs(process.argv.slice(2));
const file = process.env.usage_file || args.file;
const yes = process.env.usage_yes === 'true' || args.yes;

let exitCode = 0;
if (file === null || file === '') {
  console.error('Usage: mise run restore <backup.tar.gz> [--yes]');
  exitCode = 1;
} else {
  exitCode = await runRestore(file, yes, home, createDefaultDeps());
}
process.exit(exitCode);
