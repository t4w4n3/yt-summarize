#!/usr/bin/env node
//MISE description="Mutation testing via StrykerJS (POC domain by default, hermetic)"
//MISE alias="mut"
//USAGE flag "-a --all" help="Mutate domain+shared+infrastructure (unit+integration, ~3-6 min)"
//USAGE flag "--shared" help="Mutate src/shared/** only"
//USAGE flag "--worker" help="Mutate src/infrastructure/** only (kept name for compatibility)"
//USAGE flag "--dry" help="Dry run only — verify Stryker can run the suite without mutating"
import { join } from 'node:path';
import { createDefaultDeps, type MutationFlags, runMutation } from '../../scripts/mutation.ts';

const ROOT = process.env.MISE_PROJECT_ROOT ?? join(import.meta.dirname, '..', '..');
process.chdir(ROOT);

// No metrics here, like the shell: `exec` replaced the process, so the
// EXIT trap (metrics_end) never ran. See scripts/mutation.ts.
const flags: MutationFlags = {
  all: process.env.usage_all === 'true',
  shared: process.env.usage_shared === 'true',
  worker: process.env.usage_worker === 'true',
  dry: process.env.usage_dry === 'true',
};
process.exit(runMutation(flags, createDefaultDeps(ROOT)));
