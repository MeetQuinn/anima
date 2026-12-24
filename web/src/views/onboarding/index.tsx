import { useCallback, useId, useRef, useState, type FormEvent, type ReactNode, type RefObject } from 'react';
import { Navigate, useNavigate, type NavigateOptions } from 'react-router-dom';
import { awaitAgentsRefresh, createAgent, refreshDashboardData } from '@/api/agents';
import AnimaIcon from '@/components/AnimaIcon';
import { DialogHeader, DialogShell } from '@/components/DialogShell';
import FolderDialog from '@/components/FolderDialog';
import { Button } from '@/components/ui/button';
import { useAgents } from '@/hooks/useAgentDirectory';
import { agentColor, initialOf } from '@/lib/avatars';
import { InlineError, OwnPage, PageBack, PageHeading, StepActions } from '@/views/agents/profile/Connection';
import { PlaceConnect, PlaceList, PLACES, useAgentChat, type Place } from '@/views/agents/profile/Places';
import { EditAffordance } from '@/views/agents/profile/Primitives';
import { agentIdFromName } from '@shared/agent-config';
import { DEFAULT_AGENT_HOMES_ROOT, defaultAgentHomePath } from '@shared/agent-home';
import { DEFAULT_TEAM_ID, type TeamConfig } from '@shared/server-settings';
import { RuntimePicker } from './RuntimePicker';
import { useRuntimePick } from './useRuntimePick';

/** What the page the flow hands over to should say about how it ended. */
interface FlowResult {
  /** The place connected here. Without one, the agent waits on its Profile. */
  place?: Place;
  /** The agent writes to its owner by itself, so the page can say a message is on its way. */
  greets?: boolean;
}

const label = 'mb-1.5 block font-sans text-[13px] leading-5 text-text-muted';
const field =
  'h-11 w-full rounded-lg border border-border bg-surface-raised px-3.5 font-sans text-[16px] text-text outline-none transition-colors placeholder:text-text-subtle focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/20 aria-invalid:border-health-error/60 disabled:opacity-60 md:h-10 md:text-[14px]';

/**
 * A new agent, in one go: who it is, then where people talk to it. The agent is
 * real after the first step, so the second can wait: its Profile keeps asking.
 */
export function AgentCreateFlow({
  firstRun,
  teams = [],
  defaultTeamId = DEFAULT_TEAM_ID,
  onClose,
  onCreated,
  onFinish,
}: {
  /** The first agent ever: a page of its own, with nothing behind it to go back to. */
  firstRun: boolean;
  teams?: TeamConfig[];
  /** The team whose sidebar this was opened from; the agent joins it. */
  defaultTeamId?: string;
  /** Left before there was an agent. */
  onClose: () => void;
  onCreated?: () => void;
  onFinish?: (agentId: string, result: FlowResult) => void;
}) {
  const [agent, setAgent] = useState<{ id: string; name: string } | null>(null);
  const [place, setPlace] = useState<Place | null>(null);
  const [connected, setConnected] = useState(false);
  const [busy, setBusy] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  const chat = useAgentChat(agent?.id);
  // In a chat already, the flow goes on from there. Linear can come beside it.
  const at = place === 'linear' ? place : (chat ?? place);

  const leave = useCallback(
    async (result: FlowResult = {}) => {
      if (!agent) return onClose();
      refreshDashboardData();
      // The shell must know the agent before the flow lands on it, or it picks another.
      await awaitAgentsRefresh().catch(() => undefined);
      onFinish?.(agent.id, result);
    },
    [agent, onClose, onFinish],
  );

  const Frame = firstRun ? PageFrame : DialogFrame;

  if (!agent)
    return (
      <Frame
        title={firstRun ? 'Create your first agent' : 'New agent'}
        lead={firstRun ? 'It lives on this computer. You talk to it in Slack or Linear.' : undefined}
        busy={busy}
        initialFocus={nameRef}
        onClose={onClose}
      >
        <CreateForm
          nameRef={nameRef}
          team={teams.find((team) => team.id === defaultTeamId)}
          teamId={defaultTeamId}
          wide={firstRun}
          onBusyChange={setBusy}
          onCreated={(created) => {
            setAgent(created);
            onCreated?.();
          }}
        />
      </Frame>
    );

  if (!at)
    return (
      <Frame
        key="places"
        mark={agent.name}
        title={`Where will you talk to ${agent.name}?`}
        lead="Start with one. You can add more later."
        onClose={() => void leave()}
      >
        <div className="pt-2">
          <PlaceList onChoose={setPlace} />
          <StepActions skip={{ label: 'Do this later', onClick: () => void leave() }} />
        </div>
      </Frame>
    );

  const back = connected || at === chat ? undefined : () => setPlace(null);
  return (
    <Frame
      key={at}
      announce={`Connect ${agent.name} to ${PLACES[at].label}`}
      busy={busy}
      onBack={back}
      onClose={() => void leave({ place: connected ? at : chat })}
    >
      <PlaceConnect
        agentId={agent.id}
        agentName={agent.name}
        place={at}
        already={at !== place}
        back={back && { label: 'Back', disabled: busy, onClick: back }}
        onBusyChange={setBusy}
        onConnected={() => setConnected(true)}
        onDone={(result) => void leave(result)}
      />
    </Frame>
  );
}

function CreateForm({
  nameRef,
  team,
  teamId,
  wide,
  onBusyChange,
  onCreated,
}: {
  nameRef: RefObject<HTMLInputElement | null>;
  team?: TeamConfig;
  teamId: string;
  wide: boolean;
  onBusyChange: (busy: boolean) => void;
  onCreated: (agent: { id: string; name: string }) => void;
}) {
  const [name, setName] = useState('');
  const [role, setRole] = useState('');
  const [parent, setParent] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState('');
  const pick = useRuntimePick();
  const ids = useId();

  // The team's agents live together in its home folder.
  const root = parent ?? (team ? `${team.home.replace(/\/+$/, '')}/agents` : DEFAULT_AGENT_HOMES_ROOT);
  const agentId = agentIdFromName(name.trim());
  const homePath = agentId ? defaultAgentHomePath(agentId, root) : `${root}/…`;
  const unusableName = Boolean(name.trim()) && !agentId;
  const ready = Boolean(agentId && role.trim() && pick.ready) && !creating;

  async function create(event: FormEvent) {
    event.preventDefault();
    if (!ready) return;
    setCreating(true);
    onBusyChange(true);
    setError('');
    try {
      const agent = await createAgent({ name: name.trim(), role: role.trim(), homePath, provider: pick.value, teamId });
      onBusyChange(false);
      onCreated({ id: agent.id, name: name.trim() });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Failed to create agent');
      setCreating(false);
      onBusyChange(false);
    }
  }

  return (
    <>
      <form onSubmit={(event) => void create(event)} className="space-y-5 pt-4">
        <div>
          <label htmlFor={`${ids}name`} className={label}>
            Name
          </label>
          <input
            id={`${ids}name`}
            ref={nameRef}
            autoFocus={wide}
            value={name}
            onChange={(event) => setName(event.target.value)}
            disabled={creating}
            autoComplete="off"
            data-1p-ignore
            aria-invalid={unusableName || undefined}
            placeholder="e.g. Aria"
            className={field}
          />
          {unusableName && (
            <p role="alert" className="mt-1.5 font-sans text-[13px] leading-5 text-health-error">
              Name must include at least one letter or number.
            </p>
          )}
        </div>
        <div>
          <label htmlFor={`${ids}role`} className={label}>
            Role
          </label>
          <input
            id={`${ids}role`}
            value={role}
            onChange={(event) => setRole(event.target.value)}
            disabled={creating}
            autoComplete="off"
            placeholder="e.g. Full-stack developer"
            className={field}
          />
        </div>
        <div>
          <div className="flex items-baseline justify-between">
            <p id={`${ids}runs`} className={label}>
              Runs on
            </p>
            {/* Beside the label: under the field, everything below would jump when it goes. */}
            {!pick.ready && !pick.nothingReady && pick.checking && (
              <p role="status" className="font-sans text-[13px] leading-5 text-text-subtle">
                Checking providers…
              </p>
            )}
          </div>
          <RuntimePicker pick={pick} labelledBy={`${ids}runs`} />
        </div>
        <div>
          <p className={label}>Home folder</p>
          <EditAffordance label={`Change home folder, ${homePath}`} onEdit={() => setPicking(true)}>
            <span className="block break-all font-serif text-[15px] leading-6 text-text">{homePath}</span>
          </EditAffordance>
        </div>
        {error && <InlineError>{error}</InlineError>}
        <StepActions>
          <Button type="submit" disabled={!ready}>
            {creating ? 'Creating…' : 'Create agent'}
          </Button>
        </StepActions>
      </form>
      {picking && (
        <FolderDialog
          title="Choose home folder"
          startPath={parent ?? undefined}
          onChoose={(path) => {
            setParent(path);
            setPicking(false);
          }}
          onClose={() => setPicking(false)}
        />
      )}
    </>
  );
}

interface FrameProps {
  /** The step's heading; without one the body brings its own, and `announce` names it. */
  title?: string;
  announce?: string;
  lead?: string;
  /** The agent's name, once there is an agent: its tile takes the place of Anima's own mark. */
  mark?: string;
  busy?: boolean;
  /** To the step before, while there is nothing to lose. */
  onBack?: () => void;
  initialFocus?: RefObject<HTMLElement | null>;
  onClose: () => void;
  children: ReactNode;
}

const arrives = 'animate-in fade-in slide-in-from-bottom-1 duration-300 motion-reduce:animate-none';

// Its Back is at the end of the step, beside the button that moves on.
function DialogFrame({ title, announce, lead, busy, initialFocus, onClose, children }: FrameProps) {
  return (
    <DialogShell title={title ?? announce ?? ''} hideTitle={!title || !!lead} busy={busy} initialFocus={initialFocus} onClose={onClose}>
      {lead && (
        <DialogHeader>
          <h3 className="font-serif text-[20px] font-semibold leading-8 text-text">{title}</h3>
          <p className="font-sans text-[14px] leading-6 text-text-muted">{lead}</p>
        </DialogHeader>
      )}
      {children}
    </DialogShell>
  );
}

function PageFrame({ title, announce, lead, mark, busy, onBack, children }: FrameProps) {
  return (
    // Its own scroller: the body never scrolls. Every step starts at the same height,
    // so only what's under the headline changes.
    <main aria-label={title ? undefined : announce} className="fixed inset-0 overflow-y-auto bg-surface text-text">
      <div className="mx-auto w-full max-w-[31rem] px-6 pb-16 pt-[max(4.5rem,15vh)]">
        <OwnPage value={true}>
          <div className={`relative ${arrives}`}>
            {onBack && <PageBack disabled={busy} onClick={onBack} />}
            {title && (
              <PageHeading
                title={title}
                mark={
                  mark ? (
                    <span
                      aria-hidden="true"
                      // The first agent, in the colour the sidebar is about to give it.
                      style={{ background: agentColor(0) }}
                      className="flex size-14 items-center justify-center rounded-xl font-sans text-[22px] font-bold text-white"
                    >
                      {initialOf(mark)}
                    </span>
                  ) : (
                    <AnimaIcon className="-ml-2 size-12 text-accent" />
                  )
                }
              >
                {lead}
              </PageHeading>
            )}
            <div className={title ? 'mt-3' : ''}>{children}</div>
          </div>
        </OwnPage>
      </div>
    </main>
  );
}

/** Where the flow lands: a connected agent starts working, so its Activity; one that isn't, its Profile. */
function destination(agentId: string, { place, greets }: FlowResult): [string, NavigateOptions?] {
  if (!place) return [`/agents/${agentId}/profile`];
  return [
    `/agents/${agentId}/activity`,
    { state: place === 'feishu' ? { onboardingConnected: 'feishu', feishuGreetingBanner: Boolean(greets) } : undefined },
  ];
}

/** `/onboarding`: the first page Anima shows while there is no agent. */
export function OnboardingPage() {
  const navigate = useNavigate();
  const { data: agents, isPending } = useAgents();
  // Opened or reloaded with an agent already here: what's left to do is on its Profile.
  // One made in this visit is still in the flow, also when the list couldn't be read at first.
  const [first, setFirst] = useState(false);
  if (!first && agents?.length === 0) setFirst(true);
  if (!first && isPending) return null;
  if (!first && agents?.length) return <Navigate to="/" replace />;
  return (
    <AgentCreateFlow
      firstRun
      onClose={() => void navigate('/')}
      onCreated={() => setFirst(true)}
      onFinish={(id, result) => void navigate(...destination(id, result))}
    />
  );
}

/** "Add agent" in the sidebar. */
export function AgentCreateModal({
  onClose,
  teams,
  defaultTeamId,
}: {
  onClose: () => void;
  teams?: TeamConfig[];
  defaultTeamId?: string;
}) {
  const navigate = useNavigate();
  return (
    <AgentCreateFlow
      firstRun={false}
      teams={teams}
      defaultTeamId={defaultTeamId}
      onClose={onClose}
      onFinish={(id, result) => {
        onClose();
        void navigate(...destination(id, result));
      }}
    />
  );
}
