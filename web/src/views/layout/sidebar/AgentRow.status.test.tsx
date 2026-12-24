import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { agentConfigSchema } from '@shared/agent-config';
import type { AgentStatusSummary } from '@shared/snapshot';
import { AgentRow } from './AgentRow';
import { sidebarAgentStatus } from './agent-row-status';

const agent = agentConfigSchema('milo').parse({
  id: 'milo',
  profile: { displayName: 'Milo', role: 'Engineering lead' },
  slack: { appToken: 'xapp-test', botToken: 'xoxb-test' },
});

function healthyStatus(state: 'background' | 'working'): AgentStatusSummary {
  return {
    agentId: 'milo',
    health: {
      runtime: {
        providerChildExpected: false,
        providerWork: { backgroundTaskCount: 2, state },
      },
      state: 'healthy',
      updatedAt: '2026-09-01T08:00:00.000Z',
    },
    itemCount: 1,
    queueDepth: 0,
  };
}

describe('AgentRow provider work status', () => {
  it('uses a static ring for Background and only animates active Working state', () => {
    const view = render(
      <AgentRow
        active={false}
        agent={agent}
        enabled
        index={0}
        onClick={() => {}}
        status={healthyStatus('background')}
      />,
    );

    const background = view.container.querySelector<HTMLElement>('[title="2 in background"]');
    expect(background).toBeTruthy();
    expect(background?.classList.contains('bg-transparent')).toBe(true);
    expect(view.container.querySelector('.anima-dot-halo')).toBeNull();
    expect(screen.getByRole('button', { name: /Milo.*2 in background/ })).toBeTruthy();
    // Exact: the avatar initial is decorative and must not lead the name.
    expect(screen.getByRole('button', { name: 'Milo 2 in background' })).toBeTruthy();

    view.rerender(
      <AgentRow
        active={false}
        agent={agent}
        enabled
        index={0}
        onClick={() => {}}
        status={healthyStatus('working')}
      />,
    );

    expect(view.container.querySelector('[title="Working · 2 in background"]')).toBeTruthy();
    expect(view.container.querySelector('.anima-dot-halo')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Milo.*Working · 2 in background/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Milo Working · 2 in background' })).toBeTruthy();
  });

  it('says what is wrong under the name, and never animates an unhealthy agent', () => {
    for (const state of ['working', 'background'] as const) {
      const status = healthyStatus(state);
      status.health = { ...status.health!, reason: 'provider_auth_failed', state: 'unhealthy' };
      const view = render(
        <AgentRow active={false} agent={agent} enabled index={0} onClick={() => {}} status={status} />,
      );
      expect(view.container.querySelector('.anima-dot-halo')).toBeNull();
      expect(
        screen.getByRole('button', { name: 'Milo Needs attention Needs to sign in again' }),
      ).toBeTruthy();
      view.unmount();
    }
  });
});

describe('sidebarAgentStatus', () => {
  const now = new Date(2026, 8, 1, 14, 0).getTime();
  const idle = (extra: Partial<AgentStatusSummary> = {}): AgentStatusSummary => ({
    agentId: 'milo',
    health: { state: 'healthy', updatedAt: new Date(now).toISOString() },
    itemCount: 0,
    queueDepth: 0,
    ...extra,
  });
  const wake = (at: Date) => ({ id: at.toISOString(), kind: 'slack' as const, notBefore: at.toISOString(), retryable: true });

  it('writes nothing for a healthy idle agent', () => {
    expect(sidebarAgentStatus(idle(), now)).toEqual({ dot: 'ok', label: 'Idle' });
  });

  it('says when an agent held by a usage limit is back, in local time', () => {
    const deferredWakes = [wake(new Date(2026, 8, 1, 18, 30)), wake(new Date(2026, 8, 1, 16, 5))];
    expect(sidebarAgentStatus(idle({ deferredWakes, queueDepth: 2 }), now)).toMatchObject({
      dot: 'quiet',
      note: { needsYou: false, text: 'Limit reached, back 16:05' },
    });
    expect(
      sidebarAgentStatus(idle({ deferredWakes: [wake(new Date(2026, 8, 3, 9, 0))], queueDepth: 1 }), now).note?.text,
    ).toBe('Limit reached, back Sep 3');
  });

  it('keeps the time through every state a limited agent goes through', () => {
    const deferredWakes = [wake(new Date(2026, 8, 1, 16, 5))];
    const updatedAt = new Date(now).toISOString();
    const at = (health: AgentStatusSummary['health']) =>
      sidebarAgentStatus(idle({ deferredWakes, health: health!, queueDepth: 1 }), now);
    const text = 'Limit reached, back 16:05';
    const reason = 'provider_rate_limited';
    expect(at({ reason, state: 'degraded', updatedAt })).toMatchObject({ dot: 'quiet', note: { needsYou: false, text } });
    expect(at({ state: 'unknown', updatedAt })).toMatchObject({ dot: 'quiet', note: { needsYou: false, text } });
    expect(at({ reason, state: 'unhealthy', updatedAt })).toMatchObject({ dot: 'error', note: { needsYou: true, text } });
    expect(at({ reason: 'provider_auth_failed', state: 'unhealthy', updatedAt }).note?.text).toBe('Needs to sign in again');
  });

  it('puts what needs a person before what sorts itself out', () => {
    const at = new Date(now).toISOString();
    const status = idle({
      health: {
        reason: 'provider_rate_limited',
        runtime: {
          providerChildExpected: false,
          transports: { slack: { attempts: 3, observedAt: at, since: at, state: 'failed' } },
        },
        state: 'degraded',
        updatedAt: at,
      },
    });
    expect(sidebarAgentStatus(status, now).note).toMatchObject({ needsYou: true, text: 'Slack disconnected' });
    status.health!.runtime!.transports!.slack!.state = 'connected';
    expect(sidebarAgentStatus(status, now).note).toMatchObject({ needsYou: false, text: 'Limit reached, retrying' });
  });
});

describe('AgentRow Slack connection', () => {
  it('adds a connection warning without hiding model work, and removes it on recovery', () => {
    const status = healthyStatus('working');
    const at = new Date().toISOString();
    status.health!.runtime!.transports = { slack: { state: 'reconnecting', since: at, observedAt: at, attempts: 1,
      disconnectedAt: at, reason: 'network_error',
    } };
    const props = { active: false, agent, enabled: true, index: 0, onClick: () => {}, status };
    const view = render(<AgentRow {...props} />);
    expect(screen.getByText('Slack reconnecting')).toBeTruthy();
    expect(view.container.querySelector('.anima-dot-halo')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Milo.*Working.*Slack reconnecting/ })).toBeTruthy();
    status.health!.runtime!.transports!.slack!.state = 'connected';
    view.rerender(<AgentRow {...props} />);
    expect(screen.queryByText('Slack reconnecting')).toBeNull();
    expect(view.container.querySelector('.anima-dot-halo')).toBeTruthy();
  });
});
