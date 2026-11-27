// DNS regression gate for todo.md P2 (retirer `network_mode: "host"` du worker).
//
// TypeScript port of scripts/dns-regression.sh: the Python probe that ran
// inside the worker image is now a Node probe (same module, `probe` mode,
// mounted read-only into the throwaway container — Node is already in the
// worker image, python3 is not needed for this gate). The host orchestration
// (podman network/peer/phase verdicts) is `runDnsRegression` with injected
// deps, so the verdict is unit-tested without a podman daemon; the real
// network probe stays manual (`mise run test-dns`).
//
// The worker on a podman bridge network needs three things the host network
// used to give it for free:
//   1. external DNS + HTTPS (OpenRouter, direct) — via the network's embedded
//      DNS (aardvark-dns) forwarding to the host resolver;
//   2. resolving the `vpn` sidecar by service name (aardvark-dns) so yt-dlp
//      can reach the SOCKS5 proxy as `socks5h://vpn:1080`;
//   3. NOT reaching the host's own loopback (isolation: the app published on
//      127.0.0.1:8080 must be unreachable from the worker's own 127.0.0.1).
//
// On a host WITHOUT aardvark-dns, check 2 fails (ENOTFOUND) while 1 still
// works — that is exactly the breakage P2 must not ship silently. This gate
// makes it loud: it exits non-zero with the failing check named.
//
// Usage: node scripts/dns-regression.ts            (orchestration, via mise run test-dns)
//        node scripts/dns-regression.ts probe <peer> <socks>   (in-container probe)
import { spawnSync } from 'node:child_process';
import { lookup } from 'node:dns/promises';
import { accessSync, constants } from 'node:fs';
import { connect as netConnect, type Socket } from 'node:net';
import { dirname, join } from 'node:path';
import { type TLSSocket, connect as tlsConnect } from 'node:tls';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const IMAGE = 'localhost/summarize-yt_worker:latest';
export const NET = 'summarize-dns-regression';
export const PEER = 'dns-peer';
export const COMPOSE_NET = 'summarize-yt_default';
export const AARDVARK_PATH = '/usr/lib/podman/aardvark-dns';
export const PROBE_TIMEOUT_MS = 120_000;
export const PROBE_CONTAINER_PATH = '/probe/dns-regression.ts';

// --- Pure helpers ----------------------------------------------------------

/** First line of an HTTP response head (up to the first CRLF), for PASS details. */
export function firstLine(data: Buffer | string): string {
  const text = typeof data === 'string' ? data : data.toString('utf8');
  return text.split('\r\n')[0] ?? '';
}

/** Formats a passing check line, mirroring the Python probe. */
export function formatPassLine(name: string, detail?: string): string {
  return `PASS: ${name}${detail ? ` (${detail})` : ''}`;
}

/** Formats a failing check line, mirroring the Python probe. */
export function formatFailLine(name: string, error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return `FAIL: ${name}: ${message}`;
}

export interface ProbeCheck {
  name: string;
  run: () => Promise<string | undefined>;
}

/**
 * Runs checks in order, printing PASS/FAIL lines and collecting failures.
 * A failing check never stops the remaining ones (the verdict names all).
 */
export async function runChecks(checks: ProbeCheck[], print: (line: string) => void): Promise<string[]> {
  const failures: string[] = [];
  for (const check of checks) {
    try {
      const detail = await check.run();
      print(formatPassLine(check.name, detail));
    } catch (error) {
      print(formatFailLine(check.name, error));
      failures.push(check.name);
    }
  }
  return failures;
}

/** SOCKS5 domain CONNECT request: VER REP RSV ATYP LEN HOST PORT. */
export function buildSocksConnectRequest(hostname: string, port: number): Buffer {
  const hostBytes = Buffer.from(hostname, 'utf8');
  const portBytes = Buffer.alloc(2);
  portBytes.writeUInt16BE(port);
  return Buffer.concat([Buffer.from([0x05, 0x01, 0x00, 0x03, hostBytes.length]), hostBytes, portBytes]);
}

/** True when the SOCKS5 greeting reply is exactly 0x05 0x00 (no auth). */
export function isSocksGreetingOk(reply: Buffer): boolean {
  return reply.length === 2 && reply[0] === 0x05 && reply[1] === 0x00;
}

export interface SocksReply {
  atyp: number;
  /** Bytes to consume after the reply header (BND.ADDR + BND.PORT). */
  extraBytes: number;
}

function socksReplyError(reply: Buffer): Error {
  const hex = [...reply].map((byte) => byte.toString(16).padStart(2, '0')).join(' ');
  return new Error(`SOCKS CONNECT reply ${hex}`);
}

/**
 * Parses a SOCKS5 CONNECT reply. For ATYP 3 (domain) the reply must include
 * the length byte as a 5th byte, since the remaining length depends on it.
 * Throws with the Python probe's messages on refusal / unknown address type.
 */
export function parseSocksReply(reply: Buffer): SocksReply {
  if (reply.length < 4 || reply[0] !== 0x05 || reply[1] !== 0x00) throw socksReplyError(reply);
  const atyp = reply[3];
  switch (atyp) {
    case 1:
      return { atyp, extraBytes: 6 };
    case 3: {
      if (reply.length < 5) throw socksReplyError(reply);
      return { atyp, extraBytes: (reply[4] ?? 0) + 2 };
    }
    case 4:
      return { atyp, extraBytes: 18 };
    default:
      throw new Error(`unknown SOCKS address type ${atyp}`);
  }
}

// --- In-container probe (runs as `node <file> probe <peer> <socks>`) --------

export interface ProbeSocket {
  write(data: Buffer | string): void;
  readExact(n: number): Promise<Buffer>;
  readLine(maxBytes: number): Promise<string>;
  close(): void;
}

export interface ProbeNetDeps {
  lookup: (host: string) => Promise<string>;
  tcp: (host: string, port: number, timeoutMs: number) => Promise<ProbeSocket>;
  tls: (socket: ProbeSocket, servername: string) => Promise<ProbeSocket>;
}

/** The ordered probe checks for a given peer/socks pair ("" skips a check). */
export function probeChecks(peerName: string, socksHost: string, net: ProbeNetDeps): ProbeCheck[] {
  const checks: ProbeCheck[] = [
    {
      name: 'external DNS (openrouter.ai)',
      run: async () => {
        const ip = await net.lookup('openrouter.ai');
        return `openrouter.ai -> ${ip}`;
      },
    },
    {
      name: 'external HTTPS (openrouter.ai)',
      run: async () => {
        const socket = await net.tcp('openrouter.ai', 443, 10_000);
        try {
          const tls = await net.tls(socket, 'openrouter.ai');
          tls.write('GET /api/v1/models HTTP/1.1\r\nHost: openrouter.ai\r\nConnection: close\r\n\r\n');
          return firstLine(await tls.readLine(2048));
        } finally {
          socket.close();
        }
      },
    },
  ];
  if (peerName !== '') {
    checks.push({
      name: `peer DNS (${peerName})`,
      run: async () => {
        const ip = await net.lookup(peerName);
        return `${peerName} -> ${ip}`;
      },
    });
  }
  checks.push({
    name: 'isolation (host loopback refused)',
    run: async () => {
      let socket: ProbeSocket;
      try {
        socket = await net.tcp('127.0.0.1', 8080, 4000);
      } catch (error) {
        if ((error as { code?: string }).code === 'ECONNREFUSED') {
          return '127.0.0.1:8080 refused from container loopback';
        }
        throw error;
      }
      socket.close();
      throw new Error('127.0.0.1:8080 reachable — host loopback not isolated');
    },
  });
  if (socksHost !== '') {
    checks.push({
      name: `SOCKS via ${socksHost}:1080 (youtube)`,
      run: async () => {
        const socket = await net.tcp(socksHost, 1080, 10_000);
        try {
          socket.write(Buffer.from([0x05, 0x01, 0x00]));
          const greeting = await socket.readExact(2);
          if (!isSocksGreetingOk(greeting)) throw new Error('SOCKS greeting refused');
          socket.write(buildSocksConnectRequest('www.youtube.com', 443));
          const header = await socket.readExact(4);
          // ATYP 3 carries a length byte right after the 4-byte header.
          const reply =
            header[3] === 3
              ? parseSocksReply(Buffer.concat([header, await socket.readExact(1)]))
              : parseSocksReply(header);
          await socket.readExact(reply.extraBytes);
          const tls = await net.tls(socket, 'www.youtube.com');
          tls.write('GET / HTTP/1.1\r\nHost: www.youtube.com\r\nConnection: close\r\n\r\n');
          return firstLine(await tls.readLine(2048));
        } finally {
          socket.close();
        }
      },
    });
  }
  return checks;
}

/** Runs the probe checks and returns the failing check names. */
export async function runProbeChecks(
  peerName: string,
  socksHost: string,
  net: ProbeNetDeps,
  print: (line: string) => void,
): Promise<string[]> {
  return runChecks(probeChecks(peerName, socksHost, net), print);
}

// --- Real socket plumbing for the in-container probe -------------------------

const READ_TIMEOUT_MS = 15_000;

interface PendingRead {
  kind: 'exact' | 'line';
  n: number;
  maxBytes: number;
  resolve: (value: Buffer) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/** Buffered reader over a raw socket: exact-length and line reads, leftover kept. */
class SocketReader implements ProbeSocket {
  private buffer: Buffer = Buffer.alloc(0);
  private pending: PendingRead[] = [];
  private failed: Error | null = null;
  private closed = false;

  private socket: Socket | TLSSocket;

  constructor(socket: Socket | TLSSocket) {
    this.socket = socket;
    socket.on('data', (chunk: Buffer) => {
      this.buffer = Buffer.concat([this.buffer, chunk]);
      this.drain();
    });
    socket.on('error', (error: Error) => {
      this.failed = error;
      this.drain();
    });
    socket.on('close', () => {
      this.closed = true;
      this.drain();
    });
  }

  write(data: Buffer | string): void {
    this.socket.write(data);
  }

  close(): void {
    this.socket.destroy();
  }

  readExact(n: number): Promise<Buffer> {
    return this.enqueue({ kind: 'exact', n, maxBytes: 0 });
  }

  async readLine(maxBytes: number): Promise<string> {
    const raw = await this.enqueue({ kind: 'line', n: 0, maxBytes });
    return raw.toString('utf8');
  }

  private enqueue(partial: Omit<PendingRead, 'resolve' | 'reject' | 'timer'>): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const entry: PendingRead = {
        ...partial,
        resolve,
        reject,
        timer: setTimeout(() => {
          this.pending = this.pending.filter((candidate) => candidate !== entry);
          reject(new Error('timed out waiting for socket data'));
        }, READ_TIMEOUT_MS),
      };
      this.pending.push(entry);
      this.drain();
    });
  }

  private drain(): void {
    while (this.pending.length > 0) {
      const entry = this.pending[0];
      if (entry === undefined) break;
      if (this.failed !== null) {
        this.pending.shift();
        clearTimeout(entry.timer);
        entry.reject(this.failed);
        continue;
      }
      if (entry.kind === 'exact') {
        if (this.buffer.length >= entry.n) {
          const chunk = Buffer.from(this.buffer.subarray(0, entry.n));
          this.buffer = this.buffer.subarray(entry.n);
          this.pending.shift();
          clearTimeout(entry.timer);
          entry.resolve(chunk);
          continue;
        }
      } else {
        const end = this.buffer.indexOf('\r\n');
        if (end !== -1 && end <= entry.maxBytes) {
          const chunk = Buffer.from(this.buffer.subarray(0, end + 2));
          this.buffer = this.buffer.subarray(end + 2);
          this.pending.shift();
          clearTimeout(entry.timer);
          entry.resolve(chunk);
          continue;
        }
        if (end === -1 && this.buffer.length > entry.maxBytes) {
          this.pending.shift();
          clearTimeout(entry.timer);
          entry.reject(new Error(`HTTP response line over ${entry.maxBytes} bytes`));
          continue;
        }
      }
      if (this.closed) {
        this.pending.shift();
        clearTimeout(entry.timer);
        entry.reject(new Error('socket closed before enough data arrived'));
        continue;
      }
      break;
    }
  }
}

/** Real socket-backed deps for the in-container probe. */
export function defaultProbeNet(): ProbeNetDeps {
  const rawSockets = new WeakMap<ProbeSocket, Socket | TLSSocket>();
  return {
    lookup: async (host: string) => (await lookup(host)).address,
    tcp: (host, port, timeoutMs) =>
      new Promise((resolve, reject) => {
        const socket = netConnect({ host, port, timeout: timeoutMs });
        socket.once('connect', () => {
          const wrapped = new SocketReader(socket);
          rawSockets.set(wrapped, socket);
          resolve(wrapped);
        });
        socket.once('error', reject);
      }),
    tls: (socket, servername) =>
      new Promise((resolve, reject) => {
        const raw = rawSockets.get(socket);
        if (raw === undefined) {
          reject(new Error('tls: unknown socket'));
          return;
        }
        const tlsSocket = tlsConnect({ socket: raw as Socket, servername });
        tlsSocket.once('secureConnect', () => {
          const wrapped = new SocketReader(tlsSocket);
          rawSockets.set(wrapped, tlsSocket);
          resolve(wrapped);
        });
        tlsSocket.once('error', reject);
      }),
  };
}

// --- Host orchestration (phase verdicts) ------------------------------------

export interface DnsDeps {
  imageExists: () => boolean;
  aardvarkPresent: () => boolean;
  networkBackend: () => string;
  createNetwork: () => void;
  startPeer: () => number;
  probe: (network: string, peerName: string, socksHost: string) => number;
  composeVpnRunning: () => boolean;
  cleanup: () => void;
  print: (line: string) => void;
  printErr: (line: string) => void;
}

/** Podman argv for the in-container probe (this file mounted read-only). */
export function buildProbeArgs(network: string, peerName: string, socksHost: string, probeFile: string): string[] {
  return [
    'run',
    '--rm',
    '-i',
    '--network',
    network,
    '--entrypoint',
    '',
    '-v',
    `${probeFile}:${PROBE_CONTAINER_PATH}:ro`,
    IMAGE,
    'node',
    PROBE_CONTAINER_PATH,
    'probe',
    peerName,
    socksHost,
  ];
}

/** Podman argv for the throwaway peer container. */
export function buildPeerArgs(): string[] {
  return ['run', '-d', '--name', PEER, '--network', NET, '--entrypoint', '', IMAGE, 'sleep', '300'];
}

/**
 * Runs Phase B (isolated network) and Phase C (running stack, when the real
 * `vpn` container is up). Returns 2 when the worker image is missing, 1
 * when a phase failed, 0 when every executed check passed.
 */
export function runDnsRegression(deps: DnsDeps): number {
  if (!deps.imageExists()) {
    deps.printErr(`FAIL: worker image ${IMAGE} missing — run: mise run build`);
    return 2;
  }
  // aardvark-dns is what resolves container names on a bridge network. Report
  // it up front: without it, the peer-name check below is expected to fail.
  if (deps.aardvarkPresent()) {
    deps.print(`aardvark-dns: present (${deps.networkBackend()} backend)`);
  } else {
    deps.printErr(`WARN: aardvark-dns not found at ${AARDVARK_PATH} —`);
    deps.printErr('WARN: container-name resolution (checks 2/3) is expected to FAIL on this host.');
    deps.printErr('WARN: install aardvark-dns (ships with podman >= 4 + netavark) before dropping host networking.');
  }
  let failures = 0;
  try {
    deps.print('');
    deps.print('== Phase B: isolated bridge network ==');
    deps.createNetwork();
    const peerStatus = deps.startPeer();
    if (peerStatus !== 0) return peerStatus;
    if (deps.probe(NET, PEER, '') === 0) {
      deps.print('Phase B: all checks passed');
    } else {
      deps.printErr('Phase B: FAILED (see FAIL lines above)');
      failures += 1;
    }
    deps.print('');
    if (deps.composeVpnRunning()) {
      deps.print('== Phase C: running stack (compose network, real vpn SOCKS) ==');
      if (deps.probe(COMPOSE_NET, 'vpn', 'vpn') === 0) {
        deps.print('Phase C: all checks passed');
      } else {
        deps.printErr('Phase C: FAILED (see FAIL lines above)');
        failures += 1;
      }
    } else {
      deps.print('Phase C: skipped (summarize-yt_vpn_1 not running — start the stack for the SOCKS check)');
    }
    deps.print('');
    if (failures === 0) {
      deps.print('DNS regression: PASS — bridge DNS, peer resolution and isolation all hold');
      return 0;
    }
    deps.printErr(`DNS regression: FAIL (${failures} phase(s) failing) — do not drop network_mode: host until fixed`);
    return 1;
  } finally {
    deps.cleanup();
  }
}

/** Real podman-backed deps for the host orchestration. */
export function createDefaultDeps(probeFile: string): DnsDeps {
  const runCapture = (args: string[]): { status: number | null; stdout: string } => {
    const result = spawnSync('podman', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    return { status: result.status, stdout: result.stdout ?? '' };
  };
  const runIgnore = (args: string[]): void => {
    spawnSync('podman', args, { stdio: 'ignore' });
  };
  return {
    imageExists: () => runCapture(['image', 'exists', IMAGE]).status === 0,
    aardvarkPresent: () => {
      try {
        accessSync(AARDVARK_PATH, constants.X_OK);
        return true;
      } catch {
        return false;
      }
    },
    networkBackend: () => {
      const result = runCapture(['info', '--format', '{{.Host.NetworkBackend}}']);
      const backend = result.stdout.trim();
      return result.status === 0 && backend !== '' ? backend : 'unknown';
    },
    createNetwork: () => runIgnore(['network', 'create', NET]),
    startPeer: () => {
      const result = spawnSync('podman', buildPeerArgs(), { stdio: ['ignore', 'ignore', 'inherit'] });
      return result.status ?? 1;
    },
    probe: (network, peerName, socksHost) => {
      const result = spawnSync('podman', buildProbeArgs(network, peerName, socksHost, probeFile), {
        stdio: 'inherit',
        timeout: PROBE_TIMEOUT_MS,
      });
      return result.status ?? 1;
    },
    composeVpnRunning: () =>
      runCapture(['ps', '--format', '{{.Names}}'])
        .stdout.split('\n')
        .some((name) => name === 'summarize-yt_vpn_1'),
    cleanup: () => {
      runIgnore(['rm', '-f', PEER]);
      runIgnore(['network', 'rm', NET]);
    },
    print: (line) => console.log(line),
    printErr: (line) => console.error(line),
  };
}

// --- Entry point -------------------------------------------------------------

const isMain = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  if (process.argv[2] === 'probe') {
    const failures = await runProbeChecks(process.argv[3] ?? '', process.argv[4] ?? '', defaultProbeNet(), (line) =>
      console.log(line),
    );
    process.exit(failures.length === 0 ? 0 : 1);
  }
  const root = dirname(dirname(fileURLToPath(import.meta.url)));
  process.exit(runDnsRegression(createDefaultDeps(join(root, 'scripts', 'dns-regression.ts'))));
}
