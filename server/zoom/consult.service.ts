import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';

import { wakeQueueServiceForAgent } from '../inbox/wake-queue.service.js';
import { zoomReplyStore } from '../storage/schema/zoom.store.js';

export async function pendingZoomConsult(agentId: string, id: string) {
  const current = await zoomReplyStore(agentId).read();
  return current.id === id && (current.expires ?? 0) > Date.now() && current.reply === undefined;
}

export async function settleZoomConsult(agentId: string, id: string, text: string | undefined) {
  // Only an explicitly addressed final answer may be played to the entire room.
  const reply = text?.trim().match(/^<zoom_reply>([\s\S]*?)<\/zoom_reply>$/)?.[1]?.trim();
  await zoomReplyStore(agentId).update((current) =>
    current.id === id && current.reply === undefined ? { ...current, reply: reply || null } : current);
}

export async function consultZoomAgent({ agentId, text, signal }: {
  agentId: string; text: string; signal: AbortSignal;
}): Promise<string> {
  signal.throwIfAborted();
  if (!text.trim()) throw new Error('Missing meeting question');
  const queue = wakeQueueServiceForAgent(agentId);
  const store = zoomReplyStore(agentId);
  const id = 'zoom:' + randomUUID();
  const now = new Date().toISOString();
  const expires = Date.now() + 45_000;
  let settled = false;
  await store.write({ id, expires });
  try {
    signal.throwIfAborted();
    await queue.enqueue({
      kind: 'zoom_consult', id, receivedAt: now, text,
      handling: { createdAt: now, updatedAt: now, status: 'queued' },
    });
    while (Date.now() < expires) {
      await wait(120, undefined, { signal });
      const result = await store.read();
      if (result.id !== id) break;
      if (result.reply !== undefined) {
        settled = true;
        if (!result.reply) throw new Error('Missing spoken reply');
        return result.reply;
      }
    }
    throw new Error('Meeting question expired');
  } finally {
    await store.update((current) => current.id === id ? {} : current);
    if (!settled && !await queue.withdrawQueued(id)) {
      // The worker may have finished between our read and the stop request.
      await queue.requestStop(id).catch(() => undefined);
    }
  }
}
