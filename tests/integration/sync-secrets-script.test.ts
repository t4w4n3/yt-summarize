/**
 * Integration tests for the sync-secrets CLI (scripts/sync-secrets.ts).
 *
 * Drives the real script via `node scripts/sync-secrets.ts` against a
 * temporary HOME and fake `gpg`/`podman` binaries placed first on PATH, so
 * no real GPG keyring or podman daemon is involved. The fake podman records
 * the mode and content of the file it receives as the secret, which is how
 * the 0600 regression (secret briefly 0644 on shared /tmp) is pinned.
 *
 * Category: integration — real subprocess (node CLI), faked external tools.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';

const ROOT = path.join(import.meta.dirname, '..', '..');

interface Fixture {
  home: string;
  bin: string;
  state: string;
  capturedMode: string | null;
  capturedContent: string | null;
  placeholderContent: string | null;
}

let fixtureRoot: string | undefined;

afterEach(() => {
  if (fixtureRoot !== undefined) {
    try {
      fs.rmSync(fixtureRoot, { recursive: true, force: true });
    } catch {}
  }
  fixtureRoot = undefined;
});

function writeFakeBin(bin: string, name: string, body: string): void {
  const file = path.join(bin, name);
  fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
}

function makeFixture(gpgOutput: string | null, secretExists: boolean): Fixture {
  fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-secrets-'));
  const home = path.join(fixtureRoot, 'home');
  const bin = path.join(fixtureRoot, 'bin');
  const state = path.join(fixtureRoot, 'state');
  fs.mkdirSync(path.join(home, '.secrets'), { recursive: true });
  fs.mkdirSync(path.join(home, '.gnupg'), { recursive: true });
  fs.mkdirSync(bin, { recursive: true });
  fs.mkdirSync(state, { recursive: true });
  if (gpgOutput !== null) fs.writeFileSync(path.join(home, '.secrets', 'openrouter.gpg'), 'fake-ciphertext');
  if (secretExists) fs.writeFileSync(path.join(state, 'exists'), '');

  writeFakeBin(bin, 'gpg', `printf '%s' "$FAKE_GPG_OUTPUT"`);
  writeFakeBin(bin, 'gpgconf', 'exit 0');
  writeFakeBin(
    bin,
    'podman',
    [
      'state="$FAKE_PODMAN_STATE"',
      'if [ "$1" = "secret" ] && [ "$2" = "exists" ]; then [ -f "$state/exists" ] && exit 0 || exit 1; fi',
      'if [ "$1" = "secret" ] && [ "$2" = "rm" ]; then rm -f "$state/exists"; exit 0; fi',
      'if [ "$1" = "secret" ] && [ "$2" = "create" ]; then',
      '  if [ "$4" = "-" ]; then cat > "$state/placeholder"; else stat -c %a "$4" > "$state/mode"; cat "$4" > "$state/captured"; fi',
      '  : > "$state/exists"; exit 0',
      'fi',
      'exit 1',
    ].join('\n'),
  );

  const read = (name: string): string | null => {
    try {
      return fs.readFileSync(path.join(state, name), 'utf8');
    } catch {
      return null;
    }
  };
  return {
    home,
    bin,
    state,
    get capturedMode() {
      return read('mode')?.trim() ?? null;
    },
    get capturedContent() {
      return read('captured');
    },
    get placeholderContent() {
      return read('placeholder');
    },
  };
}

function runScript(f: Fixture, gpgOutput: string): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync('node', [path.join(ROOT, 'scripts', 'sync-secrets.ts')], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 30_000,
    env: {
      ...process.env,
      HOME: f.home,
      PATH: `${f.bin}:${process.env.PATH ?? ''}`,
      FAKE_GPG_OUTPUT: gpgOutput,
      FAKE_PODMAN_STATE: f.state,
      TMPDIR: f.state,
    },
  });
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

describe('sync-secrets — CLI with fake gpg/podman', () => {
  it('syncs a valid decrypted key as a 0600 file', () => {
    const f = makeFixture('noise\nsk-or-fakekey123\n', false);
    const run = runScript(f, 'noise\nsk-or-fakekey123\n');
    assert.equal(run.status, 0, `exit code must be 0, got ${run.status}; stderr: ${run.stderr}`);
    assert.match(run.stdout, /synced from/, `stdout must report the sync, got: ${run.stdout}`);
    assert.equal(f.capturedMode, '600', `secret file mode must be 600, got ${f.capturedMode}`);
    assert.equal(
      f.capturedContent?.trim(),
      'sk-or-fakekey123',
      `captured key must be sk-or-fakekey123, got ${f.capturedContent}`,
    );
    assert.deepEqual(
      fs.readdirSync(f.state).filter((name) => name.startsWith('sync-secrets-')),
      [],
      'the temporary directory holding the secret must be removed after the sync',
    );
  });

  it('falls back to the placeholder when the decrypted text has no sk-or- key', () => {
    const f = makeFixture('garbage\n', false);
    const run = runScript(f, 'garbage\n');
    assert.equal(run.status, 0, `exit code must be 0, got ${run.status}; stderr: ${run.stderr}`);
    assert.match(run.stderr, /did not contain sk-or-/, `stderr must warn about the missing key, got: ${run.stderr}`);
    assert.equal(f.placeholderContent, 'sk-or-missing-placeholder', 'placeholder must be created via stdin');
    assert.equal(f.capturedContent, null, 'no file-based secret must be created');
  });

  it('keeps an existing secret when there is no GPG source', () => {
    const f = makeFixture(null, true);
    const run = runScript(f, '');
    assert.equal(run.status, 0, `exit code must be 0, got ${run.status}; stderr: ${run.stderr}`);
    assert.match(run.stdout, /already exists/, `stdout must report the kept secret, got: ${run.stdout}`);
    assert.equal(f.placeholderContent, null, 'no placeholder must be created when the secret already exists');
  });

  it('creates the placeholder when there is no GPG source and no secret yet', () => {
    const f = makeFixture(null, false);
    const run = runScript(f, '');
    assert.equal(run.status, 0, `exit code must be 0, got ${run.status}; stderr: ${run.stderr}`);
    assert.match(run.stdout, /placeholder/, `stdout must report the placeholder, got: ${run.stdout}`);
    assert.equal(f.placeholderContent, 'sk-or-missing-placeholder');
  });
});
