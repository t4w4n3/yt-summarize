import path from 'node:path';

/** Matches a whole-value compose expression: `${VAR}` or `${VAR:-default}`. */
const COMPOSE_EXPRESSION = /^\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-(.*))?\}$/s;

export interface Config {
  port: number;
  host: string;
  dataDir: string;
  artifactsDir: string;
  sttModel: string;
  sttRetryMaxAttempts: number;
  sttRetryBaseDelayMs: number;
  sttRetryMaxDelayMs: number;
  /** Ceiling for a provider-requested wait (`Retry-After`), e.g. OpenRouter's in-flight 402. */
  sttRetryAfterMaxMs: number;
  llmProvider: string;
  llmModel: string;
  /** OpenRouter provider slug the summarization model is pinned to (blank = no pin, absent = `google-vertex/global`). */
  llmProviderPin: string;
  /** Quantization filter applied to the pinned provider (blank = any quantization; blank by default). */
  llmQuantization: string;
  llmThinking: string;
  pollMs: number;
  jobTimeoutMs: number;
  staleAfterMs: number;
  mullvadEnabled: boolean;
  mullvadProxy: string;
  /** Per-video cap on the yt-dlp audio download, in bytes (500 MiB by default). */
  maxDownloadBytes: number;
  /** Per-job cap on the converted WAV, in bytes (512 MiB by default). */
  maxWavBytes: number;
  /** Per-job cap on the transcript read by the summarizer, in bytes (1 MiB by default). */
  maxTranscriptBytes: number;
  /** Max paid-work POSTs (/api/summarize, /api/jobs/:id/retry) per client IP per window (P3 rate limiting). */
  rateLimitMax: number;
  /** Rate-limit window in ms (fixed window, per client IP). */
  rateLimitWindowMs: number;
  /** Max jobs in flight (queued + running); new submissions are rejected beyond it. */
  maxActiveJobs: number;
  /** Age in ms after which terminal (done/failed) jobs and their artifacts are pruned. */
  jobRetentionMs: number;
  /** Max terminal (done/failed) jobs retained, newest first; older ones are pruned. */
  maxTerminalJobs: number;
  /** Per-job cap in bytes on the stage log file. */
  maxStageLogBytes: number;
}

/**
 * Builds the settings object from an environment snapshot.
 *
 * Exported so tests can feed a synthetic environment — a `.env` that blanks a
 * setting, the raw compose expression podman passes for a missing key, or an
 * explicit override — instead of mutating `process.env`, which is read only
 * once at module load.
 */
export function loadConfig(env: NodeJS.ProcessEnv): Config {
  return {
    port: boundedInt(env.PORT, 8080, 1),
    host: bindHost(env.HOST),
    dataDir: envVar(env.DATA_DIR, '/data'),
    artifactsDir: envVar(env.ARTIFACTS_DIR, '/artifacts'),
    sttModel: envVar(env.STT_MODEL, 'microsoft/mai-transcribe-2.5'),
    sttRetryMaxAttempts: boundedInt(env.STT_RETRY_MAX_ATTEMPTS, 3, 1),
    sttRetryBaseDelayMs: boundedInt(env.STT_RETRY_BASE_DELAY_MS, 1000, 0),
    sttRetryMaxDelayMs: boundedInt(env.STT_RETRY_MAX_DELAY_MS, 8000, 0),
    sttRetryAfterMaxMs: boundedInt(env.STT_RETRY_AFTER_MAX_MS, 120000, 0),
    llmProvider: envVar(env.LLM_PROVIDER, 'openrouter'),
    llmModel: envVar(env.LLM_MODEL, 'meta/muse-ember-1.1:free'),
    llmProviderPin: envVarAllowBlank(env.LLM_PROVIDER_PIN, 'google-vertex/global'),
    llmQuantization: envVarAllowBlank(env.LLM_QUANTIZATION, ''),
    llmThinking: envVar(env.LLM_THINKING, 'high'),
    pollMs: boundedInt(env.WORKER_POLL_MS, 2000, 1),
    jobTimeoutMs: boundedInt(env.JOB_TIMEOUT_MS, 1800000, 1),
    staleAfterMs: boundedInt(env.STALE_AFTER_MS, 600000, 1),
    mullvadEnabled: envBool(env.MULLVAD_ENABLED, false),
    // Service name on the bridge network (todo.md P2): the worker reaches the
    // SOCKS5 sidecar as `vpn` via aardvark-dns. A host-run worker (no
    // container) overrides with socks5h://127.0.0.1:1080 via .env.
    mullvadProxy: envVar(env.MULLVAD_PROXY, 'socks5h://vpn:1080'),
    maxDownloadBytes: boundedInt(env.MAX_DOWNLOAD_BYTES, 500 * 1024 * 1024, 1),
    maxWavBytes: boundedInt(env.MAX_WAV_BYTES, 512 * 1024 * 1024, 1),
    maxTranscriptBytes: boundedInt(env.MAX_TRANSCRIPT_BYTES, 1 * 1024 * 1024, 1),
    rateLimitMax: boundedInt(env.RATE_LIMIT_MAX, 10, 1),
    rateLimitWindowMs: boundedInt(env.RATE_LIMIT_WINDOW_MS, 60000, 1000),
    // Queue + retention bounds (todo.md audit): a personal workstation
    // submits a handful of videos, so 20 in flight is generous; terminal
    // history is kept for a quarter (90 days) and capped at the newest 200
    // notes. Both are operator-tunable via .env / compose.
    maxActiveJobs: boundedInt(env.MAX_ACTIVE_JOBS, 20, 1),
    jobRetentionMs: boundedInt(env.JOB_RETENTION_MS, 90 * 24 * 60 * 60 * 1000, 1),
    maxTerminalJobs: boundedInt(env.MAX_TERMINAL_JOBS, 200, 1),
    maxStageLogBytes: boundedInt(env.MAX_STAGE_LOG_BYTES, 1 * 1024 * 1024, 1),
  };
}

export const config: Config = Object.freeze(loadConfig(process.env));

/**
 * Reads the value out of an un-interpolated compose expression.
 *
 * podman-compose 1.3.0 substitutes only variables it finds (in `.env` or the
 * host environment); for a missing variable it hands the container the raw
 * expression. So `${VAR:-true}` means "use the default written in compose.yaml"
 * and a bare `${VAR}` means "unset":
 *
 *   unwrapComposeLiteral('${VAR:-true}') → 'true'
 *   unwrapComposeLiteral('${VAR}')       → undefined
 *   unwrapComposeLiteral('true')         → 'true'  (not an expression)
 */
export function unwrapComposeLiteral(raw: string): string | undefined {
  const match = COMPOSE_EXPRESSION.exec(raw);
  if (!match) return raw;
  return match[2];
}

/** Environment string, with the compose expression unwrapped; blank means unset. */
export function envVar(raw: string | undefined, fallback: string): string {
  const value = raw === undefined ? undefined : unwrapComposeLiteral(raw);
  return value === undefined || value.trim() === '' ? fallback : value;
}

/**
 * Environment string that keeps a deliberate blank, with the compose expression
 * unwrapped: absent (or a bare `${VAR}`) resolves to `fallback`, while `''` and
 * whitespace resolve to `''`.
 *
 * Used by the two OpenRouter routing settings, whose documented "blank = no pin
 * / no quantization filter" must survive a cleared `.env` key: through `envVar`,
 * `LLM_PROVIDER_PIN=` would silently fall back to `google-vertex/global` and
 * re-pin the request (404 when the model has no such endpoint).
 */
export function envVarAllowBlank(raw: string | undefined, fallback: string): string {
  if (raw === undefined) return fallback;
  const value = unwrapComposeLiteral(raw);
  return value === undefined ? fallback : value.trim();
}

/** Environment flag: 'true'/'false' as written, the compose default, or `fallback`. */
export function envBool(raw: string | undefined, fallback: boolean): boolean {
  const value = raw === undefined ? undefined : unwrapComposeLiteral(raw)?.trim();
  if (value === 'true') return true;
  if (value === 'false') return false;
  return fallback;
}

/**
 * Bind address for the app server, fail-closed to loopback.
 *
 * Only the exact opt-in `0.0.0.0` (all interfaces) is honoured; anything
 * else — absent, blank, a LAN address, a hostname, garbage — binds
 * `127.0.0.1`. A typo must never silently expose the LAN: the app has no
 * authentication by design. The container sets HOST=0.0.0.0 in compose.yaml
 * because it must receive the forwarded traffic on its interface; the
 * loopback-only port publish is what keeps the host side on loopback.
 */
export function bindHost(raw: string | undefined): string {
  const value = raw === undefined ? undefined : unwrapComposeLiteral(raw)?.trim();
  return value === '0.0.0.0' ? '0.0.0.0' : '127.0.0.1';
}

/**
 * Mullvad proxy settings for yt-dlp, read on each call (tests and operators
 * change the environment at runtime). Defaults mirror compose.yaml/.env.example:
 * the tunnel is off unless enabled, and the sidecar proxy is the `vpn` service
 * on the bridge network (a host-run worker overrides with 127.0.0.1 via .env).
 */
export function mullvadSettings(): { enabled: boolean; proxy: string } {
  return {
    enabled: envBool(process.env.MULLVAD_ENABLED, false),
    proxy: envVar(process.env.MULLVAD_PROXY, 'socks5h://vpn:1080'),
  };
}

/**
 * Parses an integer bound from the environment.
 *
 * Falls back to `fallback` whenever the value is absent, blank, below `min`, or
 * not a finite number. A bound that resolves to NaN is worse than no bound: it
 * silently disables the caller (`n < NaN` is false, so a retry loop vanishes).
 */
export function boundedInt(raw: string | undefined, fallback: number, min: number): number {
  const value = raw === undefined ? undefined : unwrapComposeLiteral(raw);
  if (value === undefined || value.trim() === '') return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  const floored = Math.floor(parsed);
  return floored >= min ? floored : fallback;
}

export function dbPath(): string {
  return path.join(config.dataDir, 'jobs.db');
}
