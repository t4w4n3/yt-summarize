// Stack down — TypeScript port of .mise/tasks/down.sh.
// Stops the stack (keeps volumes), filters podman-compose's benign noise,
// and treats a failure caused only by that noise as success.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// podman-compose 1.3.0 is noisy on idempotent runs (it tries `podman rm -f`
// even when nothing exists) and the rootless worker teardown can race
// netavark setns. Those lines are benign; every other `Error:` is real.
// INTENTIONAL: benign-noise filtering — re-evaluate when bumping podman-compose >1.3.0 / podman >5.4 / netavark >1.14.
const BENIGN_NOISE_RE =
  /^(?:Error: no (?:container|pod) with (?:name or ID|ID or name).*found: no such (?:container|pod)|Error: removing container .* netavark: setns: IO error: Invalid argument)$/;
const BENIGN_PREFIX_RE = /^Error: no (?:container|pod) with/;
const NETAVARK_RE = /netavark: setns/;
const REAL_ERROR_RE = /^Error:/;

/** Drops the benign podman-compose/netavark noise lines, keeps everything else. */
export function filterDownOutput(output: string): string {
  if (output === '') return '';
  const lines = output.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  const kept = lines.filter((line) => !BENIGN_NOISE_RE.test(line));
  return kept.length === 0 ? '' : `${kept.join('\n')}\n`;
}

/** True when a real `^Error:` line remains after dropping the benign family. */
export function hasRealDownError(output: string): boolean {
  return output
    .split('\n')
    .some((line) => REAL_ERROR_RE.test(line) && !BENIGN_PREFIX_RE.test(line) && !NETAVARK_RE.test(line));
}

export interface ComposeDownResult {
  status: number;
  output: string;
}

export interface DownDeps {
  runComposeDown: () => ComposeDownResult;
  print: (line: string) => void;
}

/** Stops the stack; returns the compose exit code on a real failure, else 0. */
export function runDown(deps: DownDeps): number {
  const { status, output } = deps.runComposeDown();
  const filtered = filterDownOutput(output);
  if (filtered !== '') {
    for (const line of filtered.slice(0, -1).split('\n')) deps.print(line);
  }
  if (status !== 0 && hasRealDownError(output)) return status;
  return 0;
}

/** Real deps for the mise task (podman-compose subprocess via a shared temp file). */
export function createDefaultDeps(root: string): DownDeps {
  return {
    runComposeDown: () => {
      const tmpFile = join(tmpdir(), `down-compose-${process.pid}-${Date.now()}.log`);
      const fd = fs.openSync(tmpFile, 'w');
      let status: number;
      try {
        const result = spawnSync('podman-compose', ['down'], {
          cwd: root,
          stdio: ['ignore', fd, fd],
        });
        status = result.status ?? 1;
      } finally {
        fs.closeSync(fd);
      }
      try {
        return { status, output: fs.readFileSync(tmpFile, 'utf8') };
      } finally {
        fs.rmSync(tmpFile, { force: true });
      }
    },
    print: (line) => console.log(line),
  };
}
