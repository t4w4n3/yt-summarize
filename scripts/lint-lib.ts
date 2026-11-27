// Shared file-collection helpers for the lint* mise tasks — TypeScript port
// of the former scripts/lint-lib.sh (deleted in phase 7, no consumers
// left). Behaviour is pinned by tests/unit/lint-lib.test.ts (same kinds,
// same exclusions, same --changed union, same on-disk filter).
//
// Kinds: js (JS/TS/JSON), sh (shell), yaml (non-compose YAML),
//        compose (compose YAML), containerfile (Containerfile/Dockerfile),
//        md (Markdown).
import fs from 'node:fs';
import { basename } from 'node:path';

export type LintListMode = 'all' | '--changed';

export interface GitResult {
  stdout: string;
}

export type RunGit = (args: string[]) => GitResult;

/** Whether <path> belongs to lint kind <kind>. Mirrors lint_kind_matches. */
export function lintKindMatches(kind: string, path: string): boolean {
  const base = basename(path);
  switch (kind) {
    case 'js':
      return /\.(?:js|mjs|cjs|jsx|ts|tsx|json|jsonc)$/.test(base);
    case 'sh':
      return base.endsWith('.sh');
    case 'yaml': {
      if (!/\.(?:yml|yaml)$/.test(base)) return false;
      if (base.includes('compose')) return false;
      if (path === 'mise.lock' || path === 'pnpm-lock.yaml' || path === 'pnpm-workspace.yaml') return false;
      return true;
    }
    case 'compose':
      return /\.(?:yml|yaml)$/.test(base) && base.includes('compose');
    case 'containerfile':
      return /^[Cc]ontainerfile/.test(base) || /^[Dd]ockerfile/.test(base);
    case 'md': {
      if (!base.endsWith('.md')) return false;
      // LLM prompt templates are not documents (no H1, no headings by design).
      if (/^.*\/prompts\/.*\.md$/.test(path)) return false;
      return true;
    }
    default:
      return false;
  }
}

/**
 * Turns raw git output into the candidate list: one path per line, unique
 * and sorted, with paths absent from disk excluded (a deleted-but-unstaged
 * file is still in the index but there is nothing left to lint).
 */
export function parseGitFileList(output: string, exists: (path: string) => boolean = fs.existsSync): string[] {
  const seen = new Set<string>();
  for (const line of output.split('\n')) {
    if (line === '') continue;
    if (!exists(line)) continue;
    seen.add(line);
  }
  return [...seen].sort();
}

/** Splits a mise `[files]` var (whitespace-separated) into file paths. */
export function splitUsageFiles(raw: string | undefined): string[] {
  if (raw === undefined) return [];
  return raw.split(/\s+/).filter((part) => part !== '');
}

/**
 * Resolves the files a lint task lints: the explicit `[files]` arg when
 * given (verbatim, like the shell `read -a FILES`), else the git list
 * for <kind> (`--changed` when <changed>, else all tracked files).
 */
export function resolveLintFiles(
  kind: string,
  explicit: string[],
  changed: boolean,
  runGit: RunGit,
  exists: (path: string) => boolean = fs.existsSync,
): string[] {
  if (explicit.length > 0) return explicit;
  return lintListFiles(kind, changed ? '--changed' : 'all', runGit, exists);
}

/**
 * Lists repo files belonging to <kind>, one path per line.
 *   'all'       → every tracked + untracked-but-not-ignored file
 *   '--changed' → uncommitted files only (staged + unstaged + untracked;
 *                 deletions excluded — nothing left to lint)
 * `runGit` is injected so `--changed` can be tested without a real git.
 */
export function lintListFiles(
  kind: string,
  mode: LintListMode,
  runGit: RunGit,
  exists: (path: string) => boolean = fs.existsSync,
): string[] {
  const outputs =
    mode === '--changed'
      ? [
          runGit(['diff', '--name-only', 'HEAD', '--diff-filter=ACMR']).stdout,
          runGit(['ls-files', '--others', '--exclude-standard']).stdout,
        ]
      : [runGit(['ls-files', '--cached', '--others', '--exclude-standard']).stdout];
  return parseGitFileList(outputs.join('\n'), exists).filter((path) => lintKindMatches(kind, path));
}
