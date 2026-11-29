/**
 * Unit tests — scripts/test-containers.ts (container smoke e2e, phase 7).
 *
 * Category: unit — the port resolution, health-wait loops and teardown
 * guarantee with stubbed runners. The real image build stays manual
 * (`mise run test-containers`, slow, needs podman).
 *
 * Why these exist: a smoke test that stops waiting too early (or never
 * times out), skips the teardown, or exports the wrong ports would report
 * a green container stack that is not actually healthy.
 *
 * Run: pnpm run test:unit
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  APP_ATTEMPTS,
  composeArgs,
  resolvePorts,
  runContainers,
  type TestContainersDeps,
  WORKER_ATTEMPTS,
  waitForHealthy,
} from '../../scripts/test-containers.ts';

describe('test-containers — composeArgs', () => {
  it('passes an absolute compose file (podman-compose re-opens -f paths)', () => {
    assert.deepEqual(
      composeArgs('/repo'),
      ['-p', 'summarize-yt-e2e', '-f', '/repo/e2e/compose.e2e.yaml'],
      'the compose file must be absolute under <root>/e2e',
    );
  });
});

describe('test-containers — resolvePorts', () => {
  it('defaults to 4174/4175 and honours the env overrides', () => {
    assert.deepEqual(resolvePorts({}), { appPort: '4174', workerPort: '4175' }, 'no env must default to 4174/4175');
    assert.deepEqual(
      resolvePorts({ E2E_PORT: '5000', E2E_WORKER_PORT: '5001' }),
      { appPort: '5000', workerPort: '5001' },
      'env ports must override the defaults',
    );
    assert.deepEqual(
      resolvePorts({ E2E_PORT: '', E2E_WORKER_PORT: '' }),
      { appPort: '4174', workerPort: '4175' },
      'empty ports must count as unset (shell :- form)',
    );
  });
});

interface Stub {
  deps: TestContainersDeps;
  calls: string[];
  printed: string[];
  errors: string[];
  sleeps: number[];
  httpUrls: string[];
  cleanups: number;
}

function stubDeps(overrides: Partial<TestContainersDeps> = {}): Stub {
  const calls: string[] = [];
  const printed: string[] = [];
  const errors: string[] = [];
  const sleeps: number[] = [];
  const httpUrls: string[] = [];
  let cleanups = 0;
  const deps: TestContainersDeps = {
    hasPodmanCompose: () => true,
    wipeDataDir: () => calls.push('wipe'),
    makeDataDir: () => calls.push('mkdir'),
    hasPodman: () => true,
    chownDataDir: () => calls.push('chown'),
    composeUp: () => {
      calls.push('up');
      return 0;
    },
    httpOk: (url) => {
      httpUrls.push(url);
      return true;
    },
    sleep: (ms) => sleeps.push(ms),
    runSpecs: () => {
      calls.push('specs');
      return 0;
    },
    cleanup: () => {
      cleanups += 1;
    },
    print: (line) => printed.push(line),
    printErr: (line) => errors.push(line),
    ...overrides,
  };
  return {
    deps,
    calls,
    printed,
    errors,
    sleeps,
    httpUrls,
    get cleanups() {
      return cleanups;
    },
  };
}

describe('test-containers — waitForHealthy', () => {
  it('succeeds on the first healthy probe without sleeping', () => {
    const s = stubDeps();
    assert.equal(waitForHealthy('http://127.0.0.1:4174/', 3, s.deps), true, 'a healthy first probe must succeed');
    assert.deepEqual(s.httpUrls, ['http://127.0.0.1:4174/'], 'the exact url must be probed once');
    assert.deepEqual(s.sleeps, [], 'no sleep must happen before the first probe');
  });

  it('retries until healthy and times out after the last attempt', () => {
    const outcomes = [false, false, true];
    const s = stubDeps({ httpOk: () => outcomes.shift() ?? false });
    assert.equal(waitForHealthy('http://x/', 3, s.deps), true, 'the third probe must succeed');
    assert.deepEqual(s.sleeps, [2000, 2000], 'one 2s sleep must separate each pair of probes');

    let probes = 0;
    const failing = stubDeps({
      httpOk: () => {
        probes += 1;
        return false;
      },
    });
    assert.equal(waitForHealthy('http://x/', 3, failing.deps), false, 'an always-unhealthy url must time out');
    assert.equal(probes, 3, 'exactly <attempts> probes must run');
    assert.deepEqual(failing.sleeps, [2000, 2000], 'no sleep must follow the final failed probe');
  });

  it('uses 60 app attempts and 30 worker attempts', () => {
    assert.equal(APP_ATTEMPTS, 60, 'the app wait must allow 60 attempts (2s each)');
    assert.equal(WORKER_ATTEMPTS, 30, 'the worker wait must allow 30 attempts (2s each)');
  });
});

describe('test-containers — runContainers', () => {
  it('refuses to run without podman-compose and never cleans up', () => {
    const s = stubDeps({ hasPodmanCompose: () => false });
    const status = runContainers({ appPort: '4174', workerPort: '4175' }, s.deps);
    assert.equal(status, 1, `exit must be 1, got ${status}`);
    assert.deepEqual(
      s.errors,
      ['podman-compose required — run `mise run doctor`'],
      `the doctor hint must print, got: ${JSON.stringify(s.errors)}`,
    );
    assert.deepEqual(s.calls, [], 'nothing must run without podman-compose');
    assert.equal(s.cleanups, 0, 'the trap is not set yet, so no teardown must run');
  });

  it('prepares the data dir, starts, waits, runs specs and tears down', () => {
    const s = stubDeps();
    const status = runContainers({ appPort: '4174', workerPort: '4175' }, s.deps);
    assert.equal(status, 0, `exit must be 0, got ${status}`);
    assert.deepEqual(
      s.calls,
      ['wipe', 'mkdir', 'chown', 'up', 'specs'],
      `the phase order must be wipe/mkdir/chown/up/specs, got: ${JSON.stringify(s.calls)}`,
    );
    assert.deepEqual(
      s.httpUrls,
      ['http://127.0.0.1:4174/', 'http://127.0.0.1:4175/healthz'],
      `app then worker urls must be probed, got: ${JSON.stringify(s.httpUrls)}`,
    );
    assert.equal(s.cleanups, 1, 'the stack must be torn down exactly once');
  });

  it('skips the podman chown when podman is absent', () => {
    const s = stubDeps({ hasPodman: () => false });
    const status = runContainers({ appPort: '4174', workerPort: '4175' }, s.deps);
    assert.equal(status, 0, `exit must be 0, got ${status}`);
    assert.ok(!s.calls.includes('chown'), 'no chown must run without podman');
  });

  it('times out on the app and still tears down', () => {
    const s = stubDeps({ httpOk: () => false });
    const status = runContainers({ appPort: '4174', workerPort: '4175' }, s.deps);
    assert.equal(status, 1, `an unhealthy app must exit 1, got ${status}`);
    assert.deepEqual(
      s.errors,
      ['app did not become healthy in time'],
      `the app timeout must print, got: ${JSON.stringify(s.errors)}`,
    );
    assert.equal(s.cleanups, 1, 'the teardown must run even on timeout');
  });

  it('propagates a compose up failure and still tears down', () => {
    const s = stubDeps({
      composeUp: () => 3,
    });
    const status = runContainers({ appPort: '4174', workerPort: '4175' }, s.deps);
    assert.equal(status, 3, `a compose up failure must propagate, got ${status}`);
    assert.equal(s.cleanups, 1, 'the teardown must run even when up fails');
    assert.ok(!s.calls.includes('specs'), 'specs must not run after a failed up');
  });

  it('propagates the specs exit code and still tears down', () => {
    const s = stubDeps({
      runSpecs: () => 2,
    });
    const status = runContainers({ appPort: '4174', workerPort: '4175' }, s.deps);
    assert.equal(status, 2, `the specs exit code must propagate, got ${status}`);
    assert.equal(s.cleanups, 1, 'the teardown must run after the specs');
  });
});
