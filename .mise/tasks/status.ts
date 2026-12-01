#!/usr/bin/env node
//MISE description="Show the stack's container status"
//MISE alias="ps"
import { join } from 'node:path';
import { createDefaultDeps, runStatus } from '../../scripts/status.ts';

const ROOT = process.env.MISE_PROJECT_ROOT ?? join(import.meta.dirname, '..', '..');
process.chdir(ROOT);

let exitCode = 0;
exitCode = runStatus(createDefaultDeps(ROOT));
process.exit(exitCode);
