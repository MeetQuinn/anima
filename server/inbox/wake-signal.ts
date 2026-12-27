import { EventEmitter } from 'node:events';
import { constants } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PATH_SAFE_ID } from '../../shared/path-ids.js';
import { resolveAnimaHome } from '../anima-home.js';

const emitter = new EventEmitter();
export const WAKE_FILE_PREFIX = 'wake.';

function wakeKey(agentId: string): string {
  // A listener in another home must not suppress a cross-process wake.
  return `wake:${resolveAnimaHome()}\0${agentId}`;
}

export function onWake(agentId: string, listener: () => void): () => void {
  const key = wakeKey(agentId);
  emitter.on(key, listener);
  return () => emitter.off(key, listener);
}

// The host's directory watcher must never write another notification.
export function signalLocalWake(agentId: string): boolean {
  return emitter.emit(wakeKey(agentId));
}

export async function signalWake(agentId: string, logger: { warn(message: string): void }): Promise<void> {
  if (signalLocalWake(agentId) || !PATH_SAFE_ID.test(agentId)) return;

  // Overwrite one byte per agent in the directory the runtime already watches.
  // Only the queue carries work. Its regular poll recovers any missed events.
  const path = join(resolveAnimaHome(), 'run', WAKE_FILE_PREFIX + agentId);
  try {
    await writeFile(path, '1', {
      mode: 0o600,
      flag: constants.O_WRONLY | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    });
  } catch (error) {
    // No host yet is normal. A failed hint must never fail a durable enqueue.
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'ENOENT') logger.warn(`Wake for ${agentId} fell back to polling (${code}).`);
  }
}
