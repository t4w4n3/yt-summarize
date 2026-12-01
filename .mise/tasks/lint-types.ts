#!/usr/bin/env node
//MISE description="Typecheck all TypeScript with tsc --noEmit (strict, erasable-syntax-only)"
//MISE sources=["mise.toml", "package.json", "pnpm-lock.yaml", "tsconfig.json", "src/**/*.ts", "tests/**/*.ts", "scripts/**/*.ts", "e2e/**/*.ts", ".mise/tasks/**/*.ts"]
//USAGE arg "[files]" var=#true help="Accepted for symmetry with the other lint tasks; typechecking is always whole-project"
import { join } from 'node:path';
import { createDefaultDeps, runLintTypes } from '../../scripts/lint-types.ts';

const ROOT = process.env.MISE_PROJECT_ROOT ?? join(import.meta.dirname, '..', '..');
process.chdir(ROOT);

let exitCode = 0;
exitCode = runLintTypes(createDefaultDeps(ROOT));
process.exit(exitCode);
