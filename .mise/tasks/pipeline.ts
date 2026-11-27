#!/usr/bin/env node
//MISE description="Submit a YouTube URL to the running stack and poll the job until done"
//USAGE arg "<url>" help="YouTube URL to summarize"
import fs from 'node:fs';
import { join } from 'node:path';
import { startMetrics } from '../../scripts/metrics.ts';
import { createDefaultDeps, resolveBaseUrl, runPipeline } from '../../scripts/pipeline.ts';
import { parseDotEnv } from '../../scripts/up.ts';

const ROOT = process.env.MISE_PROJECT_ROOT ?? join(import.meta.dirname, '..', '..');
process.chdir(ROOT);

// Like the shell `set -a; . ./.env; set +a`: .env values are exported to
// every subprocess and override the inherited environment (PORT here).
const dotEnvPath = join(ROOT, '.env');
if (fs.existsSync(dotEnvPath)) {
  for (const [key, value] of Object.entries(parseDotEnv(fs.readFileSync(dotEnvPath, 'utf8')))) {
    process.env[key] = value;
  }
}

const url = process.env.usage_url;
const metrics = startMetrics('pipeline', process.argv.slice(2));
let exitCode = 0;
try {
  if (url === undefined || url === '') {
    console.error('Usage: mise run pipeline <url>');
    exitCode = 1;
  } else {
    exitCode = await runPipeline(url, resolveBaseUrl(process.env), createDefaultDeps());
  }
} finally {
  metrics.end(exitCode);
}
process.exit(exitCode);
