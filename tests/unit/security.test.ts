/**
 * Unit tests — scripts/security.ts (security gate, phase 5).
 *
 * Category: unit — the command list and the status collection with a
 * stubbed runner. The real scanners stay manual (`mise run security`).
 *
 * Why these exist: the security gate is only worth something if every
 * scanner runs with its exact hardening flags (a dropped --skip-dirs
 * races the parallel e2e, a dropped --ignore-unfixed makes the gate
 * permanently red) and if one failure does not hide the others.
 *
 * Run: pnpm run test:unit
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runSecurity, type SecurityDeps, securityCommands } from '../../scripts/security.ts';

describe('security — securityCommands', () => {
  it('lists pnpm audit, trivy fs, gitleaks dir and gitleaks git with the pinned flags', () => {
    assert.deepEqual(securityCommands('/repo'), [
      {
        label: '── pnpm audit --audit-level=low (dependency advisories)',
        command: 'pnpm',
        args: ['audit', '--audit-level=low'],
      },
      {
        label: '── trivy fs (vulns + secrets + misconfig, all severities)',
        command: 'trivy',
        args: [
          'fs',
          '--scanners',
          'vuln,misconfig,secret',
          '--severity',
          'UNKNOWN,LOW,MEDIUM,HIGH,CRITICAL',
          '--exit-code',
          '1',
          '--ignore-unfixed',
          '--skip-dirs',
          'test-results',
          '--skip-dirs',
          '.stryker-tmp',
          '--skip-dirs',
          '.local',
          '--skip-dirs',
          'e2e/.tmp',
          '--skip-dirs',
          'playwright-report',
          '.',
        ],
      },
      {
        label: '── gitleaks dir (secrets in the working tree)',
        command: 'gitleaks',
        args: ['dir', '--no-banner', '/repo'],
      },
      {
        label: '── gitleaks git (secrets in commit history)',
        command: 'gitleaks',
        args: ['git', '--no-banner', '/repo'],
      },
    ]);
  });
});

// --- Orchestration with stubbed runner --------------------------------------

function stubDeps(statuses: number[]): { deps: SecurityDeps; calls: string[]; out: string[]; err: string[] } {
  const calls: string[] = [];
  const out: string[] = [];
  const err: string[] = [];
  let index = 0;
  const deps: SecurityDeps = {
    run: (command, args) => {
      calls.push(`${command} ${args.join(' ')}`);
      return statuses[index++] ?? 0;
    },
    print: (line) => out.push(line),
    printErr: (line) => err.push(line),
  };
  return { deps, calls, out, err };
}

describe('security — runSecurity', () => {
  it('runs every check in order and passes when all succeed', () => {
    const s = stubDeps([0, 0, 0, 0]);
    const status = runSecurity('/repo', s.deps);
    assert.equal(status, 0, `exit must be 0, got ${status}`);
    assert.equal(s.calls.length, 4, 'all four checks must run');
    assert.deepEqual(s.out, [
      '── pnpm audit --audit-level=low (dependency advisories)',
      '── trivy fs (vulns + secrets + misconfig, all severities)',
      '── gitleaks dir (secrets in the working tree)',
      '── gitleaks git (secrets in commit history)',
      'all security checks passed',
    ]);
    assert.deepEqual(s.err, []);
  });

  it('keeps running after a failure and exits 1 with the FAILED line on stderr', () => {
    const s = stubDeps([0, 1, 0, 0]);
    const status = runSecurity('/repo', s.deps);
    assert.equal(status, 1, `a failing check must exit 1, got ${status}`);
    assert.equal(s.calls.length, 4, 'a trivy failure must not stop gitleaks');
    assert.deepEqual(s.err, ['security FAILED (see output above)']);
    assert.ok(!s.out.includes('all security checks passed'), 'no success line after a failure');
  });

  it('fails when only the last check fails', () => {
    const s = stubDeps([0, 0, 0, 2]);
    assert.equal(runSecurity('/repo', s.deps), 1, 'any non-zero check status must fail the gate');
  });
});
