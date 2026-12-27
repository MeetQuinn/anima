import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

import { resolveAnimaHome } from '../anima-home.js';
import type { RuntimeItemContext } from './types.js';
import { runtimeLaunchPath } from './launch-path.js';
import { wakeQueueServiceForAgent } from '../inbox/wake-queue.service.js';
import { reminderServiceForAgent } from '../reminders/reminder.service.js';
import {
  recordAgentText,
  recordRuntimeActivity,
  recordRuntimeEvent,
  recordRuntimeOutputChunk,
  recordRuntimeToolFailed,
  recordRuntimeToolStarted,
  type RuntimeActivityTarget,
} from './activity.js';
import { buildCodeAgentDeliveryPrompt, type CodeAgentPromptContext } from './delivery-prompt.js';
import {
  runtimeSessionServiceForAgent,
  type ProviderSession,
  type Session,
} from './runtime-session.service.js';
import { buildAnimaRuntimeProfile, type AnimaRuntimeProfile } from './standing-prompt.js';
import type {
  AgentRuntime,
  AgentRuntimeEffects,
  AgentRuntimeFollowupInput,
  AgentRuntimeInput,
  ProviderSessionRecord,
} from '../providers/contract.js';
import { agentTokenUsageServiceForAgent } from '../usage/agent-token-usage.service.js';
import { activitiesForInboxItemWindow } from './item-activities.js';
import { restartSubtaskObservations } from './restart-subtasks.js';
import type { Activity } from '../../shared/activity.js';

export class AgentRuntimeBridge {
  constructor(private readonly runtime: AgentRuntime) {}

  async runInput(input: {
    context: RuntimeItemContext;
    onActivity?: () => void;
    /** The provider gave the prompt of this input to the model. */
    onPromptRead?: () => void;
    onProviderProgress?: () => void;
    /** Cut (b): commit cursor delivery once at runtime.started, then release follow-ups. */
    onRuntimeStarted?: () => Promise<void>;
    profile: AnimaRuntimeProfile;
    retryNotice?: string;
    session?: Session;
    signal?: AbortSignal;
    suppressFailureRecord?: boolean;
  }): Promise<AgentRuntimeInput> {
    const providerSession = providerSessionFor(input.context, this.runtime.kind, input.session);
    const promptContext = await this.promptContext(input.context, input.session, providerSession !== undefined);
    const prompt = buildCodeAgentDeliveryPrompt(input.context.item, promptContext);
    return {
      cwd: input.context.homePath,
      effects: this.effects(
        input.context,
        input.onActivity,
        input.onProviderProgress,
        input.onRuntimeStarted,
        input.onPromptRead,
      ),
      env: runtimeEnv(input.context, this.runtime.env),
      onActivity: input.onActivity,
      prompt: input.retryNotice ? `${prompt}\n\n${input.retryNotice}` : prompt,
      providerSession,
      itemId: input.context.item.id,
      signal: input.signal,
      suppressFailureRecord: input.suppressFailureRecord,
      systemPrompt: buildAnimaRuntimeProfile(input.profile),
      systemPromptFilePath: runtimeSystemPromptPath(input.context.agentId, this.runtime.kind),
    };
  }

  async followupInput(input: {
    activeContext: RuntimeItemContext;
    contexts: RuntimeItemContext[];
    maxPromptBytes?: number;
  }): Promise<AgentRuntimeFollowupInput> {
    const itemIds: string[] = [];
    const prompts: string[] = [];
    let promptBytes = 0;
    for (const context of input.contexts) {
      // Prefer a prepared cursor-delivery body when cut (b) is active for this item.
      const promptContext = await this.promptContext(context);
      const prompt = buildCodeAgentDeliveryPrompt(context.item, promptContext);
      const separator = prompts.length > 0 ? '\n\n' : '';
      const candidateBytes = promptBytes + Buffer.byteLength(`${separator}${prompt}`, 'utf8');
      if (
        prompts.length > 0 &&
        input.maxPromptBytes !== undefined &&
        candidateBytes > input.maxPromptBytes
      ) break;
      itemIds.push(context.item.id);
      prompts.push(prompt);
      promptBytes = candidateBytes;
    }
    return {
      batchId: randomUUID(),
      activeItemId: input.activeContext.item.id,
      itemIds,
      prompt: prompts.join('\n\n'),
    };
  }

  /**
   * An item a restart interrupted continues from a short note when the session
   * the run resumes worked on it: the provider answered or called a tool for
   * the item since that session became the current one. A session that took
   * its place in the meantime, by an archive or by an adapter that opened a new
   * id, shows no such work, and neither does one the prompt never reached; the
   * item then needs what a first delivery needs. `resumesSession` is false for
   * a run that has no provider session to resume; a follow-up joins a running
   * one.
   */
  private async promptContext(
    context: RuntimeItemContext,
    session: Session = context.session,
    resumesSession = true,
  ): Promise<CodeAgentPromptContext> {
    const event = context.item;
    if (event.handling.resumeReason === 'runtime_restart') {
      const activities = await activitiesForInboxItemWindow(context.agentId, event.id);
      const sessionStartedAt = laterOf(
        session.currentStartedAt,
        providerSessionFor(context, this.runtime.kind, session)?.startedAt,
      );
      const inSession = activities.filter((activity) => !sessionStartedAt || activity.createdAt >= sessionStartedAt);
      if (!resumesSession || !inSession.some(showsProviderWork)) {
        return { ...await this.firstDeliveryContext(context), sessionLacksItem: true };
      }
      const promptContext: CodeAgentPromptContext = {
        restartSubtasks: restartSubtaskObservations(inSession, this.runtime.kind, event.id),
      };
      if (context.cursorDelivery?.promptBody) {
        promptContext.cursorDeliveryPromptBody = context.cursorDelivery.promptBody;
      }
      return promptContext;
    }
    return this.firstDeliveryContext(context);
  }

  private async firstDeliveryContext(context: RuntimeItemContext): Promise<CodeAgentPromptContext> {
    const event = context.item;
    if (event.kind === 'memory_coherence') {
      return { memoryCoherence: { homePath: context.homePath } };
    }
    if (event.kind === 'reminder') {
      const agentId = context.agentId;
      const reminder = await reminderServiceForAgent(agentId).findReminder(event.reminderId);
      if (!reminder) throw new Error(`Reminder context not found: ${event.reminderId}`);
      return { reminder };
    }
    // Slack (and only Slack) may carry a cut-(b) cursor-delivery prompt body.
    if (context.cursorDelivery?.promptBody) {
      return { cursorDeliveryPromptBody: context.cursorDelivery.promptBody };
    }
    return {};
  }

  private effects(
    context: RuntimeItemContext,
    onActivity?: () => void,
    onProviderProgress?: () => void,
    onRuntimeStarted?: () => Promise<void>,
    onPromptRead?: () => void,
  ): AgentRuntimeEffects {
    const runtimeKind = this.runtime.kind;
    const target: RuntimeActivityTarget = {
      agentId: context.agentId,
      itemId: context.item.id,
    };
    const noteActivity = () => onActivity?.();
    const noteProviderProgress = () => {
      noteActivity();
      onProviderProgress?.();
    };
    return {
      persistProviderSession: (session) => persistProviderSession(context, this.runtime.kind, session),
      recordAgentText: (text, payload) => {
        noteProviderProgress();
        return recordAgentText(target, this.runtime.kind, text, payload);
      },
      recordEvent: (payload) => {
        if (payload['eventType'] !== 'runtime.input.trace') noteActivity();
        return recordRuntimeEvent(target, this.runtime.kind, this.runtime.env, payload);
      },
      async recordItemsRead(itemIds) {
        if (itemIds.includes(context.item.id)) onPromptRead?.();
        const followups = itemIds.filter((itemId) => itemId !== context.item.id);
        if (followups.length > 0) await wakeQueueServiceForAgent(context.agentId).markRead(followups);
      },
      recordOutput: (stream, text) => {
        noteActivity();
        return recordRuntimeOutputChunk(target, this.runtime.kind, stream, text);
      },
      async recordUsage(usage) {
        noteActivity();
        try {
          await agentTokenUsageServiceForAgent(context.agentId).record(context.item.id, runtimeKind, usage);
        } catch (error) {
          // Accounting must not turn a completed provider request into a failed
          // user task. Storage failures remain visible in service logs.
          console.error(`Token usage record failed for ${context.agentId}/${context.item.id}:`, error);
        }
      },
      recordRuntime: async (type, payload) => {
        noteActivity();
        await recordRuntimeActivity(target, this.runtime.kind, type, payload);
        // Provider-neutral commit seam: once per run start (retries re-enter
        // commitCursorDelivery which is idempotent).
        if (type === 'runtime.started' && onRuntimeStarted) {
          await onRuntimeStarted();
        }
      },
      async recordToolFailed(payload) {
        noteActivity();
        await recordRuntimeToolFailed(target, payload);
      },
      async recordToolStarted(payload) {
        noteProviderProgress();
        await recordRuntimeToolStarted(target, payload);
      },
    };
  }
}

export function runtimeEnv(context: RuntimeItemContext, env?: Record<string, string>): NodeJS.ProcessEnv {
  const path = runtimeLaunchPath(env);
  const { ANIMA_INBOX_ITEM_ID: _itemId, ...baseEnv } = {
    ...process.env,
    ...(env ?? {}),
  };
  return {
    ...baseEnv,
    ANIMA_AGENT_ID: context.agentId,
    ANIMA_HOME: context.stateDir,
    ANIMA_INBOX_ITEM_ID: context.item.id,
    NO_COLOR: '1',
    PATH: path,
  };
}

/** The provider answered or called a tool, so it had the prompt. A run that only started does not show that. */
function showsProviderWork(activity: Activity): boolean {
  return activity.type === 'agent.text' || activity.type === 'tool.call.started';
}

function laterOf(a: string | undefined, b: string | undefined): string | undefined {
  if (!a || !b) return a ?? b;
  return a >= b ? a : b;
}

function providerSessionFor(
  context: RuntimeItemContext,
  kind: string,
  session: Session = context.session,
): ProviderSession | undefined {
  const current = session.current?.kind === kind ? session.current : undefined;
  if (
    current
    && session.archived?.some((archivedSession) => archivedSession.kind === kind && archivedSession.id === current.id)
  ) {
    return undefined;
  }
  return current;
}

function runtimeSystemPromptPath(agentId: string, runtimeKind: string): string {
  return join(resolveAnimaHome(), 'run', 'agents', agentId, `${runtimeKind}-system-prompt.md`);
}

export async function persistProviderSession(
  context: RuntimeItemContext,
  kind: string,
  session: ProviderSessionRecord,
): Promise<void> {
  const updatedSession = await runtimeSessionServiceForAgent(context.agentId).persistProviderSession(kind, session);
  if (!updatedSession) return;

  const updatedProviderSession = updatedSession.current?.kind === kind ? updatedSession.current : undefined;
  if (!updatedProviderSession) return;

  context.session.current = updatedProviderSession;
  context.session.currentStartedAt = updatedSession.currentStartedAt;
}
