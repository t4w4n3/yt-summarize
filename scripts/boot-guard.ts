// Boot-time guard installer — copies the host-network wait script and the
// podman-restart drop-in into ~/.config/systemd/user/ and reloads user units.
// Prevents the reboot race where pasta starts before DHCP finishes and the
// rootless bridges lose external egress (see scripts/wait-host-network.sh).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { dirname, join } from 'node:path';

export interface BootGuardDeps {
  homeDir: () => string;
  ensureDir: (dir: string) => void;
  readFile: (path: string) => string | null;
  writeFile: (path: string, content: string, mode: number) => void;
  makeExecutable: (path: string) => void;
  reloadUserUnits: () => number;
  print: (line: string) => void;
}

/**
 * Copies scripts/wait-host-network.sh and scripts/wait-host-network.conf
 * into the user's systemd directory, then reloads user units if anything
 * changed. Idempotent: identical targets are reported `unchanged`, are not
 * rewritten, and skip the reload (the script is still ensured executable).
 * Returns 0 on success, 1 when a source is missing or the reload fails.
 */
export function runInstallBootGuard(deps: BootGuardDeps, root: string): number {
  const scriptSource = join(root, 'scripts', 'wait-host-network.sh');
  const confSource = join(root, 'scripts', 'wait-host-network.conf');
  const scriptContent = deps.readFile(scriptSource);
  const confContent = deps.readFile(confSource);
  if (scriptContent === null || confContent === null) {
    deps.print(
      `boot-guard: missing source file(s): ${scriptContent === null ? scriptSource : ''} ${confContent === null ? confSource : ''}`.trim(),
    );
    return 1;
  }
  const userDir = join(deps.homeDir(), '.config', 'systemd', 'user');
  const scriptTarget = join(userDir, 'scripts', 'wait-host-network.sh');
  const confTarget = join(userDir, 'podman-restart.service.d', 'wait-host-network.conf');
  const entries = [
    { content: scriptContent, target: scriptTarget, mode: 0o755 },
    { content: confContent, target: confTarget, mode: 0o644 },
  ];
  let changed = false;
  for (const entry of entries) {
    if (deps.readFile(entry.target) === entry.content) {
      deps.print(`unchanged ${entry.target}`);
    } else {
      deps.ensureDir(dirname(entry.target));
      deps.writeFile(entry.target, entry.content, entry.mode);
      deps.print(`installed ${entry.target}`);
      changed = true;
    }
  }
  deps.makeExecutable(scriptTarget);
  if (!changed) return 0;
  const reloadStatus = deps.reloadUserUnits();
  if (reloadStatus !== 0) {
    deps.print(`boot-guard: systemctl --user daemon-reload failed with ${reloadStatus}`);
    return 1;
  }
  return 0;
}

/** Real deps for the mise task (host filesystem + systemctl --user). */
export function createDefaultDeps(): BootGuardDeps {
  return {
    homeDir: () => process.env.HOME ?? '',
    ensureDir: (dir) => fs.mkdirSync(dir, { recursive: true }),
    readFile: (path) => {
      try {
        return fs.readFileSync(path, 'utf8');
      } catch {
        return null;
      }
    },
    writeFile: (path, content, mode) => fs.writeFileSync(path, content, { mode }),
    makeExecutable: (path) => fs.chmodSync(path, 0o755),
    reloadUserUnits: () => spawnSync('systemctl', ['--user', 'daemon-reload'], { stdio: 'inherit' }).status ?? 1,
    print: (line) => console.log(line),
  };
}
