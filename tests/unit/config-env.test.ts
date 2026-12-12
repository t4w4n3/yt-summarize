// biome-ignore-all lint/suspicious/noTemplateCurlyInString: the un-interpolated
// "${VAR:-default}" expression podman-compose emits IS the input under test.
/**
 * Unit tests — reading settings out of the environment.
 *
 * Category: unit — pure parsing plus one small runtime lookup, no adapters.
 *
 * Why these exist: podman-compose 1.3.0 hands the container the raw expression
 * `${VAR:-default}` when VAR is absent from `.env` (proved with
 * `podman-compose config`). A reader that does not know that gets the literal
 * string — `MULLVAD_ENABLED === 'true'` is then false and the VPN silently goes
 * direct. The expression carries the default written in compose.yaml, so that
 * is what a missing variable must resolve to; a bare `${VAR}` means unset.
 *
 * Run: pnpm run test:unit
 */
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { config, envBool, envVar, loadConfig, mullvadSettings, unwrapComposeLiteral } from '../../src/shared/config.ts';

describe('shared/config — unwrapComposeLiteral', () => {
  it('returns the default written inside ${VAR:-default}', () => {
    assert.equal(unwrapComposeLiteral('${MULLVAD_ENABLED:-true}'), 'true');
    assert.equal(unwrapComposeLiteral('${STT_RETRY_MAX_ATTEMPTS:-3}'), '3');
    assert.equal(unwrapComposeLiteral('${MULLVAD_PROXY:-socks5h://127.0.0.1:1080}'), 'socks5h://127.0.0.1:1080');
  });

  it('treats a bare expression as unset', () => {
    assert.equal(unwrapComposeLiteral('${MULLVAD_ENABLED}'), undefined);
  });

  it('keeps an empty default as an empty string', () => {
    assert.equal(unwrapComposeLiteral('${VAR:-}'), '');
  });

  it('leaves ordinary values untouched', () => {
    assert.equal(unwrapComposeLiteral('true'), 'true');
    assert.equal(unwrapComposeLiteral('microsoft/mai-transcribe-2.5'), 'microsoft/mai-transcribe-2.5');
    assert.equal(unwrapComposeLiteral(''), '');
    // Only a whole-value expression is unwrapped, never a fragment
    assert.equal(unwrapComposeLiteral('a${B:-c}d'), 'a${B:-c}d');
    assert.equal(unwrapComposeLiteral('${not a name:-x}'), '${not a name:-x}');
    assert.equal(unwrapComposeLiteral('${VAR:-unterminated'), '${VAR:-unterminated');
  });
});

describe('shared/config — envVar', () => {
  it('uses the fallback when the variable is absent or blank', () => {
    assert.equal(envVar(undefined, 'code-default'), 'code-default');
    assert.equal(envVar('', 'code-default'), 'code-default');
    assert.equal(envVar('   ', 'code-default'), 'code-default');
  });

  it('uses the literal default the compose expression carries, not the code fallback', () => {
    assert.equal(envVar('${STT_MODEL:-microsoft/mai-transcribe-2.5}', 'code-default'), 'microsoft/mai-transcribe-2.5');
  });

  it('uses the fallback for a bare expression', () => {
    assert.equal(envVar('${STT_MODEL}', 'code-default'), 'code-default');
  });

  it('returns a real value as-is', () => {
    assert.equal(envVar('meta/muse-spark-1.3-contributor', 'code-default'), 'meta/muse-spark-1.3-contributor');
  });
});

describe('shared/config — envBool', () => {
  it('reads true and false as written', () => {
    assert.equal(envBool('true', false), true);
    assert.equal(envBool('false', true), false);
  });

  it('falls back when absent, blank or unrecognised', () => {
    assert.equal(envBool(undefined, false), false);
    assert.equal(envBool(undefined, true), true);
    assert.equal(envBool('', true), true);
    assert.equal(envBool('1', false), false);
    assert.equal(envBool('yes', false), false);
  });

  it('honours the default carried by the compose expression', () => {
    assert.equal(envBool('${MULLVAD_ENABLED:-true}', false), true);
    assert.equal(envBool('${MULLVAD_ENABLED:-false}', true), false);
    assert.equal(envBool('${MULLVAD_ENABLED}', true), true);
  });
});

describe('shared/config — loadConfig', () => {
  it('leaves the pin and the quantization unset when .env blanks them', () => {
    // `.env` `LLM_PROVIDER_PIN=` reaches the container as '' — the documented
    // "no pin / no quantization filter", not the google-vertex default.
    for (const blank of ['', '   ']) {
      const cfg = loadConfig({ LLM_PROVIDER_PIN: blank, LLM_QUANTIZATION: blank });
      assert.equal(cfg.llmProviderPin, '');
      assert.equal(cfg.llmQuantization, '');
    }
  });

  it('keeps the meta/muse-ember-1.1:free-on-google-vertex defaults when the keys are absent', () => {
    const cfg = loadConfig({ LLM_PROVIDER_PIN: '${LLM_PROVIDER_PIN}', LLM_QUANTIZATION: '${LLM_QUANTIZATION}' });
    assert.equal(cfg.llmModel, 'meta/muse-ember-1.1:free');
    assert.equal(cfg.llmProviderPin, 'google-vertex/global');
    assert.equal(cfg.llmQuantization, '');
  });

  it('honours an explicit model, pin and quantization, trimmed', () => {
    const cfg = loadConfig({
      LLM_MODEL: 'meta/muse-spark-1.3-contributor',
      LLM_PROVIDER_PIN: ' meta ',
      LLM_QUANTIZATION: ' unknown ',
    });
    assert.equal(cfg.llmModel, 'meta/muse-spark-1.3-contributor');
    assert.equal(cfg.llmProviderPin, 'meta');
    assert.equal(cfg.llmQuantization, 'unknown');
  });

  it('honours the default a compose expression carries', () => {
    const cfg = loadConfig({
      LLM_PROVIDER_PIN: '${LLM_PROVIDER_PIN:-meta}',
      LLM_QUANTIZATION: '${LLM_QUANTIZATION:-}',
    });
    assert.equal(cfg.llmProviderPin, 'meta');
    assert.equal(cfg.llmQuantization, '');
  });

  it('exports the config built from the real environment', () => {
    assert.deepEqual(config, loadConfig(process.env));
  });
});

describe('shared/config — mullvadSettings', () => {
  const originalEnabled = process.env.MULLVAD_ENABLED;
  const originalProxy = process.env.MULLVAD_PROXY;

  afterEach(() => {
    if (originalEnabled === undefined) delete process.env.MULLVAD_ENABLED;
    else process.env.MULLVAD_ENABLED = originalEnabled;
    if (originalProxy === undefined) delete process.env.MULLVAD_PROXY;
    else process.env.MULLVAD_PROXY = originalProxy;
  });

  it('is off with the sidecar proxy when nothing is configured', () => {
    delete process.env.MULLVAD_ENABLED;
    delete process.env.MULLVAD_PROXY;
    assert.deepEqual(mullvadSettings(), { enabled: false, proxy: 'socks5h://vpn:1080' });
  });

  it('keeps the tunnel on when podman-compose passes the raw expression (regression)', () => {
    // Exactly what the deployed worker receives when MULLVAD_ENABLED is not in .env
    process.env.MULLVAD_ENABLED = '${MULLVAD_ENABLED:-true}';
    process.env.MULLVAD_PROXY = '${MULLVAD_PROXY:-socks5h://vpn:1080}';
    assert.deepEqual(mullvadSettings(), { enabled: true, proxy: 'socks5h://vpn:1080' });
  });

  it('honours an explicit proxy and an explicit disable', () => {
    process.env.MULLVAD_ENABLED = 'true';
    process.env.MULLVAD_PROXY = 'socks5h://custom:1080';
    assert.deepEqual(mullvadSettings(), { enabled: true, proxy: 'socks5h://custom:1080' });

    process.env.MULLVAD_ENABLED = 'false';
    assert.equal(mullvadSettings().enabled, false);
  });
});

describe('shared/config — the frozen config object is fully resolved', () => {
  // Guards the module's evaluation order: `config` is built at import time, so
  // anything it calls (helpers, their regex constants) must already exist.
  // A temporal-dead-zone crash here is invisible to tests that only exercise
  // the helpers directly.
  it('every numeric setting is a finite positive number', () => {
    const numeric = {
      port: config.port,
      sttRetryMaxAttempts: config.sttRetryMaxAttempts,
      pollMs: config.pollMs,
      jobTimeoutMs: config.jobTimeoutMs,
      staleAfterMs: config.staleAfterMs,
      rateLimitMax: config.rateLimitMax,
      rateLimitWindowMs: config.rateLimitWindowMs,
    } as const;
    for (const [name, value] of Object.entries(numeric)) {
      assert.ok(Number.isFinite(value) && value >= 1, `${name}=${value} must be a finite bound ≥ 1`);
    }
    assert.ok(
      Number.isFinite(config.maxDownloadBytes) && config.maxDownloadBytes >= 1,
      `maxDownloadBytes=${config.maxDownloadBytes} must be a finite bound ≥ 1`,
    );
    assert.ok(
      Number.isFinite(config.sttRetryBaseDelayMs) && config.sttRetryBaseDelayMs >= 0,
      'base delay is a finite bound',
    );
    assert.ok(
      Number.isFinite(config.sttRetryMaxDelayMs) && config.sttRetryMaxDelayMs >= 0,
      'max delay is a finite bound',
    );
  });

  it('no string setting leaks an un-parsed compose expression', () => {
    const required = {
      dataDir: config.dataDir,
      artifactsDir: config.artifactsDir,
      sttModel: config.sttModel,
      llmProvider: config.llmProvider,
      llmModel: config.llmModel,
      llmThinking: config.llmThinking,
      mullvadProxy: mullvadSettings().proxy,
    } as const;
    for (const [name, value] of Object.entries(required)) {
      assert.ok(
        value.length > 0 && !value.startsWith('${'),
        `${name}=${JSON.stringify(value)} must be a resolved value`,
      );
    }
    // The routing pair may legitimately resolve to '': blank means "no pin /
    // no quantization filter", but it must still never be a raw expression.
    const blankable = { llmProviderPin: config.llmProviderPin, llmQuantization: config.llmQuantization };
    for (const [name, value] of Object.entries(blankable)) {
      assert.ok(!value.startsWith('${'), `${name}=${JSON.stringify(value)} must be a resolved value`);
    }
  });
});

describe('shared/config — max download size', () => {
  it('defaults the per-video download cap to 500 MiB', () => {
    assert.equal(loadConfig({}).maxDownloadBytes, 500 * 1024 * 1024);
  });

  it('honours an explicit MAX_DOWNLOAD_BYTES, including through the compose literal', () => {
    assert.equal(loadConfig({ MAX_DOWNLOAD_BYTES: '104857600' }).maxDownloadBytes, 104857600);
    assert.equal(loadConfig({ MAX_DOWNLOAD_BYTES: '${MAX_DOWNLOAD_BYTES:-104857600}' }).maxDownloadBytes, 104857600);
  });

  it('falls back to the default for a non-positive or unparsable cap', () => {
    assert.equal(loadConfig({ MAX_DOWNLOAD_BYTES: '0' }).maxDownloadBytes, 500 * 1024 * 1024);
    assert.equal(loadConfig({ MAX_DOWNLOAD_BYTES: 'abc' }).maxDownloadBytes, 500 * 1024 * 1024);
  });
});

describe('shared/config — WAV and transcript caps (F-1)', () => {
  it('defaults the WAV cap to 512 MiB and the transcript cap to 1 MiB', () => {
    const cfg = loadConfig({});
    assert.equal(cfg.maxWavBytes, 512 * 1024 * 1024, `maxWavBytes=${cfg.maxWavBytes} must be 536870912 (512 MiB)`);
    assert.equal(
      cfg.maxTranscriptBytes,
      1 * 1024 * 1024,
      `maxTranscriptBytes=${cfg.maxTranscriptBytes} must be 1048576 (1 MiB)`,
    );
  });

  it('honours explicit MAX_WAV_BYTES / MAX_TRANSCRIPT_BYTES, including through the compose literal', () => {
    assert.equal(loadConfig({ MAX_WAV_BYTES: '104857600' }).maxWavBytes, 104857600);
    assert.equal(loadConfig({ MAX_WAV_BYTES: '${MAX_WAV_BYTES:-104857600}' }).maxWavBytes, 104857600);
    assert.equal(loadConfig({ MAX_TRANSCRIPT_BYTES: '2097152' }).maxTranscriptBytes, 2097152);
    assert.equal(loadConfig({ MAX_TRANSCRIPT_BYTES: '${MAX_TRANSCRIPT_BYTES:-2097152}' }).maxTranscriptBytes, 2097152);
  });

  it('falls back to the defaults for a non-positive or unparsable cap', () => {
    assert.equal(loadConfig({ MAX_WAV_BYTES: '0' }).maxWavBytes, 512 * 1024 * 1024);
    assert.equal(loadConfig({ MAX_WAV_BYTES: 'abc' }).maxWavBytes, 512 * 1024 * 1024);
    assert.equal(loadConfig({ MAX_TRANSCRIPT_BYTES: '0' }).maxTranscriptBytes, 1 * 1024 * 1024);
    assert.equal(loadConfig({ MAX_TRANSCRIPT_BYTES: 'abc' }).maxTranscriptBytes, 1 * 1024 * 1024);
  });
});

describe('shared/config — STT retry bounds', () => {
  it('defaults the provider-requested wait ceiling to 120 s', () => {
    // OpenRouter's in-flight 402 asks for ~120 s; the ceiling bounds that wait.
    assert.equal(loadConfig({}).sttRetryAfterMaxMs, 120_000);
    assert.equal(loadConfig({ STT_RETRY_AFTER_MAX_MS: '5000' }).sttRetryAfterMaxMs, 5000);
  });
});

describe('shared/config — summarization model defaults', () => {
  it('defaults to meta/muse-ember-1.1:free pinned on the google-vertex/global endpoint, no quantization filter', () => {
    // An empty snapshot, so a developer's exported override cannot mask the default.
    const cfg = loadConfig({});
    assert.equal(cfg.llmModel, 'meta/muse-ember-1.1:free');
    assert.equal(cfg.llmProviderPin, 'google-vertex/global');
    assert.equal(cfg.llmQuantization, '');
  });
});

describe('shared/config — speech-to-text model default', () => {
  it('defaults to microsoft/mai-transcribe-2.5 when STT_MODEL is absent', () => {
    // An empty snapshot, so a developer's exported override cannot mask the default.
    const cfg = loadConfig({});
    assert.equal(cfg.sttModel, 'microsoft/mai-transcribe-2.5');
  });
});

describe('shared/config — queue and retention bounds', () => {
  it('defaults the queue cap to 20 active jobs, retention to 90 days / 200 terminal jobs, and the stage log to 1 MiB', () => {
    const cfg = loadConfig({});
    assert.equal(cfg.maxActiveJobs, 20, `maxActiveJobs=${cfg.maxActiveJobs} must be 20 (queue cap)`);
    assert.equal(
      cfg.jobRetentionMs,
      90 * 24 * 60 * 60 * 1000,
      `jobRetentionMs=${cfg.jobRetentionMs} must be 90 days in ms`,
    );
    assert.equal(cfg.maxTerminalJobs, 200, `maxTerminalJobs=${cfg.maxTerminalJobs} must be 200 (terminal quota)`);
    assert.equal(
      cfg.maxStageLogBytes,
      1 * 1024 * 1024,
      `maxStageLogBytes=${cfg.maxStageLogBytes} must be 1048576 (1 MiB)`,
    );
  });

  it('honours explicit MAX_ACTIVE_JOBS / JOB_RETENTION_MS / MAX_TERMINAL_JOBS / MAX_STAGE_LOG_BYTES, including through the compose literal', () => {
    assert.equal(loadConfig({ MAX_ACTIVE_JOBS: '5' }).maxActiveJobs, 5);
    assert.equal(loadConfig({ MAX_ACTIVE_JOBS: '${MAX_ACTIVE_JOBS:-7}' }).maxActiveJobs, 7);
    assert.equal(loadConfig({ JOB_RETENTION_MS: '1000' }).jobRetentionMs, 1000);
    assert.equal(loadConfig({ JOB_RETENTION_MS: '${JOB_RETENTION_MS:-2000}' }).jobRetentionMs, 2000);
    assert.equal(loadConfig({ MAX_TERMINAL_JOBS: '42' }).maxTerminalJobs, 42);
    assert.equal(loadConfig({ MAX_TERMINAL_JOBS: '${MAX_TERMINAL_JOBS:-43}' }).maxTerminalJobs, 43);
    assert.equal(loadConfig({ MAX_STAGE_LOG_BYTES: '4096' }).maxStageLogBytes, 4096);
    assert.equal(loadConfig({ MAX_STAGE_LOG_BYTES: '${MAX_STAGE_LOG_BYTES:-8192}' }).maxStageLogBytes, 8192);
  });

  it('falls back to the defaults for a non-positive or unparsable bound (a zero bound must never disable the guard)', () => {
    for (const env of [
      { MAX_ACTIVE_JOBS: '0' },
      { MAX_ACTIVE_JOBS: 'abc' },
      { JOB_RETENTION_MS: '0' },
      { JOB_RETENTION_MS: 'abc' },
      { MAX_TERMINAL_JOBS: '-1' },
      { MAX_TERMINAL_JOBS: '' },
      { MAX_STAGE_LOG_BYTES: '0' },
      { MAX_STAGE_LOG_BYTES: 'NaN' },
    ]) {
      const cfg = loadConfig(env);
      assert.ok(cfg.maxActiveJobs >= 1, `maxActiveJobs=${cfg.maxActiveJobs} for ${JSON.stringify(env)} must be >= 1`);
      assert.ok(
        cfg.jobRetentionMs >= 1,
        `jobRetentionMs=${cfg.jobRetentionMs} for ${JSON.stringify(env)} must be >= 1`,
      );
      assert.ok(
        cfg.maxTerminalJobs >= 1,
        `maxTerminalJobs=${cfg.maxTerminalJobs} for ${JSON.stringify(env)} must be >= 1`,
      );
      assert.ok(
        cfg.maxStageLogBytes >= 1,
        `maxStageLogBytes=${cfg.maxStageLogBytes} for ${JSON.stringify(env)} must be >= 1`,
      );
    }
  });
});

describe('shared/config — bind host (HOST)', () => {
  it('binds 127.0.0.1 by default (loopback only, never the LAN)', () => {
    assert.equal(
      loadConfig({}).host,
      '127.0.0.1',
      `no HOST set must bind loopback, got ${String(loadConfig({}).host)}`,
    );
  });

  it('honours the explicit 0.0.0.0 opt-in (all interfaces)', () => {
    assert.equal(loadConfig({ HOST: '0.0.0.0' }).host, '0.0.0.0', 'HOST=0.0.0.0 must bind all interfaces');
    assert.equal(loadConfig({ HOST: '127.0.0.1' }).host, '127.0.0.1', 'HOST=127.0.0.1 must bind loopback');
    assert.equal(
      loadConfig({ HOST: ' 0.0.0.0 ' }).host,
      '0.0.0.0',
      'HOST with surrounding whitespace must still opt in',
    );
  });

  it('falls back to loopback for anything that is not the explicit opt-in', () => {
    for (const bad of ['192.168.1.10', 'localhost', '::', '', 'all']) {
      assert.equal(
        loadConfig({ HOST: bad }).host,
        '127.0.0.1',
        `HOST=${JSON.stringify(bad)} must fall back to loopback, got ${loadConfig({ HOST: bad }).host}`,
      );
    }
  });

  it('resolves the compose expression like every other setting', () => {
    assert.equal(loadConfig({ HOST: '${HOST}' }).host, '127.0.0.1', 'bare ${HOST} means unset, so loopback');
    assert.equal(
      loadConfig({ HOST: '${HOST:-0.0.0.0}' }).host,
      '0.0.0.0',
      '${HOST:-0.0.0.0} must resolve to the written default (all interfaces)',
    );
  });
});
