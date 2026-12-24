import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronRight, Folder, FolderOpen, FolderPlus } from 'lucide-react';

import { createDirectory, fetchKbBrowse } from '@/api/kb';
import { queryKeys } from '@/lib/query-keys';
import { DialogShell } from './DialogShell';
import { Button } from './ui/button';

const INDENT = 18;
const indent = (depth: number) => ({ paddingLeft: depth * INDENT + 8 });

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
      setNameError(cause instanceof Error ? cause.message : 'Could not create the folder');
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
    <DialogShell
      title={title}
      busy={busy || creating}
      onClose={onClose}
      footer={
        <>
          {error ? (
            <p role="alert" className="mr-auto min-w-0 font-sans text-[13px] leading-5 text-health-error first-letter:uppercase">
              {error}
            </p>
          ) : (
            !naming && (
              <Button
                variant="ghost"
                autoFocus={backToButton}
                disabled={busy || !root}
                onClick={startNaming}
                className="-ml-2.5 mr-auto px-2.5 text-text-muted md:h-9"
              >
                <FolderPlus strokeWidth={1.6} aria-hidden />
                New folder
              </Button>
            )
          )}
          <Button variant="outline" disabled={busy || creating} onClick={naming ? () => stopNaming(true) : onClose} className="px-4 md:h-9">
            Cancel
          </Button>
          {naming ? (
            <Button type="submit" form="new-folder" disabled={creating || !name.trim()} className="px-4 md:h-9">
              {creating ? 'Creating…' : 'Create folder'}
            </Button>
          ) : (
            <Button disabled={busy || !selected} onClick={() => selected && onChoose(picked ?? startPath ?? selected)} className="px-4 md:h-9">
              {confirmLabel}
            </Button>
          )}
        </>
      }
    >
      <p className="z-10 truncate bg-surface py-2 font-sans text-[13px] leading-5 text-text-muted max-md:sticky max-md:top-0" title={selected}>
        {short ?? (startFolder.isLoading ? '\u00a0' : 'Choose a folder on this computer.')}
      </p>
      <div onKeyDown={onKeyDown} className="-mx-2 mt-0.5 md:-mb-7 md:h-[400px] md:max-h-[54vh] md:overflow-y-auto md:pb-3">
        <Folders path="" depth={0} tree={tree} root={root} />
      </div>
    </DialogShell>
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
      <p role="alert" style={indent(depth)} className="py-1.5 font-sans text-[13px] text-health-error">
        {query.error.message}
      </p>
    );
  }
  return (
    <>
      {naming && tree.naming}
      {query.data.entries.map((entry) => (
        <FolderRow key={entry.path} {...entry} depth={depth} tree={tree} />
      ))}
      {query.data.entries.length === 0 && !naming && (
        <p style={indent(depth)} className="py-1 pl-7 font-sans text-[13px] leading-6 text-text-subtle">
          No folders inside
        </p>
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
      <div
        ref={row}
        style={indent(depth)}
        className={`group/row my-px flex min-h-[44px] scroll-my-12 items-center gap-1.5 rounded-md pr-2 md:h-[30px] md:min-h-0 ${
          selected ? 'bg-surface-hover' : 'hover:bg-surface-elevated'
        }`}
      >
        <button
          type="button"
          tabIndex={-1}
          onClick={() => tree.onToggle(path)}
          aria-label={open ? `Close ${name}` : `Open ${name}`}
          aria-expanded={open}
          className="flex size-5 shrink-0 items-center justify-center rounded text-text-subtle hover:text-text"
        >
          <Icon
            strokeWidth={1.6}
            className={`size-[15px] [@media(hover:hover)]:group-hover/row:hidden ${
              selected ? 'text-accent' : 'fill-border-soft/55 text-text-muted'
            }`}
          />
          <ChevronRight
            className={`hidden size-3.5 transition-transform duration-150 [@media(hover:hover)]:group-hover/row:block ${open ? 'rotate-90' : ''}`}
          />
        </button>
        <button
          type="button"
          data-folder={path}
          autoFocus={tree.created === path}
          aria-pressed={selected}
          onClick={() => tree.onSelect(path)}
          className={`min-w-0 flex-1 truncate text-left font-sans text-[15px] leading-[44px] text-text outline-none focus-visible:underline md:text-[14px] md:leading-[30px] ${
            selected ? 'font-medium' : ''
          }`}
        >
          {name}
        </button>
      </div>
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
    <form id="new-folder" onSubmit={onSubmit} style={indent(depth)} className="my-px pr-2">
      <div className="flex min-h-[44px] items-center gap-1.5 md:min-h-[30px]">
        <span className="flex size-5 shrink-0 items-center justify-center">
          <Folder strokeWidth={1.6} className="size-[15px] fill-border-soft/55 text-text-muted" />
        </span>
        <input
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
          className="-ml-1.5 h-9 min-w-0 flex-1 rounded-md border border-accent bg-surface-raised px-1.5 font-sans text-[16px] text-text outline-none placeholder:text-text-subtle aria-invalid:border-health-error md:h-[28px] md:text-[14px]"
        />
      </div>
      {error && (
        <p role="alert" className="py-1 pl-6 font-sans first-letter:uppercase text-[13px] leading-5 text-health-error">
          {error}
        </p>
      )}
    </form>
  );
}
