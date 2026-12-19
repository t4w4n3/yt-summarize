/**
 * Unit tests for the domain bot-wall rule. Expected values are literals
 * from the 2026-12-16 incident (job da1262c0: yt-dlp stderr with a curly
 * apostrophe, success ~9 min later from the same Mullvad exit IP).
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { BOT_WALL_RETRY_DELAYS_MS, isBotWall } from '../../src/domain/youtube/bot-wall.ts';

describe('domain youtube — isBotWall positive cases', () => {
  const positives: string[] = [
    // Exact incident stderr (curly apostrophe in "you’re").
    'ERROR: [youtube] lO8TXsXXNvM: Sign in to confirm you’re not a bot. Use --cookies-from-browser or --cookies for the authentication.',
    // Straight apostrophe, upper case.
    "ERROR: [youtube] abc: SIGN IN TO CONFIRM YOU'RE NOT A BOT. This helps protect our community.",
    // Prefix variant still carrying the explicit bot mention.
    'Please sign in to confirm you are not a bot before continuing.',
    // Whitespace runs (including a line break) between the words.
    'Sign in to confirm you’re not   a\nbot.',
  ];
  for (const details of positives) {
    it(`detects bot wall in ${JSON.stringify(details.slice(0, 60))}…`, () => {
      assert.equal(isBotWall(details), true, `expected bot wall for ${JSON.stringify(details)}`);
    });
  }
});

describe('domain youtube — isBotWall negative cases', () => {
  const negatives: string[] = [
    // Age gate: sign-in demanded, but no bot mention — must not retry as bot wall.
    'Sign in to confirm your age. This video may be inappropriate for some users.',
    // Private video with a sign-in hint: no bot mention.
    'Private video. Sign in if you have been given access to this video.',
    'Video unavailable',
    '',
    'ERROR: unable to download video data: HTTP Error 403: Forbidden',
  ];
  for (const details of negatives) {
    it(`rejects non-bot-wall ${JSON.stringify(details.slice(0, 60))}`, () => {
      assert.equal(isBotWall(details), false, `expected non-bot-wall for ${JSON.stringify(details)}`);
    });
  }
});

describe('domain youtube — bot-wall retry schedule', () => {
  it('pauses are exactly 30 s then 2 min (3 attempts total)', () => {
    assert.deepEqual(
      [...BOT_WALL_RETRY_DELAYS_MS],
      [30000, 120000],
      `delays=${JSON.stringify(BOT_WALL_RETRY_DELAYS_MS)} ⇒ expected [30000, 120000]`,
    );
  });
});
