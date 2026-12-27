import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

/**
 * Whether the worker that claimed an item can still be running. A worker id ends in its
 * process id. After a reboot or a container restart another process often has that pid,
 * so a process that started after the claim is not the worker.
 */
export function isWorkerAlive(workerId: string, claimedAt?: string): boolean {
  const pid = Number.parseInt(workerId.split(':').at(-1) ?? '', 10);
  if (!Number.isFinite(pid) || pid <= 0) return true;
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  const claimedAtMs = claimedAt ? Date.parse(claimedAt) : Number.NaN;
  const startedAtMs = Number.isNaN(claimedAtMs) || pid === process.pid ? undefined : processStartedAtMs(pid);
  return startedAtMs === undefined || startedAtMs <= claimedAtMs;
}

/** Undefined when the system doesn't say. */
export function processStartedAtMs(pid: number): number | undefined {
  try {
    if (process.platform === 'linux') {
      // Counted from this process, because in a container the time since boot can be the host's.
      const startedAtMs = performance.timeOrigin + (startTicks(pid) - startTicks('self')) * 10;
      return Number.isFinite(startedAtMs) ? startedAtMs : undefined;
    }
    const startedAtMs = Date.parse(execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], {
      encoding: 'utf8',
      env: { ...process.env, LC_ALL: 'C' },
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 2_000,
    }));
    return Number.isNaN(startedAtMs) ? undefined : startedAtMs;
  } catch {
    return undefined;
  }
}

/** Field 22 of /proc/<pid>/stat, in hundredths of a second. The name in field 2 may contain spaces. */
function startTicks(pid: number | 'self'): number {
  const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
  return Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]);
}
