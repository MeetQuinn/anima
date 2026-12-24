import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { createDirectory } from '@/api/kb';
import { WithQueries } from '@/test/folders';
import FolderDialog from './FolderDialog';

const disk: Record<string, string[]> = { '/home': ['work'], '/home/work': ['team'], '/home/work/team': [] };
const listing = (asked = '/home') => {
  const path = asked.replace('~', '/home');
  if (!disk[path]) throw new Error('path does not exist');
  return { path, entries: disk[path].map((name) => ({ name, path: `${path}/${name}` })) };
};

vi.mock('@/api/kb', () => ({
  fetchKbBrowse: async (path?: string) => listing(path),
  createDirectory: vi.fn(async (name: string, parent?: string) => {
    disk[parent ?? '/home']!.push(name);
    disk[`${parent ?? '/home'}/${name}`] = [];
    return listing(parent);
  }),
}));

// jsdom has no layout to scroll.
Element.prototype.scrollIntoView = () => {};

function open(startPath?: string, onClose = () => {}) {
  const onChoose = vi.fn();
  render(<FolderDialog title="Choose" startPath={startPath} onChoose={onChoose} onClose={onClose} />, {
    wrapper: WithQueries,
  });
  return onChoose;
}

describe('FolderDialog', () => {
  it('opens on a folder written from home, and gives it back as written', async () => {
    const onChoose = open('~/work/team');

    const row = await screen.findByRole('button', { name: 'team' });
    expect(row.getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(screen.getByRole('button', { name: 'Choose' }));
    expect(onChoose).toHaveBeenCalledWith('~/work/team');
  });

  it('starts with nothing chosen when the folder is not there yet', async () => {
    open('~/growth');
    const add = await screen.findByRole('button', { name: 'New folder' });
    await waitFor(() => expect(add).toHaveProperty('disabled', false));
    fireEvent.click(add);

    expect(await screen.findByLabelText('New folder name')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('button', { name: 'Choose' })).toHaveProperty('disabled', true);
  });

  it('shows the name field when the selected folder is inside a closed one', async () => {
    open('~/work/team');
    await screen.findByRole('button', { name: 'team' });
    fireEvent.click(screen.getByRole('button', { name: 'Close work' }));
    expect(screen.queryByRole('button', { name: 'team' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'New folder' }));
    expect(await screen.findByLabelText('New folder name')).toBeTruthy();

    // Closing it again ends the naming, instead of leaving a button with no field.
    fireEvent.click(screen.getByRole('button', { name: 'Close work' }));
    expect(screen.getByRole('button', { name: 'New folder' })).toBeTruthy();
  });

  it('stays open while a folder is being made', async () => {
    let finish!: () => void;
    vi.mocked(createDirectory).mockImplementationOnce(
      () => new Promise((_, reject) => (finish = () => reject(new Error('already exists')))),
    );
    const onClose = vi.fn();
    open(undefined, onClose);
    fireEvent.click(await screen.findByRole('button', { name: 'work' }));
    fireEvent.click(screen.getByRole('button', { name: 'New folder' }));
    const field = await screen.findByLabelText('New folder name');
    fireEvent.change(field, { target: { value: 'team' } });
    fireEvent.submit(field);

    fireEvent.keyDown(field, { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: 'work' }));
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByLabelText('New folder name')).toBe(field);

    finish();
    expect(await screen.findByText('already exists')).toBeTruthy();
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(screen.queryByLabelText('New folder name')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('makes a folder inside the selected one and selects it', async () => {
    const onChoose = open();
    fireEvent.click(await screen.findByRole('button', { name: 'work' }));
    fireEvent.click(screen.getByRole('button', { name: 'New folder' }));
    const field = await screen.findByLabelText('New folder name');
    fireEvent.change(field, { target: { value: 'notes' } });
    fireEvent.submit(field);

    const row = await screen.findByRole('button', { name: 'notes' });
    expect(createDirectory).toHaveBeenCalledWith('notes', '/home/work');
    expect(row.getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(screen.getByRole('button', { name: 'Choose' }));
    expect(onChoose).toHaveBeenCalledWith('/home/work/notes');
  });
});
