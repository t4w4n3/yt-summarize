import fs from 'node:fs';
import path from 'node:path';
import type { RuntimeConfig } from '../../../application/config.ts';
import { loadConfig } from '../../../shared/config.ts';
import type { StageContext } from './process.ts';
import { runProcess, StageError } from './process.ts';

export interface DownloadResult {
  audioPath: string;
  title: string;
}

export async function download(
  job: { url: string },
  context: StageContext,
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
  await runProcess('yt-dlp', args, {
    stage: 'downloading',
    timeoutMs: context.timeoutMs,
    logPath: context.logPath,
    logMaxBytes: cfg.maxStageLogBytes,
    onHeartbeat: context.onHeartbeat,
    signal: context.signal,
  });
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
