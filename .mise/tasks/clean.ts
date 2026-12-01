#!/usr/bin/env node
//MISE description="Stop the stack and DELETE all data (jobs DB + artifacts)"
//USAGE flag "-y --yes" help="Skip the confirmation prompt"
import { join } from 'node:path';
import { createDefaultDeps, resolveCleanOptions, runClean } from '../../scripts/clean.ts';

const ROOT = process.env.MISE_PROJECT_ROOT ?? join(import.meta.dirname, '..', '..');
process.chdir(ROOT);

let exitCode = 0;
exitCode = await runClean(resolveCleanOptions(process.env), createDefaultDeps(ROOT));
process.exit(exitCode);
