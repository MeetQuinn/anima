import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';

import { agentConfigSchema } from '../../shared/agent-config.js';
import { WakeQueueService } from '../inbox/wake-queue.service.js';
import { MeetingCapture, MeetingHistory } from '../meetings/meeting.service.js';
import { buildCodeAgentDeliveryPrompt } from '../runtime/delivery-prompt.js';
import { buildAnimaRuntimeProfile } from '../runtime/standing-prompt.js';
import { MeetingStore } from '../storage/schema/meeting.store.js';
import { defaultServerSettingsService } from '../settings/settings.service.js';
import { AgentStore } from '../storage/schema/agent.store.js';
import { zoomHomeStore } from '../storage/schema/zoom.store.js';
import { buildWebApp } from '../web/app.js';
import { meetingLink } from '../zoom/invite.js';
import { ZoomMedia } from '../zoom/media.js';
import { ZoomService } from '../zoom/zoom.service.js';
import { withAnimaHome } from './anima-home.js';

const link = 'https://work.zoom.us/j/12345678901?pwd=private';
const enabled = { enabled: true, voice: 'bailin' } as const;
const setup = { ...enabled, recallKey: 'recall-private', openAIKey: 'openai-private' };

class Media extends ZoomMedia {
  published: Parameters<ZoomMedia['publish']>[0][] = [];
  override publish(options: Parameters<ZoomMedia['publish']>[0]) {
    this.published.push(options);
    return super.publish(options);
  }
}

async function fixture(body: (env: ReturnType<typeof mocks> & { home: string }) => Promise<void>) {
  const home = await mkdtemp(join(tmpdir(), 'anima-zoom-'));
  try {
    await withAnimaHome(home, async () => {
      for (const id of ['nora', 'ash']) {
        await new AgentStore(id).write(agentConfigSchema(id).parse({ homePath: home, profile: { displayName: id, role: 'Engineer' } }));
      }
      await defaultServerSettingsService.setPublicUrl({ publicUrl: 'https://meet.example.com' });
      const env = mocks();
      try {
        await body({ ...env, home });
      } finally {
        await env.zoom.shutdown();
      }
    });
  } finally {
    await rm(home, { force: true, recursive: true });
  }
}

function mocks() {
  const media = new Media();
  const sessions: Parameters<typeof import('../zoom/live.js').openLive>[0][] = [];
  const calls = { joins: 0, leaves: [] as string[], connects: 0, previews: 0 };
  const control = { status: 'in_waiting_room', brokenRoute: false, failLeave: false, paused: Promise.resolve() };
  const recall = {
    check: async () => true,
    join: async () => {
      const id = 'bot-' + ++calls.joins;
      await control.paused;
      return id;
    },
    status: async () => control.status,
    leave: async (id: string) => {
      calls.leaves.push(id);
      if (control.failLeave) throw Error('recall-private');
    },
  };
  const zoom = new ZoomService(media, {
    createRecall: () => recall,
    checkRoute: async (url) => {
      assert.match(url, /^https:\/\/meet\.example\.com\/webhooks\/zoom\//);
      if (control.brokenRoute) throw Error(url);
    },
    previewVoice: async () => { calls.previews++; return Buffer.from('RIFF'); },
    openLive: async (session) => {
      sessions.push(session);
      const { displayName, role, reason, signal } = session;
      assert.equal(displayName, 'nora');
      assert.equal(role, 'Engineer');
      calls.connects++;
      assert.equal(await reason({ text: 'hello', signal }), 'nora hello');
      return { answer: 'answer', close() {} };
    },
    consultZoomAgent: async ({ agentId, text }) => agentId + ' ' + text,
    pollMs: 5,
  });
  return { zoom, media, control, calls, sessions };
}

async function until(fn: () => boolean | Promise<boolean>) {
  for (let i = 0; i < 250; i++) {
    if (await fn()) return;
    await wait(5);
  }
  assert.fail('Timed out waiting for Zoom state');
}

test('Zoom dashboard setup is per agent, home secrets are shared and private, preview is explicit', () =>
  fixture(async ({ zoom, home, calls }) => {
    const app = buildWebApp(undefined, zoom);
    const url = '/api/agents/nora/zoom';
    try {
      assert.equal((await app.inject({ method: 'GET', url })).json().enabled, false);
      assert.equal((await app.inject({ method: 'GET', url: '/api/agents/missing/zoom' })).statusCode, 404);
      assert.equal((await app.inject({ method: 'PUT', url, payload: enabled })).statusCode, 400);
      const saved = await app.inject({ method: 'PUT', url, payload: setup });
      assert.equal(saved.statusCode, 200, saved.body);
      assert.doesNotMatch(saved.body, /private/);
      assert.equal(saved.json().enabled, true);
      assert.equal(calls.previews, 0);
      const path = join(home, 'zoom.json');
      assert.equal((await stat(path)).mode & 0o777, 0o600);
      const other = await zoom.status('ash');
      assert.ok(other.hasOpenAIKey && other.hasRecallKey && !other.enabled);
      await assert.rejects(zoom.join('ash', link), /Enable/);
      const preview = await app.inject({ method: 'POST', url: url + '/preview', payload: { voice: 'tanyang' } });
      assert.match(String(preview.headers['content-type']), /^audio\/wav/);
      assert.equal(preview.body, 'RIFF');
      assert.equal(calls.previews, 1);
      assert.equal((await app.inject({ method: 'POST', url: url + '/join', payload: { meetingUrl: link } })).statusCode, 400);
      assert.equal(calls.joins, 0);
      const invited = await app.inject({ method: 'POST', url: url + '/join', payload: { meetingUrl: link, consent: true } });
      assert.equal(invited.statusCode, 200);
      assert.doesNotMatch(invited.body, /private|bot-1/);
      assert.doesNotMatch(await readFile(path, 'utf8'), /pwd|12345678901/);
      assert.equal((await app.inject({ method: 'POST', url: url + '/leave' })).json().meeting, null);
      assert.deepEqual(calls.leaves, ['bot-1']);
      await zoom.configure('nora', { ...enabled, enabled: false });
      assert.equal((await zoom.status('nora')).enabled, false);
    } finally {
      await app.close();
    }
  }));

test('One meeting per agent even on simultaneous requests, agents can join independently', () =>
  fixture(async ({ zoom, calls }) => {
    await zoom.configure('nora', setup);
    await zoom.configure('ash', enabled);
    const result = await Promise.allSettled([zoom.join('nora', link), zoom.join('nora', link)]);
    assert.equal(result.filter((item) => item.status === 'fulfilled').length, 1);
    assert.equal(calls.joins, 1);
    await assert.rejects(zoom.configure('ash', setup), /all meetings/);
    await zoom.join('ash', link);
    await assert.rejects(zoom.configure('nora', { ...enabled, enabled: false }), /Leave/);
    await zoom.leave('nora');
    assert.ok((await zoom.status('ash')).meeting);
    await zoom.shutdown();
    assert.deepEqual(calls.leaves, ['bot-1', 'bot-2']);
    assert.deepEqual((await zoomHomeStore.read()).bots, []);
  }));

test('Permission gates the live connection, reasoning keeps the agent identity, revocation tears down media', () =>
  fixture(async ({ zoom, media, calls, control }) => {
    await zoom.configure('nora', setup);
    await zoom.join('nora', link);
    const stream = media.published[0]!;
    assert.equal(stream.canSend(), false);
    control.status = 'in_call_not_recording';
    await until(async () => (await zoom.status('nora')).meeting?.state === 'waiting_permission');
    await assert.rejects(async () => stream.connect('offer'), /permission/);
    assert.equal(calls.connects, 0);
    control.status = 'in_call_recording';
    await until(() => stream.canSend());
    assert.equal((await stream.connect('offer')).answer, 'answer');
    stream.onEvent('peer-ready');
    assert.equal((await zoom.status('nora')).meeting?.state, 'speaking');
    control.status = 'in_call_not_recording';
    await until(async () => !(await zoom.status('nora')).meeting);
    assert.ok(stream.signal.aborted && !stream.canSend());
    assert.match((await zoom.status('nora')).lastError!, /revoked/);
    assert.deepEqual(calls.leaves, ['bot-1']);
  }));

test('Cancel during Recall creation leaves the late bot exactly once and revokes its links immediately', () =>
  fixture(async ({ zoom, media, calls, control }) => {
    await zoom.configure('nora', setup);
    let resume!: () => void;
    control.paused = new Promise<void>((resolve) => { resume = resolve; });
    const joinResult = assert.rejects(zoom.join('nora', link), /cancelled/);
    await until(() => calls.joins === 1);
    const leaving = [zoom.leave('nora'), zoom.leave('nora')];
    assert.ok(media.published[0]!.signal.aborted);
    resume();
    await Promise.all([joinResult, ...leaving]);
    assert.deepEqual(calls.leaves, ['bot-1']);
    assert.equal((await zoom.status('nora')).meeting, null);
  }));

test('Broken media forwarding never creates a bot, terminal states release the slot and failed departures keep it', () =>
  fixture(async ({ zoom, calls, control }) => {
    await zoom.configure('nora', setup);
    control.brokenRoute = true;
    await assert.rejects(zoom.join('nora', link), /unreachable/);
    assert.equal(calls.joins, 0);
    control.brokenRoute = false;
    control.status = 'done';
    await zoom.join('nora', link);
    await until(async () => !(await zoom.status('nora')).meeting);
    assert.equal(calls.leaves.length, 0);
    control.failLeave = true;
    control.status = 'recording_permission_denied';
    await zoom.join('nora', link);
    await until(async () => (await zoom.status('nora')).meeting?.state === 'leave_failed');
    await assert.rejects(zoom.join('nora', link), /Already/);
    control.failLeave = false;
    assert.equal((await zoom.leave('nora')).meeting, null);
    assert.deepEqual(calls.leaves, ['bot-2', 'bot-2']);
  }));

test('After a restart, the dashboard retires only the saved bot and never silently rejoins', () =>
  fixture(async ({ zoom, calls }) => {
    await zoom.configure('nora', setup);
    await zoomHomeStore.update((home) => ({
      ...home, bots: [{ agentId: 'nora', startedAt: new Date().toISOString(), id: 'orphan' }],
    }));
    await zoom.retireInterruptedMeetings();
    assert.deepEqual(calls.leaves, ['orphan']);
    assert.deepEqual((await zoomHomeStore.read()).bots, []);
    assert.equal(calls.joins, 0);
  }));

test('Meeting links are validated independently of how an agent found them', () => {
  assert.equal(meetingLink(link), link);
  assert.equal(meetingLink('https://zoom.us/my/agent'), 'https://zoom.us/my/agent');
  for (const bad of ['https://zoom.us.bad.org/j/123456789', 'http://zoom.us/j/123456789', 'https://user@zoom.us/j/123456789', 'https://zoom.us/settings']) {
    assert.throws(() => meetingLink(bad));
  }
});

test('A Zoom-only agent receives a question through its normal worker and returns only its spoken reply', () =>
  fixture(async ({ home, zoom }) => {
    const { AgentRuntimeWorker } = await import('../runtime/runtime-worker.js');
    const { isAgentRunnable } = await import('../agents/agent-config-ops.js');
    const { consultZoomAgent } = await import('../zoom/consult.service.js');
    const { zoomReplyStore } = await import('../storage/schema/zoom.store.js');
    await zoom.configure('nora', setup);
    assert.ok(isAgentRunnable(await new AgentStore('nora').read()));
    const queue = new WakeQueueService('nora');
    let received = '';
    const worker = new AgentRuntimeWorker({
      agentId: 'nora', homePath: home, stateDir: home, queue,
      agentRuntime: {
        kind: 'mock',
        run: async ({ prompt }) => {
          received = prompt;
          return { text: '<zoom_reply>我查到了。</zoom_reply>' };
        },
        appendToActiveRun: async () => ({ accepted: false }),
      },
    });
    const abort = new AbortController();
    const answer = consultZoomAgent({ agentId: 'nora', text: '请查一下', signal: abort.signal });
    try {
      await until(async () => (await queue.list()).length > 0);
      await worker.drainOnce();
      assert.match(received, /请查一下/);
      assert.equal(await answer, '我查到了。');
      assert.deepEqual(await zoomReplyStore('nora').read(), {});
      assert.equal((await queue.list()).length, 0);
    } finally {
      abort.abort();
      await answer.catch(() => undefined);
      await worker.close();
    }
  }));

test('Superseded questions are withdrawn and late results cannot reach a subsequent call', () =>
  fixture(async () => {
    const { consultZoomAgent, settleZoomConsult } = await import('../zoom/consult.service.js');
    const { zoomReplyStore } = await import('../storage/schema/zoom.store.js');
    const queue = new WakeQueueService('nora');
    const abort = new AbortController();
    const cancelled = assert.rejects(consultZoomAgent({ agentId: 'nora', text: 'first', signal: abort.signal }), { name: 'AbortError' });
    await until(async () => (await queue.list()).length === 1);
    const first = (await queue.list())[0]!;
    abort.abort();
    await cancelled;
    assert.equal((await queue.list()).length, 0);
    await settleZoomConsult('nora', first.id, '<zoom_reply>late</zoom_reply>');
    assert.deepEqual(await zoomReplyStore('nora').read(), {});
  }));

test('The real agent CLI can join with a discovered link and observes dashboard changes through the same host', () =>
  fixture(async ({ zoom, home, calls, media, control, sessions }) => {
    const { execFile } = await import('node:child_process');
    const { startZoomBridge } = await import('../zoom/bridge.js');
    const { isFirstClassAnimaCliCommand } = await import('../activities/format.js');
    const { activityServiceForAgent } = await import('../activities/activity.service.js');
    const stop = await startZoomBridge((id, url, options) => zoom.join(id, url, options), (id) => zoom.status(id));
    const cli = (args: string[], stdin?: string) => new Promise<string>((resolve, reject) => {
      const child = execFile(process.execPath, ['dist/server/cli/anima.js', 'zoom', ...args], {
        env: { ...process.env, ANIMA_HOME: home, ANIMA_AGENT_ID: 'nora', ANIMA_INBOX_ITEM_ID: '' },
        timeout: 8000,
      }, (error, stdout, stderr) => error ? reject(new Error(stderr)) : resolve(stdout));
      child.stdin!.end(stdin);
    });
    try {
      assert.match(await cli(['status']), /disabled/);
      await zoom.configure('nora', setup);
      const invite = { meetingUrl: link, title: '产品周会', context: '讨论 Zoom 的首版目标' };
      await assert.rejects(cli(['join', '--stdin'], JSON.stringify({ ...invite, saveTranscript: true })), /--save-transcript/);
      assert.match(await cli(['join', '--stdin', '--save-transcript'], JSON.stringify(invite)), /joining/);
      assert.match(await cli(['status']), /waiting_room/);
      await assert.rejects(cli(['join', link]), /Already in a Zoom meeting/);
      assert.equal(calls.joins, 1);
      control.status = 'in_call_recording';
      await until(() => media.published[0]!.canSend());
      await media.published[0]!.connect('offer');
      assert.deepEqual(sessions[0]!.meeting, { title: invite.title, context: invite.context, saveTranscript: true });
      assert.doesNotMatch(await readFile(join(home, 'zoom.json'), 'utf8'), /首版目标|pwd=|12345678901/);
      await zoom.leave('nora');
      assert.match(await cli(['status']), /no active meeting/);
      const [meeting] = await new MeetingStore('nora').list();
      assert.equal(meeting?.title, invite.title);
      assert.equal(meeting?.transcript, 'unavailable');
      assert.ok(isFirstClassAnimaCliCommand('anima zoom join ' + link));
      const rows = await activityServiceForAgent('nora').readAll();
      assert.ok(rows.some((row) => row.payload?.effect === 'zoom.join'));
      assert.doesNotMatch(JSON.stringify(rows), /12345678901|private|首版目标|产品周会/);
    } finally {
      await stop();
    }
  }));

test('Only admitted calls create records. Each invitation needs its own consent even for the same Zoom link', () =>
  fixture(async ({ zoom, media, sessions, control, home }) => {
    const queue = new WakeQueueService('nora');
    const history = new MeetingHistory('nora');
    await zoom.configure('nora', setup);
    await zoom.join('nora', link, { title: 'Lobby', saveTranscript: true });
    await zoom.leave('nora');
    assert.deepEqual((await history.list({ limit: 10 }))?.meetings, []);
    assert.deepEqual(await queue.list(), []);

    control.status = 'in_call_recording';
    await zoom.join('nora', link, { title: '设计周会', context: 'brief only', saveTranscript: true });
    const stream = media.published[1]!;
    await until(() => stream.canSend());
    await stream.connect('offer');
    const send = sessions[0]!.onTranscript!;
    send({ speaker: 'room', startMs: 100, endMs: 300, text: '确认日期' });
    send({ speaker: 'agent', startMs: 250, endMs: 450, text: '我查一下。' });
    send({ speaker: 'room', startMs: 300, endMs: 450, text: '了吗？' });
    control.failLeave = true;
    await zoom.leave('nora');
    assert.equal((await zoom.status('nora')).meeting?.state, 'leave_failed');
    assert.deepEqual(await queue.list(), []);
    assert.deepEqual((await history.list({ limit: 10 }))?.meetings, []);
    send({ speaker: 'room', startMs: 900, endMs: 990, text: 'late' });
    control.failLeave = false;
    await Promise.all([zoom.leave('nora'), zoom.leave('nora')]);
    const events = await queue.list();
    assert.equal(events.length, 1);
    const notice = events[0]!;
    assert.equal(notice.kind, 'meeting_ended');
    const prompt = buildCodeAgentDeliveryPrompt(notice);
    assert.match(prompt, /No summary/);
    assert.match(prompt, /设计周会/);
    assert.doesNotMatch(JSON.stringify(events), /确认日期|查一下|late|brief only|private|12345678901/);
    assert.equal(notice.meeting.transcript, 'saved');
    const { id } = notice.meeting;
    const record = await history.read(id);
    assert.deepEqual(record?.segments, [
      { speaker: 'room', startMs: 100, endMs: 450, text: '确认日期了吗？' },
      { speaker: 'agent', startMs: 250, endMs: 450, text: '我查一下。' },
    ]);
    const dir = join(home, 'agents', 'nora', 'meetings');
    for (const filename of ['index.json', id + '.jsonl']) {
      assert.equal((await stat(join(dir, filename))).mode & 0o777, 0o600);
      assert.doesNotMatch(await readFile(join(dir, filename), 'utf8'), /brief only|12345678901|private|late/);
    }
    await zoom.join('nora', link, { title: '设计周会' });
    const second = media.published[2]!;
    await until(() => second.canSend());
    await second.connect('offer');
    sessions[1]!.onTranscript!({ speaker: 'room', startMs: 0, endMs: 30, text: 'not consented' });
    control.status = 'done';
    await until(async () => !(await zoom.status('nora')).meeting);
    const page = (await history.list({ limit: 10 }))!;
    assert.equal(page.meetings.length, 2);
    const last = page.meetings[0]!;
    assert.notEqual(last.id, id);
    assert.equal(last.transcript, 'not_saved');
    assert.deepEqual((await history.read(last.id))!.segments, []);
    await assert.rejects(stat(join(dir, last.id + '.jsonl')), { code: 'ENOENT' });
    assert.equal((await queue.list()).length, 2);
    assert.deepEqual(await new WakeQueueService('ash').list(), []);
    assert.equal(await new MeetingHistory('ash').read(id), undefined);
  }));

test('Restart publishes only recovered speech as partial, with one notification if recovery repeats', () =>
  fixture(async ({ zoom, calls }) => {
    await zoom.configure('nora', setup);
    const { start } = MeetingCapture.admitted('nora', 'Interrupted', true);
    const store = new MeetingStore('nora');
    await store.append(start.id, [{ speaker: 'agent', startMs: 1, endMs: 2, text: 'already saved' }]);
    for (let i = 0; i < 2; i++) {
      await zoomHomeStore.update((home) => ({
        ...home, bots: [{ agentId: 'nora', startedAt: start.startedAt, id: 'orphan', meeting: start }],
      }));
      await zoom.retireInterruptedMeetings();
    }
    assert.equal(calls.joins, 0);
    assert.equal((await store.list()).length, 1);
    const result = await new MeetingHistory('nora').read(start.id);
    assert.equal(result?.meeting.transcript, 'partial');
    assert.equal(result?.segments[0]?.text, 'already saved');
    assert.equal((await new WakeQueueService('nora').list()).length, 1);
  }));

test('Zoom tools are discoverable independently of Linear, including history after Zoom is disabled', () => {
  const render = (zoom: boolean, linear: boolean) => buildAnimaRuntimeProfile({
    displayName: 'Nora', transports: { slack: false, feishu: false, zoom, linear },
  });
  const enabled = render(true, false);
  assert.match(enabled, /anima zoom join/);
  assert.match(enabled, /--save-transcript/);
  assert.doesNotMatch(enabled, /### Linear/);
  const disabled = render(false, true);
  assert.match(disabled, /### Linear/);
  assert.doesNotMatch(disabled, /anima zoom join/);
  assert.match(disabled, /anima meeting search/);
});
