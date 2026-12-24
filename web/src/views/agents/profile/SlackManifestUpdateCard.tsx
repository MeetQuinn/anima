import { useState } from 'react';
import { ExternalLink } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';

import {
  fetchAgentSlackManifestUpdate,
  refreshAgentData,
  upgradeAgentSlackManifest,
} from '@/api/agents';
import { Button, ButtonLink } from '@/components/ui/button';
import { CopyButton, useCopy } from '@/components/ui/copy';
import { Input } from '@/components/ui/field';
import { InlineError } from '@/components/ui/notice';
import { Step } from '@/components/ui/steps';
import { errorText } from '@/lib/error-text';
import { queryClient } from '@/query-client';
import { queryKeys } from '@/lib/query-keys';

interface Props {
  agentId: string;
  /** Told while the new token is being saved, so a dialog can hold itself open. */
  onSavingChange?: (saving: boolean) => void;
}

export function SlackManifestUpdateCard({ agentId, onSavingChange }: Props) {
  const { data } = useQuery({
    queryKey: queryKeys.agentSlackManifestUpdate(agentId),
    queryFn: () => fetchAgentSlackManifestUpdate(agentId),
  });
  const [botToken, setBotToken] = useState('');
  const copy = useCopy(data?.manifestUpdateYaml ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!data?.needsUpdate) return null;

  async function saveUpgrade() {
    if (!botToken.trim() || saving) return;
    setSaving(true);
    onSavingChange?.(true);
    setError(null);
    try {
      await upgradeAgentSlackManifest(agentId, { botToken: botToken.trim() });
      setBotToken('');
      refreshAgentData(agentId);
      queryClient.invalidateQueries({ queryKey: queryKeys.agentSlackManifestUpdate(agentId) });
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSaving(false);
      onSavingChange?.(false);
    }
  }

  return (
    <section className="space-y-4 border-y border-border-soft py-5">
      <h4 className="type-name font-semibold text-text">Slack app update available</h4>

      <ol>
        <Step n={1} state="open" title="Replace the app manifest in Slack">
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <CopyButton copy={copy}>Copy manifest</CopyButton>
              {data.appManifestUrl && (
                <ButtonLink variant="outline" href={data.appManifestUrl}>
                  Open in Slack <ExternalLink aria-hidden="true" />
                </ButtonLink>
              )}
            </div>
            {copy.failed && (
              <>
                <InlineError>Couldn’t copy it. Copy it from here:</InlineError>
                <pre className="max-h-52 overflow-auto rounded-md bg-surface-sunken px-3 py-2.5 type-code text-text-muted">
                  {data.manifestUpdateYaml}
                </pre>
              </>
            )}
          </div>
        </Step>
        <Step n={2} state="open" title="Reinstall the app and paste its new token" last>
          <div className="space-y-3">
            {data.reinstallUrl && (
              <ButtonLink variant="outline" href={data.reinstallUrl}>
                Reinstall <ExternalLink aria-hidden="true" />
              </ButtonLink>
            )}
            <div className="flex gap-2">
              <Input
                mono
                value={botToken}
                onChange={(event) => {
                  setBotToken(event.target.value);
                  setError(null);
                }}
                aria-label="Bot User OAuth Token"
                placeholder="Bot User OAuth Token (xoxb-…)"
                className="flex-1"
              />
              <Button onClick={() => void saveUpgrade()} disabled={saving || !botToken.trim()}>
                {saving ? 'Saving…' : 'Save'}
              </Button>
            </div>
            {error && <InlineError>{error}</InlineError>}
          </div>
        </Step>
      </ol>
    </section>
  );
}
