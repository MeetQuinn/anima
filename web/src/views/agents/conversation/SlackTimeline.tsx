import { memo, useState } from 'react';
import {
  CornerDownRight,
  MessageCircle,
  MessageSquareQuote,
  MessageSquareReply,
  SmilePlus,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { Avatar } from '@/components/ui/avatar';
import { Pressable } from '@/components/ui/button';
import { TextLink } from '@/components/ui/link';
import { renderMrkdwn } from '@/lib/mrkdwn';
import { emojiGlyph } from '@/lib/emoji';
import { clockHM, dateTimeFull } from '@/lib/format';
import {
  inboundFiles,
  inboundPreviews,
  inboundText,
  isReplyMeta,
  threadDomId,
  threadMetaOf,
  type MessageGroup,
  type ThreadContext,
  type ThreadParentInfo,
} from '@/lib/message-model';
import { AttachedFiles, UploadedFile } from '../activity/Attachments';
import type { ActivityFeedItem, SurfaceChip } from '@/lib/activity-feed';
import type { SlackMessagePreview } from '@shared/inbox';
import { FoldToggle } from './FoldToggle';

// ---------------------------------------------------------------------------
// Shared Slack-style conversation renderer
//
// Extracted from the Channels tab (#317) so the Activity tab can reuse the
// exact same Slack-style rendering for its conversation layer (iris-approved
// layered sourcing `1782412048`). The rule: read the conversation like Slack,
// not like the retired audit register. Messages sit left-aligned with an
// author avatar + name + time; consecutive same-author messages collapse under
// one byline; day dividers separate the stream. Read-only (no composer).
//
// Two axes share this renderer:
//   • Channels — single channel, no surface chip. `resolveAuthor` is
//     channel-scoped (DM avatar from the channel).
//   • Activity — cross-channel timeline. `resolveAuthor` is injected and a
//     `resolveSurface` adds a per-group surface chip + breaks groups when the
//     channel changes (so two channels never collapse into one byline).
//
// The presentation-free data model (message classification, author readers,
// author grouping, thread meta) lives in `@/lib/message-model`; the shared
// timeline chrome (day dividers, system-event pill) in
// `@/components/TimelineRows`. This file is the message rendering only.
// ---------------------------------------------------------------------------

// A line of words stops where it is still easy to read, however wide the window.
const WORDS = 'max-w-[80ch] whitespace-pre-wrap break-words type-body text-text';

// One message's content (text + files), avatar/byline handled by the group.
export function MessageBody({ item, agentId }: { item: ActivityFeedItem; agentId: string }) {
  if (item.kind === 'message-in') {
    const text = inboundText(item.message).trim();
    const files = inboundFiles(item.message);
    const previews = inboundPreviews(item.message);
    return (
      <>
        {item.medium === 'chat' && <MessageMedium />}
        {text && (
          <div className={WORDS}>
            {renderMrkdwn(text)}
          </div>
        )}
        {files.length > 0 && <AttachedFiles files={files} agentId={agentId} />}
        {previews.length > 0 && <SlackPreviewCards previews={previews} />}
        {!!item.before?.length && <SaidBefore key={item.message.messageId} turns={item.before} />}
      </>
    );
  }
  if (item.kind === 'message-out') {
    const text = item.text.trim();
    if (!text)
      return <span className="type-ui text-text-subtle">(empty message)</span>;
    return (
      <>
        {item.medium === 'chat' && <MessageMedium />}
        <div className={WORDS}>
          {renderMrkdwn(text)}
          {item.isEdit && <span className="type-meta text-text-subtle"> (edited)</span>}
        </div>
      </>
    );
  }
  if (item.kind === 'file-out') {
    const caption = item.caption.trim();
    return (
      <>
        {caption && (
          <div className={WORDS}>
            {renderMrkdwn(caption)}
          </div>
        )}
        <div className="mt-1 flex flex-wrap gap-2">
          {item.files.map((file) => (
            <UploadedFile key={file.fileId} file={file} agentId={agentId} />
          ))}
        </div>
      </>
    );
  }
  if (item.kind !== 'reaction-out') return null;
  // reaction-out: a lightweight signal, not a full message.
  const verb = item.action === 'removed' ? 'removed reaction' : 'reacted';
  // Render the actual Unicode glyph (what Slack shows) when we have a mapping;
  // workspace-custom emoji have no Unicode equivalent → keep the `:name:` mono
  // chip so the reaction still reads. Mirrors ReactOutRow.
  const glyph = item.emoji ? emojiGlyph(item.emoji) : undefined;
  return (
    <span className="inline-flex items-center gap-1.5 type-ui text-text-muted">
      <SmilePlus className="size-3.5 text-text-subtle" aria-hidden />
      {verb}
      {item.emoji &&
        (glyph ? (
          <span className="type-body" title={`:${item.emoji}:`} aria-label={item.emoji}>
            {glyph}
          </span>
        ) : (
          <code className="rounded-sm bg-surface-raised px-1 py-0.5 type-ui text-text-muted">
            :{item.emoji}:
          </code>
        ))}
    </span>
  );
}

function MessageMedium() {
  return <span className="mb-1 inline-flex items-center gap-1 type-meta text-text-subtle"><MessageCircle aria-hidden className="size-3" />Zoom chat</span>;
}

// The rest of a Zoom request: what the others said before the one who asked.
function SaidBefore({ turns }: { turns: { name: string; text: string; medium?: 'chat' }[] }) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <FoldToggle open={open} onToggle={() => setOpen(!open)}>
        {turns.length} earlier line{turns.length !== 1 ? 's' : ''}
      </FoldToggle>
      {open && (
        <ol className="my-1 flex flex-col gap-1 border-l-2 border-border-soft/50 pl-3">
          {turns.map(({ name, text, medium }, index) => (
            <li key={index} className="max-w-[80ch] break-words type-ui text-text-muted">
              <span className="font-medium text-text">{name}</span>{medium === 'chat' && <span className="ml-1 type-meta text-text-subtle">Chat</span>} {text}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function SlackPreviewCards({ previews }: { previews: SlackMessagePreview[] }) {
  return (
    <div className="mt-2 flex flex-col gap-2">
      {previews.map((preview, index) => (
        <SlackPreviewCard key={`${preview.fromUrl ?? preview.channelId ?? 'preview'}:${preview.messageTs ?? index}`} preview={preview} />
      ))}
    </div>
  );
}

function SlackPreviewCard({ preview }: { preview: SlackMessagePreview }) {
  const author = preview.authorName || preview.authorSubname || preview.authorId || 'Slack message';
  const meta = [
    author,
    preview.channelId,
    preview.isPrivate ? 'private' : '',
  ].filter(Boolean).join(' · ');
  return (
    <div className="max-w-full rounded-md border border-border-soft bg-surface-raised/65 px-3 py-2">
      <div className="mb-1 flex min-w-0 items-center gap-1.5 type-meta text-text-subtle">
        <MessageSquareQuote className="size-3.5 shrink-0" aria-hidden />
        <span className="shrink-0 type-label font-semibold">Slack preview</span>
        {meta && <span className="min-w-0 truncate">· {meta}</span>}
        {preview.fromUrl && (
          <TextLink href={preview.fromUrl} className="ml-auto shrink-0">
            Open
          </TextLink>
        )}
      </div>
      <div className="whitespace-pre-wrap break-words type-ui text-text-muted">
        {renderMrkdwn(preview.text)}
      </div>
    </div>
  );
}

// Small muted surface chip for the cross-channel byline (Activity axis). The
// label already carries its kind marker (`#prod` / `@handle`), so no icon.
//
// When the chip maps to a real Slack conversation (`channelId` present), it
// becomes a link to that channel in the Channels tab, so a user reading the
// cross-channel Activity timeline can jump straight to a surface for detail.
// The chip is the affordance (iris-locked): pointer + hover underline/accent so
// it reads as clickable, focusable with an aria-label naming the destination.
// Rows with no resolvable channel (reminder / onboarding / unknown) render the
// plain non-interactive chip, so we never link to nowhere. This chip only
// renders in Activity (Channels passes no surface resolver), so the link is
// inherently active-only there.
const SURFACE_CHIP_BASE =
  'shrink-0 truncate rounded-sm bg-surface-raised px-1.5 py-px type-meta text-text-subtle';

function GroupSurfaceChip({ chip, agentId }: { chip: SurfaceChip; agentId: string }) {
  if (chip.href) {
    const labelWithTitle = chip.linkTitle ? `${chip.linkTitle}: ${chip.label}` : chip.label;
    return (
      <a href={chip.href} target="_blank" rel="noreferrer" title={labelWithTitle}
        aria-label={labelWithTitle}
        className="min-w-0 truncate rounded-sm bg-surface-raised px-1.5 py-px type-meta text-text-subtle underline-offset-2 hover:text-accent hover:underline">
        {chip.label}
      </a>
    );
  }
  if (!chip.channelId || !agentId) {
    return <span className={SURFACE_CHIP_BASE}>{chip.label}</span>;
  }
  return (
    <Link
      to={`/agents/${agentId}/channels?c=${encodeURIComponent(chip.channelId)}`}
      aria-label={`Open ${chip.label} in Channels`}
      className={`${SURFACE_CHIP_BASE} cursor-pointer underline-offset-2 transition-colors hover:text-accent hover:underline`}
    >
      {chip.label}
    </Link>
  );
}

function flashThreadTarget(threadTs: string) {
  const el = document.getElementById(threadDomId(threadTs));
  if (!el) return;
  el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  // Soft arrival flash: the wrapper has transition-colors, so adding then
  // removing a faint accent wash fades in and out gently.
  el.classList.add('bg-accent-soft');
  window.setTimeout(() => el.classList.remove('bg-accent-soft'), 1200);
}

// The clickable back-reference on a reply. Degrades to plain, non-interactive
// muted text when the parent is outside the loaded window (never a dead click,
// and never *looks* clickable).
function ThreadBackRef({ threadTs, parent }: { threadTs: string; parent?: ThreadParentInfo }) {
  if (!parent) {
    return (
      <div className="flex items-center gap-1 type-meta text-text-subtle">
        <CornerDownRight className="size-3 shrink-0 text-text-subtle" aria-hidden />
        <span>reply in thread</span>
      </div>
    );
  }
  return (
    <Pressable
      onClick={() => flashThreadTarget(threadTs)}
      aria-label={`Jump to the message this replies to, by ${parent.author}`}
      className="group/threadref flex min-w-0 items-center gap-1 self-start rounded-sm type-meta text-text-subtle transition-colors hover:text-accent"
    >
      <CornerDownRight
        className="size-3 shrink-0 text-text-subtle transition-colors group-hover/threadref:text-accent"
        aria-hidden
      />
      <span className="min-w-0 truncate">
        re: <span className="font-medium text-text-muted">{parent.author}</span>
        {parent.snippet && <span> · “{parent.snippet}”</span>}
      </span>
    </Pressable>
  );
}

// Quiet forward-scent on a thread-starter: announces threads exist at all.
function ReplyCountBadge({ count, exact }: { count: number; exact: boolean }) {
  const noun = exact && count === 1 ? 'reply' : 'replies';
  return (
    <span className="inline-flex items-center gap-1 self-start type-meta text-text-subtle">
      <MessageSquareReply className="size-3 shrink-0 text-text-subtle" aria-hidden />
      {exact ? count : `${count}+`} {noun}
    </span>
  );
}

// Groups are rebuilt (new wrapper objects) on every render of the parent, but
// the feed items inside them keep identity while the underlying data is
// unchanged. Compare on the rendered inputs so a poll that touches nothing in
// this group skips its mrkdwn re-render.
export function messageGroupRowPropsEqual(
  prev: { group: MessageGroup; agentId: string; threadContext?: ThreadContext },
  next: { group: MessageGroup; agentId: string; threadContext?: ThreadContext },
): boolean {
  if (prev.agentId !== next.agentId || prev.threadContext !== next.threadContext) return false;
  const a = prev.group;
  const b = next.group;
  if (a === b) return true;
  if (
    a.author.key !== b.author.key ||
    a.author.name !== b.author.name ||
    a.author.avatarUrl !== b.author.avatarUrl ||
    a.author.color !== b.author.color ||
    a.surfaceKey !== b.surfaceKey ||
    a.surface?.label !== b.surface?.label ||
    a.surface?.channelId !== b.surface?.channelId ||
    a.surface?.href !== b.surface?.href ||
    a.surface?.linkTitle !== b.surface?.linkTitle ||
    a.surface?.issueKey !== b.surface?.issueKey ||
    a.surface?.issueTitle !== b.surface?.issueTitle ||
    a.surface?.platform !== b.surface?.platform ||
    a.startTs !== b.startTs ||
    a.items.length !== b.items.length
  )
    return false;
  for (let i = 0; i < a.items.length; i += 1) {
    if (a.items[i]!.item !== b.items[i]!.item || a.items[i]!.key !== b.items[i]!.key) return false;
  }
  return true;
}

export const MessageGroupRow = memo(MessageGroupRowImpl, messageGroupRowPropsEqual);

function MessageGroupRowImpl({
  group,
  agentId,
  threadContext,
}: {
  group: MessageGroup;
  agentId: string;
  threadContext?: ThreadContext;
}) {
  return (
    <div className="flex gap-2.5 px-1 py-1.5">
      <Avatar src={group.author.avatarUrl} name={group.author.name} color={group.author.color} size={36} />
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2">
          <span className={`truncate type-ui font-semibold text-text${group.surface?.href ? ' max-w-[40%] shrink-0' : ''}`}>
            {group.author.name}
          </span>
          <span
            className="shrink-0 cursor-default type-meta text-text-subtle"
            title={dateTimeFull(group.startTs)}
          >
            {clockHM(group.startTs)}
          </span>
          {group.surface && <GroupSurfaceChip chip={group.surface} agentId={agentId} />}
        </div>
        <div className="mt-0.5 flex flex-col gap-1">
          {group.items.map(({ item, key }) => {
            // Thread decoration (Channels only). meta is empty for Activity (no
            // context) and for system rows, so both fall through untouched.
            const meta = threadContext ? threadMetaOf(item) : {};
            const reply = isReplyMeta(meta);
            const parent =
              reply && meta.threadTs ? threadContext!.parentByTs.get(meta.threadTs) : undefined;
            const replyCount =
              threadContext && meta.messageTs
                ? threadContext.replyCountByTs.get(meta.messageTs) ?? 0
                : 0;
            // Wrap each message in a title-bearing div so hovering any row (not
            // just the group's header time) surfaces its own full date + time.
            // The inner flex-col gap-1 mirrors the prior layout: MessageBody's
            // fragment parts stay gap-1 siblings. A reply gets a shallow muted
            // left rule + the back-ref; a thread-starter gets the reply badge.
            return (
              <div
                key={key}
                {...(threadContext && meta.messageTs ? { id: threadDomId(meta.messageTs) } : {})}
                title={dateTimeFull(item.timestamp)}
                className={[
                  'flex flex-col gap-1',
                  // Thread-only classes: `rounded-sm transition-colors duration-500`
                  // exist solely for the Channels flash target, so gate them behind
                  // threadContext. With no context the class string is exactly the
                  // prior `flex flex-col gap-1` — Activity stays literally identical.
                  threadContext ? 'rounded-sm transition-colors duration-500' : '',
                  reply ? 'border-l-2 border-border-soft/70 pl-2.5' : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
              >
                {reply && meta.threadTs && (
                  <ThreadBackRef threadTs={meta.threadTs} parent={parent} />
                )}
                <MessageBody item={item} agentId={agentId} />
                {replyCount > 0 && (
                  <ReplyCountBadge count={replyCount} exact={threadContext!.countsExact} />
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
