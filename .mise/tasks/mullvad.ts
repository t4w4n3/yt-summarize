#!/usr/bin/env node
//MISE description="Mullvad: rotation de relais (scan), provisioning de la config (init) et debug du tunnel (run/test/dryrun)"
//USAGE arg "[mode]" help="run | test | init | scan | dryrun | status" default="status"
//USAGE arg "[cmd...]" help="Commande à exécuter DANS le container VPN (après --)"
//USAGE flag "-r --relay <hostname>" help="Relais Mullvad (défaut fr-mrs-wg-001; fr-par-wg-001 est blacklisté par YouTube)" env="MULLVAD_RELAY"
//USAGE flag "-w --wg-port <port>" help="Port WireGuard (défaut 51820)" env="MULLVAD_WG_PORT"
//USAGE flag "-a --account <number>" help="Numéro de compte Mullvad (16 chiffres)" env="MULLVAD_ACCOUNT"
//USAGE flag "-i --ip <address>" help="Adresse de tunnel Mullvad déjà attribuée (ex: 10.64.0.100/32) — saute l'API" env="MULLVAD_ADDR"
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { startMetrics } from '../../scripts/metrics.ts';
import {
  buildDryrunConf,
  buildScanConf,
  buildWgConf,
  ensureKeypair,
  extractTunnelAddress,
  findRelay,
  parseRegisterAddresses,
  provisionInteractive,
  RELAYS_CACHE,
  RELAYS_URL,
  resolveMullvadPaths,
  SCAN_RELAYS,
  splitTaskArgs,
  validateAccount,
  writeConfFile,
} from '../../scripts/mullvad.ts';

const ROOT = process.env.MISE_PROJECT_ROOT ?? join(import.meta.dirname, '..', '..');
process.chdir(ROOT);

const paths = resolveMullvadPaths(process.env, homedir());
const RELAY = process.env.usage_relay || paths.relayDefault;
const WG_PORT = process.env.usage_wg_port || paths.wgPort;
const ACCOUNT = process.env.usage_account || process.env.MULLVAD_ACCOUNT || '';
const IP_ADDR = process.env.usage_ip || process.env.MULLVAD_ADDR || '';
const RELAYS_FILE = process.env.MULLVAD_RELAYS_CACHE || RELAYS_CACHE;
const OUT_DIR = join(paths.dir, 'out');

class Die extends Error {}

function die(message: string): never {
  throw new Die(message);
}

function runInherit(command: string, args: string[]): number {
  const result = spawnSync(command, args, { stdio: 'inherit' });
  if (result.error !== undefined) die(`${command}: ${result.error.message}`);
  return result.status ?? 1;
}

function runCapture(
  command: string,
  args: string[],
  options: { input?: string; timeout?: number } = {},
): { status: number | null; stdout: string } {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    input: options.input,
    timeout: options.timeout,
  });
  return { status: result.status, stdout: result.stdout ?? '' };
}

function pickImage(): string {
  // The vpn image (wireguard-tools + iproute2, the only one with wg-quick) must be built.
  if (runCapture('podman', ['image', 'exists', 'localhost/summarize-yt_vpn:latest']).status === 0) {
    return 'localhost/summarize-yt_vpn:latest';
  }
  die('Image vpn absente — lance d’abord: mise run build');
}

function refreshRelays(): void {
  let need = true;
  try {
    need = fs.statSync(RELAYS_FILE).size === 0;
  } catch {
    need = true;
  }
  if (!need) return;
  const result = runCapture('curl', ['-s', '--max-time', '30', RELAYS_URL, '-o', RELAYS_FILE]);
  if (result.status !== 0) die(`curl: rafraîchissement des relais impossible (exit ${String(result.status)})`);
}

function readRelays(): string {
  refreshRelays();
  return fs.readFileSync(RELAYS_FILE, 'utf8');
}

function buildConf(address: string, relay: string): void {
  const found = findRelay(readRelays(), relay);
  if (found === null || found.ipv4 === '' || found.pubkey === '') {
    die(
      `Relais ${relay} introuvable — rafraîchis la liste: curl -s https://api.mullvad.net/www/relays/all/ -o /tmp/mullvad-relays.json`,
    );
  }
  const privateKey = fs.readFileSync(join(paths.dir, 'privkey'), 'utf8').trim();
  writeConfFile(
    paths.conf,
    buildWgConf({
      privateKey,
      address,
      relayIp: found.ipv4,
      relayPubkey: found.pubkey,
      wgPort: WG_PORT,
    }),
  );
  console.log(`Config écrite: ${paths.conf} (IP tunnel ${address} via ${relay} ${found.ipv4}:${WG_PORT}).`);
}

function prompt(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  return new Promise((resolve) => {
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer);
    });
  });
}

async function cmdInit(): Promise<number> {
  // Writes wg0.conf. Three ways (same functions as `mise run setup`):
  //  - MULLVAD_ACCOUNT: registers the pubkey via the Mullvad API (address automatic);
  //  - -i/--ip <addr>: already-attributed address (Mullvad page), skips the API;
  //  - nothing: interactive — generates the pair, prints the pubkey to register
  //    on mullvad.net, then asks for the attributed address.
  // The private key is NEVER printed: it is only read to write the file.
  if (ACCOUNT !== '') {
    const error = validateAccount(ACCOUNT);
    if (error !== null) die(error);
    ensureKeypair(paths.dir);
    console.log(`Enregistrement de la clé publique auprès de Mullvad (relais ${RELAY})...`);
    const pubkey = fs.readFileSync(join(paths.dir, 'pubkey'), 'utf8').trim();
    const registered = runCapture('curl', [
      '--fail',
      '--silent',
      '--show-error',
      '-d',
      `account=${ACCOUNT}`,
      '-d',
      `pubkey=${pubkey}`,
      'https://api.mullvad.net/wg',
    ]);
    if (registered.status !== 0) die("L'enregistrement a échoué (compte invalide ? réseau ?).");
    fs.writeFileSync(join(paths.dir, 'register.json'), `${registered.stdout}\n`);
    let addresses: string[];
    try {
      addresses = parseRegisterAddresses(registered.stdout);
    } catch (error) {
      die(error instanceof Error ? error.message : String(error));
    }
    if (addresses.length === 0) {
      die(`Réponse API inattendue (pas d'addresses):\n${registered.stdout}`);
    }
    buildConf(addresses.join(', '), RELAY);
    return 0;
  }
  if (IP_ADDR !== '') {
    ensureKeypair(paths.dir);
    buildConf(IP_ADDR, RELAY);
    return 0;
  }
  const done = await provisionInteractive({
    dir: paths.dir,
    conf: paths.conf,
    relay: RELAY,
    isTTY: process.stdin.isTTY === true,
    prompt,
    print: (text) => console.log(text),
    printErr: (text) => console.error(text),
    keygen: () => ensureKeypair(paths.dir),
    readPubkey: () => fs.readFileSync(join(paths.dir, 'pubkey'), 'utf8').trim(),
    confExists: () => fs.existsSync(paths.conf),
    buildConf,
  });
  return done ? 0 : 1;
}

function podmanVpnRun(command: string[]): number {
  // Runs <cmd...> in a throwaway container whose WHOLE traffic exits through
  // the Mullvad WireGuard tunnel. The host is never touched (routes, firewall, DNS).
  // Prerequisite: /dev/net/tun + CAP_NET_ADMIN (rootless container OK).
  if (!fs.existsSync(paths.conf)) {
    die(`Pas de config WireGuard (${paths.conf}). Étape requise: mise run mullvad init`);
  }
  fs.mkdirSync(OUT_DIR, { recursive: true });
  // --user root: wg-quick requires root. The vpn image already runs as root, but
  // we force it explicitly so this helper stays correct if it changes.
  return runInherit('podman', [
    'run',
    '--rm',
    '--user',
    'root',
    '--cap-add',
    'NET_ADMIN',
    '--device',
    '/dev/net/tun',
    '--dns',
    paths.dns,
    '-v',
    `${paths.conf}:/cfg/wg0.conf:ro`,
    '-v',
    `${OUT_DIR}:/out`,
    pickImage(),
    'sh',
    '-c',
    'wg-quick up /cfg/wg0.conf >&2 && exec "$@"',
    '_',
    ...command,
  ]);
}

function cmdRun(rest: string[]): number {
  if (rest.length < 1) {
    die(
      'Usage: mise run mullvad run -- <commande...>\nExemple: mise run mullvad run -- node -e "fetch(\'https://api.ipify.org\').then(r=>r.text()).then(console.log)"',
    );
  }
  console.log(`>> Dans le container VPN Mullvad: ${rest.join(' ')}`);
  return podmanVpnRun(rest);
}

function cmdTest(rest: string[]): number {
  // Real-world test (needs the Mullvad account + init done).
  // Prints the exit IP through the tunnel then checks the YouTube video URL.
  // Node fetch only: the vpn image ships node but neither curl nor yt-dlp
  // (least-privilege split, Dockerfile `vpn` target) — the old curl probe
  // and the yt-dlp --simulate exec both failed with `not found`.
  const url = rest[0] ?? 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';
  return podmanVpnRun([
    'sh',
    '-c',
    'echo "IP de sortie via Mullvad: $(node -e "fetch(\'https://api.ipify.org\',{signal:AbortSignal.timeout(15000)}).then(async r=>console.log((await r.text()).trim())).catch(()=>console.log(\'injoignable\'))")"\nexec "$@"',
    '_',
    'node',
    '-e',
    "fetch(process.argv[1],{redirect:'manual',signal:AbortSignal.timeout(15000)}).then(r=>console.log('YouTube: '+r.status)).catch(()=>{console.log('YouTube: injoignable');process.exit(1)})",
    url,
  ]);
}

function generateKeypairFile(file: string): void {
  const generated = runCapture('node', [join(ROOT, 'scripts', 'wgkey.ts')]);
  if (generated.status !== 0) die(`wgkey a échoué (exit ${String(generated.status)})`);
  fs.writeFileSync(file, generated.stdout, { mode: 0o600 });
}

function cmdDryrun(): number {
  // Validates the container plumbing (tun + NET_ADMIN + wg-quick + tunnel routing)
  // with a throwaway config (distinct keys, endpoint = real relay).
  // Proof: the node fetch must TIMEOUT (traffic in wg0, no valid peer).
  // Node only: the vpn image has no curl.
  const tmpConf = '/tmp/mullvadok.conf';
  const keyA = '/tmp/.mullvad-poc-ka';
  const keyB = '/tmp/.mullvad-poc-kb';
  const pubB = '/tmp/.mullvad-poc-kb.pub';
  for (const file of [tmpConf, keyA, keyB, pubB]) fs.rmSync(file, { force: true });
  refreshRelays();
  generateKeypairFile(keyA);
  generateKeypairFile(keyB);
  const privateKey = fs.readFileSync(keyA, 'utf8').split('\n')[0] ?? '';
  const publicKey = fs.readFileSync(keyB, 'utf8').split('\n')[1] ?? '';
  fs.writeFileSync(pubB, `${publicKey}\n`, { mode: 0o600 });
  const found = findRelay(fs.readFileSync(RELAYS_FILE, 'utf8'), RELAY);
  if (found === null || found.ipv4 === '') die(`Relais ${RELAY} introuvable dans /tmp/mullvad-relays.json`);
  writeConfFile(tmpConf, buildDryrunConf({ privateKey, publicKey, relayIp: found.ipv4, wgPort: WG_PORT }));
  console.log('>> Container test: wg-quick up + vérification du routage (sans compte Mullvad)');
  const status = runInherit('podman', [
    'run',
    '--rm',
    '--user',
    'root',
    '--cap-add',
    'NET_ADMIN',
    '--device',
    '/dev/net/tun',
    '--dns',
    paths.dns,
    '-v',
    `${tmpConf}:/cfg/wg0.conf:ro`,
    pickImage(),
    'sh',
    '-c',
    [
      'set -e',
      'wg-quick up /cfg/wg0.conf',
      'echo "--- peer (doit être présent) ---"; wg show wg0 | grep -E "peer:|allowed"',
      'echo "--- routes (default dev wg0 attendue) ---"; ip route | grep -E "wg0|default"',
      'echo "--- test routage: fetch DOIT timeout (trafic dans wg0, clés factices) ---"',
      "CODE=$(node -e \"fetch('http://1.1.1.1',{signal:AbortSignal.timeout(4000)}).then(r=>console.log(r.status)).catch(()=>console.log('000'))\")",
      'if [ "$CODE" = "000" ]; then',
      '  echo "OK: trafic routé dans wg0 (code=$CODE)"',
      'else',
      '  echo "ECHEC: trafic sorti hors tunnel (code=$CODE)"; exit 1',
      'fi',
      'wg-quick down wg0 >/dev/null 2>&1 || true',
    ].join('\n'),
  ]);
  if (status !== 0) return status;
  for (const file of [tmpConf, keyA, keyB, pubB]) fs.rmSync(file, { force: true });
  console.log('');
  console.log('dryrun OK — plomberie container WireGuard fonctionnelle.');
  console.log("Prochaine étape: mise run mullvad init (ou déjà fait par 'mise run setup')");
  return 0;
}

function cmdScan(): number {
  // Tests a list of relays (same key/address) to find an exit IP not
  // blacklisted by YouTube. The blacklist evolves: re-run regularly.
  refreshRelays();
  if (!fs.existsSync(join(paths.dir, 'privkey'))) {
    die(`Pas de clé privée (${paths.dir}/privkey).`);
  }
  const relaysText = fs.readFileSync(RELAYS_FILE, 'utf8');
  const privateKey = fs.readFileSync(join(paths.dir, 'privkey'), 'utf8').trim();
  let confText: string | null = null;
  try {
    confText = fs.readFileSync(paths.conf, 'utf8');
  } catch {
    confText = null;
  }
  const address = extractTunnelAddress(confText);
  console.log('Relais | IP sortie | YouTube | Verdict');
  console.log('--------------------------------------');
  for (const relayName of SCAN_RELAYS) {
    const found = findRelay(relaysText, relayName);
    if (found === null || found.ipv4 === '' || found.pubkey === '') {
      console.log(`${relayName} | (introuvable dans la liste)`);
      continue;
    }
    const tmp = `/tmp/mullvad-scan-${relayName}.conf`;
    writeConfFile(tmp, buildScanConf({ privateKey, address, relayIp: found.ipv4, relayPubkey: found.pubkey }));
    const probed = runCapture('timeout', [
      '60',
      'podman',
      'run',
      '--rm',
      '--user',
      'root',
      '--cap-add',
      'NET_ADMIN',
      '--device',
      '/dev/net/tun',
      '--dns',
      paths.dns,
      '-v',
      `${tmp}:/cfg/wg0.conf:ro`,
      pickImage(),
      'sh',
      '-c',
      'wg-quick up /cfg/wg0.conf >/dev/null 2>&1 || exit 2\n' +
        // Node fetch only: the vpn image has no curl. redirect:'manual'
        // keeps the curl (no -L) semantics: the raw YouTube status.
        "node -e \"const run=async()=>{let ip='',code='000';try{const r=await fetch('https://api.ipify.org',{signal:AbortSignal.timeout(5000)});ip=(await r.text()).trim()}catch{} try{const r=await fetch('https://www.youtube.com',{redirect:'manual',signal:AbortSignal.timeout(6000)});code=String(r.status)}catch{} console.log(ip+'|'+code)};run()\"\n" +
        'wg-quick down wg0 >/dev/null 2>&1 || true',
    ]);
    const result = probed.stdout.replace(/\n+$/, '');
    const sep = result.lastIndexOf('|');
    const exitIp = sep >= 0 ? result.slice(0, sep) : result;
    const code = sep >= 0 ? result.slice(sep + 1) : result;
    const verdict = ['200', '301', '302', '303'].includes(code) ? '✅ PASS' : '❌ blacklisté';
    console.log(`${relayName} | ${exitIp} | ${code} | ${verdict}`);
    fs.rmSync(tmp, { force: true });
  }
  console.log('');
  console.log('Relais OK -> mise run mullvad init -i <adresse> -r <relais>');
  return 0;
}

function cmdStatus(): number {
  console.log('=== Environnement Mullvad ===');
  console.log(`MULLVAD_ACCOUNT: ${ACCOUNT !== '' ? 'défini' : 'NON défini (MULLVAD_ACCOUNT=<16 chiffres>)'}`);
  console.log(
    `Config WireGuard: ${fs.existsSync(paths.conf) ? `présente (${paths.conf})` : "absente — 'mise run mullvad init'"}`,
  );
  const appImage = runCapture('podman', ['image', 'exists', 'localhost/summarize-yt_app:latest']).status === 0;
  console.log(`Image projet: ${appImage ? 'construite' : "ABSENTE — 'mise run build'"}`);
  console.log(`Relais par défaut: ${RELAY}:${WG_PORT}`);
  console.log('');
  console.log('=== IP sortante actuelle (hôte, hors VPN) ===');
  const ip = runCapture('curl', ['-s', '--max-time', '10', 'https://api.ipify.org']);
  if (ip.status !== 0) die(`curl: IP de sortie illisible (exit ${String(ip.status)})`);
  console.log(ip.stdout);
  console.log('');
  console.log('=== Modes ===');
  console.log("  init    paire + wg0.conf (compte API, -i, ou interactif — idem 'mise run setup')");
  console.log('  test    IP de sortie + YouTube via le tunnel');
  console.log('  run -- <cmd...>   exécute <cmd> dans le container VPN');
  console.log('  dryrun  valide la plomberie container sans compte');
  return 0;
}

async function run(argv: string[]): Promise<number> {
  const { mode, rest } = splitTaskArgs(argv, process.env.usage_mode);
  switch (mode) {
    case 'run':
      return cmdRun(rest);
    case 'test':
      return cmdTest(rest);
    case 'init':
      return cmdInit();
    case 'scan':
      return cmdScan();
    case 'dryrun':
      return cmdDryrun();
    case 'status':
      return cmdStatus();
    default:
      die(`Mode inconnu: ${mode} (run|test|init|scan|dryrun|status)`);
  }
}

const argv = process.argv.slice(2);
const metrics = startMetrics('mullvad', argv);
let exitCode = 0;
try {
  exitCode = await run(argv);
} catch (error) {
  exitCode = 1;
  if (error instanceof Die) {
    if (error.message !== '') console.error(error.message);
  } else {
    console.error(error instanceof Error ? error.message : String(error));
  }
} finally {
  metrics.end(exitCode);
}
process.exit(exitCode);
