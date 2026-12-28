import type { Activity } from '../../shared/activity.js';
import { activityServiceForAgent } from '../activities/activity.service.js';

// Provider events sit between the steps, so look back a little.
const recentRecords = 40;

// A step in the agent's own words, or the file or page it opened. Raw commands stay out:
// nobody would say one aloud, and one can hold what isn't meant for a meeting.
function describe({ type, payload = {} }: Activity) {
  const { target, command, eventType } = payload;
  if (type === 'runtime.event' && typeof eventType === 'string' && eventType.endsWith('.compact.started')) {
    return 'Condensing your memory of earlier work. This takes a minute or two.';
  }
  if (type === 'tool.call.started' && typeof target === 'string' && target && target !== command) return target;
}

/** What the agent has been doing since a moment, or nothing if it has not started a step yet. */
export async function currentStep(agentId: string, since: string) {
  const records = await activityServiceForAgent(agentId).readLastN(recentRecords);
  for (const record of records.reverse()) {
    if (record.createdAt < since) return;
    const step = describe(record);
    if (step) return step;
  }
}
