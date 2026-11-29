#!/usr/bin/env node
//MISE description="Container smoke e2e: real image + fake worker via podman-compose (slow; needs podman)"
//MISE alias="tc"
import { join } from 'node:path';
import { startMetrics } from '../../scripts/metrics.ts';
import { createDefaultDeps, resolvePorts, runContainers } from '../../scripts/test-containers.ts';

const ROOT = process.env.MISE_PROJECT_ROOT ?? join(import.meta.dirname, '..', '..');
process.chdir(ROOT);

const metrics = startMetrics('test-containers', process.argv.slice(2));
let exitCode = 0;
try {
  exitCode = runContainers(resolvePorts(process.env), createDefaultDeps(ROOT));
} finally {
  metrics.end(exitCode);
}
process.exit(exitCode);
