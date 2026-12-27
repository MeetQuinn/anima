import { createHash } from 'node:crypto';

import { errorMessage } from '../ids.js';
import { asRecord, stringField } from '../json.js';
import { type RunningChildProcess } from './child-process.js';
import {
  codexContextStatsFromTokenUsage,
  codexReasoningEventFromNotification,
  codexSubagentSpawnCallFromRawResponseItem,
  codexSubagentSpawnOutputFromRawResponseItem,
  codexRuntimeEventFromNotification,
  codexSubagentLinkageFromRecord,
  codexSessionStatsFromTurn,
  providerToolCallsFromAppServerItem,
  providerToolFailuresFromAppServerItem,
  recordParam,
  runtimeEventFromAppServerItem,
  stringParam,
  type JsonRpcMessage,
} from './codex-events.js';
import { codexSessionsRoot, findCodexSessionFile, scanCodexSessionFile } from './codex-session-file.js';
import type { AgentRuntimeInput } from './contract.js';
import { truncateForActivity } from '../activities/format.js';
import type { ProviderBackgroundTask, ProviderChildHealthSnapshot, ProviderWorkSnapshot } from '../../shared/snapshot.js';
import { backgroundTaskText, backgroundToolCallId, boundedBackgroundTasks } from './background-tasks.js';
import { LineBuffer } from './line-buffer.js';
import { QuiescentWaiterSet } from './quiescent-waiters.js';
import type { ProviderSessionCorruptionReason } from './session-corruption.js';
import { providerUsageFromStats } from './provider-usage.js';
import { ProviderTurnFailedError } from './provider-failure.js';
import { CodexTurnUsageMeter, type CodexUsageOrigin } from './codex-turn-usage.js';

// Anima reads only a resumed thread's id and metadata. Without excludeTurns,
// Codex answers thread/resume with the thread's whole turn history, every
// command's output included, on one JSON line. A long thread's line runs to
// hundreds of megabytes, and the server spends minutes reading and parsing it.
// Codex 0.129-0.150 accept the flag only with the experimentalApi capability,
// which initialize requests.
const RESUME_WITHOUT_HISTORY = { excludeTurns: true } as const;

const CURRENT_INSTRUCTIONS_NOTE = 'These are your current instructions. They replace the ones given earlier in this conversation.';

interface CodexThread {
  id: string;
  instructionsHash?: string;
}

interface ActiveCodexTurn {
  completed: Deferred<void>;
  input: AgentRuntimeInput;
  ready: Deferred<string>;
  turnId?: string;
}

/** Items a turn can produce without touching anything outside the conversation. */
const CODEX_INERT_ITEM_TYPES = new Set(['agentMessage', 'hookPrompt', 'plan', 'reasoning', 'userMessage']);
const CODEX_INERT_RAW_ITEM_TYPES = new Set(['message', 'reasoning']);

interface Deferred<T> {
  promise: Promise<T>;
  reject(error: unknown): void;
  resolve(value: T): void;
}

interface PendingCodexRequest {
  method: string;
  reject(error: unknown): void;
  resolve(value: unknown): void;
}

interface LinkedAgentText {
  payload: Record<string, unknown>;
  text: string;
}

interface PendingCodexSubagentSpawn {
  parentToolCallId: string;
  role?: string;
}

export class CodexAppServerController {
  private activeInput?: AgentRuntimeInput;
  private backgroundTerminalCount = 0;
  private backgroundTerminals: ProviderBackgroundTask[] = [];
  private backgroundTerminalListSupported = true;
  private backgroundTerminalPoll?: NodeJS.Timeout;
  private backgroundTerminalRefresh?: Promise<void>;
  private backgroundTerminalRefreshQueued = false;
  private closed = false;
  private readonly stdoutLines = new LineBuffer();
  private initialized = false;
  private nextId = 1;
  private readonly pending = new Map<number, PendingCodexRequest>();
  private readonly completedTurns = new Map<string, ProviderTurnFailedError | undefined>();
  private readonly linkedTextByItem = new Map<string, LinkedAgentText>();
  private readonly textByTurn = new Map<string, string>();
  // The last request's usage, kept only for a Codex that reports no running total.
  private readonly usageByTurn = new Map<string, Record<string, unknown>>();
  private readonly turnUsage = new CodexTurnUsageMeter();
  private readonly activeProviderToolIds = new Set<string>();
  private readonly pendingSubagentSpawns = new Map<string, PendingCodexSubagentSpawn>();
  private readonly recordedSubagentChildren = new Set<string>();
  private readonly recordedSubagentParents = new Set<string>();
  private readonly providerToolsById = new Map<string, Record<string, unknown>>();
  private readonly recordedWebSearchDetails = new Set<string>();
  private readonly quiescentWaiters = new QuiescentWaiterSet();
  private currentTurn?: ActiveCodexTurn;
  private resumingThreadId?: string;
  private turnActed = false;
  private sessionCorruptionReported = false;
  private stderrTail = '';
  private sessionFilePath?: string;
  private sessionScanOffset = 0;
  threadId = '';
  private instructionsHash?: string;
  readonly completion: Promise<{ stdout: string; stderr: string }>;

  constructor(
    private readonly child: RunningChildProcess,
    private readonly runtimeKind: string,
    private readonly configuredModel?: string,
    private readonly onSessionCorruption?: (reason: ProviderSessionCorruptionReason) => void,
  ) {
    this.completion = child.completion.then(
      (result) => {
        this.closeBackgroundTerminalTracking();
        this.rejectQuiescentWaiters(new Error('Codex app-server runtime exited before drain reached a quiescent point'));
        this.rejectOpenWaiters(new Error('Codex app-server runtime exited before completing active requests'));
        return result;
      },
      (error) => {
        this.closeBackgroundTerminalTracking();
        this.rejectQuiescentWaiters(error);
        this.rejectOpenWaiters(error);
        throw error;
      },
    );
  }

  async ensureThread(input: AgentRuntimeInput, params: Record<string, unknown>): Promise<CodexThread> {
    await this.initialize();
    if (this.threadId) return { id: this.threadId, instructionsHash: this.instructionsHash };
    const thread = input.providerSession
      ? await this.resumeThread(input.providerSession.id, params)
      : await this.startThread(params);
    this.threadId = thread.id;
    this.instructionsHash = await this.giveInstructions(thread.id, input);
    return { ...thread, instructionsHash: this.instructionsHash };
  }

  /**
   * Codex keeps the developer instructions a thread started with. Resuming with
   * other ones changes nothing the model sees until a compaction, so they are added
   * to the thread. Returns the hash of what the thread has now.
   */
  private async giveInstructions(threadId: string, input: AgentRuntimeInput): Promise<string | undefined> {
    if (!input.systemPrompt) return undefined;
    const hash = createHash('sha256').update(input.systemPrompt).digest('hex');
    if (!input.providerSession || input.providerSession.instructionsHash === hash) return hash;
    try {
      await this.request('thread/inject_items', {
        items: [{
          content: [{ text: `${CURRENT_INSTRUCTIONS_NOTE}\n\n${input.systemPrompt}`, type: 'input_text' }],
          role: 'developer',
          type: 'message',
        }],
        threadId,
      });
      return hash;
    } catch (error) {
      console.warn(`Codex did not take the agent's current instructions: ${errorMessage(error)}`);
      return input.providerSession.instructionsHash;
    }
  }

  attachRun(input: AgentRuntimeInput): void {
    this.activeInput = input;
    this.sessionCorruptionReported = false;
    this.stderrTail = '';
  }

  detachRun(input: AgentRuntimeInput): void {
    if (this.activeInput === input) this.activeInput = undefined;
  }

  async initialize(): Promise<void> {
    if (this.initialized) return;
    const result = asRecord(await this.request('initialize', {
      capabilities: { experimentalApi: true },
      clientInfo: { name: 'anima', title: 'Anima', version: '0.1.0' },
    }));
    const userAgent = stringField(result, 'userAgent');
    const version = codexVersionFromUserAgent(userAgent);
    if (version) {
      this.child.setVersion(version);
      await this.activeInput?.effects.recordEvent({
        eventType: 'codex.system.init',
        runtimeKind: this.runtimeKind,
        version,
      });
    }
    this.notify('initialized');
    this.initialized = true;
  }

  async startThread(params: Record<string, unknown>): Promise<CodexThread> {
    const result = await this.request('thread/start', params);
    return threadFromResponse(result);
  }

  async resumeThread(threadId: string, params: Record<string, unknown>): Promise<CodexThread> {
    // Codex can write the resumed thread's usage replay together with this response.
    this.resumingThreadId = threadId;
    const result = await this.request('thread/resume', { ...params, threadId, ...RESUME_WITHOUT_HISTORY });
    return threadFromResponse(result);
  }

  async startTurn(
    params: Record<string, unknown>,
    input: AgentRuntimeInput,
    onText: (text: string) => Promise<void>,
  ): Promise<string> {
    if (this.currentTurn) throw new Error(`Codex runtime already has an active turn ${this.currentTurn.turnId ?? ''}`.trim());
    const turn: ActiveCodexTurn = {
      completed: deferred<void>(),
      input,
      ready: deferred<string>(),
    };
    this.currentTurn = turn;
    this.turnActed = false;
    let turnId: string | undefined;
    try {
      const result = await this.request('turn/start', params);
      turnId = turnIdFromResponse(result);
      turn.turnId = turnId;
      this.turnUsage.settle(turnId);
      turn.ready.resolve(turnId);
      if (!this.completedTurns.has(turnId)) {
        await turn.completed.promise;
      }
      const failure = this.completedTurns.get(turnId);
      if (failure) throw failure;
      const text = this.textByTurn.get(turnId) ?? '';
      if (text.trim()) await onText(text.trim());
      return text;
    } catch (error) {
      turn.ready.reject(error);
      if (turnId && !this.completedTurns.has(turnId)) {
        await input.effects.recordUsage(providerUsageFromStats(
          `${this.threadId || 'thread'}:${turnId}`,
          this.turnUsage.take() ?? this.usageByTurn.get(turnId),
          { ...(this.configuredModel ? { model: this.configuredModel } : {}) },
        ));
        this.usageByTurn.delete(turnId);
      }
      throw error;
    } finally {
      if (this.currentTurn === turn) this.currentTurn = undefined;
      if (turnId) {
        this.completedTurns.delete(turnId);
        this.textByTurn.delete(turnId);
      }
      this.linkedTextByItem.clear();
      this.pendingSubagentSpawns.clear();
      this.activeProviderToolIds.clear();
      this.resolveQuiescentWaitersIfReady();
    }
  }

  /**
   * Whether the latest turn started a tool or anything else this controller does
   * not know to be inert. False means the turn failed before it could act.
   */
  turnMayHaveActed(): boolean {
    return this.turnActed;
  }

  activeTurnId(): Promise<string> | undefined {
    const turn = this.currentTurn;
    return turn?.ready.promise;
  }

  waitForQuiescent(signal?: AbortSignal): Promise<void> {
    return this.quiescentWaiters.waitUntilReady(() => this.isQuiescent(), signal);
  }

  isQuiescent(): boolean {
    return this.activeProviderToolIds.size === 0
      && this.backgroundTerminalCount === 0
      && !this.backgroundTerminalRefresh
      && !this.backgroundTerminalRefreshQueued;
  }

  workSnapshot(): ProviderWorkSnapshot | undefined {
    if (this.backgroundTerminalCount === 0) return undefined;
    return {
      backgroundTaskCount: this.backgroundTerminalCount,
      ...boundedBackgroundTasks(this.backgroundTerminals),
      state: this.currentTurn ? 'working' : 'background',
    };
  }

  request(method: string, params: Record<string, unknown> | undefined): Promise<unknown> {
    const id = this.nextId++;
    const message = params === undefined ? { id, method } : { id, method, params };
    this.child.writeStdin(`${JSON.stringify(message)}\n`);
    return new Promise((resolve, reject) => {
      this.pending.set(id, { method, reject, resolve });
    });
  }

  kill(signal?: NodeJS.Signals): void {
    this.child.kill(signal);
  }

  snapshot(): ProviderChildHealthSnapshot {
    return this.child.snapshot();
  }

  private notify(method: string): void {
    this.child.writeStdin(`${JSON.stringify({ method })}\n`);
  }

  private rejectOpenWaiters(error: unknown): void {
    this.currentTurn?.ready.reject(error);
    this.currentTurn?.completed.reject(error);
    for (const waiter of this.pending.values()) waiter.reject(error);
    this.pending.clear();
  }

  async acceptStdoutChunk(chunk: string): Promise<void> {
    for (const line of this.stdoutLines.accept(chunk)) await this.acceptLine(line);
  }

  async acceptStderrChunk(chunk: string): Promise<void> {
    const input = this.activeInput;
    if (!input) return;
    input.onActivity?.();
    await input.effects.recordOutput('stderr', chunk);
    // Fresh sessions have no stored transcript to archive, even if the provider
    // happens to print the same diagnostic text.
    if (!input.providerSession || this.sessionCorruptionReported) return;
    this.stderrTail = `${this.stderrTail}${chunk}`.slice(-2_048);
    if (!codexMissingToolOutputMessage(this.stderrTail)) return;
    this.sessionCorruptionReported = true;
    this.onSessionCorruption?.('missing_tool_output');
    this.child.kill('SIGTERM');
  }

  private async acceptLine(line: string): Promise<void> {
    if (!line.trim()) return;
    let message: JsonRpcMessage;
    try {
      message = JSON.parse(line) as JsonRpcMessage;
    } catch (error) {
      const input = this.currentTurn?.input ?? this.activeInput;
      input?.onActivity?.();
      await input?.effects.recordEvent({
        error: error instanceof Error ? error.message : String(error),
        eventType: 'codex.protocol.invalid_json',
        preview: truncateForActivity(line),
        runtimeKind: this.runtimeKind,
      });
      return;
    }
    if (typeof message.id === 'number') {
      const waiter = this.pending.get(message.id);
      if (!waiter) return;
      this.pending.delete(message.id);
      if (waiter.method !== 'thread/backgroundTerminals/list') {
        this.activeInput?.onActivity?.();
      }
      if (message.error) waiter.reject(new Error(JSON.stringify(message.error)));
      else waiter.resolve(message.result);
      return;
    }
    (this.currentTurn?.input ?? this.activeInput)?.onActivity?.();
    await this.acceptNotification(message);
  }

  private async acceptNotification(message: JsonRpcMessage): Promise<void> {
    if (message.method === 'item/agentMessage/delta') {
      this.acceptAgentMessageDelta(message.params);
      return;
    }
    if (message.method === 'item/started' || message.method === 'item/completed') {
      if (!CODEX_INERT_ITEM_TYPES.has(stringField(recordParam(message.params, 'item'), 'type') ?? '')) this.turnActed = true;
    }
    if (message.method === 'rawResponseItem/completed') {
      if (!CODEX_INERT_RAW_ITEM_TYPES.has(stringField(recordParam(message.params, 'item'), 'type') ?? '')) this.turnActed = true;
      if (await this.acceptRawResponseItem(message.params)) return;
    }
    const runtimeEvent = codexRuntimeEventFromNotification(message, this.runtimeKind);
    const reasoningEvent = codexReasoningEventFromNotification(message, this.runtimeKind);
    if (runtimeEvent) {
      const input = this.currentTurn?.input ?? this.activeInput;
      if (input) await input.effects.recordEvent(runtimeEvent);
      if (reasoningEvent) await input?.effects.recordEvent(reasoningEvent);
      return;
    }
    if (message.method === 'item/started') {
      const turn = this.currentTurn;
      if (!turn) return;
      const item = recordParam(message.params, 'item');
      const runtimeEvent = runtimeEventFromAppServerItem(message.method, item, this.runtimeKind);
      if (runtimeEvent) {
        await turn.input.effects.recordEvent(runtimeEvent);
        return;
      }
      for (const tool of providerToolCallsFromAppServerItem(item)) {
        const providerToolId = stringField(tool, 'providerToolId');
        if (providerToolId) {
          this.providerToolsById.set(providerToolId, tool);
          this.activeProviderToolIds.add(providerToolId);
          if (hasWebSearchDetails(tool)) this.recordedWebSearchDetails.add(providerToolId);
        }
        await turn.input.effects.recordToolStarted(tool);
      }
      return;
    }
    if (message.method === 'item/completed') {
      const turn = this.currentTurn;
      if (!turn) return;
      const item = recordParam(message.params, 'item');
      if (
        stringParam(message.params, 'threadId') === this.threadId
        && stringField(item ?? {}, 'type') === 'commandExecution'
      ) {
        this.refreshBackgroundTerminals();
      }
      const runtimeEvent = runtimeEventFromAppServerItem(message.method, item, this.runtimeKind);
      if (runtimeEvent) {
        await turn.input.effects.recordEvent(runtimeEvent);
        return;
      }
      for (const failure of providerToolFailuresFromAppServerItem(
        item,
        this.providerToolsById,
        this.runtimeKind,
      )) {
        await turn.input.effects.recordToolFailed(failure);
      }
      const providerToolId = item ? stringField(item, 'id') : undefined;
      if (providerToolId) {
        this.providerToolsById.delete(providerToolId);
        this.activeProviderToolIds.delete(providerToolId);
        this.resolveQuiescentWaitersIfReady();
      }
      if (item && stringField(item, 'type') === 'webSearch') {
        const turnId = stringParam(message.params, 'turnId') ?? this.currentTurn?.turnId;
        if (turnId && providerToolId && !this.recordedWebSearchDetails.has(providerToolId)) {
          void this.recordSessionFileDetails(turn.input, turnId).catch(() => undefined);
        }
      }
      return;
    }
    if (message.method === 'thread/tokenUsage/updated') {
      const tokenUsage = recordParam(message.params, 'tokenUsage');
      const usageThreadId = stringParam(message.params, 'threadId') ?? (this.threadId || this.resumingThreadId || '');
      // Counted even between runs, so the next run's record includes it.
      const usageTurnId = stringParam(message.params, 'turnId');
      const metered = this.turnUsage.accept(
        usageThreadId,
        tokenUsage,
        this.usageOrigin(usageThreadId, usageTurnId),
        usageTurnId,
      );
      const input = this.currentTurn?.input ?? this.activeInput;
      if (!input) return;
      const stats = codexContextStatsFromTokenUsage(tokenUsage, this.runtimeKind);
      if (stats) {
        const turnId = stringParam(message.params, 'turnId') ?? this.currentTurn?.turnId;
        if (turnId && !metered) this.usageByTurn.set(turnId, stats);
        await input.effects.recordEvent(stats);
      }
      return;
    }
    if (message.method === 'turn/completed') {
      const turn = recordParam(message.params, 'turn');
      const turnId = stringParam(turn, 'id');
      if (!turnId) return;
      // Another thread's turn ending is not the end of this run: its tokens stay
      // in the meter until the agent's own turn completes.
      const threadId = stringParam(message.params, 'threadId');
      const ownThread = !threadId || !this.threadId || threadId === this.threadId;
      // The turn can end before turn/start has answered with its id.
      if (ownThread && this.currentTurn && !this.currentTurn.turnId) this.turnUsage.settle(turnId);
      const usage = ownThread ? this.turnUsage.take() : undefined;
      const stats = codexSessionStatsFromTurn(turn, this.runtimeKind, usage);
      const input = this.currentTurn?.input ?? this.activeInput;
      if (input) await this.flushLinkedAgentText(input);
      if (input) void this.recordSessionFileDetails(input, turnId).catch(() => undefined);
      if (stats && input) await input.effects.recordEvent(stats);
      if (input && ownThread) {
        const lastRequest = usage ? undefined : this.usageByTurn.get(turnId);
        await input.effects.recordUsage(providerUsageFromStats(
          `${this.threadId || 'thread'}:${turnId}`,
          { ...(lastRequest ?? {}), ...(stats ?? {}) },
          { ...(this.configuredModel ? { model: this.configuredModel } : {}) },
        ));
      }
      this.usageByTurn.delete(turnId);
      this.refreshBackgroundTerminals();
      // Store the outcome before waking the waiter. Completion can arrive before
      // turn/start responds; rejecting a not-yet-awaited promise loses that race.
      const failure = stringParam(turn, 'status') === 'failed'
        ? new ProviderTurnFailedError(stringParam(recordParam(turn, 'error'), 'message')?.trim()
          || 'Codex turn failed without an error message')
        : undefined;
      this.completedTurns.set(turnId, failure);
      if (this.currentTurn?.turnId === turnId) this.currentTurn.completed.resolve();
    }
  }

  /**
   * On resume Codex replays the resumed thread's last usage update, under the
   * earlier turn's id, after the resume response. Only that thread is replayed.
   * Codex starts a turn before it answers turn/start, so the turn's first update
   * can arrive while this run's turn id is still unknown.
   */
  private usageOrigin(threadId: string, turnId: string | undefined): CodexUsageOrigin {
    if (threadId !== (this.threadId || this.resumingThreadId)) return 'run';
    const turn = this.currentTurn;
    if (!turn) return 'restored';
    if (!turn.turnId) return turnId ? 'unknown' : 'run';
    return turnId === undefined || turnId === turn.turnId ? 'run' : 'restored';
  }

  private resolveQuiescentWaitersIfReady(): void {
    this.quiescentWaiters.resolveIfReady(() => this.isQuiescent());
  }

  private rejectQuiescentWaiters(error: unknown): void {
    this.quiescentWaiters.reject(error);
  }

  private refreshBackgroundTerminals(): void {
    if (
      this.closed
      || !this.backgroundTerminalListSupported
      || !this.threadId
    ) return;
    if (this.backgroundTerminalRefresh) {
      this.backgroundTerminalRefreshQueued = true;
      return;
    }
    const refresh = this.listBackgroundTerminals()
      .then(({ count, terminals }) => {
        this.backgroundTerminalCount = count;
        this.backgroundTerminals = terminals;
      })
      .catch((error: unknown) => {
        if (!codexBackgroundTerminalListUnsupported(error)) return;
        this.backgroundTerminalListSupported = false;
        this.backgroundTerminalCount = 0;
        this.backgroundTerminals = [];
      })
      .finally(() => {
        if (this.backgroundTerminalRefresh === refresh) {
          this.backgroundTerminalRefresh = undefined;
        }
        if (this.closed || !this.backgroundTerminalListSupported) {
          this.backgroundTerminalRefreshQueued = false;
        } else if (this.backgroundTerminalRefreshQueued) {
          this.backgroundTerminalRefreshQueued = false;
          this.refreshBackgroundTerminals();
          return;
        }
        this.resolveQuiescentWaitersIfReady();
        if (!this.closed && this.backgroundTerminalCount > 0) {
          this.scheduleBackgroundTerminalPoll();
        }
      });
    this.backgroundTerminalRefresh = refresh;
  }

  private async listBackgroundTerminals(): Promise<{ count: number; terminals: ProviderBackgroundTask[] }> {
    const previous = new Map(this.backgroundTerminals.map((terminal) => [terminal.id, terminal]));
    const observedAt = new Date().toISOString();
    const itemId = (this.currentTurn?.input ?? this.activeInput)?.itemId;
    const terminals: ProviderBackgroundTask[] = [];
    let count = 0;
    let cursor: string | undefined;
    do {
      const result = asRecord(await this.request('thread/backgroundTerminals/list', {
        ...(cursor ? { cursor } : {}),
        limit: 100,
        threadId: this.threadId,
      }));
      const data = result?.['data'];
      if (!Array.isArray(data)) {
        throw new Error('Codex background terminal list response is missing data');
      }
      count += data.length;
      for (const entry of data) {
        const terminal = asRecord(entry);
        const id = backgroundToolCallId(terminal?.['processId']);
        if (!id) continue;
        const known = previous.get(id);
        // Codex reports no start time or owning turn: keep what Anima saw first.
        const task: ProviderBackgroundTask = {
          description: backgroundTaskText(stringField(terminal, 'command') ?? '', 200),
          id,
          kind: 'shell',
          startedAt: known?.startedAt ?? observedAt,
          status: 'running',
        };
        const owner = known ? known.itemId : itemId;
        const toolCallId = backgroundToolCallId(terminal?.['itemId']);
        if (owner) task.itemId = owner;
        if (toolCallId) task.toolCallId = toolCallId;
        terminals.push(task);
      }
      cursor = stringField(result, 'nextCursor');
    } while (cursor);
    return { count, terminals };
  }

  private scheduleBackgroundTerminalPoll(): void {
    if (this.backgroundTerminalPoll) return;
    this.backgroundTerminalPoll = setTimeout(() => {
      this.backgroundTerminalPoll = undefined;
      this.refreshBackgroundTerminals();
    }, 2_000);
    this.backgroundTerminalPoll.unref?.();
  }

  private closeBackgroundTerminalTracking(): void {
    this.closed = true;
    if (this.backgroundTerminalPoll) clearTimeout(this.backgroundTerminalPoll);
    this.backgroundTerminalPoll = undefined;
    this.backgroundTerminalCount = 0;
    this.backgroundTerminals = [];
    this.backgroundTerminalRefreshQueued = false;
  }

  private acceptAgentMessageDelta(params: Record<string, unknown> | undefined): void {
    const turnId = stringParam(params, 'turnId');
    const delta = stringParam(params, 'delta');
    if (!delta) return;
    const subagentLinkage = codexSubagentLinkageFromRecord(params);
    if (Object.keys(subagentLinkage).length === 0) {
      if (turnId) this.textByTurn.set(turnId, `${this.textByTurn.get(turnId) ?? ''}${delta}`);
      return;
    }
    const itemId =
      stringParam(params, 'itemId') ??
      stringParam(params, 'subRunId') ??
      stringParam(params, 'sub_run_id') ??
      stringParam(params, 'threadId') ??
      'subagent';
    const current = this.linkedTextByItem.get(itemId);
    this.linkedTextByItem.set(itemId, {
      payload: {
        eventType: 'codex.agent.message',
        ...subagentLinkage,
      },
      text: `${current?.text ?? ''}${delta}`,
    });
  }

  private async flushLinkedAgentText(input: AgentRuntimeInput): Promise<void> {
    for (const entry of this.linkedTextByItem.values()) {
      if (entry.text.trim()) await input.effects.recordAgentText(entry.text.trim(), entry.payload);
    }
    this.linkedTextByItem.clear();
  }

  private async acceptRawResponseItem(params: Record<string, unknown> | undefined): Promise<boolean> {
    const input = this.currentTurn?.input ?? this.activeInput;
    if (!input) return false;
    const item = recordParam(params, 'item');
    const spawnCall = codexSubagentSpawnCallFromRawResponseItem(item);
    if (spawnCall) {
      this.pendingSubagentSpawns.set(spawnCall.parentToolCallId, spawnCall);
      await this.recordSubagentParentTool(input, spawnCall);
      return true;
    }

    const spawnOutput = codexSubagentSpawnOutputFromRawResponseItem(item);
    if (!spawnOutput) return false;
    const spawn = this.pendingSubagentSpawns.get(spawnOutput.callId);
    if (!spawn) return false;
    this.pendingSubagentSpawns.delete(spawnOutput.callId);
    void this.recordSpawnedSubagent(input, spawn, spawnOutput).catch(() => undefined);
    return true;
  }

  private async recordSessionFileDetails(input: AgentRuntimeInput, turnId: string): Promise<void> {
    if (!this.threadId) return;
    // Read the offset before any await. Turns run one at a time, so the start
    // of the last turn scanned cannot be past the start of this one.
    const offset = this.sessionScanOffset;
    const path = this.sessionFilePath ?? await findCodexSessionFile(codexSessionsRoot(input.env), this.threadId);
    if (!path) return;
    this.sessionFilePath = path;
    const scan = await scanCodexSessionFile(path, offset, turnId).catch(() => undefined);
    if (!scan) return;
    if (scan.turnStartOffset !== undefined) this.sessionScanOffset = scan.turnStartOffset;
    for (const pair of scan.spawnPairs) {
      await this.recordSubagentParentTool(input, pair.spawn);
      await this.recordSpawnedSubagent(input, pair.spawn, pair.output);
    }
    for (const search of scan.webSearches) {
      const providerToolId = stringField(search, 'providerToolId');
      if (!providerToolId || this.recordedWebSearchDetails.has(providerToolId)) continue;
      this.recordedWebSearchDetails.add(providerToolId);
      await input.effects.recordToolStarted(search);
    }
  }

  private async recordSubagentParentTool(
    input: AgentRuntimeInput,
    spawn: PendingCodexSubagentSpawn,
  ): Promise<void> {
    if (this.recordedSubagentParents.has(spawn.parentToolCallId)) return;
    this.recordedSubagentParents.add(spawn.parentToolCallId);
    await input.effects.recordToolStarted({
      provider: 'codex-cli',
      providerToolId: spawn.parentToolCallId,
      providerToolName: 'Agent',
      tool: 'codex.agent',
    });
  }

  private async recordSpawnedSubagent(
    input: AgentRuntimeInput,
    spawn: PendingCodexSubagentSpawn,
    spawnOutput: { name?: string; subRunId: string },
  ): Promise<void> {
    const childKey = `${spawn.parentToolCallId}:${spawnOutput.subRunId}`;
    if (this.recordedSubagentChildren.has(childKey)) return;
    this.recordedSubagentChildren.add(childKey);
    const childMetadata = await this.readSubagentThreadMetadata(spawnOutput.subRunId).catch(() => ({}));
    const name = stringField(childMetadata, 'name') ?? spawnOutput.name;
    const role = stringField(childMetadata, 'role') ?? spawn.role;
    const model = stringField(childMetadata, 'model');
    await input.effects.recordAgentText(
      name ? `Started subagent ${name}` : 'Started subagent',
      {
        eventType: 'codex.subagent.delegated',
        depth: 1,
        parentToolCallId: spawn.parentToolCallId,
        subRunId: spawnOutput.subRunId,
        ...(name ? { name } : {}),
        ...(role ? { role } : {}),
        ...(model ? { model } : {}),
      },
    );
  }

  private async readSubagentThreadMetadata(threadId: string): Promise<Record<string, unknown>> {
    const result = asRecord(await this.request('thread/resume', { threadId, ...RESUME_WITHOUT_HISTORY }));
    try {
      await this.request('thread/unsubscribe', { threadId });
    } catch {
      // Best-effort only: the metadata lookup has already completed, and old
      // app-server builds may not expose unsubscribe for resumed threads.
    }
    return codexThreadMetadataFromResumeResponse(result);
  }
}

function codexVersionFromUserAgent(userAgent: string | undefined): string | undefined {
  return userAgent?.match(/\/(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\b/)?.[1];
}

function codexMissingToolOutputMessage(text: string): boolean {
  return /Custom tool call output is missing for call id:\s*call_[A-Za-z0-9_-]+/i.test(text);
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((promiseResolve, promiseReject) => {
    resolve = promiseResolve;
    reject = promiseReject;
  });
  return { promise, reject, resolve };
}

function threadFromResponse(value: unknown): CodexThread {
  const record = asRecord(asRecord(value)?.['thread']);
  if (!record) throw new Error('Codex app-server response missing thread');
  const id = typeof record['id'] === 'string' ? record['id'] : undefined;
  if (!id) throw new Error('Codex app-server thread response missing id');
  return { id };
}

function turnIdFromResponse(value: unknown): string {
  const turn = asRecord(asRecord(value)?.['turn']);
  if (!turn) throw new Error('Codex app-server response missing turn');
  const id = turn['id'];
  if (typeof id !== 'string' || !id) throw new Error('Codex app-server turn response missing id');
  return id;
}

function codexThreadMetadataFromResumeResponse(value: Record<string, unknown> | undefined): Record<string, unknown> {
  const thread = asRecord(value?.['thread']);
  const name = stringField(thread, 'agentNickname') ?? stringField(thread, 'agent_nickname');
  const role = stringField(thread, 'agentRole') ?? stringField(thread, 'agent_role');
  const model = stringField(value, 'model');
  return {
    ...(name ? { name } : {}),
    ...(role ? { role } : {}),
    ...(model ? { model } : {}),
  };
}

function hasWebSearchDetails(payload: Record<string, unknown>): boolean {
  return Boolean(
    stringField(payload, 'query') ||
    stringField(payload, 'target') ||
    stringField(payload, 'url') ||
    stringField(payload, 'pattern'),
  );
}

function codexBackgroundTerminalListUnsupported(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /-32601|method not found|experimental method/i.test(message);
}
