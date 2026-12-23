import { useCallback, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ExternalLink, RotateCcw } from 'lucide-react';
import { fetchAgentFeishuScopeStatus, refreshAgentData, syncAgentFeishuAvatar } from '@/api/agents';
import { Button, buttonVariants } from '@/components/ui/button';
import { queryKeys } from '@/lib/query-keys';
import { cn } from '@/lib/utils';
import feishuLogo from '@/assets/connections/feishu.svg';
import {
  ConnectionDialog,
  ConnectionFooter,
  ConnectionHeader,
  ConnectionRow,
  dialogButton,
  InlineError,
} from './Connection';
import { FeishuScopeStatusCard, feishuScopeNote } from './FeishuScopeStatusCard';

export function FeishuRow({
  agentId,
  consoleUrl,
}: {
  agentId: string;
  /** The agent's app in the Feishu console. */
  consoleUrl?: string;
}) {
  const [open, setOpen] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState('');
  // Same query as the permissions card in the dialog, so the row knows about
  // missing permissions without a second request.
  const scopes = useQuery({
    queryKey: queryKeys.agentFeishuScopes(agentId),
    queryFn: () => fetchAgentFeishuScopeStatus(agentId),
  });
  const scopeNote = feishuScopeNote(scopes);
  const close = useCallback(() => {
    if (syncing) return;
    setSyncError('');
    setOpen(false);
  }, [syncing]);

  async function syncAvatar() {
    if (syncing) return;
    setSyncing(true);
    setSyncError('');
    try {
      await syncAgentFeishuAvatar(agentId);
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
        label="Feishu"
        logo={feishuLogo}
        connected
        notes={scopeNote ? [scopeNote] : []}
        action="Manage"
        onAction={() => setOpen(true)}
      />
      {open && (
        <ConnectionDialog platform="Feishu" busy={syncing} onClose={close}>
          <div className="space-y-5">
            <ConnectionHeader logo={feishuLogo} title="Connected to Feishu" />
            <FeishuScopeStatusCard agentId={agentId} />
            {syncError && <InlineError>{syncError}</InlineError>}
            <ConnectionFooter>
              {consoleUrl && (
                <a
                  href={consoleUrl}
                  target="_blank"
                  rel="noreferrer"
                  className={cn(buttonVariants({ variant: 'outline', className: dialogButton }))}
                >
                  Feishu app settings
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
