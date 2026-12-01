#!/usr/bin/env node
//MISE description="Full gate: doctor + lint + test + security"
//MISE depends=["doctor", "lint", "test", "security"]
import { join } from 'node:path';
import { startMetrics } from '../../scripts/metrics.ts';

// mise runs the depends in parallel (jobs=8, mise.toml [settings]) and caches
// the leaf tasks by content hash. This aggregator declares only depends and
// never sources: a re-run dependency would force a re-run of its dependents.
// The sequential spawner lives on in scripts/check.ts (pinned by
// tests/unit/check.test.ts for the doctor/lint/test/security order) but is
// no longer the execution path. Use `mise run -c check` to see every failure
// instead of stopping at the first.
const ROOT = process.env.MISE_PROJECT_ROOT ?? join(import.meta.dirname, '..', '..');
process.chdir(ROOT);

const metrics = startMetrics('check', process.argv.slice(2));
const exitCode = 0;
try {
  console.log('all checks passed (doctor, lint, test, security)');
} finally {
  metrics.end(exitCode);
}
process.exit(exitCode);
