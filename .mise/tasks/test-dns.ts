#!/usr/bin/env node
//MISE description="DNS regression gate (P2): bridge DNS + vpn SOCKS + loopback isolation"
//MISE alias="td"
import { join } from 'node:path';
import { createDefaultDeps, runDnsRegression } from '../../scripts/dns-regression.ts';
import { startMetrics } from '../../scripts/metrics.ts';

const ROOT = process.env.MISE_PROJECT_ROOT ?? join(import.meta.dirname, '..', '..');
process.chdir(ROOT);

const metrics = startMetrics('test-dns', process.argv.slice(2));
let exitCode = 0;
try {
  exitCode = runDnsRegression(createDefaultDeps(join(ROOT, 'scripts', 'dns-regression.ts')));
} finally {
  metrics.end(exitCode);
}
process.exit(exitCode);
