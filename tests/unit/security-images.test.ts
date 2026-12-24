/**
 * Unit tests — scripts/security-images.ts (container image CVE gate).
 *
 * Category: unit — the command list and the status collection with a
 * stubbed runner. The real scanners/builds stay manual
 * (`mise run security-images`).
 *
 * Why these exist: the image gate is only worth something if every
 * target (app, worker, vpn) is built then scanned with the pinned
 * flags (a dropped target or a widened severity would silently reopen
 * the hole `trivy fs` cannot see: OS packages inside the built
 * images), and if one failure does not hide the others.
 *
 * Run: pnpm run test:unit
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { runSecurityImages, type SecurityImagesDeps, securityImageCommands } from '../../scripts/security-images.ts';

describe('security-images — securityImageCommands', () => {
  it('builds then scans app, worker and vpn with the pinned HIGH,CRITICAL flags', () => {
    assert.deepEqual(securityImageCommands('test-bust'), [
      {
        label: '── podman build app image (trivy target)',
        command: 'podman',
        args: [
          'build',
          '--target',
          'app',
          '--build-arg',
          'CACHE_BUST=test-bust',
          '-f',
          'image/Dockerfile',
          '-t',
          'localhost/summarize-yt-app:trivy',
          '.',
        ],
      },
      {
        label: '── podman build worker image (trivy target)',
        command: 'podman',
        args: [
          'build',
          '--target',
          'worker',
          '--build-arg',
          'CACHE_BUST=test-bust',
          '-f',
          'image/Dockerfile',
          '-t',
          'localhost/summarize-yt-worker:trivy',
          '.',
        ],
      },
      {
        label: '── podman build vpn image (trivy target)',
        command: 'podman',
        args: [
          'build',
          '--target',
          'vpn',
          '--build-arg',
          'CACHE_BUST=test-bust',
          '-f',
          'image/Dockerfile',
          '-t',
          'localhost/summarize-yt-vpn:trivy',
          '.',
        ],
      },
      {
        label: '── trivy image app (HIGH,CRITICAL, fixed only)',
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
          'localhost/summarize-yt-app:trivy',
        ],
      },
      {
        label: '── trivy image worker (HIGH,CRITICAL, fixed only)',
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
          'localhost/summarize-yt-worker:trivy',
        ],
      },
      {
        label: '── trivy image vpn (HIGH,CRITICAL, fixed only)',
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
          'localhost/summarize-yt-vpn:trivy',
        ],
      },
    ]);
  });
});

// --- Orchestration with stubbed runner --------------------------------------

function stubDeps(statuses: number[]): { deps: SecurityImagesDeps; calls: string[]; out: string[]; err: string[] } {
  const calls: string[] = [];
  const out: string[] = [];
  const err: string[] = [];
  let index = 0;
  const deps: SecurityImagesDeps = {
    cacheBust: 'test-bust',
    run: (command, args) => {
      calls.push(`${command} ${args.join(' ')}`);
      return statuses[index++] ?? 0;
    },
    print: (line) => out.push(line),
    printErr: (line) => err.push(line),
  };
  return { deps, calls, out, err };
}

describe('security-images — runSecurityImages', () => {
  it('builds and scans every target and passes when all succeed', () => {
    const s = stubDeps([0, 0, 0, 0, 0, 0]);
    const status = runSecurityImages(s.deps);
    assert.equal(status, 0, `exit must be 0, got ${status}`);
    assert.equal(s.calls.length, 6, 'three builds and three scans must run');
    assert.deepEqual(s.out, [
      '── podman build app image (trivy target)',
      '── podman build worker image (trivy target)',
      '── podman build vpn image (trivy target)',
      '── trivy image app (HIGH,CRITICAL, fixed only)',
      '── trivy image worker (HIGH,CRITICAL, fixed only)',
      '── trivy image vpn (HIGH,CRITICAL, fixed only)',
      'all security image checks passed',
    ]);
    assert.deepEqual(s.err, []);
  });

  it('keeps running after a failure and exits 1 with the FAILED line on stderr', () => {
    const s = stubDeps([0, 0, 0, 1, 0, 0]);
    const status = runSecurityImages(s.deps);
    assert.equal(status, 1, `a failing scan must exit 1, got ${status}`);
    assert.equal(s.calls.length, 6, 'an app scan failure must not stop worker/vpn');
    assert.deepEqual(s.err, ['security FAILED (see output above)']);
    assert.ok(!s.out.includes('all security image checks passed'), 'no success line after a failure');
  });

  it('fails when only a build fails', () => {
    const s = stubDeps([0, 1, 0, 0, 0, 0]);
    assert.equal(runSecurityImages(s.deps), 1, 'any non-zero build status must fail the gate');
  });
});
