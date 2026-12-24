import { useRef, useState } from 'react';
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Plus } from 'lucide-react';
import type { ContactPlatform, ContactWorkspace } from '@shared/do-not-contact';
import {
  changeContactMember, changeLinearContactMember, fetchContactDirectory, fetchContactWorkspaces, fetchLinearContactDirectory,
} from '@/api/do-not-contact';
import linearLogo from '@/assets/connections/linear.svg';
import slackLogo from '@/assets/connections/slack.svg';
import { Avatar } from '@/components/ui/avatar';
import { Button, onHover } from '@/components/ui/button';
import { ConfirmDialog, Dialog } from '@/components/ui/dialog';
import { SearchField } from '@/components/ui/field';
import { TextLink } from '@/components/ui/link';
import { Empty, InlineError, Notice } from '@/components/ui/notice';
import { PageAction } from './PageParts';

const workspacesKey = ['do-not-contact'] as const;
const GUIDE = 'https://anima.meetquinn.ai/reference/contact-limits';
const RESULT_LIMIT = 50;

const PLATFORM: Record<ContactPlatform, { label: string; logo: string }> = {
  slack: { label: 'Slack', logo: slackLogo },
  linear: { label: 'Linear', logo: linearLogo },
};

/** A person as the page shows them, from either directory. `handle` is the @name. */
interface Person { id: string; name: string; handle?: string; avatarUrl?: string }

/** Someone in one workspace. `missing` = the directory did not return this saved ID, or could not be asked. */
interface Entry { workspace: ContactWorkspace; person: Person; missing?: string }

interface Directory { workspace: ContactWorkspace; people?: Person[]; failed: boolean; loading: boolean; retry: () => void }

const placeName = ({ platform, name }: ContactWorkspace) => `${name} ${PLATFORM[platform].label}`;
const entryKey = ({ workspace, person }: Entry) => `${workspace.platform}:${workspace.id}:${person.id}`;

/**
 * The people no agent on this computer reaches out to, in one list whatever
 * workspace they are in. The rule is per workspace, so someone listed in Slack
 * and in Linear is two rows.
 *
 * Wording red line: nothing here may imply agents have separate lists.
 */
export default function OutreachLimitsPage() {
  const query = useQuery({ queryKey: workspacesKey, queryFn: fetchContactWorkspaces, retry: false });
  const workspaces = query.data ?? [];
  const directories = useDirectories(workspaces);
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<Entry>();
  const remove = useContactChange('remove', () => setRemoving(undefined));

  if (query.isPending) return <div role="status" aria-label="Loading list…" className="h-40 animate-pulse rounded-md bg-surface-sunken" />;
  if (query.isError) {
    return (
      <Notice title="Couldn’t load the list">
        <p>Everyone on it stays restricted.</p>
        <Button variant="outline" size="row" className="mt-2.5" onClick={() => void query.refetch()}>Retry</Button>
      </Notice>
    );
  }
  if (workspaces.length === 0) {
    return <p className="type-body text-text-muted">Connect an agent to Slack or Linear to manage outreach limits.</p>;
  }

  const listed = directories.flatMap(({ workspace, people, loading }) => workspace.memberIds.map((id): Entry & { loading: boolean } => {
    // "Found" means the directory returned this ID, never guessed from the shape of the name.
    const person = people?.find((candidate) => candidate.id === id);
    return {
      workspace,
      person: person ?? { id, name: id },
      loading,
      // Only claim "not found" once the directory actually answered; before that the ID is simply saved.
      missing: person ? undefined : people ? `Not found in ${placeName(workspace)}, still restricted` : `${placeName(workspace)}, still restricted`,
    };
  }));

  return (
    <div className="space-y-6">
      <PageAction>
        <Button
          aria-label="Add person"
          className="size-11 rounded-md max-md:bg-transparent max-md:text-text md:h-9 md:w-auto md:px-3.5"
          disabled={!workspaces.some((workspace) => workspace.canLookup)}
          onClick={() => setAdding(true)}
        >
          <Plus aria-hidden className="size-5 md:hidden" />
          <span className="hidden md:inline">Add person</span>
        </Button>
      </PageAction>
      <p className="max-w-[60ch] type-body text-text-muted">
        Agents won’t DM, @mention or assign work to the people listed here. What these people write still reaches agents.{' '}
        <TextLink className="whitespace-nowrap" href={GUIDE}>
          What exactly is blocked
        </TextLink>
      </p>

      {directories.map((directory) => directory.workspace.memberIds.length > 0 && (
        !directory.workspace.canLookup ? (
          <Notice key={`${directory.workspace.platform}:${directory.workspace.id}`} tone="warn" title={`No agent is connected to ${placeName(directory.workspace)}`}>
            The people saved for it stay restricted.
          </Notice>
        ) : directory.failed && <DirectoryNotice key={`${directory.workspace.platform}:${directory.workspace.id}`} directory={directory} />
      ))}

      {listed.length > 0 ? (
        <ul aria-label="Do-not-contact list" className="divide-y divide-border-soft/60 border-y border-border-soft/60">
          {listed.map((entry) => (
            <li key={entryKey(entry)} className="group flex min-h-16 items-center gap-4 py-3">
              <Identity entry={entry} loading={entry.loading} />
              <Button
                variant="outline"
                size="row"
                aria-label={`Remove ${entry.person.name}`}
                className={`ml-auto ${onHover}`}
                onClick={() => { remove.reset(); setRemoving(entry); }}
              >
                Remove
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <Empty className="border-t border-border-soft/60 pt-6">No one is listed. Agents can reach out to everyone.</Empty>
      )}

      {adding && <AddPerson directories={directories.filter(({ workspace }) => workspace.canLookup)} onClose={() => setAdding(false)} />}
      <ConfirmDialog
        open={removing !== undefined}
        title={removing?.missing ? 'Remove this person?' : `Remove ${removing?.person.name}?`}
        description={removing && `Agents will be able to reach out to ${removing.missing ? removing.person.id : 'them'} in ${placeName(removing.workspace)} again.`}
        confirmLabel="Remove"
        busyLabel="Removing…"
        busy={remove.isPending}
        error={remove.error?.message}
        onCancel={() => { if (!remove.isPending) setRemoving(undefined); }}
        onConfirm={() => { if (removing && !remove.isPending) remove.mutate(removing); }}
      />
    </div>
  );
}

/** Everyone in every connected workspace, one search. Adding takes effect at once and is undone from the list. */
function AddPerson({ directories, onClose }: { directories: Directory[]; onClose: () => void }) {
  const [search, setSearch] = useState('');
  const [added, setAdded] = useState<string[]>([]);
  const searchRef = useRef<HTMLInputElement>(null);
  const add = useContactChange('add', (entry) => setAdded((keys) => [...keys, entryKey(entry)]));
  const term = search.trim().toLocaleLowerCase().replace(/^@/, '');
  const matches = directories
    .flatMap(({ workspace, people = [] }) => people.map((person): Entry => ({ workspace, person })))
    // Someone just added stays in place with the result; people already listed don't show.
    .filter((entry) => added.includes(entryKey(entry)) || !entry.workspace.memberIds.includes(entry.person.id))
    .filter(({ person }) => `${person.name} ${person.handle ?? ''} ${person.id}`.toLocaleLowerCase().includes(term))
    .sort((a, b) => a.person.name.localeCompare(b.person.name));
  const loading = directories.some((directory) => directory.loading);
  const pending = add.isPending && add.variables ? entryKey(add.variables) : undefined;
  return (
    <Dialog title="Add person" closeLabel="Close Add person" initialFocus={searchRef} busy={add.isPending} onClose={onClose}>
      <div className="space-y-3 pt-4">
        <SearchField
          ref={searchRef}
          label="Search people"
          value={search}
          onChange={setSearch}
          className="max-md:sticky max-md:top-0 max-md:z-10 max-md:bg-surface"
        />
        {directories.map((directory) => directory.failed && (
          <DirectoryNotice key={`${directory.workspace.platform}:${directory.workspace.id}`} directory={directory} />
        ))}
        {add.error && <InlineError>{`Couldn’t add ${add.variables?.person.name}: ${add.error.message}`}</InlineError>}
        <ul aria-label="Search results" className="-mx-2 md:h-105 md:max-h-[60vh] md:overflow-y-auto">
          {matches.slice(0, RESULT_LIMIT).map((entry) => {
            const key = entryKey(entry);
            return (
              <li key={key} title={entry.person.id} className="flex min-h-15 items-center gap-4 rounded-md px-2 py-2 hover:bg-surface-hover">
                <Identity entry={entry} />
                {added.includes(key) ? (
                  <span role="status" className="ml-auto inline-flex shrink-0 items-center gap-1.5 px-3 type-ui text-text-muted">
                    <Check aria-hidden className="size-4 text-health-ok" />Added
                  </span>
                ) : (
                  <Button
                    variant="outline"
                    size="row"
                    aria-label={`Add ${entry.person.name}, ${placeName(entry.workspace)}`}
                    className="ml-auto"
                    disabled={add.isPending}
                    onClick={() => add.mutate(entry)}
                  >
                    {pending === key ? 'Adding…' : 'Add'}
                  </Button>
                )}
              </li>
            );
          })}
          {loading && <li role="status" className="px-2 py-3 type-ui text-text-subtle">Loading people…</li>}
          {!loading && matches.length === 0 && <li className="px-2 py-3 type-ui text-text-subtle">No one matches.</li>}
          {matches.length > RESULT_LIMIT && <li className="px-2 py-3 type-ui text-text-subtle">Keep typing to narrow the results.</li>}
        </ul>
      </div>
    </Dialog>
  );
}

function DirectoryNotice({ directory: { workspace, retry } }: { directory: Directory }) {
  return (
    <Notice title={`Couldn’t load the people in ${placeName(workspace)}`}>
      <p>Everyone listed stays restricted.</p>
      <Button variant="outline" size="row" className="mt-2.5" onClick={retry}>Retry</Button>
    </Notice>
  );
}

/** Face, name, and where: the logo says the platform, the line under the name the workspace. */
function Identity({ entry: { workspace, person, missing }, loading = false }: { entry: Entry; loading?: boolean }) {
  const { label, logo } = PLATFORM[workspace.platform];
  return (
    <>
      <span className="relative shrink-0">
        <Avatar src={person.avatarUrl} name={missing ? '?' : person.name} size={36} />
        <span className="absolute -bottom-1 -right-1 flex size-4.5 items-center justify-center rounded-full bg-white ring-1 ring-border-soft">
          <img src={logo} alt="" className="size-3" />
        </span>
      </span>
      {loading ? (
        <span aria-hidden className="space-y-1.5">
          <span className="block h-4 w-28 animate-pulse rounded-sm bg-surface-hover" />
          <span className="block h-3 w-40 animate-pulse rounded-sm bg-surface-hover" />
        </span>
      ) : (
        <span className="min-w-0">
          <span className={`block truncate text-text ${missing ? 'type-code' : 'type-name'}`}>{person.name}</span>
          <span className="block truncate type-ui text-text-muted">
            {missing ?? [person.handle && `@${person.handle}`, `${workspace.name} ${label}`].filter(Boolean).join(' · ')}
          </span>
        </span>
      )}
    </>
  );
}

function useDirectories(workspaces: ContactWorkspace[]): Directory[] {
  return useQueries({
    queries: workspaces.map((workspace) => ({
      queryKey: ['contact-directory', workspace.platform, workspace.id],
      queryFn: () => loadDirectory(workspace),
      enabled: workspace.canLookup,
      retry: false,
      staleTime: 60_000,
    })),
  }).map((result, index) => ({
    workspace: workspaces[index]!,
    people: result.isError ? undefined : result.data,
    failed: result.isError,
    loading: result.isLoading,
    retry: () => void result.refetch(),
  }));
}

async function loadDirectory(workspace: ContactWorkspace): Promise<Person[]> {
  if (workspace.platform === 'linear') {
    const { users } = await fetchLinearContactDirectory(workspace.id);
    return users.map((user) => ({ id: user.linearUserId, name: user.name, handle: user.displayName, avatarUrl: user.avatarUrl }));
  }
  const { users } = await fetchContactDirectory(workspace.id);
  return users.map((user) => ({ id: user.slackUserId, name: user.displayName, handle: user.handle, avatarUrl: user.avatarUrl }));
}

function useContactChange(action: 'add' | 'remove', onDone: (entry: Entry) => void) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ workspace, person }: Entry) => workspace.platform === 'linear'
      ? changeLinearContactMember(workspace.id, person.id, action)
      : changeContactMember(workspace.id, person.id, action),
    onSuccess: async (_result, entry) => {
      onDone(entry);
      await client.invalidateQueries({ queryKey: workspacesKey });
    },
  });
}
