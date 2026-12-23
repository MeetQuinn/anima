import { useCallback, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ExternalLink, RotateCcw } from 'lucide-react';
import { fetchAgentSlackManifestUpdate, refreshAgentData, syncAgentAvatar } from '@/api/agents';
import { Button, buttonVariants } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { queryKeys } from '@/lib/query-keys';
import slackLogo from '@/assets/connections/slack.svg';
import {
  ConnectionDialog,
  ConnectionFooter,
  ConnectionHeader,
  ConnectionRow,
  dialogButton,
  InlineError,
} from './Connection';
import { SlackManifestUpdateCard } from './SlackManifestUpdateCard';

export function SlackRow({
  agentId,
  appId,
  workspaceName,
}: {
  agentId: string;
  appId?: string;
  workspaceName?: string;
}) {
  const [open, setOpen] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [savingToken, setSavingToken] = useState(false);
  const busy = syncing || savingToken;
  const [syncError, setSyncError] = useState('');
  // Same query as the update card in the dialog, so the row knows about a
  // pending app update without a second request.
  const manifest = useQuery({
    queryKey: queryKeys.agentSlackManifestUpdate(agentId),
    queryFn: () => fetchAgentSlackManifestUpdate(agentId),
  });
  const updateAvailable = Boolean(manifest.data?.needsUpdate);
  const close = useCallback(() => {
    if (busy) return;
    setSyncError('');
    setOpen(false);
  }, [busy]);

  async function syncAvatar() {
    if (syncing) return;
    setSyncing(true);
    setSyncError('');
    try {
      await syncAgentAvatar(agentId);
      refreshAgentData(agentId);
    } catch {
      setSyncError('Couldn’t sync the avatar. Try again in a moment.');
    } finally {
      setSyncing(false);
    }
  }

  return (
    <>
      <ConnectionRow
        label="Slack"
        logo={slackLogo}
        connected
        workspace={workspaceName}
        notes={updateAvailable ? [{ tone: 'warn', text: 'App update available' }] : []}
        action="Manage"
        onAction={() => setOpen(true)}
      />
      {open && (
        <ConnectionDialog platform="Slack" busy={busy} onClose={close}>
          <div className="space-y-5">
            <ConnectionHeader logo={slackLogo} title={`Connected to ${workspaceName || 'Slack'}`} />
            <SlackManifestUpdateCard agentId={agentId} onSavingChange={setSavingToken} />
            {syncError && <InlineError>{syncError}</InlineError>}
            <ConnectionFooter>
              {appId && (
                <a
                  href={`https://api.slack.com/apps/${appId}/general`}
                  target="_blank"
                  rel="noreferrer"
                  className={cn(buttonVariants({ variant: 'outline', className: dialogButton }))}
                >
                  Slack app settings
                  <ExternalLink className="size-3.5" aria-hidden="true" />
                </a>
              )}
              <Button variant="outline" disabled={syncing} onClick={() => void syncAvatar()} className={dialogButton}>
                <RotateCcw className={`size-3.5 ${syncing ? 'animate-spin' : ''}`} aria-hidden="true" />
                {syncing ? 'Syncing avatar…' : 'Sync avatar'}
              </Button>
            </ConnectionFooter>
          </div>
        </ConnectionDialog>
      )}
    </>
  );
}
