import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

import { MeetingCapture, MeetingHistory, newMeetingId, segments } from '../meetings/meeting.service.js';
import { MeetingStore } from '../storage/schema/meeting.store.js';
import { withAnimaHome } from './anima-home.js';

async function fixture(run: (home: string) => Promise<void>) {
  const home = await mkdtemp(join(tmpdir(), 'anima-meeting-'));
  try {
    await withAnimaHome(home, () => run(home));
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

test('Meeting speaker labels keep same-named Zoom participants as separate turns', () => {
  const lines = segments([
    { speaker: 'room', speakerId: 'one', speakerName: 'Alex', startMs: 0, endMs: 20, text: 'first' },
    { speaker: 'room', speakerId: 'two', speakerName: 'Alex', startMs: 25, endMs: 40, text: 'second' },
    { speaker: 'room', speakerId: 'one', speakerName: 'Alex', startMs: 50, endMs: 70, text: 'again' },
    { speaker: 'room', speakerId: 'one', speakerName: 'Alex', startMs: 80, endMs: 100, text: ' together' },
  ]);
  assert.deepEqual(lines.map(({ speakerId, text }) => ({ speakerId, text })), [
    { speakerId: 'one', text: 'first' },
    { speakerId: 'two', text: 'second' },
    { speakerId: 'one', text: 'again together' },
  ]);
});

test('Meeting search combines title and spoken terms across batches and keeps long phrases searchable', () =>
  fixture(async () => {
    const capture = MeetingCapture.admitted('nora', 'Roadmap');
    // A phrase split across both a disk batch and a display segment.
    for (let i = 0; i < 63; i++) {
      capture.receive({ speaker: 'room', startMs: i, endMs: i + 1, text: 'a'.repeat(7) });
    }
    capture.receive({ speaker: 'room', startMs: 63, endMs: 64, text: 'a'.repeat(58) + '上' });
    capture.receive({ speaker: 'room', startMs: 64, endMs: 65, text: '线计划' });
    capture.receive({ speaker: 'agent', startMs: 99, endMs: 100, text: 'Friday' });
    await capture.finish(false);
    const history = new MeetingHistory('nora');
    const result = await history.list({ keywords: ['ROADmap', '上线', 'friday'], limit: 10 });
    assert.equal(result?.meetings.length, 1);
    assert.match(result!.meetings[0]!.match!.text, /上线计划/);
    assert.equal((await history.read(capture.start.id))?.segments.map((part) => part.text).join(''), 'a'.repeat(499) + '上线计划Friday');
    assert.deepEqual((await history.list({ keywords: ['missing', '上线'], limit: 10 }))?.meetings, []);
    assert.equal(await history.list({ before: 'unknown', limit: 5 }), undefined);
  }));

test('The agent CLI lists, filters, pages, searches and reads its own meeting history without a live connection', () =>
  fixture(async (home) => {
    const cli = async (args: string[], agent = 'nora') => {
      const { stdout } = await promisify(execFile)(process.execPath, ['dist/server/cli/anima.js', 'meeting', ...args], {
        env: { ...process.env, ANIMA_HOME: home, ANIMA_AGENT_ID: agent, ANIMA_INBOX_ITEM_ID: '' },
        timeout: 10000,
      });
      return JSON.parse(stdout);
    };
    const old = await new MeetingStore('nora').insert({
      id: newMeetingId(), title: 'Weekly review', transcript: 'not_saved',
      startedAt: '2001-01-01T00:00:00.000Z', endedAt: '2001-01-01T00:30:00.000Z',
    });
    const current = MeetingCapture.admitted('nora', 'Weekly review');
    for (let i = 0; i < 72; i++) {
      current.receive({ speaker: 'room', startMs: i * 2000, endMs: i * 2000 + 100, text: '发版第' + i + '次' });
    }
    const { id } = await current.finish(false);
    const first = await cli(['list', '--limit', '1']);
    assert.equal(first.meetings.length, 1);
    assert.equal(first.nextBefore, id);
    const next = await cli(['list', '--before', id]);
    assert.equal(next.meetings[0].id, old.id);
    assert.equal(next.meetings[0].transcript, 'not_saved');
    assert.deepEqual((await cli(['read', old.id])).segments, []);
    assert.equal((await cli(['search', 'weekly', '--since', '7d'])).meetings.length, 1);
    const result = await cli(['search', 'weekly', '第71次', '--since', '2000-01-01']);
    assert.equal(result.meetings[0].match.text, '发版第71次');
    assert.equal((await cli(['read', id])).nextOffset, 40);
    const part = await cli(['read', id, '--offset', '67', '--limit', '2']);
    assert.equal(part.segments[0].text, '发版第67次');
    assert.equal(part.segments.length, 2);
    assert.equal(part.nextOffset, 69);
    assert.equal((await cli(['read', id, '--all'])).segments.length, 72);
    assert.deepEqual((await cli(['list'], 'ash')).meetings, []);
    await assert.rejects(cli(['read', id], 'ash'), /Meeting ID not found/);
    await assert.rejects(cli(['read', '../nora']));
    await assert.rejects(cli(['search', 'x', '--since', 'nonsense']));
  }));
