// Slack sends an event again until it is acknowledged, so a message may be
// acknowledged only once it is saved. These tests run the real subscriber, Bolt
// and Socket Mode client against a local stand-in for Slack.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import test, { type TestContext } from 'node:test';
import { WebSocketServer, type WebSocket } from 'ws';

import { SlackInboxSubscriber } from '../inbox/slack-subscriber.js';
import { WakeQueueService } from '../inbox/wake-queue.service.js';
import { defaultAgentConfig, waitFor, withTempAnimaHome, writeAgentConfigs } from './helpers/harness.js';
import { startSlackApiMock } from './helpers/slack-api.js';

interface FakeSlack {
  /** Envelope ids acknowledged so far, in order. */
  acked: string[];
  /** Drops the connection and holds the next one back until the returned function runs. */
  dropConnection(): () => Promise<void>;
  queue: WakeQueueService;
  send(envelopeId: string, envelope: { payload: object; retry_attempt?: number; type: string }): void;
}

async function withSlack(
  t: TestContext,
  body: (slack: FakeSlack) => Promise<void>,
  options: { answer?: (method: string) => Promise<object> | undefined; slackCallTimeoutMs?: number } = {},
): Promise<void> {
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  t.mock.method(console, 'error', () => {});
  const acked: string[] = [];
  const sockets: WebSocket[] = [];
  let mayConnect = Promise.resolve();
  const server = new WebSocketServer({
    host: '127.0.0.1',
    port: 0,
    verifyClient: (_info: unknown, accept: (ok: boolean) => void) => void mayConnect.then(() => accept(true)),
  });
  server.on('connection', (socket) => {
    sockets.push(socket);
    socket.on('message', (data) => {
      acked.push((JSON.parse(String(data)) as { envelope_id: string }).envelope_id);
    });
    socket.send(JSON.stringify({ type: 'hello', num_connections: 1 }));
  });
  await once(server, 'listening');
  const { port } = server.address() as { port: number };
  const api = await startSlackApiMock((method) => method === 'apps.connections.open'
    ? { ok: true, url: `ws://127.0.0.1:${port}` }
    : options.answer?.(method) ?? { ok: true, channel: { id: 'D1', is_im: true }, permalink: 'https://example.test/p', user: { id: 'U1', name: 'u' } });
  const previousUrl = process.env.ANIMA_SLACK_API_URL;
  process.env.ANIMA_SLACK_API_URL = api.url;
  try {
    await withTempAnimaHome(async (home) => {
      await writeAgentConfigs(home, [defaultAgentConfig('scout')]);
      const queue = new WakeQueueService('scout');
      const subscriber = new SlackInboxSubscriber({
        agentRuntimeKind: 'codex-cli', appToken: 'xapp-test', botId: 'B-bot', botToken: 'xoxb-test', botUserId: 'U-bot', queue,
        slackCallTimeoutMs: options.slackCallTimeoutMs,
      });
      await subscriber.start();
      try {
        await body({
          acked,
          dropConnection: () => {
            let allow = () => {};
            mayConnect = new Promise((resolve) => { allow = resolve; });
            sockets.at(-1)?.terminate();
            return async () => {
              const count = sockets.length;
              allow();
              await waitFor(() => sockets.length > count);
            };
          },
          queue,
          send: (envelopeId, envelope) => sockets.at(-1)?.send(JSON.stringify({
            accepts_response_payload: false, envelope_id: envelopeId, ...envelope,
          })),
        });
      } finally {
        await subscriber.stop();
      }
    });
  } finally {
    if (previousUrl === undefined) delete process.env.ANIMA_SLACK_API_URL;
    else process.env.ANIMA_SLACK_API_URL = previousUrl;
    server.close();
    await api.close();
  }
}

const directMessage = {
  type: 'events_api',
  payload: {
    type: 'event_callback', event_id: 'Ev1', team_id: 'T1',
    event: { type: 'message', channel: 'D1', channel_type: 'im', text: 'hello', ts: '1800000000.000100', user: 'U1' },
  },
};

async function queuedCount(queue: WakeQueueService): Promise<number> {
  return (await queue.list()).length;
}

test('a message Anima cannot save is not acknowledged, and is saved when Slack sends it again', async (t) => {
  await withSlack(t, async ({ acked, queue, send }) => {
    const enqueue = t.mock.method(queue, 'enqueue', async () => { throw new Error('ENOSPC: no space left on device'); });
    send('first', directMessage);
    await waitFor(() => enqueue.mock.callCount() === 1);
    // A later event on the same socket is answered, so an answer to the first
    // would have arrived by now.
    send('other', { type: 'events_api', payload: { type: 'event_callback', event_id: 'Ev2', event: { type: 'channel_created' } } });
    await waitFor(() => acked.includes('other'));
    assert.deepEqual(acked, ['other']);

    enqueue.mock.restore();
    send('again', { ...directMessage, retry_attempt: 1 });
    await waitFor(() => acked.includes('again'));
    assert.deepEqual(acked, ['other', 'again']);
    assert.equal(await queuedCount(queue), 1);
  });
});

test('a copy sent while the message is still being saved waits for it instead of running beside it', async (t) => {
  await withSlack(t, async ({ acked, queue, send }) => {
    const save = queue.enqueue.bind(queue);
    let finishSaving = () => {};
    const saving = new Promise<void>((resolve) => { finishSaving = resolve; });
    const enqueue = t.mock.method(queue, 'enqueue', async (...args: Parameters<typeof save>) => {
      await saving;
      return save(...args);
    });
    send('first', directMessage);
    await waitFor(() => enqueue.mock.callCount() === 1);
    send('copy', { ...directMessage, retry_attempt: 1 });
    send('other', { type: 'events_api', payload: { type: 'event_callback', event_id: 'Ev2', event: { type: 'channel_created' } } });
    await waitFor(() => acked.includes('other'));
    assert.deepEqual(acked, ['other']);

    finishSaving();
    await waitFor(() => acked.length === 3);
    assert.deepEqual(acked, ['other', 'first', 'copy']);
    assert.equal(enqueue.mock.callCount(), 1);
    assert.equal(await queuedCount(queue), 1);
  });
});

test('a message saved while the connection dropped is queued once when Slack sends it again', async (t) => {
  await withSlack(t, async ({ acked, dropConnection, queue, send }) => {
    const save = queue.enqueue.bind(queue);
    let finishSaving = () => {};
    const saving = new Promise<void>((resolve) => { finishSaving = resolve; });
    const enqueue = t.mock.method(queue, 'enqueue', async (...args: Parameters<typeof save>) => {
      await saving;
      return save(...args);
    });
    const warn = t.mock.method(console, 'warn', () => {});
    send('first', directMessage);
    await waitFor(() => enqueue.mock.callCount() === 1);
    const reconnect = dropConnection();
    finishSaving();
    await waitFor(() => warn.mock.calls.some((call) => /Ev1 was handled but not acknowledged/.test(String(call.arguments[0]))));
    assert.equal(await queuedCount(queue), 1);

    await reconnect();
    send('again', { ...directMessage, retry_attempt: 1 });
    await waitFor(() => acked.length === 1);
    assert.deepEqual(acked, ['again']);
    assert.equal(await queuedCount(queue), 1);
  });
});

test('a message is saved without its sender when Slack never answers the lookup', async (t) => {
  const never = new Promise<object>(() => {});
  await withSlack(t, async ({ acked, queue, send }) => {
    send('first', directMessage);
    await waitFor(() => acked.length === 1);
    const [item] = await queue.list();
    assert.equal(item?.kind === 'slack' && item.text, 'hello');
    assert.deepEqual(item?.kind === 'slack' && item.actor, { userId: 'U1' });
  }, { answer: (method) => method === 'users.info' ? never : undefined, slackCallTimeoutMs: 50 });
});

test('a shortcut is acknowledged while its handler is still running', async (t) => {
  let finish = (_answer: object) => {};
  const opened = new Promise<object>((resolve) => { finish = resolve; });
  let opening = false;
  await withSlack(t, async ({ acked, send }) => {
    send('shortcut', {
      type: 'interactive',
      payload: { type: 'shortcut', callback_id: 'anima.home', team: { id: 'T1' }, trigger_id: 'trigger', user: { id: 'U1' } },
    });
    await waitFor(() => opening);
    await waitFor(() => acked.length === 1);
    finish({ ok: true });
  }, {
    answer: (method) => {
      if (method !== 'views.open') return undefined;
      opening = true;
      return opened;
    },
  });
});
