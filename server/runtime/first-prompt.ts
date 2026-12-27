import type { InboxItem } from '../../shared/inbox.js';
import { errorMessage } from '../ids.js';
import type { WakeQueueService } from '../inbox/wake-queue.service.js';
import type { AgentRuntime } from '../providers/contract.js';
import { commitCursorDelivery, cursorsBefore, type CursorDeliveryPlan } from './cursor-delivery.js';

interface FirstPromptInput {
  agentRuntime: AgentRuntime;
  item: InboxItem;
  logger: Pick<Console, 'error'>;
  /** They are done and out of the queue; an earlier run may have put 👀 on them. */
  onShownSettled: (items: InboxItem[]) => void;
  plan?: CursorDeliveryPlan;
  queue: WakeQueueService;
  workerId: string;
}

/**
 * The prompt a run begins with can show more than its item: messages that were
 * waiting too, and messages without a wake of their own. The agent may read it
 * minutes later, when it has to compact first, or never, when the run is cut short.
 * So until it has, waiting messages stay in the queue, attached to the run, and the
 * item remembers where the cursors stood. A run cut short then puts all of it back.
 * Once the agent has read the prompt, its session has the messages and they are settled.
 */
export class FirstPrompt {
  /** The waiting messages it shows, until the agent has read it. Unset when it shows its item only. */
  private shown?: string[];
  private readReported = false;

  constructor(private readonly input: FirstPromptInput) {}

  /** The provider starts on it. Called again when the run retries after a crash. */
  async started(): Promise<void> {
    const { item, plan, queue, workerId } = this.input;
    this.readReported = false;
    if (!plan || plan.committed) return;
    const before = cursorsBefore(plan, [item]);
    // Before the cursors move, so that a process that dies in between loses nothing.
    if (before) await queue.recordShownAfter(item.id, before);
    const { coalesced } = await commitCursorDelivery({ plan, queue, run: { itemId: item.id, workerId } });
    if (before) this.shown = coalesced.map((shown) => shown.id);
  }

  /** The provider says it gave the prompt to the model. */
  reportedRead(): void {
    this.readReported = true;
  }

  /**
   * The agent answered or called a tool. A provider that reports reading can also be
   * finishing background work from an earlier turn, so there its report has to come first.
   */
  progress(): void {
    if (!this.shown || (!this.readReported && this.input.agentRuntime.reportsItemsRead?.())) return;
    const { item, logger, onShownSettled, queue } = this.input;
    const shown = this.shown;
    this.shown = undefined;
    void queue.settleShown(item.id, shown).then(onShownSettled).catch((error: unknown) => {
      logger.error(`Runtime worker could not settle what the first prompt of ${item.id} showed: ${errorMessage(error)}`);
    });
  }
}
