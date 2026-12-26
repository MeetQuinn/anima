import zoomMark from '@/assets/connections/zoom.svg';
import type { ActivityFeedItem, SurfaceChip } from './activity-feed';
import type { TranscriptFragment, ZoomConversation } from '@shared/meeting';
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
  leave_failed: 'Couldn’t confirm exit',
};

export function transcriptLabel(meeting: ZoomConversation) {
  if ('state' in meeting) return meeting.state === 'speaking' ? 'Live conversation' : null;
  return {
    not_saved: 'No conversation saved', saved: 'Conversation saved',
    unavailable: 'Conversation unavailable', partial: 'Partial conversation',
  }[meeting.transcript];
}

export function meetingDuration(start: string, end: string) {
  const seconds = Math.max(0, Math.round((Date.parse(end) - Date.parse(start)) / 1000));
  if (seconds < 60) return `${seconds} sec`;
  const minutes = Math.floor(seconds / 60);
  return seconds % 60 ? `${minutes} min ${seconds % 60} sec` : `${minutes} min`;
}

// One turn per person, however many breaths it took.
function turns(lines: Pick<TranscriptFragment, 'speakerId' | 'speakerName' | 'medium' | 'text'>[]) {
  const said: { key: string; name: string; unknown: boolean; text: string; medium?: 'chat' }[] = [];
  for (const { speakerId, speakerName, medium, text } of lines) {
    const key = `${medium ?? 'voice'}:${speakerId ?? speakerName ?? ''}`;
    const last = said.at(-1);
    if (medium !== 'chat' && last?.key === key) last.text += ` ${text}`;
    else said.push({ key, name: speakerName ?? 'Room', unknown: !speakerName, text, ...(medium ? { medium } : {}) });
  }
  return said;
}

// A meeting on the timeline. What it asked of the agent and what the agent
// answered are messages; coming and going is a system line. The work in between
// is ordinary steps, already in the stream at their own time, and what people
// said to each other stays in the conversation the lines lead to.
export function zoomTimelineItems(
  feed: ZoomActivityFeed | undefined, steps: Step[], agentId: string, faces?: Map<string, string>,
): ActivityFeedItem[] {
  if (!feed) return [];
  const items: ActivityFeedItem[] = [];
  const lastStep = new Map<unknown, string>();
  for (const { activity, timestamp } of steps) {
    const id = activity.payload?.itemId;
    if (timestamp > (lastStep.get(id) ?? '')) lastStep.set(id, timestamp);
  }
  const seen = new Set<string>();
  for (const meeting of feed.active ? [feed.active, ...feed.meetings] : feed.meetings) {
    if (seen.has(meeting.id)) continue;
    seen.add(meeting.id);
    const title = meeting.title || 'Zoom meeting';
    const channelId = zoomConversationId(meeting.id);
    const surface: SurfaceChip = { kind: 'channel', label: title, channelId, platform: 'zoom' };
    const line = (timestamp: string, body: string, meta?: string) => items.push({
      kind: 'system-event', eventKind: 'zoom', label: 'Zoom', body, timestamp, ...(meta ? { meta } : {}),
      href: `/agents/${agentId}/channels?c=${encodeURIComponent(channelId)}`,
    });
    if ('endedAt' in meeting) {
      line(meeting.startedAt, `Joined ${title}`);
      line(meeting.endedAt, `Left ${title}`, [
        meetingDuration(meeting.startedAt, meeting.endedAt),
        meeting.transcript === 'not_saved' ? '' : transcriptLabel(meeting),
      ].filter(Boolean).join(' · '));
    } else if (meeting.state === 'speaking') line(meeting.startedAt, `Joined ${title}`);
    else line(meeting.startedAt, meetingStates[meeting.state], title);
    for (const { id, createdAt, state, heard, question, reply, replyMedium, repliedAt } of meeting.requests ?? []) {
      // Whoever spoke last made the request. The rest led up to it.
      const before = turns(heard ?? (question ? [{ text: question }] : []));
      const asked = before.pop();
      if (asked) items.push({
        kind: 'message-in', timestamp: createdAt, surface,
        before: before.map(({ name, text, medium }) => ({ name, text, ...(medium ? { medium } : {}) })),
        avatarUrl: asked.unknown ? zoomMark : faces?.get(asked.name),
        ...(asked.medium ? { medium: asked.medium } : {}),
        message: {
          direction: 'in', kind: 'message', messageId: id, platform: 'zoom', channelId, actorDisplayName: asked.name,
          source: { kind: 'inbox', id: `zoom:${id}` }, text: asked.text, timestamp: createdAt,
        },
      });
      // Older meetings didn't keep the time of an answer. It closes the work on the question.
      const answered = repliedAt ?? new Date(Date.parse(lastStep.get(`zoom:${id}`) ?? createdAt) + 1).toISOString();
      if (reply) items.push({
        kind: 'message-out', text: reply, platform: 'zoom', timestamp: answered, surface, isEdit: false,
        ...(replyMedium ? { medium: replyMedium } : {}),
      });
      else if (state === 'unanswered') line(answered, 'No reply confirmed');
    }
  }
  return items;
}
