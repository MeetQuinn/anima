import type { ProviderSessionCorruptionReason } from '../providers/session-corruption.js';

export const RUNTIME_RESTART_CONTINUATION_NOTE = [
  'Anima note: the runtime restarted while this task was in progress.',
  'Continue the same task from the current session; do not repeat completed external side effects.',
  'Check `anima outbox` for what you already sent and `anima inbox` for what arrived before re-sending anything.',
  'Before continuing, reconcile subagents from the interrupted task: inspect their results, files, native session history, and any surviving processes. Collect completed work; resume an interrupted subagent in the same provider session when supported, otherwise reassign only the unfinished work that is still authorized. Respect cancellations and current task ownership. A restored main session does not prove its subagents are still running. Check external-action receipts before repeating any side effect.',
].join('\n');

/** For a task a restart interrupted when nothing shows the session it resumes in worked on it. */
export const RUNTIME_RESTART_RESEND_NOTE = [
  'Anima note: the runtime restarted while this task was in progress, and the current session may not have seen it, so Anima is sending the task again below.',
  'If this session already has the task, continue it from where it stopped. Otherwise continue it from the current files, conversation, and connected chat state. Do not repeat completed external side effects.',
  'Check `anima outbox` for what you already sent and `anima inbox` for what arrived before re-sending anything.',
  'The interrupted run may have started subagents. Inspect their results, files, and any surviving processes, and collect completed work before you reassign anything. Check external-action receipts before repeating any side effect.',
].join('\n');

export const DEFERRED_WAKE_RETRY_NOTE = [
  'Anima note: an operator clicked Retry now on a wake that was parked for a provider rate-limit reset.',
  'The original deferred item was invalidated so it will not run again when the reset time arrives.',
  'Handle the missed request now and reply on the original Slack surface below.',
  'Do not repeat completed external side effects; check `anima outbox` / conversation state before redoing anything.',
].join('\n');

export const STALLED_RUN_NOTE = [
  'Anima note: your previous run showed no provider activity for several minutes while this message was waiting, so Anima stopped it before you saw this message.',
  'Whatever command or tool that run was in did not finish, and its process may still be running. Answer this message first. Before retrying that work, find out why it hung and use a narrower command or run it in the background.',
].join('\n');

export const READ_BEFORE_NOTE = [
  'Anima note: this wake repeats a message you already got, because the run you got it in ended early. Other messages shown with it are new.',
  'Check what you already did about it before you act; `anima outbox` shows what you sent. Then finish what is still open.',
  'Messages you got earlier in that run are not repeated. If you left any of them open, finish those too.',
].join('\n');

export function providerCrashRetryNote(): string {
  return [
    'Anima note: the previous provider process crashed before completing this same item.',
    'Continue the original task from the current files, conversation, and connected chat state.',
    'Do not repeat completed external side effects such as chat messages, file sends, or file edits; check `anima outbox` for what already went out, and inspect files/state, before redoing anything.',
  ].join('\n');
}

export function providerTransientRetryNote(): string {
  return [
    'Anima note: the previous attempt at this same item stopped on a transient provider error (network, overload, or a safeguard false positive), so Anima is re-sending it on the same session.',
    'Continue the original task from the current files, conversation, and connected chat state.',
    'Do not repeat completed external side effects such as chat messages, file sends, or file edits; check `anima outbox` for what already went out, and inspect files/state, before redoing anything.',
  ].join('\n');
}

export function providerSessionRecoveryNote(reason?: ProviderSessionCorruptionReason): string {
  return [
    reason === 'request_too_large'
      ? 'Anima note: the previous provider session grew past the size the provider accepts in one request, usually from images in tool output, so Anima archived it and started a fresh session for this same item.'
      : 'Anima note: the previous provider session was corrupted, so Anima archived it and started a fresh session for this same item.',
    'Continue the original task from the current files, conversation, and connected chat state.',
    'Do not repeat completed external side effects such as chat messages, file sends, or file edits; check `anima outbox` for what already went out, and inspect files/state, before redoing anything.',
  ].join('\n');
}

export function slackChannelAttentionNote(channelId: string): string {
  const command = `anima subscription mute --channel ${channelId}`;
  return `Anima note: you've been reading channel ${channelId} without posting. If it is not relevant, mute it with \`${command}\`.`;
}

export function slackThreadAttentionNote(channelId: string, threadTs: string): string {
  const command = `anima subscription mute --channel ${channelId} --thread-ts ${threadTs}`;
  return `Anima note: you've been reading thread ${threadTs} in ${channelId} without posting. If it is not relevant, mute it with \`${command}\`.`;
}

export function feishuChatAttentionNote(chatId: string): string {
  const command = `anima subscription mute --chat-id ${chatId}`;
  return `Anima note: you've been reading Feishu chat ${chatId} without posting. If it is not relevant, mute it with \`${command}\`.`;
}
