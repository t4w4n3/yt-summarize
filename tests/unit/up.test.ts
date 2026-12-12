/**
 * Unit tests — scripts/up.ts (stack bring-up, phase 5).
 *
 * Category: unit — pure helpers and the up orchestration with stubbed deps.
 * The real podman-compose build stays manual (`mise run up`).
 *
 * Why these exist: up is the front door of the stack — a wrong CACHE_BUST
 * would reuse a stale image, a dropped noise filter would drown real
 * errors in benign ones (or hide a real failure behind the tolerance),
 * and a botched .env load would break compose interpolation or the
 * reported port.
 *
 * Run: pnpm run test:unit
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';
import {
  computeCacheBust,
  filterComposeOutput,
  hasRealComposeError,
  parseDotEnv,
  resolveStackPort,
  runUp,
  type UpDeps,
  VOLUMES,
} from '../../scripts/up.ts';

describe('up — parseDotEnv', () => {
  it('parses the KEY=VAL lines of a real .env and ignores comments/blanks', () => {
    const parsed = parseDotEnv(
      [
        '# Project defaults. API credentials are intentionally not stored here.',
        'PORT=8080',
        '',
        'STT_MODEL=microsoft/mai-transcribe-2.5',
        'MULLVAD_PROXY=socks5h://vpn:1080',
        '# LLM_MODEL left to the code default',
        'LLM_THINKING=high',
      ].join('\n'),
    );
    assert.deepEqual(parsed, {
      PORT: '8080',
      STT_MODEL: 'microsoft/mai-transcribe-2.5',
      MULLVAD_PROXY: 'socks5h://vpn:1080',
      LLM_THINKING: 'high',
    });
  });

  it('keeps = inside values, strips quotes and tolerates spaces around =', () => {
    const parsed = parseDotEnv('A=b=c\nB = "quoted value"\nC=\'single\'\nD = plain \n');
    assert.deepEqual(parsed, { A: 'b=c', B: 'quoted value', C: 'single', D: 'plain' });
  });
});

describe('up — computeCacheBust', () => {
  it('is the HEAD sha on a clean tree', () => {
    assert.equal(computeCacheBust('abc123', '', 999), 'abc123');
  });

  it('falls back to the epoch seconds when git HEAD is unavailable', () => {
    assert.equal(computeCacheBust(null, '', 1700000000), '1700000000');
  });

  it('suffixes -dirty-<sha256[:8]> of the raw porcelain output on a dirty tree', () => {
    const porcelain = ' M compose.yaml\n?? scripts/up.ts\n';
    const digest = createHash('sha256').update(porcelain).digest('hex').slice(0, 8);
    assert.equal(computeCacheBust('abc123', porcelain, 999), `abc123-dirty-${digest}`);
    assert.match(computeCacheBust('abc123', porcelain, 999), /^abc123-dirty-[0-9a-f]{8}$/);
  });

  it('treats a whitespace-only porcelain as dirty (shell -n on the raw output)', () => {
    assert.match(computeCacheBust('abc123', ' \n', 999), /^abc123-dirty-[0-9a-f]{8}$/);
  });
});

describe('up — compose noise filtering', () => {
  const BENIGN_CONTAINER = 'Error: no container with name or ID summarize-yt-app-1 found: no such container';
  const BENIGN_POD = 'Error: no pod with ID or name foo found: no such pod';

  it('drops the benign podman-compose noise lines and keeps everything else', () => {
    const output = `[+] up 3/3\n${BENIGN_CONTAINER}\n${BENIGN_POD}\nContainer done\n`;
    assert.equal(
      filterComposeOutput(output),
      '[+] up 3/3\nContainer done\n',
      'only the two benign Error lines must be filtered',
    );
  });

  it('keeps a real Error: line (not matching the benign pattern)', () => {
    const output = 'Error: something exploded\n';
    assert.equal(filterComposeOutput(output), output);
  });

  it('returns empty output when every line is benign noise', () => {
    assert.equal(filterComposeOutput(`${BENIGN_CONTAINER}\n`), '');
  });

  it('hasRealComposeError only fires on a ^Error: line outside the benign family', () => {
    assert.equal(hasRealComposeError('Error: build failed\n'), true, 'a real build error must fail the task');
    assert.equal(hasRealComposeError(`${BENIGN_CONTAINER}\n`), false, 'benign noise must not fail the task');
    assert.equal(
      hasRealComposeError('Error: no container with name foo\n'),
      false,
      'a no-container line without the found suffix is dropped by the second grep too',
    );
    assert.equal(hasRealComposeError('[+] up 3/3\n'), false);
    assert.equal(hasRealComposeError(''), false);
    assert.equal(
      hasRealComposeError('  Error: indented\n'),
      false,
      'the shell grep anchors ^Error:, an indented line is not a real error',
    );
  });
});

describe('up — resolveStackPort', () => {
  it('uses PORT when set and 8080 otherwise (shell PORT default)', () => {
    assert.equal(resolveStackPort({ PORT: '9090' }), '9090');
    assert.equal(resolveStackPort({}), '8080');
    assert.equal(resolveStackPort({ PORT: '' }), '8080', 'an empty PORT falls back to 8080');
  });
});

// --- Orchestration with stubbed deps ----------------------------------------

function stubDeps(): {
  deps: UpDeps;
  calls: string[];
  out: string[];
  err: string[];
  composeOutput: string;
  composeStatus: number;
  psStatus: number;
  secretsStatus: number;
} {
  const calls: string[] = [];
  const out: string[] = [];
  const err: string[] = [];
  const holder = {
    composeOutput: '[+] up 3/3\n',
    composeStatus: 0,
    psStatus: 0,
    secretsStatus: 0,
  };
  const deps: UpDeps = {
    syncSecretsExists: () => {
      calls.push('syncSecretsExists');
      return true;
    },
    runSyncSecrets: () => {
      calls.push('runSyncSecrets');
      return holder.secretsStatus;
    },
    volumeMountpoint: (volume) => {
      calls.push(`volumeMountpoint ${volume}`);
      return `/mnt/${volume}`;
    },
    isDirectory: (path) => {
      calls.push(`isDirectory ${path}`);
      return true;
    },
    chownVolume: (mountpoint) => {
      calls.push(`chownVolume ${mountpoint}`);
    },
    gitHead: () => {
      calls.push('gitHead');
      return 'abc123';
    },
    gitPorcelain: () => {
      calls.push('gitPorcelain');
      return '';
    },
    nowSeconds: () => 1700000000,
    runComposeUp: (cacheBust) => {
      calls.push(`runComposeUp ${cacheBust}`);
      return { status: holder.composeStatus, output: holder.composeOutput };
    },
    composePs: () => {
      calls.push('composePs');
      return holder.psStatus;
    },
    print: (line) => out.push(line),
    printErr: (line) => err.push(line),
  };
  return {
    deps,
    calls,
    out,
    err,
    get composeOutput() {
      return holder.composeOutput;
    },
    set composeOutput(value: string) {
      holder.composeOutput = value;
    },
    get composeStatus() {
      return holder.composeStatus;
    },
    set composeStatus(value: number) {
      holder.composeStatus = value;
    },
    get psStatus() {
      return holder.psStatus;
    },
    set psStatus(value: number) {
      holder.psStatus = value;
    },
    get secretsStatus() {
      return holder.secretsStatus;
    },
    set secretsStatus(value: number) {
      holder.secretsStatus = value;
    },
  };
}

describe('up — runUp orchestration', () => {
  it('syncs secrets, chowns both volumes, builds with CACHE_BUST, filters output and reports the stack', () => {
    const s = stubDeps();
    const status = runUp('8080', s.deps);
    assert.equal(status, 0, `exit must be 0, got ${status}`);
    assert.deepEqual(
      s.calls.filter((c) => c.startsWith('volumeMountpoint') || c.startsWith('chownVolume')),
      [
        `volumeMountpoint ${VOLUMES[0]}`,
        `chownVolume /mnt/${VOLUMES[0]}`,
        `volumeMountpoint ${VOLUMES[1]}`,
        `chownVolume /mnt/${VOLUMES[1]}`,
      ],
      'both volumes must be inspected then chowned, in order',
    );
    assert.ok(s.calls.includes('runComposeUp abc123'), 'compose must receive CACHE_BUST=HEAD on a clean tree');
    assert.deepEqual(
      s.out,
      ['[+] up 3/3', '', 'Stack started: http://localhost:8080'],
      'filtered output, blank line, then the report',
    );
    assert.deepEqual(s.err, [], 'no warning on the happy path');
    assert.ok(s.calls.includes('composePs'), 'ps must run last');
  });

  it('warns but continues when sync-secrets fails', () => {
    const s = stubDeps();
    s.secretsStatus = 1;
    const status = runUp('8080', s.deps);
    assert.equal(status, 0, `a secrets failure must not fail up, got ${status}`);
    assert.deepEqual(s.err, ['WARNING: sync-secrets failed; worker may lack credentials']);
    assert.ok(s.calls.includes('runComposeUp abc123'), 'compose must still run after a secrets failure');
  });

  it('skips sync-secrets entirely when the script is absent', () => {
    const s = stubDeps();
    s.deps.syncSecretsExists = () => false;
    const status = runUp('8080', s.deps);
    assert.equal(status, 0);
    assert.ok(!s.calls.includes('runSyncSecrets'), 'sync-secrets must not run when absent');
  });

  it('skips the chown when the volume mountpoint is missing or not a directory', () => {
    const s = stubDeps();
    s.deps.volumeMountpoint = () => '';
    runUp('8080', s.deps);
    assert.ok(!s.calls.some((c) => c.startsWith('chownVolume')), 'no chown without a mountpoint');
  });

  it('propagates a real compose failure after printing the filtered output', () => {
    const s = stubDeps();
    s.composeStatus = 3;
    s.composeOutput = '[+] building\nError: build failed\n';
    const status = runUp('8080', s.deps);
    assert.equal(status, 3, `the compose exit code must propagate, got ${status}`);
    assert.deepEqual(s.out, ['[+] building', 'Error: build failed'], 'the filtered output must print before the exit');
    assert.ok(!s.calls.includes('composePs'), 'ps must not run after a real failure');
  });

  it('tolerates a compose failure carrying only benign noise (the shell tolerance)', () => {
    const s = stubDeps();
    s.composeStatus = 1;
    s.composeOutput = 'Error: no container with name or ID x found: no such container\n';
    const status = runUp('8080', s.deps);
    assert.equal(status, 0, `benign-only failure must be tolerated like the shell, got ${status}`);
    assert.ok(s.calls.includes('composePs'), 'the stack report must still run');
  });

  it('propagates the ps exit code', () => {
    const s = stubDeps();
    s.psStatus = 7;
    assert.equal(runUp('8080', s.deps), 7);
  });
});
