import { App, LogLevel } from '@slack/bolt';
import type { WebClient } from '@slack/web-api';

import type { SlackInboxItem } from '../../shared/inbox.js';
import { activityServiceForAgent } from '../activities/activity.service.js';
import { agentSlackServiceForAgent, SLACK_DISPLAY_INFO_SYNC_TTL_MS } from '../agents/agent-slack.service.js';
import { interactiveAskServiceForAgent } from '../asks/interactive-ask.service.js';
import { errorMessage, slackMessageEventId } from '../ids.js';
import { createSlackWebClient, createSlackPreviewWebClient, slackWebClientOptions } from '../slack/client.js';
import { ResilientSocketModeReceiver } from '../slack/resilient-socket-mode-receiver.js';
import {
  SlackShortcutService,
  type SlackShortcutBody,
} from '../slack-interactions/shortcut.service.js';
import { SlackWorkspaceDirectoryService, type SlackWorkspaceDirectoryEvent } from '../slack/workspace-directory.service.js';
import { SlackProfileResolver } from '../slack/profiles.js';
import { withCanonicalSlackVisibleText } from '../slack/message-text.js';
import {
  isSlackEvent,
  isRoutableSlackMessage,
  slackEventTeamId,
  slackSurfaceForEvent,
  type SlackMessageEnvelope,
  type SlackRawMessageEvent,
} from './slack-events.js';
import {
  slackAttentionSuggestionPayload,
} from './attention-suggestion-activity.js';
import { runIngestPipeline } from './ingest-pipeline.js';
import { observeSlackEventAtIngress } from './observed-conversation.js';
import { buildSlackInboxItem } from './slack-ingest.js';
import { slackShortcutHandoffServiceForAgent } from './slack-shortcut-handoff.service.js';
import { slackRuntimeDecision, type SlackRuntimeDecision } from './slack-subscription.service.js';
import { WakeQueueService, type WakeQueueEnqueueResult } from './wake-queue.service.js';

export interface SlackInboxSubscriberOptions {
  agentRuntimeKind: string;
  appToken: string;
  /** Slack bot id from the start-time auth.test. */
  botId?: string;
  /** Synced agent Slack bot user id — threaded from runtime start; never re-read from disk per event. */
  botUserId?: string;
  botToken: string;
  queue: WakeQueueService;
  slackCallTimeoutMs?: number;
}

// A message waits for its sender and channel lookups before it is queued. The SDK
// waits for an answer forever and retries for half an hour, longer than Slack
// keeps sending the message again. A lookup that fails only leaves its field out.
const SLACK_CALL_TIMEOUT_MS = 10_000;

export class SlackInboxSubscriber {
  private readonly app: App;
  private receiver!: ResilientSocketModeReceiver;
  private readonly shortcutService: SlackShortcutService;
  private readonly slackProfiles = new SlackProfileResolver();
  // Guards the fire-and-forget bot display-info refresh so overlapping inbound
  // messages don't trigger concurrent syncs.
  private botDisplayInfoSyncInFlight = false;

  constructor(private readonly options: SlackInboxSubscriberOptions) {
    this.shortcutService = new SlackShortcutService({
      handoffService: slackShortcutHandoffServiceForAgent(options.queue.agentId),
    });
    this.app = this.createApp();
  }

  connectionHealth() { return this.receiver.connectionHealth(); }

  async start(): Promise<void> {
    await this.app.start();
  }

  async stop(): Promise<void> {
    await this.app.stop().catch((error: unknown) => {
      console.error(`Slack app stop failed: ${errorMessage(error)}`);
    });
  }

  private createApp(): App {
    const receiver = new ResilientSocketModeReceiver({
      appToken: this.options.appToken,
      // Bolt hands these to the Socket Mode client's own Web API client, which
      // makes the apps.connections.open call.
      installerOptions: { clientOptions: slackWebClientOptions() },
      logLevel: LogLevel.INFO,
    });
    this.receiver = receiver;
    const { botId, botUserId } = this.options;
    const app = new App({
      // With both ids, Bolt skips its own auth.test; runtime start already ran one.
      ...(botId && botUserId ? { botId, botUserId } : {}),
      clientOptions: {
        ...slackWebClientOptions(),
        retryConfig: { retries: 1 },
        timeout: this.options.slackCallTimeoutMs ?? SLACK_CALL_TIMEOUT_MS,
      },
      ignoreSelf: true,
      logLevel: LogLevel.INFO,
      receiver,
      socketMode: true,
      token: this.options.botToken,
    });
    app.message(async ({ body, client, event }) => {
      await this.handleSlackEvent(body, event, client);
    });
    app.event('app_mention', async ({ body, client, event }) => {
      await this.handleSlackEvent(body, event, client);
    });
    app.action(/^anima\.ask\.answer/, async ({ ack, action, body, client }) => {
      await ack();
      await this.handleInteractiveAskAction(body, action, client);
    });
    app.shortcut({
      callback_id: 'anima.home',
      type: 'shortcut',
    }, async ({ ack, body, client }) => {
      await ack();
      await this.handleGlobalShortcut(body, client);
    });
    app.shortcut({
      callback_id: 'anima.hand_to_agent',
      type: 'message_action',
    }, async ({ ack, body }) => {
      await ack();
      await this.handleMessageShortcut(body);
    });
    for (const eventName of SLACK_DIRECTORY_EVENTS) {
      app.event(eventName, async ({ body, client, event }) => {
        await this.handleSlackWorkspaceDirectoryEvent(body, event, client);
      });
    }
    return app;
  }

  private async handleGlobalShortcut(body: unknown, client?: WebClient): Promise<void> {
    const webClient = client ?? createSlackWebClient(this.options.botToken);
    await this.shortcutService.handleShortcut({
      agentId: this.options.queue.agentId,
      body: body as SlackShortcutBody,
      client: webClient,
    });
  }

  private async handleMessageShortcut(body: unknown): Promise<void> {
    await this.shortcutService.handMessageToAgent({
      agentId: this.options.queue.agentId,
      body: body as SlackShortcutBody,
    });
  }

  private async handleInteractiveAskAction(body: unknown, action: unknown, client?: WebClient): Promise<void> {
    const value = interactiveAskActionValue(action);
    const userId = interactiveAskUserId(body);
    if (!value || !userId) {
      console.warn('Interactive ask action missing value or user id');
      return;
    }
    const webClient = client ?? createSlackWebClient(this.options.botToken);
    const askService = interactiveAskServiceForAgent(this.options.queue.agentId);
    const result = await askService.answerAsk({
      askId: value.askId,
      client: webClient,
      optionId: value.optionId,
      userId,
    });
    if ((result.outcome === 'answered' || result.outcome === 'already_answered') && result.ask) {
      await askService.replaceAnsweredMessage({
        ask: result.ask,
        client: webClient,
      }).catch((error: unknown) => {
        console.warn(`Interactive ask message update failed: ${errorMessage(error)}`);
      });
    }
    if (result.outcome === 'forbidden' && result.ask) {
      await askService.notifyForbiddenClick({
        ask: result.ask,
        client: webClient,
        userId,
      }).catch((error: unknown) => {
        console.warn(`Interactive ask forbidden notice failed: ${errorMessage(error)}`);
      });
    }
    console.log(JSON.stringify({
      agentRuntime: this.options.agentRuntimeKind,
      askId: value.askId,
      interactiveAsk: true,
      optionId: value.optionId,
      outcome: result.outcome,
      queued: Boolean(result.queued),
      userId,
    }, null, 2));
  }

  private async handleSlackWorkspaceDirectoryEvent(body: unknown, event: unknown, client?: WebClient): Promise<void> {
    const envelope = body as SlackMessageEnvelope;
    const rawEvent = event as SlackWorkspaceDirectoryEvent;
    const webClient = client ?? createSlackWebClient(this.options.botToken);
    await new SlackWorkspaceDirectoryService({
      client: webClient,
      teamId: envelope.team_id ?? rawEvent.team,
    }).applyEvent(rawEvent).catch((error: unknown) => {
      console.warn(`Slack directory cache update failed: ${errorMessage(error)}`);
    });
  }

  private async handleSlackEvent(body: unknown, event: unknown, client?: WebClient): Promise<void> {
    // blocks → canonical visible text BEFORE decide/routing. Slack's top-level
    // `text` can truncate before a trailing user mention; enrichment after an
    // ignore never runs, so mention detection must see the full body first.
    // A forward sent without a comment gets its stand-in body here too, so the
    // journal and the routable check below do not drop it as an empty message.
    const rawEvent = withCanonicalSlackVisibleText(event as SlackRawMessageEvent);
    const envelope = body as SlackMessageEnvelope;

    // Observed-conversation journal (send-hold cut a): record every observable
    // Slack message this agent process sees — including userless bot_message —
    // BEFORE wake/subscription filtering and BEFORE isRoutableSlackMessage.
    // Failures mark continuity degraded and never block routing.
    await observeSlackEventAtIngress({
      agentId: this.options.queue.agentId,
      envelope,
      event: rawEvent,
    });

    if (!isRoutableSlackMessage(rawEvent)) return;

    const teamId = slackEventTeamId(envelope, rawEvent);
    await runIngestPipeline<SlackInboxItem, SlackRuntimeDecision>({
      agentId: this.options.queue.agentId,
      attentionSuggestionPayload: slackAttentionSuggestionPayload,
      decide: ({ duplicate }) =>
        slackRuntimeDecision(rawEvent, {
          agentId: this.options.queue.agentId,
          botUserId: this.options.botUserId,
          duplicate,
        }),
      enrich: async () => {
        const webClient = client ?? createSlackWebClient(this.options.botToken);
        this.maybeSyncBotDisplayInfo();
        return buildSlackInboxItem({
          client: webClient,
          previewClient: (signal) => createSlackPreviewWebClient(this.options.botToken, signal),
          envelope,
          event: rawEvent,
          profiles: this.slackProfiles,
        });
      },
      itemId: slackMessageEventId(teamId, rawEvent.channel, rawEvent.ts),
      onAfterAttentionSuggestion: ({ decision, item, result }) => {
        if (decision.reason === 'mention' && decision.subscription && !result.duplicate) {
          activityServiceForAgent(this.options.queue.agentId).record({
            type: 'anima.subscription.add',
            payload: {
              channelId: item.channelId,
              ...(item.channelName ? { channelName: item.channelName } : {}),
              kind: decision.subscription.kind,
            },
          }).catch((err: unknown) => console.warn(`subscription.add activity: ${errorMessage(err)}`));
        }
      },
      queue: this.options.queue,
      surfaceLog: (input) => input.outcome === 'ignored'
        ? slackIgnoredLog(rawEvent, this.options.agentRuntimeKind, input.decision.reason)
        : slackDecisionLog(input.result, this.options.agentRuntimeKind, input.decision),
    });
  }

  // Opportunistically refresh the bot's own display info (avatar, name,
  // workspace icon) while we're already handling a message. Throttled to once
  // per TTL by the service, fire-and-forget so it never blocks or fails message
  // routing, and guarded against overlapping runs within this process.
  private maybeSyncBotDisplayInfo(): void {
    if (this.botDisplayInfoSyncInFlight) return;
    this.botDisplayInfoSyncInFlight = true;
    agentSlackServiceForAgent(this.options.queue.agentId)
      .syncDisplayInfoIfStale({ ttlMs: SLACK_DISPLAY_INFO_SYNC_TTL_MS })
      .catch((error: unknown) => {
        console.warn(`bot display-info sync failed: ${errorMessage(error)}`);
      })
      .finally(() => {
        this.botDisplayInfoSyncInFlight = false;
      });
  }
}

const SLACK_DIRECTORY_EVENTS = [
  'channel_archive',
  'channel_created',
  'channel_deleted',
  'channel_rename',
  'channel_unarchive',
  'team_join',
  'user_change',
] as const;

function slackDecisionLog(
  decision: WakeQueueEnqueueResult,
  agentRuntimeKind: string,
  runtimeDecision?: SlackRuntimeDecision,
): object {
  return {
    agentRuntime: agentRuntimeKind,
    duplicate: Boolean(decision.duplicate),
    ...(runtimeDecision?.subscription ? { subscription: runtimeDecision.subscription } : {}),
    ingested: !decision.duplicate,
    queued: Boolean(decision.queued),
    reason: runtimeDecision?.reason,
    itemId: decision.item.id,
    surface: isSlackEvent(decision.item)
      ? slackSurfaceForEvent(decision.item)
      : undefined,
  };
}

function slackIgnoredLog(event: SlackRawMessageEvent, agentRuntimeKind: string, reason = 'not_addressed'): object {
  return {
    agentRuntime: agentRuntimeKind,
    channel: event.channel,
    ignored: true,
    ingested: false,
    reason,
    ts: event.ts,
  };
}

function interactiveAskActionValue(action: unknown): { askId: string; optionId: string } | undefined {
  if (!isRecord(action) || typeof action['value'] !== 'string') return undefined;
  try {
    const value = JSON.parse(action['value']) as unknown;
    if (!isRecord(value) || typeof value['askId'] !== 'string' || typeof value['optionId'] !== 'string') {
      return undefined;
    }
    return { askId: value['askId'], optionId: value['optionId'] };
  } catch {
    return undefined;
  }
}

function interactiveAskUserId(body: unknown): string | undefined {
  if (!isRecord(body)) return undefined;
  const user = body['user'];
  if (isRecord(user) && typeof user['id'] === 'string') return user['id'];
  return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}
