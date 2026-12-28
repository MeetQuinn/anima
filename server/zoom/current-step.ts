import type { Activity } from '../../shared/activity.js';
import { activityServiceForAgent } from '../activities/activity.service.js';

// Provider events sit between the steps, so look back a little.
const recentRecords = 100;
// Outside a turn the agent has no step under way.
const turnEdges = ['runtime.started', 'runtime.completed', 'runtime.failed', 'runtime.aborted'];

// A step in the agent's own words, or the file or page it opened. Raw commands stay out:
// nobody would say one aloud, and one can hold what isn't meant for a meeting.
function describe({ type, payload = {} }: Activity) {
  const { target, command, eventType } = payload;
  if (type === 'runtime.event' && typeof eventType === 'string' && eventType.endsWith('.compact.started')) {
    return 'Condensing your memory of earlier work. This takes a minute or two.';
  }
  if (type === 'tool.call.started' && typeof target === 'string' && target && target !== command) return target;
}

/** The last step the agent began in its current turn, and when. Activity doesn't record when one ends. */
export async function currentStep(agentId: string) {
  const records = await activityServiceForAgent(agentId).readLastN(recentRecords);
  for (const record of records.reverse()) {
    if (turnEdges.includes(record.type)) return;
    const text = describe(record);
    if (text) return { text, startedAt: record.createdAt };
  }
}
