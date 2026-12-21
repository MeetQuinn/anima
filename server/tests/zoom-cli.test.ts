import assert from 'node:assert/strict';
import { lstat, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { requestZoomJoin, requestZoomStatus, startZoomBridge, zoomBridgeSocketPath } from '../zoom/bridge.js';
import { ZoomError } from '../zoom/invite.js';

const agentId = 'nora';
test('the local Zoom bridge is private, validates agent-provided links, and leaves an active dashboard alone', async () => {
  const home = await mkdtemp(join(tmpdir(), 'anima-zoom-cli-'));
  const previousHome = process.env.ANIMA_HOME;
  try {
    process.env.ANIMA_HOME = home;
    {
      const joined: Array<{ agentId: string; meetingUrl: string }> = [];
      const stop = await startZoomBridge(async (joinedAgentId, meetingUrl) => {
        joined.push({ agentId: joinedAgentId, meetingUrl });
      }, async () => ({ enabled: true, meeting: null }));
      const socketPath = zoomBridgeSocketPath();
      const socket = await lstat(socketPath);
      assert.equal(socket.isSocket(), true);
      assert.equal(socket.mode & 0o777, 0o600);

      await requestZoomJoin(agentId, 'https://zoom.us/j/123456789?pwd=private');
      assert.deepEqual(joined, [{ agentId, meetingUrl: 'https://zoom.us/j/123456789?pwd=private' }]);
      await assert.rejects(() => requestZoomJoin('../nora', 'https://zoom.us/j/123456789'), ZoomError);
      await assert.rejects(() => startZoomBridge(async () => undefined, async () => ({ enabled: false, meeting: null })), /already running/);
      assert.deepEqual(await requestZoomStatus(agentId), { enabled: true, meeting: null });
      await requestZoomJoin(agentId, 'https://zoom.us/j/123456789');
      assert.equal(joined.length, 2);

      await stop();
      await assert.rejects(() => lstat(socketPath), { code: 'ENOENT' });
    }
  } finally {
    if (previousHome === undefined) delete process.env.ANIMA_HOME; else process.env.ANIMA_HOME = previousHome;
    await rm(home, { force: true, recursive: true });
  }
});

test('the local Zoom bridge sends no internal failure detail to the CLI', async () => {
  const home = await mkdtemp(join(tmpdir(), 'anima-zoom-cli-error-'));
  const previousHome = process.env.ANIMA_HOME;
  try {
    process.env.ANIMA_HOME = home;
    {
      const stop = await startZoomBridge(async () => {
        throw new Error('private upstream credential');
      }, async () => ({ enabled: true, meeting: null }));
      await assert.rejects(
        () => requestZoomJoin(agentId, 'https://zoom.us/j/123456789'),
        (error: unknown) => error instanceof ZoomError && error.message === 'Zoom could not join the meeting.',
      );
      await stop();
    }
  } finally {
    if (previousHome === undefined) delete process.env.ANIMA_HOME; else process.env.ANIMA_HOME = previousHome;
    await rm(home, { force: true, recursive: true });
  }
});
