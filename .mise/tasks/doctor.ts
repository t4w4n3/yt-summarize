#!/usr/bin/env node
//MISE description="Check prerequisites: tools, Node version, .env, GPG secrets"
//MISE sources=["mise.toml", "package.json", "pnpm-lock.yaml", ".env", "scripts/doctor.ts"]
import { join } from 'node:path';
import { createDefaultDeps, runDoctor } from '../../scripts/doctor.ts';

const ROOT = process.env.MISE_PROJECT_ROOT ?? join(import.meta.dirname, '..', '..');
process.chdir(ROOT);

let exitCode = 0;
exitCode = runDoctor(createDefaultDeps(ROOT));
process.exit(exitCode);
