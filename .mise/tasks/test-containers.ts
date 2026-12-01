#!/usr/bin/env node
//MISE description="Container smoke e2e: real image + fake worker via podman-compose (slow; needs podman)"
//MISE alias="tc"
import { join } from 'node:path';
import { createDefaultDeps, resolvePorts, runContainers } from '../../scripts/test-containers.ts';

const ROOT = process.env.MISE_PROJECT_ROOT ?? join(import.meta.dirname, '..', '..');
process.chdir(ROOT);

let exitCode = 0;
exitCode = runContainers(resolvePorts(process.env), createDefaultDeps(ROOT));
process.exit(exitCode);
