#!/usr/bin/env node
//MISE description="Measure code coverage per layer (domain + outbound adapters) via node's built-in test runner"
//MISE alias="cov"
//USAGE flag "-m --min-lines <pct>" help="Fail (exit 1) if any layer's line coverage is below <pct>"
import { join } from 'node:path';
import { createDefaultDeps, runCoverage } from '../../scripts/coverage-task.ts';

const ROOT = process.env.MISE_PROJECT_ROOT ?? join(import.meta.dirname, '..', '..');
process.chdir(ROOT);

let exitCode = 0;
exitCode = runCoverage(process.argv.slice(2), createDefaultDeps(ROOT));
process.exit(exitCode);
