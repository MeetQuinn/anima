import { useId, useRef, useState, type FormEvent } from 'react';
import { createTeam, updateTeam, type TeamConfig } from '@/api/teams';
import FolderDialog from '@/components/FolderDialog';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { FormField, Input } from '@/components/ui/field';
import { InlineError } from '@/components/ui/notice';
import { queryKeys } from '@/lib/query-keys';
import { queryClient } from '@/query-client';
import { slugify } from './utils';
import { errorText } from '@/lib/error-text';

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
  const form = useId();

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
      setError(errorText(cause, team ? 'Couldn’t save the team.' : 'Couldn’t create the team.'));
      setBusy(false);
    }
  }

  return (
    <>
      <Dialog
        title={team ? 'Edit team' : 'New team'}
        size="sm"
        busy={busy}
        initialFocus={nameRef}
        onClose={onClose}
        footer={
          <>
            <Button variant="quiet" disabled={busy} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" form={form} disabled={!canSubmit}>
              {team ? (busy ? 'Saving…' : 'Save') : busy ? 'Creating…' : 'Create team'}
            </Button>
          </>
        }
      >
        <form id={form} onSubmit={submit} className="space-y-5 pt-4">
          <FormField label="Name">
            {(field) => (
              <Input
                {...field}
                ref={nameRef}
                value={name}
                onChange={(event) => setName(event.target.value)}
                disabled={busy}
                autoComplete="off"
                placeholder="Content"
              />
            )}
          </FormField>
          <FormField
            label="Home folder"
            hint={team ? 'New agents go here. Existing agents stay where they are.' : 'New agents in this team go here.'}
          >
            {(field) => (
              <div className="flex gap-2">
                <Input
                  {...field}
                  value={home}
                  onChange={(event) => setHome(event.target.value)}
                  disabled={busy}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="~/content"
                />
                <Button variant="outline" disabled={busy} onClick={() => setPicking(true)}>
                  Browse
                </Button>
              </div>
            )}
          </FormField>
          {error && <InlineError>{error}</InlineError>}
        </form>
      </Dialog>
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
