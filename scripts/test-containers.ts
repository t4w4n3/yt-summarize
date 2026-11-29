// Container smoke e2e — TypeScript port of .mise/tasks/test-containers.sh.
// Builds the image, starts the e2e stack, waits for app + fake worker,
// runs the container specs, and always tears the stack down.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { join } from 'node:path';
import { isOnPath } from './doctor.ts';

export const APP_ATTEMPTS = 60;
export const WORKER_ATTEMPTS = 30;
export const POLL_INTERVAL_MS = 2000;

/** The compose invocation (absolute -f: podman-compose re-opens paths). */
export function composeArgs(root: string): string[] {
  return ['-p', 'summarize-yt-e2e', '-f', join(root, 'e2e', 'compose.e2e.yaml')];
}

export interface ContainerPorts {
  appPort: string;
  workerPort: string;
}

/** Resolves the e2e ports from env (shell `${E2E_PORT:-4174}`). */
export function resolvePorts(env: Record<string, string | undefined>): ContainerPorts {
  return {
    appPort: env.E2E_PORT !== undefined && env.E2E_PORT !== '' ? env.E2E_PORT : '4174',
    workerPort: env.E2E_WORKER_PORT !== undefined && env.E2E_WORKER_PORT !== '' ? env.E2E_WORKER_PORT : '4175',
  };
}

export interface TestContainersDeps {
  hasPodmanCompose: () => boolean;
  wipeDataDir: () => void;
  makeDataDir: () => void;
  hasPodman: () => boolean;
  chownDataDir: () => void;
  composeUp: () => number;
  httpOk: (url: string) => boolean;
  sleep: (ms: number) => void;
  runSpecs: (ports: ContainerPorts) => number;
  cleanup: () => void;
  print: (line: string) => void;
  printErr: (line: string) => void;
}

/** Polls <url> up to <attempts> times; true when it becomes healthy. */
export function waitForHealthy(url: string, attempts: number, deps: TestContainersDeps): boolean {
  for (let i = 1; i <= attempts; i++) {
    if (deps.httpOk(url)) return true;
    if (i === attempts) return false;
    deps.sleep(POLL_INTERVAL_MS);
  }
  return false;
}

/** Runs the smoke test; always tears the stack down once started. */
export function runContainers(ports: ContainerPorts, deps: TestContainersDeps): number {
  if (!deps.hasPodmanCompose()) {
    deps.printErr('podman-compose required — run `mise run doctor`');
    return 1;
  }
  deps.wipeDataDir();
  deps.makeDataDir();
  if (deps.hasPodman()) deps.chownDataDir();
  try {
    deps.print('[test-containers] building image + starting stack (first run builds the image; be patient)...');
    const upStatus = deps.composeUp();
    if (upStatus !== 0) return upStatus;
    deps.print(`[test-containers] waiting for app on http://127.0.0.1:${ports.appPort}/ ...`);
    if (!waitForHealthy(`http://127.0.0.1:${ports.appPort}/`, APP_ATTEMPTS, deps)) {
      deps.printErr('app did not become healthy in time');
      return 1;
    }
    deps.print(`[test-containers] waiting for fake worker on http://127.0.0.1:${ports.workerPort}/healthz ...`);
    if (!waitForHealthy(`http://127.0.0.1:${ports.workerPort}/healthz`, WORKER_ATTEMPTS, deps)) {
      deps.printErr('worker did not become healthy in time');
      return 1;
    }
    deps.print('[test-containers] running stack specs against the container stack...');
    return deps.runSpecs(ports);
  } finally {
    deps.print('[test-containers] tearing down the stack...');
    deps.cleanup();
  }
}

/** Real deps for the mise task (podman-compose/curl/pnpm subprocesses). */
export function createDefaultDeps(root: string): TestContainersDeps {
  const dataDir = join(root, 'e2e', '.tmp', 'data');
  const compose = composeArgs(root);
  return {
    hasPodmanCompose: () => isOnPath('podman-compose', process.env.PATH),
    wipeDataDir: () => fs.rmSync(dataDir, { recursive: true, force: true }),
    makeDataDir: () => {
      fs.mkdirSync(dataDir, { recursive: true });
      try {
        fs.chmodSync(dataDir, 0o777);
      } catch {}
    },
    hasPodman: () => isOnPath('podman', process.env.PATH),
    chownDataDir: () => {
      spawnSync('podman', ['unshare', 'chown', '1000:1000', dataDir], { stdio: 'ignore' });
      try {
        fs.chmodSync(dataDir, 0o777);
      } catch {}
    },
    composeUp: () =>
      spawnSync('podman-compose', [...compose, 'up', '-d', '--build'], { cwd: root, stdio: 'inherit' }).status ?? 1,
    httpOk: (url) => spawnSync('curl', ['-sf', url], { stdio: 'ignore' }).status === 0,
    sleep: (ms) => {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
    },
    runSpecs: (p) =>
      spawnSync('pnpm', ['run', 'test:e2e:containers'], {
        cwd: root,
        stdio: 'inherit',
        env: { ...process.env, E2E_PORT: p.appPort, E2E_WORKER_PORT: p.workerPort },
      }).status ?? 1,
    cleanup: () => {
      spawnSync('podman-compose', [...compose, 'down', '-v'], { cwd: root, stdio: 'ignore' });
    },
    print: (line) => console.log(line),
    printErr: (line) => console.error(line),
  };
}
