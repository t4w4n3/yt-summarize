// DevEx telemetry stack (Collector + Tempo + Prometheus + Grafana) — orchestration.
//
// The obs stack lives in compose.obs.yaml, separate from the prod stack
// (compose.yaml: app + worker + vpn), and runs on demand via
// `mise run obs up`. Nothing here touches the prod stack.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const OBS_MODES = ['up', 'down', 'status', 'logs', 'prune'] as const;
export type ObsMode = (typeof OBS_MODES)[number];

export const TEMPO_VOLUME_CAP_BYTES = 1024 * 1024 * 1024; // 1 GiB

export function resolveObsMode(mode: string | undefined): ObsMode {
  if (mode === undefined || mode === '') return 'status';
  if ((OBS_MODES as readonly string[]).includes(mode)) return mode as ObsMode;
  throw new Error(`Unknown obs mode: ${mode} (up|down|status|logs|prune)`);
}

export interface PruneEntry {
  path: string;
  sizeBytes: number;
  mtimeMs: number;
}

/**
 * Paths to delete (oldest first) so the remaining total fits the cap.
 * Empty when the total is already under the cap.
 */
export function planPrune(entries: PruneEntry[], capBytes: number): string[] {
  const total = entries.reduce((sum, e) => sum + e.sizeBytes, 0);
  if (total <= capBytes) return [];
  const oldestFirst = [...entries].sort((a, b) => a.mtimeMs - b.mtimeMs || a.path.localeCompare(b.path));
  const toDelete: string[] = [];
  let remaining = total;
  for (const entry of oldestFirst) {
    if (remaining <= capBytes) break;
    toDelete.push(entry.path);
    remaining -= entry.sizeBytes;
  }
  return toDelete;
}

// ── Grafana admin password as a podman secret ───────────────────────
// Same pattern as openrouter_key (scripts/sync-secrets.ts): a 0600
// source file under .local/ is the readable source of truth, the
// secret `grafana_admin_password` mounts it at
// /run/secrets/grafana_admin_password inside Grafana, which reads it
// via GF_SECURITY_ADMIN_PASSWORD__FILE.

export interface GrafanaSecretDeps {
  readPasswordFile: () => string | null;
  writePasswordFile: (password: string) => void;
  generatePassword: () => string;
  secretExists: () => boolean;
  createSecret: (password: string) => void;
  print: (line: string) => void;
}

export function ensureGrafanaSecret(deps: GrafanaSecretDeps): void {
  const existing = deps.readPasswordFile();
  if (existing !== null && existing !== '') {
    if (!deps.secretExists()) {
      deps.createSecret(existing);
      deps.print(`podman secret 'grafana_admin_password' created from .local/grafana-admin-password`);
    } else {
      deps.print(`podman secret 'grafana_admin_password' already exists (kept)`);
    }
    return;
  }
  const rotated = deps.secretExists();
  const password = deps.generatePassword();
  deps.writePasswordFile(password);
  deps.createSecret(password);
  if (rotated) {
    deps.print(
      'WARNING: Grafana admin password rotated (source file was missing) — the previous password no longer works',
    );
  }
  deps.print('Grafana admin password generated and stored in .local/grafana-admin-password (0600)');
}

// ── Orchestration ───────────────────────────────────────────────────

export interface ObsDeps {
  ensureSecret: () => void;
  compose: (args: string[]) => number;
  tailscaleServe: () => number;
  prune: () => number;
  print: (line: string) => void;
  printErr: (line: string) => void;
}

export function runObs(mode: string, deps: ObsDeps): number {
  const resolved = resolveObsMode(mode);
  switch (resolved) {
    case 'up': {
      try {
        deps.ensureSecret();
      } catch (error) {
        deps.printErr(`Grafana secret sync failed: ${error instanceof Error ? error.message : String(error)}`);
        return 1;
      }
      const status = deps.compose(['up', '-d']);
      if (status !== 0) return status;
      if (deps.tailscaleServe() !== 0) {
        deps.printErr(
          'WARNING: tailscale serve failed — Grafana stays on http://127.0.0.1:3000 locally. ' +
            'Expose it manually: tailscale serve --bg --https=8444 http://127.0.0.1:3000',
        );
      }
      deps.print('Grafana: http://127.0.0.1:3000 (tailnet: https://<host>.ts.net:8444 once tailscale serve is set)');
      return 0;
    }
    case 'down':
      return deps.compose(['down']);
    case 'status':
      return deps.compose(['ps']);
    case 'logs':
      return deps.compose(['logs', '-f']);
    case 'prune':
      return deps.prune();
  }
}

// ── Real deps ───────────────────────────────────────────────────────

const SECRET_NAME = 'grafana_admin_password';
const TEMPO_VOLUME = 'summarize-yt-obs_tempo-data';

function runCommand(command: string, args: string[], input?: string): { status: number | null; stdout: string } {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    input,
    timeout: 60_000,
  });
  return { status: result.status, stdout: result.stdout ?? '' };
}

function dirSizeBytes(dir: string): number {
  let total = 0;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    try {
      const stat = fs.statSync(full);
      if (entry.isDirectory()) total += dirSizeBytes(full);
      else total += stat.size;
    } catch {
      // best-effort: an entry vanishing mid-prune is not fatal
    }
  }
  return total;
}

export function createDefaultDeps(root: string): ObsDeps {
  const composeFile = join(root, 'compose.obs.yaml');
  const compose = (args: string[]): number =>
    spawnSync('podman-compose', ['--in-pod', '1', '-f', composeFile, ...args], {
      cwd: root,
      stdio: 'inherit',
    }).status ?? 1;

  const passwordFile = join(root, '.local', 'grafana-admin-password');
  const ensureSecret = (): void =>
    ensureGrafanaSecret({
      readPasswordFile: () => {
        try {
          const content = fs.readFileSync(passwordFile, 'utf8').trim();
          return content === '' ? null : content;
        } catch {
          return null;
        }
      },
      writePasswordFile: (password) => {
        fs.mkdirSync(join(root, '.local'), { recursive: true });
        fs.writeFileSync(passwordFile, `${password}\n`, { mode: 0o600 });
      },
      generatePassword: () => randomBytes(24).toString('base64url'),
      secretExists: () => runCommand('podman', ['secret', 'exists', SECRET_NAME]).status === 0,
      createSecret: (password) => {
        const dir = fs.mkdtempSync(join(tmpdir(), 'grafana-secret-'));
        try {
          const secretFile = join(dir, 'password');
          fs.writeFileSync(secretFile, `${password}\n`, { mode: 0o600 });
          if (runCommand('podman', ['secret', 'exists', SECRET_NAME]).status === 0) {
            runCommand('podman', ['secret', 'rm', SECRET_NAME]);
          }
          const created = runCommand('podman', ['secret', 'create', SECRET_NAME, secretFile]);
          if (created.status !== 0) throw new Error(`podman secret create failed (exit ${created.status})`);
        } finally {
          fs.rmSync(dir, { recursive: true, force: true });
        }
      },
      print: (line) => console.log(line),
    });

  const prune = (): number => {
    const inspected = runCommand('podman', ['volume', 'inspect', TEMPO_VOLUME]);
    let mountpoint = '';
    try {
      mountpoint = (JSON.parse(inspected.stdout) as { Mountpoint?: string }[])[0]?.Mountpoint ?? '';
    } catch {
      mountpoint = '';
    }
    if (mountpoint === '') {
      console.error(`Tempo volume ${TEMPO_VOLUME} not found — is the obs stack up? Run: mise run obs up`);
      return 1;
    }
    const blocksDir = join(mountpoint, 'blocks');
    let entries: PruneEntry[] = [];
    try {
      entries = fs.readdirSync(blocksDir).map((name) => {
        const full = join(blocksDir, name);
        let mtimeMs = 0;
        try {
          mtimeMs = fs.statSync(full).mtimeMs;
        } catch {}
        return { path: full, sizeBytes: dirSizeBytes(full), mtimeMs };
      });
    } catch {
      console.log('Tempo blocks directory empty or missing — nothing to prune');
      return 0;
    }
    const total = entries.reduce((sum, e) => sum + e.sizeBytes, 0);
    const plan = planPrune(entries, TEMPO_VOLUME_CAP_BYTES);
    if (plan.length === 0) {
      console.log(`Tempo storage ${(total / 1024 / 1024).toFixed(1)} MiB is under the 1 GiB cap — nothing to prune`);
      return 0;
    }
    // Blocks must not be deleted under a running Tempo: stop it first.
    compose(['stop', 'tempo']);
    let freed = 0;
    for (const path of plan) {
      const entry = entries.find((e) => e.path === path);
      freed += entry?.sizeBytes ?? 0;
      fs.rmSync(path, { recursive: true, force: true });
      console.log(`pruned ${path}`);
    }
    compose(['start', 'tempo']);
    console.log(`Pruned ${(freed / 1024 / 1024).toFixed(1)} MiB of Tempo blocks (cap 1 GiB)`);
    return 0;
  };

  return {
    ensureSecret,
    compose,
    tailscaleServe: () =>
      spawnSync('tailscale', ['serve', '--bg', '--https=8444', 'http://127.0.0.1:3000'], {
        stdio: 'inherit',
      }).status ?? 1,
    prune,
    print: (line) => console.log(line),
    printErr: (line) => console.error(line),
  };
}
