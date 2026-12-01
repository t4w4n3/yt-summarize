#!/usr/bin/env node
//MISE description="DevEx telemetry stack (Collector + Tempo + Prometheus + Grafana): up/down/status/logs/prune"
//USAGE arg "[mode]" help="up | down | status | logs | prune" default="status"
import { join } from 'node:path';
import { createDefaultDeps, runObs } from '../../scripts/obs.ts';

const ROOT = process.env.MISE_PROJECT_ROOT ?? join(import.meta.dirname, '..', '..');
process.chdir(ROOT);

process.exit(runObs(process.env.usage_mode, createDefaultDeps(ROOT)));
