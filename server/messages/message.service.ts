import type { Activity } from '../../shared/activity.js';
import type {
  AgentMessageAfterPage,
  AgentMessageDirection,
  AgentMessageHistoryPage,
  AgentMessageRecord,
} from '../../shared/messages.js';
import { normalizeHistoryLimit } from '../../shared/messages.js';
import type { InboxItem } from '../../shared/inbox.js';
import { MessageStore } from '../storage/schema/message.store.js';
import { messageFromActivity, messageFromInboxItem } from './message.projection.js';

export interface MessageListInput {
  before?: string;
  cursor?: string;
  channel?: string;
  direction?: AgentMessageDirection;
  limit?: number;
  since?: string;
  threadTs?: string;
  /** Leave out the runtime's own Linear session posts. The agent's history commands set this. */
  excludeRuntimePosts?: boolean;
}

export interface MessageAfterInput extends MessageListInput {
  after: string;
}

export interface MessageSearchInput {
  before?: string;
  cursor?: string;
  channel?: string;
  keywords: string[];
  limit?: number;
  since?: string;
  threadTs?: string;
  excludeRuntimePosts?: boolean;
}

export class MessageService {
  constructor(
    agentId: string,
    private readonly store: MessageStore = new MessageStore(agentId),
  ) {}

  async recordInboxItem(item: InboxItem): Promise<{ inserted: boolean; record: AgentMessageRecord } | undefined> {
    const message = messageFromInboxItem(item);
    if (!message) return undefined;
    const result = await this.store.appendIfAbsent(message);
    return { inserted: result.inserted, record: message };
  }

  async recordOutboxActivity(activity: Activity): Promise<AgentMessageRecord | undefined> {
    const message = messageFromActivity(activity);
    if (!message) return undefined;
    await this.store.appendIfAbsent(message);
    return message;
  }

  async list(input: MessageListInput = {}): Promise<AgentMessageHistoryPage> {
    const limit = normalizeHistoryLimit(input.limit);
    return this.store.readPage({ ...input, limit, matchesKeywords: messageMatchesKeywords });
  }

  async listAfter(input: MessageAfterInput): Promise<AgentMessageAfterPage> {
    const limit = normalizeHistoryLimit(input.limit);
    return this.store.readAfter({ ...input, limit, matchesKeywords: messageMatchesKeywords });
  }

  /** `fold` over the whole history, one result per log file, oldest first. */
  async foldHistory<R>(name: string, fold: (records: AgentMessageRecord[]) => R): Promise<R[]> {
    return this.store.foldSegments(name, fold);
  }

  /** When the agent last received or sent a message. The runtime's own Linear posts do not count. */
  async latestMessageAt(): Promise<string | undefined> {
    return (await this.store.readNewestOwn())?.timestamp;
  }

  async search(input: MessageSearchInput): Promise<AgentMessageHistoryPage> {
    const keywords = normalizeSearchKeywords(input.keywords);
    if (keywords.length === 0) return { entries: [], nextCursor: null };
    const limit = normalizeHistoryLimit(input.limit);
    return this.store.readPage({ ...input, keywords, limit, matchesKeywords: messageMatchesKeywords });
  }

  hasInboxItem(itemId: string): Promise<boolean> {
    return this.store.hasMessageId(`msg_inbox:${itemId}`);
  }

  /** Whether the item's row is in the window `recordInboxItem` dedupes against. */
  hasRecentInboxItem(itemId: string): Promise<boolean> {
    return this.store.hasRecentMessageId(`msg_inbox:${itemId}`);
  }
}

export function messageServiceForAgent(agentId: string): MessageService {
  return new MessageService(agentId);
}

export function normalizeSearchKeywords(keywords: string[]): string[] {
  return keywords
    .flatMap((keyword) => keyword.split(/\s+/g))
    .map((keyword) => keyword.trim().toLowerCase())
    .filter(Boolean);
}

function messageMatchesKeywords(entry: AgentMessageRecord, keywords: string[]): boolean {
  const haystack = [
    entry.actor,
    entry.actorDisplayName,
    entry.actorHandle,
    entry.channelDisplayName,
    entry.channelId,
    entry.channelKind,
    entry.channelName,
    entry.dmHandle,
    entry.dmUserId,
    entry.issueKey,
    entry.issueTitle,
    entry.messageTs,
    entry.platform,
    entry.reminderId,
    entry.reminderTitle,
    entry.text,
    entry.threadTs,
  ]
    .filter((value): value is string => Boolean(value))
    .join('\n')
    .toLowerCase();
  return keywords.every((keyword) => haystack.includes(keyword));
}
