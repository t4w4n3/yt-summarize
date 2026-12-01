#!/usr/bin/env node
//MISE description="Run live tests that consume real API tokens (opt-in; needs the OpenRouter secret)"
//MISE alias="tl"
import { join } from 'node:path';
import { createDefaultDeps, runTestLive } from '../../scripts/test-live.ts';

const ROOT = process.env.MISE_PROJECT_ROOT ?? join(import.meta.dirname, '..', '..');
process.chdir(ROOT);

let exitCode = 0;
exitCode = runTestLive(createDefaultDeps(ROOT));
process.exit(exitCode);
