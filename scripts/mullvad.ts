// Mullvad WireGuard provisioning — TypeScript port of scripts/mullvad-lib.sh
// (plus the pure parts of .mise/tasks/mullvad.sh). The shell files stay in
// place until the task itself is migrated (phase 4b); this module must stay
// behaviour-identical to them (exact wg0.conf content, account rule, relay
// lookup, register parsing).
//
// The private key is generated locally (X25519, via scripts/wgkey.ts) and is
// never printed nor committed, only written 0600 next to the public key.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export const DEFAULT_RELAY = 'fr-mrs-wg-001';
export const DEFAULT_WG_PORT = '51820';
export const VPN_DNS = '10.64.0.1';
export const RELAYS_URL = 'https://api.mullvad.net/www/relays/all/';
export const RELAYS_CACHE = '/tmp/mullvad-relays.json';

/** Relays probed by `mise run mullvad scan`, in probe order. */
export const SCAN_RELAYS: string[] = [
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
];

export interface MullvadPaths {
  dir: string;
  conf: string;
  dns: string;
  relayDefault: string;
  wgPort: string;
}

/** Resolves Mullvad paths/ports from env, mirroring mullvad-lib.sh defaults. */
export function resolveMullvadPaths(env: Record<string, string | undefined>, home: string = homedir()): MullvadPaths {
  const dir = env.MULLVAD_DIR || env.STATE_DIR || join(home, '.local', 'mullvad-poc');
  return {
    dir,
    conf: env.MULLVAD_CONF || join(dir, 'wg0.conf'),
    dns: env.MULLVAD_DNS || VPN_DNS,
    relayDefault: env.MULLVAD_RELAY_DEFAULT || DEFAULT_RELAY,
    wgPort: env.MULLVAD_WG_PORT || DEFAULT_WG_PORT,
  };
}

/** Account rule: exactly 16 digits. Returns the shell error text, or null. */
export function validateAccount(account: string): string | null {
  if (account === '') return 'Il me faut la clé Mullvad (16 chiffres): MULLVAD_ACCOUNT=<numero> ou -a <numero>';
  if (!/^[0-9]{16}$/.test(account)) {
    return `MULLVAD_ACCOUNT doit être un nombre à 16 chiffres (reçu: '${account}').`;
  }
  return null;
}

function parseJson(jsonText: string): unknown {
  try {
    return JSON.parse(jsonText);
  } catch (error) {
    throw new Error(`JSON invalide: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** Parses register.json addresses; throws `JSON invalide: …` on bad JSON. */
export function parseRegisterAddresses(jsonText: string): string[] {
  const data = parseJson(jsonText);
  if (typeof data !== 'object' || data === null) return [];
  const addresses = (data as { addresses?: unknown }).addresses;
  if (!Array.isArray(addresses)) return [];
  return addresses.filter((entry): entry is string => typeof entry === 'string');
}

export interface Relay {
  ipv4: string;
  pubkey: string;
}

/** Finds the first active WireGuard relay by hostname; null when absent. */
export function findRelay(relaysJson: string, hostname: string): Relay | null {
  const data = parseJson(relaysJson);
  if (!Array.isArray(data)) return null;
  for (const entry of data) {
    if (typeof entry !== 'object' || entry === null) continue;
    const relay = entry as Record<string, unknown>;
    if (relay.type !== 'wireguard' || !relay.active || relay.hostname !== hostname) continue;
    return {
      ipv4: typeof relay.ipv4_addr_in === 'string' ? relay.ipv4_addr_in : '',
      pubkey: typeof relay.pubkey === 'string' ? relay.pubkey : '',
    };
  }
  return null;
}

export interface Keypair {
  privateKey: string;
  publicKey: string;
}

/** Parses wgkey.ts output (private line, then public line). */
export function parseKeypair(output: string): Keypair {
  const lines = output.split('\n');
  const privateKey = (lines[0] ?? '').trim();
  const publicKey = (lines[1] ?? '').trim();
  if (privateKey === '' || publicKey === '') throw new Error('wgkey: sortie incomplète (clé publique manquante)');
  return { privateKey, publicKey };
}

function postUp(relayIp: string, withIpv6: boolean): string {
  const head =
    `PostUp = GW=$(ip route show default | awk '{print $3; exit}'); IF=$(ip route show default | awk '{print $5; exit}'); ` +
    `ip route add ${relayIp} via $GW dev $IF; ip route add default dev wg0`;
  return withIpv6 ? `${head}; ip -6 route add ::/0 dev wg0 2>/dev/null || true` : head;
}

const PRE_DOWN =
  'PreDown = ip route del default dev wg0 2>/dev/null || true; ip -6 route del ::/0 dev wg0 2>/dev/null || true';

export interface WgConfInput {
  privateKey: string;
  address: string;
  relayIp: string;
  relayPubkey: string;
  wgPort: string;
}

/** Exact wg0.conf content written by mullvad_build_conf. */
export function buildWgConf(input: WgConfInput): string {
  return [
    '[Interface]',
    `PrivateKey = ${input.privateKey}`,
    `Address = ${input.address}`,
    '# MTU 1420: wg-quick hériterait du MTU de pasta (65520) et les gros paquets',
    "# seraient perdus (fragmentation). 1420 = 1500 - 80 d'overhead WireGuard.",
    'MTU = 1420',
    '# Pas de ligne DNS: le wg-quick Debian (patché) exige resolvconf, absent de',
    "# l'image. Le proxy SOCKS5 résout via le DNS Mullvad (10.64.0.1).",
    '# Table=off: on gère nous-mêmes le routage (le schéma fwmark de wg-quick a',
    '# besoin de sysctl src_valid_mark, refusé en rootless podman). PostUp pose la',
    "# route de l'endpoint via la gateway pasta, puis la default via wg0.",
    'Table = off',
    postUp(input.relayIp, true),
    PRE_DOWN,
    '',
    '[Peer]',
    `PublicKey = ${input.relayPubkey}`,
    `Endpoint = ${input.relayIp}:${input.wgPort}`,
    'AllowedIPs = 0.0.0.0/0, ::/0',
    'PersistentKeepalive = 25',
    '',
  ].join('\n');
}

export interface DryrunConfInput {
  privateKey: string;
  publicKey: string;
  relayIp: string;
  wgPort: string;
}

/** Exact throwaway config written by cmd_dryrun (no MTU, no comments). */
export function buildDryrunConf(input: DryrunConfInput): string {
  return [
    '[Interface]',
    `PrivateKey = ${input.privateKey}`,
    'Address = 10.99.0.2/32',
    'Table = off',
    postUp(input.relayIp, true),
    PRE_DOWN,
    '',
    '[Peer]',
    `PublicKey = ${input.publicKey}`,
    `Endpoint = ${input.relayIp}:${input.wgPort}`,
    'AllowedIPs = 0.0.0.0/0, ::/0',
    'PersistentKeepalive = 25',
    '',
  ].join('\n');
}

export interface ScanConfInput {
  privateKey: string;
  address: string;
  relayIp: string;
  relayPubkey: string;
}

/** Exact per-relay config written by cmd_scan (port is hardcoded 51820). */
export function buildScanConf(input: ScanConfInput): string {
  return [
    '[Interface]',
    `PrivateKey = ${input.privateKey}`,
    `Address = ${input.address}`,
    'MTU = 1420',
    'Table = off',
    postUp(input.relayIp, false),
    '',
    '[Peer]',
    `PublicKey = ${input.relayPubkey}`,
    `Endpoint = ${input.relayIp}:${DEFAULT_WG_PORT}`,
    'AllowedIPs = 0.0.0.0/0, ::/0',
    'PersistentKeepalive = 25',
    '',
  ].join('\n');
}

/** Tunnel address from a wg0.conf text (`Address = …`); fallback when unreadable. */
export function extractTunnelAddress(confText: string | null): string {
  if (confText === null) return '10.0.0.1/32';
  return confText.match(/^Address = (.*)$/m)?.[1] ?? '';
}

/** Registration instructions printed by mullvad_print_instructions. */
export function formatInstructions(pubkey: string, dir: string): string {
  const bar = '='.repeat(60);
  return [
    '',
    bar,
    ' Mullvad — configuration WireGuard',
    bar,
    ' 1. Ouvre https://mullvad.net/account (section WireGuard) et',
    '    enregistre cette clé PUBLIQUE:',
    '',
    `    ${pubkey}`,
    '',
    " 2. Mullvad t'attribue une adresse de tunnel (10.x.x.x/32).",
    `    (Clé privée: ${dir}/privkey — ne la partage jamais.)`,
    bar,
    '',
  ].join('\n');
}

/** Splits task argv: mode word, then an optional `--`, then the command. */
export function splitTaskArgs(args: string[], usageMode?: string): { mode: string; rest: string[] } {
  const mode = usageMode !== undefined && usageMode !== '' ? usageMode : (args[0] ?? 'status');
  let rest = args.slice(1);
  if (rest[0] === '--') rest = rest.slice(1);
  return { mode, rest };
}

export interface ProvisionDeps {
  dir: string;
  conf: string;
  relay: string;
  isTTY: boolean;
  prompt: (question: string) => Promise<string>;
  print: (text: string) => void;
  printErr: (text: string) => void;
  keygen: () => void;
  readPubkey: () => string;
  confExists: () => boolean;
  buildConf: (address: string, relay: string) => void;
}

/**
 * Interactive provisioning (mullvad_provision_interactive): keygen, skip when
 * already configured, print instructions, refuse non-TTY stdin, prompt for
 * the tunnel address. Returns true when a config was written or already
 * existed, false when skipped/ignored.
 */
export async function provisionInteractive(deps: ProvisionDeps): Promise<boolean> {
  deps.keygen();
  if (deps.confExists()) {
    deps.print(`Mullvad déjà configuré (${deps.conf}) — rien à faire.`);
    return true;
  }
  deps.print(formatInstructions(deps.readPubkey(), deps.dir));
  if (!deps.isTTY) {
    deps.printErr("stdin non-interactif: étape Mullvad ignorée (relance 'mise run setup' en interactif,");
    deps.printErr("ou 'mise run mullvad init -i <adresse>' / MULLVAD_ACCOUNT=<16 chiffres>).");
    return false;
  }
  const address = await deps.prompt('Adresse de tunnel attribuée (ex: 10.64.0.100/32) ou Entrée pour ignorer: ');
  if (address === '') {
    deps.print('Ignoré — config Mullvad non créée (le service vpn restera arrêté).');
    return false;
  }
  deps.buildConf(address, deps.relay);
  return true;
}

/** Writes wg0.conf content with mode 0600 (parent dir created 0700). */
export function writeConfFile(confPath: string, content: string): void {
  fs.mkdirSync(dirname(confPath), { recursive: true, mode: 0o700 });
  fs.writeFileSync(confPath, content, { mode: 0o600 });
  fs.chmodSync(confPath, 0o600);
}

function runWgkey(args: string[], input?: string): { status: number | null; stdout: string } {
  const result = spawnSync('node', [join(import.meta.dirname, 'wgkey.ts'), ...args], {
    encoding: 'utf8',
    input,
    timeout: 30_000,
  });
  if (result.error !== undefined || result.status !== 0) {
    throw new Error(`wgkey a échoué (exit ${String(result.status)})`);
  }
  return { status: result.status, stdout: result.stdout ?? '' };
}

/**
 * Ensures the WireGuard keypair in <dir> (0600): generates it via wgkey.ts
 * when the private key is absent, derives the public key when only it is
 * missing. Mirrors mullvad_keygen.
 */
export function ensureKeypair(dir: string): void {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const privPath = join(dir, 'privkey');
  const pubPath = join(dir, 'pubkey');
  if (!fs.existsSync(privPath)) {
    const { privateKey, publicKey } = parseKeypair(runWgkey([]).stdout);
    fs.writeFileSync(privPath, `${privateKey}\n`, { mode: 0o600 });
    fs.writeFileSync(pubPath, `${publicKey}\n`, { mode: 0o600 });
  } else if (!fs.existsSync(pubPath)) {
    const priv = fs.readFileSync(privPath, 'utf8').trim();
    fs.writeFileSync(pubPath, runWgkey(['pubkey'], priv).stdout, { mode: 0o600 });
  }
  fs.chmodSync(privPath, 0o600);
  fs.chmodSync(pubPath, 0o600);
}
