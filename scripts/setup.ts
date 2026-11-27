// One-time setup — TypeScript port of .mise/tasks/setup.sh.
// Creates .env from the example, installs pnpm deps + the Playwright
// browser, syncs host secrets, and generates the Mullvad keypair.
// Secrets-sync and Mullvad failures are non-fatal (the shell `|| echo`);
// the .env copy, pnpm install and browser install abort on failure
// (the shell `set -e`).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { join } from 'node:path';
import { createDefaultDeps as createUpDeps } from './up.ts';

export interface SetupDeps {
  envExists: () => boolean;
  createEnvFile: () => number;
  installDeps: () => number;
  installPlaywright: () => number;
  syncSecretsExists: () => boolean;
  runSyncSecrets: () => number;
  initMullvad: () => number;
  print: (line: string) => void;
}

/** Runs the setup. Returns the first failing hard step's exit code. */
export function runSetup(deps: SetupDeps): number {
  if (!deps.envExists()) {
    const status = deps.createEnvFile();
    if (status !== 0) return status;
    deps.print('Created .env from .env.example (tune PORT / model settings there).');
  } else {
    deps.print('.env already exists; leaving it untouched.');
  }
  const installStatus = deps.installDeps();
  if (installStatus !== 0) return installStatus;
  const playwrightStatus = deps.installPlaywright();
  if (playwrightStatus !== 0) return playwrightStatus;

  deps.print('');
  // Sync the podman secret (openrouter key) so `mise run up` can run as `node`.
  if (deps.syncSecretsExists()) {
    if (deps.runSyncSecrets() !== 0) {
      deps.print('  (secrets sync skipped — GPG source absent, placeholders created)');
    }
  }

  deps.print('');
  deps.print('Mullvad VPN (YouTube downloads) — paire de clés WireGuard:');
  if (deps.initMullvad() !== 0) {
    deps.print("  (configurable plus tard: 'mise run mullvad init' ou MULLVAD_ENABLED=false)");
  }

  deps.print('');
  deps.print('Setup complete.');
  deps.print('  Next: mise run up      # build and start the stack');
  deps.print('        mise run test    # run the hermetic e2e suite (no stack needed)');
  return 0;
}

/** Real deps for the mise task (host filesystem + pnpm/mise subprocesses). */
export function createDefaultDeps(root: string): SetupDeps {
  const upDeps = createUpDeps(root);
  const run = (command: string, args: string[]): number =>
    spawnSync(command, args, { cwd: root, stdio: 'inherit' }).status ?? 1;
  return {
    envExists: () => fs.existsSync(join(root, '.env')),
    createEnvFile: () => run('cp', ['.env.example', '.env']),
    installDeps: () => run('pnpm', ['install', '--frozen-lockfile']),
    installPlaywright: () => run('pnpm', ['exec', 'playwright', 'install', 'chromium']),
    syncSecretsExists: upDeps.syncSecretsExists,
    runSyncSecrets: upDeps.runSyncSecrets,
    initMullvad: () => run('mise', ['run', 'mullvad', 'init']),
    print: (line) => console.log(line),
  };
}
