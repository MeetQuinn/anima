import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { MeetingStore } from '../storage/schema/meeting.store.js';
import { buildWebApp } from '../web/app.js';
import { ZoomService } from '../zoom/zoom.service.js';
import { withAnimaHome } from './anima-home.js';

function meetingId(number: number) {
  return 'mtg_' + number.toString(16).padStart(32, '0');
}

test('Zoom activity lists recent or since-filtered meetings, and reads only saved transcripts', async () => {
  const home = await mkdtemp(join(tmpdir(), 'anima-zoom-activity-'));
  try {
    await withAnimaHome(home, async () => {
      const store = new MeetingStore('nora');
      for (let number = 0; number < 21; number += 1) {
        const endedAt = new Date(Date.UTC(2026, 0, number + 1, 12)).toISOString();
        await store.insert({
          id: meetingId(number), title: `Review ${number}`, transcript: number === 20 ? 'saved' : 'not_saved',
          startedAt: new Date(Date.UTC(2026, 0, number + 1, 11)).toISOString(), endedAt,
        });
      }
      await store.append(meetingId(20), [
        { speaker: 'room', startMs: 1, endMs: 2, text: 'one' },
        { speaker: 'agent', startMs: 3, endMs: 4, text: 'two' },
      ]);

      const zoom = new ZoomService();
      const app = buildWebApp(undefined, zoom);
      try {
        const activity = await app.inject({ method: 'GET', url: '/api/agents/nora/zoom/activity' });
        assert.equal(activity.statusCode, 200, activity.body);
        assert.equal(activity.headers['cache-control'], 'no-store');
        assert.equal(activity.json().active, null);
        assert.equal(activity.json().meetings.length, 20);
        assert.equal(activity.json().meetings[0].id, meetingId(20));
        assert.equal(activity.json().meetings.at(-1).id, meetingId(1));

        const since = await app.inject({
          method: 'GET', url: '/api/agents/nora/zoom/activity?since=2026-01-20T12:00:00.000Z',
        });
        assert.equal(since.statusCode, 200, since.body);
        assert.deepEqual(since.json().meetings.map((meeting: { id: string }) => meeting.id), [meetingId(20), meetingId(19)]);

        const transcript = await app.inject({
          method: 'GET', url: `/api/agents/nora/zoom/meetings/${meetingId(20)}/transcript?offset=1`,
        });
        assert.equal(transcript.statusCode, 200, transcript.body);
        assert.equal(transcript.headers['cache-control'], 'no-store');
        assert.deepEqual(transcript.json().segments.map((segment: { text: string }) => segment.text), ['two']);
        assert.equal(transcript.json().totalSegments, 2);

        assert.equal((await app.inject({
          method: 'GET', url: `/api/agents/nora/zoom/meetings/${meetingId(19)}/transcript`,
        })).statusCode, 404);
        assert.equal((await app.inject({
          method: 'GET', url: `/api/agents/nora/zoom/meetings/not-a-meeting/transcript`,
        })).statusCode, 400);
        assert.equal((await app.inject({
          method: 'GET', url: `/api/agents/nora/zoom/meetings/${meetingId(20)}/transcript?offset=-1`,
        })).statusCode, 400);
        assert.equal((await app.inject({
          method: 'GET', url: '/api/agents/%2E%2E/zoom/activity',
        })).statusCode, 404);
        assert.equal((await app.inject({
          method: 'GET', url: '/api/agents/nora%2F..%2Fash/zoom/activity',
        })).statusCode, 400);
        assert.equal((await app.inject({
          method: 'GET', url: '/api/agents/nora/zoom/activity?since=not-a-date',
        })).statusCode, 400);
      } finally {
        await app.close();
        await zoom.shutdown();
      }
    });
  } finally {
    await rm(home, { force: true, recursive: true });
  }
});

test('Zoom conversations expose only metadata and live text is scoped to the active meeting', async () => {
  const home = await mkdtemp(join(tmpdir(), 'anima-zoom-conversations-'));
  try {
    await withAnimaHome(home, async () => {
      const store = new MeetingStore('nora');
      await store.insert({
        id: meetingId(2), title: 'Finished', transcript: 'saved',
        startedAt: '2026-02-01T10:00:00.000Z', endedAt: '2026-02-01T11:00:00.000Z',
        requests: [{
          id: 'req_' + '2'.repeat(32), createdAt: '2026-02-01T10:30:00.000Z', state: 'result',
          question: 'private question', reply: 'private reply',
        }],
      });
      await store.insert({
        id: meetingId(3), title: 'Current duplicate', transcript: 'not_saved',
        startedAt: '2026-02-02T10:00:00.000Z', endedAt: '2026-02-02T11:00:00.000Z',
      });

      const zoom = new ZoomService();
      const live = {
        meetingId: meetingId(3), segments: [{ speaker: 'room' as const, startMs: 1, endMs: 2, text: 'live room text' }], totalSegments: 1,
      };
      zoom.activity = (agentId) => agentId === 'nora' ? {
        id: meetingId(3), startedAt: '2026-02-02T10:00:00.000Z', state: 'speaking', title: 'Current',
        requests: [{
          id: 'req_' + '3'.repeat(32), createdAt: '2026-02-02T10:30:00.000Z', state: 'pending', question: 'active private question',
        }],
      } : null;
      zoom.liveConversation = (agentId, id) => agentId === 'nora' && id === meetingId(3) ? live : null;
      const app = buildWebApp(undefined, zoom);
      try {
        const conversations = await app.inject({ method: 'GET', url: '/api/agents/nora/zoom/conversations' });
        assert.equal(conversations.statusCode, 200, conversations.body);
        assert.equal(conversations.headers['cache-control'], 'private, no-store');
        assert.deepEqual(conversations.json().map((conversation: { id: string }) => conversation.id), [meetingId(3), meetingId(2)]);
        assert.doesNotMatch(conversations.body, /private question|private reply|requests/);

        const current = await app.inject({ method: 'GET', url: `/api/agents/nora/zoom/meetings/${meetingId(3)}/live` });
        assert.equal(current.statusCode, 200, current.body);
        assert.equal(current.headers['cache-control'], 'private, no-store');
        assert.deepEqual(current.json(), live);
        for (const query of ['', '?name=Alice', '?name=Alice&name=Bob%20Lee']) {
          const faces = await app.inject({ method: 'GET', url: '/api/agents/nora/zoom/faces' + query });
          assert.deepEqual([faces.statusCode, faces.json()], [200, []], query);
        }
        const unavailable = await app.inject({ method: 'GET', url: `/api/agents/nora/zoom/meetings/${meetingId(2)}/live` });
        assert.equal(unavailable.statusCode, 200, unavailable.body);
        assert.equal(unavailable.json(), null);
        assert.equal((await app.inject({
          method: 'GET', url: '/api/agents/nora/zoom/meetings/not-a-meeting/live',
        })).statusCode, 400);
      } finally {
        await app.close();
        await zoom.shutdown();
      }
    });
  } finally {
    await rm(home, { force: true, recursive: true });
  }
});
