#!/usr/bin/env node
//MISE description="Install the git hook shims that route hk output through scripts/hk-hook.sh"
import { join } from 'node:path';
import { createDefaultDeps, runHooks } from '../../scripts/hooks.ts';

const ROOT = process.env.MISE_PROJECT_ROOT ?? join(import.meta.dirname, '..', '..');
process.chdir(ROOT);

process.exit(runHooks(createDefaultDeps(ROOT)));
