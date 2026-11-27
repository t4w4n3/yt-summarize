// Prerequisites checks — TypeScript port of .mise/tasks/doctor.sh.
// Each check is a testable function; `runDoctor` orchestrates the sections
// and the final verdict (exit 0 when no fatal check failed, 1 otherwise).
// Output lines and exit code are behaviour-identical to the shell version:
// only missing mise/node/pnpm/podman/podman-compose (or too old) are fatal;
// every other missing prerequisite is a warning (the shell's `fail=1` sites).
import { spawnSync } from 'node:child_process';
import { accessSync, constants, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const AARDVARK_PATH = '/usr/lib/podman/aardvark-dns';
export const MIN_NODE_MAJOR = 26;
export const MIN_PODMAN_COMPOSE = '1.5.0';
export const WG_CONF_RELATIVE = join('.local', 'mullvad-poc', 'wg0.conf');
export const OPENROUTER_GPG_RELATIVE = join('.secrets', 'openrouter.gpg');

// --- Pure helpers ----------------------------------------------------------

/** Formats a passing line (`  ok:   …`, aligned with the WARN lines). */
export function formatOk(message: string): string {
  return `  ok:   ${message}`;
}

/** Formats a warning line (`  WARN: …`). */
export function formatWarn(message: string): string {
  return `  WARN: ${message}`;
}

/**
 * Parses `node --version` output (e.g. `v26.13.1`) into its major number.
 * Returns null when the output does not start with `v` followed by digits
 * (the shell `sed` then left the whole string, which failed `-ge 26`).
 */
export function parseNodeMajor(versionOutput: string): number | null {
  const match = /^v(\d+)/.exec(versionOutput.trim());
  return match === null ? null : Number.parseInt(match[1] ?? '', 10);
}

/**
 * Extracts the podman-compose version from `--version` output (the number
 * after `podman-compose version `). Returns null when no version is
 * present (the shell treated it as missing).
 */
export function parsePodmanComposeVersion(versionOutput: string): string | null {
  const match = /podman-compose version ([0-9][0-9.]*)/.exec(versionOutput);
  return match === null ? null : (match[1] ?? null);
}

/**
 * Compares dotted versions the way the shell's `sort -V | head -n 1` did:
 * segment-wise numeric comparison where a shorter prefix-equal version
 * sorts first — so `1.5` is *below* `1.5.0`. Returns -1, 0 or 1.
 */
export function compareVersions(a: string, b: string): number {
  const segments = (value: string): number[] => value.split('.').map((segment) => Number.parseInt(segment, 10) || 0);
  const pa = segments(a);
  const pb = segments(b);
  const common = Math.min(pa.length, pb.length);
  for (let i = 0; i < common; i++) {
    const xa = pa[i] ?? 0;
    const xb = pb[i] ?? 0;
    if (xa !== xb) return xa < xb ? -1 : 1;
  }
  if (pa.length === pb.length) return 0;
  return pa.length < pb.length ? -1 : 1;
}

/** Whether `command` resolves to an executable file on `pathEnv` (`command -v`). */
export function isOnPath(command: string, pathEnv: string | undefined): boolean {
  if (pathEnv === undefined || pathEnv === '') return false;
  for (const dir of pathEnv.split(':')) {
    if (dir === '') continue;
    try {
      accessSync(join(dir, command), constants.X_OK);
      return true;
    } catch {}
  }
  return false;
}

// --- Checks ------------------------------------------------------------------

export interface CommandResult {
  status: number | null;
  stdout: string;
}

export interface DoctorDeps {
  runCommand: (command: string, args: string[], env?: Record<string, string>) => CommandResult;
  isOnPath: (command: string) => boolean;
  pathExists: (path: string) => boolean;
  isExecutable: (path: string) => boolean;
  homeDir: string;
  rootDir: string;
  print: (line: string) => void;
  printErr: (line: string) => void;
}

export interface CheckOutcome {
  ok: boolean;
  message: string;
  /** Fatal checks fail the whole gate; warnings never do (shell `fail=1` sites). */
  fatal: boolean;
}

export function checkMise(deps: DoctorDeps): CheckOutcome {
  if (!deps.isOnPath('mise')) {
    return { ok: false, message: 'mise not on PATH (install from https://mise.jdx.dev)', fatal: true };
  }
  const version = deps.runCommand('mise', ['--version']).stdout.trim().split(/\s+/)[0] ?? '';
  return { ok: true, message: `mise ${version}`, fatal: true };
}

export function checkNode(deps: DoctorDeps): CheckOutcome {
  const result = deps.runCommand('node', ['--version']);
  const version = result.status === 0 ? result.stdout.trim() : 'none';
  const major = parseNodeMajor(result.stdout);
  if (version !== 'none' && major !== null && major >= MIN_NODE_MAJOR) {
    return { ok: true, message: `node ${version} (>= ${MIN_NODE_MAJOR} required)`, fatal: true };
  }
  return { ok: false, message: `node >= ${MIN_NODE_MAJOR} required, got ${version}`, fatal: true };
}

export function checkPnpm(deps: DoctorDeps): CheckOutcome {
  const result = deps.runCommand('pnpm', ['--version']);
  if (result.status !== 0) {
    return { ok: false, message: 'pnpm missing (provided by mise — see mise.toml)', fatal: true };
  }
  return { ok: true, message: `pnpm ${result.stdout.trim()}`, fatal: true };
}

export function checkPodman(deps: DoctorDeps): CheckOutcome {
  const result = deps.runCommand('podman', ['--version']);
  if (result.status !== 0) {
    return { ok: false, message: 'podman missing (>= 5 required)', fatal: true };
  }
  return { ok: true, message: result.stdout.trim(), fatal: true };
}

export function checkPodmanCompose(deps: DoctorDeps): CheckOutcome {
  const result = deps.runCommand('podman-compose', ['--version']);
  const version = parsePodmanComposeVersion(result.stdout);
  if (version === null) {
    return { ok: false, message: 'podman-compose missing', fatal: true };
  }
  if (compareVersions(version, MIN_PODMAN_COMPOSE) < 0) {
    return {
      ok: false,
      message: `podman-compose ${version} (< 1.5 required, CMD healthcheck as JSON — run: mise install)`,
      fatal: true,
    };
  }
  return {
    ok: true,
    message: `podman-compose ${version} (>= 1.5 required, CMD healthcheck as JSON)`,
    fatal: true,
  };
}

export function checkAardvark(deps: DoctorDeps): CheckOutcome {
  if (deps.isExecutable(AARDVARK_PATH)) {
    return {
      ok: true,
      message:
        "aardvark-dns present (bridge service-name DNS — the worker resolves the 'vpn' sidecar by name since P2)",
      fatal: false,
    };
  }
  return {
    ok: false,
    message:
      "aardvark-dns missing — the worker cannot resolve the 'vpn' service name on the bridge network (see todo.md P2). Install it (ships with podman >= 4 + netavark) or run: mise run test-dns to see the failure.",
    fatal: false,
  };
}

export function checkEnvFile(deps: DoctorDeps): CheckOutcome {
  if (deps.pathExists(join(deps.rootDir, '.env'))) {
    return { ok: true, message: '.env present', fatal: false };
  }
  return { ok: false, message: '.env missing — run: mise run setup', fatal: false };
}

export function checkNodeModules(deps: DoctorDeps): CheckOutcome {
  if (deps.pathExists(join(deps.rootDir, 'node_modules'))) {
    return { ok: true, message: 'node_modules present', fatal: false };
  }
  return { ok: false, message: 'node_modules missing — run: mise run setup', fatal: false };
}

export function checkMullvadConf(deps: DoctorDeps): CheckOutcome {
  const confPath = join(deps.homeDir, WG_CONF_RELATIVE);
  if (deps.pathExists(confPath)) {
    return { ok: true, message: `${confPath} present (vpn sidecar ready)`, fatal: false };
  }
  return {
    ok: false,
    message:
      'Mullvad non configuré — lance: mise run mullvad init (README §Mullvad VPN). Sans config, le service vpn reste arrêté et les téléchargements échouent (ou MULLVAD_ENABLED=false dans .env pour désactiver).',
    fatal: false,
  };
}

export function checkOpenrouterGpg(deps: DoctorDeps): CheckOutcome {
  const gpgPath = join(deps.homeDir, OPENROUTER_GPG_RELATIVE);
  if (!deps.pathExists(gpgPath)) {
    return { ok: false, message: `${gpgPath} missing — paid stages will fail (see plan.md §4.4)`, fatal: false };
  }
  const gnupgDir = join(deps.homeDir, '.gnupg');
  const result = deps.runCommand('gpg', ['--quiet', '--batch', '--no-tty', '--decrypt', gpgPath], {
    GNUPGHOME: gnupgDir,
  });
  if (result.status === 0) {
    return { ok: true, message: `${gpgPath} decrypts with the host keyring`, fatal: false };
  }
  return { ok: false, message: `${gpgPath} present but does not decrypt with ${gnupgDir}`, fatal: false };
}

export function checkOpenrouterSecret(deps: DoctorDeps): CheckOutcome {
  const exists = deps.runCommand('podman', ['secret', 'exists', 'openrouter_key']);
  if (exists.status !== 0) {
    return {
      ok: false,
      message:
        "podman secret 'openrouter_key' missing — run: node scripts/sync-secrets.ts or mise run up (creates placeholder if no GPG)",
      fatal: false,
    };
  }
  const inspect = deps.runCommand('podman', ['secret', 'inspect', 'openrouter_key']);
  if (inspect.status !== 0) {
    return { ok: false, message: "podman secret 'openrouter_key' exists but cannot be inspected", fatal: false };
  }
  return {
    ok: true,
    message: "podman secret 'openrouter_key' exists (synced by scripts/sync-secrets.ts)",
    fatal: false,
  };
}

/**
 * Runs every section in the shell's order and returns the gate exit code:
 * 0 when every fatal check passed, 1 otherwise.
 */
export function runDoctor(deps: DoctorDeps): number {
  let failures = 0;
  const report = (section: string, outcomes: CheckOutcome[]): void => {
    deps.print(section);
    for (const outcome of outcomes) {
      deps.print(outcome.ok ? formatOk(outcome.message) : formatWarn(outcome.message));
      if (!outcome.ok && outcome.fatal) failures += 1;
    }
  };
  report('mise:', [checkMise(deps)]);
  report('toolchain (provided by mise):', [checkNode(deps), checkPnpm(deps)]);
  report('container tooling:', [checkPodman(deps), checkPodmanCompose(deps), checkAardvark(deps)]);
  report('project config:', [checkEnvFile(deps), checkNodeModules(deps)]);
  report('Mullvad VPN (YouTube downloads):', [checkMullvadConf(deps)]);
  report('secrets (only the paid pipeline stages need these; e2e tests do not):', [
    checkOpenrouterGpg(deps),
    checkOpenrouterSecret(deps),
  ]);
  deps.print('');
  if (failures === 0) {
    deps.print('All checks passed. Next: mise run up');
    return 0;
  }
  deps.printErr('Some checks failed — see WARN lines above.');
  return 1;
}

/** Real deps for the mise task (host filesystem + subprocesses). */
export function createDefaultDeps(rootDir: string): DoctorDeps {
  return {
    runCommand: (command, args, env) => {
      const result = spawnSync(command, args, { encoding: 'utf8', env: { ...process.env, ...env } });
      return { status: result.status, stdout: result.stdout ?? '' };
    },
    isOnPath: (command) => isOnPath(command, process.env.PATH),
    pathExists: (path) => existsSync(path),
    isExecutable: (path) => {
      try {
        accessSync(path, constants.X_OK);
        return true;
      } catch {
        return false;
      }
    },
    homeDir: process.env.HOME ?? homedir(),
    rootDir,
    print: (line) => console.log(line),
    printErr: (line) => console.error(line),
  };
}
