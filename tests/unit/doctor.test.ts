/**
 * Unit tests — scripts/doctor.ts (prerequisites checks, phase 5).
 *
 * Category: unit — pure helpers and the check orchestration with stubbed
 * command/filesystem deps. The real host checks stay manual (`mise run doctor`).
 *
 * Why these exist: doctor is the first gate a contributor runs. A wrong
 * version comparison (node 25 accepted, podman-compose 1.5 rejected or
 * vice versa) or a warning accidentally made fatal would break setup for no
 * reason — or let a broken toolchain ship silently.
 *
 * Run: pnpm run test:unit
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import {
  type CommandResult,
  checkAardvark,
  checkEnvFile,
  checkMise,
  checkMullvadConf,
  checkNode,
  checkNodeModules,
  checkOpenrouterGpg,
  checkOpenrouterSecret,
  checkPnpm,
  checkPodman,
  checkPodmanCompose,
  compareVersions,
  type DoctorDeps,
  formatOk,
  formatWarn,
  isOnPath,
  parseNodeMajor,
  parsePodmanComposeVersion,
  runDoctor,
} from '../../scripts/doctor.ts';

describe('doctor — line formatting', () => {
  it('formatOk / formatWarn use the shell alignment (8-char prefixes)', () => {
    assert.equal(formatOk('mise 2026.10.19'), '  ok:   mise 2026.10.19');
    assert.equal(formatWarn('pnpm missing'), '  WARN: pnpm missing');
    assert.equal(formatOk('x').length, formatWarn('x').length + 0, 'prefixes must align (ok: + 3 spaces vs WARN: + 1)');
  });
});

describe('doctor — parseNodeMajor', () => {
  const cases: Array<[string, number | null]> = [
    ['v26.13.1', 26],
    ['v26.13.1\n', 26],
    ['v25.9.0', 25],
    ['v26', 26],
    ['26.13.1', null],
    ['v', null],
    ['', null],
    ['garbage', null],
    ['vX.1', null],
  ];
  for (const [input, expected] of cases) {
    it(`parseNodeMajor(${JSON.stringify(input)}) = ${expected}`, () => {
      assert.equal(parseNodeMajor(input), expected, `input=${JSON.stringify(input)}`);
    });
  }
});

describe('doctor — parsePodmanComposeVersion', () => {
  const cases: Array<[string, string | null]> = [
    ['podman-compose version 1.5.0', '1.5.0'],
    ['podman-compose version 1.5.0\n', '1.5.0'],
    ['/usr/local/bin/podman-compose version 1.2.3', '1.2.3'],
    ['podman-compose version 1.5', '1.5'],
    ['', null],
    ['garbage', null],
    ['podman-compose version x.y', null],
    ['podman version 5.4.2', null],
  ];
  for (const [input, expected] of cases) {
    it(`parsePodmanComposeVersion(${JSON.stringify(input)}) = ${expected}`, () => {
      assert.equal(parsePodmanComposeVersion(input), expected, `input=${JSON.stringify(input)}`);
    });
  }
});

describe('doctor — compareVersions (sort -V semantics)', () => {
  const cases: Array<[string, string, number]> = [
    ['1.5.0', '1.5.0', 0],
    ['1.5', '1.5.0', -1],
    ['1.5.0', '1.5', 1],
    ['1.4.9', '1.5.0', -1],
    ['1.5.1', '1.5.0', 1],
    ['2.0', '1.5.0', 1],
    ['1.10.0', '1.9.9', 1],
    ['1.5.0.1', '1.5.0', 1],
    ['0.9.0', '1.5.0', -1],
  ];
  for (const [a, b, expected] of cases) {
    it(`compareVersions('${a}', '${b}') = ${expected}`, () => {
      assert.equal(compareVersions(a, b), expected, `a=${a} b=${b}`);
    });
  }
});

describe('doctor — isOnPath', () => {
  it('finds an executable file on PATH and rejects missing/non-executable ones', () => {
    const dir = fs.mkdtempSync(join(tmpdir(), 'doctor-path-'));
    try {
      fs.writeFileSync(join(dir, 'mytool'), '#!/bin/sh\n', { mode: 0o755 });
      fs.writeFileSync(join(dir, 'notexec'), 'x', { mode: 0o644 });
      const pathEnv = `${dir}:/usr/bin`;
      assert.equal(isOnPath('mytool', pathEnv), true, 'an executable on PATH must be found');
      assert.equal(isOnPath('notexec', pathEnv), false, 'a non-executable file must not count');
      assert.equal(isOnPath('nope', pathEnv), false, 'a missing command must not be found');
      assert.equal(isOnPath('mytool', undefined), false, 'no PATH means not found');
      assert.equal(isOnPath('mytool', ''), false, 'an empty PATH means not found');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

// --- Check functions with stubbed deps --------------------------------------

interface StubOptions {
  onPath?: string[];
  commands?: Record<string, CommandResult>;
  existingPaths?: string[];
  executablePaths?: string[];
}

function stubDeps(options: StubOptions = {}): {
  deps: DoctorDeps;
  calls: Array<{ command: string; args: string[]; env?: Record<string, string> }>;
} {
  const calls: Array<{ command: string; args: string[]; env?: Record<string, string> }> = [];
  const onPath = new Set(options.onPath ?? []);
  const existing = new Set(options.existingPaths ?? []);
  const executables = new Set(options.executablePaths ?? []);
  const deps: DoctorDeps = {
    runCommand: (command, args, env) => {
      calls.push({ command, args, env });
      return options.commands?.[command] ?? { status: null, stdout: '' };
    },
    isOnPath: (command) => onPath.has(command),
    pathExists: (path) => existing.has(path),
    isExecutable: (path) => executables.has(path),
    homeDir: '/home/tester',
    rootDir: '/repo',
    print: () => {},
    printErr: () => {},
  };
  return { deps, calls };
}

describe('doctor — individual checks', () => {
  it('checkMise reports the version first token, or is fatal when not on PATH', () => {
    const present = stubDeps({
      onPath: ['mise'],
      commands: { mise: { status: 0, stdout: '2026.10.19 linux-amd64\n' } },
    });
    assert.deepEqual(checkMise(present.deps), { ok: true, message: 'mise 2026.10.19', fatal: true });
    const absent = stubDeps({ onPath: [] });
    assert.deepEqual(checkMise(absent.deps), {
      ok: false,
      message: 'mise not on PATH (install from https://mise.jdx.dev)',
      fatal: true,
    });
  });

  it('checkNode accepts 26+, rejects 25 and missing node as fatal', () => {
    const ok = stubDeps({ commands: { node: { status: 0, stdout: 'v26.13.1\n' } } });
    assert.deepEqual(checkNode(ok.deps), { ok: true, message: 'node v26.13.1 (>= 26 required)', fatal: true });
    const old = stubDeps({ commands: { node: { status: 0, stdout: 'v25.9.0\n' } } });
    assert.deepEqual(checkNode(old.deps), { ok: false, message: 'node >= 26 required, got v25.9.0', fatal: true });
    const missing = stubDeps({ commands: {} });
    assert.deepEqual(checkNode(missing.deps), { ok: false, message: 'node >= 26 required, got none', fatal: true });
  });

  it('checkPnpm / checkPodman: version when present, fatal warning when missing', () => {
    const pnpmOk = stubDeps({ commands: { pnpm: { status: 0, stdout: '10.0.0\n' } } });
    assert.deepEqual(checkPnpm(pnpmOk.deps), { ok: true, message: 'pnpm 10.0.0', fatal: true });
    const pnpmMissing = stubDeps({ commands: { pnpm: { status: 1, stdout: '' } } });
    assert.deepEqual(checkPnpm(pnpmMissing.deps), {
      ok: false,
      message: 'pnpm missing (provided by mise — see mise.toml)',
      fatal: true,
    });
    const podmanOk = stubDeps({ commands: { podman: { status: 0, stdout: 'podman version 5.4.2\n' } } });
    assert.deepEqual(checkPodman(podmanOk.deps), { ok: true, message: 'podman version 5.4.2', fatal: true });
    const podmanMissing = stubDeps({ commands: { podman: { status: 127, stdout: '' } } });
    assert.deepEqual(checkPodman(podmanMissing.deps), {
      ok: false,
      message: 'podman missing (>= 5 required)',
      fatal: true,
    });
  });

  it('checkPodmanCompose is fatal when missing or older than 1.5.0', () => {
    const ok = stubDeps({ commands: { 'podman-compose': { status: 0, stdout: 'podman-compose version 1.5.0\n' } } });
    assert.deepEqual(checkPodmanCompose(ok.deps), {
      ok: true,
      message: 'podman-compose 1.5.0 (>= 1.5 required, CMD healthcheck as JSON)',
      fatal: true,
    });
    const old = stubDeps({ commands: { 'podman-compose': { status: 0, stdout: 'podman-compose version 1.0.0\n' } } });
    assert.deepEqual(checkPodmanCompose(old.deps), {
      ok: false,
      message: 'podman-compose 1.0.0 (< 1.5 required, CMD healthcheck as JSON — run: mise install)',
      fatal: true,
    });
    const missing = stubDeps({ commands: { 'podman-compose': { status: 0, stdout: 'garbage\n' } } });
    assert.deepEqual(checkPodmanCompose(missing.deps), { ok: false, message: 'podman-compose missing', fatal: true });
  });

  it('checkAardvark warns without failing when the binary is missing', () => {
    const present = stubDeps({ executablePaths: ['/usr/lib/podman/aardvark-dns'] });
    const ok = checkAardvark(present.deps);
    assert.equal(ok.ok, true, 'aardvark-dns must be ok when executable');
    assert.equal(ok.fatal, false);
    assert.ok(ok.message.includes('aardvark-dns present'), `message: ${ok.message}`);
    const missing = stubDeps({});
    const warn = checkAardvark(missing.deps);
    assert.equal(warn.ok, false);
    assert.equal(warn.fatal, false, 'a missing aardvark-dns must never fail the gate (shell warn-only)');
    assert.ok(warn.message.includes('mise run test-dns'), `message: ${warn.message}`);
  });

  it('checkEnvFile / checkNodeModules warn without failing', () => {
    const present = stubDeps({ existingPaths: ['/repo/.env', '/repo/node_modules'] });
    assert.deepEqual(checkEnvFile(present.deps), { ok: true, message: '.env present', fatal: false });
    assert.deepEqual(checkNodeModules(present.deps), { ok: true, message: 'node_modules present', fatal: false });
    const absent = stubDeps({});
    assert.deepEqual(checkEnvFile(absent.deps), {
      ok: false,
      message: '.env missing — run: mise run setup',
      fatal: false,
    });
    assert.deepEqual(checkNodeModules(absent.deps), {
      ok: false,
      message: 'node_modules missing — run: mise run setup',
      fatal: false,
    });
  });

  it('checkMullvadConf shows the expanded home path and warns in French, without failing', () => {
    const present = stubDeps({ existingPaths: ['/home/tester/.local/mullvad-poc/wg0.conf'] });
    const ok = checkMullvadConf(present.deps);
    assert.equal(ok.ok, true);
    assert.equal(ok.message, '/home/tester/.local/mullvad-poc/wg0.conf present (vpn sidecar ready)');
    assert.equal(ok.fatal, false);
    const absent = stubDeps({});
    const warn = checkMullvadConf(absent.deps);
    assert.equal(warn.ok, false);
    assert.equal(warn.fatal, false);
    assert.ok(warn.message.startsWith('Mullvad non configuré'), `message: ${warn.message}`);
    assert.ok(warn.message.includes('mise run mullvad init'), `message: ${warn.message}`);
  });

  it('checkOpenrouterGpg decrypts with GNUPGHOME and warns without failing', () => {
    const gpgPath = '/home/tester/.secrets/openrouter.gpg';
    const ok = stubDeps({ existingPaths: [gpgPath], commands: { gpg: { status: 0, stdout: '' } } });
    assert.deepEqual(checkOpenrouterGpg(ok.deps), {
      ok: true,
      message: `${gpgPath} decrypts with the host keyring`,
      fatal: false,
    });
    assert.deepEqual(ok.calls[0], {
      command: 'gpg',
      args: ['--quiet', '--batch', '--no-tty', '--decrypt', gpgPath],
      env: { GNUPGHOME: '/home/tester/.gnupg' },
    });
    const fails = stubDeps({ existingPaths: [gpgPath], commands: { gpg: { status: 2, stdout: '' } } });
    const warn = checkOpenrouterGpg(fails.deps);
    assert.equal(warn.ok, false);
    assert.equal(warn.fatal, false);
    assert.equal(warn.message, `${gpgPath} present but does not decrypt with /home/tester/.gnupg`);
    const missing = stubDeps({ existingPaths: [], commands: { gpg: { status: 0, stdout: '' } } });
    const warnMissing = checkOpenrouterGpg(missing.deps);
    assert.equal(warnMissing.ok, false);
    assert.equal(warnMissing.fatal, false);
    assert.ok(warnMissing.message.includes('missing — paid stages will fail'), `message: ${warnMissing.message}`);
    assert.equal(missing.calls.length, 0, 'gpg must not run when the encrypted file is missing');
  });

  it('checkOpenrouterSecret: missing / uninspectable / synced — warnings never fail', () => {
    const missing = stubDeps({ commands: { podman: { status: 1, stdout: '' } } });
    const warnMissing = checkOpenrouterSecret(missing.deps);
    assert.equal(warnMissing.ok, false);
    assert.equal(warnMissing.fatal, false);
    assert.ok(
      warnMissing.message.includes('missing — run: node scripts/sync-secrets.ts'),
      `message: ${warnMissing.message}`,
    );
    const uninspectable = stubDeps({
      commands: { podman: { status: 0, stdout: '' } },
    });
    // `secret exists` succeeds but `secret inspect` fails: stub by args below.
    uninspectable.deps.runCommand = (command, args) => {
      uninspectable.calls.push({ command, args });
      return { status: args[1] === 'exists' ? 0 : 1, stdout: '' };
    };
    const warnInspect = checkOpenrouterSecret(uninspectable.deps);
    assert.equal(warnInspect.ok, false);
    assert.equal(warnInspect.fatal, false);
    assert.equal(warnInspect.message, "podman secret 'openrouter_key' exists but cannot be inspected");
    const synced = stubDeps({ commands: { podman: { status: 0, stdout: '' } } });
    const ok = checkOpenrouterSecret(synced.deps);
    assert.equal(ok.ok, true);
    assert.equal(ok.message, "podman secret 'openrouter_key' exists (synced by scripts/sync-secrets.ts)");
    assert.equal(ok.fatal, false);
  });
});

// --- Orchestration -----------------------------------------------------------

function healthyDeps(): { deps: DoctorDeps; out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  const commands: Record<string, CommandResult> = {
    mise: { status: 0, stdout: '2026.10.19 linux-amd64\n' },
    node: { status: 0, stdout: 'v26.13.1\n' },
    pnpm: { status: 0, stdout: '10.0.0\n' },
    podman: { status: 0, stdout: 'podman version 5.4.2\n' },
    'podman-compose': { status: 0, stdout: 'podman-compose version 1.5.0\n' },
    gpg: { status: 0, stdout: '' },
  };
  const deps: DoctorDeps = {
    runCommand: (command) => commands[command] ?? { status: null, stdout: '' },
    isOnPath: () => true,
    pathExists: () => true,
    isExecutable: () => true,
    homeDir: '/home/tester',
    rootDir: '/repo',
    print: (line) => {
      out.push(line);
    },
    printErr: (line) => {
      err.push(line);
    },
  };
  return { deps, out, err };
}

describe('doctor — runDoctor verdict', () => {
  it('passes (exit 0) when every check is ok, with sections in shell order', () => {
    const { deps, out } = healthyDeps();
    assert.equal(runDoctor(deps), 0, 'a fully healthy host must exit 0');
    const headers = out.filter((line) => line.endsWith(':') && !line.startsWith(' '));
    assert.deepEqual(headers, [
      'mise:',
      'toolchain (provided by mise):',
      'container tooling:',
      'project config:',
      'Mullvad VPN (YouTube downloads):',
      'secrets (only the paid pipeline stages need these; e2e tests do not):',
    ]);
    const verdictIndex = out.indexOf('All checks passed. Next: mise run up');
    assert.ok(verdictIndex > 0, `verdict missing: ${out.join(' | ')}`);
    assert.equal(out[verdictIndex - 1], '', 'a blank line must precede the verdict');
    assert.ok(out.includes('  ok:   mise 2026.10.19'), `mise line missing: ${out.join(' | ')}`);
    assert.ok(out.includes('  ok:   node v26.13.1 (>= 26 required)'), `node line missing: ${out.join(' | ')}`);
  });

  it('fails (exit 1) when a fatal check fails, verdict on stderr', () => {
    const { deps, out, err } = healthyDeps();
    deps.isOnPath = (command) => command !== 'mise';
    assert.equal(runDoctor(deps), 1, 'a missing mise must exit 1');
    assert.ok(
      out.includes('  WARN: mise not on PATH (install from https://mise.jdx.dev)'),
      `warn missing: ${out.join(' | ')}`,
    );
    assert.ok(err.includes('Some checks failed — see WARN lines above.'), `stderr verdict missing: ${err.join(' | ')}`);
    assert.ok(!out.includes('All checks passed. Next: mise run up'), 'the pass verdict must not be printed');
  });

  it('stays green (exit 0) when only warn-only prerequisites are missing', () => {
    const { deps } = healthyDeps();
    deps.pathExists = () => false;
    deps.isExecutable = () => false;
    const versions: Record<string, string> = {
      mise: '2026.10.19 linux-amd64\n',
      node: 'v26.13.1\n',
      pnpm: '10.0.0\n',
      podman: 'podman version 5.4.2\n',
      'podman-compose': 'podman-compose version 1.5.0\n',
    };
    deps.runCommand = (command, args) => {
      if (command === 'podman' && args[0] === 'secret') return { status: 1, stdout: '' };
      if (command === 'gpg') return { status: 1, stdout: '' };
      return { status: 0, stdout: versions[command] ?? '' };
    };
    assert.equal(runDoctor(deps), 0, 'warn-only misses (.env, aardvark, secrets…) must not fail the gate');
  });

  it('fails when podman-compose is older than 1.5.0', () => {
    const { deps, out } = healthyDeps();
    deps.runCommand = (command) =>
      command === 'podman-compose'
        ? { status: 0, stdout: 'podman-compose version 1.0.0\n' }
        : { status: 0, stdout: 'x\n' };
    assert.equal(runDoctor(deps), 1, 'an old podman-compose must exit 1');
    assert.ok(
      out.includes('  WARN: podman-compose 1.0.0 (< 1.5 required, CMD healthcheck as JSON — run: mise install)'),
      `old-version warn missing: ${out.join(' | ')}`,
    );
  });
});
