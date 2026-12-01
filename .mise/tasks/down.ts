#!/usr/bin/env node
//MISE description="Stop the stack (keeps the jobs DB and artifacts volumes)"
//MISE alias="stop"
import { join } from 'node:path';
import { createDefaultDeps, runDown } from '../../scripts/down.ts';

const ROOT = process.env.MISE_PROJECT_ROOT ?? join(import.meta.dirname, '..', '..');
process.chdir(ROOT);

let exitCode = 0;
exitCode = runDown(createDefaultDeps(ROOT));
process.exit(exitCode);
