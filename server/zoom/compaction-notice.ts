import { requestMeetingContext, requestZoomStatus } from './bridge.js';

const COMPACTING = "Your backend is compacting its memory and can't work on anything until that's done, usually in about two minutes, sometimes in more than five. It still gets what you delegate and works on it afterwards.";
const DONE = 'Your backend has finished compacting its memory and can work again.';

/**
 * Compaction holds up every question from a call, and the voice can't see it.
 * It gets the fact and decides whether the people in the room should hear it.
 */
export class CompactionNotice {
  private toldMeeting?: string;
  private last = Promise.resolve();

  /** Never waits for the voice, and never fails the agent's work. */
  observe(agentId: string, event: Record<string, unknown>): void {
    const phase = /\.compact\.(started|completed|failed)$/.exec(String(event['eventType']))?.[1];
    // A subagent compacts on its own. The agent can still take questions.
    if (!phase || event['subRunId'] || event['parentToolCallId']) return;
    this.last = this.last.then(() => (phase === 'started' ? this.started(agentId) : this.ended(agentId)))
      // Usually there's no dashboard, or the call has just ended.
      .catch(() => undefined);
  }

  // Claude Code repeats the start every 30 seconds, so a voice that connects
  // in the middle still hears it.
  private async started(agentId: string) {
    const { meeting } = await requestZoomStatus(agentId);
    if (meeting?.state !== 'speaking' || !meeting.id || meeting.id === this.toldMeeting) return;
    await requestMeetingContext(agentId, { meetingId: meeting.id, kind: 'inform', text: COMPACTING });
    this.toldMeeting = meeting.id;
  }

  private async ended(agentId: string) {
    const meetingId = this.toldMeeting;
    if (!meetingId) return;
    this.toldMeeting = undefined;
    await requestMeetingContext(agentId, { meetingId, kind: 'inform', text: DONE });
  }
}
