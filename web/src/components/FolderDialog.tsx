import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Folder, FolderOpen, FolderPlus } from 'lucide-react';

import { createDirectory, fetchKbBrowse } from '@/api/kb';
import { queryKeys } from '@/lib/query-keys';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Input } from '@/components/ui/field';
import { Empty, InlineError } from '@/components/ui/notice';
import { TreeName, TreeRow, treeIndent } from '@/components/ui/tree';
import { errorText } from '@/lib/error-text';

/** Every folder on the way down to `path`, from just under `root`. */
function foldersAbove(path: string | undefined, root: string): string[] {
  if (!path?.startsWith(`${root}/`)) return [];
  const names = path.slice(root.length + 1).split('/');
  return names.slice(0, -1).map((_, i) => `${root}/${names.slice(0, i + 1).join('/')}`);
}

interface Tree {
  opened: Set<string>;
  selected: string | undefined;
  /** The folder a new one is being named in. */
  namingIn: string | undefined;
  naming: React.ReactNode;
  /** The folder just made: it takes focus where its name was typed. */
  created: string | undefined;
  /** Brought into view once it is known. */
  start: string | undefined;
  onSelect: (path: string) => void;
  onToggle: (path: string) => void;
}

/**
 * Picks a folder on this computer, from the home folder down. A click selects a
 * folder and opens it; a new folder is named in the list, where it will be.
 */
export default function FolderDialog({
  title,
  startPath,
  confirmLabel = 'Choose',
  busy = false,
  error,
  onChoose,
  onClose,
}: {
  title: string;
  /** Selected and in view at first. Absolute, or from the home folder with `~/`. */
  startPath?: string;
  confirmLabel?: string;
  busy?: boolean;
  error?: string | null;
  onChoose: (path: string) => void;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const home = useQuery({
    queryKey: queryKeys.kbBrowse(''),
    queryFn: () => fetchKbBrowse(),
    staleTime: 10_000,
  });
  const root = home.data?.path;
  // The folder to start on may be written with `~/`, or not exist yet.
  const startFolder = useQuery({
    queryKey: queryKeys.kbBrowse(startPath ?? ''),
    queryFn: () => fetchKbBrowse(startPath),
    enabled: !!startPath,
    retry: false,
    staleTime: 10_000,
  });
  const start = startPath ? startFolder.data?.path : undefined;

  const [picked, setPicked] = useState<string>();
  const [toggled, setToggled] = useState<Set<string>>();
  const selected = picked ?? start;
  const opened = toggled ?? new Set(root ? foldersAbove(start, root) : []);

  const [name, setName] = useState<string>();
  const [creating, setCreating] = useState(false);
  const [nameError, setNameError] = useState<string>();
  const [created, setCreated] = useState<string>();
  const [backToButton, setBackToButton] = useState(false);
  const naming = name !== undefined;
  const short = root && (selected === root || selected?.startsWith(`${root}/`)) ? `~${selected.slice(root.length)}` : selected;
  // A new folder goes in the selected one, if the list can show it: it leaves out folders like `.config`.
  const parent = selected && short?.startsWith('~/') && !short.includes('/.') ? selected : (root ?? '');

  function toggle(path: string, open = !opened.has(path)) {
    if (creating) return;
    setCreated(undefined);
    const next = new Set(opened);
    if (open) next.add(path);
    else next.delete(path);
    setToggled(next);
    // Closing a folder takes the name field inside it off the screen.
    if (!open && naming && `${parent}/`.startsWith(`${path}/`)) stopNaming();
  }

  function startNaming() {
    // The selected folder can be out of sight, in a folder closed since.
    if (root && parent !== root) setToggled(new Set([...opened, ...foldersAbove(parent, root), parent]));
    setCreated(undefined);
    setName('');
  }

  function stopNaming(cancelled = false) {
    setName(undefined);
    setNameError(undefined);
    setBackToButton(cancelled);
  }

  async function create(event: FormEvent) {
    event.preventDefault();
    const wanted = name?.trim();
    if (!wanted || creating) return;
    setCreating(true);
    setNameError(undefined);
    try {
      const inHome = parent === root;
      const listing = await createDirectory(wanted, inHome ? undefined : parent);
      queryClient.setQueryData(queryKeys.kbBrowse(inHome ? '' : parent), listing);
      const path = `${listing.path}/${wanted}`;
      setPicked(path);
      setCreated(path);
      stopNaming();
    } catch (cause) {
      setNameError(errorText(cause, 'Could not create the folder'));
    } finally {
      setCreating(false);
    }
  }

  // Up and Down walk the rows on screen, Right and Left open and close one.
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const row = (event.target as HTMLElement).closest<HTMLElement>('[data-folder]');
    if (!row) return;
    const path = row.dataset.folder!;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const rows = [...event.currentTarget.querySelectorAll<HTMLElement>('[data-folder]')];
      rows[rows.indexOf(row) + (event.key === 'ArrowDown' ? 1 : -1)]?.focus();
    } else if (event.key === 'ArrowRight') toggle(path, true);
    else if (event.key === 'ArrowLeft') toggle(path, false);
    else return;
    event.preventDefault();
  }

  const tree: Tree = {
    opened,
    selected,
    namingIn: naming ? parent : undefined,
    naming: (
      <NewFolderRow
        depth={parent === root ? 0 : foldersAbove(parent, root ?? '').length + 1}
        value={name ?? ''}
        error={nameError}
        disabled={creating}
        onChange={setName}
        onSubmit={create}
        onCancel={() => stopNaming(true)}
      />
    ),
    created,
    start,
    onSelect: (path) => {
      if (creating) return;
      setPicked(path);
      toggle(path);
      stopNaming();
    },
    onToggle: toggle,
  };

  return (
    <Dialog
      title={title}
      busy={busy || creating}
      onClose={onClose}
      footer={
        <>
          {error ? (
            <InlineError className="mr-auto min-w-0 first-letter:uppercase">{error}</InlineError>
          ) : (
            !naming && (
              <Button
                variant="quiet"
                autoFocus={backToButton}
                disabled={busy || !root}
                onClick={startNaming}
                className="-ml-2.5 mr-auto px-2.5"
              >
                <FolderPlus aria-hidden />
                New folder
              </Button>
            )
          )}
          <Button variant="quiet" disabled={busy || creating} onClick={naming ? () => stopNaming(true) : onClose}>
            Cancel
          </Button>
          {naming ? (
            <Button type="submit" form="new-folder" disabled={creating || !name.trim()}>
              {creating ? 'Creating…' : 'Create folder'}
            </Button>
          ) : (
            <Button disabled={busy || !selected} onClick={() => selected && onChoose(picked ?? startPath ?? selected)}>
              {confirmLabel}
            </Button>
          )}
        </>
      }
    >
      <p className="z-10 truncate bg-surface py-2 type-ui text-text-muted max-md:sticky max-md:top-0" title={selected}>
        {short ?? (startFolder.isLoading ? '\u00a0' : 'Choose a folder on this computer.')}
      </p>
      <div onKeyDown={onKeyDown} className="-mx-2 mt-0.5 md:-mb-7 md:h-100 md:max-h-[54vh] md:overflow-y-auto md:pb-3">
        <Folders path="" depth={0} tree={tree} root={root} />
      </div>
    </Dialog>
  );
}

function Folders({ path, depth, tree, root }: { path: string; depth: number; tree: Tree; root?: string }) {
  const query = useQuery({
    queryKey: queryKeys.kbBrowse(path),
    queryFn: () => fetchKbBrowse(path || undefined),
    staleTime: 10_000,
  });
  const naming = tree.namingIn !== undefined && tree.namingIn === (path || root);
  if (query.isPending) return null;
  if (query.error) {
    return (
      <div style={treeIndent(depth)} className="py-1.5">
        <InlineError>{errorText(query.error)}</InlineError>
      </div>
    );
  }
  return (
    <>
      {naming && tree.naming}
      {query.data.entries.map((entry) => (
        <FolderRow key={entry.path} {...entry} depth={depth} tree={tree} />
      ))}
      {query.data.entries.length === 0 && !naming && (
        <div style={treeIndent(depth)}>
          <Empty className="py-1.5 pl-6.5">No folders inside</Empty>
        </div>
      )}
    </>
  );
}

function FolderRow({ name, path, depth, tree }: { name: string; path: string; depth: number; tree: Tree }) {
  const open = tree.opened.has(path);
  const selected = tree.selected === path;
  const Icon = open ? FolderOpen : Folder;
  const row = useRef<HTMLDivElement>(null);
  const isStart = tree.start === path;
  useEffect(() => {
    if (isStart) row.current?.scrollIntoView({ block: 'nearest' });
  }, [isStart]);
  return (
    <>
      <TreeRow
        ref={row}
        depth={depth}
        name={name}
        open={open}
        onToggle={() => tree.onToggle(path)}
        icon={<Icon className={`size-4 ${selected ? 'text-accent' : 'fill-border-soft/55 text-text-muted'}`} />}
        className={`scroll-my-12 ${selected ? 'bg-surface-hover' : 'hover:bg-surface-hover'}`}
      >
        <TreeName
          data-folder={path}
          autoFocus={tree.created === path}
          aria-pressed={selected}
          onClick={() => tree.onSelect(path)}
          className={selected ? 'font-medium' : undefined}
        >
          {name}
        </TreeName>
      </TreeRow>
      {open && <Folders path={path} depth={depth + 1} tree={tree} />}
    </>
  );
}

function NewFolderRow({
  depth,
  value,
  error,
  disabled,
  onChange,
  onSubmit,
  onCancel,
}: {
  depth: number;
  value: string;
  error?: string;
  disabled: boolean;
  onChange: (value: string) => void;
  onSubmit: (event: FormEvent) => void;
  onCancel: () => void;
}) {
  return (
    <form id="new-folder" onSubmit={onSubmit}>
      <TreeRow depth={depth} name="New folder" icon={<Folder className="size-4 fill-border-soft/55 text-text-muted" />}>
        <Input
          autoFocus
          aria-label="New folder name"
          aria-invalid={error ? true : undefined}
          placeholder="Folder name"
          value={value}
          readOnly={disabled}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Escape' || disabled) return;
            event.preventDefault();
            onCancel();
          }}
          className="-ml-1.5 h-9 w-auto flex-1 px-1.5 md:h-7"
        />
      </TreeRow>
      {error && (
        <div style={treeIndent(depth)}>
          <InlineError className="py-1 pl-6.5 first-letter:uppercase">{error}</InlineError>
        </div>
      )}
    </form>
  );
}
