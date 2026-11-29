// Stack clean — TypeScript port of .mise/tasks/clean.sh.
// Stops the stack and deletes all data (down -v), after a typed
// confirmation unless -y/--yes was given. Benign-noise filtering is
// shared with down.ts.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { type ComposeDownResult, filterDownOutput, hasRealDownError } from './down.ts';

export const CONFIRM_PROMPT = "This deletes the jobs database and every artifact. Type 'clean' to confirm: ";
export const CONFIRM_ANSWER = 'clean';

export interface CleanDeps {
  prompt: (message: string) => Promise<string>;
  runComposeDown: () => ComposeDownResult;
  print: (line: string) => void;
}

export interface CleanOptions {
  confirmed: boolean;
}

/** Resolves the confirmation from env (mise usage_yes). */
export function resolveCleanOptions(env: Record<string, string | undefined>): CleanOptions {
  return { confirmed: env.usage_yes === 'true' };
}

/** The confirmation answer must be exactly `clean` (shell `read` trims IFS). */
export function isCleanAnswer(answer: string): boolean {
  return answer.trim() === CONFIRM_ANSWER;
}

/** Confirms (unless skipped), runs down -v, and returns its exit code. */
export async function runClean(options: CleanOptions, deps: CleanDeps): Promise<number> {
  if (!options.confirmed) {
    const answer = await deps.prompt(CONFIRM_PROMPT);
    if (!isCleanAnswer(answer)) {
      deps.print('Aborted.');
      return 1;
    }
  }
  const { status, output } = deps.runComposeDown();
  const filtered = filterDownOutput(output);
  if (filtered !== '') {
    for (const line of filtered.slice(0, -1).split('\n')) deps.print(line);
  }
  if (status !== 0 && hasRealDownError(output)) return status;
  return 0;
}

/** Real deps for the mise task (stdin prompt + podman-compose subprocess). */
export function createDefaultDeps(root: string): CleanDeps {
  return {
    prompt: (message) =>
      new Promise((resolve) => {
        const rl = createInterface({
          input: process.stdin,
          ...(process.stdin.isTTY === true ? { output: process.stderr } : {}),
        });
        let answered = false;
        rl.question(message, (answer) => {
          answered = true;
          rl.close();
          resolve(answer);
        });
        rl.on('close', () => {
          if (!answered) resolve('');
        });
      }),
    runComposeDown: () => {
      const tmpFile = join(tmpdir(), `clean-compose-${process.pid}-${Date.now()}.log`);
      const fd = fs.openSync(tmpFile, 'w');
      let status: number;
      try {
        const result = spawnSync('podman-compose', ['down', '-v'], {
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
