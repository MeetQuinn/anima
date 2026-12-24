import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AgentChannelListResponse, AgentChannelSummary, AgentMessageRecord } from '@shared/messages';
import { fetchAgentChannels, fetchAgentMessages } from '@/api/agents';
import Channels from './index';

vi.mock('@/api/agents', () => ({
  fetchAgentChannels: vi.fn(),
  fetchAgentMessages: vi.fn(),
  // Reached only once a channel is actually open (ConversationPane → useAgents).
  fetchAgents: vi.fn().mockResolvedValue([]),
}));

const mockedFetchAgentChannels = vi.mocked(fetchAgentChannels);
const mockedFetchAgentMessages = vi.mocked(fetchAgentMessages);

function renderAt(entry: string) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[entry]}>
        <Link to="/agents/milo/channels">Milo</Link>
        <Routes>
          <Route path="/agents/:agentId/channels" element={<Channels />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function renderChannels(response: AgentChannelListResponse) {
  mockedFetchAgentChannels.mockResolvedValue(response);
  return renderAt('/agents/scout/channels');
}

beforeEach(() => {
  window.matchMedia = vi.fn().mockReturnValue({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('Slack membership degradation', () => {
  it('keeps a short local list visible with restrained incomplete-list copy', async () => {
    renderChannels({
      channels: [{
        id: 'C-local',
        name: 'product',
        platform: 'slack',
        kind: 'channel',
        status: 'following',
      }],
      slackMembershipDegraded: true,
    });

    expect(await screen.findByText('product')).toBeTruthy();
    expect(screen.getByText(
      'Couldn’t refresh Slack channels. This list may be incomplete.',
    )).toBeTruthy();
    expect(screen.queryByText('Couldn’t load channels.')).toBeNull();
  });

  it('does not claim a degraded empty list is a healthy empty state', async () => {
    renderChannels({ channels: [], slackMembershipDegraded: true });

    expect(await screen.findByText(
      'Couldn’t refresh Slack channels. This list may be incomplete.',
    )).toBeTruthy();
    expect(screen.queryByText('No conversations yet.')).toBeNull();

    cleanup();
    renderChannels({ channels: [] });
    expect(await screen.findByText('No conversations yet.')).toBeTruthy();
  });

  it('leaves healthy rows unchanged and omits the degradation notice', async () => {
    renderChannels({
      channels: [{
        id: 'C-healthy',
        name: 'general',
        platform: 'slack',
        kind: 'channel',
        status: 'following',
      }],
    });

    expect(await screen.findByText('general')).toBeTruthy();
    expect(screen.queryByText(
      'Couldn’t refresh Slack channels. This list may be incomplete.',
    )).toBeNull();
  });
});

// #593. The detail pane may never instruct an action that has no object.
//
// Pinned as a property of the rendered text rather than as the two sentences
// that happened to violate it: a detector that only knows today's copy cannot
// fail on tomorrow's. Any imperative pointing at a list row counts, whichever
// branch renders it.
const INSTRUCTS_PICKING_A_ROW = /\b(select|pick|choose)\b/i;

const ROWS: AgentChannelSummary[] = [{
  id: 'C-prod',
  name: 'prod',
  platform: 'slack',
  kind: 'channel',
  status: 'following',
}];

/** Text of the detail pane only — the left list is the state surface and is read separately. */
function detailText(container: HTMLElement): string {
  return container.querySelector('section')?.textContent ?? '';
}

function setViewportMatches(matches: boolean) {
  window.matchMedia = vi.fn().mockReturnValue({
    matches,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
}

describe('detail pane never instructs an action with no object', () => {
  it('stays silent while the rows have not arrived (pending is not empty)', () => {
    mockedFetchAgentChannels.mockReturnValue(new Promise(() => {}));
    const { container } = renderAt('/agents/scout/channels');

    // The window this state occupies is set by the server, not by a frame, so
    // it cannot be dismissed as transient. No substitute copy either: the left
    // column's loader is the whole story.
    expect(detailText(container)).not.toMatch(INSTRUCTS_PICKING_A_ROW);
    expect(detailText(container).trim()).toBe('');
  });

  it('stays silent on a healthy empty list, degraded empty list, and load failure', async () => {
    const { container: healthy } = renderChannels({ channels: [] });
    expect(await screen.findByText('No conversations yet.')).toBeTruthy();
    expect(detailText(healthy)).not.toMatch(INSTRUCTS_PICKING_A_ROW);

    cleanup();
    const { container: degraded } = renderChannels({
      channels: [],
      slackMembershipDegraded: true,
    });
    expect(await screen.findByText(
      'Couldn’t refresh Slack channels. This list may be incomplete.',
    )).toBeTruthy();
    expect(detailText(degraded)).not.toMatch(INSTRUCTS_PICKING_A_ROW);

    cleanup();
    mockedFetchAgentChannels.mockRejectedValue(new Error('boom'));
    const { container: failed } = renderAt('/agents/scout/channels');
    expect(await screen.findByText('Couldn’t load channels.')).toBeTruthy();
    expect(detailText(failed)).not.toMatch(INSTRUCTS_PICKING_A_ROW);
  });

  it('keeps the missing-deep-link explanation but drops its instruction when nothing is selectable', async () => {
    mockedFetchAgentChannels.mockResolvedValue({ channels: [], slackMembershipDegraded: true });
    const { container } = renderAt('/agents/scout/channels?c=C-gone');

    // Settle on a left-pane string that only exists after the response lands,
    // so this is the empty state and not the pending one.
    expect(await screen.findByText(
      'Couldn’t refresh Slack channels. This list may be incomplete.',
    )).toBeTruthy();
    expect(screen.getByText(/This conversation isn’t available/)).toBeTruthy();
    expect(detailText(container)).not.toMatch(INSTRUCTS_PICKING_A_ROW);
  });

  // The other side of the same property: this is a conditional, not a deletion.
  // Pinning only the negative half would grade over-removal as green and lose a
  // sentence that is honest whenever it has an object.
  it('still offers the instruction when there are rows to pick from', async () => {
    mockedFetchAgentChannels.mockResolvedValue({ channels: ROWS });
    const { container } = renderAt('/agents/scout/channels');

    expect(await screen.findByText('prod')).toBeTruthy();
    expect(detailText(container)).toMatch(INSTRUCTS_PICKING_A_ROW);
    expect(screen.getByText('Select a conversation.')).toBeTruthy();
  });

  it('still offers the instruction on a missing deep link when rows exist', async () => {
    mockedFetchAgentChannels.mockResolvedValue({ channels: ROWS });
    const { container } = renderAt('/agents/scout/channels?c=C-gone');

    // Wait on the row, not on the explanation: the explanation also renders in
    // the pending frame, when there is still nothing to pick. Asserting on it
    // would read the loading state and call it settled.
    expect(await screen.findByText('prod')).toBeTruthy();
    expect(detailText(container).replace(/\s+/g, ' ').trim()).toBe(
      'This conversation isn’t available. The agent may have left it, or there’s no message'
      + ' history yet. Pick one from the list to read it.',
    );
  });

  // Whether a sentence is true must not depend on how wide the screen is. 375
  // never showed the defect only because `hidden md:flex` covers the whole pane
  // — concealment, not correctness. The guard is on the rows, so both viewports
  // must render identical detail text.
  it('decides on the rows, not on the viewport', async () => {
    setViewportMatches(false);
    const { container: narrow } = renderChannels({ channels: [] });
    expect(await screen.findByText('No conversations yet.')).toBeTruthy();
    const narrowText = detailText(narrow);

    cleanup();
    setViewportMatches(true);
    const { container: wide } = renderChannels({ channels: [] });
    expect(await screen.findByText('No conversations yet.')).toBeTruthy();

    expect(detailText(wide)).toBe(narrowText);
    expect(narrowText.trim()).toBe('');
  });

  // Positive control for the settled non-empty path: on a desktop viewport the
  // instruction disappears because a channel got auto-opened, which is a
  // different mechanism from the guard above and must keep working.
  it('auto-opens the first channel on desktop rather than resting on the instruction', async () => {
    setViewportMatches(true);
    mockedFetchAgentMessages.mockResolvedValue({ entries: [] });
    mockedFetchAgentChannels.mockResolvedValue({ channels: ROWS });
    const { container } = renderAt('/agents/scout/channels');

    expect(await screen.findByText('prod')).toBeTruthy();
    await screen.findByRole('button', { name: /back/i });
    expect(detailText(container)).not.toMatch(/Select a conversation\./);
  });
});

describe('Linear issues', () => {
  const ISSUE = 'issue-uuid';
  const SESSION = '26b223d3-0000-4000-8000-000000000002';
  const LINEAR_ROWS: AgentChannelSummary[] = [{
    id: ISSUE,
    platform: 'linear',
    kind: 'linear_issue',
    issueKey: 'QUI-985',
    issueTitle: 'Blank the delegation instruction',
    url: 'https://linear.app/quinn/issue/QUI-985',
    origin: 'delegation',
    state: 'awaitingInput',
    lastActivityAt: '2026-12-09T17:46:30.000Z',
  }, ...ROWS];

  function linear(over: Partial<AgentMessageRecord> & Pick<AgentMessageRecord, 'messageId' | 'timestamp' | 'text'>): AgentMessageRecord {
    return {
      direction: 'in',
      kind: 'message',
      platform: 'linear',
      channelId: ISSUE,
      channelKind: 'linear_issue',
      threadTs: SESSION,
      issueKey: 'QUI-985',
      issueTitle: 'Blank the delegation instruction',
      permalink: 'https://linear.app/quinn/issue/QUI-985',
      source: { id: over.messageId, kind: 'inbox' },
      ...over,
    };
  }

  it('lists an issue alongside Slack rows with its name and state', async () => {
    renderChannels({ channels: LINEAR_ROWS });

    expect(await screen.findByText('QUI-985 Blank the delegation instruction')).toBeTruthy();
    expect(screen.getByText('Awaiting input')).toBeTruthy();
    expect(screen.getByText('prod')).toBeTruthy();
  });

  it('narrows the list by name as the reader types', async () => {
    renderChannels({ channels: LINEAR_ROWS });
    fireEvent.change(await screen.findByLabelText('Search conversations'), { target: { value: 'blank qui-985' } });
    expect(screen.getByText('QUI-985 Blank the delegation instruction')).toBeTruthy();
    expect(screen.queryByText('prod')).toBeNull();

    // The search stays behind when the reader moves to another agent.
    fireEvent.click(screen.getByText('Milo'));
    expect(await screen.findByText('prod')).toBeTruthy();
  });

  it('opens an issue with what people and the agent wrote, and changes as lines', async () => {
    mockedFetchAgentChannels.mockResolvedValue({ channels: LINEAR_ROWS });
    mockedFetchAgentMessages.mockResolvedValue({
      entries: [
        linear({ messageId: 'out-2', direction: 'out', linearKind: 'elicitation', source: { id: 'out-2', kind: 'activity' }, text: 'Which line do you mean?', timestamp: '2026-12-09T17:46:30.000Z' }),
        linear({ messageId: 'in-2', linearKind: 'prompt', actor: 'Andrew Sprouse', text: 'give me the link', timestamp: '2026-12-09T17:46:25.000Z' }),
        linear({ messageId: 'out-1', direction: 'out', linearKind: 'thought', source: { id: 'out-1', kind: 'activity' }, text: 'Reading the manifest.', timestamp: '2026-12-09T17:45:00.000Z' }),
        linear({ messageId: 'ack-1', direction: 'out', linearKind: 'thought', postedBy: 'runtime', source: { id: 'ack-1', kind: 'activity' }, text: 'Received by Anima.', timestamp: '2026-12-09T17:44:02.000Z' }),
        linear({ messageId: 'note-1', linearKind: 'notification', actor: 'Andrew Sprouse', threadTs: undefined, text: 'changed the status of QUI-985', timestamp: '2026-12-09T17:44:01.000Z' }),
        linear({ messageId: 'in-1', linearKind: 'delegation', actor: 'Andrew Sprouse', text: 'Please blank it.', timestamp: '2026-12-09T17:44:00.000Z' }),
      ],
      nextCursor: null,
    });
    renderAt(`/agents/scout/channels?c=${ISSUE}`);

    expect(await screen.findByText('Which line do you mean?')).toBeTruthy();
    expect(screen.getByText('give me the link')).toBeTruthy();
    expect(screen.getByText('Reading the manifest.')).toBeTruthy();
    expect(screen.getByText('Please blank it.')).toBeTruthy();
    expect(screen.getByText('Status changed by Andrew Sprouse')).toBeTruthy();
    // The runtime's acknowledgement is not part of the conversation.
    expect(screen.queryByText('Received by Anima.')).toBeNull();

    const link = screen.getByRole('link', { name: 'Open QUI-985 in Linear' });
    expect(link.getAttribute('href')).toBe('https://linear.app/quinn/issue/QUI-985');
    expect(screen.getByText(/Delegated/)).toBeTruthy();

    const reads = mockedFetchAgentMessages.mock.calls.map(([, input]) => input ?? {});
    expect(reads.length).toBeGreaterThan(0);
    expect(reads.every((input) => input.channel === ISSUE)).toBe(true);
  });
});
