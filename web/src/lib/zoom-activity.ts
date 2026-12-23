import type { MeetingActivityRequest, MeetingActivitySummary, ZoomActivity, ZoomConversation } from '@shared/meeting';
import type { ZoomActivityFeed } from '@/api/zoom';
import type { ZoomMeetingState } from '@shared/zoom';
import type { Step } from './activity-timeline';

export const zoomConversationId = (meetingId: string) => 'zoom:' + meetingId;

export const meetingStates: Record<ZoomMeetingState, string> = {
  joining: 'Joining Zoom…',
  waiting_room: 'Waiting in the lobby',
  waiting_permission: 'Waiting for host permission',
  connecting: 'Connecting voice…',
  speaking: 'Joined · Voice connected',
  leaving: 'Leaving Zoom…',
  leave_failed: 'Could not confirm exit',
};

export function transcriptLabel(meeting: ZoomConversation) {
  if ('state' in meeting) return meeting.state === 'speaking' ? 'Live transcript' : null;
  return {
    not_saved: 'No transcript saved', saved: 'Transcript saved',
    unavailable: 'Transcript unavailable', partial: 'Partial transcript',
  }[meeting.transcript];
}

export function meetingDuration(start: string, end: string) {
  const seconds = Math.max(0, Math.round((Date.parse(end) - Date.parse(start)) / 1000));
  if (seconds < 60) return `${seconds} sec`;
  const minutes = Math.floor(seconds / 60);
  return seconds % 60 ? `${minutes} min ${seconds % 60} sec` : `${minutes} min`;
}

export interface ZoomTurn {
  request?: MeetingActivityRequest;
  id: string;
  createdAt: string;
  steps: Step[];
}

export interface ZoomGroup {
  meeting: ZoomActivity | MeetingActivitySummary;
  turns: ZoomTurn[];
  steps: Step[];
}

// Only the inbox owner can move a step out of its normal timeline slot.
// A Slack turn steered by a meeting can still have unrelated tool calls.
export function groupZoomActivity(feed: ZoomActivityFeed | undefined, steps: Step[]) {
  const groups: ZoomGroup[] = [];
  const owners = new Map<string, Step[]>();
  if (!feed) return { groups, remaining: steps, owners };
  const meetings = feed.active ? [feed.active, ...feed.meetings] : feed.meetings;
  for (const meeting of meetings) {
    if (owners.has('meeting-joined:' + meeting.id)) continue;
    const group: ZoomGroup = { meeting, turns: [], steps: [] };
    owners.set('meeting-joined:' + meeting.id, group.steps);
    owners.set('meeting-ended:' + meeting.id, group.steps);
    for (const request of meeting.requests ?? []) {
      const turn: ZoomTurn = { request, id: request.id, createdAt: request.createdAt, steps: [] };
      group.turns.push(turn);
      owners.set('zoom:' + request.id, turn.steps);
    }
    groups.push(group);
  }
  if (!groups.length) return { groups, remaining: steps, owners };
  const remaining: Step[] = [];
  for (const step of steps) {
    const id = step.activity.payload?.itemId;
    if (typeof id !== 'string') {
      remaining.push(step);
      continue;
    }
    let target = owners.get(id);
    // Older visits only recorded the attendance window. A Zoom-only item can
    // belong to one such visit, never infer a question or a spoken answer.
    if (!target && /^zoom:req_[a-f0-9]{32}$/.test(id)) {
      const matches = groups.filter(({ meeting }) =>
        'endedAt' in meeting && !meeting.requests &&
        meeting.startedAt <= step.timestamp && step.timestamp <= meeting.endedAt);
      if (matches.length === 1) {
        target = [];
        owners.set(id, target);
        matches[0]!.turns.push({ id, createdAt: step.timestamp, steps: target });
      }
    }
    if (!target) remaining.push(step);
    else if (step.activity.type !== 'runtime.completed') target.push(step);
  }
  return { groups, remaining, owners };
}
