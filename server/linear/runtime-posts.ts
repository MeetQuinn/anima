import { activityServiceForAgent } from '../activities/activity.service.js';
import { errorMessage } from '../ids.js';
import { messageServiceForAgent } from '../messages/message.service.js';
import type { LinearStore } from '../storage/schema/linear.store.js';

/**
 * Records an activity the runtime itself posted to a Linear session (acknowledgement, status,
 * Stop or failure notice) the way the agent's own replies are recorded: an audited effect
 * projected into the message ledger, marked as the runtime's. Linear already accepted the post,
 * so a local write failure only degrades the record.
 */
export async function recordRuntimePost(agentId: string, store: LinearStore, post: {
  sessionId: string; activityId: string; kind: string; body: string; ephemeral: boolean;
}): Promise<void> {
  try {
    const issue: { issueId?: string; issueKey?: string; issueTitle?: string; issueUrl?: string } = {};
    const receipts = Object.values((await store.read()).receipts)
      .filter((r) => r.sessionId === post.sessionId)
      .sort((a, b) => a.receivedAt.localeCompare(b.receivedAt));
    for (const receipt of receipts) {
      for (const field of ['issueId', 'issueKey', 'issueTitle', 'issueUrl'] as const) {
        if (receipt[field]) issue[field] = receipt[field];
      }
    }
    const payload: Record<string, unknown> = {
      tool: 'anima.runtime.linear', effect: 'linear.activity.create', status: 'completed', postedBy: 'runtime',
      platform: 'linear', channelKind: issue.issueId ? 'linear_issue' : 'linear_session',
      channel: issue.issueId ?? post.sessionId, threadTs: post.sessionId,
      kind: post.kind, text: post.body, messageId: post.activityId, ephemeral: post.ephemeral,
    };
    if (issue.issueKey) payload.issueKey = issue.issueKey;
    if (issue.issueTitle) payload.issueTitle = issue.issueTitle;
    if (issue.issueUrl) payload.permalink = issue.issueUrl;
    const activity = await activityServiceForAgent(agentId).record({ type: 'external.effect.completed', payload });
    await messageServiceForAgent(agentId).recordOutboxActivity(activity);
  } catch (error) {
    console.warn(`Linear accepted a runtime activity; its local record failed: ${errorMessage(error)}`);
  }
}
