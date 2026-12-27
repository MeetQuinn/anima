import { spawn } from 'node:child_process';

export interface CommandResult {
  status: number | null;
  stderr: string;
  stdout: string;
}

/**
 * Run a service manager command (launchctl, systemctl) and collect its output.
 *
 * Waits for `close`, not `exit`: Node can report `exit` while output is still in
 * the pipe. A status read cut short that way has no pid, which looks the same as
 * a service that stopped.
 */
export function runCommand(command: string, args: string[]): Promise<CommandResult> {
  return new Promise((resolveRun, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
    });
    child.once('error', reject);
    child.once('close', (status) => {
      resolveRun({ status, stderr, stdout });
    });
  });
}
