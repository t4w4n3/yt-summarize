#!/usr/bin/env node
//MISE description="Run only the stack e2e specs (real API + fake worker against SQLite)"
//MISE alias="test-stack"
import { join } from 'node:path';
import { createDefaultDeps, runTestStack } from '../../scripts/test-stack.ts';

const ROOT = process.env.MISE_PROJECT_ROOT ?? join(import.meta.dirname, '..', '..');
process.chdir(ROOT);

let exitCode = 0;
exitCode = runTestStack(createDefaultDeps(ROOT));
process.exit(exitCode);
