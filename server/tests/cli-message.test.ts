import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';

import { allActivities, loadState } from './helpers/state.js';
import { writeSlackAgentConfig as writeSlackConfig } from './helpers/harness.js';
import { activitiesForInboxItemWindow } from '../runtime/item-activities.js';
import { slackRuntimeDecision } from '../inbox/slack-subscription.service.js';
import { clearActiveRuntimeItem, setActiveRuntimeItem } from '../runtime/active-item.js';
import { activityServiceForAgent } from '../activities/activity.service.js';
import { messageServiceForAgent } from '../messages/message.service.js';
import { MessageStore } from '../storage/schema/message.store.js';
import type { AgentMessageRecord } from '../../shared/messages.js';
import { WakeQueueService } from '../inbox/wake-queue.service.js';
import { makeSlackEvent } from './helpers/slack.js';
import { slackBlocks, slackPostBody, slackRequestBody, startSlackApiMock } from './helpers/slack-api.js';
import { ingestEvent } from './helpers/inbox.js';
import { withAnimaHome } from './anima-home.js';
import { runNode as runNodeProcess, type RunNodeOptions, type RunNodeResult } from './helpers/run-node.js';

const adminCliPath = resolve('dist/server/cli/animactl.js');
const cliPath = resolve('dist/server/cli/anima.js');

test('message send records an audited Slack output', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-cli-message-test-'));
  const posts: Array<{ channel: string; text: string; thread_ts?: string }> = [];
  const slackMethods: string[] = [];
  const slackApi = await startSlackApiMock((method, body) => {
    slackMethods.push(method);
    if (method === 'users.list') {
      return {
        members: [{ id: 'U123', name: 'alice' }],
        ok: true,
      };
    }
    if (method === 'auth.test') {
      return {
        ok: true,
        team_id: 'T-demo',
        user_id: 'U-scout',
      };
    }
    if (method === 'users.conversations') {
      return {
        channels: [],
        ok: true,
      };
    }
    if (method === 'conversations.list') {
      return {
        channels: [{ id: 'C-product', name: 'product', name_normalized: 'product' }],
        ok: true,
      };
    }
    if (method === 'conversations.info') {
      return {
        channel: { id: 'C-product', is_channel: true, name: 'product', name_normalized: 'product' },
        ok: true,
      };
    }
    if (method === 'conversations.members') {
      return {
        members: ['U123'],
        ok: true,
      };
    }
    if (method !== 'chat.postMessage') throw new Error(`unexpected method ${method}`);
    posts.push(slackPostBody(body) as { channel: string; text: string; thread_ts?: string });
    return {
      ok: true,
      channel: 'C-product',
      ts: '1770000200.000123',
    };
  });
  try {
    await withAnimaHome(stateDir, async () => {
    await writeSlackConfig(stateDir);
      const itemId = await ingestSlackThread(stateDir);
    await slackRuntimeDecision(
      {
        channel: 'C-product',
        channel_type: 'channel',
        text: '<@U-scout> help in channel',
        ts: '1770000100.000001',
        type: 'app_mention',
        user: 'U123',
      },
      { agentId: 'scout', nowMs: Date.now() - 60 * 60 * 1000 },
    );
    const send = await runNode(
      [cliPath, 'message', 'send', '--channel', 'C-product', '--thread-ts', '1770000200.000001'],
      {
        env: { ...process.env, ANIMA_AGENT_ID: 'scout', ANIMA_HOME: stateDir, ANIMA_INBOX_ITEM_ID: itemId, ANIMA_SLACK_API_URL: slackApi.url },
        input: '我倾向*一起带进去*——用 @alice 和 #product，字段 *role*。',
      },
    );
    assert.equal(send.status, 0, send.stderr || send.stdout);

    assert.equal(send.stdout.trim(), 'sent successfully. channel=#product, thread_ts=1770000200.000001, message_ts=1770000200.000123.');
    assert.deepEqual(posts, [
      {
        blocks: JSON.stringify([{ type: 'markdown', text: '我倾向*一起带进去*——用 <@U123> 和 <#C-product>，字段 *role*。' }]),
        channel: 'C-product',
        text: '我倾向*一起带进去*——用 <@U123> 和 <#C-product>，字段 *role*。',
        thread_ts: '1770000200.000001',
      },
    ]);

    const activities = await activitiesForInboxItemWindow('scout', itemId);
    const completed = activities.at(-1);
    assert.equal(completed?.type, 'external.effect.completed');
    assert.equal(completed?.payload?.['effect'], 'slack.message.send');
    assert.equal(completed?.payload?.['tool'], 'anima.message.send');
    assert.equal(completed?.payload?.['status'], 'sent');
    assert.equal(completed?.payload?.['ts'], '1770000200.000123');
    assert.equal(completed?.payload?.['text'], '我倾向*一起带进去*——用 @alice 和 #product，字段 *role*。');
    assert.equal(completed?.payload?.['slackText'], '我倾向*一起带进去*——用 <@U123> 和 <#C-product>，字段 *role*。');
    assert.equal(completed?.payload?.['channelKind'], 'channel');
    assert.equal(completed?.payload?.['channelDisplayName'], '#product');
    assert.equal(completed?.payload?.['threadTs'], '1770000200.000001');
    assert.equal(completed?.payload?.['threadDisplayName'], 'Thread 1770000200.000001 in #product');
    const completedThreadSubscription = completed?.payload?.['threadSubscription'] as Record<string, unknown> | undefined;
    assert.deepEqual(completedThreadSubscription, {
      subscriptionId: 'slack-subscription:scout:C-product:thread:1770000200.000001',
      kind: 'thread',
      threadTs: '1770000200.000001',
    });
    const renewedState = await loadState();
    assert.equal(Object.values(renewedState.subscriptions).some((subscription) => subscription.kind === 'channel'), false);
    const sentThreadSubscription = Object.values(renewedState.subscriptions).find(
      (subscription) => subscription.kind === 'thread' && subscription.threadTs === '1770000200.000001',
    );
    assert.ok(sentThreadSubscription);

    const methodsBeforeList = slackMethods.length;
    const list = await runNode([cliPath, 'subscription', 'list'], {
      env: { ...process.env, ANIMA_AGENT_ID: 'scout', ANIMA_HOME: stateDir, ANIMA_SLACK_API_URL: slackApi.url },
    });
    assert.equal(list.status, 0, list.stderr || list.stdout);
    assert.match(list.stdout, /^Channels \(0\)\n  - none/m);
    assert.ok(slackMethods.slice(methodsBeforeList).includes('users.conversations'));

    const mute = await runNode([cliPath, 'subscription', 'mute', '--channel', 'C-product', '--thread-ts', '1770000200.000001'], {
      env: { ...process.env, ANIMA_AGENT_ID: 'scout', ANIMA_HOME: stateDir, ANIMA_INBOX_ITEM_ID: itemId, ANIMA_SLACK_API_URL: slackApi.url },
    });
    assert.equal(mute.status, 0, mute.stderr || mute.stdout);
    assert.equal(mute.stdout.trim(), "muted successfully. channel=C-product, thread_ts=1770000200.000001. Note: A direct mention still wakes you here. If you post here later, people's replies wake you again; other agents' replies still need a mention. To undo, run anima subscription unmute with the same options.");
    const mutedState = await loadState();
    assert.ok(Object.values(mutedState.subscriptions).some(
      (subscription) => subscription.kind === 'thread' && subscription.threadTs === '1770000200.000001' && subscription.mutedAt,
    ));

    const unmute = await runNode([cliPath, 'subscription', 'unmute', '--channel', 'C-product', '--thread-ts', '1770000200.000001'], {
      env: { ...process.env, ANIMA_AGENT_ID: 'scout', ANIMA_HOME: stateDir, ANIMA_INBOX_ITEM_ID: itemId, ANIMA_SLACK_API_URL: slackApi.url },
    });
    assert.equal(unmute.status, 0, unmute.stderr || unmute.stdout);
    assert.equal(unmute.stdout.trim(), 'unmuted successfully. channel=C-product, thread_ts=1770000200.000001.');
    const unmutedState = await loadState();
    assert.ok(Object.values(unmutedState.subscriptions).some(
      (subscription) => subscription.kind === 'thread'
        && subscription.threadTs === '1770000200.000001'
        && !subscription.mutedAt,
    ));
    });
  } finally {
    await slackApi.close();
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('subscription mute accepts Feishu --chat-id without Slack resolution', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-cli-feishu-subscription-mute-test-'));
  try {
    await withAnimaHome(stateDir, async () => {
      await writeSlackConfig(stateDir);
      const mute = await runNode([cliPath, 'subscription', 'mute', '--chat-id', 'oc_feishu_group'], {
        env: { ...process.env, ANIMA_AGENT_ID: 'scout', ANIMA_HOME: stateDir },
      });

      assert.equal(mute.status, 0, mute.stderr || mute.stdout);
      assert.equal(mute.stdout.trim(), 'muted successfully. feishu chat_id=oc_feishu_group. Note: A direct mention still wakes you here. To undo, run anima subscription unmute with the same options.');
      const state = await loadState();
      assert.ok(Object.values(state.subscriptions).some(
        (subscription) => subscription.kind === 'channel'
          && subscription.channelId === 'oc_feishu_group'
          && subscription.mutedAt,
      ));

      const unmute = await runNode([cliPath, 'subscription', 'unmute', '--chat-id', 'oc_feishu_group'], {
        env: { ...process.env, ANIMA_AGENT_ID: 'scout', ANIMA_HOME: stateDir },
      });
      assert.equal(unmute.status, 0, unmute.stderr || unmute.stdout);
      assert.equal(unmute.stdout.trim(), 'unmuted successfully. feishu chat_id=oc_feishu_group.');
      const unmuted = await loadState();
      assert.ok(Object.values(unmuted.subscriptions).some(
        (subscription) => subscription.kind === 'channel'
          && subscription.channelId === 'oc_feishu_group'
          && !subscription.mutedAt,
      ));
    });
  } finally {
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('message send resolves the active runtime item without ANIMA_INBOX_ITEM_ID env', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-cli-message-active-item-test-'));
  const posts: Array<{ channel: string; text: string; thread_ts?: string }> = [];
  const slackApi = await startSlackApiMock((method, body) => {
    if (method === 'conversations.info') {
      return {
        channel: { id: 'C-product', is_channel: true, name: 'product', name_normalized: 'product' },
        ok: true,
      };
    }
    if (method !== 'chat.postMessage') throw new Error(`unexpected method ${method}`);
    posts.push(slackPostBody(body) as { channel: string; text: string; thread_ts?: string });
    return {
      ok: true,
      channel: 'C-product',
      ts: '1770000300.000123',
    };
  });
  try {
    await withAnimaHome(stateDir, async () => {
      await writeSlackConfig(stateDir);
      const itemId = await ingestSlackThread(stateDir);
      const workerId = 'worker-active-item-test';
      const queue = new WakeQueueService('scout');
      const taken = await queue.takeNextRunnable({ isWorkerAlive: () => true, workerId });
      assert.equal(taken?.id, itemId);
      await setActiveRuntimeItem({ agentId: 'scout', itemId, workerId });

      const send = await runNode([cliPath, 'message', 'send', '--channel', 'C-product'], {
        env: { ...process.env, ANIMA_AGENT_ID: 'scout', ANIMA_HOME: stateDir, ANIMA_INBOX_ITEM_ID: '', ANIMA_SLACK_API_URL: slackApi.url },
        input: 'Top-level via active item.',
      });
      assert.equal(send.status, 0, send.stderr || send.stdout);
      assert.deepEqual(posts, [{
        blocks: JSON.stringify([{ type: 'markdown', text: 'Top-level via active item.' }]),
        channel: 'C-product',
        text: 'Top-level via active item.',
      }]);

      const state = await loadState();
      const activities = await activitiesForInboxItemWindow('scout', itemId);
      const completed = activities.at(-1);
      assert.equal(completed?.type, 'external.effect.completed');
      assert.equal(completed?.payload?.['effect'], 'slack.message.send');
      assert.equal(completed?.payload?.['tool'], 'anima.message.send');
      assert.equal(completed?.payload?.['ts'], '1770000300.000123');
      const threadSubscription = completed?.payload?.['threadSubscription'] as Record<string, unknown> | undefined;
      assert.equal(threadSubscription?.['subscriptionId'], 'slack-subscription:scout:C-product:thread:1770000300.000123');
      assert.equal(threadSubscription?.['threadTs'], '1770000300.000123');
      assert.equal(completed?.payload?.['renewedSubscription'], undefined);
      assert.equal(Object.values(state.subscriptions).some((subscription) => subscription.kind === 'channel'), false);
      assert.ok(Object.values(state.subscriptions).some(
        (subscription) => subscription.kind === 'thread' && subscription.threadTs === '1770000300.000123',
      ));
    });
  } finally {
    await slackApi.close();
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('message send follows a new channel thread using an active channel subscription', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-cli-message-channel-follow-test-'));
  const posts: Array<{ channel: string; text: string; thread_ts?: string }> = [];
  const slackApi = await startSlackApiMock((method, body) => {
    if (method === 'conversations.info') {
      return {
        channel: { id: 'C-product', is_channel: true, name: 'product', name_normalized: 'product' },
        ok: true,
      };
    }
    if (method !== 'chat.postMessage') throw new Error(`unexpected method ${method}`);
    posts.push(slackPostBody(body) as { channel: string; text: string; thread_ts?: string });
    return {
      ok: true,
      channel: 'C-product',
      ts: '1770000300.000124',
    };
  });
  try {
    await withAnimaHome(stateDir, async () => {
      await writeSlackConfig(stateDir);
      await slackRuntimeDecision(
        {
          channel: 'C-product',
          channel_type: 'channel',
          text: '<@U-scout> keep an eye here',
          ts: '1770000200.000001',
          type: 'app_mention',
          user: 'U123',
        },
        { agentId: 'scout', nowMs: Date.now() - 60 * 60 * 1000 },
      );

      const send = await runNode([cliPath, 'message', 'send', '--channel', 'C-product'], {
        env: { ...process.env, ANIMA_AGENT_ID: 'scout', ANIMA_HOME: stateDir, ANIMA_INBOX_ITEM_ID: '', ANIMA_SLACK_API_URL: slackApi.url },
        input: 'Top-level from channel context.',
      });
      assert.equal(send.status, 0, send.stderr || send.stdout);
      assert.deepEqual(posts, [{
        blocks: JSON.stringify([{ type: 'markdown', text: 'Top-level from channel context.' }]),
        channel: 'C-product',
        text: 'Top-level from channel context.',
      }]);

      const state = await loadState();
      const completed = allActivities(state).find((activity) => activity.payload?.['ts'] === '1770000300.000124');
      assert.equal(completed?.type, 'external.effect.completed');
      const threadSubscription = completed?.payload?.['threadSubscription'] as Record<string, unknown> | undefined;
      assert.equal(threadSubscription?.['subscriptionId'], 'slack-subscription:scout:C-product:thread:1770000300.000124');
      assert.equal(threadSubscription?.['threadTs'], '1770000300.000124');
      assert.ok(Object.values(state.subscriptions).some(
        (subscription) => subscription.kind === 'thread' && subscription.threadTs === '1770000300.000124',
      ));
    });
  } finally {
    await slackApi.close();
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('message send records explicit env item after wake queue settlement for audit', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-cli-message-settled-item-test-'));
  const posts: Array<{ channel: string; text: string; thread_ts?: string }> = [];
  const slackApi = await startSlackApiMock((method, body) => {
    if (method === 'conversations.info') {
      return {
        channel: { id: 'C-product', is_channel: true, name: 'product', name_normalized: 'product' },
        ok: true,
      };
    }
    if (method !== 'chat.postMessage') throw new Error(`unexpected method ${method}`);
    posts.push(slackPostBody(body) as { channel: string; text: string; thread_ts?: string });
    return {
      ok: true,
      channel: 'C-product',
      ts: '1770000300.000125',
    };
  });
  try {
    await withAnimaHome(stateDir, async () => {
      await writeSlackConfig(stateDir);
      const itemId = await ingestSlackThread(stateDir);
      const workerId = 'worker-settled-item-test';
      const queue = new WakeQueueService('scout');
      const taken = await queue.takeNextRunnable({ isWorkerAlive: () => true, workerId });
      assert.equal(taken?.id, itemId);
      await setActiveRuntimeItem({ agentId: 'scout', itemId, workerId });
      await queue.complete(itemId);
      await clearActiveRuntimeItem({ agentId: 'scout', itemId, workerId });

      const send = await runNode([cliPath, 'message', 'send', '--channel', 'C-product'], {
        env: { ...process.env, ANIMA_AGENT_ID: 'scout', ANIMA_HOME: stateDir, ANIMA_INBOX_ITEM_ID: itemId, ANIMA_SLACK_API_URL: slackApi.url },
        input: 'Via settled item audit tag.',
      });
      assert.equal(send.status, 0, send.stderr || send.stdout);
      assert.deepEqual(posts, [{
        blocks: JSON.stringify([{ type: 'markdown', text: 'Via settled item audit tag.' }]),
        channel: 'C-product',
        text: 'Via settled item audit tag.',
      }]);

      const completed = (await activitiesForInboxItemWindow('scout', itemId)).find(
        (activity) => activity.payload?.['ts'] === '1770000300.000125',
      );
      assert.equal(completed?.type, 'external.effect.completed');
      assert.equal(completed?.payload?.['effect'], 'slack.message.send');
      assert.equal(completed?.payload?.['tool'], 'anima.message.send');
      assert.equal(completed?.payload?.['itemId'], itemId);
      assert.equal(completed?.payload?.['ts'], '1770000300.000125');
    });
  } finally {
    await slackApi.close();
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('message send records audit without an active runtime item', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-cli-message-no-active-item-test-'));
  let postCount = 0;
  const slackApi = await startSlackApiMock((method) => {
    if (method === 'conversations.info') {
      return {
        channel: { id: 'C-product', is_channel: true, name: 'product', name_normalized: 'product' },
        ok: true,
      };
    }
    if (method === 'chat.postMessage') {
      postCount += 1;
      return { ok: true, channel: 'C-product', ts: '1770000300.000124' };
    }
    throw new Error(`unexpected method ${method}`);
  });
  try {
    await withAnimaHome(stateDir, async () => {
      await writeSlackConfig(stateDir, { teamId: 'T-config' });
      const send = await runNode([cliPath, 'message', 'send', '--channel', 'C-product'], {
        env: { ...process.env, ANIMA_AGENT_ID: 'scout', ANIMA_HOME: stateDir, ANIMA_INBOX_ITEM_ID: '', ANIMA_SLACK_API_URL: slackApi.url },
        input: 'Posts without a item.',
      });
      assert.equal(send.status, 0, send.stderr || send.stdout);
      assert.equal(postCount, 1);
      const completed = allActivities(await loadState()).at(-1);
      assert.equal(completed?.type, 'external.effect.completed');
      assert.equal(completed?.payload?.['effect'], 'slack.message.send');
      const threadSubscription = completed?.payload?.['threadSubscription'] as Record<string, unknown> | undefined;
      assert.equal(threadSubscription?.['subscriptionId'], 'slack-subscription:scout:C-product:thread:1770000300.000124');
      assert.equal(Object.hasOwn(completed ?? {}, 'itemId'), false);
    });
  } finally {
    await slackApi.close();
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('message send output describes DM targets', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-cli-message-dm-output-test-'));
  const posts: Array<{ channel: string; text: string; thread_ts?: string }> = [];
  const slackApi = await startSlackApiMock((method, body) => {
    if (method === 'conversations.info') {
      return { channel: { id: 'D-alice', is_im: true, user: 'U-alice' }, ok: true };
    }
    if (method === 'users.info') {
      return {
        ok: true,
        user: {
          id: 'U-alice',
          name: 'alice',
          profile: { display_name: 'Alice Cooper' },
        },
      };
    }
    if (method !== 'chat.postMessage') throw new Error(`unexpected method ${method}`);
    posts.push(slackPostBody(body) as { channel: string; text: string; thread_ts?: string });
    return {
      ok: true,
      channel: 'D-alice',
      ts: '1770000200.000125',
    };
  });
  try {
    await withAnimaHome(stateDir, async () => {
    await writeSlackConfig(stateDir);
      const itemId = await ingestSlackThread(stateDir);

    const send = await runNode([cliPath, 'message', 'send', '--channel', 'D-alice'], {
      env: { ...process.env, ANIMA_AGENT_ID: 'scout', ANIMA_HOME: stateDir, ANIMA_INBOX_ITEM_ID: itemId, ANIMA_SLACK_API_URL: slackApi.url },
      input: 'DM hello.',
    });
    assert.equal(send.status, 0, send.stderr || send.stdout);

    assert.equal(send.stdout.trim(), 'sent successfully. dm=@alice, message_ts=1770000200.000125.');
    assert.deepEqual(posts, [{
      blocks: JSON.stringify([{ type: 'markdown', text: 'DM hello.' }]),
      channel: 'D-alice',
      text: 'DM hello.',
    }]);

    const completed = (await activitiesForInboxItemWindow('scout', itemId)).at(-1);
    assert.equal(completed?.payload?.['channelKind'], 'dm');
    assert.equal(completed?.payload?.['channelDisplayName'], 'DM with @alice');
    assert.equal(completed?.payload?.['dmHandle'], 'alice');
    assert.equal(completed?.payload?.['dmUserId'], 'U-alice');
    assert.equal(
      completed?.payload?.['permalink'],
      'https://slack.com/app_redirect?channel=D-alice&message_ts=1770000200.000125',
    );
    // A DM always reaches the agent, so a DM sent by channel id follows nothing.
    assert.equal(completed?.payload?.['threadSubscription'], undefined);
    const state = await loadState();
    assert.equal(Object.values(state.subscriptions).some((subscription) => subscription.channelId === 'D-alice'), false);
    });
  } finally {
    await slackApi.close();
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('inbox and outbox commands show recent received and sent history', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-cli-inbox-outbox-test-'));
  try {
    await withAnimaHome(stateDir, async () => {
      await writeSlackConfig(stateDir);
      await ingestEvent(
        makeSlackEvent({
          actor: { displayName: 'Alice Cooper', handle: 'alice' },
          channelId: 'C-product',
          channelName: 'product',
          eventId: 'evt_history_one',
          teamId: 'T-demo',
          text: 'Can you summarize the launch thread?',
          timestamp: '2026-05-11T00:00:00.000Z',
          threadTs: '1770000200.000001',
          ts: '1770000200.000002',
          userId: 'U-alice',
        }),
        { agentId: 'scout', stateDir },
      );
      await ingestEvent(
        makeSlackEvent({
          actor: { handle: 'bob' },
          channelId: 'C-product',
          channelName: 'product',
          eventId: 'evt_history_two',
          teamId: 'T-demo',
          text: 'Second message for pagination.',
          timestamp: '2026-05-11T00:05:00.000Z',
          ts: '1770000205.000001',
          userId: 'U-bob',
        }),
        { agentId: 'scout', stateDir },
      );
      // Seed the outbound the way the live writer does: the tool run records
      // the activity AND projects it into the message ledger (the legacy
      // read-time backfill that used to cover activity-only seeding is gone).
      const outboundActivity = await activityServiceForAgent('scout').record({
        createdAt: '2026-05-11T00:06:00.000Z',
        payload: {
          channel: 'D-alice',
          channelDisplayName: 'DM with @alice',
          channelKind: 'dm',
          dmHandle: 'alice',
          dmUserId: 'U-alice',
          effect: 'slack.message.send',
          permalink: 'https://anima.slack.com/archives/D-alice/p1770000206000001',
          status: 'completed',
          text: 'Sent the summary.',
          tool: 'anima.message.send',
          ts: '1770000206.000001',
        },
        type: 'external.effect.completed',
      });
      await messageServiceForAgent('scout').recordOutboxActivity(outboundActivity);
    });

    const env = { ...process.env, ANIMA_AGENT_ID: 'scout', ANIMA_HOME: stateDir };
    const inbox = await runNode([cliPath, 'inbox', '--limit', '1'], { env });
    assert.equal(inbox.status, 0, inbox.stderr || inbox.stdout);
    assert.match(inbox.stdout, /^Inbox \(1 entry, newest first\)/);
    assert.match(inbox.stdout, /\[time=2026-05-11T00:05:00\.000Z channel=#product channel_id=C-product message_ts=1770000205\.000001\] @bob: Second message for pagination\./);
    assert.match(inbox.stdout, /\[page has_more=true next_cursor=c1\.[A-Za-z0-9_-]+\]/);
    const cursor = inbox.stdout.match(/next_cursor=(c1\.[A-Za-z0-9_-]+)/)![1]!;

    const secondPage = await runNode([cliPath, 'inbox', '--before', cursor], { env });
    assert.equal(secondPage.status, 0, secondPage.stderr || secondPage.stdout);
    assert.match(secondPage.stdout, /\[time=2026-05-11T00:00:00\.000Z channel=#product channel_id=C-product thread_ts=1770000200\.000001 message_ts=1770000200\.000002\] Alice Cooper \(@alice\): Can you summarize the launch thread\?/);

    const outbox = await runNode([cliPath, 'outbox'], { env });
    assert.equal(outbox.status, 0, outbox.stderr || outbox.stdout);
    assert.match(outbox.stdout, /^Outbox \(1 entry, newest first\)/);
    assert.match(outbox.stdout, /\[time=2026-05-11T00:06:00\.000Z channel=@alice channel_id=D-alice message_ts=1770000206\.000001\] sent: Sent the summary\./);

    const history = await runNode([cliPath, 'history'], { env });
    assert.equal(history.status, 0, history.stderr || history.stdout);
    assert.match(history.stdout, /^History \(3 entries, newest last\)/);
    assert.match(history.stdout, /\[time=2026-05-11T00:00:00\.000Z direction=in channel=#product channel_id=C-product thread_ts=1770000200\.000001 message_ts=1770000200\.000002\] IN Alice Cooper \(@alice\): Can you summarize the launch thread\?/);
    assert.match(history.stdout, /\[time=2026-05-11T00:05:00\.000Z direction=in channel=#product channel_id=C-product message_ts=1770000205\.000001\] IN @bob: Second message for pagination\./);
    assert.match(history.stdout, /\[time=2026-05-11T00:06:00\.000Z direction=out channel=@alice channel_id=D-alice message_ts=1770000206\.000001\] OUT sent: Sent the summary\./);
    assert.ok(
      history.stdout.indexOf('Can you summarize the launch thread?') <
        history.stdout.indexOf('Second message for pagination.'),
      'history should read oldest to newest inside the recent page',
    );
    assert.ok(
      history.stdout.indexOf('Second message for pagination.') <
        history.stdout.indexOf('Sent the summary.'),
      'history should place the latest output last',
    );

    const productHistory = await runNode([cliPath, 'history', '--channel', '#product'], { env });
    assert.equal(productHistory.status, 0, productHistory.stderr || productHistory.stdout);
    assert.match(productHistory.stdout, /^History \(2 entries, newest last\)/);
    assert.match(productHistory.stdout, /Can you summarize the launch thread\?/);
    assert.match(productHistory.stdout, /Second message for pagination\./);
    assert.doesNotMatch(productHistory.stdout, /Sent the summary\./);

    const search = await runNode([cliPath, 'message', 'search', 'launch', 'thread'], { env });
    assert.equal(search.status, 0, search.stderr || search.stdout);
    assert.match(search.stdout, /^Message search \(1 match, newest first\)/);
    assert.match(search.stdout, /\[time=2026-05-11T00:00:00\.000Z direction=in channel=#product channel_id=C-product thread_ts=1770000200\.000001 message_ts=1770000200\.000002\] Alice Cooper \(@alice\): Can you summarize the launch thread\?/);
    assert.doesNotMatch(search.stdout, /Second message for pagination/);

    const dmSearch = await runNode([cliPath, 'message', 'search', 'summary', '--channel', '@alice'], { env });
    assert.equal(dmSearch.status, 0, dmSearch.stderr || dmSearch.stdout);
    assert.match(dmSearch.stdout, /^Message search \(1 match, newest first\)/);
    assert.match(dmSearch.stdout, /\[time=2026-05-11T00:06:00\.000Z direction=out channel=@alice channel_id=D-alice message_ts=1770000206\.000001\] sent: Sent the summary\./);
  } finally {
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('local history commands scope threads before limiting and include the root', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-cli-thread-history-'));
  try {
    await withAnimaHome(stateDir, async () => {
      await writeSlackConfig(stateDir);
      const rows: AgentMessageRecord[] = [
        { messageId: 'root', messageTs: '1770000200.000001', direction: 'in', text: 'launch root' },
        { messageId: 'reply-in', threadTs: '1770000200.000001', direction: 'in', text: 'launch inbound' },
        { messageId: 'reply-out', threadTs: '1770000200.000001', direction: 'out', text: 'launch outbound' },
        { messageId: 'other-thread', threadTs: '1770000300.000001', direction: 'in', text: 'launch unrelated' },
        { messageId: 'other-channel', channelId: 'C-other', threadTs: '1770000200.000001', direction: 'in', text: 'launch elsewhere' },
        { messageId: 'other-root', messageTs: '1770000400.000001', direction: 'in', text: 'launch top level' },
      ].map((row, i) => ({
        channelId: 'C-product', channelKind: 'channel', channelName: 'product',
        kind: 'message', source: { id: `fixture-${i}`, kind: 'inbox' },
        timestamp: `2026-05-11T00:0${i}:00.000Z`, ...row,
      } as AgentMessageRecord));
      await new MessageStore('scout').appendManyIfAbsent(rows);
    });
    const env = { ...process.env, ANIMA_AGENT_ID: 'scout', ANIMA_HOME: stateDir };
    const scope = ['--channel', 'C-product', '--thread-ts', '1770000200.000001'];
    const history = await runNode([cliPath, 'history', ...scope], { env });
    assert.equal(history.status, 0, history.stderr);
    assert.match(history.stdout, /launch root/);
    assert.match(history.stdout, /launch inbound/);
    assert.match(history.stdout, /launch outbound/);
    assert.doesNotMatch(history.stdout, /launch unrelated|launch elsewhere|launch top level/);
    const inbox = await runNode([cliPath, 'inbox', ...scope, '--limit', '1'], { env });
    assert.equal(inbox.status, 0, inbox.stderr);
    assert.match(inbox.stdout, /launch inbound/);
    assert.doesNotMatch(inbox.stdout, /launch root|launch outbound|launch unrelated/);
    assert.match(inbox.stdout, /has_more=true next_cursor=c1\.[A-Za-z0-9_-]+/);
    const next = await runNode([cliPath, 'inbox', ...scope, '--limit', '1', '--before', '2026-05-11T00:01:00.000Z'], { env });
    assert.equal(next.status, 0, next.stderr);
    assert.match(next.stdout, /launch root/);
    assert.match(next.stdout, /has_more=false/);
    const outbox = await runNode([cliPath, 'outbox', ...scope], { env });
    assert.equal(outbox.status, 0, outbox.stderr);
    assert.match(outbox.stdout, /launch outbound/);
    assert.doesNotMatch(outbox.stdout, /launch inbound|launch root/);
    const search = await runNode([cliPath, 'message', 'search', 'launch', ...scope, '--since', '2026-05-11T00:01:00Z'], { env });
    assert.equal(search.status, 0, search.stderr);
    assert.match(search.stdout, /launch inbound/);
    assert.match(search.stdout, /launch outbound/);
    assert.doesNotMatch(search.stdout, /launch root|launch unrelated|launch elsewhere/);
    for (const command of [['history'], ['inbox'], ['outbox'], ['message', 'search', 'launch']]) {
      const missing = await runNode([cliPath, ...command, '--thread-ts', '1770000200.000001'], { env });
      assert.notEqual(missing.status, 0);
      assert.match(missing.stderr, /input\.missing_channel/);
      assert.match(missing.stderr, /Pass --channel together with --thread-ts/);
    }
  } finally {
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('history orders the selected page by event time when arrivals are late', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-cli-history-late-arrival-'));
  try {
    await withAnimaHome(stateDir, async () => {
      await writeSlackConfig(stateDir);
      await new MessageStore('scout').appendManyIfAbsent([
        ['newer first arrival', '2026-05-11T00:05:00.000Z'],
        ['older late arrival', '2026-05-11T00:01:00.000Z'],
        ['same-time later arrival', '2026-05-11T00:05:00.000Z'],
      ].map(([text, timestamp], i) => ({
        direction: 'in', kind: 'message', messageId: `late-${i}`,
        source: { id: `late-${i}`, kind: 'inbox' }, text: text!, timestamp: timestamp!,
      })));
    });
    const env = { ...process.env, ANIMA_AGENT_ID: 'scout', ANIMA_HOME: stateDir };
    const history = await runNode([cliPath, 'history'], { env });
    assert.equal(history.status, 0, history.stderr);
    assert.deepEqual(history.stdout.split('\n').filter((line) => line.startsWith('[time=')).map((line) => line.split('Unknown: ')[1]), [
      'older late arrival', 'newer first arrival', 'same-time later arrival',
    ]);
  } finally {
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('history, inbox, outbox and search leave out posts the runtime made itself', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-cli-history-runtime-posts-'));
  try {
    await withAnimaHome(stateDir, async () => {
      await writeSlackConfig(stateDir);
      const linear = { platform: 'linear', channelId: 'issue-uuid', threadTs: 'session-1', issueKey: 'SYN-7' };
      await new MessageStore('scout').appendManyIfAbsent([
        { ...linear, direction: 'in', kind: 'message', linearKind: 'delegation', messageId: 'rt-1', source: { id: 'rt-1', kind: 'inbox' },
          text: 'status delegated request', timestamp: '2026-05-11T00:01:00.000Z' },
        { ...linear, direction: 'out', kind: 'message', linearKind: 'thought', postedBy: 'runtime', messageId: 'rt-2', source: { id: 'rt-2', kind: 'activity' },
          text: 'status from the runtime', timestamp: '2026-05-11T00:02:00.000Z' },
        { ...linear, direction: 'out', kind: 'message', linearKind: 'response', messageId: 'rt-3', source: { id: 'rt-3', kind: 'activity' },
          text: 'status from the agent', timestamp: '2026-05-11T00:03:00.000Z' },
        { ...linear, direction: 'out', kind: 'message', linearKind: 'thought', postedBy: 'runtime', messageId: 'rt-4', source: { id: 'rt-4', kind: 'activity' },
          text: 'status from the runtime again', timestamp: '2026-05-11T00:04:00.000Z' },
      ]);
    });
    const env = { ...process.env, ANIMA_AGENT_ID: 'scout', ANIMA_HOME: stateDir };
    for (const command of [['history'], ['outbox'], ['message', 'search', 'status']]) {
      const result = await runNode([cliPath, ...command], { env });
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /status from the agent/);
      assert.doesNotMatch(result.stdout, /from the runtime/);
    }
    const inbox = await runNode([cliPath, 'inbox'], { env });
    assert.equal(inbox.status, 0, inbox.stderr);
    assert.match(inbox.stdout, /status delegated request/);
    // A page boundary skips the runtime's rows: one entry per page, two pages, nothing lost.
    const first = await runNode([cliPath, 'history', '--limit', '1'], { env });
    assert.equal(first.status, 0, first.stderr);
    assert.match(first.stdout, /status from the agent/);
    const cursor = /next_cursor=([^\]\s]+)/.exec(first.stdout)?.[1];
    assert.ok(cursor, first.stdout);
    const second = await runNode([cliPath, 'history', '--limit', '1', '--before', cursor], { env });
    assert.equal(second.status, 0, second.stderr);
    assert.match(second.stdout, /status delegated request/);
    assert.match(second.stdout, /has_more=false/);
  } finally {
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('message search help states agent-visible history boundary', async () => {
  const help = await runNode([cliPath, 'message', 'search', '--help']);
  assert.equal(help.status, 0, help.stderr || help.stdout);
  assert.match(help.stdout, /Search this agent-visible message history, not workspace search\./);
});

test('inbox command defaults to twenty entries', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-cli-inbox-default-limit-test-'));
  try {
    await withAnimaHome(stateDir, async () => {
      await writeSlackConfig(stateDir);
      for (let i = 0; i < 21; i += 1) {
        const suffix = String(i).padStart(2, '0');
        await ingestEvent(
          makeSlackEvent({
            actor: { handle: `user${suffix}` },
            channelId: 'C-product',
            channelName: 'product',
            eventId: `evt_history_limit_${suffix}`,
            teamId: 'T-demo',
            text: `Message ${suffix}`,
            timestamp: `2026-05-11T00:${suffix}:00.000Z`,
            ts: `17700003${suffix}.000001`,
            userId: `U-${suffix}`,
          }),
          { agentId: 'scout', stateDir },
        );
      }
    });

    const inbox = await runNode([cliPath, 'inbox'], {
      env: { ...process.env, ANIMA_AGENT_ID: 'scout', ANIMA_HOME: stateDir },
    });
    assert.equal(inbox.status, 0, inbox.stderr || inbox.stdout);
    assert.match(inbox.stdout, /^Inbox \(20 entries, newest first\)/);
    assert.equal(inbox.stdout.split('\n').filter((line) => line.startsWith('[time=')).length, 20);
    assert.match(inbox.stdout, /\[time=2026-05-11T00:20:00\.000Z channel=#product channel_id=C-product message_ts=1770000320\.000001\] @user20: Message 20/);
    assert.doesNotMatch(inbox.stdout, /Message 00/);
    assert.match(inbox.stdout, /\[page has_more=true next_cursor=c1\.[A-Za-z0-9_-]+\]/);
  } finally {
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('message send normalizes raw Slack user ids outside code spans', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-cli-message-raw-user-id-test-'));
  const posts: Array<{ blocks?: string; channel: string; text: string }> = [];
  const slackApi = await startSlackApiMock((method, body) => {
    if (method === 'conversations.info') {
      return {
        channel: { id: 'C-product', is_channel: true, name: 'product', name_normalized: 'product' },
        ok: true,
      };
    }
    if (method === 'conversations.members') {
      return {
        members: ['U123'],
        ok: true,
      };
    }
    if (method !== 'chat.postMessage') throw new Error(`unexpected method ${method}`);
    posts.push(slackPostBody(body) as { blocks?: string; channel: string; text: string });
    return {
      ok: true,
      channel: 'C-product',
      ts: '1770000200.000126',
    };
  });
  try {
    await withAnimaHome(stateDir, async () => {
      await writeSlackConfig(stateDir);
      const itemId = await ingestSlackThread(stateDir);

      const send = await runNode([cliPath, 'message', 'send', '--channel', 'C-product'], {
        env: { ...process.env, ANIMA_AGENT_ID: 'scout', ANIMA_HOME: stateDir, ANIMA_INBOX_ITEM_ID: itemId, ANIMA_SLACK_API_URL: slackApi.url },
        input: 'cc @U123 and `@U456`.',
      });
      assert.equal(send.status, 0, send.stderr || send.stdout);
      assert.equal(send.stdout.trim(), 'sent successfully. channel=#product, message_ts=1770000200.000126.');
      assert.deepEqual(posts, [{
        blocks: JSON.stringify([{ type: 'markdown', text: 'cc <@U123> and `@U456`.' }]),
        channel: 'C-product',
        text: 'cc <@U123> and `@U456`.',
      }]);

      const completed = (await activitiesForInboxItemWindow('scout', itemId)).at(-1);
      assert.equal(completed?.payload?.['slackText'], 'cc <@U123> and `@U456`.');
      assert.deepEqual(completed?.payload?.['resolvedMentions'], [{ id: 'U123', label: '@U123', type: 'user' }]);
    });
  } finally {
    await slackApi.close();
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('message send warns for unresolved and out-of-channel mentions', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-cli-message-mention-warning-test-'));
  const posts: Array<{ channel: string; text: string }> = [];
  const slackApi = await startSlackApiMock((method, body) => {
    if (method === 'users.list') {
      return {
        members: [{ id: 'U123', name: 'alice' }],
        ok: true,
      };
    }
    if (method === 'conversations.info') {
      return {
        channel: { id: 'C-product', is_channel: true, name: 'product', name_normalized: 'product' },
        ok: true,
      };
    }
    if (method === 'conversations.members') {
      return {
        members: [],
        ok: true,
      };
    }
    if (method !== 'chat.postMessage') throw new Error(`unexpected method ${method}`);
    posts.push(slackPostBody(body) as { channel: string; text: string });
    return {
      ok: true,
      channel: 'C-product',
      ts: '1770000200.000129',
    };
  });
  try {
    await withAnimaHome(stateDir, async () => {
      await writeSlackConfig(stateDir);
      const itemId = await ingestSlackThread(stateDir);

      const send = await runNode([cliPath, 'message', 'send', '--channel', 'C-product'], {
        env: { ...process.env, ANIMA_AGENT_ID: 'scout', ANIMA_HOME: stateDir, ANIMA_INBOX_ITEM_ID: itemId, ANIMA_SLACK_API_URL: slackApi.url },
        input: 'Heads up @alice and @missing.',
      });
      assert.equal(send.status, 0, send.stderr || send.stdout);
      assert.equal(
        send.stdout.trim(),
        'sent successfully. channel=#product, message_ts=1770000200.000129. Note: @missing was sent as plain text because it did not match a Slack user. @alice may not be in #product.',
      );
      assert.deepEqual(posts, [{
        blocks: JSON.stringify([{ type: 'markdown', text: 'Heads up <@U123> and @missing.' }]),
        channel: 'C-product',
        text: 'Heads up <@U123> and @missing.',
      }]);

      const completed = (await activitiesForInboxItemWindow('scout', itemId)).at(-1);
      assert.deepEqual(completed?.payload?.['warnings'], [
        '@missing was sent as plain text because it did not match a Slack user.',
        '@alice may not be in #product.',
      ]);
    });
  } finally {
    await slackApi.close();
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('message send prefers the target-channel member for duplicate readable handles', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-cli-message-target-member-mention-test-'));
  const posts: Array<{ channel: string; text: string }> = [];
  const slackApi = await startSlackApiMock((method, body) => {
    if (method === 'users.list') {
      return {
        members: [
          {
            id: 'U0B68F373GU',
            is_bot: true,
            is_stranger: false,
            name: 'felix',
            team_id: 'T-demo',
          },
          {
            id: 'U066WMQUL01',
            is_stranger: true,
            name: 'felix',
            profile: { display_name: 'Felix' },
            team_id: 'T-external',
          },
        ],
        ok: true,
      };
    }
    if (method === 'conversations.info') {
      return {
        channel: { id: 'C-product', is_channel: true, name: 'product', name_normalized: 'product' },
        ok: true,
      };
    }
    if (method === 'conversations.members') {
      return {
        members: ['U0B68F373GU'],
        ok: true,
      };
    }
    if (method !== 'chat.postMessage') throw new Error(`unexpected method ${method}`);
    posts.push(slackPostBody(body) as { channel: string; text: string });
    return {
      ok: true,
      channel: 'C-product',
      ts: '1770000200.000130',
    };
  });
  try {
    await withAnimaHome(stateDir, async () => {
      await writeSlackConfig(stateDir);
      const itemId = await ingestSlackThread(stateDir);

      const send = await runNode([cliPath, 'message', 'send', '--channel', 'C-product'], {
        env: { ...process.env, ANIMA_AGENT_ID: 'scout', ANIMA_HOME: stateDir, ANIMA_INBOX_ITEM_ID: itemId, ANIMA_SLACK_API_URL: slackApi.url },
        input: 'Can @felix take a look?',
      });
      assert.equal(send.status, 0, send.stderr || send.stdout);
      assert.equal(send.stdout.trim(), 'sent successfully. channel=#product, message_ts=1770000200.000130.');
      assert.deepEqual(posts, [{
        blocks: JSON.stringify([{ type: 'markdown', text: 'Can <@U0B68F373GU> take a look?' }]),
        channel: 'C-product',
        text: 'Can <@U0B68F373GU> take a look?',
      }]);

      const completed = (await activitiesForInboxItemWindow('scout', itemId)).at(-1);
      assert.equal(completed?.payload?.['slackText'], 'Can <@U0B68F373GU> take a look?');
      assert.deepEqual(completed?.payload?.['resolvedMentions'], [
        { id: 'U0B68F373GU', label: '@felix', type: 'user' },
      ]);
      assert.equal(completed?.payload?.['unresolvedMentions'], undefined);
      assert.equal(completed?.payload?.['warnings'], undefined);
    });
  } finally {
    await slackApi.close();
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('message send treats literal mention placeholders as text', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-cli-message-literal-mention-test-'));
  const posts: Array<{ channel: string; text: string }> = [];
  const slackApi = await startSlackApiMock((method, body) => {
    if (method === 'users.list') {
      return {
        members: [],
        ok: true,
      };
    }
    if (method === 'conversations.info') {
      return {
        channel: { id: 'C-product', is_channel: true, name: 'product', name_normalized: 'product' },
        ok: true,
      };
    }
    if (method !== 'chat.postMessage') throw new Error(`unexpected method ${method}`);
    posts.push(slackPostBody(body) as { channel: string; text: string });
    return {
      ok: true,
      channel: 'C-product',
      ts: '1770000200.000130',
    };
  });
  try {
    await withAnimaHome(stateDir, async () => {
      await writeSlackConfig(stateDir);
      const itemId = await ingestSlackThread(stateDir);

      const send = await runNode([cliPath, 'message', 'send', '--channel', 'C-product'], {
        env: { ...process.env, ANIMA_AGENT_ID: 'scout', ANIMA_HOME: stateDir, ANIMA_INBOX_ITEM_ID: itemId, ANIMA_SLACK_API_URL: slackApi.url },
        input: 'Use "@mention" as literal text, but still warn for @missing.',
      });
      assert.equal(send.status, 0, send.stderr || send.stdout);
      assert.equal(
        send.stdout.trim(),
        'sent successfully. channel=#product, message_ts=1770000200.000130. Note: @missing was sent as plain text because it did not match a Slack user.',
      );
      assert.deepEqual(posts, [{
        blocks: JSON.stringify([{ type: 'markdown', text: 'Use "@mention" as literal text, but still warn for @missing.' }]),
        channel: 'C-product',
        text: 'Use "@mention" as literal text, but still warn for @missing.',
      }]);

      const completed = (await activitiesForInboxItemWindow('scout', itemId)).at(-1);
      assert.deepEqual(completed?.payload?.['warnings'], [
        '@missing was sent as plain text because it did not match a Slack user.',
      ]);
    });
  } finally {
    await slackApi.close();
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('message send only targets a thread when explicitly requested', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-cli-message-thread-default-test-'));
  const posts: Array<{ channel: string; text: string; thread_ts?: string }> = [];
  const slackApi = await startSlackApiMock((method, body) => {
    if (method === 'conversations.list') {
      return {
        channels: [{ id: 'C-product', name: 'product', name_normalized: 'product' }],
        ok: true,
      };
    }
    if (method === 'conversations.info') {
      return {
        channel: { id: 'C-product', is_channel: true, name: 'product', name_normalized: 'product' },
        ok: true,
      };
    }
    if (method !== 'chat.postMessage') throw new Error(`unexpected method ${method}`);
    posts.push(slackPostBody(body) as { channel: string; text: string; thread_ts?: string });
    return {
      ok: true,
      channel: 'C-product',
      ts: '1770000200.000124',
    };
  });
  try {
    await writeSlackConfig(stateDir);
      const itemId = await ingestSlackThread(stateDir);

    const send = await runNode([cliPath, 'message', 'send', '--channel', 'C-product'], {
      env: {
        ...process.env,
        ANIMA_AGENT_ID: 'scout',
        ANIMA_HOME: stateDir,
        ANIMA_INBOX_ITEM_ID: itemId,
        ANIMA_SLACK_API_URL: slackApi.url,
        ANIMA_THREAD: '1770000200.000001',
        ANIMA_THREAD_TS: '1770000200.000001',
      },
      input: 'Top-level by default.',
    });
    assert.equal(send.status, 0, send.stderr || send.stdout);

    assert.deepEqual(posts, [
      {
        blocks: JSON.stringify([{ type: 'markdown', text: 'Top-level by default.' }]),
        channel: 'C-product',
        text: 'Top-level by default.',
      },
    ]);
  } finally {
    await slackApi.close();
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('message send follows the thread Slack actually posted the reply in', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-cli-message-posted-thread-test-'));
  const responses = [
    // A normal reply: Slack reports the thread root.
    { message: { thread_ts: '1770000200.000001', ts: '1770000200.000140' }, ts: '1770000200.000140' },
    // A requested reply that Slack posted top-level: no thread_ts.
    { message: { ts: '1770000200.000141' }, ts: '1770000200.000141' },
  ];
  const slackApi = await startSlackApiMock((method) => {
    if (method === 'conversations.info') {
      return {
        channel: { id: 'C-product', is_channel: true, name: 'product', name_normalized: 'product' },
        ok: true,
      };
    }
    if (method !== 'chat.postMessage') throw new Error(`unexpected method ${method}`);
    const response = responses.shift();
    if (!response) throw new Error('unexpected extra post');
    return { ok: true, channel: 'C-product', ...response };
  });
  try {
    await writeSlackConfig(stateDir);
    const itemId = await ingestSlackThread(stateDir);
    for (const text of ['In the thread.', 'Landed top-level.']) {
      const send = await runNode([cliPath, 'message', 'send', '--channel', 'C-product', '--thread-ts', '1770000200.000001'], {
        env: { ...process.env, ANIMA_AGENT_ID: 'scout', ANIMA_HOME: stateDir, ANIMA_INBOX_ITEM_ID: itemId, ANIMA_SLACK_API_URL: slackApi.url },
        input: text,
      });
      assert.equal(send.status, 0, send.stderr || send.stdout);
    }

    await withAnimaHome(stateDir, async () => {
      const followed = Object.values((await loadState()).subscriptions)
        .filter((subscription) => subscription.kind === 'thread' && subscription.channelId === 'C-product')
        .map((subscription) => subscription.kind === 'thread' && subscription.threadTs)
        .sort();
      // The root, and the top-level post as its own root; never a reply's ts.
      assert.deepEqual(followed, ['1770000200.000001', '1770000200.000141']);
    });
  } finally {
    await slackApi.close();
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('message send uses a Slack markdown block while preserving one API call', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-cli-message-send-blocks-test-'));
  const posts: Array<{ blocks?: Array<{ text: string; type: string }>; channel: string; text: string }> = [];
  const slackApi = await startSlackApiMock((method, body) => {
    if (method === 'conversations.info') {
      return {
        channel: { id: 'C-product', is_channel: true, name: 'product', name_normalized: 'product' },
        ok: true,
      };
    }
    if (method !== 'chat.postMessage') throw new Error(`unexpected method ${method}`);
    posts.push(slackPostBody(body) as unknown as { blocks?: Array<{ text: string; type: string }>; channel: string; text: string });
    return {
      ok: true,
      channel: 'C-product',
      ts: '1770000200.000126',
    };
  });
  try {
    await withAnimaHome(stateDir, async () => {
      await writeSlackConfig(stateDir);
      const itemId = await ingestSlackThread(stateDir);
      const longText = ['# Daily report', 'A'.repeat(1600), 'B'.repeat(1600), 'C'.repeat(1600)].join('\n\n');

      const send = await runNode([cliPath, 'message', 'send', '--channel', 'C-product'], {
        env: { ...process.env, ANIMA_AGENT_ID: 'scout', ANIMA_HOME: stateDir, ANIMA_INBOX_ITEM_ID: itemId, ANIMA_SLACK_API_URL: slackApi.url },
        input: longText,
      });
      assert.equal(send.status, 0, send.stderr || send.stdout);
      assert.equal(posts.length, 1);
      assert.equal(posts[0]?.channel, 'C-product');
      const blocks = slackBlocks(posts[0]);
      assert.ok(blocks);
      assert.equal(blocks.length, 1);
      assert.equal(blocks[0]?.type, 'markdown');
      assert.equal(blocks[0]?.text, longText);
      assert.ok(posts[0]?.text.length <= 3900);

      const completed = (await activitiesForInboxItemWindow('scout', itemId)).at(-1);
      assert.equal(completed?.payload?.['messageFormat'], 'markdown');
      assert.equal(completed?.payload?.['blockCount'], 1);
    });
  } finally {
    await slackApi.close();
    await rm(stateDir, { force: true, recursive: true });
  }
});

for (const teamId of ['T-demo', '']) {
  test(`message read fetches a Slack thread with ${teamId ? 'configured' : 'queried'} workspace identity`, async () => {
    const stateDir = await mkdtemp(join(tmpdir(), 'anima-cli-message-read-test-'));
    const slackMethods: string[] = [];
    const slackApi = await startSlackApiMock((method) => {
      slackMethods.push(method);
      if (method === 'auth.test') {
        return teamId ? { ok: false, error: 'invalid_auth' } : { ok: true, team_id: 'T-demo' };
      }
      if (method === 'conversations.info') {
        return {
          channel: { id: 'C-product', is_channel: true, name: 'product', name_normalized: 'product' },
          ok: true,
        };
      }
      if (method === 'users.info') {
        return {
          ok: true,
          user: { id: 'U1', name: 'alice' },
        };
      }
      if (method !== 'conversations.replies') throw new Error(`unexpected method ${method}`);
      return {
        ok: true,
        messages: [{ text: 'thread root', thread_ts: '1770000200.000001', ts: '1770000200.000001', type: 'message', user: 'U1' }],
      };
    });
    try {
      await writeSlackConfig(stateDir, { teamId });
      const read = await runNode(
        [
          cliPath,
          'message',
          'read',
          '--channel',
          'C-product',
          '--thread-ts',
          '1770000200.000001',
        ],
        {
          env: { ...process.env, ANIMA_AGENT_ID: 'scout', ANIMA_HOME: stateDir, ANIMA_INBOX_ITEM_ID: '', ANIMA_SLACK_API_URL: slackApi.url },
        },
      );
      assert.equal(read.status, 0, read.stderr || read.stdout);
      assert.match(read.stdout, /\[channel=C-product thread_ts=1770000200\.000001 message_ts=1770000200\.000001/);
      assert.match(read.stdout, /@alice: thread root/);
      assert.equal(slackMethods.filter((method) => method === 'auth.test').length, teamId ? 0 : 1);
    } finally {
      await slackApi.close();
      await rm(stateDir, { force: true, recursive: true });
    }
  });
}

test('message update records an audited Slack output update', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-cli-message-update-test-'));
  const updates: Array<{ channel: string; text: string; ts: string }> = [];
  const slackApi = await startSlackApiMock((method, body) => {
    if (method === 'users.list') {
      return {
        members: [{ id: 'U123', name: 'alice' }],
        ok: true,
      };
    }
    if (method === 'conversations.list') {
      return {
        channels: [{ id: 'C-product', name: 'product', name_normalized: 'product' }],
        ok: true,
      };
    }
    if (method === 'conversations.info') {
      return {
        channel: { id: 'C-product', is_channel: true, name: 'product', name_normalized: 'product' },
        ok: true,
      };
    }
    if (method === 'conversations.members') {
      return {
        members: ['U123'],
        ok: true,
      };
    }
    if (method !== 'chat.update') throw new Error(`unexpected method ${method}`);
    updates.push(slackPostBody(body) as { channel: string; text: string; ts: string });
    return {
      ok: true,
      channel: 'C-product',
      ts: '1770000200.000123',
    };
  });
  try {
    await writeSlackConfig(stateDir);
      const itemId = await ingestSlackThread(stateDir);

    const update = await runNode(
      [cliPath, 'message', 'update', '--channel', 'C-product', '--message-ts', '1770000200.000123'],
      {
        env: { ...process.env, ANIMA_AGENT_ID: 'scout', ANIMA_HOME: stateDir, ANIMA_INBOX_ITEM_ID: itemId, ANIMA_SLACK_API_URL: slackApi.url },
        input: 'Updated for @alice in #product.',
      },
    );
    assert.equal(update.status, 0, update.stderr || update.stdout);

    assert.equal(update.stdout.trim(), 'updated successfully. channel=#product, message_ts=1770000200.000123.');
    assert.deepEqual(updates, [
      {
        blocks: JSON.stringify([{ type: 'markdown', text: 'Updated for <@U123> in <#C-product>.' }]),
        channel: 'C-product',
        text: 'Updated for <@U123> in <#C-product>.',
        ts: '1770000200.000123',
      },
    ]);

    const activities = await withAnimaHome(stateDir, async () => await activitiesForInboxItemWindow('scout', itemId));
    const completed = activities.at(-1);
    assert.equal(completed?.type, 'external.effect.completed');
    assert.equal(completed?.payload?.['effect'], 'slack.message.update');
    assert.equal(completed?.payload?.['tool'], 'anima.message.update');
    assert.equal(completed?.payload?.['status'], 'updated');
    assert.equal(completed?.payload?.['targetTs'], '1770000200.000123');
    assert.equal(completed?.payload?.['text'], 'Updated for @alice in #product.');
    assert.equal(completed?.payload?.['slackText'], 'Updated for <@U123> in <#C-product>.');
    assert.equal(completed?.payload?.['channelKind'], 'channel');
    assert.equal(completed?.payload?.['channelDisplayName'], '#product');
  } finally {
    await slackApi.close();
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('message update uses a Slack markdown block', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-cli-message-update-blocks-test-'));
  const updates: Array<{ blocks?: Array<{ text: string; type: string }>; channel: string; text: string; ts: string }> = [];
  const slackApi = await startSlackApiMock((method, body) => {
    if (method === 'conversations.info') {
      return {
        channel: { id: 'C-product', is_channel: true, name: 'product', name_normalized: 'product' },
        ok: true,
      };
    }
    if (method !== 'chat.update') throw new Error(`unexpected method ${method}`);
    updates.push(slackRequestBody(body) as unknown as { blocks?: Array<{ text: string; type: string }>; channel: string; text: string; ts: string });
    return {
      ok: true,
      channel: 'C-product',
      ts: '1770000200.000127',
    };
  });
  try {
    await writeSlackConfig(stateDir);
      const itemId = await ingestSlackThread(stateDir);
    const longText = ['Update report', 'A'.repeat(1600), 'B'.repeat(1600), 'C'.repeat(1600)].join('\n\n');

    const update = await runNode(
      [cliPath, 'message', 'update', '--channel', 'C-product', '--message-ts', '1770000200.000123'],
      {
        env: { ...process.env, ANIMA_AGENT_ID: 'scout', ANIMA_HOME: stateDir, ANIMA_INBOX_ITEM_ID: itemId, ANIMA_SLACK_API_URL: slackApi.url },
        input: longText,
      },
    );
    assert.equal(update.status, 0, update.stderr || update.stdout);
    assert.equal(updates.length, 1);
    assert.equal(updates[0]?.channel, 'C-product');
    assert.equal(updates[0]?.ts, '1770000200.000123');
    const blocks = slackBlocks(updates[0]);
    assert.ok(blocks);
    assert.equal(blocks.length, 1);
    assert.equal(blocks[0]?.type, 'markdown');
    assert.equal(blocks[0]?.text, longText);

    const activities = await withAnimaHome(stateDir, async () => await activitiesForInboxItemWindow('scout', itemId));
    const completed = activities.at(-1);
    assert.equal(completed?.payload?.['messageFormat'], 'markdown');
    assert.equal(completed?.payload?.['blockCount'], 1);
  } finally {
    await slackApi.close();
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('message send rejects text that cannot fit in one Slack markdown block', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-cli-message-send-too-long-blocks-test-'));
  let postCount = 0;
  const slackApi = await startSlackApiMock((method) => {
    if (method === 'conversations.info') {
      return {
        channel: { id: 'C-product', is_channel: true, name: 'product', name_normalized: 'product' },
        ok: true,
      };
    }
    if (method === 'chat.postMessage') {
      postCount += 1;
      return { ok: true, channel: 'C-product', ts: '1770000200.000128' };
    }
    throw new Error(`unexpected method ${method}`);
  });
  try {
    await withAnimaHome(stateDir, async () => {
      await writeSlackConfig(stateDir);
      const itemId = await ingestSlackThread(stateDir);

      const send = await runNode([cliPath, 'message', 'send', '--channel', 'C-product'], {
        env: { ...process.env, ANIMA_AGENT_ID: 'scout', ANIMA_HOME: stateDir, ANIMA_INBOX_ITEM_ID: itemId, ANIMA_SLACK_API_URL: slackApi.url },
        input: 'X'.repeat(12_001),
      });
      assert.notEqual(send.status, 0);
      assert.match(send.stderr, /too long for Slack markdown block/);
      assert.equal(postCount, 0);
    });
  } finally {
    await slackApi.close();
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('reaction add records an audited reaction add', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-cli-message-react-test-'));
  const reactions: Array<{ channel: string; name: string; timestamp: string }> = [];
  const slackApi = await startSlackApiMock((method, body) => {
    if (method === 'conversations.list') {
      return {
        channels: [{ id: 'C-product', name: 'product', name_normalized: 'product' }],
        ok: true,
      };
    }
    if (method === 'conversations.info') {
      return {
        channel: { id: 'C-product', is_channel: true, name: 'product', name_normalized: 'product' },
        ok: true,
      };
    }
    if (method !== 'reactions.add') throw new Error(`unexpected method ${method}`);
    reactions.push(slackRequestBody(body) as { channel: string; name: string; timestamp: string });
    return { ok: true };
  });
  try {
    await withAnimaHome(stateDir, async () => {
      await writeSlackConfig(stateDir);
      const itemId = await ingestSlackThread(stateDir);
      await slackRuntimeDecision(
        {
          channel: 'C-product',
          channel_type: 'channel',
          text: 'quiet channel wake',
          ts: '1770000199.000001',
          type: 'message',
          user: 'U123',
        },
        { agentId: 'scout', nowMs: 1_000 },
      );

      const react = await runNode(
        [cliPath, 'reaction', 'add', '--channel', 'C-product', '--message-ts', '1770000200.000123', '--name', ':white_check_mark:'],
        {
          env: { ...process.env, ANIMA_AGENT_ID: 'scout', ANIMA_HOME: stateDir, ANIMA_INBOX_ITEM_ID: itemId, ANIMA_SLACK_API_URL: slackApi.url },
        },
      );
      assert.equal(react.status, 0, react.stderr || react.stdout);
      assert.equal(
        react.stdout.trim(),
        'reaction added successfully. channel=#product, message_ts=1770000200.000123, reaction=:white_check_mark:.',
      );
      assert.deepEqual(reactions, [
        { channel: 'C-product', name: 'white_check_mark', timestamp: '1770000200.000123' },
      ]);

      const completed = (await activitiesForInboxItemWindow('scout', itemId)).at(-1);
      assert.equal(completed?.type, 'external.effect.completed');
      assert.equal(completed?.payload?.['effect'], 'slack.reaction');
      assert.equal(completed?.payload?.['tool'], 'anima.message.react');
      assert.equal(completed?.payload?.['action'], 'added');
      assert.equal(completed?.payload?.['name'], 'white_check_mark');
      assert.equal(completed?.payload?.['targetTs'], '1770000200.000123');
      assert.equal(completed?.payload?.['status'], 'added');
      assert.equal(completed?.payload?.['channelDisplayName'], '#product');

      const renewedState = await loadState();
      const channelSubscription = renewedState.subscriptions['slack-subscription:scout:C-product:channel'];
      assert.equal(channelSubscription?.wakeCount, 0);
      assert.equal(channelSubscription?.wakesSinceLastPost, 0);
      assert.equal(channelSubscription?.silentWakeStartedAt, undefined);
      assert.ok(channelSubscription?.lastPostedAt);
    });
  } finally {
    await slackApi.close();
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('reaction aliases accept react/message react and --emoji', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-cli-message-react-alias-test-'));
  const reactions: Array<{ channel: string; name: string; timestamp: string }> = [];
  const slackApi = await startSlackApiMock((method, body) => {
    if (method === 'conversations.list') {
      return { channels: [{ id: 'C-product', name: 'product', name_normalized: 'product' }], ok: true };
    }
    if (method === 'conversations.info') {
      return { channel: { id: 'C-product', is_channel: true, name: 'product', name_normalized: 'product' }, ok: true };
    }
    if (method !== 'reactions.add') throw new Error(`unexpected method ${method}`);
    reactions.push(slackRequestBody(body) as { channel: string; name: string; timestamp: string });
    return { ok: true };
  });
  try {
    await withAnimaHome(stateDir, async () => {
      await writeSlackConfig(stateDir);
      const itemId = await ingestSlackThread(stateDir);
      const env = {
        ...process.env,
        ANIMA_AGENT_ID: 'scout',
        ANIMA_HOME: stateDir,
        ANIMA_INBOX_ITEM_ID: itemId,
        ANIMA_SLACK_API_URL: slackApi.url,
      };

      const topLevelAlias = await runNode(
        [cliPath, 'react', 'add', '--channel', 'C-product', '--message-ts', '1770000200.000123', '--emoji', '+1'],
        { env },
      );
      assert.equal(topLevelAlias.status, 0, topLevelAlias.stderr || topLevelAlias.stdout);

      const messageAlias = await runNode(
        [cliPath, 'message', 'react', '--channel', 'C-product', '--message-ts', '1770000200.000124', '--emoji', 'white_check_mark'],
        { env },
      );
      assert.equal(messageAlias.status, 0, messageAlias.stderr || messageAlias.stdout);

      const reactionDefaultAdd = await runNode(
        [cliPath, 'reaction', '--channel', 'C-product', '--message-ts', '1770000200.000125', '--emoji', 'eyes'],
        { env },
      );
      assert.equal(reactionDefaultAdd.status, 0, reactionDefaultAdd.stderr || reactionDefaultAdd.stdout);

      assert.deepEqual(reactions, [
        { channel: 'C-product', name: '+1', timestamp: '1770000200.000123' },
        { channel: 'C-product', name: 'white_check_mark', timestamp: '1770000200.000124' },
        { channel: 'C-product', name: 'eyes', timestamp: '1770000200.000125' },
      ]);
    });
  } finally {
    await slackApi.close();
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('reaction remove calls reactions.remove and tolerates no_reaction as noop', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-cli-message-react-remove-test-'));
  const slackApi = await startSlackApiMock((method) => {
    if (method === 'conversations.list') {
      return { channels: [{ id: 'C-product', name: 'product', name_normalized: 'product' }], ok: true };
    }
    if (method === 'conversations.info') {
      return { channel: { id: 'C-product', is_channel: true, name: 'product', name_normalized: 'product' }, ok: true };
    }
    if (method !== 'reactions.remove') throw new Error(`unexpected method ${method}`);
    return { ok: false, error: 'no_reaction' };
  });
  try {
    await withAnimaHome(stateDir, async () => {
      await writeSlackConfig(stateDir);
      const itemId = await ingestSlackThread(stateDir);

      const react = await runNode(
        [cliPath, 'reaction', 'remove', '--channel', 'C-product', '--message-ts', '1770000200.000123', '--name', 'eyes'],
        {
          env: { ...process.env, ANIMA_AGENT_ID: 'scout', ANIMA_HOME: stateDir, ANIMA_INBOX_ITEM_ID: itemId, ANIMA_SLACK_API_URL: slackApi.url },
        },
      );
      assert.equal(react.status, 0, react.stderr || react.stdout);
      assert.equal(
        react.stdout.trim(),
        'reaction already absent (noop). channel=#product, message_ts=1770000200.000123, reaction=:eyes:.',
      );

      const completed = (await activitiesForInboxItemWindow('scout', itemId)).at(-1);
      assert.equal(completed?.type, 'external.effect.completed');
      assert.equal(completed?.payload?.['effect'], 'slack.reaction');
      assert.equal(completed?.payload?.['action'], 'removed');
      assert.equal(completed?.payload?.['noop'], true);
    });
  } finally {
    await slackApi.close();
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('reaction commands require --channel, --message-ts, and --name', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-cli-message-react-validation-test-'));
  try {
    await writeSlackConfig(stateDir);
      const itemId = await ingestSlackThread(stateDir);
    const baseEnv = { ...process.env, ANIMA_AGENT_ID: 'scout', ANIMA_HOME: stateDir, ANIMA_INBOX_ITEM_ID: itemId };

    const noChannel = await runNode([cliPath, 'reaction', 'add', '--message-ts', '1770000200.000123', '--name', 'eyes'], { env: baseEnv });
    assert.notEqual(noChannel.status, 0);
    assert.match(noChannel.stderr, /^error input\.missing_channel \(not retryable\): /);

    const noTs = await runNode([cliPath, 'reaction', 'add', '--channel', 'C-product', '--name', 'eyes'], { env: baseEnv });
    assert.notEqual(noTs.status, 0);
    assert.match(noTs.stderr, /^error input\.invalid_options \(not retryable\): /);

    const noName = await runNode([cliPath, 'reaction', 'add', '--channel', 'C-product', '--message-ts', '1770000200.000123'], { env: baseEnv });
    assert.notEqual(noName.status, 0);
    assert.match(noName.stderr, /^error input\.invalid_options \(not retryable\): /);
  } finally {
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('server fails an agent start fast when Slack rejects the app token', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-cli-server-slack-preflight-test-'));
  let connectionOpens = 0;
  const slackApi = await startSlackApiMock((method) => {
    if (method === 'auth.test') return { ok: true, team: 'Demo', team_id: 'T-demo', user: 'scout', user_id: 'U-scout' };
    if (method === 'users.info') {
      return { ok: true, user: { id: 'U-scout', name: 'scout', profile: { display_name: 'Scout' } } };
    }
    if (method === 'team.info') return { ok: true, team: { id: 'T-demo', name: 'Demo' } };
    if (method === 'apps.connections.open') {
      connectionOpens += 1;
      return { error: 'invalid_auth', ok: false };
    }
    throw new Error(`unexpected method ${method}`);
  });
  try {
    const homePath = join(stateDir, 'home');
    const agentDir = join(stateDir, 'agents', 'scout');
    await mkdir(homePath, { recursive: true });
    await mkdir(agentDir, { recursive: true });
    await writeFile(join(stateDir, 'config.json'), `${JSON.stringify({}, null, 2)}\n`, 'utf8');
    await writeFile(
      join(agentDir, 'config.json'),
      `${JSON.stringify({
        id: 'scout',
        provider: { kind: 'codex-cli', model: 'gpt-5.5' },
        slack: { appToken: 'xapp-valid-format', botToken: 'xoxb-valid-format', connected: true },
        homePath,
      }, null, 2)}\n`,
      'utf8',
    );

    const server = await runNodeUntilOutput([adminCliPath, '--agent', 'scout', 'server'], {
      env: { ...process.env, ANIMA_HOME: stateDir, ANIMA_SLACK_API_URL: slackApi.url },
      match: /Agent scout failed to start/,
      // Server cold-boot takes ~0.4s idle but has blown the default 5s deadline on a
      // heavily loaded machine (flakes only under parallel load, never isolated or in CI).
      // This is an until-match wait, so a generous ceiling adds no latency when fast.
      timeoutMs: 30_000,
    });
    assert.match(server.stderr, /Agent scout failed to start: app token apps\.connections\.open failed: .*invalid_auth/);
    assert.equal(connectionOpens, 1, 'a rejected app token is not retried');
  } finally {
    await slackApi.close();
    await rm(stateDir, { force: true, recursive: true });
  }
});

// Regression: whois declares <target>, so commander passes (target, options, command).
// A mis-bound action once read the options object as the Command and crashed with
// "command.optsWithGlobals is not a function" on every invocation. This drives the
// REAL CLI wiring end to end; unit tests that call runWhois directly cannot catch it.
test('whois resolves a Slack user id through the CLI command wiring', async () => {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-cli-whois-test-'));
  const slackApi = await startSlackApiMock((method) => {
    if (method === 'auth.test') return { ok: true, team: 'Demo', team_id: 'T-demo', user: 'scout', user_id: 'U-scout' };
    if (method === 'users.info') {
      return { ok: true, user: { id: 'U0NORA0001', name: 'nora', profile: { display_name: 'Nora' } } };
    }
    if (method === 'team.info') return { ok: true, team: { id: 'T-demo', name: 'Demo' } };
    throw new Error(`unexpected method ${method}`);
  });
  try {
    const homePath = join(stateDir, 'home');
    const agentDir = join(stateDir, 'agents', 'scout');
    await mkdir(homePath, { recursive: true });
    await mkdir(agentDir, { recursive: true });
    await writeFile(join(stateDir, 'config.json'), `${JSON.stringify({}, null, 2)}\n`, 'utf8');
    await writeFile(
      join(agentDir, 'config.json'),
      `${JSON.stringify({
        id: 'scout',
        provider: { kind: 'codex-cli', model: 'gpt-5.5' },
        slack: { appToken: 'xapp-valid-format', botToken: 'xoxb-valid-format', connected: true },
        homePath,
      }, null, 2)}\n`,
      'utf8',
    );

    // Target must match orientation's SLACK_USER_ID (/^U[A-Z0-9]+$/) to take the
    // getUserById path; a non-matching id falls through to handle lookup instead.
    const result = await runNode([cliPath, 'whois', 'U0NORA0001'], {
      env: { ...process.env, ANIMA_AGENT_ID: 'scout', ANIMA_HOME: stateDir, ANIMA_SLACK_API_URL: slackApi.url },
    });
    assert.equal(result.status, 0, `whois failed:\n${result.stderr}`);
    assert.doesNotMatch(result.stderr, /optsWithGlobals/);
    assert.match(result.stdout, /U0NORA0001/);
    assert.match(result.stdout, /nora/i);
  } finally {
    await slackApi.close();
    await rm(stateDir, { force: true, recursive: true });
  }
});

test('message commands reject non-ts timestamp flags', async () => {
  const send = await runNode([cliPath, 'message', 'send', '--channel', 'C-product', '--thread', '1770000200.000001'], {
    input: 'legacy thread flag.',
  });
  assert.notEqual(send.status, 0);
  assert.match(send.stderr, /^error input\.invalid_options \(not retryable\): /);

  const update = await runNode([cliPath, 'message', 'update', '--channel', 'C-product', '--ts', '1770000200.000123'], {
    input: 'legacy ts flag.',
  });
  assert.notEqual(update.status, 0);
  assert.match(update.stderr, /^error input\.invalid_options \(not retryable\): /);
});

test('message commands reject agent and item flags', async () => {
  const agent = await runNode([cliPath, 'message', '--agent', 'scout', 'read', '--channel', 'C-product']);
  assert.notEqual(agent.status, 0);
  assert.match(agent.stderr, /^error input\.invalid_options \(not retryable\): /);

  const item = await runNode([cliPath, 'message', '--item', 'turn_123', 'send', '--channel', 'C-product'], {
    input: 'legacy item flag.',
  });
  assert.notEqual(item.status, 0);
  assert.match(item.stderr, /^error input\.invalid_options \(not retryable\): /);
});

async function ingestSlackThread(stateDir: string): Promise<string> {
  return withAnimaHome(stateDir, async () => {
    const ctx = await ingestEvent(exampleSlackThread(), { agentId: 'scout', stateDir });
    return ctx.item.id;
  });
}

function exampleSlackThread() {
  return makeSlackEvent({
    channelId: 'C-product',
    channelName: 'product',
    eventId: 'evt_example_slack_thread',
    teamId: 'T-demo',
    text: 'Can you turn this discussion into a tracked product spike?',
    timestamp: '2026-05-11T00:00:00.000Z',
    threadTs: '1770000200.000001',
    ts: '1770000200.000002',
    userId: 'U-alice',
  });
}

function runNode(args: string[], options: RunNodeOptions = {}): Promise<RunNodeResult> {
  return runNodeProcess(args, { ...options, env: cliMessageChildEnv(options.env) });
}

async function runNodeUntilOutput(
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv; input?: string; match: RegExp; timeoutMs?: number },
): Promise<{ status: number | null; stderr: string; stdout: string }> {
  const env = cliMessageChildEnv(options.env);
  const child = spawn(process.execPath, args, {
    cwd: options.cwd,
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  let exitStatus: number | null = null;
  let exited = false;
  let resolveMatch: (() => void) | undefined;
  const match = new Promise<void>((resolve) => {
    resolveMatch = resolve;
  });
  const checkMatch = () => {
    if (options.match.test(stdout) || options.match.test(stderr) || options.match.test(stdout + stderr)) {
      resolveMatch?.();
    }
  };
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    stdout += chunk;
    checkMatch();
  });
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
    checkMatch();
  });
  child.stdin.end(options.input);
  const exit = (once(child, 'exit') as Promise<[number | null]>).then(([status]) => {
    exitStatus = status;
    exited = true;
  });
  const timeoutMs = options.timeoutMs ?? 5_000;
  let timeout: NodeJS.Timeout | undefined;
  const timedOut = new Promise<never>((_, reject) => {
    timeout = setTimeout(() => {
      reject(new Error(`timed out waiting for output matching ${options.match}`));
    }, timeoutMs);
  });
  try {
    const result = await Promise.race([
      match.then(() => 'matched' as const),
      exit.then(() => 'exited' as const),
      timedOut,
    ]);
    if (result !== 'matched') {
      throw new Error(`process exited before output matched ${options.match}\nstdout:\n${stdout}\nstderr:\n${stderr}`);
    }
    return { status: exitStatus, stderr, stdout };
  } finally {
    if (timeout) clearTimeout(timeout);
    if (!exited) {
      child.kill('SIGTERM');
      const force = setTimeout(() => child.kill('SIGKILL'), 1_000);
      try {
        await exit;
      } finally {
        clearTimeout(force);
      }
    }
  }
}

function cliMessageChildEnv(overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const source: NodeJS.ProcessEnv = {
    HOME: process.env.HOME,
    PATH: process.env.PATH,
    ...overrides,
  };
  const allowed = [
    'HOME',
    'PATH',
    'ANIMA_AGENT_ID',
    'ANIMA_HOME',
    'ANIMA_INBOX_ITEM_ID',
    'ANIMA_SLACK_API_URL',
    'ANIMA_THREAD',
    'ANIMA_THREAD_TS',
  ] as const;
  const env: NodeJS.ProcessEnv = {};
  for (const key of allowed) {
    const value = source[key];
    if (value !== undefined) env[key] = value;
  }
  assert.equal(env.SLACK_BOT_TOKEN, undefined);
  assert.equal(env.ANIMA_SLACK_BOT_TOKEN, undefined);
  assert.equal(env.ANIMA_RUNTIME_HOME, undefined);
  return env;
}

for (const operation of ['send', 'update'] as const) {
  test(`message ${operation} resolves a readable heading mention before formatting the actual Slack payload`, async () => {
    const stateDir = await mkdtemp(join(tmpdir(), 'anima-cli-heading-mention-'));
    const posts: Array<Record<string, unknown>> = [];
    const slackApi = await startSlackApiMock((method, body) => {
      if (method === 'conversations.info') return {
        ok: true, channel: { id: 'C-product', is_channel: true, name: 'product', name_normalized: 'product' },
      };
      if (method === 'users.list') return { ok: true, members: [{ id: 'U123', name: 'alice' }] };
      if (method === 'users.conversations') return { ok: true, channels: [] };
      if (method === 'conversations.members') return { ok: true, members: ['U123'] };
      if (method === 'auth.test') return { ok: true, team_id: 'T-demo', user_id: 'U-scout' };
      assert.equal(method, operation === 'send' ? 'chat.postMessage' : 'chat.update');
      posts.push(slackRequestBody(body));
      return { ok: true, channel: 'C-product', ts: '1770000200.000127' };
    });
    try {
      await writeSlackConfig(stateDir);
      const itemId = await ingestSlackThread(stateDir);
      const args = [cliPath, 'message', operation, '--channel', 'C-product'];
      if (operation === 'update') args.push('--message-ts', '1770000200.000123');
      const result = await runNode(args, {
        env: { ...process.env, ANIMA_AGENT_ID: 'scout', ANIMA_HOME: stateDir, ANIMA_INBOX_ITEM_ID: itemId, ANIMA_SLACK_API_URL: slackApi.url },
        input: '## @alice please review\n\nKeep the original body.',
      });
      assert.equal(result.status, 0, result.stderr || result.stdout);
      assert.equal(posts.length, 1, 'formatting does not add a second notification post');
      assert.deepEqual(slackBlocks(posts[0]!), [{ type: 'markdown', text: '**<@U123> please review**\n\nKeep the original body.' }]);
      assert.equal(posts[0]?.['text'], '**<@U123> please review**\n\nKeep the original body.');
    } finally {
      await slackApi.close();
      await rm(stateDir, { force: true, recursive: true });
    }
  });
}
