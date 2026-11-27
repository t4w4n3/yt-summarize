// Security gate — TypeScript port of .mise/tasks/security.sh.
// Runs every security static analysis (pnpm audit, Trivy, Gitleaks) and
// collects the statuses: one failing check does not stop the others.
import { spawnSync } from 'node:child_process';

export interface SecurityCommand {
  label: string;
  command: string;
  args: string[];
}

/** The security commands in order (gitleaks scans the repo root). */
export function securityCommands(root: string): SecurityCommand[] {
  return [
    {
      label: '── pnpm audit --audit-level=low (dependency advisories)',
      command: 'pnpm',
      args: ['audit', '--audit-level=low'],
    },
    {
      label: '── trivy fs (vulns + secrets + misconfig, all severities)',
      command: 'trivy',
      args: [
        'fs',
        '--scanners',
        'vuln,misconfig,secret',
        '--severity',
        'UNKNOWN,LOW,MEDIUM,HIGH,CRITICAL',
        '--exit-code',
        '1',
        // --ignore-unfixed: vulnerabilities without a published fix would make the gate permanently red.
        // --skip-dirs: gitignored artefacts (e2e traces, stryker, dev data) — avoids a race
        // test-e2e ↔ trivy when hk runs everything in parallel (stat on a file being deleted).
        '--ignore-unfixed',
        '--skip-dirs',
        'test-results',
        '--skip-dirs',
        '.stryker-tmp',
        '--skip-dirs',
        '.local',
        '--skip-dirs',
        'e2e/.tmp',
        '--skip-dirs',
        'playwright-report',
        '.',
      ],
    },
    { label: '── gitleaks dir (secrets in the working tree)', command: 'gitleaks', args: ['dir', '--no-banner', root] },
    { label: '── gitleaks git (secrets in commit history)', command: 'gitleaks', args: ['git', '--no-banner', root] },
  ];
}

export interface SecurityDeps {
  run: (command: string, args: string[]) => number;
  print: (line: string) => void;
  printErr: (line: string) => void;
}

/** Runs every check; returns 1 when any failed, 0 when all passed. */
export function runSecurity(root: string, deps: SecurityDeps): number {
  let status = 0;
  for (const entry of securityCommands(root)) {
    deps.print(entry.label);
    if (deps.run(entry.command, entry.args) !== 0) status = 1;
  }
  if (status !== 0) {
    deps.printErr('security FAILED (see output above)');
    return 1;
  }
  deps.print('all security checks passed');
  return 0;
}

/** Real deps for the mise task (scanners as subprocesses, inherited stdio). */
export function createDefaultDeps(root: string): SecurityDeps {
  return {
    run: (command, args) => spawnSync(command, args, { cwd: root, stdio: 'inherit' }).status ?? 1,
    print: (line) => console.log(line),
    printErr: (line) => console.error(line),
  };
}
