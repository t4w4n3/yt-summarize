/**
 * Unit tests — scripts/app.ts (local web app task, phase 5 suite).
 *
 * Category: unit — option resolution and orchestration with stubbed deps.
 * The real HTTP server stays manual (`mise run app` + curl).
 *
 * Why these exist: the app is the only no-auth surface — host/port
 * resolution must fail closed to loopback, and a wrong DATA_DIR would
 * point the local server at the container path (/data) or lose the
 * jobs DB.
 *
 * Run: pnpm run test:unit
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { APP_ENTRY, type AppDeps, type AppOptions, resolveAppOptions, runApp } from '../../scripts/app.ts';

interface Stub {
  deps: AppDeps;
  calls: string[];
  out: string[];
  runStatus: number;
  mkdirThrows: boolean;
}

function stubDeps(): Stub {
  const calls: string[] = [];
  const out: string[] = [];
  const holder = { runStatus: 0, mkdirThrows: false };
  const deps: AppDeps = {
    mkdirp: (path) => {
      calls.push(`mkdirp ${path}`);
      if (holder.mkdirThrows) throw new Error('mkdir failed');
    },
    run: async (entry, env) => {
      calls.push(`run ${entry} PORT=${env.PORT} HOST=${env.HOST} DATA_DIR=${env.DATA_DIR}`);
      return holder.runStatus;
    },
    print: (line) => out.push(line),
  };
  return {
    deps,
    calls,
    out,
    get runStatus() {
      return holder.runStatus;
    },
    set runStatus(value: number) {
      holder.runStatus = value;
    },
    get mkdirThrows() {
      return holder.mkdirThrows;
    },
    set mkdirThrows(value: boolean) {
      holder.mkdirThrows = value;
    },
  };
}

const DEFAULTS: AppOptions = { port: '8080', host: '127.0.0.1', dataDir: '.local/data' };

describe('app — resolveAppOptions', () => {
  it('defaults to port 8080, loopback, .local/data (the mise USAGE defaults)', () => {
    assert.deepEqual(resolveAppOptions({}), DEFAULTS);
  });

  it('prefers the mise usage_* values over the plain env vars', () => {
    assert.deepEqual(resolveAppOptions({ usage_port: '9000', usage_host: '0.0.0.0', PORT: '1111', HOST: '10.0.0.1' }), {
      port: '9000',
      host: '0.0.0.0',
      dataDir: '.local/data',
    });
  });

  it('falls back to PORT/HOST when usage_* is absent (run outside mise)', () => {
    assert.deepEqual(resolveAppOptions({ PORT: '9000', HOST: '0.0.0.0' }), {
      port: '9000',
      host: '0.0.0.0',
      dataDir: '.local/data',
    });
  });

  it('treats empty values as unset (shell :-default semantics)', () => {
    assert.deepEqual(resolveAppOptions({ usage_port: '', PORT: '', usage_host: '', HOST: '', DATA_DIR: '' }), DEFAULTS);
  });

  it('honours an explicit DATA_DIR and keeps it verbatim', () => {
    assert.deepEqual(resolveAppOptions({ DATA_DIR: '/tmp/my-data' }), {
      port: '8080',
      host: '127.0.0.1',
      dataDir: '/tmp/my-data',
    });
  });
});

describe('app — runApp', () => {
  it('creates the data dir, prints the URL and runs http.ts with PORT/HOST/DATA_DIR', async () => {
    const s = stubDeps();
    const status = await runApp({ port: '9000', host: '127.0.0.1', dataDir: '.local/data' }, s.deps);
    assert.equal(status, 0, `exit must be 0, got ${status}`);
    assert.deepEqual(s.calls, ['mkdirp .local/data', `run ${APP_ENTRY} PORT=9000 HOST=127.0.0.1 DATA_DIR=.local/data`]);
    assert.deepEqual(s.out, ['App: http://localhost:9000/  (jobs DB in .local/data)']);
  });

  it('propagates the server exit code', async () => {
    const s = stubDeps();
    s.runStatus = 7;
    const status = await runApp({ port: '8080', host: '127.0.0.1', dataDir: '.local/data' }, s.deps);
    assert.equal(status, 7, `a server exit of 7 must propagate, got ${status}`);
  });

  it('does not print or run the server when creating the data dir fails', async () => {
    const s = stubDeps();
    s.mkdirThrows = true;
    await assert.rejects(
      runApp({ port: '8080', host: '127.0.0.1', dataDir: '.local/data' }, s.deps),
      /mkdir failed/,
      'a mkdir failure must abort before launching the server',
    );
    assert.deepEqual(s.calls, ['mkdirp .local/data'], 'the server must not run after a mkdir failure');
    assert.deepEqual(s.out, [], 'the URL must not print after a mkdir failure');
  });
});
