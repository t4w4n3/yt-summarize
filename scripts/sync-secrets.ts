#!/usr/bin/env node
// Sync the host GPG-encrypted OpenRouter key into a podman secret (tmpfs,
// rootless-friendly). Called by `mise run up` / `mise run setup` before
// `podman-compose up`.
// - openrouter_key: decrypted from ~/.secrets/openrouter.gpg + ~/.gnupg (ciphertext at rest)
// If the source does not exist, a dummy placeholder is created so that
// compose's `external: true` does not fail and the worker can still start
// (paid stages will fail with a clear credential error).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

export const SECRET_NAME = 'openrouter_key';
export const PLACEHOLDER = 'sk-or-missing-placeholder';

export type SyncResult = 'synced' | 'placeholder-created' | 'placeholder-kept';

/** Bound on every external command (gpg/podman): a hung agent must not hang `up`. */
const COMMAND_TIMEOUT_MS = 60_000;

/**
 * Extracts the key from decrypted text: the last non-empty line, but only
 * when some line starts with `sk-or-` (mirrors the former grep + awk logic).
 * Returns null when no `sk-or-` line is present.
 */
export function extractSecretKey(decrypted: string): string | null {
  const lines = decrypted.split('\n');
  if (!lines.some((line) => line.startsWith('sk-or-'))) return null;
  const last = lines.filter((line) => line.trim() !== '').at(-1);
  return last === undefined ? null : last.trim();
}

export interface SyncOptions {
  homeDir?: string;
  tmpDir?: string;
}

interface CommandResult {
  status: number | null;
  stdout: string;
}

function runCommand(
  command: string,
  args: string[],
  options: { input?: string; env?: Record<string, string> } = {},
): CommandResult {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    timeout: COMMAND_TIMEOUT_MS,
    input: options.input,
    env: { ...process.env, ...options.env },
  });
  return { status: result.status, stdout: result.stdout ?? '' };
}

function secretExists(): boolean {
  return runCommand('podman', ['secret', 'exists', SECRET_NAME]).status === 0;
}

function createSecret(secretFile: string): void {
  const result = runCommand('podman', ['secret', 'create', SECRET_NAME, secretFile]);
  if (result.status !== 0) {
    throw new Error(`podman secret create failed (exit ${result.status ?? 'signal/timeout'})`);
  }
}

function removeSecret(): void {
  runCommand('podman', ['secret', 'rm', SECRET_NAME]);
}

export function syncOpenRouterKey(options: SyncOptions = {}): SyncResult {
  const homeDir = options.homeDir ?? process.env.HOME ?? homedir();
  const gpgFile = join(homeDir, '.secrets', 'openrouter.gpg');
  const gnupgDir = join(homeDir, '.gnupg');

  // Sur VPS sans lecteur smartcard, gpg-agent loggue à chaque decrypt
  // "can't connect to .../scdaemon" (bruit journal). On le désactive
  // proprement — pas de YubiKey sur ce host.
  // INTENTIONAL: disable-scdaemon sans carte - réévaluer si YubiKey déployée
  if (fs.existsSync(gnupgDir)) {
    const agentConf = join(gnupgDir, 'gpg-agent.conf');
    let alreadyDisabled = false;
    try {
      alreadyDisabled = fs.readFileSync(agentConf, 'utf8').includes('disable-scdaemon');
    } catch {}
    if (!alreadyDisabled) {
      try {
        fs.appendFileSync(agentConf, 'disable-scdaemon\n');
        fs.chmodSync(agentConf, 0o600);
      } catch {}
      runCommand('gpgconf', ['--kill', 'gpg-agent']);
    }
  }

  if (fs.existsSync(gpgFile) && fs.existsSync(gnupgDir)) {
    // Decrypted output stays in memory: no temp file ever holds the secret
    // at a permissive mode (the former shell version briefly had one at 0644).
    const decrypted = runCommand('gpg', ['--quiet', '--batch', '--no-tty', '--decrypt', gpgFile], {
      env: { GNUPGHOME: gnupgDir },
    });
    if (decrypted.status === 0) {
      const key = extractSecretKey(decrypted.stdout);
      if (key !== null) {
        const dir = fs.mkdtempSync(join(options.tmpDir ?? tmpdir(), 'sync-secrets-'));
        try {
          // mkdtemp creates the dir 0700; the file is created directly at
          // 0600, so no umask race can ever expose it.
          const secretFile = join(dir, 'key');
          fs.writeFileSync(secretFile, `${key}\n`, { mode: 0o600 });
          if (secretExists()) removeSecret();
          createSecret(secretFile);
        } finally {
          fs.rmSync(dir, { recursive: true, force: true });
        }
        console.log(`podman secret '${SECRET_NAME}' synced from ${gpgFile}`);
        return 'synced';
      }
      console.warn(`WARNING: decrypted ${gpgFile} did not contain sk-or- key`);
    } else {
      console.warn(`WARNING: could not decrypt ${gpgFile} with ${gnupgDir}`);
    }
  }

  // fallback: no GPG or decrypt failed → placeholder
  if (!secretExists()) {
    const result = runCommand('podman', ['secret', 'create', SECRET_NAME, '-'], { input: PLACEHOLDER });
    if (result.status !== 0) {
      throw new Error(`podman secret create failed (exit ${result.status ?? 'signal/timeout'})`);
    }
    console.log(`podman secret '${SECRET_NAME}' created as placeholder (no valid GPG source)`);
    return 'placeholder-created';
  }
  console.log(`podman secret '${SECRET_NAME}' already exists (kept; no valid GPG source)`);
  return 'placeholder-kept';
}

function main(): void {
  try {
    syncOpenRouterKey();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}

// ESM entrypoint guard — run when invoked directly via `node scripts/sync-secrets.ts`
const isDirectRun = process.argv[1]?.endsWith('sync-secrets.ts');
if (isDirectRun) main();
