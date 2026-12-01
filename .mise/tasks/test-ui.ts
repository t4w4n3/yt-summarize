#!/usr/bin/env node
//MISE description="Run only the UI e2e specs (mocked API; no servers needed)"
//MISE alias="test-ui"
import { join } from 'node:path';
import { createDefaultDeps, runTestUi } from '../../scripts/test-ui.ts';

const ROOT = process.env.MISE_PROJECT_ROOT ?? join(import.meta.dirname, '..', '..');
process.chdir(ROOT);

let exitCode = 0;
exitCode = runTestUi(createDefaultDeps(ROOT));
process.exit(exitCode);
