import type { Command } from 'commander';
import { z } from 'zod';

import { runMessageRead } from './message-read.js';
import { normalizeChatTargetOptions } from './chat-target-options.js';
import { runMessageReact } from './reactions.js';
import {
  runMessageSend,
  runMessageUpdate,
} from './messages.js';
import { runMessageSearch } from './message-history-cli.js';

const MessageReadSchema = z.object({
  after: z.string().optional(),
  around: z.string().optional(),
  before: z.string().optional(),
  chatId: z.string().optional(),
  channel: z.string().optional(),
  cursor: z.string().optional(),
  inclusive: z.boolean().optional(),
  latest: z.string().optional(),
  limit: z.coerce.number().int().positive().optional(),
  oldest: z.string().optional(),
  threadTs: z.string().optional(),
});

const MessageSendSchema = z.object({
  chatId: z.string().optional(),
  channel: z.string().optional(),
  files: z.array(z.string().min(1)).min(1).optional(),
  threadTs: z.string().optional(),
});

const MessageSearchSchema = z.object({
  before: z.string().optional(),
  channel: z.string().optional(),
  keywords: z.array(z.string()).min(1),
  limit: z.coerce.number().int().positive().optional(),
  since: z.string().optional(),
  threadTs: z.string().trim().min(1).optional(),
});

const MessageUpdateSchema = z.object({
  chatId: z.string().optional(),
  channel: z.string().optional(),
  messageTs: z.string().optional(),
});

const MessageReactSchema = z.object({
  chatId: z.string().optional(),
  channel: z.string().optional(),
  emoji: z.string().optional(),
  messageTs: z.string().optional(),
  name: z.string().optional(),
  remove: z.boolean().optional(),
});

export function registerMessageCommands(program: Command): void {
  const message = program
    .command('message')
    .description('Read Slack or Feishu messages and record Slack or Feishu outputs');

  // Input:   anima message read --channel <id> [--thread-ts <ts>] [--limit <n>]
  // Input:   anima message read --chat-id <oc_...> [--thread-ts <omt_or_om>] [--limit <n>]
  //          [--around <ts> | --before <ts> | --after <ts>] [--oldest <ts>] [--latest <ts>]
  //          [--cursor <c>] [--inclusive]
  // Output:  multi-line transcript, one line per Slack or Feishu message:
  //            [channel=<display> [channel_id=<id>] [thread_ts=<ts>] message_ts=<ts>
  //             time=<iso> [user_id=<id>] [user_local_time=<local> user_tz=<tz>]] <actor>: <text>
  //            [platform=feishu chat_id=<oc_...> [thread_id=<id>] message_id=<om_...>
  //             time=<iso> [user_id=<id>]] <actor>: <text>
  //          File attachments append a trailing line:
  //            attached: id=<id> name=<name> mimetype=<m> size_bytes=<n> (path=<local> | use anima file fetch <id>)
  //          Pagination: [page has_more=<bool> next_cursor=<cursor|-}]
  // Failure: human-readable error to stderr; exit 1.
  message
    .command('read')
    .description('Read messages from a Slack channel/thread or Feishu chat/topic.')
    .option('--channel <channel>', 'Slack channel/DM target, or Feishu chat_id (oc_...)')
    .option('--chat-id <chatId>', 'Feishu chat_id (oc_...); alias for --channel on Feishu commands')
    .option('--thread-ts <ts>', 'Slack thread timestamp, Feishu topic thread_id (omt_...), or Feishu topic message_id (om_...)')
    .option('--limit <n>', 'max messages to return (Slack cap: 200; Feishu cap: 50)')
    .option('--around <ts>', 'window centered on ts (inclusive); cannot combine with --oldest/--latest/--cursor')
    .option('--before <ts>', 'messages before ts (exclusive); cannot combine with --oldest/--latest/--cursor')
    .option('--after <ts>', 'messages after ts (exclusive); cannot combine with --oldest/--latest/--cursor')
    .option('--oldest <ts>', 'lower bound; cannot combine with --around/--before/--after')
    .option('--latest <ts>', 'upper bound; cannot combine with --around/--before/--after')
    .option('--inclusive', 'include messages at the --oldest/--latest boundaries')
    .option('--cursor <cursor>', 'pagination: next_cursor value from a prior response\'s [page ...] line')
    .action(async (_, command) => {
      const opts = MessageReadSchema.parse(command.optsWithGlobals());
      await runMessageRead(normalizeChatTargetOptions(opts, 'message read'));
    });

  message
    .command('search')
    .description('Search this agent-visible message history, not workspace search.')
    .argument('<keywords...>', 'keywords to search for; all keywords must match')
    .option('--channel <channel>', 'only search one channel/DM by id or display label')
    .option('--thread-ts <id>', 'only search this thread and its root message; requires --channel')
    .option('--limit <n>', 'max matches to return (default: 20; hard cap: 500)')
    .option('--before <cursor-or-iso>', 'continue with next_cursor, or filter before an ISO timestamp')
    .option('--since <iso>', 'matches at or after this ISO timestamp')
    .action(async (keywords: string[], _: unknown, command: Command) => {
      const opts = MessageSearchSchema.parse({
        ...command.optsWithGlobals(),
        keywords,
      });
      await runMessageSearch(opts);
    });

  // Input:   anima message send --channel <id> [--thread-ts <ts>] < body (stdin)
  // Input:   anima message send --chat-id <oc_...> [--thread-ts <om_or_omt>] < body (stdin)
  // Input:   anima message send --channel <id> [--thread-ts <ts>] --file <path> [--file <path>...] [< caption (stdin)]
  // Output:  sent successfully. (channel=#<name> | dm=<handle>)[, thread_ts=<ts>], message_ts=<ts>.
  //          With --file: uploaded successfully. ..., message_ts=<ts>, files=<N>.
  //          (Or `upload unconfirmed. ..., files=<N>, file_ids=<ids>. Note: ...` when Slack does not report a share ts in time.)
  // Failure: human-readable error to stderr; exit 1. With --file, fails before
  //          any platform call when a path is missing, empty, or not a file.
  message
    .command('send')
    .description('Post a Slack or Feishu message.\nMessage body is read from stdin. With --file, the files post as one message and the body, if any, is their caption.')
    .option('--channel <channel>', 'Slack channel/DM target, Feishu chat_id (oc_...), or Feishu open_id (ou_...)')
    .option('--chat-id <chatId>', 'Feishu chat_id (oc_...); alias for --channel')
    .option('--thread-ts <ts>', 'Slack thread timestamp, or Feishu topic message_id; omit to post top-level/chat message')
    .option('--file <path>', 'attach a local file; repeat for several', (value: string, previous: string[] = []) => [...previous, value])
    .action(async (_, command) => {
      const { file, ...rest } = command.optsWithGlobals();
      const opts = MessageSendSchema.parse({ ...rest, ...(file ? { files: file } : {}) });
      await runMessageSend(normalizeChatTargetOptions(opts, 'message send'));
    });

  // Input:   anima message update --channel <id> --message-ts <ts> < body (stdin)
  // Input:   anima message update --chat-id <oc_...> --message-ts <om_...> < body (stdin)
  // Output:  updated successfully. (channel=#<name> | dm=<handle>), message_ts=<ts>.
  // Failure: human-readable error to stderr; exit 1.
  message
    .command('update')
    .description('Edit a previously sent message in place.\nNew message body is read from stdin.')
    .option('--channel <channel>', 'Slack channel/DM target, or Feishu chat_id (oc_...)')
    .option('--chat-id <chatId>', 'Feishu chat_id (oc_...); alias for --channel')
    .option('--message-ts <ts>', 'Slack message timestamp, or Feishu message_id (om_...) to update')
    .action(async (_, command) => {
      const opts = MessageUpdateSchema.parse(command.optsWithGlobals());
      await runMessageUpdate(normalizeChatTargetOptions(opts, 'message update'));
    });

  message
    .command('react')
    .description('Add a reaction emoji to a Slack or Feishu message.')
    .option('--channel <channel>', 'Slack channel ID/name or DM; Feishu chat_id (oc_...)')
    .option('--chat-id <chatId>', 'Feishu chat_id (oc_...); alias for --channel')
    .option('--message-ts <ts>', 'Slack timestamp, or Feishu message_id (om_...)')
    .option('--name <emoji>', 'Slack emoji name without colons, or Feishu emoji_type')
    .option('--emoji <emoji>', 'alias for --name')
    .option('--remove', 'remove the reaction instead of adding it')
    .action(async (_, command) => {
      const opts = MessageReactSchema.parse(command.optsWithGlobals());
      await runMessageReact({
        ...normalizeChatTargetOptions(opts, 'message react'),
        name: opts.name ?? opts.emoji,
        remove: Boolean(opts.remove),
      });
    });
}
