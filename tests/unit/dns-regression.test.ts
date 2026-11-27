/**
 * Unit tests — scripts/dns-regression.ts (DNS regression gate, phase 5).
 *
 * Category: unit — pure helpers, the probe check runner with a fake socket
 * layer, and the host orchestration (runDnsRegression) with stubbed podman
 * deps. The real network probe stays manual (`mise run test-dns`).
 *
 * Why these exist: the gate's verdict must name exactly the checks that
 * failed and exit 0/1/2 accordingly. A wrong SOCKS packet, a swallowed
 * phase, or a skipped cleanup would let a broken bridge DNS ship silently.
 *
 * Run: pnpm run test:unit
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildPeerArgs,
  buildProbeArgs,
  buildSocksConnectRequest,
  COMPOSE_NET,
  type DnsDeps,
  firstLine,
  formatFailLine,
  formatPassLine,
  IMAGE,
  isSocksGreetingOk,
  NET,
  PEER,
  PROBE_CONTAINER_PATH,
  type ProbeNetDeps,
  type ProbeSocket,
  parseSocksReply,
  probeChecks,
  runChecks,
  runDnsRegression,
  runProbeChecks,
} from '../../scripts/dns-regression.ts';

// --- Fake probe socket: scripted inbound bytes, recorded outbound writes ----

class FakeSocket implements ProbeSocket {
  private buffer: Buffer;
  writes: Buffer[] = [];

  constructor(inbound: Buffer = Buffer.alloc(0)) {
    this.buffer = inbound;
  }

  write(data: Buffer | string): void {
    this.writes.push(Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8'));
  }

  async readExact(n: number): Promise<Buffer> {
    if (this.buffer.length < n) throw new Error(`EOF after ${this.buffer.length} bytes (wanted ${n})`);
    const chunk = this.buffer.subarray(0, n);
    this.buffer = this.buffer.subarray(n);
    return Buffer.from(chunk);
  }

  async readLine(maxBytes: number): Promise<string> {
    const end = this.buffer.indexOf('\r\n');
    if (end === -1 || end > maxBytes) throw new Error('no HTTP response line');
    const line = this.buffer.subarray(0, end + 2).toString('utf8');
    this.buffer = this.buffer.subarray(end + 2);
    return line;
  }

  close(): void {}

  written(): Buffer {
    return Buffer.concat(this.writes);
  }
}

interface FakeNetBehaviour {
  lookup?: (host: string) => Promise<string>;
  tcp?: (host: string, port: number) => Promise<FakeSocket>;
  tlsLine?: string;
}

function fakeNet(behaviour: FakeNetBehaviour): { net: ProbeNetDeps; tcpCalls: Array<[string, number]> } {
  const tcpCalls: Array<[string, number]> = [];
  const net: ProbeNetDeps = {
    lookup: behaviour.lookup ?? (async (host: string) => `10.0.0.1:${host}`),
    tcp: async (host: string, port: number) => {
      tcpCalls.push([host, port]);
      if (behaviour.tcp === undefined) throw new Error(`unexpected tcp ${host}:${port}`);
      return behaviour.tcp(host, port);
    },
    tls: async () => new FakeSocket(Buffer.from(`${behaviour.tlsLine ?? 'HTTP/1.1 200 OK'}\r\n`, 'utf8')),
  };
  return { net, tcpCalls };
}

function socksSocket(greetingReply: Buffer, connectReply: Buffer): FakeSocket {
  return new FakeSocket(Buffer.concat([greetingReply, connectReply]));
}

describe('dns-regression — firstLine / line formatting', () => {
  it('firstLine returns the status line up to the first CRLF', () => {
    assert.equal(firstLine(Buffer.from('HTTP/1.1 200 OK\r\nContent-Type: text/html\r\n')), 'HTTP/1.1 200 OK');
    assert.equal(firstLine('HTTP/1.1 404 Not Found\r\n\r\n'), 'HTTP/1.1 404 Not Found');
    assert.equal(firstLine(Buffer.from('no-crlf')), 'no-crlf');
  });

  it('formatPassLine appends the detail in parentheses only when present', () => {
    assert.equal(formatPassLine('external DNS (openrouter.ai)'), 'PASS: external DNS (openrouter.ai)');
    assert.equal(
      formatPassLine('external DNS (openrouter.ai)', 'openrouter.ai -> 1.2.3.4'),
      'PASS: external DNS (openrouter.ai) (openrouter.ai -> 1.2.3.4)',
    );
  });

  it('formatFailLine names the check and the error message', () => {
    assert.equal(
      formatFailLine('peer DNS (vpn)', new Error('getaddrinfo ENOTFOUND vpn')),
      'FAIL: peer DNS (vpn): getaddrinfo ENOTFOUND vpn',
    );
    assert.equal(
      formatFailLine('isolation (host loopback refused)', 'boom'),
      'FAIL: isolation (host loopback refused): boom',
    );
  });
});

describe('dns-regression — runChecks', () => {
  it('runs every check in order and collects only the failing names', async () => {
    const lines: string[] = [];
    const order: string[] = [];
    const failures = await runChecks(
      [
        {
          name: 'first',
          run: async () => {
            order.push('first');
            return 'detail-1';
          },
        },
        {
          name: 'second',
          run: async () => {
            order.push('second');
            throw new Error('nope');
          },
        },
        {
          name: 'third',
          run: async () => {
            order.push('third');
            return undefined;
          },
        },
      ],
      (line) => lines.push(line),
    );
    assert.deepEqual(order, ['first', 'second', 'third'], 'a failing check must not stop the remaining ones');
    assert.deepEqual(failures, ['second'], 'only the failing check name must be collected');
    assert.deepEqual(lines, ['PASS: first (detail-1)', 'FAIL: second: nope', 'PASS: third']);
  });

  it('returns an empty list when every check passes', async () => {
    const failures = await runChecks([{ name: 'ok', run: async () => 'fine' }], () => {});
    assert.deepEqual(failures, []);
  });
});

describe('dns-regression — SOCKS5 packets', () => {
  it('buildSocksConnectRequest builds VER REP RSV ATYP LEN HOST PORT', () => {
    const packet = buildSocksConnectRequest('www.youtube.com', 443);
    const expected = Buffer.concat([
      Buffer.from([0x05, 0x01, 0x00, 0x03, 15]),
      Buffer.from('www.youtube.com', 'utf8'),
      Buffer.from([0x01, 0xbb]),
    ]);
    assert.deepEqual(packet, expected, 'CONNECT packet must be exactly 05 01 00 03 <len> host 01 bb');
  });

  it('isSocksGreetingOk accepts only 05 00', () => {
    assert.equal(isSocksGreetingOk(Buffer.from([0x05, 0x00])), true);
    assert.equal(isSocksGreetingOk(Buffer.from([0x05, 0x01])), false);
    assert.equal(isSocksGreetingOk(Buffer.from([0x04, 0x00])), false);
    assert.equal(isSocksGreetingOk(Buffer.from([0x05])), false);
  });

  it('parseSocksReply consumes BND.ADDR+BND.PORT for each address type', () => {
    assert.deepEqual(parseSocksReply(Buffer.from([0x05, 0x00, 0x00, 0x01])), { atyp: 1, extraBytes: 6 });
    assert.deepEqual(parseSocksReply(Buffer.from([0x05, 0x00, 0x00, 0x03, 4])), { atyp: 3, extraBytes: 6 });
    assert.deepEqual(parseSocksReply(Buffer.from([0x05, 0x00, 0x00, 0x04])), { atyp: 4, extraBytes: 18 });
  });

  it('parseSocksReply throws the Python messages on refusal and unknown atyp', () => {
    assert.throws(() => parseSocksReply(Buffer.from([0x05, 0x01, 0x00, 0x01])), /SOCKS CONNECT reply/);
    assert.throws(() => parseSocksReply(Buffer.from([0x04, 0x00, 0x00, 0x01])), /SOCKS CONNECT reply/);
    assert.throws(() => parseSocksReply(Buffer.from([0x05, 0x00, 0x00, 0x09])), /unknown SOCKS address type 9/);
    assert.throws(() => parseSocksReply(Buffer.from([0x05, 0x00, 0x00])), /SOCKS CONNECT reply/);
  });
});

describe('dns-regression — probeChecks composition', () => {
  it('always checks external DNS/HTTPS + isolation, peer/socks only when given', () => {
    const { net } = fakeNet({});
    assert.deepEqual(
      probeChecks('', '', net).map((check) => check.name),
      ['external DNS (openrouter.ai)', 'external HTTPS (openrouter.ai)', 'isolation (host loopback refused)'],
    );
    assert.deepEqual(
      probeChecks('vpn', 'vpn', net).map((check) => check.name),
      [
        'external DNS (openrouter.ai)',
        'external HTTPS (openrouter.ai)',
        'peer DNS (vpn)',
        'isolation (host loopback refused)',
        'SOCKS via vpn:1080 (youtube)',
      ],
    );
  });
});

describe('dns-regression — runProbeChecks (fake sockets)', () => {
  const refused = (): Promise<FakeSocket> =>
    Promise.reject(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }));

  function healthyNet(overrides: FakeNetBehaviour = {}): { net: ProbeNetDeps; tcpCalls: Array<[string, number]> } {
    return fakeNet({
      lookup: async () => '203.0.113.10',
      tcp: async (host: string, port: number) => {
        if (host === '127.0.0.1') return refused();
        if (host === 'openrouter.ai') return new FakeSocket();
        if (host === 'vpn' && port === 1080) {
          return socksSocket(
            Buffer.from([0x05, 0x00]),
            Buffer.from([0x05, 0x00, 0x00, 0x03, 4, 0x6c, 0x6f, 0x63, 0x61, 0x6c, 0x01, 0xbb]),
          );
        }
        throw new Error(`unexpected tcp ${host}:${port}`);
      },
      ...overrides,
    });
  }

  it('passes every check and reports the real details', async () => {
    const { net, tcpCalls } = healthyNet();
    const lines: string[] = [];
    const failures = await runProbeChecks('vpn', 'vpn', net, (line) => lines.push(line));
    assert.deepEqual(failures, [], 'all checks must pass against the fake healthy network');
    assert.ok(
      lines.includes('PASS: external DNS (openrouter.ai) (openrouter.ai -> 203.0.113.10)'),
      `DNS detail missing: ${lines.join(' | ')}`,
    );
    assert.ok(
      lines.includes('PASS: external HTTPS (openrouter.ai) (HTTP/1.1 200 OK)'),
      `HTTPS detail missing: ${lines.join(' | ')}`,
    );
    assert.ok(
      lines.includes('PASS: peer DNS (vpn) (vpn -> 203.0.113.10)'),
      `peer detail missing: ${lines.join(' | ')}`,
    );
    assert.ok(
      lines.includes('PASS: isolation (host loopback refused) (127.0.0.1:8080 refused from container loopback)'),
      `isolation detail missing: ${lines.join(' | ')}`,
    );
    assert.ok(
      lines.includes('PASS: SOCKS via vpn:1080 (youtube) (HTTP/1.1 200 OK)'),
      `SOCKS detail missing: ${lines.join(' | ')}`,
    );
    assert.ok(
      tcpCalls.some(([host, port]) => host === '127.0.0.1' && port === 8080),
      'isolation must probe 127.0.0.1:8080',
    );
  });

  it('fails isolation when 127.0.0.1:8080 is reachable', async () => {
    const { net } = healthyNet({
      tcp: async (host: string, port: number) => {
        if (host === '127.0.0.1') return new FakeSocket();
        if (host === 'openrouter.ai') return new FakeSocket();
        throw new Error(`unexpected tcp ${host}:${port}`);
      },
    });
    const lines: string[] = [];
    const failures = await runProbeChecks('', '', net, (line) => lines.push(line));
    assert.deepEqual(failures, ['isolation (host loopback refused)']);
    assert.ok(
      lines.includes('FAIL: isolation (host loopback refused): 127.0.0.1:8080 reachable — host loopback not isolated'),
      `isolation FAIL line missing: ${lines.join(' | ')}`,
    );
  });

  it('fails a check without stopping the others (external DNS down)', async () => {
    const { net } = healthyNet({
      lookup: async () => {
        throw new Error('getaddrinfo ENOTFOUND openrouter.ai');
      },
    });
    const lines: string[] = [];
    const failures = await runProbeChecks('', '', net, (line) => lines.push(line));
    assert.deepEqual(failures, ['external DNS (openrouter.ai)']);
    assert.ok(lines.includes('PASS: external HTTPS (openrouter.ai) (HTTP/1.1 200 OK)'), 'HTTPS must still be checked');
    assert.ok(
      lines.includes('PASS: isolation (host loopback refused) (127.0.0.1:8080 refused from container loopback)'),
      'isolation must still be checked',
    );
  });

  it('fails SOCKS when the greeting is refused, with the Python message', async () => {
    const { net } = healthyNet({
      tcp: async (host: string, port: number) => {
        if (host === '127.0.0.1') return refused();
        if (host === 'openrouter.ai') return new FakeSocket();
        if (host === 'vpn') return socksSocket(Buffer.from([0x05, 0x01]), Buffer.alloc(0));
        throw new Error(`unexpected tcp ${host}:${port}`);
      },
    });
    const lines: string[] = [];
    const failures = await runProbeChecks('vpn', 'vpn', net, (line) => lines.push(line));
    assert.deepEqual(failures, ['SOCKS via vpn:1080 (youtube)']);
    assert.ok(
      lines.includes('FAIL: SOCKS via vpn:1080 (youtube): SOCKS greeting refused'),
      `SOCKS FAIL line missing: ${lines.join(' | ')}`,
    );
  });

  it('sends the exact greeting then CONNECT request through the SOCKS socket', async () => {
    let socks: FakeSocket | undefined;
    const { net } = healthyNet({
      tcp: async (host: string, port: number) => {
        if (host === '127.0.0.1') return refused();
        if (host === 'openrouter.ai') return new FakeSocket();
        if (host === 'vpn') {
          socks = socksSocket(Buffer.from([0x05, 0x00]), Buffer.from([0x05, 0x00, 0x00, 0x01, 1, 2, 3, 4, 0x01, 0xbb]));
          return socks;
        }
        throw new Error(`unexpected tcp ${host}:${port}`);
      },
    });
    await runProbeChecks('vpn', 'vpn', net, () => {});
    assert.ok(socks !== undefined, 'the SOCKS socket must have been opened');
    const expected = Buffer.concat([Buffer.from([0x05, 0x01, 0x00]), buildSocksConnectRequest('www.youtube.com', 443)]);
    assert.deepEqual(socks.written(), expected, 'SOCKS writes must be greeting 05 01 00 then the CONNECT request');
  });
});

describe('dns-regression — podman argv builders', () => {
  it('buildProbeArgs runs this file mounted read-only with node, in probe mode', () => {
    assert.deepEqual(buildProbeArgs(NET, PEER, '', '/host/scripts/dns-regression.ts'), [
      'run',
      '--rm',
      '-i',
      '--network',
      NET,
      '--entrypoint',
      '',
      '-v',
      `/host/scripts/dns-regression.ts:${PROBE_CONTAINER_PATH}:ro`,
      IMAGE,
      'node',
      PROBE_CONTAINER_PATH,
      'probe',
      PEER,
      '',
    ]);
  });

  it('buildPeerArgs starts the throwaway peer with sleep 300', () => {
    assert.deepEqual(buildPeerArgs(), [
      'run',
      '-d',
      '--name',
      PEER,
      '--network',
      NET,
      '--entrypoint',
      '',
      IMAGE,
      'sleep',
      '300',
    ]);
  });
});

// --- Orchestration with stubbed podman deps --------------------------------

function stubDeps(overrides: Partial<DnsDeps> = {}): { deps: DnsDeps; out: string[]; err: string[]; calls: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  const calls: string[] = [];
  const deps: DnsDeps = {
    imageExists: () => true,
    aardvarkPresent: () => true,
    networkBackend: () => 'netavark',
    createNetwork: () => {
      calls.push('network-create');
    },
    startPeer: () => {
      calls.push('peer-start');
      return 0;
    },
    probe: () => {
      calls.push('probe');
      return 0;
    },
    composeVpnRunning: () => false,
    cleanup: () => {
      calls.push('cleanup');
    },
    print: (line) => {
      out.push(line);
    },
    printErr: (line) => {
      err.push(line);
    },
    ...overrides,
  };
  return { deps, out, err, calls };
}

describe('dns-regression — runDnsRegression verdict', () => {
  it('exits 2 with the build hint when the worker image is missing', () => {
    const { deps, err, calls } = stubDeps({ imageExists: () => false });
    assert.equal(runDnsRegression(deps), 2, 'missing image must exit 2');
    assert.ok(err.includes(`FAIL: worker image ${IMAGE} missing — run: mise run build`), `stderr: ${err.join(' | ')}`);
    assert.deepEqual(calls, [], 'no podman network may be touched when the image is missing');
  });

  it('reports aardvark-dns present with its backend', () => {
    const { deps, out } = stubDeps();
    runDnsRegression(deps);
    assert.ok(out.includes('aardvark-dns: present (netavark backend)'), `stdout: ${out.join(' | ')}`);
  });

  it('warns loudly (stderr) when aardvark-dns is absent', () => {
    const { deps, err } = stubDeps({ aardvarkPresent: () => false });
    runDnsRegression(deps);
    assert.ok(
      err.some((line) => line.includes('aardvark-dns not found')),
      `stderr: ${err.join(' | ')}`,
    );
    assert.ok(
      err.some((line) => line.includes('expected to FAIL')),
      `stderr: ${err.join(' | ')}`,
    );
  });

  it('passes when Phase B passes and Phase C is skipped (stack down)', () => {
    const { deps, out, calls } = stubDeps();
    assert.equal(runDnsRegression(deps), 0, 'healthy Phase B + skipped Phase C must exit 0');
    assert.ok(out.includes('Phase B: all checks passed'), `stdout: ${out.join(' | ')}`);
    assert.ok(
      out.includes('Phase C: skipped (summarize-yt_vpn_1 not running — start the stack for the SOCKS check)'),
      `stdout: ${out.join(' | ')}`,
    );
    assert.ok(
      out.includes('DNS regression: PASS — bridge DNS, peer resolution and isolation all hold'),
      `stdout: ${out.join(' | ')}`,
    );
    assert.deepEqual(calls, ['network-create', 'peer-start', 'probe', 'cleanup'], 'cleanup must run after the phases');
  });

  it('fails with the phase count when Phase B fails', () => {
    const { deps, err } = stubDeps({ probe: () => 1 });
    assert.equal(runDnsRegression(deps), 1, 'a failing Phase B must exit 1');
    assert.ok(err.includes('Phase B: FAILED (see FAIL lines above)'), `stderr: ${err.join(' | ')}`);
    assert.ok(
      err.includes('DNS regression: FAIL (1 phase(s) failing) — do not drop network_mode: host until fixed'),
      `stderr: ${err.join(' | ')}`,
    );
  });

  it('runs Phase C against the compose network when the real vpn is up', () => {
    const probeCalls: Array<[string, string, string]> = [];
    const { deps, out } = stubDeps({
      composeVpnRunning: () => true,
      probe: (network, peer, socks) => {
        probeCalls.push([network, peer, socks]);
        return 0;
      },
    });
    assert.equal(runDnsRegression(deps), 0);
    assert.deepEqual(
      probeCalls,
      [
        [NET, PEER, ''],
        [COMPOSE_NET, 'vpn', 'vpn'],
      ],
      'Phase C must probe the compose network via vpn',
    );
    assert.ok(out.includes('Phase C: all checks passed'), `stdout: ${out.join(' | ')}`);
  });

  it('counts both failing phases in the verdict', () => {
    const { deps, err } = stubDeps({ composeVpnRunning: () => true, probe: () => 1 });
    assert.equal(runDnsRegression(deps), 1);
    assert.ok(
      err.includes('DNS regression: FAIL (2 phase(s) failing) — do not drop network_mode: host until fixed'),
      `stderr: ${err.join(' | ')}`,
    );
  });

  it('propagates the peer start failure and still cleans up', () => {
    const { deps, calls } = stubDeps({
      startPeer: () => {
        calls.push('peer-start');
        return 125;
      },
    });
    assert.equal(runDnsRegression(deps), 125, 'a failed peer start must propagate its exit status');
    assert.deepEqual(
      calls,
      ['network-create', 'peer-start', 'cleanup'],
      'cleanup must run even when the peer start fails',
    );
  });

  it('falls back to an unknown backend when podman info fails', () => {
    const { deps, out } = stubDeps({ networkBackend: () => 'unknown' });
    runDnsRegression(deps);
    assert.ok(out.includes('aardvark-dns: present (unknown backend)'), `stdout: ${out.join(' | ')}`);
  });
});
