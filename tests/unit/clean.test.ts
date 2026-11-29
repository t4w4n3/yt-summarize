/**
 * Unit tests — scripts/clean.ts (stack clean, phase 7).
 *
 * Category: unit — the confirmation gate and the down -v exit-code rule
 * with stubbed stdin/compose runners. The real deletion stays manual
 * (`mise run clean`).
 *
 * Why these exist: skipping or loosening the typed confirmation would
 * delete every artifact on a bare invocation; a swallowed compose failure
 * would report a half-cleaned stack as done.
 *
 * Run: pnpm run test:unit
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type CleanDeps, isCleanAnswer, resolveCleanOptions, runClean } from '../../scripts/clean.ts';

describe('clean — resolveCleanOptions', () => {
  it('is unconfirmed unless usage_yes is exactly true', () => {
    assert.deepEqual(resolveCleanOptions({}), { confirmed: false }, 'no usage_yes must require confirmation');
    assert.deepEqual(
      resolveCleanOptions({ usage_yes: 'false' }),
      { confirmed: false },
      'usage_yes false must require confirmation',
    );
    assert.deepEqual(
      resolveCleanOptions({ usage_yes: 'true' }),
      { confirmed: true },
      'usage_yes true must skip confirmation',
    );
  });
});

function stubDeps(
  answer: string,
  status = 0,
  output = '',
): { deps: CleanDeps; printed: string[]; prompts: number; downs: number } {
  const printed: string[] = [];
  let prompts = 0;
  let downs = 0;
  const deps: CleanDeps = {
    prompt: async () => {
      prompts += 1;
      return answer;
    },
    runComposeDown: () => {
      downs += 1;
      return { status, output };
    },
    print: (line) => printed.push(line),
  };
  return {
    deps,
    printed,
    get prompts() {
      return prompts;
    },
    get downs() {
      return downs;
    },
  };
}

describe('clean — isCleanAnswer', () => {
  it('accepts only "clean" after trimming like shell read', () => {
    assert.equal(isCleanAnswer('clean'), true, '"clean" must be accepted');
    assert.equal(isCleanAnswer('  clean  '), true, 'surrounding whitespace must be trimmed (shell read IFS)');
    assert.equal(isCleanAnswer('clean now'), false, '"clean now" must be rejected');
    assert.equal(isCleanAnswer(''), false, 'an empty answer must be rejected');
  });
});

describe('clean — runClean', () => {
  it('skips the prompt and runs down -v when confirmed', async () => {
    const s = stubDeps('', 0, 'Container app Removed\n');
    const status = await runClean({ confirmed: true }, s.deps);
    assert.equal(status, 0, `exit must be 0, got ${status}`);
    assert.equal(s.prompts, 0, 'a confirmed clean must not prompt');
    assert.equal(s.downs, 1, 'down -v must run exactly once');
    assert.deepEqual(
      s.printed,
      ['Container app Removed'],
      `the filtered output must print, got: ${JSON.stringify(s.printed)}`,
    );
  });

  it('aborts with exit 1 and never runs down -v when the answer is not "clean"', async () => {
    const s = stubDeps('nope');
    const status = await runClean({ confirmed: false }, s.deps);
    assert.equal(status, 1, `an unconfirmed clean must exit 1, got ${status}`);
    assert.equal(s.prompts, 1, 'an unconfirmed clean must prompt exactly once');
    assert.equal(s.downs, 0, 'down -v must never run after an abort');
    assert.deepEqual(s.printed, ['Aborted.'], `the abort line must print, got: ${JSON.stringify(s.printed)}`);
  });

  it('runs down -v when the answer is exactly "clean"', async () => {
    const s = stubDeps('clean');
    const status = await runClean({ confirmed: false }, s.deps);
    assert.equal(status, 0, `exit must be 0, got ${status}`);
    assert.equal(s.downs, 1, 'down -v must run after the "clean" answer');
  });

  it('propagates a real compose failure', async () => {
    const s = stubDeps('', 2, 'Error: something broke\n');
    const status = await runClean({ confirmed: true }, s.deps);
    assert.equal(status, 2, `a real failure must propagate, got ${status}`);
    assert.deepEqual(
      s.printed,
      ['Error: something broke'],
      `the real error must print, got: ${JSON.stringify(s.printed)}`,
    );
  });

  it('treats a benign-only failure as success', async () => {
    const s = stubDeps('', 1, 'Error: no container with name or ID abc found: no such container\n');
    const status = await runClean({ confirmed: true }, s.deps);
    assert.equal(status, 0, `a benign-only failure must exit 0, got ${status}`);
    assert.deepEqual(s.printed, [], 'benign-only output must print nothing');
  });
});
