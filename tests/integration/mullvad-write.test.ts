/**
 * Integration tests — scripts/mullvad.ts file writing (wg0.conf 0600,
 * keypair generation through the real scripts/wgkey.ts).
 *
 * Category: integration — real filesystem in a temp dir, real local wgkey
 * subprocess (no network, no podman).
 *
 * Why these exist: the private key must never be world-readable and the
 * public key must be the one derived from it — a 0644 wg0.conf leaks the
 * tunnel credential, a mismatched pair can never register.
 *
 * Run: pnpm run test:integration
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { ensureKeypair, parseKeypair, writeConfFile } from '../../scripts/mullvad.ts';

const ROOT = path.join(import.meta.dirname, '..', '..');

let fixtureRoot: string | undefined;

afterEach(() => {
  if (fixtureRoot !== undefined) {
    try {
      fs.rmSync(fixtureRoot, { recursive: true, force: true });
    } catch {}
  }
  fixtureRoot = undefined;
});

function tempDir(): string {
  fixtureRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mullvad-'));
  return fixtureRoot;
}

function modeOf(file: string): number {
  return fs.statSync(file).mode & 0o777;
}

describe('mullvad — writeConfFile', () => {
  it('writes the content with mode 0600', () => {
    const dir = tempDir();
    const conf = path.join(dir, 'sub', 'wg0.conf');
    writeConfFile(conf, '[Interface]\n');
    assert.equal(fs.readFileSync(conf, 'utf8'), '[Interface]\n');
    assert.equal(modeOf(conf), 0o600, `wg0.conf mode must be 600, got ${modeOf(conf).toString(8)}`);
  });

  it('forces 0600 even over a pre-existing 0644 file', () => {
    const dir = tempDir();
    const conf = path.join(dir, 'wg0.conf');
    fs.writeFileSync(conf, 'old\n', { mode: 0o644 });
    writeConfFile(conf, 'new\n');
    assert.equal(fs.readFileSync(conf, 'utf8'), 'new\n');
    assert.equal(modeOf(conf), 0o600, `wg0.conf mode must be 600, got ${modeOf(conf).toString(8)}`);
  });
});

describe('mullvad — ensureKeypair', () => {
  it('generates a matching 0600 pair via wgkey.ts', () => {
    const dir = tempDir();
    ensureKeypair(dir);
    const priv = fs.readFileSync(path.join(dir, 'privkey'), 'utf8').trim();
    const pub = fs.readFileSync(path.join(dir, 'pubkey'), 'utf8').trim();
    assert.equal(modeOf(path.join(dir, 'privkey')), 0o600, 'privkey mode must be 600');
    assert.equal(modeOf(path.join(dir, 'pubkey')), 0o600, 'pubkey mode must be 600');
    assert.deepEqual(parseKeypair(`${priv}\n${pub}\n`), { privateKey: priv, publicKey: pub });
    assert.match(priv, /^[A-Za-z0-9+/]{43}=$/, 'private key must be 32 bytes base64');
    const derived = spawnSync('node', [path.join(ROOT, 'scripts', 'wgkey.ts'), 'pubkey'], {
      input: priv,
      encoding: 'utf8',
    });
    assert.equal(derived.stdout.trim(), pub, 'stored pubkey must be derived from the private key');
  });

  it('re-derives only the public key when it is missing', () => {
    const dir = tempDir();
    ensureKeypair(dir);
    const privBefore = fs.readFileSync(path.join(dir, 'privkey'), 'utf8');
    const pubBefore = fs.readFileSync(path.join(dir, 'pubkey'), 'utf8');
    fs.rmSync(path.join(dir, 'pubkey'));
    ensureKeypair(dir);
    assert.equal(fs.readFileSync(path.join(dir, 'privkey'), 'utf8'), privBefore, 'private key must be untouched');
    assert.equal(fs.readFileSync(path.join(dir, 'pubkey'), 'utf8'), pubBefore, 'public key must be re-derived');
  });
});
