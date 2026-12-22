import { agentConnectionDisplay } from '@/lib/platform-connection';
import { slackConnectionDisplay } from '@/lib/slack-connection';
import { Fragment, useId, useLayoutEffect, useMemo, useReducer, useRef, useState, type ReactNode, type Ref } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  AlertCircle,
  BrainCircuit,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Loader2,
  Power,
  X,
} from 'lucide-react';
import {
  fetchAgentFeishuScopeStatus,
  refreshDashboardData,
  retryDeferredWakeNow,
} from '@/api/agents';
import { type ActivityFeedItem } from '@/lib/activity-feed';
import { fetchZoomActivity, zoomStatusKey } from '@/api/zoom';
import { groupZoomActivity } from '@/lib/zoom-activity';
import { buildActivityAuthorResolvers } from '@/lib/activity-authors';
import {
  activityCoverageDecision,
  buildBlocks,
  buildLinearIssueHeadings,
  buildTimelineByDay,
  currentTurnHasStep as buildCurrentTurnHasStep,
  latestCurrentItemActivity as buildLatestCurrentItemActivity,
  latestMessageKey as buildLatestMessageKey,
  oldestActivityTimestamp,
  oldestConversationTimestamp,
  sortConversationItems,
  type Step,
} from '@/lib/activity-timeline';
import { activityRow, isNarrativeStep } from '@/lib/activities';
import { clockHM, formatRelativeShort } from '@/lib/format';
import { queryKeys } from '@/lib/query-keys';
import { useAgents, useAgentStatuses } from '@/hooks/useAgentDirectory';
import { useConnectionNow, useConnectionRevalidation } from '@/hooks/useConnectionNow';
import {
  agentHealthDegradedText,
  agentHealthReasonText,
  agentHealthRecoveredFresh,
} from '@/lib/agent-health';
import { groupByAuthor } from '@/lib/message-model';
import { EmptyMessage } from '@/components/EmptyMessage';
import { DayLabelPill, SystemEventRow } from '@/components/TimelineRows';
import { MessageGroupRow } from '../conversation/SlackTimeline';
import { LinearActivityGroup } from './LinearActivityGroup';
import { ZoomActivityGroup } from './ZoomActivityGroup';
import { StepRow, WorkingIndicator } from './AuditRows';
import { BackgroundTasksPanel, type BackgroundTaskSources } from './BackgroundTasks';
import { useActivityCoverageAutoFetch } from './useActivityCoverageAutoFetch';
import { useActivityFeeds } from './useActivityFeeds';
import { useFeishuOnboardingBanners } from './useFeishuOnboardingBanners';
import { useStickToBottom } from './useStickToBottom';
import type { Activity as ActivityRecord } from '@shared/activity';
import type { AgentFeishuScopeAuthUrl } from '@shared/agent-config';
import type { AgentStatusSummary, DeferredWakeSummary } from '@shared/snapshot';
import { agentWorkState, agentWorkStateLabel } from '@/lib/agent-work-state';

// ---------------------------------------------------------------------------
// Step lane — the subordinate register. A run of consecutive tool steps sits
// indented under the conversation behind a hairline rule, smaller + muted
// (chrome register), so steps read as a secondary trace beneath the Slack-style
// messages rather than competing with them. Per-step expand-for-full lives in
// StepRow itself (the depth that matters; iris-locked `795d974`).
// ---------------------------------------------------------------------------

function StepLane({ children }: { children: ReactNode }) {
  return (
    <div className="my-1 ml-1.5 border-l-2 border-border-soft/50 pl-2 md:ml-2 md:pl-3">
      {children}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Folded step run — the non-special register.
//
// A contiguous run of non-special steps collapses behind a `▸ N steps`
// disclosure sitting in its own chronological slot. Expand state is keyed by
// the run's first-step activityId (stable across refetches). The body uses the
// grid 0fr/1fr trick so expand and collapse animate smoothly; the live run's
// trailing fold is forced open while streaming and animates shut on completion.
// ---------------------------------------------------------------------------

// Avatar-width left gutter so step content lines up under the message body (not
// under the avatar), mirroring MessageGroupRow's `flex gap-2.5 px-1` + `h-9 w-9`.
function StepGutter({ children }: { children: ReactNode }) {
  return (
    <div className="flex gap-2.5 px-1">
      <span className="h-9 w-9 shrink-0" aria-hidden />
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

function StepsDisclosure({
  count,
  expanded,
  onToggle,
  ref,
}: {
  count: number;
  expanded: boolean;
  onToggle: () => void;
  ref?: Ref<HTMLButtonElement>;
}) {
  // Tap target grew from ~20px to ~32px: the padding is the hit area and the
  // negative margins cancel it out of the layout, so the label sits exactly
  // where the old px-1 py-0.5 version did in the dense timeline.
  return (
    <button
      ref={ref}
      type="button"
      onClick={onToggle}
      aria-expanded={expanded}
      className="chrome -mb-1.5 -ml-2 -mt-1 inline-flex items-center gap-1 rounded-sm px-2 py-2 text-[10px] font-semibold uppercase tracking-[0.1em] text-text-subtle transition-colors hover:text-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
    >
      <ChevronRight
        className={['h-3 w-3 transition-transform', expanded ? 'rotate-90' : ''].join(' ')}
        aria-hidden
      />
      {count} step{count !== 1 ? 's' : ''}
    </button>
  );
}

function StepList({ steps }: { steps: Extract<ActivityFeedItem, { kind: 'step' }>[] }) {
  return (
    <StepLane>
      {steps.map((item, si) => (
        <StepRow key={`${item.activity.activityId}:${si}`} item={item} time={clockHM(item.timestamp)} />
      ))}
    </StepLane>
  );
}

// A folded run of non-special steps in its chronological slot. The disclosure
// sits at the message gutter; the body animates open/closed via the grid
// 0fr/1fr height trick (overflow-hidden child). `motion-reduce` opts out.
// A collapsed body stays mounted at zero height, so `inert` takes its rows out
// of the tab order and the accessibility tree until the fold is opened.
function StepFold({
  steps,
  expanded,
  onToggle,
}: {
  steps: Step[];
  expanded: boolean;
  onToggle: () => void;
}) {
  const disclosureRef = useRef<HTMLButtonElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  // The live fold also shuts on its own when its run completes. If keyboard
  // focus is on one of its rows then, `inert` would drop it to <body> and the
  // next Tab would restart from the top of the page, so hand it to the toggle.
  useLayoutEffect(() => {
    if (!expanded && bodyRef.current?.contains(document.activeElement)) {
      disclosureRef.current?.focus();
    }
  }, [expanded]);
  return (
    <StepGutter>
      <StepsDisclosure ref={disclosureRef} count={steps.length} expanded={expanded} onToggle={onToggle} />
      <div
        ref={bodyRef}
        className="grid transition-[grid-template-rows] duration-300 ease-out motion-reduce:transition-none"
        style={{ gridTemplateRows: expanded ? '1fr' : '0fr' }}
        inert={!expanded}
      >
        <div className="overflow-hidden">
          <StepList steps={steps} />
        </div>
      </div>
    </StepGutter>
  );
}

// A promoted lifecycle step rendered as a centred system line — same visual
// family as the reminder/onboarding SystemEventRow, so non-chat lifecycle
// signals read as special, not as steps. The icon keys off the step type
// (runtime restart/stop → Power; Dreaming → BrainCircuit), and a
// failure outcome (e.g. "Dreaming failed") tints the pill health-red.
function LifecycleLineRow({ step }: { step: Step }) {
  const row = activityRow(step.activity);
  const isMemory = step.activity.type === 'memory_coherence.outcome';
  const isFailure = row.kind === 'failure';
  const Icon = isMemory ? BrainCircuit : Power;
  const accentClass = isFailure ? 'text-health-error' : 'text-text-subtle';
  const [expanded, setExpanded] = useState(false);
  // Memory-coherence summaries can be long, so we collapse them to the label
  // and reveal the full text on tap. Other lifecycle lines (runtime
  // restart/stop) keep their short target inline.
  const expandable = isMemory && Boolean(row.target);
  const fullText = row.targetFull ?? row.target;

  const pillClass = [
    'inline-flex max-w-[85%] items-center gap-1.5 rounded-full border bg-surface-raised px-2.5 py-0.5',
    isFailure ? 'border-health-error/40' : 'border-border-soft',
  ].join(' ');

  const pillInner = (
    <>
      <Icon className={['h-3 w-3 shrink-0', accentClass].join(' ')} aria-hidden />
      <span
        className={[
          'shrink-0 font-sans text-[9.5px] font-semibold uppercase tracking-[0.12em]',
          accentClass,
        ].join(' ')}
      >
        {row.title}
      </span>
      {expandable ? (
        <ChevronDown
          className={[
            'h-3 w-3 shrink-0 text-text-subtle transition-transform',
            expanded ? 'rotate-180' : '',
          ].join(' ')}
          aria-hidden
        />
      ) : (
        row.target && (
          <span className="truncate font-sans text-[12px] text-text-muted">{row.target}</span>
        )
      )}
      <span className="shrink-0 font-sans text-[10px] text-text-subtle">
        {clockHM(step.timestamp)}
      </span>
    </>
  );

  return (
    <div className="flex flex-col items-center gap-1.5 px-1 py-1.5">
      <div className="flex w-full items-center justify-center gap-2.5">
        <span aria-hidden className="hidden h-px w-8 shrink-0 bg-border-soft sm:block" />
        {expandable ? (
          <button
            type="button"
            onClick={() => setExpanded((prev) => !prev)}
            aria-expanded={expanded}
            className={[pillClass, 'transition-colors hover:bg-surface-elevated'].join(' ')}
          >
            {pillInner}
          </button>
        ) : (
          <span className={pillClass}>{pillInner}</span>
        )}
        <span aria-hidden className="hidden h-px w-8 shrink-0 bg-border-soft sm:block" />
      </div>
      {expandable && expanded && fullText && (
        <div className="max-w-prose whitespace-pre-wrap px-3 text-center font-sans text-[12px] leading-snug text-text-muted">
          {fullText}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

export function deferredRetryAccessibleName(wake: DeferredWakeSummary): string {
  const until = clockHM(wake.notBefore);
  const deferrals = wake.deferrals ?? 0;
  const kindLabel =
    wake.kind === 'slack'
      ? 'Slack'
      : wake.kind === 'feishu'
        ? 'Feishu'
        : wake.kind === 'linear'
          ? 'Linear'
          : wake.kind;
  if (deferrals > 0) {
    const delayCount = deferrals === 1 ? 'once' : `${deferrals} times`;
    return `Retry ${kindLabel} item now (waiting until ${until}, delayed ${delayCount})`;
  }
  return `Retry ${kindLabel} item now (waiting until ${until})`;
}

export function ActivityStatusSummary({
  status,
  latestActivity,
  now,
  onRetryDeferred,
  retryingDeferredId,
  connectionRevalidatingAt,
  backgroundTaskSources,
}: {
  status: AgentStatusSummary | undefined;
  latestActivity: ActivityRecord | undefined;
  now: Date;
  onRetryDeferred?: (itemId: string) => void;
  retryingDeferredId?: string | null;
  connectionRevalidatingAt?: number;
  backgroundTaskSources?: BackgroundTaskSources;
}) {
  const [tasksOpen, setTasksOpen] = useState(false);
  const tasksPanelId = useId();
  if (!status) return null;
  const connection = agentConnectionDisplay(status, now.getTime(), connectionRevalidatingAt);
  const work = agentWorkState(status);
  const running = work.state === 'working';
  const background = work.state === 'background';
  const queued = status.queueDepth > 0;
  const deferredWakes = status.deferredWakes ?? [];
  const retryableDeferredWakes = deferredWakes.filter((wake) => wake.retryable);
  const health = status.health;
  const restartFailed = health?.state !== 'healthy' && health?.restart?.outcome === 'failed';
  const unhealthy = health?.state === 'unhealthy' || restartFailed;
  const recovered = !unhealthy && health ? agentHealthRecoveredFresh(health, now.getTime()) : false;
  const starting = !unhealthy && !recovered && health?.state === 'starting';
  const degraded = !unhealthy && !recovered && !starting && health?.state === 'degraded';
  const unknown = !unhealthy && !recovered && !starting && !degraded && health?.state === 'unknown';
  const state = unhealthy
    ? 'Needs attention'
    : recovered
      ? 'Recovered'
      : starting
        ? health?.reason === 'restart_pending'
          ? 'Restarting'
          : 'Starting'
        : degraded
          ? 'Retrying'
          : unknown
            ? 'Health unavailable'
            : running
              ? agentWorkStateLabel(work)
              : background
                ? agentWorkStateLabel(work)
                : queued
                  ? 'Queued'
                  : 'Idle';
  const dot = unhealthy
    ? 'var(--color-health-error)'
    : recovered
      ? 'var(--color-health-ok)'
      : starting || degraded || unknown
        ? 'var(--color-health-idle)'
        : running
          ? 'var(--color-health-warn)'
          : background
            ? 'var(--color-health-warn)'
            : queued
              ? 'var(--color-health-idle)'
              : 'var(--color-health-ok)';
  const reason = unhealthy
    ? agentHealthReasonText(health?.restart?.reason ?? health?.reason)
    : degraded
      ? agentHealthDegradedText(health?.reason)
      : undefined;
  const latest =
    latestActivity && isNarrativeStep(latestActivity) ? activityRow(latestActivity) : undefined;
  const providerWork = health?.runtime?.providerWork;
  const backgroundTasks = providerWork?.backgroundTasks ?? [];
  const stateDot = <span aria-hidden className="h-2 w-2 rounded-full" style={{ background: dot }} />;

  return (
    <div className="shrink-0 border-b border-border-soft bg-surface-raised/30 px-4 py-2 md:px-10">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {backgroundTasks.length > 0 ? (
          <button
            type="button"
            aria-expanded={tasksOpen}
            aria-controls={tasksOpen ? tasksPanelId : undefined}
            title={tasksOpen ? 'Hide background work' : 'Show background work'}
            onClick={() => setTasksOpen((open) => !open)}
            className="chrome -mx-1 flex items-center gap-1.5 rounded-sm px-1 text-[11px] font-medium uppercase tracking-[0.12em] text-text-muted transition-colors hover:text-text focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
          >
            {stateDot}
            {state}
            <ChevronDown
              aria-hidden
              className={['h-3 w-3 transition-transform', tasksOpen ? 'rotate-180' : ''].join(' ')}
            />
          </button>
        ) : (
          <span className="chrome flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-[0.12em] text-text-muted">
            {stateDot}
            {state}
          </span>
        )}
        {reason && (
          <span
            className={[
              'font-sans text-[11px]',
              unhealthy ? 'text-health-error' : 'text-text-muted',
            ].join(' ')}
          >
            {reason}
          </span>
        )}
        {!unhealthy && !recovered && running && status.currentItemStartedAt && (
          <span className="font-sans text-[11px] text-text-subtle">
            started {formatRelativeShort(status.currentItemStartedAt, now)}
          </span>
        )}
        {queued && (
          <span className="font-sans text-[11px] text-text-subtle">{status.queueDepth} queued</span>
        )}
        {deferredWakes.length > 0 && (
          <span className="font-sans text-[11px] text-text-subtle">
            {deferredWakes.length} delayed
          </span>
        )}
        {onRetryDeferred
          && retryableDeferredWakes.map((wake) => {
            const busy = Boolean(retryingDeferredId);
            const thisBusy = retryingDeferredId === wake.id;
            const label = deferredRetryAccessibleName(wake);
            return (
              <button
                key={wake.id}
                type="button"
                aria-label={label}
                title={label}
                className="py-3 -my-3 font-sans text-[11px] font-medium text-text-muted underline-offset-2 hover:text-text hover:underline disabled:opacity-50 md:my-0 md:py-0"
                disabled={busy}
                onClick={() => onRetryDeferred(wake.id)}
              >
                {thisBusy ? 'Retrying…' : 'Retry now'}
              </button>
            );
          })}
        {latest && (
          <span className="min-w-0 flex-1 basis-64 truncate font-sans text-[11px] text-text-muted">
            latest: {latest.title}
            {latest.target ? ` · ${latest.target}` : ''}
          </span>
        )}
      </div>
      {tasksOpen && backgroundTasks.length > 0 && (
        <BackgroundTasksPanel
          id={tasksPanelId}
          now={now}
          sources={backgroundTaskSources}
          taskCount={providerWork?.backgroundTaskCount}
          tasks={backgroundTasks}
          truncated={providerWork?.backgroundTasksTruncated === true}
        />
      )}
      {connection && connection.severity !== 'normal' && (
        <div className="mt-1.5 flex flex-wrap items-baseline gap-x-2 gap-y-0.5 font-sans text-[11px]">
          <span className="font-medium" style={{ color: connection.severity === 'error' ? 'var(--color-health-error)' : 'var(--color-health-warn-ink)' }}>
            {connection.label}
          </span>
          <span className="text-text-muted">{connection.detail}</span>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// First-run hero — the live moment.
//
// Renders in place of the generic "No activity yet." text the first time a
// freshly connected agent's feed is empty. It is an invite, not a claim: it
// never asserts the agent has messaged the owner (the proactive greeting is
// async and may not have landed), so the copy stays user-initiated. Yields the
// moment the first real activity arrives (filteredItems.length > 0).
// ---------------------------------------------------------------------------

function FirstRunHero({ agentName, platform }: { agentName?: string; platform: 'feishu' | 'slack' | 'linear' }) {
  const platformLabel = platform === 'linear' ? 'Linear' : platform === 'feishu' ? 'Feishu' : 'Slack';
  return (
    <div className="mt-20 flex flex-col items-center px-6 text-center animate-in fade-in slide-in-from-bottom-2 fill-mode-both duration-500 motion-reduce:animate-none">
      <span className="relative mb-5 flex h-2 w-2" aria-hidden="true">
        <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-activity-outbound opacity-60 motion-reduce:animate-none" />
        <span className="relative inline-flex h-2 w-2 rounded-full bg-activity-outbound" />
      </span>
      <p className="font-serif text-[19px] leading-tight text-text">{platform === 'linear' ? 'Start in Linear.' : 'Your agent is live.'}</p>
      <p className="mt-1.5 font-serif text-[15px] leading-snug text-text-muted">
        {platform === 'linear' ? 'Delegate an issue to ' : 'Say hi to '}{agentName ? <span className="font-medium text-text">{agentName}</span> : 'it'} in{' '}
        {platformLabel}.
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// FeishuHelloBanner — the one-time, dismissible connect confirmation that sits
// atop the activity tab after a fresh Feishu connect. Decoupled from the async
// greeting: it states the hello is on its way (future tense), never that it has
// already happened, so a best-effort greeting that is slow or fails never makes
// this a lie. Dismissal is permanent for the connection (handled by the caller).
// ---------------------------------------------------------------------------

function FeishuHelloBanner({ onDismiss }: { onDismiss: () => void }) {
  return (
    <div className="flex shrink-0 items-start gap-3 border-b border-border-soft bg-accent-soft/40 px-4 py-3 md:px-10">
      <p className="flex-1 font-serif text-[13px] leading-snug text-text">
        Feishu connected. Your agent will say hi in Feishu in a moment.
      </p>
      <button
        type="button"
        onClick={onDismiss}
        aria-label="Dismiss"
        className="-mr-2.5 -mt-2 flex h-[44px] w-[44px] shrink-0 items-center justify-center rounded-sm text-text-muted transition-colors hover:bg-surface hover:text-text md:-mr-1 md:-mt-0.5 md:h-6 md:w-6"
      >
        <X className="h-4 w-4" aria-hidden />
      </button>
    </div>
  );
}

function FeishuRecommendedPermissionsConnectBanner({
  authUrl,
  authUrls,
  onDismiss,
}: {
  authUrl?: string;
  authUrls?: AgentFeishuScopeAuthUrl[];
  onDismiss: () => void;
}) {
  const links = authUrls?.length
    ? authUrls
    : authUrl
      ? [{ authUrl, label: 'Authorize in Feishu', scopes: [] }]
      : [];
  return (
    <div className="flex shrink-0 items-start gap-3 border-b border-border-soft bg-health-warn-soft/60 px-4 py-2.5 md:px-10">
      <div className="min-w-0 flex-1">
        <p className="font-serif text-[13px] leading-snug text-text">
          Messaging is ready. Optionally authorize extra Feishu permissions for teammate names,
          group messages and invites, finding people by email or phone, and Feishu Drive and cloud
          docs.
        </p>
        {links.length > 0 && (
          <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1">
            {links.map((link) => (
              <a
                key={`${link.label}:${link.authUrl}`}
                href={link.authUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 font-sans text-[12px] text-accent underline decoration-accent/40 underline-offset-2 hover:decoration-accent"
              >
                {link.label} <ExternalLink className="h-3 w-3" />
              </a>
            ))}
          </div>
        )}
      </div>
      <button
        type="button"
        onClick={onDismiss}
        aria-label="Dismiss"
        className="-mr-2.5 -mt-2 flex h-[44px] w-[44px] shrink-0 items-center justify-center rounded-sm text-text-muted transition-colors hover:bg-surface hover:text-text md:-mr-1 md:-mt-0.5 md:h-6 md:w-6"
      >
        <X className="h-4 w-4" aria-hidden />
      </button>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Activity view — one Slack-style timeline plus a single "Show tool steps"
// toggle (iris-locked spec `795d974`). Layered sourcing (`1782412048`):
//   • Conversation layer = the messages feed (buildMessageFeed), ALWAYS, complete
//     history, byte-identical to the Channels tab. Reminders stay inline here.
//   • Step layer = the activity feed's curated non-conversation rows
//     (isNarrativeStep), toggle-gated, interleaved by timestamp as subordinate
//     rows. The activity feed read path is count/cursor based (not time-bounded),
//     so when steps are interleaved we auto-page it until its raw window spans
//     the loaded conversation, then state any remaining boundary explicitly. The
//     step layer is never implied to be a complete history.
// ---------------------------------------------------------------------------

export default function Activity() {
  const { data: agents = [] } = useAgents();
  const statusQuery = useAgentStatuses({ poll: true });
  const { data: agentStatuses = [] } = statusQuery;
  const connectionRevalidatingAt = useConnectionRevalidation(statusQuery);
  const { agentId } = useParams<{ agentId: string }>();
  const agent = agents.find((a) => a.id === agentId);
  const [searchParams] = useSearchParams();
  // Dev-only, side-effect-free preview of the first-run hero for screenshots /
  // on-render review (?_previewFirstRunHero=feishu|slack). Never honored in prod.
  const previewFirstRunHero = import.meta.env.DEV
    ? ((searchParams.get('_previewFirstRunHero') as 'feishu' | 'slack' | null) ?? undefined)
    : undefined;
  const now = useConnectionNow();
  // Per-turn step expand state. Keyed by groupKey(group); a key present = expanded.
  // Default-collapsed (empty set); a concluded turn gets a fresh key so it folds
  // shut on completion. Survives polling because group keys are stable.
  const [expandedTurns, toggleTurn] = useReducer(
    (set: Set<string>, key: string) => {
      const next = new Set(set);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    },
    undefined,
    () => new Set<string>(),
  );
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  // Wraps the scrolling content so the scroll controller's ResizeObserver can
  // watch its height (follow the bottom, preserve position on prepend). A plain
  // static wrapper — it does not become a scroll/containing block, so the sticky
  // day headers still resolve to the scroll container.
  const contentRef = useRef<HTMLDivElement>(null);
  const [retryingDeferredId, setRetryingDeferredId] = useState<string | null>(null);

  const { activityQuery, messageQuery, liveError, activitiesData, messagesData, conversationItems, stepItems: rawSteps } =
    useActivityFeeds(agentId);
  const oldestMessageTs = useMemo(() => oldestConversationTimestamp(conversationItems), [conversationItems]);
  const oldestActivityTs = useMemo(() => oldestActivityTimestamp(activitiesData), [activitiesData]);
  const oldest = Math.min(oldestMessageTs ?? Infinity, oldestActivityTs ?? Infinity);
  // Include meetings that finished just before their first visible wake event.
  const since = Number.isFinite(oldest) ? new Date(new Date(oldest).setHours(0, 0, 0, 0)).toISOString() : undefined;
  const zoomEnabled = !!agentId && agent?.zoom?.enabled === true;
  const zoomQuery = useQuery({
    queryKey: [...zoomStatusKey(agentId ?? ''), 'activity', since],
    queryFn: () => fetchZoomActivity(agentId!, since),
    enabled: zoomEnabled,
    placeholderData: (previous, query) => query?.queryKey[1] === agentId ? previous : undefined,
    refetchInterval: query => query.state.data?.active ? 1500 : 5000,
    retry: false,
    gcTime: 0,
  });
  const zoom = zoomEnabled ? zoomQuery.data : undefined;
  const { groups, remaining: stepItems, owners } = useMemo(() => groupZoomActivity(zoom, rawSteps), [zoom, rawSteps]);
  const backgroundTaskSources = useMemo(
    () => ({ activities: activitiesData?.events ?? [], messages: messagesData?.entries ?? [] }),
    [activitiesData, messagesData],
  );

  async function handleRetryDeferred(itemId: string) {
    if (!agentId || retryingDeferredId) return;
    setRetryingDeferredId(itemId);
    try {
      await retryDeferredWakeNow(agentId, itemId);
      refreshDashboardData();
    } catch {
      // Status poll + button label are enough; avoid toast spam on 409 races.
    } finally {
      setRetryingDeferredId(null);
    }
  }

  // The live-tail probe fails independently of the page loads; surface either.
  const feedError = messageQuery.error ?? liveError;
  const loadingActivities = messageQuery.isLoading;

  const currentStatus = agentStatuses.find((s) => s.agentId === agentId);
  const slackConnection = slackConnectionDisplay(currentStatus?.health, now.getTime());
  const currentItemId = currentStatus?.currentItemId;
  const currentItemStartedAt = currentStatus?.currentItemStartedAt;

  // Identity of the newest conversation row. Changes whenever a message/event
  // arrives (count grows or a newer timestamp appears). The live-follow effect
  // keys on this so a new inbound message scrolls the viewport to the true
  // bottom: message data arrives on a different query than activity, so without
  // this the follow only fired on activity changes and landed short of the
  // freshly appended row.
  const latestMessageKey = useMemo(
    () => buildLatestMessageKey(conversationItems),
    [conversationItems],
  );

  // The conversation backbone — special chat rows, chronological. Used for the
  // coverage/empty/hero gates below; the rendered stream is timelineByDay.
  const filteredItems = useMemo(() => sortConversationItems(conversationItems), [conversationItems]);

  // Build the single chronological stream, bucketed by day. Every timeline atom
  // (special conversation row, promoted lifecycle step, or foldable non-special
  // step) is sorted into its true time slot; within each day, contiguous runs of
  // foldable steps collapse into one `fold` entry sitting between the specials
  // that bracket them. Folds never cross a day boundary (atoms bucket by day
  // first), so the day dividers stay honest.
  const timelineByDay = useMemo(
    () => buildTimelineByDay(conversationItems, stepItems, groups),
    [conversationItems, stepItems, groups],
  );
  const linearIssueHeadings = useMemo(() => buildLinearIssueHeadings(timelineByDay), [timelineByDay]);

  // The live run's trailing steps are the last fold in the latest day. While the
  // run is current we force that fold open (auto-expand); when currentItemId
  // clears it falls back to collapsed and the grid height animates it shut.
  const liveFoldId = useMemo<string | null>(() => {
    if (!currentItemId || owners.has(currentItemId) || timelineByDay.length === 0) return null;
    const lastDay = timelineByDay[timelineByDay.length - 1]![1];
    const last = lastDay[lastDay.length - 1];
    return last && last.type === 'fold' ? last.id : null;
  }, [currentItemId, timelineByDay, owners]);

  // --- Coverage alignment (honesty contract) --------------------------------
  // The conversation feed (messages store) and the step feed (activity store)
  // paginate independently by count, so their loaded time-windows can diverge:
  // the newest 100 activity events may span only hours while the newest 100
  // messages span days. Left unaligned, older visible messages would render with
  // no adjacent steps and read as "nothing happened" when the steps simply were
  // not paged in. Steps are always available now (folded in place in the
  // chronological stream), so we
  // always keep fetching activity pages until the loaded activity window reaches
  // at least as far back as the oldest loaded message (or the feed is exhausted).
  // The residual case — the activity store exhausted before reaching the oldest
  // loaded message (older steps no longer retained) — is made explicit with a
  // boundary notice rather than left to imply silence.
  const interleaving = true;

  // Step coverage reaches the loaded conversation window when the oldest loaded
  // activity event is at or before the oldest loaded message.
  const { activityCoversMessages, shouldFetchMoreActivity } = activityCoverageDecision({
    oldestMessageTs,
    oldestActivityTs,
    interleaving,
    hasNextActivityPage: !!activityQuery.hasNextPage,
    isFetchingNextActivityPage: activityQuery.isFetchingNextPage,
  });

  const latestCurrentItemActivity = useMemo(() => {
    return buildLatestCurrentItemActivity({ currentItemId, currentItemStartedAt, activitiesData });
  }, [currentItemId, currentItemStartedAt, activitiesData]);

  // Whether the current (live) turn has produced a lane-rendered step yet. Until
  // it has, the live indicator should sit at the top-level time rail (not
  // indented into the step lane), so it doesn't dangle in an empty lane with
  // nothing above it. Once a folded step exists, the indicator nests into the
  // lane and continues it (alignment confirmed correct by totoday).
  //
  // Derive this from the SAME visible step layer the timeline renders
  // (`stepItems` = buildActivityFeed(..., false) + isNarrativeStep), not raw
  // `activityRow`. Hidden runtime plumbing (runtime.started/pending, provider
  // stream internals) maps to non-`unknown` rows but is stripped by HIDDEN_TYPES
  // before render, so checking raw activities would flip this true at turn start
  // before any visible step exists — re-creating the very orphan this fixes.
  // Special system steps are excluded too: they promote to top-level rows (not
  // the lane), so the indicator should stay on the rail to align with them.
  const currentTurnHasStep = useMemo(() => {
    return buildCurrentTurnHasStep({ currentItemId, currentItemStartedAt, stepItems });
  }, [currentItemId, currentItemStartedAt, stepItems]);

  // The live indicator's timestamp: when the latest activity in this turn
  // happened, else when the turn started, else now. Anchors it to the time
  // rail so it reads as a real timeline entry rather than a floating label.
  const workingTimeIso =
    latestCurrentItemActivity?.createdAt ?? currentItemStartedAt ?? now.toISOString();

  // First-run hero gating. Show the live-moment invite in place of the generic
  // empty text only when the feed is empty (a brand-new agent). Needs a known
  // connected platform to phrase the invite honestly.
  const connectedPlatform: 'feishu' | 'slack' | 'linear' | undefined = agent?.feishu?.connected
    ? 'feishu'
    : agent?.slack?.connected
      ? 'slack'
      : agent?.linear?.connected ? 'linear' : undefined;
  const heroPlatform = previewFirstRunHero ?? connectedPlatform;
  const showFirstRunHero =
    previewFirstRunHero !== undefined ||
    (!loadingActivities &&
      filteredItems.length === 0 &&
      groups.length === 0 &&
      stepItems.length === 0 &&
      connectedPlatform !== undefined &&
      (connectedPlatform !== 'slack' || !slackConnection || slackConnection.severity === 'normal'));

  const feishuConnKey = agent?.feishu?.connected
    ? agent.feishu.appId?.trim() || 'connected'
    : undefined;
  const {
    recommendedPermissionsPersisted,
    dismissHelloBanner,
    dismissRecommendedPermissionsBanner,
    showHelloBanner,
    shouldCheckRecommendedPermissions,
  } = useFeishuOnboardingBanners({ agentId, feishuConnKey, connectedPlatform: connectedPlatform === 'linear' ? undefined : connectedPlatform });
  const { data: feishuScopeStatus } = useQuery({
    queryKey: queryKeys.agentFeishuScopes(agentId ?? ''),
    queryFn: () => fetchAgentFeishuScopeStatus(agentId!),
    enabled: shouldCheckRecommendedPermissions,
  });
  const recommendedPermissionsState = feishuScopeStatus?.recommended.state;
  const showRecommendedPermissionsConnectBanner =
    recommendedPermissionsPersisted.armed &&
    !recommendedPermissionsPersisted.dismissed &&
    (recommendedPermissionsState === 'missing' || recommendedPermissionsState === 'unknown');

  const error =
    feedError instanceof Error ? feedError.message : feedError ? String(feedError) : null;

  // --- Author / surface resolvers for the shared Slack-style renderer --------
  // Cross-channel axis: the agent bylines its own outbound rows; inbound rows
  // byline their sender. Avatars fall back to initials cross-channel (no single
  // DM channel to pull an image from). The surface resolver adds a per-group
  // channel chip and breaks groups when the conversation jumps channels.
  const { resolveAuthor, resolveSurface } = useMemo(
    () => buildActivityAuthorResolvers({ agent, agentId }),
    [agent, agentId],
  );

  // Render a chronological run of special conversation items into centred system
  // lines + author-grouped message rows. Steps no longer bind to turns (they live
  // in their own fold entries), so every author group renders as a plain
  // MessageGroupRow. Factored out so a day can render multiple runs split by the
  // folds / lifecycle lines that break them.
  const renderConvRun = (items: ActivityFeedItem[], keyPrefix: string): ReactNode =>
    buildBlocks(items).map((block, bi) => {
      if (block.type === 'system') {
        return (
          <Fragment key={`${keyPrefix}:b:${bi}`}>
            {block.items.map((item, si) => (
              <SystemEventRow
                key={`${keyPrefix}:b:${bi}:${si}`}
                item={item as Extract<ActivityFeedItem, { kind: 'system-event' }>}
              />
            ))}
          </Fragment>
        );
      }
      return (
        <Fragment key={`${keyPrefix}:b:${bi}`}>
          {groupByAuthor(block.items, resolveAuthor, resolveSurface).map((group, gi) => group.surface?.platform === 'linear' ? (
            <LinearActivityGroup key={`${keyPrefix}:b:${bi}:${gi}`} group={group} heading={linearIssueHeadings.get(group.items[0]!.item)} agentId={agentId ?? ''} agentName={agent?.profile?.displayName} />
          ) : (
            <MessageGroupRow
              key={`${keyPrefix}:b:${bi}:${gi}`}
              group={group}
              agentId={agentId ?? ''}
            />
          ))}
        </Fragment>
      );
    });

  // --- Infinite scroll pagination -------------------------------------------
  // Fire an older-page fetch (messages and/or activity). Position preservation
  // on the resulting prepend is owned by the scroll controller (useStickToBottom)
  // via `isFetchingOlder` — nothing here touches scrollTop.
  const fetchOlder = () => {
    if (messageQuery.hasNextPage && !messageQuery.isFetchingNextPage) {
      void messageQuery.fetchNextPage();
    }
    if (activityQuery.hasNextPage && !activityQuery.isFetchingNextPage) {
      void activityQuery.fetchNextPage();
    }
  };
  const isFetchingOlder = messageQuery.isFetchingNextPage || activityQuery.isFetchingNextPage;

  // Coverage alignment: while steps are interleaved with the conversation, keep
  // paging the activity feed (older) until it spans the loaded conversation
  // window or is exhausted. One page per settle — react-query re-renders after
  // each page and this re-evaluates, so the chain self-terminates once the
  // oldest loaded activity reaches the oldest loaded message. The prepended older
  // steps are position-preserved by the scroll controller (this counts as an
  // older-page fetch through `isFetchingOlder`).
  useActivityCoverageAutoFetch({
    shouldFetchMoreActivity,
    fetchNextActivityPage: activityQuery.fetchNextPage,
  });

  const pageCount =
    (messageQuery.data?.pages.length ?? 0) + (activityQuery.data?.pages.length ?? 0);

  // The feed is still "settling" after a (re)load while its newest rows or
  // coverage are still arriving: an initial layer is loading, an activity page
  // is in flight, or coverage alignment still has older activity pages to fetch.
  const feedSettling =
    loadingActivities ||
    activityQuery.isFetchingNextPage ||
    (interleaving && !activityCoversMessages && !!activityQuery.hasNextPage);

  // Reveal-settle is stricter than feedSettling: it also waits for the initial
  // activity (step) layer, so the timeline doesn't fade in on the message-only
  // layout and then visibly pop when the first activity page lands with its step
  // folds / default-open height. The scroll controller holds the timeline hidden
  // and pinned to the bottom until this clears (bounded by its own safety valve).
  const revealSettling =
    feedSettling ||
    zoomQuery.isLoading ||
    activityQuery.isLoading ||
    (!activitiesData && activityQuery.isFetching);

  // A signal that changes whenever loaded content grows. The scroll controller's
  // no-ResizeObserver fallback keys its bottom-follow on this; with RO present
  // (the norm) the observer drives growth and this is inert.
  const contentGrowthKey = [
    pageCount,
    latestMessageKey ?? '',
    groups.length,
    zoom?.active?.requests.length ?? 0,
    currentItemId ?? '',
    latestCurrentItemActivity?.createdAt ?? '',
    feedSettling ? 1 : 0,
  ].join('|');

  // --- Scroll controller: the single owner of the timeline scroll position. --
  // Replaces the earlier tangle of independent scroll effects. It follows the
  // bottom when the user is there, never yanks a scrolled-up reader, preserves
  // the viewport on older-page prepends, and holds the timeline hidden until the
  // initial settle reaches a stable bottom. See useStickToBottom for the mode
  // model; the container carries `overflow-anchor: none` so every scroll write
  // is hook-owned.
  const { revealed: feedRevealed } = useStickToBottom({
    containerRef: scrollContainerRef,
    contentRef,
    feedKey: agentId ?? null,
    settling: revealSettling,
    isFetchingOlder,
    contentKey: contentGrowthKey,
    onReachTop: fetchOlder,
  });

  return (
    <div className="flex h-full flex-col overflow-hidden bg-surface">
      {showHelloBanner && <FeishuHelloBanner onDismiss={dismissHelloBanner} />}
      {showRecommendedPermissionsConnectBanner && (
        <FeishuRecommendedPermissionsConnectBanner
          authUrl={feishuScopeStatus?.recommended.authUrl}
          authUrls={feishuScopeStatus?.recommended.authUrls}
          onDismiss={dismissRecommendedPermissionsBanner}
        />
      )}
      {error && (
        <div className="flex shrink-0 items-center gap-2.5 border-b border-health-error/30 bg-health-error-soft px-4 py-2 text-health-error">
          <AlertCircle className="h-3.5 w-3.5 shrink-0" />
          <span className="flex-1 font-mono text-[11px] leading-snug">Could not load activity</span>
        </div>
      )}
      {zoomEnabled && zoomQuery.isError && (
        <p role="status" className="px-4 py-2 font-sans text-[12px] text-health-warn-ink md:px-10">Could not refresh Zoom activity.</p>
      )}

      <ActivityStatusSummary
        connectionRevalidatingAt={connectionRevalidatingAt}
        status={currentStatus}
        latestActivity={latestCurrentItemActivity}
        now={now}
        onRetryDeferred={handleRetryDeferred}
        backgroundTaskSources={backgroundTaskSources}
        retryingDeferredId={retryingDeferredId}
      />

      <div
        ref={scrollContainerRef}
        className={`flex-1 overflow-x-hidden overflow-y-auto [overflow-anchor:none] px-4 pt-3 pb-[calc(64px+env(safe-area-inset-bottom))] transition-opacity duration-200 ease-out motion-reduce:transition-none md:px-10 md:pt-5 md:pb-10 ${
          feedRevealed ? 'opacity-100' : 'opacity-0'
        }`}
      >
        {/* contentRef wraps the scrolling content so the ResizeObserver above can
            watch its height and hold the bottom while the settle-pin is active. A
            plain static wrapper — it does not become a scroll/containing block, so
            the sticky day headers still resolve to the scroll container. */}
        <div ref={contentRef}>
        {/* Load-more indicator: shown at the very top while fetching an older page */}
        {isFetchingOlder && (
          <div className="flex justify-center py-3">
            <Loader2
              className="h-3.5 w-3.5 animate-spin text-text-subtle"
              aria-label="Loading older activity"
            />
          </div>
        )}
        {showFirstRunHero ? (
          <FirstRunHero agentName={agent?.profile?.displayName} platform={heroPlatform!} />
        ) : (
          timelineByDay.length === 0 && (
            <EmptyMessage>
              {loadingActivities ? 'Loading activity…' : 'No activity yet.'}
            </EmptyMessage>
          )
        )}
        {timelineByDay.length > 0 &&
          !showFirstRunHero &&
          timelineByDay.map(([day, entries]) => {
            // Walk the day's chronological entries. Consecutive conversation
            // specials accumulate into a run (author-grouped); a fold or a
            // lifecycle line flushes the run and renders in its own time slot.
            // A fold keeps steps subordinate to an anchor (a conversation row or
            // a promoted lifecycle line). On a day with no anchor at all — a
            // collapsed fold is the *only* thing in the slot — it reads as an
            // empty stub, so there the steps ARE the content and we default the
            // day's folds open. A quiet memory-coherence day now anchors on its
            // own lifecycle line (the pass is promoted to special), so it keeps
            // the line visible with the wrapped steps folded beneath. Toggling
            // still works (XOR below); conversation days keep steps folded.
            const dayHasAnchor = entries.some(e => e.type !== 'fold');
            const foldsDefaultOpen = !dayHasAnchor;
            const out: ReactNode[] = [];
            let run: ActivityFeedItem[] = [];
            let seg = 0;
            const flush = () => {
              if (run.length === 0) return;
              out.push(
                <Fragment key={`${day}:run:${seg}`}>
                  {renderConvRun(run, `${day}:run:${seg}`)}
                </Fragment>,
              );
              run = [];
              seg += 1;
            };
            for (const entry of entries) {
              if (entry.type === 'conv') {
                run.push(entry.item);
                continue;
              }
              flush();
              if (entry.type === 'zoom') {
                const meeting = entry.group.meeting;
                out.push(
                  <ZoomActivityGroup
                    key={`${meeting.id}:${'endedAt' in meeting ? 'ended' : 'live'}`}
                    group={entry.group} agentId={agentId!} agentName={agent?.profile?.displayName}
                  />,
                );
              } else if (entry.type === 'lifecycle') {
                out.push(
                  <LifecycleLineRow
                    key={`${day}:life:${entry.step.activity.activityId}`}
                    step={entry.step}
                  />,
                );
              } else {
                // The live run's trailing fold is forced open while streaming;
                // when the run completes the grid height animates it shut.
                // foldsDefaultOpen flips the toggle baseline so a no-conversation
                // day shows its steps by default (XOR: a present id means
                // "opposite of default", so the toggle still opens/closes).
                const live = entry.id === liveFoldId;
                const expanded =
                  live || expandedTurns.has(entry.id) !== foldsDefaultOpen;
                out.push(
                  <StepFold
                    key={`${day}:${entry.id}`}
                    steps={entry.steps}
                    expanded={expanded}
                    onToggle={() => toggleTurn(entry.id)}
                  />,
                );
              }
            }
            flush();
            return (
              <div key={day}>
                {/* Sticky day header (Slack-style): a lone centered date pill
                    that pins to the top of the scroll viewport while its day is
                    in view, then the next day's pill pushes it up and takes
                    over. Scoped per-day `<div>`, so it's pure CSS — no scroll
                    listener. The wrapper is transparent and pointer-events-none
                    so content scrolls visibly *under* the floating pill rather
                    than being hidden behind an opaque full-bleed band; the pill
                    carries its own bg-surface + border, so its label stays
                    legible over the moving content. */}
                <div className="pointer-events-none sticky top-0 z-10 flex justify-center py-3">
                  <DayLabelPill iso={entries[0]!.timestamp} />
                </div>
                {out}
              </div>
            );
          })}
        {/* Live run: the pulsing indicator sits at the very bottom. Once the
            turn has produced a step it nests into the same step gutter + lane as
            the streaming steps, so the pulse continues their lane and the label
            aligns under the step titles. Before any step exists it sits at the
            top-level time rail instead, so it doesn't dangle in an empty lane.
            Either way it carries a timestamp so it reads as a real timeline
            entry. It disappears the moment the run completes. */}
        {currentItemId &&
          !owners.has(currentItemId) &&
          !loadingActivities &&
          !showFirstRunHero &&
          (currentTurnHasStep ? (
            <StepGutter>
              <StepLane>
                <WorkingIndicator
                  latestActivity={latestCurrentItemActivity}
                  time={clockHM(workingTimeIso)}
                />
              </StepLane>
            </StepGutter>
          ) : (
            <WorkingIndicator
              latestActivity={latestCurrentItemActivity}
              time={clockHM(workingTimeIso)}
            />
          ))}
        <div className="h-4" aria-hidden />
        </div>
      </div>
    </div>
  );
}
