import { useState } from 'react';
import { Check, Clipboard, ExternalLink, Loader2 } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';

import {
  fetchAgentSlackManifestUpdate,
  refreshAgentData,
  upgradeAgentSlackManifest,
} from '@/api/agents';
import { Button, buttonVariants } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { queryClient } from '@/query-client';
import { queryKeys } from '@/lib/query-keys';
import { copyTextToClipboard } from '@/lib/clipboard';
import { dialogButton, fieldClass, InlineError } from './Connection';
import { extractError } from './Primitives';
import { Step } from './Steps';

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
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!data?.needsUpdate) return null;

  async function copyManifestUpdate() {
    if (!data) return;
    setCopyFailed(false);
    try {
      await copyTextToClipboard(data.manifestUpdateYaml);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      setCopyFailed(true);
    }
  }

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
      setError(extractError(err));
    } finally {
      setSaving(false);
      onSavingChange?.(false);
    }
  }

  return (
    <section className="space-y-4 border-y border-border-soft py-5">
      <h4 className="font-serif text-[16px] font-semibold leading-6 text-text">Slack app update available</h4>

      <ol>
        <Step n={1} state="open" title="Replace the app manifest in Slack">
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="outline" onClick={() => void copyManifestUpdate()} className={dialogButton}>
                {copied ? <Check className="size-3.5" /> : <Clipboard className="size-3.5" />}
                {copied ? 'Copied' : 'Copy manifest'}
              </Button>
              {data.appManifestUrl && (
                <a
                  href={data.appManifestUrl}
                  target="_blank"
                  rel="noreferrer"
                  className={cn(buttonVariants({ variant: 'outline', className: dialogButton }))}
                >
                  Open in Slack <ExternalLink className="size-3.5" aria-hidden="true" />
                </a>
              )}
            </div>
            {copyFailed && (
              <>
                <InlineError>Couldn’t copy it. Copy it from here:</InlineError>
                <pre className="max-h-52 overflow-auto rounded-lg bg-surface-elevated px-3 py-2.5 font-mono text-[12px] leading-relaxed text-text-muted">
                  {data.manifestUpdateYaml}
                </pre>
              </>
            )}
          </div>
        </Step>
        <Step n={2} state="open" title="Reinstall the app and paste its new token" last>
          <div className="space-y-3">
            {data.reinstallUrl && (
              <a
                href={data.reinstallUrl}
                target="_blank"
                rel="noreferrer"
                className={cn(buttonVariants({ variant: 'outline', className: dialogButton }))}
              >
                Reinstall <ExternalLink className="size-3.5" aria-hidden="true" />
              </a>
            )}
            <div className="flex gap-2">
              <input
                type="text"
                value={botToken}
                onChange={(event) => {
                  setBotToken(event.target.value);
                  setError(null);
                }}
                aria-label="Bot User OAuth Token"
                placeholder="Bot User OAuth Token (xoxb-…)"
                className={`${fieldClass} flex-1 font-mono`}
              />
              <Button onClick={() => void saveUpgrade()} disabled={saving || !botToken.trim()} className={dialogButton}>
                {saving ? (
                  <>
                    <Loader2 className="size-3.5 animate-spin" />
                    Saving…
                  </>
                ) : (
                  'Save'
                )}
              </Button>
            </div>
            {error && <InlineError>{error}</InlineError>}
          </div>
        </Step>
      </ol>
    </section>
  );
}
