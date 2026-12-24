import { useId, useRef, useState, type FormEvent } from 'react';
import { createTeam, updateTeam, type TeamConfig } from '@/api/teams';
import { DialogShell } from '@/components/DialogShell';
import FolderDialog from '@/components/FolderDialog';
import { Button } from '@/components/ui/button';
import { queryKeys } from '@/lib/query-keys';
import { queryClient } from '@/query-client';
import { InlineError, fieldClass } from '@/views/agents/profile/Connection';
import { slugify } from './utils';

const label = 'mb-1.5 block font-sans text-[13px] leading-5 text-text-muted';

/** A folder named after the team, until the reader says otherwise. */
const homeFor = (name: string) => (/[a-z0-9]/i.test(name) ? `~/${slugify(name)}` : '');

/**
 * A team is a name and the folder its agents live in. Creating one makes the
 * folder. Editing keeps the team's id, so a new name touches no agent, and a new
 * folder is only where FUTURE agents go: the copy says so.
 */
function TeamModal({
  team,
  onClose,
  onSaved,
}: {
  /** The team to edit; without one, a new team. */
  team?: TeamConfig;
  onClose: () => void;
  onSaved: (team: TeamConfig) => void;
}) {
  const [name, setName] = useState(team?.name ?? '');
  const [typedHome, setHome] = useState(team?.home);
  const home = typedHome ?? homeFor(name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  const id = useId();

  const values = { name: name.trim(), home: home.trim() };
  const changed = values.name !== team?.name || values.home !== team?.home;
  const canSubmit = !busy && !!values.name && !!values.home && changed;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!canSubmit) return;
    setBusy(true);
    setError(null);
    try {
      const saved = team ? await updateTeam(team.id, values) : await createTeam(values);
      await queryClient.invalidateQueries({ queryKey: queryKeys.teams() });
      onSaved(saved);
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : team ? 'Could not save team' : 'Could not create team');
      setBusy(false);
    }
  }

  return (
    <>
      <DialogShell
        title={team ? 'Edit team' : 'New team'}
        size="sm"
        busy={busy}
        initialFocus={nameRef}
        onClose={onClose}
        footer={
          <>
            <Button variant="outline" disabled={busy} onClick={onClose} className="px-4 md:h-9">
              Cancel
            </Button>
            <Button type="submit" form={`${id}form`} disabled={!canSubmit} className="px-4 md:h-9">
              {team ? (busy ? 'Saving…' : 'Save') : busy ? 'Creating…' : 'Create team'}
            </Button>
          </>
        }
      >
        <form id={`${id}form`} onSubmit={submit} className="space-y-5 pt-4">
          <div>
            <label htmlFor={`${id}name`} className={label}>
              Name
            </label>
            <input
              id={`${id}name`}
              ref={nameRef}
              value={name}
              onChange={(event) => setName(event.target.value)}
              disabled={busy}
              autoComplete="off"
              placeholder="Content"
              className={fieldClass}
            />
          </div>
          <div>
            <label htmlFor={`${id}home`} className={label}>
              Home folder
            </label>
            <div className="flex gap-2">
              <input
                id={`${id}home`}
                aria-describedby={`${id}hint`}
                value={home}
                onChange={(event) => setHome(event.target.value)}
                disabled={busy}
                autoComplete="off"
                spellCheck={false}
                placeholder="~/content"
                className={fieldClass}
              />
              <Button variant="outline" disabled={busy} onClick={() => setPicking(true)} className="px-3.5 md:h-9">
                Browse
              </Button>
            </div>
            <p id={`${id}hint`} className="mt-2 font-sans text-[13px] leading-5 text-text-subtle">
              {team ? 'New agents go here. Existing agents stay where they are.' : 'New agents in this team go here.'}
            </p>
          </div>
          {error && <InlineError>{error}</InlineError>}
        </form>
      </DialogShell>
      {picking && (
        <FolderDialog
          title="Choose home folder"
          startPath={home.trim() || undefined}
          onChoose={(path) => {
            setHome(path);
            setPicking(false);
          }}
          onClose={() => setPicking(false)}
        />
      )}
    </>
  );
}

// "New team" in the team menu.
export function CreateTeamModal({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (team: TeamConfig) => void;
}) {
  return <TeamModal onClose={onClose} onSaved={onCreated} />;
}

// The pencil on a team in the team menu.
export function EditTeamModal({
  team,
  onClose,
  onSaved,
}: {
  team: TeamConfig;
  onClose: () => void;
  onSaved: (team: TeamConfig) => void;
}) {
  return <TeamModal team={team} onClose={onClose} onSaved={onSaved} />;
}
