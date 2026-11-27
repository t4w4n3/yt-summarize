/**
 * Unit tests — scripts/mullvad.ts (account rule, register/relay parsing,
 * exact wg0.conf content, keypair parsing, mode splitting).
 *
 * Category: unit — pure functions, no network, no podman, no filesystem.
 *
 * Why these exist: the Mullvad provisioning writes wg0.conf with the host
 * private key. A wrong account rule sends a bad account to the API, a wrong
 * relay lookup writes a dead endpoint, and any drift in the conf content
 * breaks wg-quick routing (MTU/Table/PostUp are load-bearing). These cases
 * pin the shell behaviour of scripts/mullvad-lib.sh and .mise/tasks/mullvad.sh.
 *
 * Run: pnpm run test:unit
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildDryrunConf,
  buildScanConf,
  buildWgConf,
  DEFAULT_RELAY,
  DEFAULT_WG_PORT,
  extractTunnelAddress,
  findRelay,
  formatInstructions,
  type ProvisionDeps,
  parseKeypair,
  parseRegisterAddresses,
  provisionInteractive,
  resolveMullvadPaths,
  SCAN_RELAYS,
  splitTaskArgs,
  validateAccount,
} from '../../scripts/mullvad.ts';

const POST_UP =
  "PostUp = GW=$(ip route show default | awk '{print $3; exit}'); IF=$(ip route show default | awk '{print $5; exit}'); ip route add 1.2.3.4 via $GW dev $IF; ip route add default dev wg0; ip -6 route add ::/0 dev wg0 2>/dev/null || true";
const PRE_DOWN =
  'PreDown = ip route del default dev wg0 2>/dev/null || true; ip -6 route del ::/0 dev wg0 2>/dev/null || true';

describe('mullvad — resolveMullvadPaths', () => {
  it('defaults to the home state dir', () => {
    assert.deepEqual(resolveMullvadPaths({}, '/home/u'), {
      dir: '/home/u/.local/mullvad-poc',
      conf: '/home/u/.local/mullvad-poc/wg0.conf',
      dns: '10.64.0.1',
      relayDefault: 'fr-mrs-wg-001',
      wgPort: '51820',
    });
  });

  it('honours STATE_DIR, then MULLVAD_DIR over it', () => {
    assert.equal(resolveMullvadPaths({ STATE_DIR: '/state' }, '/home/u').dir, '/state');
    assert.equal(resolveMullvadPaths({ MULLVAD_DIR: '/custom', STATE_DIR: '/state' }, '/home/u').dir, '/custom');
  });

  it('honours the individual overrides', () => {
    const paths = resolveMullvadPaths(
      {
        MULLVAD_CONF: '/elsewhere/wg0.conf',
        MULLVAD_DNS: '1.1.1.1',
        MULLVAD_RELAY_DEFAULT: 'se-got-wg-001',
        MULLVAD_WG_PORT: '12345',
      },
      '/home/u',
    );
    assert.equal(paths.conf, '/elsewhere/wg0.conf');
    assert.equal(paths.dns, '1.1.1.1');
    assert.equal(paths.relayDefault, 'se-got-wg-001');
    assert.equal(paths.wgPort, '12345');
  });
});

describe('mullvad — validateAccount', () => {
  it('accepts exactly 16 digits', () => {
    assert.equal(validateAccount('1234567890123456'), null);
  });

  it('requires an account', () => {
    assert.equal(
      validateAccount(''),
      'Il me faut la clé Mullvad (16 chiffres): MULLVAD_ACCOUNT=<numero> ou -a <numero>',
    );
  });

  it('rejects anything that is not 16 digits', () => {
    assert.equal(validateAccount('123'), "MULLVAD_ACCOUNT doit être un nombre à 16 chiffres (reçu: '123').");
    assert.equal(
      validateAccount('12345678901234567'),
      "MULLVAD_ACCOUNT doit être un nombre à 16 chiffres (reçu: '12345678901234567').",
    );
    assert.equal(
      validateAccount('abcdefghijklmnop'),
      "MULLVAD_ACCOUNT doit être un nombre à 16 chiffres (reçu: 'abcdefghijklmnop').",
    );
  });
});

describe('mullvad — parseRegisterAddresses', () => {
  it('returns every address of the API response', () => {
    assert.deepEqual(parseRegisterAddresses('{"addresses":["10.1.0.1/32","10.1.0.2/32"]}'), [
      '10.1.0.1/32',
      '10.1.0.2/32',
    ]);
  });

  it('returns an empty list when addresses are missing or null', () => {
    assert.deepEqual(parseRegisterAddresses('{}'), []);
    assert.deepEqual(parseRegisterAddresses('{"addresses":null}'), []);
  });

  it('throws JSON invalide on malformed JSON', () => {
    assert.throws(() => parseRegisterAddresses('not json'), /JSON invalide:/);
  });
});

describe('mullvad — findRelay', () => {
  const relays = JSON.stringify([
    { type: 'wireguard', active: true, hostname: 'fr-mrs-wg-001', ipv4_addr_in: '1.2.3.4', pubkey: 'RPUB' },
    { type: 'openvpn', active: true, hostname: 'fr-mrs-wg-001', ipv4_addr_in: '9.9.9.9', pubkey: 'WRONG' },
    { type: 'wireguard', active: false, hostname: 'se-got-wg-001', ipv4_addr_in: '8.8.8.8', pubkey: 'OFF' },
    { type: 'wireguard', active: true, hostname: 'se-got-wg-001', ipv4_addr_in: '5.6.7.8', pubkey: 'SPUB' },
  ]);

  it('returns the first active WireGuard relay for the hostname', () => {
    assert.deepEqual(findRelay(relays, 'fr-mrs-wg-001'), { ipv4: '1.2.3.4', pubkey: 'RPUB' });
    assert.deepEqual(findRelay(relays, 'se-got-wg-001'), { ipv4: '5.6.7.8', pubkey: 'SPUB' });
  });

  it('returns null for an unknown hostname', () => {
    assert.equal(findRelay(relays, 'xx-unknown-wg-001'), null);
  });

  it('returns empty fields when the relay lacks them', () => {
    assert.deepEqual(findRelay('[{"type":"wireguard","active":true,"hostname":"h"}]', 'h'), {
      ipv4: '',
      pubkey: '',
    });
  });

  it('throws on malformed JSON', () => {
    assert.throws(() => findRelay('not json', 'h'), /JSON invalide:/);
  });
});

describe('mullvad — parseKeypair', () => {
  it('splits the wgkey output into private then public line', () => {
    assert.deepEqual(parseKeypair('PRIV\nPUB\n'), { privateKey: 'PRIV', publicKey: 'PUB' });
    assert.deepEqual(parseKeypair('PRIV\nPUB'), { privateKey: 'PRIV', publicKey: 'PUB' });
  });

  it('throws when the public line is missing', () => {
    assert.throws(() => parseKeypair('PRIV\n'), /incomplète/);
    assert.throws(() => parseKeypair(''), /incomplète/);
  });
});

describe('mullvad — buildWgConf', () => {
  it('writes the exact wg0.conf content', () => {
    const expected = [
      '[Interface]',
      'PrivateKey = PRIV',
      'Address = 10.64.0.100/32',
      '# MTU 1420: wg-quick hériterait du MTU de pasta (65520) et les gros paquets',
      "# seraient perdus (fragmentation). 1420 = 1500 - 80 d'overhead WireGuard.",
      'MTU = 1420',
      '# Pas de ligne DNS: le wg-quick Debian (patché) exige resolvconf, absent de',
      "# l'image. Le proxy SOCKS5 résout via le DNS Mullvad (10.64.0.1).",
      '# Table=off: on gère nous-mêmes le routage (le schéma fwmark de wg-quick a',
      '# besoin de sysctl src_valid_mark, refusé en rootless podman). PostUp pose la',
      "# route de l'endpoint via la gateway pasta, puis la default via wg0.",
      'Table = off',
      POST_UP,
      PRE_DOWN,
      '',
      '[Peer]',
      'PublicKey = RPUB',
      'Endpoint = 1.2.3.4:51820',
      'AllowedIPs = 0.0.0.0/0, ::/0',
      'PersistentKeepalive = 25',
      '',
    ].join('\n');
    assert.equal(
      buildWgConf({
        privateKey: 'PRIV',
        address: '10.64.0.100/32',
        relayIp: '1.2.3.4',
        relayPubkey: 'RPUB',
        wgPort: '51820',
      }),
      expected,
    );
  });
});

describe('mullvad — buildDryrunConf / buildScanConf', () => {
  it('writes the exact dryrun throwaway config', () => {
    const expected = [
      '[Interface]',
      'PrivateKey = PRIV',
      'Address = 10.99.0.2/32',
      'Table = off',
      POST_UP,
      PRE_DOWN,
      '',
      '[Peer]',
      'PublicKey = PUB',
      'Endpoint = 1.2.3.4:51820',
      'AllowedIPs = 0.0.0.0/0, ::/0',
      'PersistentKeepalive = 25',
      '',
    ].join('\n');
    assert.equal(
      buildDryrunConf({ privateKey: 'PRIV', publicKey: 'PUB', relayIp: '1.2.3.4', wgPort: '51820' }),
      expected,
    );
  });

  it('writes the exact scan config (hardcoded 51820, no PreDown)', () => {
    const expected = [
      '[Interface]',
      'PrivateKey = PRIV',
      'Address = 10.64.0.100/32',
      'MTU = 1420',
      'Table = off',
      "PostUp = GW=$(ip route show default | awk '{print $3; exit}'); IF=$(ip route show default | awk '{print $5; exit}'); ip route add 9.9.9.9 via $GW dev $IF; ip route add default dev wg0",
      '',
      '[Peer]',
      'PublicKey = RPUB',
      'Endpoint = 9.9.9.9:51820',
      'AllowedIPs = 0.0.0.0/0, ::/0',
      'PersistentKeepalive = 25',
      '',
    ].join('\n');
    assert.equal(
      buildScanConf({ privateKey: 'PRIV', address: '10.64.0.100/32', relayIp: '9.9.9.9', relayPubkey: 'RPUB' }),
      expected,
    );
  });
});

describe('mullvad — extractTunnelAddress', () => {
  it('reads the Address line of an existing config', () => {
    assert.equal(extractTunnelAddress('[Interface]\nAddress = 10.64.0.5/32\n'), '10.64.0.5/32');
  });

  it('falls back to 10.0.0.1/32 when the config is unreadable', () => {
    assert.equal(extractTunnelAddress(null), '10.0.0.1/32');
  });

  it('returns empty when there is no Address line', () => {
    assert.equal(extractTunnelAddress('[Interface]\nMTU = 1420\n'), '');
  });
});

describe('mullvad — formatInstructions', () => {
  it('prints the registration instructions with the public key', () => {
    const bar = '='.repeat(60);
    const expected = [
      '',
      bar,
      ' Mullvad — configuration WireGuard',
      bar,
      ' 1. Ouvre https://mullvad.net/account (section WireGuard) et',
      '    enregistre cette clé PUBLIQUE:',
      '',
      '    PUBKEY',
      '',
      " 2. Mullvad t'attribue une adresse de tunnel (10.x.x.x/32).",
      '    (Clé privée: /dir/privkey — ne la partage jamais.)',
      bar,
      '',
    ].join('\n');
    assert.equal(formatInstructions('PUBKEY', '/dir'), expected);
  });
});

describe('mullvad — splitTaskArgs', () => {
  it('defaults to status without arguments', () => {
    assert.deepEqual(splitTaskArgs([]), { mode: 'status', rest: [] });
  });

  it('consumes the mode word', () => {
    assert.deepEqual(splitTaskArgs(['scan']), { mode: 'scan', rest: [] });
  });

  it('drops the -- separator before the command', () => {
    assert.deepEqual(splitTaskArgs(['run', '--', 'yt-dlp', 'x']), { mode: 'run', rest: ['yt-dlp', 'x'] });
    assert.deepEqual(splitTaskArgs(['run', 'yt-dlp']), { mode: 'run', rest: ['yt-dlp'] });
  });

  it('lets the mise usage_mode win over argv', () => {
    assert.deepEqual(splitTaskArgs(['scan'], 'status'), { mode: 'status', rest: [] });
  });
});

describe('mullvad — SCAN_RELAYS / defaults', () => {
  it('pins the scan relay list in probe order', () => {
    assert.deepEqual(SCAN_RELAYS, [
      'fr-mrs-wg-001',
      'fr-bod-wg-001',
      'se-got-wg-001',
      'no-osl-wg-001',
      'fi-hel-wg-001',
      'ch-zrh-wg-201',
      'gb-mnc-wg-201',
      'us-atl-wg-001',
      'us-dal-wg-001',
      'us-bos-wg-001',
      'al-tia-wg-001',
      'ca-van-wg-201',
      'de-fra-wg-001',
      'nl-ams-wg-001',
    ]);
  });

  it('pins the defaults', () => {
    assert.equal(DEFAULT_RELAY, 'fr-mrs-wg-001');
    assert.equal(DEFAULT_WG_PORT, '51820');
  });
});

describe('mullvad — provisionInteractive', () => {
  interface Fake {
    deps: ProvisionDeps;
    calls: string[];
    printed: string[];
    printedErr: string[];
    built: Array<[address: string, relay: string]>;
    prompted: string[];
  }

  function fake(overrides: Partial<ProvisionDeps> = {}): Fake {
    const f: Fake = {
      calls: [],
      printed: [],
      printedErr: [],
      built: [],
      prompted: [],
      deps: {
        dir: '/dir',
        conf: '/dir/wg0.conf',
        relay: 'fr-mrs-wg-001',
        isTTY: true,
        prompt: async (question: string) => {
          f.calls.push('prompt');
          f.prompted.push(question);
          return '10.64.0.100/32';
        },
        print: (text: string) => {
          f.calls.push('print');
          f.printed.push(text);
        },
        printErr: (text: string) => {
          f.calls.push('printErr');
          f.printedErr.push(text);
        },
        keygen: () => {
          f.calls.push('keygen');
        },
        readPubkey: () => {
          f.calls.push('readPubkey');
          return 'PUBKEY';
        },
        confExists: () => {
          f.calls.push('confExists');
          return false;
        },
        buildConf: (address: string, relay: string) => {
          f.calls.push('buildConf');
          f.built.push([address, relay]);
        },
        ...overrides,
      },
    };
    return f;
  }

  it('does nothing when already configured (but still runs keygen first)', async () => {
    const f = fake({ confExists: () => true });
    assert.equal(await provisionInteractive(f.deps), true);
    assert.deepEqual(f.built, []);
    assert.deepEqual(f.prompted, []);
    assert.ok(f.printed.some((text) => text.includes('Mullvad déjà configuré (/dir/wg0.conf)')));
  });

  it('refuses non-TTY stdin after printing instructions', async () => {
    const f = fake({ isTTY: false });
    assert.equal(await provisionInteractive(f.deps), false);
    assert.deepEqual(f.built, []);
    assert.deepEqual(f.prompted, []);
    assert.ok(f.printed.some((text) => text.includes('PUBKEY')));
    assert.ok(f.printedErr.some((text) => text.includes('stdin non-interactif')));
    assert.ok(f.printedErr.some((text) => text.includes('mise run mullvad init -i <adresse>')));
  });

  it('ignores an empty answer', async () => {
    const f = fake({ prompt: async () => '' });
    assert.equal(await provisionInteractive(f.deps), false);
    assert.deepEqual(f.built, []);
    assert.ok(f.printed.some((text) => text.includes('Ignoré')));
  });

  it('builds the config from the prompted address', async () => {
    const f = fake();
    assert.equal(await provisionInteractive(f.deps), true);
    assert.deepEqual(f.prompted, ['Adresse de tunnel attribuée (ex: 10.64.0.100/32) ou Entrée pour ignorer: ']);
    assert.deepEqual(f.built, [['10.64.0.100/32', 'fr-mrs-wg-001']]);
    assert.ok(f.calls.indexOf('keygen') < f.calls.indexOf('buildConf'), 'keygen must run before buildConf');
  });
});
