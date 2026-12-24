import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContactWorkspace } from '@shared/do-not-contact';
import {
  changeContactMember, changeLinearContactMember, fetchContactDirectory, fetchContactWorkspaces, fetchLinearContactDirectory,
} from '@/api/do-not-contact';
import OutreachLimitsPage from './OutreachLimitsPage';

vi.mock('@/api/do-not-contact', () => ({
  fetchContactWorkspaces: vi.fn(), fetchContactDirectory: vi.fn(), changeContactMember: vi.fn(),
  fetchLinearContactDirectory: vi.fn(), changeLinearContactMember: vi.fn(),
}));
const user = { slackUserId: 'U123', displayName: 'Alex', handle: 'alex' };
let workspaces: ContactWorkspace[];

beforeEach(() => {
  vi.resetAllMocks();
  workspaces = [{ platform: 'slack', id: 'T123', name: 'Example', memberIds: ['USAVED'], canLookup: true }];
  vi.mocked(fetchContactWorkspaces).mockImplementation(async () => structuredClone(workspaces));
  vi.mocked(fetchContactDirectory).mockResolvedValue({ users: [user, { ...user, slackUserId: 'U456', handle: 'alex2' }] });
  vi.mocked(changeContactMember).mockImplementation(async (id, memberId, action) => {
    const workspace = workspaces.find((w) => w.id === id)!;
    workspace.memberIds = action === 'add' ? [...workspace.memberIds, memberId] : workspace.memberIds.filter((value) => value !== memberId);
    return { ok: true };
  });
  vi.mocked(changeLinearContactMember).mockImplementation(async (id, memberId, action) => {
    const workspace = workspaces.find((w) => w.id === id)!;
    workspace.memberIds = action === 'add' ? [...workspace.memberIds, memberId] : workspace.memberIds.filter((value) => value !== memberId);
    return { ok: true };
  });
});

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(<QueryClientProvider client={client}><OutreachLimitsPage /></QueryClientProvider>);
}
const list = () => screen.findByRole('list', { name: 'Do-not-contact list' });
async function openAdd() {
  fireEvent.click(await screen.findByRole('button', { name: 'Add person' }));
  return screen.findByRole('list', { name: 'Search results' });
}
const search = (value: string) => fireEvent.change(screen.getByRole('textbox', { name: 'Search people' }), { target: { value } });

describe('Outreach limits page', () => {
  it('states the rule for every agent at once, without IDs or a hint of separate lists', async () => {
    mount();
    await list();
    expect(screen.getByText(/Agents won’t DM, @mention or assign work to the people listed here\. What these people write still reaches agents\./)).toBeTruthy();
    expect(screen.queryByText(/T123/)).toBeNull();
    expect(screen.queryByText(/Fleet|token|connection source|per-agent|each agent's own/i)).toBeNull();
    expect(changeContactMember).not.toHaveBeenCalled();
  });

  it('shows one list across workspaces and platforms, each person with where they are', async () => {
    workspaces[0]!.memberIds = ['U123'];
    workspaces.push(
      { platform: 'slack', id: 'T456', name: 'Second', memberIds: ['UOTHER'], canLookup: true },
      { platform: 'linear', id: 'org', name: 'Anima', memberIds: ['sam'], canLookup: true },
    );
    vi.mocked(fetchContactDirectory).mockImplementation(async (id) => ({ users: id === 'T123' ? [user] : [{ slackUserId: 'UOTHER', displayName: 'Robin', handle: 'robin' }] }));
    vi.mocked(fetchLinearContactDirectory).mockResolvedValue({ users: [{ linearUserId: 'sam', name: 'Sam Lee', displayName: 'sam' }] });
    mount();
    const rows = await list();
    await within(rows).findByText('Sam Lee');
    expect(within(rows).getAllByRole('listitem')).toHaveLength(3);
    expect(within(rows).getByText('@alex · Example Slack')).toBeTruthy();
    expect(within(rows).getByText('@robin · Second Slack')).toBeTruthy();
    expect(within(rows).getByText('@sam · Anima Linear')).toBeTruthy();
    expect(fetchContactDirectory).not.toHaveBeenCalledWith('org');
  });

  it('finds a person by handle, adds them at once, and lists them', async () => {
    mount();
    const results = await openAdd();
    expect(await within(results).findAllByText('Alex')).toHaveLength(2);
    search('@alex2');
    expect(within(results).getAllByText('Alex')).toHaveLength(1);
    fireEvent.click(within(results).getByRole('button', { name: 'Add Alex, Example Slack' }));
    // The row stays in place with the result.
    await within(results).findByText('Added');
    expect(changeContactMember).toHaveBeenCalledExactlyOnceWith('T123', 'U456', 'add');
    await within(await list()).findByText('@alex2 · Example Slack');
  });

  it('adds a Linear person through Linear, and does not offer people already listed', async () => {
    workspaces = [{ platform: 'linear', id: 'org', name: 'Anima', memberIds: ['sam'], canLookup: true }];
    vi.mocked(fetchLinearContactDirectory).mockResolvedValue({ users: [
      { linearUserId: 'kim', name: 'Alex Kim', displayName: 'alex' }, { linearUserId: 'sam', name: 'Sam Lee', displayName: 'sam' },
    ] });
    mount();
    const results = await openAdd();
    await within(results).findByText('Alex Kim');
    expect(within(results).queryByText('Sam Lee')).toBeNull();
    fireEvent.click(within(results).getByRole('button', { name: 'Add Alex Kim, Anima Linear' }));
    await within(results).findByText('Added');
    expect(changeLinearContactMember).toHaveBeenCalledExactlyOnceWith('org', 'kim', 'add');
    expect(changeContactMember).not.toHaveBeenCalled();
  });

  it('a failed add says so and does not claim the person was added', async () => {
    vi.mocked(changeContactMember).mockRejectedValue(new Error('Could not save configuration'));
    mount();
    const results = await openAdd();
    fireEvent.click((await within(results).findAllByRole('button', { name: 'Add Alex, Example Slack' }))[0]!);
    await screen.findByText('Couldn’t add Alex: Could not save configuration');
    expect(within(results).queryByText('Added')).toBeNull();
  });

  it('keeps a saved ID the directory does not return, says so, and can remove it', async () => {
    mount();
    const rows = await list();
    await within(rows).findByText('Not found in Example Slack, still restricted');
    fireEvent.click(within(rows).getByRole('button', { name: 'Remove USAVED' }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('Agents will be able to reach out to USAVED in Example Slack again.')).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(changeContactMember).not.toHaveBeenCalled();

    fireEvent.click(within(rows).getByRole('button', { name: 'Remove USAVED' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Remove' }));
    await screen.findByText('No one is listed. Agents can reach out to everyone.');
    expect(changeContactMember).toHaveBeenCalledExactlyOnceWith('T123', 'USAVED', 'remove');
  });

  it('does not report a person as missing when their name is their ID', async () => {
    vi.mocked(fetchContactDirectory).mockResolvedValue({ users: [{ slackUserId: 'USAVED', displayName: 'USAVED', handle: 'real.person' }] });
    mount();
    await within(await list()).findByText('@real.person · Example Slack');
    expect(screen.queryByText(/Not found/)).toBeNull();
  });

  it('a directory that cannot be loaded keeps its people, claims nothing about them, and can be retried', async () => {
    vi.mocked(fetchContactDirectory).mockRejectedValue(new Error('missing_scope'));
    mount();
    await screen.findByText('Couldn’t load the people in Example Slack');
    expect(within(await list()).getByText('Example Slack, still restricted')).toBeTruthy();
    vi.mocked(fetchContactDirectory).mockResolvedValue({ users: [{ ...user, slackUserId: 'USAVED' }] });
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await within(await list()).findByText('Alex');
    expect(screen.queryByText('Couldn’t load the people in Example Slack')).toBeNull();
  });

  it('a workspace no agent is connected to keeps its people and can still remove them', async () => {
    workspaces[0]!.canLookup = false;
    mount();
    await screen.findByText('No agent is connected to Example Slack');
    expect((screen.getByRole('button', { name: 'Add person' }) as HTMLButtonElement).disabled).toBe(true);
    expect(fetchContactDirectory).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Remove USAVED' })).toBeTruthy();
  });

  it('a list that cannot be loaded is not presented as empty', async () => {
    vi.mocked(fetchContactWorkspaces).mockRejectedValue(new Error('invalid config'));
    mount();
    await screen.findByText('Couldn’t load the list');
    expect(screen.getByText('Everyone on it stays restricted.')).toBeTruthy();
    expect(screen.queryByText(/No one is listed/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add person' })).toBeNull();
  });

  it('a failed removal stays in the dialog with the person still listed', async () => {
    vi.mocked(changeContactMember).mockRejectedValue(new Error('Could not save configuration'));
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Remove USAVED' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Remove' }));
    await within(screen.getByRole('dialog')).findByText('Could not save configuration');
    expect(screen.getByRole('button', { name: 'Remove USAVED' })).toBeTruthy();
  });

  it('a removal in flight cannot be sent twice or dismissed', async () => {
    let done!: (value: { ok: true }) => void;
    vi.mocked(changeContactMember).mockReturnValue(new Promise((resolve) => { done = resolve; }));
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Remove USAVED' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Remove' }));
    const busy = await screen.findByRole('button', { name: 'Removing…' });
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.click(busy);
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(changeContactMember).toHaveBeenCalledTimes(1);
    done({ ok: true });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('names both platforms when nothing is connected', async () => {
    workspaces = [];
    mount();
    await screen.findByText('Connect an agent to Slack or Linear to manage outreach limits.');
  });
});
