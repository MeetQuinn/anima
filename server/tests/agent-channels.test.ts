import test from 'node:test';
import assert from 'node:assert/strict';

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  buildAgentChannelList,
  composeChannelList,
  foldConversations,
  type ChannelNameEnrichmentDeps,
} from '../web/agent-channels.js';
import type { MessageProfileDeps } from '../web/message-profiles.js';
import { memberChannelsResultForAgent } from '../inbox/member-channels.js';
import { messageServiceForAgent } from '../messages/message.service.js';
import { WakeQueueService } from '../inbox/wake-queue.service.js';
import type { Activity } from '../../shared/activity.js';
import type { SubscriptionRecord } from '../inbox/subscription.service.js';
import { SubscriptionStore } from '../storage/schema/subscription.store.js';
import type { AgentChannelListResponse, AgentMessageRecord, SlackChannelSummary } from '../../shared/messages.js';
import { withAnimaHome } from './anima-home.js';
import { LinearIdentityService } from '../linear/identity.service.js';
import { LinearStore, type LinearReceipt } from '../storage/schema/linear.store.js';
import { buildWebApp } from '../web/app.js';
import { defaultAgentConfig, withTempAnimaHome, writeAgentConfigs } from './helpers/harness.js';
import { makeSlackEvent } from './helpers/slack.js';

function slackRows(res: AgentChannelListResponse): SlackChannelSummary[] {
  return res.channels.filter((row): row is SlackChannelSummary => row.platform === 'slack');
}

// The list for these messages, whatever order they are given in.
function listFor({ messages, ...input }: Omit<Parameters<typeof composeChannelList>[0], 'conversations'> & {
  messages: AgentMessageRecord[];
}): AgentChannelListResponse {
  const oldestFirst = [...messages].sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  return composeChannelList({ ...input, conversations: foldConversations(oldestFirst) });
}

function channelSub(over: Partial<SubscriptionRecord> & { channelId: string }): SubscriptionRecord {
  return {
    kind: 'channel',
    agentId: 'a1',
    subscriptionId: `sub-${over.channelId}`,
    updatedAt: '2026-06-20T00:00:00.000Z',
    ...over,
  } as SubscriptionRecord;
}

function message(over: Partial<AgentMessageRecord> & {
  channelId: string;
  messageId: string;
  timestamp: string;
}): AgentMessageRecord {
  return {
    direction: 'in',
    kind: 'message',
    source: { id: over.messageId, kind: 'activity' },
    text: 'hello',
    ...over,
  };
}

function channelMessage(over: Partial<AgentMessageRecord> & {
  channelId: string;
  messageId: string;
  timestamp: string;
}): AgentMessageRecord {
  return message({
    channelKind: 'channel',
    channelName: 'product',
    ...over,
  });
}

function dmMessage(over: Partial<AgentMessageRecord> & {
  channelId: string;
  messageId: string;
  timestamp: string;
}): AgentMessageRecord {
  return message({
    channelKind: 'dm',
    dmHandle: 'guoqiang',
    ...over,
  });
}

test('channels are derived from local Slack message history', () => {
  const res = listFor({
    subscriptions: [],
    messages: [
      channelMessage({
        channelId: 'C1',
        channelName: 'prod',
        messageId: 'm1',
        timestamp: '2026-06-23T00:00:00.000Z',
      }),
    ],
  });
  assert.deepEqual(res.channels, [{
    id: 'C1',
    name: 'prod',
    platform: 'slack',
    kind: 'channel',
    status: 'following',
    lastActivityAt: '2026-06-23T00:00:00.000Z',
  }]);
});

test('subscription-only channels appear without local message history', () => {
  const res = listFor({
    subscriptions: [
      channelSub({
        channelId: 'C-silent',
        mutedAt: '2026-06-21T00:00:00.000Z',
        lastActivityAt: '2026-06-22T10:00:00.000Z',
      }),
    ],
    messages: [],
  });
  assert.deepEqual(res.channels, [{
    id: 'C-silent',
    platform: 'slack',
    kind: 'channel',
    status: 'muted',
    lastActivityAt: '2026-06-22T10:00:00.000Z',
  }]);
});

test('directory names backfill quiet subscriptions without expanding into membership inventory', () => {
  const res = listFor({
    memberChannels: [
      { id: 'C-silent', name: 'code-review' },
      { id: 'C-unseen', name: 'not-a-conversation' },
    ],
    subscriptions: [channelSub({ channelId: 'C-silent' })],
    messages: [],
  });

  assert.deepEqual(slackRows(res).map((channel) => ({ id: channel.id, name: channel.name })), [
    { id: 'C-silent', name: 'code-review' },
  ]);
});

test('current directory name replaces a stale name from message history', () => {
  const res = listFor({
    memberChannels: [{ id: 'C1', name: 'current-name' }],
    subscriptions: [],
    messages: [channelMessage({
      channelId: 'C1',
      channelName: 'old-name',
      messageId: 'm1',
      timestamp: '2026-06-23T00:00:00.000Z',
    })],
  });

  assert.equal(slackRows(res)[0]?.name, 'current-name');
});

test('historical channels remain visible when local message history exists', () => {
  const res = listFor({
    subscriptions: [],
    messages: [
      channelMessage({
        channelId: 'C-left',
        channelName: 'old-project',
        messageId: 'm-left',
        timestamp: '2026-06-10T00:00:00.000Z',
      }),
    ],
  });
  assert.deepEqual(res.channels.map((channel) => channel.id), ['C-left']);
});

test('muted subscriptions overlay status + timestamps on existing conversations', () => {
  const res = listFor({
    subscriptions: [
      channelSub({
        channelId: 'C2',
        mutedAt: '2026-06-21T00:00:00.000Z',
        lastActivityAt: '2026-06-22T10:00:00.000Z',
        lastPostedAt: '2026-06-22T09:00:00.000Z',
      }),
    ],
    messages: [
      channelMessage({
        channelId: 'C2',
        channelName: 'team',
        messageId: 'm2',
        timestamp: '2026-06-20T00:00:00.000Z',
      }),
    ],
  });
  assert.equal(res.channels.length, 1);
  const c = slackRows(res)[0]!;
  assert.equal(c.status, 'muted');
  assert.equal(c.lastActivityAt, '2026-06-22T10:00:00.000Z');
  assert.equal(c.lastPostedAt, '2026-06-22T09:00:00.000Z');
});

test('DMs are folded from message history with handle, avatar, and latest timestamp', () => {
  const res = listFor({
    subscriptions: [],
    messages: [
      dmMessage({
        channelId: 'D9',
        messageId: 'd1',
        timestamp: '2026-06-23T00:00:00.000Z',
        dmHandle: 'guoqiang',
        actorAvatarUrl: 'https://avatars.example/u.png',
      }),
      dmMessage({
        channelId: 'D9',
        messageId: 'd2',
        timestamp: '2026-06-24T12:00:00.000Z',
        direction: 'out',
      }),
    ],
  });
  assert.equal(res.channels.length, 1);
  assert.deepEqual(res.channels[0], {
    id: 'D9',
    name: 'guoqiang',
    platform: 'slack',
    kind: 'dm',
    status: 'following',
    lastActivityAt: '2026-06-24T12:00:00.000Z',
    lastPostedAt: '2026-06-24T12:00:00.000Z',
    avatarUrl: 'https://avatars.example/u.png',
  });
});

test('Slack rows with no explicit platform are still treated as Slack history', () => {
  const res = listFor({
    subscriptions: [],
    messages: [
      channelMessage({
        channelId: 'C-legacy',
        channelName: 'legacy',
        messageId: 'legacy',
        timestamp: '2026-06-23T00:00:00.000Z',
      }),
    ],
  });
  assert.deepEqual(res.channels.map((channel) => channel.id), ['C-legacy']);
});

test('Feishu and oc_ rows are excluded from the Slack-only Channels tab', () => {
  const res = listFor({
    subscriptions: [channelSub({ channelId: 'oc_feishuchat' })],
    messages: [
      channelMessage({
        channelId: 'oc_feishuchat',
        channelName: '产品群',
        messageId: 'f1',
        platform: 'feishu',
        timestamp: '2026-06-23T00:00:00.000Z',
      }),
      channelMessage({
        channelId: 'C1',
        channelName: 'prod',
        messageId: 's1',
        platform: 'slack',
        timestamp: '2026-06-24T00:00:00.000Z',
      }),
    ],
  });
  assert.deepEqual(res.channels.map((channel) => channel.id), ['C1']);
});

test('channels are sorted by most recent local/subscription activity', () => {
  const res = listFor({
    subscriptions: [channelSub({ channelId: 'C2', lastActivityAt: '2026-06-25T00:00:00.000Z' })],
    messages: [
      channelMessage({
        channelId: 'C1',
        channelName: 'aaa',
        messageId: 'c1',
        timestamp: '2026-06-22T00:00:00.000Z',
      }),
      channelMessage({
        channelId: 'C2',
        channelName: 'bbb',
        messageId: 'c2',
        timestamp: '2026-06-21T00:00:00.000Z',
      }),
      dmMessage({
        channelId: 'D9',
        messageId: 'd9',
        timestamp: '2026-06-24T00:00:00.000Z',
      }),
    ],
  });
  assert.deepEqual(
    res.channels.map((c) => c.id),
    ['C2', 'D9', 'C1'],
  );
});

test('memberChannelsResultForAgent: no Slack token is legitimately empty, not degraded', async () => {
  const res = await memberChannelsResultForAgent({ id: 'a1' });
  assert.deepEqual(res, { channels: [], degraded: false });
});

test('buildAgentChannelList resolves multiple quiet subscription names in one batch', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-channels-directory-names-test-'));
  try {
    await withAnimaHome(stateDir, async () => {
      const store = new SubscriptionStore('scout');
      await store.replace(channelSub({ agentId: 'scout', channelId: 'C-one' }));
      await store.replace(channelSub({ agentId: 'scout', channelId: 'C-two' }));

      let directoryCalls = 0;
      const channelNameDeps: ChannelNameEnrichmentDeps = {
        listMemberChannelsResult: async (agentId) => {
          directoryCalls += 1;
          assert.equal(agentId, 'scout');
          return {
            channels: [
              { id: 'C-one', name: 'one' },
              { id: 'C-two', name: 'two' },
            ],
            degraded: false,
          };
        },
      };

      const res = await buildAgentChannelList('scout', undefined, channelNameDeps);
      assert.equal(directoryCalls, 1);
      assert.deepEqual(
        slackRows(res).map((channel) => [channel.id, channel.name]),
        [['C-one', 'one'], ['C-two', 'two']],
      );
      assert.equal(res.slackMembershipDegraded, undefined);
    });
  } finally {
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('buildAgentChannelList keeps composed rows and signals degraded Slack membership', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-channels-directory-failure-test-'));
  try {
    await withAnimaHome(stateDir, async () => {
      await new SubscriptionStore('scout').replace(
        channelSub({ agentId: 'scout', channelId: 'C-silent' }),
      );

      const res = await buildAgentChannelList('scout', undefined, {
        listMemberChannelsResult: async () => {
          throw new Error('Slack unavailable');
        },
      });
      assert.deepEqual(slackRows(res).map((channel) => [channel.id, channel.name]), [
        ['C-silent', undefined],
      ]);
      assert.equal(res.slackMembershipDegraded, true);
    });
  } finally {
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('buildAgentChannelList signals degraded Slack membership when composed rows are empty', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-channels-directory-empty-failure-test-'));
  try {
    await withAnimaHome(stateDir, async () => {
      const res = await buildAgentChannelList('scout', undefined, {
        listMemberChannelsResult: async () => ({ channels: [], degraded: true }),
      });
      assert.deepEqual(res, {
        channels: [],
        slackMembershipDegraded: true,
      });
    });
  } finally {
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('buildAgentChannelList decorates DM rows with the inbound sender avatar', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-channels-dm-avatar-test-'));
  try {
    await withAnimaHome(stateDir, async () => {
      // Seed one inbound Slack DM (channel id starts with 'D'). The durable
      // ledger never persists the sender avatar, so the row can only get a photo
      // via read-time enrichment.
      await new WakeQueueService('scout').enqueue(
        makeSlackEvent({
          channelId: 'D-bob',
          teamId: 'T-demo',
          text: 'ping',
          userId: 'UBOB1',
          eventId: 'evt-dm-avatar',
          ts: '1770000200.000001',
          timestamp: '2026-05-12T00:00:00.000Z',
        }),
      );

      // Stub the avatar resolver so no real Slack IO happens; it stands in for
      // the cache-first workspace-directory lookup the /messages feed shares.
      const deps: MessageProfileDeps = {
        loadAgent: async () => ({
          id: 'scout',
          slack: { botToken: 'xoxb-test', teamId: 'T-demo' },
        }),
        getWebClient: async () => ({}),
        resolveUser: async ({ userId }) =>
          userId === 'UBOB1' ? { avatarUrl: 'https://avatars.example/bob.png' } : undefined,
      };

      const res = await buildAgentChannelList('scout', deps);
      const dm = res.channels.find((c) => c.id === 'D-bob');
      assert.ok(dm, 'DM channel should be present');
      assert.equal(dm.kind, 'dm');
      assert.equal(dm.avatarUrl, 'https://avatars.example/bob.png');
    });
  } finally {
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('buildAgentChannelList leaves DM avatar unset when resolution finds no photo', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-channels-dm-noavatar-test-'));
  try {
    await withAnimaHome(stateDir, async () => {
      await new WakeQueueService('scout').enqueue(
        makeSlackEvent({
          channelId: 'D-bob',
          teamId: 'T-demo',
          text: 'ping',
          userId: 'UBOB1',
          eventId: 'evt-dm-noavatar',
          ts: '1770000201.000001',
          timestamp: '2026-05-12T00:00:00.000Z',
        }),
      );

      const deps: MessageProfileDeps = {
        loadAgent: async () => ({
          id: 'scout',
          slack: { botToken: 'xoxb-test', teamId: 'T-demo' },
        }),
        getWebClient: async () => ({}),
        // No photo on file: row degrades to the initial-letter fallback.
        resolveUser: async () => undefined,
      };

      const res = await buildAgentChannelList('scout', deps);
      const dm = slackRows(res).find((c) => c.id === 'D-bob');
      assert.ok(dm, 'DM channel should be present');
      assert.equal(dm.avatarUrl, undefined);
    });
  } finally {
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('buildAgentChannelList decorates an outbound-only DM via its dmUserId counterpart', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-channels-dm-outbound-test-'));
  try {
    await withAnimaHome(stateDir, async () => {
      // The agent messaged first: the DM has only an outbound record, which
      // carries the counterpart as `dmUserId` (never `actorUserId`). The shared
      // /messages enrichment only resolves inbound senders, so this row used to
      // stay on the initials fallback; the master list resolves it via the
      // counterpart id instead.
      const outboundDm: Activity = {
        activityId: 'act-dm-carol',
        createdAt: '2026-05-12T00:00:00.000Z',
        type: 'external.effect.completed',
        payload: {
          effect: 'slack.message.send',
          channel: 'D-carol',
          dmUserId: 'UCAROL1',
          dmHandle: 'carol',
          platform: 'slack',
          text: 'hi carol',
          ts: '1770000300.000001',
        },
      };
      await messageServiceForAgent('scout').recordOutboxActivity(outboundDm);

      const deps: MessageProfileDeps = {
        loadAgent: async () => ({
          id: 'scout',
          slack: { botToken: 'xoxb-test', teamId: 'T-demo' },
        }),
        getWebClient: async () => ({}),
        resolveUser: async ({ userId }) =>
          userId === 'UCAROL1' ? { avatarUrl: 'https://avatars.example/carol.png' } : undefined,
      };

      const res = await buildAgentChannelList('scout', deps);
      const dm = res.channels.find((c) => c.id === 'D-carol');
      assert.ok(dm, 'outbound-only DM channel should be present');
      assert.equal(dm.kind, 'dm');
      assert.equal(dm.avatarUrl, 'https://avatars.example/carol.png');
    });
  } finally {
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('buildAgentChannelList resolves zero avatars for a channel-only history', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-channels-no-dm-test-'));
  try {
    await withAnimaHome(stateDir, async () => {
      // Three inbound public-channel messages from distinct senders, no DMs. The
      // master list only ever shows DM avatars, so opening it must not fan out a
      // users.info per channel sender — that was the regression Milo flagged.
      for (const [i, userId] of ['UCH1', 'UCH2', 'UCH3'].entries()) {
        await new WakeQueueService('scout').enqueue(
          makeSlackEvent({
            channelId: 'C-product',
            teamId: 'T-demo',
            text: `msg ${i}`,
            userId,
            eventId: `evt-channel-${i}`,
            ts: `177000040${i}.000001`,
            timestamp: '2026-05-12T00:00:00.000Z',
          }),
        );
      }

      let resolverCalls = 0;
      const deps: MessageProfileDeps = {
        loadAgent: async () => ({
          id: 'scout',
          slack: { botToken: 'xoxb-test', teamId: 'T-demo' },
        }),
        getWebClient: async () => ({}),
        resolveUser: async () => {
          resolverCalls += 1;
          return { avatarUrl: 'https://avatars.example/should-not-be-called.png' };
        },
      };

      const res = await buildAgentChannelList('scout', deps);
      assert.ok(
        res.channels.some((c) => c.id === 'C-product'),
        'channel should still be listed',
      );
      assert.equal(resolverCalls, 0, 'no avatar resolution for channel-only history');
    });
  } finally {
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('buildAgentChannelList names conversations that only an archived log file knows', async () => {
  await withTempAnimaHome(async (dir) => {
    const agentDir = join(dir, 'agents/scout');
    await mkdir(join(agentDir, 'messages.archive'), { recursive: true });
    const lines = (...records: AgentMessageRecord[]) => `{bad json}\n${records.map((record) => JSON.stringify(record)).join('\n')}\n`;
    await writeFile(join(agentDir, 'messages.archive/0000000000001-messages-000.jsonl'), lines(
      channelMessage({ channelId: 'C-old', channelName: 'launch', messageId: 'm1', timestamp: '2026-01-01T00:00:00.000Z' }),
      channelMessage({ channelId: 'C-both', channelName: 'before', messageId: 'm2', timestamp: '2026-01-02T00:00:00.000Z' }),
    ));
    const live = [channelMessage({ channelId: 'C-both', channelName: 'after', messageId: 'm3', timestamp: '2026-02-01T00:00:00.000Z' })];
    await writeFile(join(agentDir, 'messages.jsonl'), lines(...live));
    const rows = async () => slackRows(await buildAgentChannelList('scout'))
      .map((row) => [row.id, row.name, row.lastActivityAt?.slice(0, 10)]);

    assert.deepEqual(await rows(), [['C-both', 'after', '2026-02-01'], ['C-old', 'launch', '2026-01-01']]);

    // A message on the old channel reaches the row on the next read.
    live.push(channelMessage({ channelId: 'C-old', channelName: undefined, messageId: 'm4', timestamp: '2026-02-02T00:00:00.000Z' }));
    await writeFile(join(agentDir, 'messages.jsonl'), lines(...live));
    assert.deepEqual(await rows(), [['C-old', 'launch', '2026-02-02'], ['C-both', 'after', '2026-02-01']]);
  });
});

// ---------------------------------------------------------------------------
// Linear issues
// ---------------------------------------------------------------------------

const SESSION_A = '8e03a5bd-0000-4000-8000-000000000001';
const SESSION_B = '26b223d3-0000-4000-8000-000000000002';
const NOW = Date.parse('2026-12-10T12:00:00.000Z');

function linearMessage(over: Partial<AgentMessageRecord> & {
  messageId: string;
  threadTs: string;
  timestamp: string;
  linearKind: NonNullable<AgentMessageRecord['linearKind']>;
}): AgentMessageRecord {
  return {
    direction: 'in',
    kind: 'message',
    platform: 'linear',
    channelId: 'issue-uuid',
    channelKind: 'linear_issue',
    issueKey: 'QUI-985',
    issueTitle: 'Blank the delegation instruction',
    permalink: 'https://linear.app/quinn/issue/QUI-985',
    source: { id: over.messageId, kind: 'inbox' },
    text: 'hello',
    ...over,
  };
}

function linearRows(res: AgentChannelListResponse) {
  return res.channels.filter((row) => row.platform === 'linear');
}

test('a Linear issue is one row, whoever wrote on it and in however many sessions', () => {
  const res = listFor({
    subscriptions: [],
    now: NOW,
    messages: [
      linearMessage({ messageId: 'l1', threadTs: SESSION_A, linearKind: 'mention', timestamp: '2026-12-10T10:00:00.000Z' }),
      linearMessage({ messageId: 'l2', threadTs: SESSION_A, linearKind: 'response', direction: 'out', timestamp: '2026-12-10T10:01:00.000Z' }),
      linearMessage({ messageId: 'l3', threadTs: SESSION_B, linearKind: 'delegation', timestamp: '2026-12-10T11:50:00.000Z' }),
      linearMessage({
        messageId: 'c1', threadTs: 'comment-uuid', linearKind: 'comment', timestamp: '2026-12-10T11:55:00.000Z',
        permalink: 'https://linear.app/quinn/issue/QUI-985#comment-1',
      }),
      // A change nobody wrote about does not move the row.
      linearMessage({ messageId: 'n1', threadTs: 'comment-uuid', linearKind: 'notification', timestamp: '2026-12-10T11:56:00.000Z' }),
      channelMessage({ channelId: 'C1', messageId: 's1', timestamp: '2026-12-10T11:30:00.000Z' }),
    ],
  });

  assert.deepEqual(res.channels.map((row) => row.id), ['issue-uuid', 'C1']);
  assert.deepEqual(linearRows(res), [{
    id: 'issue-uuid',
    platform: 'linear',
    kind: 'linear_issue',
    state: 'active',
    lastActivityAt: '2026-12-10T11:55:00.000Z',
    lastPostedAt: '2026-12-10T10:01:00.000Z',
    issueKey: 'QUI-985',
    issueTitle: 'Blank the delegation instruction',
    url: 'https://linear.app/quinn/issue/QUI-985',
    origin: 'delegation',
  }]);
});

test('a Linear row shows the later session, and how that one began', () => {
  const opened = linearMessage({ messageId: 'a1', threadTs: SESSION_A, linearKind: 'delegation', timestamp: '2026-12-10T10:00:00.000Z' });
  const prompted = linearMessage({ messageId: 'b1', threadTs: SESSION_B, linearKind: 'prompt', timestamp: '2026-12-10T11:50:00.000Z' });
  const answered = linearMessage({ messageId: 'a2', threadTs: SESSION_A, linearKind: 'response', direction: 'out', timestamp: '2026-12-10T10:05:00.000Z' });
  const row = (records: AgentMessageRecord[]) => {
    const [issue] = linearRows(composeChannelList({ subscriptions: [], now: NOW, conversations: foldConversations(records) }));
    return [issue?.origin, issue?.state];
  };
  assert.deepEqual(row([opened, answered]), ['delegation', 'complete']);
  // Another session, and nothing recorded how it began.
  assert.deepEqual(row([opened, answered, prompted]), [undefined, 'active']);
  // The clock decides, not the order of the records.
  assert.deepEqual(row([opened, prompted, answered]), [undefined, 'active']);
  assert.deepEqual(row([answered, opened]), ['delegation', 'complete']);
});

test('an issue with only changes and runtime posts has no row; one with only comments has no state', () => {
  const res = listFor({
    subscriptions: [],
    now: NOW,
    messages: [
      linearMessage({ channelId: 'changed', messageId: 'n1', threadTs: 't1', linearKind: 'notification', timestamp: '2026-12-10T11:00:00.000Z' }),
      linearMessage({ channelId: 'acked', messageId: 'r1', threadTs: SESSION_A, linearKind: 'response', direction: 'out', postedBy: 'runtime', timestamp: '2026-12-10T11:01:00.000Z' }),
      // An early record names its issue only in the link.
      linearMessage({
        channelId: 'commented', messageId: 'c1', threadTs: 't2', linearKind: 'comment', timestamp: '2026-12-10T11:02:00.000Z',
        issueKey: undefined, permalink: 'https://linear.app/quinn/issue/ANI-15/research',
      }),
    ],
  });
  assert.deepEqual(linearRows(res).map((row) => [row.id, row.issueKey, row.state]), [['commented', 'ANI-15', undefined]]);
});

test('Linear session state follows the latest recorded activity, as Linear does', () => {
  const cases: { last: Partial<AgentMessageRecord> & { linearKind: NonNullable<AgentMessageRecord['linearKind']> }; at: string; state: string }[] = [
    { last: { linearKind: 'elicitation', direction: 'out' }, at: '2026-12-10T09:00:00.000Z', state: 'awaitingInput' },
    { last: { linearKind: 'response', direction: 'out' }, at: '2026-12-10T09:00:00.000Z', state: 'complete' },
    { last: { linearKind: 'error', direction: 'out' }, at: '2026-12-10T09:00:00.000Z', state: 'error' },
    { last: { linearKind: 'thought', direction: 'out' }, at: '2026-12-10T11:45:00.000Z', state: 'active' },
    { last: { linearKind: 'thought', direction: 'out' }, at: '2026-12-10T11:00:00.000Z', state: 'stale' },
    // A person answered the question; the session is active again until it goes quiet.
    { last: { linearKind: 'prompt' }, at: '2026-12-10T11:45:00.000Z', state: 'active' },
    { last: { linearKind: 'prompt' }, at: '2026-12-10T11:00:00.000Z', state: 'stale' },
  ];
  for (const { last, at, state } of cases) {
    const res = listFor({
      subscriptions: [],
      now: NOW,
      messages: [
        linearMessage({ messageId: 'open', threadTs: SESSION_A, linearKind: 'mention', timestamp: '2026-12-10T08:00:00.000Z' }),
        linearMessage({ messageId: 'ask', threadTs: SESSION_A, linearKind: 'elicitation', direction: 'out', timestamp: '2026-12-10T08:30:00.000Z' }),
        linearMessage({ messageId: 'last', threadTs: SESSION_A, timestamp: at, ...last }),
      ],
    });
    assert.equal(linearRows(res)[0]?.state, state, `${last.direction ?? 'in'} ${last.linearKind} at ${at}`);
    assert.equal(linearRows(res)[0]?.origin, 'mention');
  }
});

test('local receipts mark queued or running work active and a stopped session stopped', () => {
  const res = listFor({
    subscriptions: [],
    now: NOW,
    messages: [
      linearMessage({ channelId: 'issue-a', messageId: 'a', threadTs: SESSION_A, linearKind: 'prompt', timestamp: '2026-12-10T09:00:00.000Z' }),
      linearMessage({ channelId: 'issue-b', messageId: 'b', threadTs: SESSION_B, linearKind: 'session-started', direction: 'out', timestamp: '2026-12-10T09:00:00.000Z' }),
      linearMessage({ channelId: 'issue-b', messageId: 'c', threadTs: SESSION_B, linearKind: 'elicitation', direction: 'out', timestamp: '2026-12-10T09:01:00.000Z' }),
    ],
    linearSignals: new Map([[SESSION_A, 'working'], [SESSION_B, 'stopped']]),
  });
  assert.deepEqual(linearRows(res).map((row) => [row.id, row.state, row.origin]), [
    ['issue-b', 'stopped', 'agent'],
    ['issue-a', 'active', undefined],
  ]);
});

function receipt(over: Partial<LinearReceipt> & Pick<LinearReceipt, 'kind' | 'state' | 'sessionId' | 'receivedAt'>): LinearReceipt {
  return { acknowledgement: 'accepted', acknowledgementId: `ack-${over.receivedAt}`, ...over };
}

test('sessionReceiptSignals reports running work and a Stop on the latest request only', async () => {
  await withTempAnimaHome(async () => {
    const reopened = '00000000-0000-4000-8000-00000000000c';
    await new LinearStore('scout').update((file) => ({
      ...file,
      receipts: {
        r1: receipt({ kind: 'request', state: 'running', sessionId: SESSION_A, receivedAt: '2026-12-10T09:00:00.000Z' }),
        r2: receipt({ kind: 'request', state: 'stopped', sessionId: SESSION_B, receivedAt: '2026-12-10T09:00:00.000Z' }),
        r3: receipt({ kind: 'stop', state: 'confirmed', sessionId: SESSION_B, receivedAt: '2026-12-10T09:05:00.000Z' }),
        r4: receipt({ kind: 'stop', state: 'confirmed', sessionId: reopened, receivedAt: '2026-12-10T09:00:00.000Z' }),
        r5: receipt({ kind: 'request', state: 'answered', sessionId: reopened, receivedAt: '2026-12-10T10:00:00.000Z' }),
        r6: receipt({ kind: 'request', state: 'awaiting', sessionId: 'quiet', receivedAt: '2026-12-10T10:00:00.000Z' }),
      },
    }));
    const signals = await new LinearIdentityService('scout').sessionReceiptSignals();
    assert.deepEqual([...signals].sort(), [[SESSION_B, 'stopped'], [SESSION_A, 'working']].sort());
  });
});

test('HTTP: Channels lists Linear issues and messages?channel= reads one issue', async () => {
  await withTempAnimaHome(async (dir) => {
    await writeAgentConfigs(dir, [defaultAgentConfig('scout')]);
    const rows = [
      linearMessage({ messageId: 'a1', threadTs: SESSION_A, linearKind: 'delegation', timestamp: '2026-01-10T09:00:00.000Z' }),
      linearMessage({ messageId: 'b1', threadTs: SESSION_B, linearKind: 'mention', channelId: 'issue-2', issueKey: 'QUI-952', timestamp: '2026-01-10T09:01:00.000Z' }),
      linearMessage({ messageId: 'a2', threadTs: SESSION_A, linearKind: 'elicitation', direction: 'out', timestamp: '2026-01-10T09:02:00.000Z' }),
      linearMessage({ messageId: 'c1', threadTs: 'comment-uuid', linearKind: 'comment', timestamp: '2026-01-10T09:03:00.000Z' }),
    ];
    await mkdir(join(dir, 'agents/scout'), { recursive: true });
    await writeFile(join(dir, 'agents/scout/messages.jsonl'), `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`);
    const app = buildWebApp();
    try {
      const channels = await app.inject({ url: '/api/agents/scout/channels' });
      assert.equal(channels.statusCode, 200, channels.body);
      assert.deepEqual(
        linearRows(channels.json<AgentChannelListResponse>()).map((row) => [row.id, row.issueKey, row.state]),
        [['issue-uuid', 'QUI-985', 'awaitingInput'], ['issue-2', 'QUI-952', 'stale']],
      );

      const first = await app.inject({ url: `/api/agents/scout/messages?channel=issue-uuid&limit=1` });
      assert.equal(first.statusCode, 200, first.body);
      const page = first.json<{ entries: AgentMessageRecord[]; nextCursor: string }>();
      assert.deepEqual(page.entries.map((row) => row.messageId), ['c1']);
      const next = await app.inject({ url: `/api/agents/scout/messages?channel=issue-uuid&before=${encodeURIComponent(page.nextCursor)}` });
      assert.deepEqual(next.json<{ entries: AgentMessageRecord[] }>().entries.map((row) => row.messageId), ['a2', 'a1']);
    } finally {
      await app.close();
    }
  });
});
