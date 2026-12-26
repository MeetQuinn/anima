import { EventEmitter } from 'node:events';
import { constants } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PATH_SAFE_ID } from '../../shared/path-ids.js';
import { resolveAnimaHome } from '../anima-home.js';

const emitter = new EventEmitter();

export function signalWake(agentId: string): boolean {
  // Agent IDs can be reserved EventEmitter names, including "error".
  return emitter.emit('wake:' + agentId);
}

export const MEETING_WAKE_PREFIX = 'meeting-wake.';

// The web process owns the meeting. The agent process already watches run/.
// Overwrite one byte per agent, regardless of how many requests are in flight.
// The queue alone carries the work and the worker's poll recovers missed events.
export async function notifyMeetingWorker(agentId: string): Promise<void> {
  if (!PATH_SAFE_ID.test(agentId)) return;
  const path = join(resolveAnimaHome(), 'run', MEETING_WAKE_PREFIX + agentId);
  await writeFile(path, '1', {
    mode: 0o600,
    flag: constants.O_WRONLY | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  });
}

export function onWake(agentId: string, listener: () => void): () => void {
  const key = 'wake:' + agentId;
  emitter.on(key, listener);
  return () => emitter.off(key, listener);
}
