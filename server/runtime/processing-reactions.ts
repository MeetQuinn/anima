import { setTimeout as delay } from 'node:timers/promises';

import { errorMessage } from '../ids.js';
import { isRecord } from '../json.js';
import type { InboxItem } from '../inbox/wake-queue.service.js';
import { createSlackWebClient } from '../slack/client.js';
import { isSlackEvent } from '../inbox/slack-events.js';
import { createFeishuMessageClient, type FeishuMessageClient } from '../feishu/client.js';
import { isFeishuEvent } from '../feishu/events.js';
import type { FeishuConfig } from '../../shared/agent-config.js';

const DEFAULT_PROCESSING_REACTION = 'eyes';
const DEFAULT_FEISHU_PROCESSING_REACTION = 'OneSecond';

interface SlackProcessingReaction {
  channel: string;
  name: string;
  timestamp: string;
}

interface SlackProcessingReactionClient {
  add(input: SlackProcessingReaction): Promise<void>;
  remove(input: SlackProcessingReaction): Promise<void>;
}

interface SlackProcessingReactionContext {
  item: InboxItem;
}

export function slackReactionClient(token: string): SlackProcessingReactionClient {
  const client = createSlackWebClient(token);
  // Removes wait out Slack's rate limit here, not in the shared client: there it
  // would hold back the adds too, and its timer would keep a stopping agent
  // service from exiting.
  const removeClient = createSlackWebClient(token, { rejectRateLimitedCalls: true });
  return {
    add: async (reaction) => {
      await client.reactions.add(reaction);
    },
    remove: async (reaction) => {
      for (;;) {
        try {
          await removeClient.reactions.remove(reaction);
          return;
        } catch (error) {
          const waitSeconds = isRecord(error) ? error['retryAfter'] : undefined;
          if (typeof waitSeconds !== 'number') throw error;
          await delay(waitSeconds * 1000, undefined, { ref: false });
        }
      }
    },
  };
}

export async function addProcessingReaction(input: {
  context: SlackProcessingReactionContext;
  logger?: Pick<Console, 'error'>;
  name?: string;
  reactionClient?: SlackProcessingReactionClient;
}): Promise<void> {
  const reaction = processingReactionForEvent(input.context.item, input.name ?? DEFAULT_PROCESSING_REACTION);
  if (!reaction || !input.reactionClient) return;
  try {
    await input.reactionClient.add(reaction);
  } catch (error) {
    if (isIgnoredReactionError(error, 'already_reacted')) return;
    input.logger?.error(`Slack processing reaction add failed for item ${input.context.item.id}: ${errorMessage(error)}`);
  }
}

export async function removeProcessingReactions(input: {
  context: SlackProcessingReactionContext;
  logger?: Pick<Console, 'error'>;
  name?: string;
  reactionClient?: SlackProcessingReactionClient;
}): Promise<void> {
  if (!input.reactionClient) return;
  const reactions = uniqueProcessingReactions(
    [input.context.item],
    input.name ?? DEFAULT_PROCESSING_REACTION,
  );
  for (const reaction of reactions) {
    try {
      await input.reactionClient.remove(reaction);
    } catch (error) {
      if (isIgnoredReactionError(error, 'no_reaction')) continue;
      input.logger?.error(`Slack processing reaction remove failed for item ${input.context.item.id}: ${errorMessage(error)}`);
    }
  }
}

function uniqueProcessingReactions(events: InboxItem[], name: string): SlackProcessingReaction[] {
  const reactions = new Map<string, SlackProcessingReaction>();
  for (const event of events) {
    const reaction = processingReactionForEvent(event, name);
    if (!reaction) continue;
    reactions.set(`${reaction.channel}:${reaction.timestamp}:${reaction.name}`, reaction);
  }
  return Array.from(reactions.values());
}

function processingReactionForEvent(event: InboxItem, name: string): SlackProcessingReaction | undefined {
  if (!isSlackEvent(event)) return undefined;
  return {
    channel: event.channelId,
    name,
    timestamp: event.messageTs,
  };
}

function isIgnoredReactionError(error: unknown, code: string): boolean {
  return errorMessage(error).includes(code);
}

/**
 * Processing reactions for the items a runtime starts or appends. A reaction
 * tells people the agent is working, and the work does not need it, so neither
 * call waits for Slack or Feishu. A run can end with hundreds of appended
 * messages and Slack limits how fast reactions go, so `settle` only lines the
 * item up, and removes happen one at a time, newest first: that is the message
 * people look at. Each waits for its add, so a remove never runs ahead of it,
 * and a Feishu remove has the reaction id the add stored.
 */
export function processingReactionsForRuns(input: {
  feishuClient?: FeishuProcessingReactionClient;
  logger: Pick<Console, 'error'>;
  reactionClient?: SlackProcessingReactionClient;
}): {
  settle(context: { item: InboxItem }): void;
  start(context: { item: InboxItem }): void;
} {
  const adds = new Map<string, Promise<void>>();
  const settled: { item: InboxItem }[] = [];
  let removing = false;

  async function removeSettled(): Promise<void> {
    if (removing) return;
    removing = true;
    // Adds and removes log their own failures and don't throw.
    for (let context = settled.pop(); context; context = settled.pop()) {
      const added = adds.get(context.item.id);
      adds.delete(context.item.id);
      await added;
      await removeProcessingReactions({ context, logger: input.logger, reactionClient: input.reactionClient });
      await removeFeishuProcessingReaction({ context, feishuClient: input.feishuClient, logger: input.logger });
    }
    removing = false;
  }

  return {
    settle(context) {
      settled.push(context);
      void removeSettled();
    },
    start(context) {
      // Both adds log their own failures; this catch only keeps an unexpected
      // throw from becoming an unhandled rejection before the remove awaits it.
      adds.set(context.item.id, Promise.all([
        addProcessingReaction({ context, logger: input.logger, reactionClient: input.reactionClient }),
        addFeishuProcessingReaction({ context, feishuClient: input.feishuClient, logger: input.logger }),
      ]).then(
        () => undefined,
        (error: unknown) => {
          input.logger.error(`Processing reaction add failed for item ${context.item.id}: ${errorMessage(error)}`);
        },
      ));
    },
  };
}

export interface FeishuProcessingReactionClient {
  add(messageId: string): Promise<void>;
  remove(messageId: string): Promise<void>;
}

export function feishuProcessingReactionClient(
  config: FeishuConfig,
  deps: { client?: FeishuMessageClient; emojiType?: string } = {},
): FeishuProcessingReactionClient {
  const client = deps.client ?? createFeishuMessageClient(config);
  const emojiType = deps.emojiType ?? DEFAULT_FEISHU_PROCESSING_REACTION;
  const reactionIds = new Map<string, string>();
  return {
    async add(messageId) {
      if (reactionIds.has(messageId)) return;
      const { reactionId } = await client.addReaction({ emojiType, messageId });
      reactionIds.set(messageId, reactionId);
    },
    async remove(messageId) {
      const reactionId = reactionIds.get(messageId);
      if (!reactionId) return;
      reactionIds.delete(messageId);
      await client.removeReaction({ messageId, reactionId });
    },
  };
}

export async function addFeishuProcessingReaction(input: {
  context: { item: InboxItem };
  feishuClient?: FeishuProcessingReactionClient;
  logger?: Pick<Console, 'error'>;
}): Promise<void> {
  const item = input.context.item;
  if (!isFeishuEvent(item) || !input.feishuClient) return;
  try {
    await input.feishuClient.add(item.messageId);
  } catch (error) {
    input.logger?.error(`Feishu processing reaction add failed for item ${item.id}: ${errorMessage(error)}`);
  }
}

export async function removeFeishuProcessingReaction(input: {
  context: { item: InboxItem };
  feishuClient?: FeishuProcessingReactionClient;
  logger?: Pick<Console, 'error'>;
}): Promise<void> {
  const item = input.context.item;
  if (!isFeishuEvent(item) || !input.feishuClient) return;
  try {
    await input.feishuClient.remove(item.messageId);
  } catch (error) {
    input.logger?.error(`Feishu processing reaction remove failed for item ${item.id}: ${errorMessage(error)}`);
  }
}
