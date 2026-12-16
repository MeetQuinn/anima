import type { Command } from 'commander';
import { z } from 'zod';

import type { AgentMessageDirection, AgentMessageRecord } from '../../shared/messages.js';
import { cliError } from '../cli/cli-errors.js';
import { renderEnvelope, renderPageFooter } from '../messages/envelope.js';
import { messageServiceForAgent, normalizeSearchKeywords } from '../messages/message.service.js';
import { resolveToolAgentId } from './tool-context.js';

const MessageHistorySchema = z.object({
  before: z.string().optional(),
  channel: z.string().optional(),
  limit: z.coerce.number().int().positive().optional(),
  since: z.string().optional(),
  threadTs: z.string().trim().min(1).optional(),
});

type MessageHistoryInput = z.infer<typeof MessageHistorySchema>;

export interface MessageSearchCliInput {
  before?: string;
  channel?: string;
  keywords: string[];
  limit?: number;
  since?: string;
  threadTs?: string;
}

export function registerMessageHistoryCommands(program: Command): void {
  program
    .command('history')
    .description('Show one chronological timeline of recent received and sent conversation traffic.')
    .option('--limit <n>', 'max entries to return (default: 20; hard cap: 500)')
    .option('--before <cursor-or-iso>', 'continue with next_cursor, or filter before an ISO timestamp')
    .option('--since <iso>', 'only include entries at or after this ISO timestamp')
    .option('--channel <id-or-name>', 'only include entries from a channel, DM handle, or conversation id')
    .option('--thread-ts <id>', 'only include this thread and its root message; requires --channel')
    .action(async (_, command) => {
      const opts = MessageHistorySchema.parse(command.optsWithGlobals());
      await runMessageTimeline(opts);
    });

  program
    .command('inbox')
    .description('Show recent messages and wakes received by this agent.')
    .option('--limit <n>', 'max entries to return (default: 20; hard cap: 500)')
    .option('--before <cursor-or-iso>', 'continue with next_cursor, or filter before an ISO timestamp')
    .option('--since <iso>', 'only include entries at or after this ISO timestamp')
    .option('--channel <id-or-name>', 'only include entries from a channel, DM handle, or conversation id')
    .option('--thread-ts <id>', 'only include this thread and its root message; requires --channel')
    .action(async (_, command) => {
      const opts = MessageHistorySchema.parse(command.optsWithGlobals());
      await runMessageHistory('in', opts);
    });

  program
    .command('outbox')
    .description('Show recent messages, files, and reactions sent by this agent.')
    .option('--limit <n>', 'max entries to return (default: 20; hard cap: 500)')
    .option('--before <cursor-or-iso>', 'continue with next_cursor, or filter before an ISO timestamp')
    .option('--since <iso>', 'only include entries at or after this ISO timestamp')
    .option('--channel <id-or-name>', 'only include entries from a channel, DM handle, or conversation id')
    .option('--thread-ts <id>', 'only include this thread and its root message; requires --channel')
    .action(async (_, command) => {
      const opts = MessageHistorySchema.parse(command.optsWithGlobals());
      await runMessageHistory('out', opts);
    });
}

async function runMessageTimeline(opts: MessageHistoryInput): Promise<void> {
  validateThreadFilter(opts);
  const agentId = resolveToolAgentId({});
  if (!agentId) throw new Error('history requires current agent context');
  const page = await messageServiceForAgent(agentId).list({
    channel: opts.channel,
    threadTs: opts.threadTs,
    ...normalizeTimeWindow(opts),
    limit: opts.limit ?? 20,
    excludeRuntimePosts: true,
  });
  if (page.entries.length === 0) {
    console.log('History is empty.');
    return;
  }
  // Select the same recent page, then order its display by event time. Late
  // arrivals/backfills can be appended after messages with newer timestamps.
  const entries = [...page.entries].reverse().sort((a, b) =>
    Date.parse(a.timestamp) - Date.parse(b.timestamp));
  console.log(`History (${entries.length} entr${entries.length === 1 ? 'y' : 'ies'}, newest last)`);
  for (const entry of entries) console.log(formatTimelineEntry(entry));
  console.log(renderPageFooter({ hasMore: Boolean(page.nextCursor), nextCursor: page.nextCursor }));
}

async function runMessageHistory(direction: AgentMessageDirection, opts: MessageHistoryInput): Promise<void> {
  validateThreadFilter(opts);
  const agentId = resolveToolAgentId({});
  if (!agentId) throw new Error(`${direction === 'in' ? 'inbox' : 'outbox'} requires current agent context`);
  const page = await messageServiceForAgent(agentId).list({
    channel: opts.channel,
    threadTs: opts.threadTs,
    direction,
    ...normalizeTimeWindow(opts),
    limit: opts.limit ?? 20,
    excludeRuntimePosts: true,
  });
  const title = direction === 'in' ? 'Inbox' : 'Outbox';
  if (page.entries.length === 0) {
    console.log(`${title} is empty.`);
    return;
  }
  console.log(`${title} (${page.entries.length} entr${page.entries.length === 1 ? 'y' : 'ies'}, newest first)`);
  for (const entry of page.entries) console.log(formatHistoryEntry(entry));
  console.log(renderPageFooter({ hasMore: Boolean(page.nextCursor), nextCursor: page.nextCursor }));
}

export async function runMessageSearch(opts: MessageSearchCliInput): Promise<void> {
  validateThreadFilter(opts);
  const agentId = resolveToolAgentId({});
  if (!agentId) throw new Error('message search requires current agent context');
  const keywords = normalizeSearchKeywords(opts.keywords);
  if (keywords.length === 0) throw new Error('message search requires at least one keyword');
  const page = await messageServiceForAgent(agentId).search({
    channel: opts.channel,
    threadTs: opts.threadTs,
    keywords,
    ...normalizeTimeWindow(opts),
    limit: opts.limit ?? 20,
    excludeRuntimePosts: true,
  });
  if (page.entries.length === 0) {
    console.log('Message search found no matches in this agent-visible history.');
    return;
  }
  console.log(`Message search (${page.entries.length} match${page.entries.length === 1 ? '' : 'es'}, newest first)`);
  for (const entry of page.entries) console.log(formatSearchEntry(entry, keywords));
  console.log(renderPageFooter({ hasMore: Boolean(page.nextCursor), nextCursor: page.nextCursor }));
}

function validateThreadFilter(opts: { channel?: string; threadTs?: string }): void {
  if (opts.threadTs && !opts.channel?.trim()) {
    throw cliError({
      code: 'input.missing_channel',
      hint: 'Pass --channel together with --thread-ts so the thread is scoped to one conversation.',
      retryable: false,
    });
  }
}

function normalizeTimeWindow(opts: MessageHistoryInput): { before?: string; since?: string } {
  return {
    ...(opts.before ? { before: opts.before.startsWith('c1.') ? opts.before : normalizeIsoCursor(opts.before, '--before') } : {}),
    ...(opts.since ? { since: normalizeIsoCursor(opts.since, '--since') } : {}),
  };
}

function normalizeIsoCursor(value: string, flag: string): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) throw new Error(`${flag} must be an ISO timestamp`);
  return date.toISOString();
}

function formatSearchEntry(entry: AgentMessageRecord, keywords: string[]): string {
  return `${entryEnvelope(entry, { direction: true })} ${entryLead(entry)} ${snippet(entry.text, keywords)}`;
}

function formatTimelineEntry(entry: AgentMessageRecord): string {
  const marker = entry.direction === 'in' ? 'IN' : 'OUT';
  return `${entryEnvelope(entry, { direction: true })} ${marker} ${entryLead(entry)} ${oneLineText(entry.text)}`;
}

function formatHistoryEntry(entry: AgentMessageRecord): string {
  return `${entryEnvelope(entry, { direction: false })} ${entryLead(entry)} ${oneLineText(entry.text)}`;
}

function entryEnvelope(entry: AgentMessageRecord, opts: { direction: boolean }): string {
  const surface = surfaceLabel(entry);
  return renderEnvelope([
    { key: 'time', value: entry.timestamp },
    { key: 'direction', value: opts.direction ? entry.direction : undefined },
    { key: 'channel', value: surface },
    { key: 'channel_id', value: entry.channelId === surface ? undefined : entry.channelId },
    { key: 'thread_ts', value: entry.threadTs },
    { key: 'message_ts', value: entry.messageTs },
  ]);
}

function entryLead(entry: AgentMessageRecord): string {
  return entry.direction === 'in' ? `${entry.actor ?? 'Unknown'}:` : `${outboxVerb(entry)}:`;
}

function snippet(text: string, keywords: string[]): string {
  const normalized = text.replace(/\r?\n/g, ' ').replace(/\s+/g, ' ').trim();
  if (normalized.length <= 240) return normalized;
  const lower = normalized.toLowerCase();
  const firstMatch = keywords
    .map((keyword) => lower.indexOf(keyword.toLowerCase()))
    .filter((index) => index >= 0)
    .sort((a, b) => a - b)[0] ?? 0;
  const start = Math.max(0, Math.min(firstMatch - 80, normalized.length - 240));
  const end = Math.min(normalized.length, start + 240);
  return `${start > 0 ? '...' : ''}${normalized.slice(start, end)}${end < normalized.length ? '...' : ''}`;
}

function outboxVerb(entry: AgentMessageRecord): string {
  if (entry.kind === 'file') return 'sent file';
  if (entry.kind === 'reaction') {
    const reaction = entry.reaction;
    if (!reaction) return 'reacted';
    return `${reaction.action === 'removed' ? 'removed reaction' : 'reacted'} :${reaction.name}:`;
  }
  if (entry.kind === 'message' && entry.threadTs) return 'replied';
  return 'sent';
}

function surfaceLabel(entry: AgentMessageRecord): string | undefined {
  if (entry.dmHandle) return `@${entry.dmHandle.replace(/^@/, '')}`;
  if (entry.channelKind === 'dm') {
    const raw = entry.channelDisplayName?.replace(/^DM with /i, '');
    if (raw && raw !== entry.channelDisplayName) return raw.startsWith('@') ? raw : `@${raw}`;
    return entry.dmUserId ?? 'DM';
  }
  if (entry.channelName) return `#${entry.channelName.replace(/^#/, '')}`;
  if (entry.channelDisplayName) return entry.channelDisplayName.startsWith('#')
    ? entry.channelDisplayName
    : `#${entry.channelDisplayName.replace(/^#/, '')}`;
  return entry.channelId;
}

function oneLineText(text: string): string {
  const normalized = text.replace(/\r?\n/g, '\\n').trim();
  if (normalized.length <= 1000) return normalized;
  return `${normalized.slice(0, 997)}...`;
}
