/**
 * Bot wall detection and retry schedule (domain rule, single source).
 * YouTube refuses a download based on the reputation of the exit IP,
 * demanding a sign-in to confirm the caller is not a bot; the same video
 * may succeed minutes later from the same exit IP. Adapters delegate here
 * (precedent: validation.ts in this directory) so the retry decision in
 * the download adapter and the user-facing message in the application
 * layer classify with the same definition and cannot drift apart.
 */

/**
 * Pauses between attempts, in order. Total attempts = delays.length + 1,
 * derived from this single list so the budget cannot disagree with the
 * schedule: 30 s then 2 min — long enough for an exit-IP reputation to
 * settle, short enough to keep the single-job worker queue moving.
 */
export const BOT_WALL_RETRY_DELAYS_MS: readonly number[] = Object.freeze([30000, 120000]);

/**
 * True when yt-dlp output carries the explicit bot mention. Normalises
 * case and whitespace runs, then looks for "not a bot": the searched
 * phrase carries no apostrophe, so curly-apostrophe variants of the
 * surrounding wording ("you’re") need no handling. The age gate
 * ("confirm your age") and private-video sign-in hints stay negative,
 * so they are never retried.
 */
export function isBotWall(details: string): boolean {
  return details.toLowerCase().replace(/\s+/g, ' ').includes('not a bot');
}
