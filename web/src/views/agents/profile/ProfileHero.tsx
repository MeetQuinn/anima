import { useState } from 'react';
import { Avatar } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/field';
import { Done, InlineError } from '@/components/ui/notice';
import { Editable, NoValue } from '@/components/ui/rows';
import { agentAvatarUrl, agentDisplayName } from '@/lib/agent-avatar';
import type { AgentConfig } from '@shared/agent-config';
import { errorText } from '@/lib/error-text';

// ── ProfileHero ───────────────────────────────────────────────────────────────
//
// The identity moment at the top of the Profile tab: large avatar + name +
// role + a quiet lifecycle line (passed in as children). The tab header above
// shows the same name at chrome scale; this block is deliberately a different
// composition - avatar ~3x the header's, display-size name, plus facts the
// header doesn't carry - so it reads as the page's subject, not a repeat.
// Health lives on the sidebar dot and the owner sits in the Setup ledger.
//
// Name and role stay inline-editable at hero scale: begin copies the value into
// a draft, commit saves it. Only the actively-editing field holds a local
// draft, so a snapshot tick mid-edit cannot clobber it.

function HeroEditable({
  value,
  placeholder,
  ariaLabel,
  display,
  inputClassName,
  onCommit,
}: {
  value: string;
  placeholder: string;
  ariaLabel: string;
  display: (shown: string, empty: boolean) => React.ReactNode;
  inputClassName: string;
  onCommit: (next: string) => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [saved, setSaved] = useState(false);

  function begin() {
    setDraft(value);
    setError(undefined);
    setSaved(false);
    setEditing(true);
  }

  async function commit() {
    if (busy) return;
    if (draft === value) {
      setEditing(false);
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      await onCommit(draft);
      setEditing(false);
      setSaved(true);
      setTimeout(() => setSaved(false), 3000);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  if (editing) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <Input
          autoFocus
          value={draft}
          placeholder={placeholder}
          disabled={busy}
          aria-label={ariaLabel}
          onChange={(e) => setDraft(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              void commit();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              setEditing(false);
            }
          }}
          className={inputClassName}
        />
        <Button disabled={busy} onClick={() => void commit()}>
          {busy ? 'Saving…' : 'Save'}
        </Button>
        <Button variant="quiet" disabled={busy} onClick={() => setEditing(false)}>
          Cancel
        </Button>
        {error && <InlineError>{error}</InlineError>}
      </div>
    );
  }
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <Editable onEdit={begin}>{display(value, !value)}</Editable>
      {saved && <Done>Saved</Done>}
    </div>
  );
}

export function ProfileHero({
  agent,
  color,
  onCommitName,
  onCommitRole,
  children,
}: {
  agent: AgentConfig;
  /** The agent's own colour, under its initial. */
  color?: string;
  onCommitName: (next: string) => Promise<void>;
  onCommitRole: (next: string) => Promise<void>;
  /** Quiet lifecycle meta line, rendered under the role at hero scale. */
  children?: React.ReactNode;
}) {
  return (
    <div className="flex items-center gap-5 md:gap-6">
      <Avatar src={agentAvatarUrl(agent)} name={agentDisplayName(agent)} color={color} size={96} />
      <div className="min-w-0 flex-1">
        <HeroEditable
          value={agent.profile?.displayName ?? ''}
          placeholder="Agent name"
          ariaLabel="Agent name"
          inputClassName="w-64 max-w-full type-title"
          onCommit={onCommitName}
          display={(shown, empty) =>
            empty ? (
              <span className="type-page text-text-subtle">Unnamed</span>
            ) : (
              <span className="block truncate type-page text-text">{shown}</span>
            )
          }
        />
        <div className="mt-1">
          <HeroEditable
            value={agent.profile?.role ?? ''}
            placeholder="Add a role"
            ariaLabel="Agent role"
            inputClassName="max-w-md type-name"
            onCommit={onCommitRole}
            display={(shown, empty) =>
              <span className="block break-words type-name text-text-muted">
                {empty ? <NoValue>No role</NoValue> : shown}
              </span>
            }
          />
        </div>
        {children && <div className="mt-2.5">{children}</div>}
      </div>
    </div>
  );
}
