import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { awaitAgentsRefresh, refreshAgentData } from '@/api/agents';
import { fetchLinearSetup, linearSetupKey } from '@/api/linear';
import { fetchWorkspacePlatform, saveWorkspacePlatform } from '@/api/system';
import feishuLogo from '@/assets/connections/feishu.svg';
import linearLogo from '@/assets/connections/linear.svg';
import slackLogo from '@/assets/connections/slack.svg';
import { queryKeys } from '@/lib/query-keys';
import type { WorkspacePlatform } from '@shared/server-settings';
import { ConnectionHeader, ConnectionRow, StepActions, type StepAction } from './Connection';
import { FeishuConnectStepper } from './FeishuConnectStepper';
import { RecommendedPermissionsState } from './FeishuPermissionsStep';
import { LinearConnect } from './LinearRow';
import { OwnerPickerForm } from './OwnerPickerForm';
import { SlackConnectStepper } from './SlackConnectStepper';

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

export function PlaceList({ onChoose }: { onChoose: (place: Place) => void }) {
  const places = usePlaceOrder();
  const linearOffer = useLinearOffer();
  return (
    <div className="divide-y divide-border-soft/60">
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
    </div>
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
  back,
  onBusyChange,
  onConnected,
  onDone,
}: {
  agentId: string;
  agentName: string;
  avatarUrl?: string;
  place: Place;
  /** To the choice of places, until this one is connected. */
  back?: StepAction;
  onBusyChange?: (busy: boolean) => void;
  /** The place is connected; what follows is about people, and can be skipped. */
  onConnected?: () => void;
  onDone: (result: { place: Place; greets: boolean }) => void;
}) {
  const queryClient = useQueryClient();
  const [connected, setConnected] = useState<'registerApp' | 'manual' | null>(null);
  const { label, logo } = PLACES[place];

  async function handleConnected(source: 'registerApp' | 'manual', chat: WorkspacePlatform) {
    refreshAgentData(agentId);
    // The next agent is offered this team's chat first. Nothing here waits on it.
    void saveWorkspacePlatform(chat)
      .then((saved) => queryClient.setQueryData(queryKeys.workspacePlatform(), saved))
      .catch(() => undefined);
    // The shell has to know the agent is connected before anything navigates to it.
    await awaitAgentsRefresh().catch(() => undefined);
    setConnected(source);
    onConnected?.();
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
        <ConnectionHeader logo={logo} title={connected ? `Give ${agentName} its permissions` : `Connect ${agentName} to ${label}`} />
        {connected ? (
          <RecommendedPermissionsState
            agentId={agentId}
            onContinue={() => onDone({ place, greets: connected === 'registerApp' })}
          />
        ) : (
          <FeishuConnectStepper
            agentId={agentId}
            agentName={agentName}
            back={back}
            onConnect={(source) => void handleConnected(source, 'feishu')}
          />
        )}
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
        <SlackConnectStepper agentId={agentId} onConnect={() => void handleConnected('manual', 'slack')} />
      )}
      {!connected && back && <StepActions back={back} />}
    </div>
  );
}
