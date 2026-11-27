// Shared runner for the long-lived local servers (app + worker).
// Spawns `node <entry>` with inherited stdio and forwards SIGINT/SIGTERM
// to the child, so a signal sent to this process alone (timeout, kill,
// mise) stops the server instead of orphaning it. spawnSync cannot do
// this: it blocks the event loop, so no signal handler can run while it
// waits and the child survives the parent holding the port / the DB.
import { spawn } from 'node:child_process';
import { constants } from 'node:os';

/** Shell-style exit code for a child killed by `signal` (128 + signo). */
export function exitCodeForSignal(signal: string): number {
  const signo = (constants.signals as Record<string, number>)[signal];
  return 128 + (signo ?? 0);
}

/** Runs `node <entry>` until it exits; resolves with its exit code. */
export function runNodeServer(entry: string, env: Record<string, string>, cwd: string): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn('node', [entry], { cwd, stdio: 'inherit', env: { ...process.env, ...env } });
    const forward = (signal: NodeJS.Signals): void => {
      child.kill(signal);
    };
    const onSigint = (): void => forward('SIGINT');
    const onSigterm = (): void => forward('SIGTERM');
    process.on('SIGINT', onSigint);
    process.on('SIGTERM', onSigterm);
    let settled = false;
    const finish = (code: number): void => {
      if (settled) return;
      settled = true;
      process.off('SIGINT', onSigint);
      process.off('SIGTERM', onSigterm);
      resolve(code);
    };
    child.on('error', () => finish(1));
    child.on('close', (code, signal) => {
      if (code !== null) finish(code);
      else if (signal !== null) finish(exitCodeForSignal(signal));
      else finish(1);
    });
  });
}
