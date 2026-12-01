#!/usr/bin/env node
//MISE description="One-time setup: create .env, install pnpm deps, Playwright browser, generate the Mullvad WireGuard keypair"
//MISE alias="install"
import { join } from 'node:path';
import { createDefaultDeps, runSetup } from '../../scripts/setup.ts';

const ROOT = process.env.MISE_PROJECT_ROOT ?? join(import.meta.dirname, '..', '..');
process.chdir(ROOT);

let exitCode = 0;
exitCode = runSetup(createDefaultDeps(ROOT));
process.exit(exitCode);
