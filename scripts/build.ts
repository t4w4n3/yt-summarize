// Container image build — TypeScript port of .mise/tasks/build.sh.
// Builds with a git-derived CACHE_BUST and propagates the compose exit code.
import { spawnSync } from 'node:child_process';
import { computeCacheBust } from './up.ts';

export interface BuildDeps {
  gitHead: () => string | null;
  gitPorcelain: () => string;
  nowSeconds: () => number;
  runComposeBuild: (cacheBust: string) => number;
}

/** Builds the image with a git-derived CACHE_BUST and returns its exit code. */
export function runBuild(deps: BuildDeps): number {
  const cacheBust = computeCacheBust(deps.gitHead(), deps.gitPorcelain(), deps.nowSeconds());
  return deps.runComposeBuild(cacheBust);
}

/** Real deps for the mise task (git + podman-compose subprocesses). */
export function createDefaultDeps(root: string): BuildDeps {
  return {
    gitHead: () => {
      const result = spawnSync('git', ['rev-parse', 'HEAD'], {
        cwd: root,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      const head = (result.stdout ?? '').trim();
      return result.status === 0 && head !== '' ? head : null;
    },
    gitPorcelain: () => {
      const result = spawnSync('git', ['status', '--porcelain'], {
        cwd: root,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      return result.status === 0 ? (result.stdout ?? '') : '';
    },
    nowSeconds: () => Math.floor(Date.now() / 1000),
    runComposeBuild: (cacheBust) =>
      spawnSync('podman-compose', ['build', '--build-arg', `CACHE_BUST=${cacheBust}`], {
        cwd: root,
        stdio: 'inherit',
      }).status ?? 1,
  };
}
