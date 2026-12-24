// Container image CVE gate — builds the three Dockerfile targets
// (app, worker, vpn) and scans each built image with Trivy.
// `trivy fs` cannot see OS packages inside a built image, so this is
// the only check covering the base layers (Debian libs, ffmpeg,
// yt-dlp's Python venv). Severity is pinned to HIGH,CRITICAL with
// --ignore-unfixed, mirroring the fs gate's refusal to go permanently
// red on unfixed advisories; LOW/MEDIUM in the Debian bases would
// otherwise block on every point-release lag.
import { spawnSync } from 'node:child_process';
import { computeCacheBust } from './up.ts';

export const IMAGE_TARGETS = ['app', 'worker', 'vpn'] as const;

export interface SecurityImageCommand {
  label: string;
  command: string;
  args: string[];
}

export interface SecurityImagesDeps {
  cacheBust: string;
  run: (command: string, args: string[]) => number;
  print: (line: string) => void;
  printErr: (line: string) => void;
}

function imageTag(target: string): string {
  return `localhost/summarize-yt-${target}:trivy`;
}

/** Build every target first, then scan each built image in order. */
export function securityImageCommands(cacheBust: string): SecurityImageCommand[] {
  const builds = IMAGE_TARGETS.map((target) => ({
    label: `── podman build ${target} image (trivy target)`,
    command: 'podman',
    args: [
      'build',
      '--target',
      target,
      '--build-arg',
      `CACHE_BUST=${cacheBust}`,
      '-f',
      'image/Dockerfile',
      '-t',
      imageTag(target),
      '.',
    ],
  }));
  const scans = IMAGE_TARGETS.map((target) => ({
    label: `── trivy image ${target} (HIGH,CRITICAL, fixed only)`,
    command: 'trivy',
    args: [
      'image',
      '--scanners',
      'vuln',
      '--severity',
      'HIGH,CRITICAL',
      '--exit-code',
      '1',
      '--ignore-unfixed',
      imageTag(target),
    ],
  }));
  return [...builds, ...scans];
}

/** Runs every check; returns 1 when any failed, 0 when all passed. */
export function runSecurityImages(deps: SecurityImagesDeps): number {
  let status = 0;
  for (const entry of securityImageCommands(deps.cacheBust)) {
    deps.print(entry.label);
    if (deps.run(entry.command, entry.args) !== 0) status = 1;
  }
  if (status !== 0) {
    deps.printErr('security FAILED (see output above)');
    return 1;
  }
  deps.print('all security image checks passed');
  return 0;
}

function gitHead(root: string): string | null {
  const result = spawnSync('git', ['rev-parse', 'HEAD'], {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  const head = (result.stdout ?? '').trim();
  return result.status === 0 && head !== '' ? head : null;
}

function gitPorcelain(root: string): string {
  const result = spawnSync('git', ['status', '--porcelain'], {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  return result.status === 0 ? (result.stdout ?? '') : '';
}

/** Real deps for the mise task (subprocesses, inherited stdio). */
export function createDefaultDeps(root: string): SecurityImagesDeps {
  return {
    cacheBust: computeCacheBust(gitHead(root), gitPorcelain(root), Math.floor(Date.now() / 1000)),
    run: (command, args) => spawnSync(command, args, { cwd: root, stdio: 'inherit' }).status ?? 1,
    print: (line) => console.log(line),
    printErr: (line) => console.error(line),
  };
}
