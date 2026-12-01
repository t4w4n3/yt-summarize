#!/usr/bin/env node
//MISE description="DNS regression gate (P2): bridge DNS + vpn SOCKS + loopback isolation"
//MISE alias="td"
import { join } from 'node:path';
import { createDefaultDeps, runDnsRegression } from '../../scripts/dns-regression.ts';

const ROOT = process.env.MISE_PROJECT_ROOT ?? join(import.meta.dirname, '..', '..');
process.chdir(ROOT);

let exitCode = 0;
exitCode = runDnsRegression(createDefaultDeps(join(ROOT, 'scripts', 'dns-regression.ts')));
process.exit(exitCode);
