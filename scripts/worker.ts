// Pipeline worker task — TypeScript port of .mise/tasks/worker.sh.
// Creates the data/artifacts dirs and runs the local worker (no container).
import fs from 'node:fs';
import { runNodeServer } from './run-server.ts';

export const WORKER_ENTRY = 'src/infrastructure/inbound/worker.ts';

export interface WorkerOptions {
  dataDir: string;
  artifactsDir: string;
}

export interface WorkerDeps {
  mkdirp: (path: string) => void;
  run: (entry: string, env: Record<string, string>) => Promise<number>;
  print: (line: string) => void;
}

function firstNonEmpty(...values: Array<string | undefined>): string | undefined {
  for (const value of values) {
    if (value !== undefined && value !== '') return value;
  }
  return undefined;
}

/**
 * Resolves the worker settings. Precedence mirrors mise: the injected
 * `usage_*` value (flag, else the `env=` var, else the USAGE default)
 * wins, then the plain env var, then the default — so the task also
 * works run directly with node, outside mise (the shell aborted there
 * under `set -u`). Empty counts as unset (shell `${VAR:-default}`).
 * The defaults are the local dirs, never the container paths (/data,
 * /artifacts) that the shared config falls back to.
 */
export function resolveWorkerOptions(env: Record<string, string | undefined>): WorkerOptions {
  return {
    dataDir: firstNonEmpty(env.usage_data_dir, env.DATA_DIR, '.local/data') ?? '.local/data',
    artifactsDir: firstNonEmpty(env.usage_artifacts_dir, env.ARTIFACTS_DIR, '.local/artifacts') ?? '.local/artifacts',
  };
}

/** Creates both dirs, prints the notes and runs the worker. */
export async function runWorker(options: WorkerOptions, deps: WorkerDeps): Promise<number> {
  deps.mkdirp(options.dataDir);
  deps.mkdirp(options.artifactsDir);
  deps.print('NOTE: paid stages decrypt the OpenRouter key from /secrets (a container mount); a local worker marks');
  deps.print('      transcribe/summarize jobs failed. Use this task to iterate on db.ts/worker.ts only.');
  deps.print('      For the real pipeline run: mise run up');
  deps.print(`Local worker: data=${options.dataDir} artifacts=${options.artifactsDir}`);
  return deps.run(WORKER_ENTRY, { DATA_DIR: options.dataDir, ARTIFACTS_DIR: options.artifactsDir });
}

/** Real deps for the mise task (host filesystem + node subprocess). */
export function createDefaultDeps(root: string): WorkerDeps {
  return {
    mkdirp: (path) => fs.mkdirSync(path, { recursive: true }),
    run: (entry, env) => runNodeServer(entry, env, root),
    print: (line) => console.log(line),
  };
}
