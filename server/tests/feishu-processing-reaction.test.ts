import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { FeishuConfig } from '../../shared/agent-config.js';
import type { FeishuInboxItem, SlackInboxItem } from '../../shared/inbox.js';
import type { FeishuMessageClient } from '../feishu/client.js';
import {
  addFeishuProcessingReaction,
  feishuProcessingReactionClient,
  processingReactionsForRuns,
  removeFeishuProcessingReaction,
  slackReactionClient,
} from '../runtime/processing-reactions.js';
import { waitFor } from './helpers/harness.js';

const FEISHU_CONFIG = FeishuConfig.parse({ appId: 'cli_test', appSecret: 'secret' });

function feishuItem(messageId: string): FeishuInboxItem {
  const at = '2026-06-02T00:00:00.000Z';
  return {
    chatId: 'oc_test',
    chatType: 'group',
    handling: { createdAt: at, status: 'running', updatedAt: at },
    id: `feishu:tenant:oc_test:${messageId}`,
    kind: 'feishu',
    messageId,
    receivedAt: at,
    text: 'hi',
  };
}

function fakeFeishuClient() {
  const calls: { add: string[]; remove: Array<{ messageId: string; reactionId: string }> } = {
    add: [],
    remove: [],
  };
  let counter = 0;
  const client: FeishuMessageClient = {
    async addReaction(input) {
      calls.add.push(input.messageId);
      counter += 1;
      return { reactionId: `r${counter}:${input.emojiType}` };
    },
    async downloadMessageResource() {
      return { bytes: Buffer.from('') };
    },
    async listMessages() {
      return { hasMore: false, messages: [] };
    },
    async removeReaction(input) {
      calls.remove.push(input);
    },
    async replyText() {
      return {};
    },
    async replyPost() {
      return {};
    },
    async sendPost() {
      return {};
    },
    async sendUploadedFile() {
      return {};
    },
    async sendText() {
      return {};
    },
    async uploadFile() {
      return { fileKey: 'file_key', kind: 'file' };
    },
  };
  return { calls, client };
}

test('feishu processing reaction adds OneSecond on start and removes the tracked reaction on settle', async () => {
  const { calls, client } = fakeFeishuClient();
  const feishuClient = feishuProcessingReactionClient(FEISHU_CONFIG, { client });
  const context = { item: feishuItem('om_1') };

  await addFeishuProcessingReaction({ context, feishuClient });
  await removeFeishuProcessingReaction({ context, feishuClient });

  assert.deepEqual(calls.add, ['om_1']);
  assert.deepEqual(calls.remove, [{ messageId: 'om_1', reactionId: 'r1:OneSecond' }]);
});

test('feishu processing reaction add is idempotent per message id', async () => {
  const { calls, client } = fakeFeishuClient();
  const feishuClient = feishuProcessingReactionClient(FEISHU_CONFIG, { client });
  const context = { item: feishuItem('om_dup') };

  await addFeishuProcessingReaction({ context, feishuClient });
  await addFeishuProcessingReaction({ context, feishuClient });

  assert.deepEqual(calls.add, ['om_dup']);
});

test('feishu processing reaction remove without a prior add is a no-op', async () => {
  const { calls, client } = fakeFeishuClient();
  const feishuClient = feishuProcessingReactionClient(FEISHU_CONFIG, { client });

  await removeFeishuProcessingReaction({ context: { item: feishuItem('om_missing') }, feishuClient });

  assert.deepEqual(calls.remove, []);
});

test('feishu processing reaction ignores non-feishu items', async () => {
  const { calls, client } = fakeFeishuClient();
  const feishuClient = feishuProcessingReactionClient(FEISHU_CONFIG, { client });
  const slackItem = {
    channelId: 'C1',
    handling: { createdAt: 'x', status: 'running', updatedAt: 'x' },
    id: 'slack:1',
    kind: 'slack',
    messageTs: '1.0',
    receivedAt: 'x',
    teamId: 'T1',
    text: 'hi',
  } as SlackInboxItem;

  await addFeishuProcessingReaction({ context: { item: slackItem }, feishuClient });

  assert.deepEqual(calls.add, []);
});

test('feishu processing reaction add swallows client errors', async () => {
  const errors: string[] = [];
  const client: FeishuMessageClient = {
    async addReaction() {
      throw new Error('boom');
    },
    async downloadMessageResource() {
      return { bytes: Buffer.from('') };
    },
    async listMessages() {
      return { hasMore: false, messages: [] };
    },
    async removeReaction() {},
    async replyText() {
      return {};
    },
    async replyPost() {
      return {};
    },
    async sendPost() {
      return {};
    },
    async sendUploadedFile() {
      return {};
    },
    async sendText() {
      return {};
    },
    async uploadFile() {
      return { fileKey: 'file_key', kind: 'file' };
    },
  };
  const feishuClient = feishuProcessingReactionClient(FEISHU_CONFIG, { client });

  await addFeishuProcessingReaction({
    context: { item: feishuItem('om_err') },
    feishuClient,
    logger: { error: (message: string) => errors.push(message) },
  });

  assert.equal(errors.length, 1);
  assert.match(errors[0] ?? '', /boom/);
});

function slackItem(messageTs: string): SlackInboxItem {
  return {
    channelId: 'C1',
    handling: { createdAt: 'x', status: 'running', updatedAt: 'x' },
    id: `slack:${messageTs}`,
    kind: 'slack',
    messageTs,
    receivedAt: 'x',
    teamId: 'T1',
    text: 'hi',
  } as SlackInboxItem;
}

// Everything that needs no timer or network has run when this resolves.
function nextTick(): Promise<void> {
  return new Promise((done) => { setImmediate(done); });
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

test('a started item does not wait for its processing reaction, and settle removes it only after the add', async () => {
  const calls: string[] = [];
  const slackAdd = deferred();
  const reactions = processingReactionsForRuns({
    logger: console,
    reactionClient: {
      async add(reaction) {
        calls.push(`add:${reaction.timestamp}`);
        await slackAdd.promise;
        calls.push(`added:${reaction.timestamp}`);
      },
      async remove(reaction) {
        calls.push(`remove:${reaction.timestamp}`);
      },
    },
  });
  const context = { item: slackItem('1.0') };

  // start returns with the add still in flight.
  assert.equal(reactions.start(context), undefined);
  assert.deepEqual(calls, ['add:1.0']);

  reactions.settle(context);
  await nextTick();
  assert.deepEqual(calls, ['add:1.0']);
  slackAdd.resolve();
  await nextTick();
  assert.deepEqual(calls, ['add:1.0', 'added:1.0', 'remove:1.0']);
});

test('items that end while Slack holds up a remove do not wait, and the newest goes next', async () => {
  const removed: string[] = [];
  const held = deferred();
  const reactions = processingReactionsForRuns({
    logger: console,
    reactionClient: {
      async add() {},
      async remove(reaction) {
        if (removed.push(reaction.timestamp) === 1) await held.promise;
      },
    },
  });

  // settle returns nothing to wait for, so the worker goes on to the next item.
  for (const ts of ['1.0', '2.0', '3.0']) assert.equal(reactions.settle({ item: slackItem(ts) }), undefined);
  await nextTick();
  assert.deepEqual(removed, ['1.0']);
  reactions.settle({ item: slackItem('4.0') });
  held.resolve();
  await nextTick();
  assert.deepEqual(removed, ['1.0', '4.0', '3.0', '2.0']);

  // Removing starts again after it has run dry.
  reactions.settle({ item: slackItem('5.0') });
  await nextTick();
  assert.deepEqual(removed.slice(4), ['5.0']);
});

test('a rate-limited Slack remove tries again after the wait, holds up no add, and lets the process exit', async () => {
  const calls: string[] = [];
  let retryAfter = '1';
  const server = createServer((request, response) => {
    const method = request.url!.slice(1);
    calls.push(method);
    const limited = method === 'reactions.remove' && (retryAfter === '30' || calls.filter((call) => call === method).length === 1);
    response.writeHead(limited ? 429 : 200, { 'content-type': 'application/json', ...(limited ? { 'retry-after': retryAfter } : {}) });
    response.end(JSON.stringify({ ok: !limited }));
  });
  await new Promise<void>((done) => { server.listen(0, '127.0.0.1', done); });
  const slackApiUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  const previous = process.env.ANIMA_SLACK_API_URL;
  process.env.ANIMA_SLACK_API_URL = slackApiUrl;
  try {
    const client = slackReactionClient('xoxb-test');
    const reaction = { channel: 'C1', name: 'eyes', timestamp: '1.0' };
    const removed = client.remove(reaction);
    await waitFor(() => calls.length === 1, { description: 'the limited remove' });
    await client.add(reaction);
    assert.deepEqual(calls, ['reactions.remove', 'reactions.add']);
    await removed;
    assert.deepEqual(calls, ['reactions.remove', 'reactions.add', 'reactions.remove']);

    // The wait is Slack's to set and can be long; a stopping agent service must not sit it out.
    retryAfter = '30';
    const modulePath = fileURLToPath(new URL('../runtime/processing-reactions.js', import.meta.url));
    await promisify(execFile)(process.execPath, ['--input-type=module', '-e',
      `const { slackReactionClient } = await import(${JSON.stringify(modulePath)});
       void slackReactionClient('xoxb-test').remove(${JSON.stringify(reaction)});`,
    ], { env: { ...process.env, ANIMA_SLACK_API_URL: slackApiUrl }, timeout: 15_000 });
    assert.equal(calls.length, 4);
  } finally {
    if (previous === undefined) delete process.env.ANIMA_SLACK_API_URL;
    else process.env.ANIMA_SLACK_API_URL = previous;
    server.closeAllConnections();
    await new Promise((done) => { server.close(done); });
  }
});

test('a Feishu settle waits for the add, then removes the reaction id the add stored', async () => {
  const { calls, client } = fakeFeishuClient();
  const feishuAdd = deferred();
  const reactions = processingReactionsForRuns({
    feishuClient: feishuProcessingReactionClient(FEISHU_CONFIG, {
      client: {
        ...client,
        async addReaction(input) {
          await feishuAdd.promise;
          return client.addReaction(input);
        },
      },
    }),
    logger: console,
  });
  const context = { item: feishuItem('om_1') };

  reactions.start(context);
  reactions.settle(context);
  await nextTick();
  assert.deepEqual(calls.remove, []);
  feishuAdd.resolve();
  await nextTick();
  assert.deepEqual(calls.add, ['om_1']);
  assert.deepEqual(calls.remove, [{ messageId: 'om_1', reactionId: 'r1:OneSecond' }]);
});

test('a failed processing reaction add is logged, and settle still removes', async () => {
  const errors: string[] = [];
  const calls: string[] = [];
  const reactions = processingReactionsForRuns({
    logger: { error: (message: string) => errors.push(message) },
    reactionClient: {
      async add() {
        throw new Error('ratelimited');
      },
      async remove(reaction) {
        calls.push(`remove:${reaction.timestamp}`);
      },
    },
  });
  const context = { item: slackItem('3.0') };

  reactions.start(context);
  reactions.settle(context);
  await nextTick();
  assert.deepEqual(calls, ['remove:3.0']);
  assert.equal(errors.length, 1);
  assert.match(errors[0]!, /Slack processing reaction add failed for item slack:3\.0: ratelimited/);
});
