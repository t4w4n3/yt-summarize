#!/usr/bin/env node
//MISE description="Build the container image only (no restart)"
//MISE alias="b"
import { join } from 'node:path';
import { createDefaultDeps, runBuild } from '../../scripts/build.ts';

const ROOT = process.env.MISE_PROJECT_ROOT ?? join(import.meta.dirname, '..', '..');
process.chdir(ROOT);

let exitCode = 0;
exitCode = runBuild(createDefaultDeps(ROOT));
process.exit(exitCode);
