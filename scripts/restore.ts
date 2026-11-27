// Volume restore — TypeScript port of .mise/tasks/restore.sh.
// Validates a summarize-yt backup archive, asks for confirmation (unless
// --yes), wipes both volumes, restores the snapshot + artifacts, and starts
// the stack. The confirmation prompt reads one line from stdin (injectable).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { countJobs, TOP_LEVEL_DB_FILES, volumePaths } from './backup.ts';

export const CONFIRM_PROMPT =
  "This REPLACES the jobs database and every artifact with the backup. Type 'restore' to confirm: ";
export const CONFIRM_ANSWER = 'restore';

export interface RestoreArgs {
  file: string | null;
  yes: boolean;
}

/**
 * Parses direct-invocation argv (`<file>` + `-y`/`--yes`). When the task is
 * run through mise, the USAGE env vars take precedence (handled by the task).
 */
export function parseRestoreArgs(argv: string[]): RestoreArgs {
  let file: string | null = null;
  let yes = false;
  for (const token of argv) {
    if (token === '-y' || token === '--yes') {
      yes = true;
    } else if (!token.startsWith('-') && file === null) {
      file = token;
    }
  }
  return { file, yes };
}

/** The confirmation answer must be exactly `restore` (shell `read` trims IFS). */
export function isRestoreAnswer(answer: string): boolean {
  return answer.trim() === CONFIRM_ANSWER;
}

/** A backup archive must list a top-level `jobs.db` entry (shell `grep -qx`). */
export function looksLikeBackup(entries: string[]): boolean {
  return entries.includes('jobs.db');
}

export interface RestoreDeps {
  fileExists: (path: string) => boolean;
  listArchive: (archive: string) => string[] | null;
  prompt: (message: string) => Promise<string>;
  stopStack: () => void;
  extractArchive: (archive: string, dest: string) => number;
  wipeDir: (dir: string) => void;
  copyFile: (src: string, dest: string) => void;
  copyTree: (src: string, dest: string) => void;
  appExists: () => boolean;
  startStack: () => number;
  upStack: () => number;
  countJobs: (dbPath: string) => number;
  makeTmpDir: () => string;
  removeDir: (path: string) => void;
  print: (line: string) => void;
  printErr: (line: string) => void;
}

/**
 * Runs the restore. Returns 0 on success, 1 when validation fails or the
 * confirmation is aborted (podman-compose start/up failures propagate).
 */
export async function runRestore(archive: string, yes: boolean, home: string, deps: RestoreDeps): Promise<number> {
  if (!deps.fileExists(archive)) {
    deps.printErr(`No such file: ${archive}`);
    return 1;
  }
  const entries = deps.listArchive(archive);
  if (entries === null || !looksLikeBackup(entries)) {
    deps.printErr(`${archive} does not look like a summarize-yt backup (missing jobs.db).`);
    return 1;
  }
  if (!yes) {
    const answer = await deps.prompt(CONFIRM_PROMPT);
    if (!isRestoreAnswer(answer)) {
      deps.print('Aborted.');
      return 1;
    }
  }
  const volumes = volumePaths(home);
  const tmp = deps.makeTmpDir();
  try {
    deps.print("[restore] stopping the stack (containers may stay down if they don't exist)...");
    deps.stopStack();
    const extractStatus = deps.extractArchive(archive, tmp);
    if (extractStatus !== 0) throw new Error(`tar extraction failed (exit ${extractStatus})`);
    deps.wipeDir(volumes.jobsVol);
    deps.copyFile(join(tmp, 'jobs.db'), join(volumes.jobsVol, 'jobs.db'));
    deps.wipeDir(volumes.artVol);
    deps.copyTree(tmp, volumes.artVol);
    let status: number;
    if (deps.appExists()) {
      deps.print('[restore] starting the stack...');
      status = deps.startStack();
    } else {
      deps.print('[restore] creating and starting the stack...');
      status = deps.upStack();
    }
    if (status !== 0) return status;
    const nJobs = deps.countJobs(join(volumes.jobsVol, 'jobs.db'));
    deps.print(`Restored ${nJobs} job(s) from ${archive}.`);
    return 0;
  } finally {
    deps.removeDir(tmp);
  }
}

/** Real deps for the mise task (host filesystem + tar/podman subprocesses). */
export function createDefaultDeps(): RestoreDeps {
  return {
    fileExists: (path) => fs.existsSync(path),
    listArchive: (archive) => {
      const result = spawnSync('tar', ['tzf', archive], { encoding: 'utf8' });
      if (result.status !== 0) return null;
      return (result.stdout ?? '').split('\n').filter(Boolean);
    },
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
    stopStack: () => {
      spawnSync('podman-compose', ['stop'], { stdio: 'ignore' });
    },
    extractArchive: (archive, dest) => {
      // Exclude a stray top-level jobs.db from the artifacts part of old
      // archives: without this, the later ./jobs.db entry overwrites the
      // snapshot at the same path during extraction (see backup.ts).
      const result = spawnSync(
        'tar',
        ['xzf', archive, '-C', dest, ...TOP_LEVEL_DB_FILES.map((n) => `--exclude=./${n}`)],
        { stdio: 'inherit' },
      );
      return result.status ?? 1;
    },
    wipeDir: (dir) => {
      // Like the shell `find -mindepth 1 -delete || true`: best-effort, the
      // directory itself is kept, and files owned by the container's remapped
      // UID that cannot be deleted are left behind instead of failing.
      fs.mkdirSync(dir, { recursive: true });
      for (const entry of fs.readdirSync(dir)) {
        try {
          fs.rmSync(join(dir, entry), { recursive: true, force: true });
        } catch {}
      }
    },
    copyFile: (src, dest) => {
      fs.copyFileSync(src, dest);
    },
    copyTree: (src, dest) => {
      // The extracted tree holds the snapshot (top-level jobs.db) next to
      // the artifacts; copying it into the artifacts volume would
      // re-create the stray that overwrites the next backup's snapshot.
      for (const entry of fs.readdirSync(src)) {
        if ((TOP_LEVEL_DB_FILES as readonly string[]).includes(entry)) continue;
        fs.cpSync(join(src, entry), join(dest, entry), { recursive: true });
      }
    },
    appExists: () => {
      const result = spawnSync('podman', ['ps', '-a', '--format', '{{.Names}}'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      return (result.stdout ?? '').split('\n').some((name) => name === 'summarize-yt_app_1');
    },
    startStack: () => {
      const result = spawnSync('podman-compose', ['start'], { stdio: 'inherit' });
      return result.status ?? 1;
    },
    upStack: () => {
      const result = spawnSync('podman-compose', ['up', '-d'], { stdio: 'inherit' });
      return result.status ?? 1;
    },
    countJobs,
    makeTmpDir: () => fs.mkdtempSync(join(tmpdir(), 'restore-')),
    removeDir: (path) => {
      fs.rmSync(path, { recursive: true, force: true });
    },
    print: (line) => console.log(line),
    printErr: (line) => console.error(line),
  };
}
