# Summarize YT

Self-hosted YouTube-to-learning-note workstation. Paste one YouTube video URL, then the worker downloads the audio, converts it, transcribes it with the OpenRouter STT API, and summarizes the transcript with the OpenRouter chat API into a structured Markdown study note.

## Documentation map

This documentation follows [Diataxis](https://diataxis.fr/):

- **Tutorial** — [Quick start](#quick-start): get from zero to your first note.
- **How-to guides** — [How-to guides](#how-to-guides): solve a specific problem (VPN, backup, local iteration).
- **Reference** — [Reference](#reference): commands, configuration, and API facts.
- **Explanation** — [How it works](#how-it-works): concepts that clarify why the system behaves the way it does.
- **Domain language & decisions** — [GLOSSARY.md](GLOSSARY.md) and [docs/adr/](docs/adr/): canonical terms and the recorded target-architecture choices.

Contributor task reference lives in [AGENTS.md](AGENTS.md); UI rules live in [DESIGN.md](DESIGN.md). The authoritative command list is `mise tasks`, and every task documents its own flags (`mise run <task> --help`).

## Requirements

- [mise](https://mise.jdx.dev) — the DevEx entrypoint: provisions the pinned Node toolchain (`mise.toml`) and runs every project command below
- Podman 5+ and `podman-compose`
- Network access for the image build, YouTube, and OpenRouter (STT + chat)
- Host GPG secrets at these exact paths:
  - `~/.secrets/openrouter.gpg`
  - `~/.gnupg/`
- The OpenRouter account must have the **microsoft** and **meta** providers authorized (Settings → Provider Preferences), otherwise STT/summarization returns `404 No allowed providers are available`.

The API key is never stored in `.env`, the image, or a volume. `mise run up` syncs the encrypted payload into podman secrets, and the worker decrypts the key in memory per request (`gpg --batch --decrypt`). There is no agent runtime in the pipeline: both paid stages are plain HTTPS calls to OpenRouter.

## Quick start

```bash
mise run setup   # one-time: creates .env, installs pnpm deps, installs the Playwright browser, generates the Mullvad WireGuard keypair
mise run up      # builds and starts the stack (app + worker, plus the vpn sidecar when configured)
```

Open [http://localhost:8080](http://localhost:8080), paste a YouTube video URL, and submit. The UI polls the job through four stages (downloading → converting → transcribing → summarizing) and renders the Markdown note when done.

The Node toolchain (currently Node 26.13.1) is provided automatically by every `mise run` task, matching the container's `node:26-trixie-slim` image and `package.json` engines.

## How-to guides

### Summarize a video end to end

```bash
mise run pipeline "https://youtu.be/..."
```

Submits the URL to the running stack and polls until the note is ready. Accepts single video URLs only (`youtube.com` with `www.`/`m.`/`music.` subdomains, `youtu.be`); playlists are rejected (`--no-playlist`). The same video requested in another language produces a new job.

### Download reliably via the Mullvad VPN

YouTube blocks datacenter IPs. The worker can route yt-dlp through a Mullvad WireGuard tunnel via the `vpn` sidecar, which exposes a SOCKS5 proxy on port 1080. The worker reaches it by service name (`socks5h://vpn:1080`) on the compose bridge network — host networking was removed (todo.md P2), so yt-dlp no longer runs with LAN/host-loopback reachability; the sidecar also publishes the proxy on host loopback (`127.0.0.1:1080`) for host-run tooling. Only yt-dlp's traffic exits through the tunnel — the app, the rest of the worker, and the host are unaffected, and no host routes or firewall rules are touched. Bridge DNS + SOCKS are gated by `mise run test-dns` (needs podman's aardvark-dns, shipped with podman ≥ 4 + netavark).

First-time setup (needs a Mullvad account, ~€5/month):

```bash
mise run mullvad init    # interactive: generates a keypair, prints the PUBLIC key
                         # to register on mullvad.net, then asks for the tunnel
                         # address that was assigned (10.x.x.x/32)
mise run up              # starts app + worker + vpn
```

Fully automated alternative (the API assigns the address itself):

```bash
MULLVAD_ACCOUNT=<16 digits> mise run mullvad init
```

Notes:

- Private key + WireGuard config live at `~/.local/mullvad-poc/` (mode 600 — never share; only the public key goes to mullvad.net).
- YouTube blacklists exit IPs over time: run `mise run mullvad scan` to find a relay that works, then `mise run mullvad init -i <addr> -r <relay>`. A transient refusal (bot wall: YouTube demands a sign-in to confirm the caller is not a bot) is retried automatically by the download stage (3 attempts, 30 s then 2 min pauses) before the job fails with a dedicated message; if the refusal persists, rotate the relay as above.
- Without a config, the `vpn` service stays down cleanly and the stack still starts. To download directly (datacenter IP, often blocked), set `MULLVAD_ENABLED=false` in `.env`.
- `mise run doctor` reports a missing Mullvad config.
- **Reboots:** rootless bridges lose external egress if pasta starts before DHCP finishes (host default route/DNS not yet up) — downloads then fail with network timeouts until pasta is restarted. Run `mise run install-boot-guard` once per host: `podman-restart` then waits for the host network before autostarting containers. After any reboot, verify with `mise run test-dns`.
- **Upgrading from host networking (P2):** if your `.env` still sets `MULLVAD_PROXY=socks5h://127.0.0.1:1080`, change it to `socks5h://vpn:1080` — the worker no longer shares the host network namespace, so `127.0.0.1` no longer reaches the sidecar. (Host-run workers keep `127.0.0.1`.) Verify with `mise run test-dns`.

### Access the app remotely (optional)

The stack binds `127.0.0.1:8080` (loopback only — never exposed publicly). Open [http://localhost:8080](http://localhost:8080) on the host, or expose it with whatever reverse proxy / tunnel you already use. The app has **no authentication by design** — your proxy/tunnel **must** enforce it (basic auth, SSO, IP allowlist…). Without it, anyone who can reach the app can submit jobs and spend your OpenRouter budget. Mitigations that are in the app regardless: `POST /api/summarize` + `POST /api/jobs/:id/retry` are rate-limited (10/min/IP by default, `RATE_LIMIT_MAX`/`RATE_LIMIT_WINDOW_MS` in `.env`) and queue-capped (20 jobs in flight by default, `MAX_ACTIVE_JOBS`), and security headers (CSP, `X-Content-Type-Options`, `X-Frame-Options`) are set on every response.

### Back up and restore data

```bash
mise run backup            # snapshot both volumes (SQLite job DB + artifacts) to ~/.local/backups/ (keeps the last 10; set BACKUP_KEEP to change)
mise run restore <file> [--yes]   # stop the stack, restore, restart (prompts unless --yes)
```

### Iterate locally (no container)

```bash
mise run app -p 9000   # run the web app locally for UI/API iteration
mise run worker        # run the worker locally (paid stages need the stack secrets)
```

## Reference

### Commands

Everyday commands. Contributor commands (coverage, mutation, lint, security, full gate) are referenced in [AGENTS.md](AGENTS.md); `mise tasks` is authoritative.

| Command                                | What it does                                                                                                                    |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `mise run setup`                       | One-time setup: `.env` from `.env.example`, pnpm deps, Playwright browser, Mullvad keypair                                      |
| `mise run up`                          | Build + start the stack (`podman-compose up -d --build`)                                                                        |
| `mise run build`                       | Build the container image only                                                                                                  |
| `mise run status`                      | Show container status (`podman-compose ps`)                                                                                     |
| `mise run logs [service]`              | Follow logs (default: `app worker`)                                                                                             |
| `mise run down`                        | Stop the stack (keeps the jobs DB and artifacts)                                                                                |
| `mise run clean [--yes]`               | Stop and delete all data (`down -v`); prompts unless `--yes`                                                                    |
| `mise run restart [service]`           | Restart a service (default: `worker`)                                                                                           |
| `mise run test`                        | Full hermetic gate: typecheck + unit + arch + integration + e2e (no tokens; live excluded)                                      |
| `mise run test-ui`                     | UI specs only (mocked API)                                                                                                      |
| `mise run test-stack`                  | API + fake-worker specs only                                                                                                    |
| `mise run test-containers`             | Container smoke e2e: real image + fake worker via podman-compose (slow; needs podman)                                           |
| `mise run pipeline <url>`              | Submit a YouTube URL to the running stack and poll until done                                                                   |
| `mise run app [-p PORT] [--host ADDR]` | Run the web app locally (no container) for UI/API iteration (loopback by default)                                               |
| `mise run worker`                      | Run the worker locally (no container; paid stages need the stack)                                                               |
| `mise run mullvad <mode>`              | Mullvad operations: relay rotation (`scan`), config provisioning (`init`), tunnel debug (`run`/`test`/`dryrun`/`status`)        |
| `mise run backup`                      | Snapshot both volumes (SQLite job DB + artifacts) to `~/.local/backups/`                                                        |
| `mise run restore <file> [--yes]`      | Restore volumes from a backup archive (stops the stack, restores, restarts)                                                     |
| `mise run doctor`                      | Verify tools, Node version, `.env`, and GPG secrets                                                                             |
| `mise run obs <mode>`                  | DevEx telemetry stack (Collector + Tempo + Prometheus + Grafana): `up`, `down`, `status`, `logs`, `prune` (optional, on demand) |
| `mise run install-boot-guard`          | Install the boot-time host-network guard for `podman-restart` (once per host; see the Mullvad VPN notes)                        |
| `mise run metrics [--since <when>]`    | Per-task durations/failures aggregated from DevEx telemetry in Tempo (requires `mise run obs up`)                               |

Aliases: `install` (setup), `start` (up), `stop` (down), `ps` (status), `b` (build), `t` (test), `tl` (test-live), `tc` (test-containers).

Examples:

```bash
mise run pipeline "https://youtu.be/..."
mise run logs
mise run clean --yes        # reset the whole stack, no prompt
mise run app -p 9000        # local UI iteration on port 9000
```

The raw commands (`podman-compose …`, `pnpm run …`) remain available, but the task files under `.mise/tasks/` are the documented interface.

### Configuration

Runtime settings live in `.env` (created by `mise run setup`; see `.env.example`). Never put API keys there.

| Variable                  | Default                        | What it does                                                                                                                                                                            |
| ------------------------- | ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PORT`                    | `8080`                         | Port the app listens on (loopback-bound via compose)                                                                                                                                    |
| `HOST`                    | `127.0.0.1`                    | Bind address the app listens on; only `0.0.0.0` opts into all interfaces, anything else falls back to loopback (compose forces `0.0.0.0` inside the container, published loopback-only) |
| `DATA_DIR`                | `/data`                        | SQLite job database directory (shared `jobs-data` volume)                                                                                                                               |
| `ARTIFACTS_DIR`           | `/artifacts`                   | Stage artifacts directory (`artifacts` volume)                                                                                                                                          |
| `STT_MODEL`               | `microsoft/mai-transcribe-2.5` | Speech-to-text model (OpenRouter)                                                                                                                                                       |
| `STT_RETRY_MAX_ATTEMPTS`  | `3`                            | Attempts per transcription request, first try included (transient failures only: 429/5xx, and the 402 whose body says `in_flight_budget_exhausted`)                                     |
| `STT_RETRY_BASE_DELAY_MS` | `1000`                         | First retry delay; doubles per attempt (half fixed, half jitter)                                                                                                                        |
| `STT_RETRY_MAX_DELAY_MS`  | `8000`                         | Ceiling for any single backoff delay                                                                                                                                                    |
| `STT_RETRY_AFTER_MAX_MS`  | `120000`                       | Ceiling for a provider-requested wait (`Retry-After`), which overrides the backoff — worst case added to a job is (attempts − 1) × max of the two ceilings                              |
| `LLM_PROVIDER`            | `openrouter`                   | Chat provider for summarization                                                                                                                                                         |
| `LLM_MODEL`               | `meta/muse-ember-1.1`          | Summarization model (OpenRouter)                                                                                                                                                        |
| `LLM_PROVIDER_PIN`        | `google-vertex/global`         | OpenRouter provider slug the summarization request is pinned to (`provider.only`, fallbacks disabled); blank = OpenRouter default routing                                               |
| `LLM_QUANTIZATION`        | _(blank)_                      | Quantization filter applied to the pinned provider (`provider.quantizations`); blank = any quantization                                                                                 |
| `LLM_THINKING`            | `high`                         | Reasoning effort for the summarization model                                                                                                                                            |
| `WORKER_POLL_MS`          | `2000`                         | Worker polling interval between queue checks                                                                                                                                            |
| `JOB_TIMEOUT_MS`          | `1800000`                      | Whole-job timeout (30 min) before the job fails                                                                                                                                         |
| `STALE_AFTER_MS`          | `600000`                       | Heartbeat silence (10 min) after which a running job is re-queued                                                                                                                       |
| `MULLVAD_ENABLED`         | `true`                         | Route yt-dlp through the `vpn` sidecar SOCKS5 proxy                                                                                                                                     |
| `MAX_DOWNLOAD_BYTES`      | `524288000` (500 MiB)          | Per-video cap on the yt-dlp audio download (bytes via `--max-filesize` + on-disk check); longer videos are rejected before they can fill the artifacts volume                           |
| `MAX_WAV_BYTES`           | `536870912` (512 MiB)          | Per-job cap on the converted WAV (bytes, ~4 h at 16 kHz mono); beyond it the job is rejected before any whole-file read                                                                 |
| `MAX_TRANSCRIPT_BYTES`    | `1048576` (1 MiB)              | Per-job cap on the transcript read by the summarizer (bytes); beyond it the job is rejected before the transcript is loaded                                                             |
| `MULLVAD_PROXY`           | `socks5h://vpn:1080`           | SOCKS5 proxy URL used by yt-dlp when Mullvad is enabled (service name on the bridge network; host-run worker: `socks5h://127.0.0.1:1080`)                                               |
| `RATE_LIMIT_MAX`          | `10`                           | Max paid-work POSTs (`/api/summarize`, `/api/jobs/:id/retry`) per client IP per window; `429` + `Retry-After` beyond (GETs unlimited)                                                   |
| `RATE_LIMIT_WINDOW_MS`    | `60000`                        | Rate-limit fixed window in milliseconds                                                                                                                                                 |
| `MAX_ACTIVE_JOBS`         | `20`                           | Max jobs in flight (`queued` + `running`); `POST /api/summarize` and `/retry` answer `429` beyond it (deduplicated duplicates do not consume a slot)                                    |
| `JOB_RETENTION_MS`        | `7776000000` (90 days)         | Age after which terminal (`done`/`failed`) jobs are pruned by the worker (row + artifact directory, `stage.log` included); in-flight jobs are never pruned                              |
| `MAX_TERMINAL_JOBS`       | `200`                          | Max terminal jobs retained (newest first); older ones are pruned with their artifacts                                                                                                   |
| `MAX_STAGE_LOG_BYTES`     | `1048576` (1 MiB)              | Per-job cap on `stage.log`; subprocess output past the cap is no longer logged                                                                                                          |

### API

- `POST /api/summarize` with `{ "url": "https://youtu.be/...", "lang": "fr" }` — `lang` is an optional two-letter ISO 639-1 code for the note's language (default `en`; the UI pre-selects the browser locale). Responses: `201 { jobId }` for a new job, `200 { jobId, deduped: true }` when the same video + language already has a job, `400 { error }` for an invalid URL or language, `429 { error }` + `Retry-After` when rate-limited (see `RATE_LIMIT_MAX`) or when the intake queue is full (see `MAX_ACTIVE_JOBS`).
- `GET /api/jobs/:id` — `200 { jobId, status, stage, progress, title, error, lang, createdAt, updatedAt }`, `404 { error }` when unknown. `status` is `queued`, `running`, `done`, or `failed`; `stage` is one of `downloading`, `converting`, `transcribing`, `summarizing`.
- `GET /api/jobs` — history: `200 { jobs: [...], total, limit, offset, hasMore, searchState }` with done jobs only, metadata only (no Markdown body). Without `q`, jobs are newest first and `searchState` is `none`. With `q`, only notes holding every keyword (in the title or the body) match, ranked by title keyword count then newest first; each job carries `excerpts` (one passage per body keyword, matched word between `**` markers) and `searchState` is `ok`, `no-match` or `tool-words-only`. Query parameters: `limit` (default 20, integer between 1 and 50, otherwise `400`), `offset` (default 0, integer between 0 and 10000, otherwise `400`), and `q` (keyword search over title and note body: every keyword required, accents and capitals folded, small typos and word-form variants forgiven, common tool words ignored; at most 100 characters, otherwise `400`). The UI's HISTORY list under the source column browses this endpoint 10 notes at a time with a LOAD MORE button that appends the next page, and opens a note via `GET /api/jobs/:id/result`.
- `POST /api/jobs/:id/retry` — re-queue a failed job (`200` with the job in `queued` status, error/stage/progress cleared), `404 { error }` when unknown, `409 { error }` when the job is not failed. The worker resumes from the artifacts already on disk (downloaded audio, `audio.wav`, per-chunk transcripts, `transcript.txt`), so completed stages are not paid for again.
- `GET /api/jobs/:id/result` — `200 { title, markdown, wordCount }` when done, `404 { error }` when unknown, `409 { error }` while the note is not ready yet.
- `GET /api/jobs/:id/result.md` — the note as a Markdown file attachment (filename derived from the title), `404` when unknown, `409` while not ready yet.

## How it works

### Services and pipeline

One Dockerfile builds three least-privilege images, one per compose service sharing two named volumes:

- **app** — Express server on `:8080` (loopback-only): REST API + static single-page UI. Never executes pipeline tools, never calls OpenRouter.
- **worker** — poll loop (`WORKER_POLL_MS`): claims the next queued job, sends heartbeats, runs the four stages one job at a time with per-stage timeouts (downloading 10 min, converting 15 min, transcribing 25 min, summarizing 10 min), then marks the job done or failed with a per-stage error. Temporary files are cleaned after a successful job; after a failure the completed-stage artifacts are kept so the job can be retried without paying for them again (see Retry below), and the transcript and the summary are always kept.
- **vpn** — WireGuard tunnel in its own network namespace plus a SOCKS5 proxy (port 1080, reached by the worker as `vpn:1080` on the bridge network, also published on host loopback `127.0.0.1:1080`). Only yt-dlp's traffic exits through it; DNS is resolved inside the tunnel.

Pipeline per job:

`yt-dlp (bestaudio, --no-playlist) → ffmpeg (16 kHz mono PCM WAV) → OpenRouter STT API → OpenRouter chat API (study-note prompt) → rendered Markdown`

The app and worker share only the SQLite job database and the artifacts volume. Stale running jobs (no heartbeat for `STALE_AFTER_MS`, e.g. after a worker restart) return to the queue; jobs exceeding `JOB_TIMEOUT_MS` fail.

**Retry without paying twice.** When a job fails, only the failed stage's partial output is dropped; completed-stage artifacts stay in the job directory (downloaded audio, `audio.wav`, `chunks/` with one transcript sidecar per transcribed chunk, `transcript.txt`). `POST /api/jobs/:id/retry` (or the RETRY button in the UI error panel) re-queues the failed job, and the pipeline probes those artifacts at startup: a valid `transcript.txt` resumes at summarizing, a valid `audio.wav` at transcribing (already-transcribed chunks are reused, including skipping the whole-file STT attempts that previously proved too large), and downloaded audio at converting. On success the bulky intermediates are cleaned up as before; on failure they are kept for the next retry.

### Study note structure

The summarization prompt produces a study artifact proportional to the video length: a self-contained TL;DR, key learnings (each claim with the evidence behind it, tagged `[opinion]` when it is the speaker's judgement), concepts & terms (definitions only, no claims), details (only material the learnings cannot hold), and at most three actions. Each fact appears once; a section that would only restate an earlier point is omitted, and the note stays shorter than the transcript. Obvious transcription mis-hearings are silently corrected; the speaker's terminology and numbers are preserved. Out of scope for v1: playlists/channels, queue UI, accounts, rate limiting, cost tracking, offline transcription. (History of finished notes is in scope: `GET /api/jobs`.)

### Secrets and trust boundaries

- The OpenRouter key is GPG-encrypted at rest on the host (`~/.secrets/openrouter.gpg`, 0600) with a passphrase-less keyring (`~/.gnupg`, 0700). `mise run up` decrypts it on the host and syncs the plaintext into the `openrouter_key` podman secret; the worker reads `/run/secrets/openrouter_key` (tmpfs, 0440), so the plaintext key only ever lives in worker memory for one HTTPS call. It never lands in `.env`, the image, or a volume. (The former in-container GPG fallback was removed: the worker image ships no `gnupg`.)
- `app`/`worker` run as non-root `node`; only `vpn` runs as root (needs `NET_ADMIN` + `/dev/net/tun`, confined to its own network namespace). The worker additionally runs with `cap_drop: [ALL]`, `no-new-privileges`, a read-only image filesystem (only its two volumes + a `noexec` `/tmp` tmpfs are writable) and a `pids_limit`, because it parses untrusted YouTube media with yt-dlp/ffmpeg. Its child processes (yt-dlp/ffmpeg) never inherit `OPENROUTER_API_KEY`.

## Testing

The suite runs without YouTube access, OpenRouter credits, or API keys:

```bash
mise run setup   # first time only
mise run test    # typecheck + unit + arch + integration + e2e
```

The hermetic gate covers domain use cases through ports (fakes), outbound adapter boundaries (real fs/process/stubbed HTTP), architecture layers, and Playwright UI + stack specs (mocked API; fake worker against the real SQLite job store, exercising queue, polling, result, and Markdown download). Token-consuming live tests are opt-in only (`mise run test-live`, needs the OpenRouter secret). Test artifacts go to `test-results/` (gitignored).

### Container smoke tests (optional, slower)

The host-process suite never exercises the image itself — the Dockerfile, entrypoints, and compose wiring ship untested. `mise run test-containers` closes that gap: it builds the real image and runs the stack specs against it via a dedicated compose file (`e2e/compose.e2e.yaml`), which swaps the real worker for the fake one (no secrets, no yt-dlp/ffmpeg) and maps ports 4174/4175 so it can run alongside a dev stack:

```bash
mise run test-containers   # needs podman/podman-compose; builds the image on first run
```

The stack is brought up with `podman-compose up -d --build`, waited on for health, and torn down with `down -v` — including on failure. Job data lives in `e2e/.tmp/data` (gitignored) for inspection.

### DevEx telemetry (optional)

Mise natively exports an OpenTelemetry trace per `mise run` (dependency tree, cache hits, arguments) to a local Collector → Tempo → Prometheus → Grafana stack (`compose.obs.yaml`, ADR 0004 + ADR 0005). Tempo's metrics-generator remote-writes span metrics to Prometheus, so Grafana shows trends over time (p95 duration, cumulative calls and failures per task) in addition to the trace waterfall. It is on demand and separate from the prod stack:

```bash
mise run obs up        # start Collector + Tempo + Prometheus + Grafana, expose Grafana on the tailnet (:8444)
mise run metrics       # per-task durations and failures from Tempo (table or --json)
```

Grafana is on `http://127.0.0.1:3000` locally and `https://<host>.ts.net:8444` on your tailnet, behind a login (password generated into `.local/grafana-admin-password`, mounted as the `grafana_admin_password` podman secret). Traces are exported only when the OTel environment reaches the `mise` process: interactive shells with `mise activate`, and `mise x` (which the hk hooks use). A bare non-activated shell exports nothing — spans are simply lost, tasks are never slowed beyond the 1 s export timeout.
