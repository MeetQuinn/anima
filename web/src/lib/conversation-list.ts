import type { AgentChannelSummary } from '@shared/messages';
import type { ZoomConversation } from '@shared/meeting';

export type Conversation = AgentChannelSummary | {
  platform: 'zoom'; kind: 'meeting'; id: string; meeting: ZoomConversation; lastActivityAt: string;
};

// Slack names a group DM after everyone in it: "mpdm-nora--milo--iris-1".
// A reader looks for the people, and knows whose page this is.
export function groupDmPeople(name: string | undefined, self?: string): string | undefined {
  const match = /^mpdm-(.+)-\d+$/.exec(name ?? '');
  if (!match) return undefined;
  const people = match[1]!.split('--');
  const own = self?.replace(/^@/, '').toLowerCase();
  const others = people.filter((person) => person !== own);
  return (others.length ? others : people).join(', ');
}

export function conversationName(conversation: Conversation, self?: string): string {
  if (conversation.platform === 'zoom') return conversation.meeting.title || 'Zoom meeting';
  if (conversation.platform === 'linear') {
    return [conversation.issueKey, conversation.issueTitle].filter(Boolean).join(' ') || 'Linear session';
  }
  return groupDmPeople(conversation.name, self) ?? conversation.name ?? conversation.id;
}

export function filterConversations(conversations: Conversation[], query: string, self?: string): Conversation[] {
  const words = query.toLowerCase().replace(/[#@]/g, '').split(/\s+/).filter(Boolean);
  if (!words.length) return conversations;
  return conversations.filter((conversation) => {
    const name = conversationName(conversation, self).toLowerCase();
    return words.every((word) => name.includes(word));
  });
}
