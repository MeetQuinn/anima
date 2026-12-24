import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { awaitAgentsRefresh, fetchAgent, refreshAgentData } from '@/api/agents';
import { fetchLinearSetup, linearSetupKey } from '@/api/linear';
import { fetchWorkspacePlatform, saveWorkspacePlatform } from '@/api/system';
import feishuLogo from '@/assets/connections/feishu.svg';
import linearLogo from '@/assets/connections/linear.svg';
import slackLogo from '@/assets/connections/slack.svg';
import { queryKeys } from '@/lib/query-keys';
import { agentChatKind } from '@shared/agent-transports';
import type { WorkspacePlatform } from '@shared/server-settings';
import { ConnectionHeader, ConnectionRow } from './Connection';
import { FeishuConnectStepper } from './FeishuConnectStepper';
import { LinearConnect } from './LinearRow';
import { OwnerPickerForm } from './OwnerPickerForm';
import { SlackConnectStepper } from './SlackConnectStepper';
import { List } from '@/components/ui/rows';
import { StepActions, type StepAction } from '@/components/ui/steps';

/**
 * Where people talk to an agent. One is enough for it to start, and any can come
 * first. Zoom isn't one: someone has to send the agent a meeting link from here.
 */
export type Place = 'slack' | 'linear' | 'feishu';

export const PLACES: Record<Place, { label: string; logo: string; offer: string }> = {
  slack: { label: 'Slack', logo: slackLogo, offer: 'Message it in a channel or a DM.' },
  linear: { label: 'Linear', logo: linearLogo, offer: 'Assign it an issue, or mention it in a comment.' },
  feishu: { label: 'Feishu', logo: feishuLogo, offer: 'Message it in a group or a direct chat.' },
};

/** What an unconnected Linear row says: the one place that asks something of this machine first. */
export function useLinearOffer(): string {
  const setup = useQuery({ queryKey: linearSetupKey, queryFn: fetchLinearSetup, retry: false });
  return setup.data && !setup.data.publicUrl
    ? `${PLACES.linear.offer} Needs a public address.`
    : PLACES.linear.offer;
}

/** The chat a team already uses comes first; the other is still there. */
export function usePlaceOrder(): Place[] {
  const { data: chat = 'slack' } = useQuery({
    queryKey: queryKeys.workspacePlatform(),
    queryFn: fetchWorkspacePlatform,
  });
  return chat === 'feishu' ? ['feishu', 'linear', 'slack'] : ['slack', 'linear', 'feishu'];
}

/**
 * The team chat an agent is in, once it is in one. It has one, so the other is then no
 * longer on offer. Until then this keeps looking: a new Feishu app waits to be confirmed
 * in Feishu, and that can happen after its page here was left.
 */
export function useAgentChat(agentId: string | undefined): WorkspacePlatform | undefined {
  const { data } = useQuery({
    queryKey: queryKeys.agent(agentId ?? ''),
    queryFn: () => fetchAgent(agentId!),
    enabled: !!agentId,
    retry: false,
    refetchInterval: ({ state }) => (state.data && !agentChatKind(state.data) ? 3_000 : false),
  });
  return data && agentChatKind(data);
}

export function PlaceList({ onChoose }: { onChoose: (place: Place) => void }) {
  const places = usePlaceOrder();
  const linearOffer = useLinearOffer();
  return (
    <List>
      {places.map((place, index) => (
        <ConnectionRow
          key={place}
          label={PLACES[place].label}
          logo={PLACES[place].logo}
          connected={false}
          status={place === 'linear' ? linearOffer : PLACES[place].offer}
          action="Connect"
          primary={index === 0}
          onAction={() => onChoose(place)}
        />
      ))}
    </List>
  );
}

/**
 * Connects one place from start to finish: the platform's own steps, then whoever
 * the agent works for, so it knows whom to say hello to.
 */
export function PlaceConnect({
  agentId,
  agentName,
  avatarUrl,
  place,
  already = false,
  back,
  onBusyChange,
  onConnected,
  onDone,
}: {
  agentId: string;
  agentName: string;
  avatarUrl?: string;
  place: Place;
  /** It connected after its page was left; what follows is still to do. */
  already?: boolean;
  /** To the choice of places, until this one is connected. */
  back?: StepAction;
  onBusyChange?: (busy: boolean) => void;
  /** The place is connected; what follows is about people, and can be skipped. */
  onConnected?: () => void;
  onDone: (result: { place: Place; greets: boolean }) => void;
}) {
  const queryClient = useQueryClient();
  // Only a code confirmed in Feishu connects by itself.
  const [connected, setConnected] = useState<'registerApp' | 'manual' | null>(already ? 'registerApp' : null);
  const { label, logo } = PLACES[place];

  async function handleConnected(source: 'registerApp' | 'manual', chat: WorkspacePlatform) {
    // At once: from here there is no going back to another place.
    onConnected?.();
    refreshAgentData(agentId);
    // The next agent is offered this team's chat first. Nothing here waits on it.
    void saveWorkspacePlatform(chat)
      .then((saved) => queryClient.setQueryData(queryKeys.workspacePlatform(), saved))
      .catch(() => undefined);
    // The shell has to know the agent is connected before anything navigates to it.
    await awaitAgentsRefresh().catch(() => undefined);
    setConnected(source);
  }

  if (place === 'linear')
    // Linear's own page finishes this one and returns to the agent's Profile.
    return (
      <>
        <LinearConnect agentId={agentId} agentName={agentName} avatarUrl={avatarUrl} onBusyChange={onBusyChange} />
        {back && <StepActions back={back} />}
      </>
    );

  if (place === 'feishu')
    return (
      <div className="space-y-5">
        <ConnectionHeader logo={logo} title={`Connect ${agentName} to ${label}`} />
        <FeishuConnectStepper
          agentId={agentId}
          agentName={agentName}
          back={back}
          connected={connected !== null}
          onBusyChange={onBusyChange}
          onConnect={(source) => void handleConnected(source, 'feishu')}
          onDone={() => onDone({ place, greets: connected === 'registerApp' })}
        />
      </div>
    );

  return (
    <div className="space-y-5">
      <ConnectionHeader logo={logo} title={connected ? `Who does ${agentName} work for?` : `Connect ${agentName} to ${label}`} />
      {connected ? (
        <OwnerPickerForm
          agentId={agentId}
          onConfirm={() => onDone({ place, greets: false })}
          onSkip={() => onDone({ place, greets: false })}
          submitLabel="Finish"
        />
      ) : (
        <SlackConnectStepper agentId={agentId} onBusyChange={onBusyChange} onConnect={() => void handleConnected('manual', 'slack')} />
      )}
      {!connected && back && <StepActions back={back} />}
    </div>
  );
}
