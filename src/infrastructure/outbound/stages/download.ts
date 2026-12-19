import fs from 'node:fs';
import path from 'node:path';
import type { RuntimeConfig } from '../../../application/config.ts';
import { BOT_WALL_RETRY_DELAYS_MS, isBotWall } from '../../../domain/youtube/bot-wall.ts';
import { loadConfig } from '../../../shared/config.ts';
import type { StageContext } from './process.ts';
import { runProcess, StageError } from './process.ts';

export interface DownloadResult {
  audioPath: string;
  title: string;
}

/** Injectable wait between bot-wall retries — aborts when the signal does. */
export type DownloadSleepFn = (ms: number, signal?: AbortSignal) => Promise<void>;

/** StageContext plus the injectable pause used by bot-wall retries (tests). */
export interface DownloadContext extends StageContext {
  sleep?: DownloadSleepFn;
}

/** Waits between retries; rejects with an AbortError if the job is cancelled. */
function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('The operation was aborted.', 'AbortError'));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('The operation was aborted.', 'AbortError'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function appendLog(logPath: string | undefined, line: string): void {
  if (!logPath) return;
  try {
    fs.appendFileSync(logPath, `${line}\n`, 'utf8');
  } catch {}
}

export async function download(
  job: { url: string },
  context: DownloadContext,
  runtimeConfig?: RuntimeConfig,
): Promise<DownloadResult> {
  const cfg = runtimeConfig ?? loadConfig(process.env);
  const output = path.join(context.jobDir, 'audio.%(ext)s');
  const titlePath = path.join(context.jobDir, '.title');
  const args = [
    // --print implique --simulate (aucun téléchargement) dans yt-dlp ≥2025 —
    // on écrit donc le titre dans un fichier via --print-to-file.
    '--no-playlist',
    '--no-warnings',
    '--no-update',
    '--print-to-file',
    '%(title)s',
    titlePath,
    '-f',
    'bestaudio/best',
    // Abort as soon as yt-dlp knows the file is over the cap (fail fast,
    // before the full download fills the artifacts volume). The on-disk
    // check below is the backstop: yt-dlp's filesize is occasionally
    // unknown until the download finishes.
    '--max-filesize',
    String(cfg.maxDownloadBytes),
    '-o',
    output,
  ];
  // Mullvad sidecar (service `vpn` du compose): yt-dlp passe par le proxy
  // SOCKS5 du sidecar → tunnel Mullvad. Seul ce trafic sort par le VPN.
  // socks5h = résolution DNS par le proxy (DNS aussi via le tunnel).
  // Les réglages passent par shared/config, seul à savoir lire l'expression
  // ${VAR:-défaut} que podman-compose laisse brute quand la variable manque.
  const mullvad = { enabled: cfg.mullvadEnabled, proxy: cfg.mullvadProxy };
  if (mullvad.enabled) {
    args.push('--proxy', mullvad.proxy);
  }
  args.push(job.url);
  // Bounded bot-wall retry: a refusal driven by exit-IP reputation is
  // transient by nature (same video, same IP can pass minutes later), so
  // replay yt-dlp after the domain schedule pauses. Only bot-wall errors
  // retry — private/too-large/network failures surface at once. The
  // classifier is re-evaluated per attempt: a later non-bot-wall error
  // stops the loop and propagates as-is. Attempts = delays + 1 (one
  // source in domain/youtube/bot-wall.ts); each attempt keeps its own
  // runProcess timeout, pauses are abortable via the job signal.
  const sleep = context.sleep ?? defaultSleep;
  const maxAttempts = BOT_WALL_RETRY_DELAYS_MS.length + 1;
  for (let attempt = 1; ; attempt += 1) {
    try {
      await runProcess('yt-dlp', args, {
        stage: 'downloading',
        timeoutMs: context.timeoutMs,
        logPath: context.logPath,
        logMaxBytes: cfg.maxStageLogBytes,
        onHeartbeat: context.onHeartbeat,
        signal: context.signal,
      });
      break;
    } catch (error) {
      const retryDelayMs =
        error instanceof StageError &&
        error.stage === 'downloading' &&
        isBotWall(`${error.message} ${error.details ?? ''}`) &&
        attempt < maxAttempts
          ? BOT_WALL_RETRY_DELAYS_MS[attempt - 1]
          : undefined;
      if (retryDelayMs === undefined) throw error;
      appendLog(context.logPath, `bot wall, retry ${attempt}/${maxAttempts - 1} in ${retryDelayMs}ms`);
      try {
        await sleep(retryDelayMs, context.signal);
      } catch (sleepError) {
        const aborted = context.signal?.aborted || (sleepError instanceof Error && sleepError.name === 'AbortError');
        if (aborted) throw new StageError('downloading was cancelled.', 'downloading');
        throw sleepError;
      }
    }
  }
  const audioFile = fs.readdirSync(context.jobDir).find((name) => name.startsWith('audio.') && name !== 'audio.wav');
  if (!audioFile) throw new StageError('YouTube audio was not downloaded.', 'downloading');
  const audioPath = path.join(context.jobDir, audioFile);
  if (fs.statSync(audioPath).size > cfg.maxDownloadBytes) {
    const maxMb = Math.round(cfg.maxDownloadBytes / (1024 * 1024));
    try {
      fs.rmSync(audioPath, { force: true });
    } catch {}
    throw new StageError(
      `Video audio is too large: it exceeds the maximum download size of ${maxMb} MB.`,
      'downloading',
    );
  }
  let title = 'Untitled YouTube video';
  try {
    title = fs.readFileSync(titlePath, 'utf8').trim().split(/\r?\n/).at(-1) || title;
  } catch {}
  return { audioPath, title: title.slice(0, 500) };
}
