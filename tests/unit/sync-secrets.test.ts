/**
 * Unit tests — scripts/sync-secrets.ts (key extraction from decrypted text).
 *
 * Category: unit — pure function, no subprocesses, no filesystem.
 *
 * Why these exist: the sync script accepts decrypted output only when it
 * looks like an OpenRouter key (a line starting with `sk-or-`) and uses the
 * last non-empty line (GPG output can carry armor/header noise). Getting
 * either rule wrong syncs garbage into the podman secret and every paid
 * stage fails with a credential error.
 *
 * Run: pnpm run test:unit
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { extractSecretKey } from '../../scripts/sync-secrets.ts';

describe('sync-secrets — extractSecretKey', () => {
  it('returns the last non-empty line when a sk-or- line is present', () => {
    assert.equal(extractSecretKey('noise\nsk-or-older\nsk-or-valid\n'), 'sk-or-valid');
    assert.equal(extractSecretKey('sk-or-only'), 'sk-or-only');
  });

  it('ignores blank and whitespace-only trailing lines', () => {
    assert.equal(extractSecretKey('sk-or-key\n\n   \n'), 'sk-or-key');
    assert.equal(extractSecretKey('\n\nsk-or-key\n\n'), 'sk-or-key');
  });

  it('returns null when no line starts with sk-or-', () => {
    assert.equal(extractSecretKey('not-a-key\nanother-line\n'), null);
    assert.equal(extractSecretKey(''), null);
    assert.equal(extractSecretKey('\n\n'), null);
  });

  it('does not match sk-or- in the middle of a line', () => {
    assert.equal(extractSecretKey('prefix sk-or-not-at-start\n'), null);
  });
});
