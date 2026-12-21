import assert from 'node:assert/strict';
import { lstat, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  requestMeetingContext,
  requestMeetingTranscript,
  requestZoomJoin,
  requestZoomLeave,
  requestZoomStatus,
  startZoomBridge,
  zoomBridgeSocketPath,
} from '../zoom/bridge.js';
import { ZoomError } from '../zoom/invite.js';

const agentId = 'nora';
test('the local Zoom bridge is private, validates agent-provided links, and leaves an active dashboard alone', async () => {
  const home = await mkdtemp(join(tmpdir(), 'anima-zoom-cli-'));
  const previousHome = process.env.ANIMA_HOME;
  try {
    process.env.ANIMA_HOME = home;
    {
      const joined: Array<{ agentId: string; meetingUrl: string }> = [];
      const service: Parameters<typeof startZoomBridge>[0] = {
        join: async (joinedAgentId, meetingUrl) => { joined.push({ agentId: joinedAgentId, meetingUrl }); },
        status: async () => ({ enabled: true, meeting: null }),
        leave: async () => ({ enabled: true, meeting: null }),
        context: async () => undefined,
        transcript: () => ({ meetingId: 'mtg_0123456789abcdef0123456789abcdef', segments: [], totalSegments: 0 }),
      };
      const stop = await startZoomBridge(service);
      const socketPath = zoomBridgeSocketPath();
      const socket = await lstat(socketPath);
      assert.equal(socket.isSocket(), true);
      assert.equal(socket.mode & 0o777, 0o600);

      await requestZoomJoin(agentId, 'https://zoom.us/j/123456789?pwd=private');
      assert.deepEqual(joined, [{ agentId, meetingUrl: 'https://zoom.us/j/123456789?pwd=private' }]);
      await assert.rejects(() => requestZoomJoin('../nora', 'https://zoom.us/j/123456789'), ZoomError);
      await assert.rejects(() => startZoomBridge(service), /already running/);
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
      const stop = await startZoomBridge({
        join: async () => { throw new Error('private upstream credential'); },
        status: async () => ({ enabled: true, meeting: null }),
        leave: async () => ({ enabled: true, meeting: null }),
        context: async () => undefined,
        transcript: () => ({ meetingId: 'mtg_0123456789abcdef0123456789abcdef', segments: [], totalSegments: 0 }),
      });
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

test('the local Zoom bridge routes bounded live meeting controls only to the current agent', async () => {
  const home = await mkdtemp(join(tmpdir(), 'anima-zoom-cli-live-'));
  const previousHome = process.env.ANIMA_HOME;
  try {
    process.env.ANIMA_HOME = home;
    const calls: Array<{ action: string; agentId: string; value: unknown }> = [];
    const meetingId = 'mtg_0123456789abcdef0123456789abcdef';
    const stop = await startZoomBridge({
      join: async () => undefined,
      status: async () => ({
        enabled: true,
        meeting: { state: 'speaking', startedAt: '2026-01-01T00:00:00.000Z', id: meetingId, title: 'Weekly', saveTranscript: true, pendingRequests: ['req_0123456789abcdef0123456789abcdef'] },
      }),
      leave: async (id: string, idToLeave: string) => {
        calls.push({ action: 'leave', agentId: id, value: idToLeave });
        return { enabled: true, meeting: null };
      },
      context: async (id: string, update: unknown) => { calls.push({ action: 'context', agentId: id, value: update }); },
      transcript: (id: string, query: unknown) => {
        calls.push({ action: 'transcript', agentId: id, value: query });
        return { meetingId, segments: [{ speaker: 'room', startMs: 0, endMs: 300, text: 'hello' }], totalSegments: 1 };
      },
    });

    const status = await requestZoomStatus(agentId);
    assert.deepEqual(status, {
      enabled: true,
      meeting: { state: 'speaking', startedAt: '2026-01-01T00:00:00.000Z', id: meetingId, title: 'Weekly', saveTranscript: true, pendingRequests: ['req_0123456789abcdef0123456789abcdef'] },
    });
    await requestMeetingContext(agentId, {
      meetingId, kind: 'result', requestId: 'req_0123456789abcdef0123456789abcdef', text: 'Done.',
    });
    assert.deepEqual(await requestMeetingTranscript(agentId, { meetingId, keywords: ['hello'], limit: 1 }), {
      meetingId, segments: [{ speaker: 'room', startMs: 0, endMs: 300, text: 'hello' }], totalSegments: 1,
    });
    await requestZoomLeave(agentId, meetingId);
    assert.deepEqual(calls, [
      { action: 'context', agentId, value: { meetingId, kind: 'result', requestId: 'req_0123456789abcdef0123456789abcdef', text: 'Done.' } },
      { action: 'transcript', agentId, value: { meetingId, keywords: ['hello'], limit: 1 } },
      { action: 'leave', agentId, value: meetingId },
    ]);
    await assert.rejects(() => requestZoomLeave(agentId, 'mtg_not-a-meeting'), ZoomError);
    await assert.rejects(() => requestMeetingContext(agentId, { meetingId, kind: 'result', text: 'unscoped' }), ZoomError);
    await assert.rejects(() => requestMeetingContext(agentId, { meetingId, kind: 'inform', text: '字'.repeat(481) }), /481 characters.*480 characters/);
    assert.equal(calls.length, 3);
    await stop();
  } finally {
    if (previousHome === undefined) delete process.env.ANIMA_HOME; else process.env.ANIMA_HOME = previousHome;
    await rm(home, { force: true, recursive: true });
  }
});
