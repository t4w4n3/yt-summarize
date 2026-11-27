// Bring the full stack up — TypeScript port of .mise/tasks/up.sh.
// Syncs host secrets, fixes volume ownership, builds with a git-derived
// CACHE_BUST, filters podman-compose's benign noise, and reports the stack.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const VOLUMES = ['summarize-yt_jobs-data', 'summarize-yt_artifacts'] as const;

// podman-compose 1.3.0 is noisy: --force-recreate tries a `podman rm -f`
// even when the image did not change → benign "no such container/pod".
// INTENTIONAL: benign-noise filtering — re-evaluate when bumping podman-compose >1.3.0.
const BENIGN_NOISE_RE =
  /^Error: no (?:container|pod) with (?:name or ID|ID or name).*found: no such (?:container|pod)$/;
const BENIGN_ID_PREFIX_RE = /^Error: no (?:container|pod) with/;
const REAL_ERROR_RE = /^Error:/;

/** Parses .env content (shell `set -a; . ./.env`): KEY=VAL lines only. */
export function parseDotEnv(content: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const rawLine of content.split('\n')) {
    let line = rawLine.trim();
    if (line === '' || line.startsWith('#')) continue;
    if (line.startsWith('export ')) line = line.slice('export '.length).trimStart();
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let value = line.slice(eq + 1).trim();
    if (value.length >= 2) {
      const quote = value[0];
      if ((quote === '"' || quote === "'") && value[value.length - 1] === quote) {
        value = value.slice(1, -1);
      }
    }
    env[key] = value;
  }
  return env;
}

/** CACHE_BUST: HEAD sha (or epoch seconds), suffixed when the tree is dirty. */
export function computeCacheBust(head: string | null, porcelain: string, nowSeconds: number): string {
  const base = head ?? String(nowSeconds);
  if (porcelain === '') return base;
  const digest = createHash('sha256').update(porcelain).digest('hex').slice(0, 8);
  return `${base}-dirty-${digest}`;
}

/** Drops the benign podman-compose noise lines, keeps everything else. */
export function filterComposeOutput(output: string): string {
  if (output === '') return '';
  const lines = output.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  const kept = lines.filter((line) => !BENIGN_NOISE_RE.test(line));
  return kept.length === 0 ? '' : `${kept.join('\n')}\n`;
}

/** True when a real `^Error:` line remains after dropping the benign family. */
export function hasRealComposeError(output: string): boolean {
  return output.split('\n').some((line) => REAL_ERROR_RE.test(line) && !BENIGN_ID_PREFIX_RE.test(line));
}

/** The port reported to the user (shell `${PORT:-8080}`). */
export function resolveStackPort(env: Record<string, string | undefined>): string {
  return env.PORT !== undefined && env.PORT !== '' ? env.PORT : '8080';
}

export interface ComposeUpResult {
  status: number;
  output: string;
}

export interface UpDeps {
  syncSecretsExists: () => boolean;
  runSyncSecrets: () => number;
  volumeMountpoint: (volume: string) => string;
  isDirectory: (path: string) => boolean;
  chownVolume: (mountpoint: string) => void;
  gitHead: () => string | null;
  gitPorcelain: () => string;
  nowSeconds: () => number;
  runComposeUp: (cacheBust: string) => ComposeUpResult;
  composePs: () => number;
  print: (line: string) => void;
  printErr: (line: string) => void;
}

/**
 * Runs the bring-up. Returns the compose exit code on a real failure,
 * otherwise the `podman-compose ps` exit code (0 on success).
 */
export function runUp(port: string, deps: UpDeps): number {
  if (deps.syncSecretsExists()) {
    if (deps.runSyncSecrets() !== 0) {
      deps.printErr('WARNING: sync-secrets failed; worker may lack credentials');
    }
  }
  // Volumes created before the rootless migration are owned by the host user
  // and not writable for container `node`. Chown is best-effort (`|| true`).
  for (const volume of VOLUMES) {
    const mountpoint = deps.volumeMountpoint(volume);
    if (mountpoint !== '' && deps.isDirectory(mountpoint)) {
      deps.chownVolume(mountpoint);
    }
  }
  const cacheBust = computeCacheBust(deps.gitHead(), deps.gitPorcelain(), deps.nowSeconds());
  const { status, output } = deps.runComposeUp(cacheBust);
  const filtered = filterComposeOutput(output);
  if (filtered !== '') {
    for (const line of filtered.slice(0, -1).split('\n')) deps.print(line);
  }
  if (status !== 0 && hasRealComposeError(output)) return status;
  deps.print('');
  deps.print(`Stack started: http://localhost:${port}`);
  return deps.composePs();
}

/** Real deps for the mise task (host filesystem + podman/git subprocesses). */
export function createDefaultDeps(root: string): UpDeps {
  return {
    syncSecretsExists: () => fs.existsSync(join(root, 'scripts', 'sync-secrets.ts')),
    runSyncSecrets: () => {
      const result = spawnSync('node', [join(root, 'scripts', 'sync-secrets.ts')], {
        cwd: root,
        stdio: 'inherit',
      });
      return result.status ?? 1;
    },
    volumeMountpoint: (volume) => {
      const result = spawnSync('podman', ['volume', 'inspect', volume, '--format', '{{.Mountpoint}}'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      return (result.stdout ?? '').trim();
    },
    isDirectory: (path) => {
      try {
        return fs.statSync(path).isDirectory();
      } catch {
        return false;
      }
    },
    chownVolume: (mountpoint) => {
      spawnSync('podman', ['unshare', 'chown', '-R', '1000:1000', mountpoint], { stdio: 'ignore' });
      spawnSync('podman', ['unshare', 'chmod', '777', mountpoint], { stdio: 'ignore' });
    },
    gitHead: () => {
      const result = spawnSync('git', ['rev-parse', 'HEAD'], {
        cwd: root,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      const head = (result.stdout ?? '').trim();
      return result.status === 0 && head !== '' ? head : null;
    },
    gitPorcelain: () => {
      const result = spawnSync('git', ['status', '--porcelain'], {
        cwd: root,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      return result.status === 0 ? (result.stdout ?? '') : '';
    },
    nowSeconds: () => Math.floor(Date.now() / 1000),
    runComposeUp: (cacheBust) => {
      // Like the shell `> "$_tmp" 2>&1`: stdout and stderr share one file so
      // their interleaving survives for the noise filter.
      const tmpFile = join(tmpdir(), `up-compose-${process.pid}-${Date.now()}.log`);
      const fd = fs.openSync(tmpFile, 'w');
      let status: number;
      try {
        const result = spawnSync(
          'podman-compose',
          ['up', '-d', '--build', '--build-arg', `CACHE_BUST=${cacheBust}`, '--force-recreate', '--remove-orphans'],
          { cwd: root, stdio: ['ignore', fd, fd] },
        );
        status = result.status ?? 1;
      } finally {
        fs.closeSync(fd);
      }
      try {
        const output = fs.readFileSync(tmpFile, 'utf8');
        return { status, output };
      } finally {
        fs.rmSync(tmpFile, { force: true });
      }
    },
    composePs: () => {
      const result = spawnSync('podman-compose', ['ps'], { cwd: root, stdio: 'inherit' });
      return result.status ?? 1;
    },
    print: (line) => console.log(line),
    printErr: (line) => console.error(line),
  };
}
