// Volume backup — TypeScript port of .mise/tasks/backup.sh.
// Snapshots the SQLite jobs DB (WAL-safe, via VACUUM INTO instead of a raw
// file copy — same guarantee as the former python3 sqlite backup API) and
// tars it together with the artifacts volume, then prunes old archives.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const DEFAULT_KEEP = 10;

/**
 * Top-level SQLite files that must never be archived or restored as
 * artifacts. The backup layout is flat (snapshot `jobs.db` + artifact
 * tree), so a stray `jobs.db` at the artifacts root — re-created by an
 * old restore's copyTree — would land at the same archive path as the
 * snapshot and overwrite it on extraction. Artifacts live under per-job
 * directories, so these names are only ever strays at the top level; a
 * nested `sub/jobs.db` is a legitimate artifact and is kept (the
 * `./` prefix anchors the tar excludes to the top level). Restore
 * reuses this list so old archives with a duplicate `./jobs.db` extract
 * the snapshot, not the stray.
 */
export const TOP_LEVEL_DB_FILES = ['jobs.db', 'jobs.db-wal', 'jobs.db-shm'] as const;

export interface BackupEnv {
  backupDir: string;
  keep: number;
}

export interface VolumePaths {
  jobsVol: string;
  artVol: string;
}

/** Resolves BACKUP_DIR/BACKUP_KEEP from env, mirroring the shell defaults. */
export function resolveBackupEnv(env: Record<string, string | undefined>, home: string): BackupEnv {
  const backupDir =
    env.BACKUP_DIR !== undefined && env.BACKUP_DIR !== '' ? env.BACKUP_DIR : join(home, '.local', 'backups');
  const parsed = env.BACKUP_KEEP === undefined ? Number.NaN : Number.parseInt(env.BACKUP_KEEP, 10);
  return { backupDir, keep: Number.isNaN(parsed) ? DEFAULT_KEEP : Math.max(0, parsed) };
}

/** Podman volume data directories for this stack, under the user's HOME. */
export function volumePaths(home: string): VolumePaths {
  const root = join(home, '.local', 'share', 'containers', 'storage', 'volumes');
  return {
    jobsVol: join(root, 'summarize-yt_jobs-data', '_data'),
    artVol: join(root, 'summarize-yt_artifacts', '_data'),
  };
}

/** Formats a date as the shell `date +%Y%m%d-%H%M%S` archive stamp (local time). */
export function backupStamp(date: Date): string {
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

/** Selects the archives to delete: everything but the newest `keep` by mtime. */
export function pruneCandidates(entries: Array<{ path: string; mtimeMs: number }>, keep: number): string[] {
  const sorted = [...entries].sort((a, b) => b.mtimeMs - a.mtimeMs);
  return sorted.slice(keep).map((entry) => entry.path);
}

/** Counts rows in the `jobs` table of a database file (throws when absent). */
export function countJobs(dbPath: string): number {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const row = db.prepare('SELECT COUNT(*) AS count FROM jobs').get() as { count: number } | undefined;
    return Number(row?.count ?? 0);
  } finally {
    db.close();
  }
}

/** Creates a consistent snapshot of a SQLite database at `destPath` (VACUUM INTO). */
export function snapshotDb(sourcePath: string, destPath: string): void {
  const db = new DatabaseSync(sourcePath);
  try {
    db.exec(`VACUUM INTO '${destPath.replace(/'/g, "''")}'`);
  } finally {
    db.close();
  }
}

export interface BackupDeps {
  dirExists: (path: string) => boolean;
  mkdirp: (path: string) => void;
  snapshotDb: (source: string, dest: string) => void;
  createArchive: (archive: string, tmpDir: string, artifactsDir: string) => number;
  listBackups: (dir: string) => Array<{ path: string; mtimeMs: number }>;
  deleteFile: (path: string) => void;
  countJobs: (dbPath: string) => number;
  duHuman: (path: string) => string;
  makeTmpDir: () => string;
  removeDir: (path: string) => void;
  now: () => Date;
  print: (line: string) => void;
  printErr: (line: string) => void;
}

/**
 * Runs the backup: snapshot + archive + prune + report.
 * Returns 0 on success, 1 when a volume directory is missing.
 */
export function runBackup(env: BackupEnv, home: string, deps: BackupDeps): number {
  deps.mkdirp(env.backupDir);
  const volumes = volumePaths(home);
  for (const vol of [volumes.jobsVol, volumes.artVol]) {
    if (!deps.dirExists(vol)) {
      deps.printErr(`Volume ${vol} not found — is the stack up? Run \`mise run up\` first.`);
      return 1;
    }
  }
  const archive = join(env.backupDir, `summarize-yt-${backupStamp(deps.now())}.tar.gz`);
  const tmp = deps.makeTmpDir();
  try {
    deps.snapshotDb(join(volumes.jobsVol, 'jobs.db'), join(tmp, 'jobs.db'));
    const tarStatus = deps.createArchive(archive, tmp, volumes.artVol);
    if (tarStatus !== 0) throw new Error(`tar failed (exit ${tarStatus})`);
    for (const path of pruneCandidates(deps.listBackups(env.backupDir), env.keep)) {
      deps.deleteFile(path);
    }
    const nJobs = deps.countJobs(join(tmp, 'jobs.db'));
    const size = deps.duHuman(archive);
    deps.print(`Backed up ${nJobs} job(s) to ${archive} (${size}), keeping the last ${env.keep} backups.`);
    return 0;
  } finally {
    deps.removeDir(tmp);
  }
}

/** Real deps for the mise task (host filesystem + tar/du subprocesses). */
export function createDefaultDeps(): BackupDeps {
  return {
    dirExists: (path) => {
      try {
        return fs.statSync(path).isDirectory();
      } catch {
        return false;
      }
    },
    mkdirp: (path) => {
      fs.mkdirSync(path, { recursive: true });
    },
    snapshotDb,
    createArchive: (archive, tmpDir, artifactsDir) => {
      const result = spawnSync(
        'tar',
        [
          'czf',
          archive,
          '-C',
          tmpDir,
          'jobs.db',
          '-C',
          artifactsDir,
          ...TOP_LEVEL_DB_FILES.map((n) => `--exclude=./${n}`),
          '.',
        ],
        { stdio: 'inherit' },
      );
      return result.status ?? 1;
    },
    listBackups: (dir) =>
      fs
        .readdirSync(dir)
        .filter((name) => name.startsWith('summarize-yt-') && name.endsWith('.tar.gz'))
        .map((name) => {
          const path = join(dir, name);
          return { path, mtimeMs: fs.statSync(path).mtimeMs };
        }),
    deleteFile: (path) => {
      fs.rmSync(path, { force: true });
    },
    countJobs,
    duHuman: (path) => {
      const result = spawnSync('du', ['-h', path], { encoding: 'utf8' });
      return (result.stdout ?? '').split('\t')[0]?.trim() ?? '';
    },
    makeTmpDir: () => fs.mkdtempSync(join(tmpdir(), 'backup-')),
    removeDir: (path) => {
      fs.rmSync(path, { recursive: true, force: true });
    },
    now: () => new Date(),
    print: (line) => console.log(line),
    printErr: (line) => console.error(line),
  };
}
