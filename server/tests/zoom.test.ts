import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';

import { agentConfigSchema } from '../../shared/agent-config.js';
import { zoomVoices } from '../../shared/zoom-voices.js';
import { ZoomSettingsRequest } from '../../shared/zoom.js';
import { activityServiceForAgent } from '../activities/activity.service.js';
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
import { fetchOwnVoice } from '../zoom/own-voice.js';
import { ZoomService } from '../zoom/zoom.service.js';
import { makeSlackEvent } from './helpers/slack.js';
import { withAnimaHome } from './anima-home.js';
import { fakeChrome } from './helpers/chrome.js';

const link = 'https://work.zoom.us/j/12345678901?pwd=private';
const enabled = { enabled: true, voice: 'bailin' } as const;
const felix = { id: 'voice_felix1', name: 'Felix', prompt: 'Clear and friendly.' };
const keys = { recall: { key: 'recall-private', region: 'us-east-1' }, openAI: { key: 'openai-private' } } as const;

class Media extends ZoomMedia {
  published: Parameters<ZoomMedia['publish']>[0][] = [];
  override publish(options: Parameters<ZoomMedia['publish']>[0]) {
    this.published.push(options);
    return super.publish(options);
  }
}

async function fixture(body: (env: ReturnType<typeof mocks> & { home: string }) => Promise<void>, { withKeys = true } = {}) {
  const home = await mkdtemp(join(tmpdir(), 'anima-zoom-'));
  try {
    await withAnimaHome(home, async () => {
      for (const id of ['nora', 'ash']) {
        await new AgentStore(id).write(agentConfigSchema(id).parse({ homePath: home, profile: { displayName: id, role: 'Engineer' } }));
      }
      await defaultServerSettingsService.setPublicUrl({ publicUrl: 'https://meet.example.com' });
      const env = mocks();
      if (withKeys) await env.zoom.saveApiKeys(keys);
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
  const updates: [string, string, string?][] = [];
  const audiences: string[] = [];
  const people: string[][] = [];
  const calls = { chat: [] as string[][], presentations: [] as string[], stops: [] as string[], joins: 0, leaves: [] as string[], connects: 0 };
  // How Recall reports a bot that was in the call when it was told to leave, and how many checks late.
  const exit = { subCode: 'bot_received_leave_call', late: 0 };
  const control = { exit, status: 'in_waiting_room', subCode: undefined as string | undefined, brokenRoute: false, failLeave: false, failUpdate: false, refused: false, checking: Promise.resolve(), paused: Promise.resolve(), acknowledged: Promise.resolve() };
  const recall = {
    check: async () => { await control.checking; if (control.refused) throw Error('recall-private'); return true; },
    join: async () => {
      const id = 'bot-' + ++calls.joins;
      await control.paused;
      return id;
    },
    status: async (id: string) => {
      if (!calls.leaves.includes(id) || control.failLeave || ['call_ended', 'done', 'fatal'].includes(control.status)) {
        return { code: control.status, subCode: control.subCode };
      }
      if (exit.late-- > 0) return { code: control.status, subCode: undefined };
      return { code: 'call_ended', subCode: exit.subCode };
    },
    sendChat: async (id: string, text: string, to: string) => {
      if (control.refused) throw Error('recall-private');
      calls.chat.push([id, text, to]);
    },
    present: async (id: string) => { calls.presentations.push(id); },
    stopPresenting: async (id: string) => { calls.stops.push(id); },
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
    openLive: async (session) => {
      sessions.push(session);
      const { displayName, role } = session;
      assert.equal(displayName, 'nora');
      assert.equal(role, 'Engineer');
      calls.connects++;
      let quiet = false;
      return {
        answer: 'answer', close() {}, flush() {}, afterWords: run => run(), setQuiet: on => { if (on !== quiet) updates.push(['quiet', String(quiet = on)]); }, setSpeakerSignal() {},
        setAudience: mode => { audiences.push(mode); },
        setPeople: names => { people.push(names); },
        setSharing: (sharing, seen) => { updates.push(['sharing', String(sharing), String(seen)]); },
        update: async (kind, text, id) => {
          if (control.failUpdate) throw Error('voice unavailable');
          updates.push([kind, text, id]);
          await control.acknowledged;
        },
      };
    },
    fetchOwnVoice: async (apiKey, id) => { assert.deepEqual([apiKey, id], ['openai-private', felix.id]); return felix; },
    pollMs: 5,
  });
  return { zoom, media, control, calls, sessions, updates, audiences, people };
}

async function until(fn: () => boolean | Promise<boolean>) {
  for (let i = 0; i < 250; i++) {
    if (await fn()) return;
    await wait(5);
  }
  assert.fail('Timed out waiting for Zoom state');
}

test('Zoom publishes the same connected avatar as the web app for each agent', () =>
  fixture(async ({ zoom, media }) => {
    for (const id of ['nora', 'ash']) {
      await new AgentStore(id).update(agent => ({
        ...agent,
        slack: { ...agent.slack, botToken: 'xoxb-test', appToken: 'xapp-test', avatarUrl: 'https://example.test/slack.png' },
        feishu: { ...agent.feishu, appId: 'app', appSecret: id === 'nora' ? 'secret' : '', avatarUrl: 'https://example.test/feishu.png' },
      }));
      await zoom.configure(id, enabled);
      await zoom.join(id, link);
    }
    assert.deepEqual(media.published.map(page => page.avatarUrl), ['https://example.test/feishu.png', 'https://example.test/slack.png']);
  }));

test('Every built-in Zoom voice can be configured by its API name', () => {
  assert.equal(new Set(zoomVoices.map(voice => voice.id)).size, 48);
  for (const { id } of zoomVoices) {
    assert.equal(ZoomSettingsRequest.parse({ enabled: true, voice: id }).voice, id);
  }
  assert.equal(ZoomSettingsRequest.safeParse({ enabled: true, voice: 'unknown' }).success, false);
});

test('Selecting a voice only edits this enabled agent and leaves shared credentials and permissions alone', () =>
  fixture(async ({ zoom, calls, home }) => {
    await zoom.configure('nora', { ...enabled, receiveScreen: true, receiveCamera: true, localPresentation: 'windows' });
    const config = new AgentStore('nora');
    const before = await config.read();
    const secrets = await readFile(join(home, 'zoom.json'), 'utf8');
    await assert.rejects(zoom.setVoice('ash', 'nuri'), /Enable/);
    await zoom.setVoice('nora', 'luciernaga');
    assert.deepEqual(await config.read(), { ...before, zoom: { ...before.zoom, voice: 'luciernaga' } });
    const result = await zoom.configure('nora', { enabled: true, receiveCamera: false });
    assert.equal(result.voice, 'luciernaga');
    assert.equal(result.receiveCamera, false);
    assert.equal((await zoom.status('ash')).enabled, false);
    assert.equal((await zoom.status('ash')).voice, 'marin');
    assert.equal(await readFile(join(home, 'zoom.json'), 'utf8'), secrets);
    assert.equal(calls.joins, 0);
  }));

test('An own voice speaks on the next call, keeps a built-in one to fall back on, and gives way to a built-in choice', () =>
  fixture(async ({ zoom, media, control, sessions }) => {
    await zoom.configure('nora', enabled);
    await zoom.setVoice('nora', felix.id);
    const chosen = await zoom.status('nora');
    assert.deepEqual([chosen.voice, chosen.ownVoice], ['bailin', felix]);
    assert.deepEqual((await zoom.configure('nora', { enabled: true, receiveScreen: true })).ownVoice, felix);

    control.status = 'in_call_recording';
    await zoom.join('nora', link);
    await until(() => media.published[0]!.canSend());
    await media.published[0]!.connect('offer');
    assert.deepEqual([sessions[0]!.voice, sessions[0]!.ownVoice], ['bailin', felix]);

    await zoom.setVoice('nora', 'meridian');
    const status = await zoom.status('nora');
    assert.deepEqual([status.voice, status.ownVoice], ['meridian', undefined]);
    await zoom.setVoice('nora', felix.id);
    await zoom.leave('nora');
    const configured = await zoom.configure('nora', { enabled: true, voice: 'bailin' });
    assert.deepEqual([configured.voice, configured.ownVoice], ['bailin', undefined]);
  }));

test('An own voice is looked up in the OpenAI account of the key, and a refusal says what to do', async () => {
  const lookUp = (response: Response) => fetchOwnVoice('openai-private', felix.id, async (url, init) => {
    assert.equal(url, 'https://api.openai.com/v1/audio/voices/voice_felix1');
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer openai-private');
    return response;
  });
  assert.deepEqual(await lookUp(Response.json({ ...felix, object: 'audio.voice', type: 'prompt' })), felix);
  await assert.rejects(lookUp(new Response('', { status: 404 })), /not in the OpenAI account/);
  await assert.rejects(lookUp(new Response('', { status: 403 })), /Allow Voices/);
  await assert.rejects(lookUp(new Response('', { status: 500 })), /Try again/);
});

test('Zoom dashboard setup is per agent, home secrets are shared and private', () =>
  fixture(async ({ zoom, home, calls }) => {
    const app = buildWebApp(undefined, zoom);
    const url = '/api/agents/nora/zoom';
    try {
      assert.equal((await app.inject({ method: 'GET', url })).json().enabled, false);
      assert.equal((await app.inject({ method: 'GET', url: '/api/agents/missing/zoom' })).statusCode, 404);
      assert.equal((await app.inject({ method: 'PUT', url, payload: enabled })).statusCode, 400);
      const keysUrl = '/api/settings/api-keys';
      assert.deepEqual((await app.inject({ method: 'GET', url: keysUrl })).json(), { recall: null, openAI: false });
      assert.equal((await app.inject({ method: 'PUT', url: keysUrl, payload: {} })).statusCode, 400);
      assert.equal((await app.inject({ method: 'PUT', url: keysUrl, payload: { recall: { key: 'recall-private' } } })).statusCode, 400);
      const openAI = await app.inject({ method: 'PUT', url: keysUrl, payload: { openAI: keys.openAI } });
      assert.deepEqual(openAI.json(), { recall: null, openAI: true });
      assert.equal((await app.inject({ method: 'PUT', url, payload: enabled })).statusCode, 400);
      const recall = await app.inject({ method: 'PUT', url: keysUrl, payload: { recall: keys.recall } });
      assert.deepEqual(recall.json(), { recall: { region: 'us-east-1' }, openAI: true });
      const saved = await app.inject({ method: 'PUT', url, payload: enabled });
      assert.equal(saved.statusCode, 200, saved.body);
      assert.doesNotMatch(saved.body, /private/);
      assert.equal(saved.json().enabled, true);
        const path = join(home, 'zoom.json');
      assert.equal((await stat(path)).mode & 0o777, 0o600);
      const other = await zoom.status('ash');
      assert.ok(other.hasOpenAIKey && other.hasRecallKey && !other.enabled);
      await assert.rejects(zoom.join('ash', link), /Enable/);
      assert.equal((await app.inject({ method: 'POST', url: url + '/join', payload: { meetingUrl: link } })).statusCode, 400);
      assert.equal((await app.inject({ method: 'POST', url: url + '/join', payload: { meetingUrl: link, consent: true, saveTranscript: false } })).statusCode, 400);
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
  }, { withKeys: false }));

test('A key Recall refuses is not saved, and neither is one given while another is being saved', () =>
  fixture(async ({ zoom, control }) => {
    const before = await zoomHomeStore.read();
    const other = { recall: { key: 'recall-other', region: 'eu-central-1' }, openAI: { key: 'openai-other' } } as const;
    control.refused = true;
    await assert.rejects(zoom.saveApiKeys(other), (error: Error) => /Could not verify the Recall key/.test(error.message) && !/private|other/.test(error.message));
    assert.deepEqual(await zoomHomeStore.read(), before);

    control.refused = false;
    let checked = () => {};
    control.checking = new Promise<void>((resolve) => { checked = resolve; });
    const first = zoom.saveApiKeys(other);
    await assert.rejects(zoom.saveApiKeys(keys), /being saved/);
    checked();
    assert.deepEqual(await first, { recall: { region: 'eu-central-1' }, openAI: true });
    assert.equal((await zoomHomeStore.read()).recallKey, 'recall-other');
  }));

test('Homes with no Zoom setup create no local bridge or worker events. First enable starts it without restarting the dashboard', () =>
  fixture(async () => {
    const events: string[] = [];
    const zoom = new ZoomService(undefined, {
      openBridge: async () => {
        events.push('open');
        return async () => { events.push('closed'); };
      },
    });
    await zoom.retireInterruptedMeetings();
    await zoom.configure('nora', { ...enabled, enabled: false });
    await assert.rejects(zoom.join('nora', link), /Enable/);
    assert.deepEqual(events, []);
    assert.deepEqual(await new WakeQueueService('nora').list(), []);
    await zoomHomeStore.update(home => ({ ...home, recallKey: 'test-recall', openAIKey: 'test-openai' }));
    await zoom.configure('nora', enabled);
    await zoom.configure('ash', enabled);
    assert.deepEqual(events, ['open']);
    await zoom.shutdown();
    assert.deepEqual(events, ['open', 'closed']);
  }, { withKeys: false }));

test('One meeting per agent even on simultaneous requests, agents can join independently', () =>
  fixture(async ({ zoom, calls }) => {
    await zoom.configure('nora', enabled);
    await zoom.configure('ash', enabled);
    const result = await Promise.allSettled([zoom.join('nora', link), zoom.join('nora', link)]);
    assert.equal(result.filter((item) => item.status === 'fulfilled').length, 1);
    assert.equal(calls.joins, 1);
    await assert.rejects(zoom.saveApiKeys(keys), /all meetings/);
    await zoom.join('ash', link, { title: 'Standup' });
    assert.equal(zoom.activity('ash')?.title, 'Standup');
    await assert.rejects(zoom.configure('nora', { ...enabled, enabled: false }), /Leave/);
    await zoom.leave('nora');
    assert.ok((await zoom.status('ash')).meeting);
    await zoom.shutdown();
    assert.deepEqual(calls.leaves, ['bot-1', 'bot-2']);
    assert.deepEqual((await zoomHomeStore.read()).bots, []);
  }));

test('Permission gates the live connection, reasoning keeps the agent identity, revocation tears down media', () =>
  fixture(async ({ zoom, media, calls, control }) => {
    await zoom.configure('nora', enabled);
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
    const queue = new WakeQueueService('nora');
    assert.deepEqual(await queue.list(), []);
    stream.onEvent('peer-ready');
    stream.onEvent('peer-ready');
    await until(async () => (await queue.list()).length === 1);
    assert.equal((await queue.list())[0]?.kind, 'meeting_joined');
    assert.equal((await zoom.status('nora')).meeting?.state, 'speaking');
    control.status = 'in_call_not_recording';
    await until(async () => !(await zoom.status('nora')).meeting);
    assert.ok(stream.signal.aborted && !stream.canSend());
    assert.match((await zoom.status('nora')).lastError!, /revoked/);
    assert.deepEqual(calls.leaves, ['bot-1']);
  }));

test('Cancel during Recall creation leaves the late bot exactly once and revokes its links immediately', () =>
  fixture(async ({ zoom, media, calls, control }) => {
    await zoom.configure('nora', enabled);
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
    const queue = new WakeQueueService('nora');
    await zoom.configure('nora', enabled);
    control.brokenRoute = true;
    await assert.rejects(zoom.join('nora', link), /unreachable/);
    assert.equal(calls.joins, 0);
    assert.deepEqual(await queue.list(), []);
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
    const failed = (await queue.list()).filter(item => item.kind === 'meeting_join_failed');
    assert.equal(failed.length, 2);
    assert.ok(failed.some(item => item.reason.includes('permission for live audio')));
  }));

test('A definitive failure after accepting a Zoom join wakes the agent once', () =>
  fixture(async ({ zoom, control }) => {
    await zoom.configure('nora', enabled);
    await zoom.join('nora', link, { title: 'Design review', context: 'Brief for the room only' });
    const queue = new WakeQueueService('nora');
    await until(async () => (await zoom.status('nora')).meeting?.state === 'waiting_room');
    assert.deepEqual(await queue.list(), []);

    control.status = 'fatal';
    await until(async () => !(await zoom.status('nora')).meeting);
    const notices = await queue.list();
    assert.equal(notices.length, 1);
    assert.doesNotMatch(JSON.stringify(notices), /Brief for the room only|12345678901|pwd=/);
    const [notice] = notices;
    assert.equal(notice?.kind, 'meeting_join_failed');
    assert.equal(notice?.meeting.title, 'Design review');
    assert.match(notice.reason, /could not join/i);
    const prompt = buildCodeAgentDeliveryPrompt(notice);
    assert.match(prompt, /couldn't join this Zoom meeting/i);
    assert.match(prompt, /let the inviter know/i);
  }));

for (const [code, subCode, expected] of [
  ['call_ended', 'timeout_exceeded_waiting_room', /timed out in the Zoom waiting room/i],
  ['call_ended', 'bot_kicked_from_waiting_room', /host removed you from the Zoom waiting room/i],
  ['call_ended', 'meeting_not_started', /had not started/i],
  ['fatal', 'meeting_not_started', /had not started/i],
  ['call_ended', 'call_ended_by_host', /host ended the Zoom meeting/i],
  ['call_ended', 'unrecognized-provider-value', /connection closed/i],
  ['call_ended', undefined, /connection closed/i],
  ['done', undefined, /connection closed/i],
] as const) {
  test(`Zoom explains a failed join for ${code} / ${subCode ?? 'no sub-code'}`, () =>
    fixture(async ({ zoom, control, calls }) => {
      await zoom.configure('nora', enabled);
      await zoom.join('nora', link);
      await until(async () => (await zoom.status('nora')).meeting?.state === 'waiting_room');
      control.subCode = subCode;
      control.status = code;
      await until(async () => !(await zoom.status('nora')).meeting);
      const notices = await new WakeQueueService('nora').list();
      assert.equal(notices.length, 1);
      const [notice] = notices;
      assert.equal(notice?.kind, 'meeting_join_failed');
      assert.match(notice.reason, expected);
      assert.equal((await zoom.status('nora')).lastError, notice.reason);
      assert.ok(buildCodeAgentDeliveryPrompt(notice).includes(notice.reason));
      assert.doesNotMatch(notice.reason, /unrecognized-provider-value/);
      assert.deepEqual(await new MeetingStore('nora').list(), []);
      assert.deepEqual(calls.leaves, []);
    }));
}

test('A voice connection failure after admission reports joining failure instead of a meeting end', () =>
  fixture(async ({ zoom, media, control }) => {
    await zoom.configure('nora', enabled);
    control.status = 'in_call_recording';
    await zoom.join('nora', link, { title: 'Architecture review' });
    const stream = media.published[0]!;
    await until(() => stream.canSend());
    await stream.connect('offer');

    control.status = 'in_waiting_room';
    await until(async () => !(await zoom.status('nora')).meeting);
    const items = await new WakeQueueService('nora').list();
    assert.equal(items.length, 1);
    assert.equal(items[0]?.kind, 'meeting_join_failed');
    assert.match(items[0].reason, /returned to the waiting room/i);
    const [record] = await new MeetingStore('nora').list();
    assert.equal(record?.id, items[0].meeting.id);
  }));

test('A terminal Zoom exit after voice connection remains a normal meeting end', () =>
  fixture(async ({ zoom, media, control }) => {
    await zoom.configure('nora', enabled);
    control.status = 'in_call_recording';
    await zoom.join('nora', link);
    const stream = media.published[0]!;
    await until(() => stream.canSend());
    assert.equal((await zoomHomeStore.read()).bots[0]?.pendingJoin, undefined);
    await stream.connect('offer');
    stream.onEvent('peer-ready');
    await until(async () => (await new WakeQueueService('nora').list()).some(item => item.kind === 'meeting_joined'));

    control.status = 'call_ended';
    await until(async () => !(await zoom.status('nora')).meeting);
    assert.deepEqual((await new WakeQueueService('nora').list()).map(item => item.kind), ['meeting_ended']);
    assert.match((await zoom.status('nora')).lastError ?? '', /without any transcript text/);
  }));

type Fixture = Parameters<Parameters<typeof fixture>[0]>[0];

async function joinAndSpeak({ zoom, media, control }: Fixture) {
  await zoom.configure('nora', enabled);
  control.status = 'in_call_recording';
  await zoom.join('nora', link);
  const stream = media.published[0]!;
  await until(() => stream.canSend());
  await stream.connect('offer');
  stream.onEvent('peer-ready');
  await until(async () => (await zoom.status('nora')).meeting?.state === 'speaking');
  return stream;
}

// The only notice left once the agent is out of the call.
async function endNotice({ zoom }: Pick<Fixture, 'zoom'>) {
  await until(async () => !(await zoom.status('nora')).meeting);
  const items = await new WakeQueueService('nora').list();
  assert.deepEqual(items.map(item => item.kind), ['meeting_ended']);
  const [notice] = items;
  assert.ok(notice?.kind === 'meeting_ended');
  return { notice, prompt: buildCodeAgentDeliveryPrompt(notice) };
}

for (const [subCode, expected] of [
  ['call_ended_by_host', 'The host ended the meeting.'],
  ['timeout_exceeded_everyone_left', 'Everyone else had left.'],
  ['bot_kicked_from_call', 'The host removed you from the meeting.'],
  ['unrecognized-provider-value', undefined],
  [undefined, undefined],
] as const) {
  test(`An agent hears why Zoom ended its visit: ${subCode ?? 'no sub-code'}`, () =>
    fixture(async (env) => {
      await joinAndSpeak(env);
      env.control.subCode = subCode;
      env.control.status = 'call_ended';
      const { notice, prompt } = await endNotice(env);
      assert.equal(notice.reason, expected);
      assert.equal(notice.cutOff, undefined);
      assert.match(prompt, /^You are no longer in this Zoom meeting\./);
      if (expected) assert.ok(prompt.includes(expected));
      assert.doesNotMatch(prompt, /may still be going on|unrecognized-provider-value/);
    }));
}

test('An agent that drops out of a call hears why, and that the others may still be in it', () =>
  fixture(async (env) => {
    const stream = await joinAndSpeak(env);
    stream.onEvent('live-failed');
    const { notice, prompt } = await endNotice(env);
    assert.match(notice.reason!, /voice connection closed/i);
    assert.equal(notice.cutOff, true);
    assert.ok(prompt.includes(notice.reason!));
    assert.match(prompt, /may still be going on.*join again/);
    assert.deepEqual(env.calls.leaves, ['bot-1']);
  }));

for (const [subCode, expected] of [
  ['call_ended_by_host', 'The host ended the meeting.'],
  ['bot_kicked_from_call', 'The host removed you from the meeting.'],
] as const) {
  for (const late of [0, 1, 6]) {
    test(`A voice that closes ${late} checks before Zoom reports ${subCode} is not a dropped call`, () =>
      fixture(async (env) => {
        const stream = await joinAndSpeak(env);
        Object.assign(env.control.exit, { subCode, late });
        stream.onEvent('live-failed');
        const { notice, prompt } = await endNotice(env);
        assert.equal(notice.reason, expected);
        assert.equal(notice.cutOff, undefined);
        assert.doesNotMatch(prompt, /join again/);
        assert.doesNotMatch((await env.zoom.status('nora')).lastError ?? '', /voice connection/i);
      }));
  }
}

test('Stopping the dashboard does not wait for Zoom to say why a call dropped', () =>
  fixture(async (env) => {
    const stream = await joinAndSpeak(env);
    env.control.exit.late = Infinity;
    stream.onEvent('live-failed');
    await until(() => env.calls.leaves.length === 1);
    const started = Date.now();
    await env.zoom.shutdown();
    assert.ok(Date.now() - started < 5_000);
    const { notice } = await endNotice(env);
    assert.match(notice.reason!, /voice connection closed/i);
    assert.equal(notice.cutOff, true);
  }));

test('An agent hears whether it or someone in the dashboard ended its visit', () =>
  fixture(async (env) => {
    const app = buildWebApp(undefined, env.zoom);
    try {
      await joinAndSpeak(env);
      env.control.failLeave = true;
      await env.zoom.leave('nora');
      assert.equal((await env.zoom.status('nora')).meeting?.state, 'leave_failed');
      env.control.failLeave = false;
      // Retrying from the dashboard doesn't change who asked first.
      await app.inject({ method: 'POST', url: '/api/agents/nora/zoom/leave' });
      const { notice } = await endNotice(env);
      assert.match(notice.reason!, /You left with anima zoom leave/);
      assert.equal(notice.cutOff, undefined);
    } finally {
      await app.close();
    }
  }));

test('Selecting Leave in the dashboard tells the agent that someone did', () =>
  fixture(async (env) => {
    const app = buildWebApp(undefined, env.zoom);
    try {
      await joinAndSpeak(env);
      await app.inject({ method: 'POST', url: '/api/agents/nora/zoom/leave' });
      const { notice, prompt } = await endNotice(env);
      assert.match(notice.reason!, /selected Leave in the Anima dashboard/);
      assert.doesNotMatch(prompt, /may still be going on/);
    } finally {
      await app.close();
    }
  }));

test('An agent hears that the dashboard stopped or restarted in the middle of its call', () =>
  fixture(async (env) => {
    await joinAndSpeak(env);
    const { bots } = await zoomHomeStore.read();
    assert.ok(bots[0]?.meeting);
    await env.zoom.shutdown();
    const stopped = await endNotice(env);
    assert.match(stopped.notice.reason!, /dashboard stopped or restarted/);
    assert.equal(stopped.notice.cutOff, true);
    await new WakeQueueService('nora').complete(stopped.notice.id);

    // The same call, had the dashboard been killed before it could leave.
    const killed = mocks();
    killed.control.status = 'call_ended';
    await zoomHomeStore.update(home => ({
      ...home, bots: bots.map(bot => ({ ...bot, meeting: { ...bot.meeting!, id: `mtg_${'b'.repeat(32)}` } })),
    }));
    await killed.zoom.retireInterruptedMeetings();
    const { notice, prompt } = await endNotice(killed);
    assert.equal(notice.reason, 'The Anima dashboard restarted.');
    assert.equal(notice.cutOff, true);
    assert.match(prompt, /may still be going on/);
  }));

test('Leaving before admission does not wake the agent about a failed join', () =>
  fixture(async ({ zoom, control }) => {
    await zoom.configure('nora', enabled);
    await zoom.join('nora', link);
    await until(async () => (await zoom.status('nora')).meeting?.state === 'waiting_room');
    control.failLeave = true;
    await zoom.leave('nora');
    assert.equal((await zoom.status('nora')).meeting?.state, 'leave_failed');
    const { bots } = await zoomHomeStore.read();
    assert.equal(bots[0]?.pendingJoin, undefined);
    control.failLeave = false;
    const recovered = mocks();
    await recovered.zoom.retireInterruptedMeetings();
    assert.deepEqual(recovered.calls.leaves, ['bot-1']);
    assert.deepEqual((await zoomHomeStore.read()).bots, []);
    assert.deepEqual(await new WakeQueueService('nora').list(), []);
  }));

test('A dashboard shutdown interrupts a pending invitation without creating attendance', () =>
  fixture(async ({ zoom, calls }) => {
    await zoom.configure('nora', enabled);
    const { meeting } = await zoom.join('nora', link, { title: 'Design review' });
    await until(async () => (await zoom.status('nora')).meeting?.state === 'waiting_room');
    await zoom.shutdown();
    const items = await new WakeQueueService('nora').list();
    assert.equal(items.length, 1);
    assert.equal(items[0]?.kind, 'meeting_join_failed');
    assert.equal(items[0].meeting.id, meeting!.id);
    assert.match(items[0].reason, /dashboard stopped/i);
    assert.deepEqual(calls.leaves, ['bot-1']);
    assert.deepEqual((await zoomHomeStore.read()).bots, []);
    assert.deepEqual(await new MeetingStore('nora').list(), []);
  }));

test('Recovery of a waiting room invitation notifies once even if cleanup is replayed', () =>
  fixture(async ({ zoom, control, calls }) => {
    await zoom.configure('nora', enabled);
    const { meeting } = await zoom.join('nora', link, { title: 'Standup', context: 'Private briefing' });
    await until(async () => (await zoom.status('nora')).meeting?.state === 'waiting_room');
    const { bots } = await zoomHomeStore.read();
    assert.deepEqual(bots[0]?.pendingJoin, { id: meeting!.id, title: 'Standup' });
    assert.doesNotMatch(JSON.stringify(bots), /Private briefing|12345678901|pwd=/);
    // Discard the in-memory run, then replay the snapshot from before admission.
    await zoom.leave('nora');
    const queue = new WakeQueueService('nora');
    assert.deepEqual(await queue.list(), []);
    control.failLeave = true;
    control.status = 'done';
    for (let i = 0; i < 2; i++) {
      await zoomHomeStore.update(home => ({ ...home, bots }));
      await zoom.retireInterruptedMeetings();
      assert.deepEqual((await zoomHomeStore.read()).bots, []);
    }
    const items = await queue.list();
    assert.equal(items.length, 1);
    assert.equal(items[0]?.kind, 'meeting_join_failed');
    assert.equal(items[0].meeting.id, meeting!.id);
    assert.equal(items[0].meeting.title, 'Standup');
    assert.match(items[0].reason, /dashboard restarted/i);
    assert.equal(calls.joins, 1);
    assert.deepEqual(await new MeetingStore('nora').list(), []);
  }));

test('After a restart, the dashboard retires only the saved bot and never silently rejoins', () =>
  fixture(async ({ zoom, calls }) => {
    await zoom.configure('nora', enabled);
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

test('Zoom wakes an idle agent after joining and again after a silent response', () =>
  fixture(async ({ home, zoom, media, sessions, control, updates }) => {
    const { AgentRuntimeWorker } = await import('../runtime/runtime-worker.js');
    const { ControlledRuntime } = await import('./helpers/runtime-worker.js');
    const agentRuntime = new ControlledRuntime();
    const queue = new WakeQueueService('nora');
    const worker = new AgentRuntimeWorker({ agentId: 'nora', homePath: home, stateDir: home, queue, agentRuntime, pollIntervalMs: 60_000 });
    worker.start();
    try {
      await zoom.configure('nora', enabled);
      control.status = 'in_call_recording';
      await zoom.join('nora', link);
      const stream = media.published[0]!;
      await until(() => stream.canSend());
      await stream.connect('offer');
      stream.onEvent('peer-ready');
      await until(() => agentRuntime.calls.length === 1);
      assert.match(agentRuntime.calls[0]!.prompt, /voice stays in the meeting/);
      agentRuntime.finishNext();
      await until(() => !worker.isActive());

      const live = sessions[0]!;
      live.onTranscript({ speaker: 'room', startMs: 0, endMs: 10, text: 'We are discussing launch dates.' });
      live.onDelegate('discussion', 10);
      await until(() => agentRuntime.calls.length === 2);
      const discussion = await queue.find(agentRuntime.calls[1]!.itemId);
      assert.ok(discussion?.kind === 'zoom_consult');
      const meetingId = discussion.meeting.id;
      await zoom.context('nora', { meetingId, requestId: discussion.requestId, kind: 'noted' });
      agentRuntime.finishNext();
      await until(() => !worker.isActive());

      live.onTranscript({ speaker: 'room', startMs: 20, endMs: 30, text: 'Nora, which day did we agree on?' });
      live.onDelegate('date', 30);
      await until(() => agentRuntime.calls.length === 3);
      const question = await queue.find(agentRuntime.calls[2]!.itemId);
      assert.ok(question?.kind === 'zoom_consult');
      await zoom.context('nora', { meetingId, requestId: question.requestId, kind: 'result', text: 'Friday.' });
      agentRuntime.finishNext();
      await until(() => !worker.isActive());
      assert.deepEqual(updates, [['result', 'Friday.', 'date']]);
    } finally {
      await worker.close();
    }
  }));

test('Live questions steer a Slack turn and the voice learns which ones it left without a result', () =>
  fixture(async ({ home, zoom, media, sessions, control, updates, audiences }) => {
    const { AgentRuntimeWorker } = await import('../runtime/runtime-worker.js');
    const { isAgentRunnable } = await import('../agents/agent-config-ops.js');
    // The Slack fixture has no observed-conversation journal.
    await writeFile(join(home, 'config.json'), JSON.stringify({ cursorDelivery: { enabled: false } }));
    await defaultServerSettingsService.setPublicUrl({ publicUrl: 'https://meet.example.com' });
    await zoom.configure('nora', enabled);
    assert.ok(isAgentRunnable(await new AgentStore('nora').read()));
    const queue = new WakeQueueService('nora');
    await queue.enqueue(makeSlackEvent({
      channelId: 'D-user', eventId: 'slack-1', teamId: 'T-demo', text: 'private work', ts: '1770000100.000001', userId: 'U1',
    }));
    const prompts: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const worker = new AgentRuntimeWorker({
      agentId: 'nora', homePath: home, stateDir: home, queue,
      agentRuntime: {
        kind: 'mock',
        run: async ({ prompt }) => {
          prompts.push(prompt);
          await gate;
          return { text: 'private progress, tool logs and final response' };
        },
        appendToActiveRun: async ({ prompt }) => {
          prompts.push(prompt);
          return { accepted: true };
        },
      },
    });
    const draining = worker.drainOnce();
    try {
      await until(() => prompts.length === 1);
      assert.match(prompts[0]!, /private work/);
      control.status = 'in_call_recording';
      await zoom.join('nora', link);
      const stream = media.published[0]!;
      await until(() => stream.canSend());
      stream.onAudience?.('one-on-one');
      await stream.connect('offer');
      stream.onEvent('peer-ready');
      stream.onAudience?.('team');
      assert.equal(sessions[0]!.audience, 'one-on-one');
      assert.deepEqual(audiences, ['team']);
      stream.onPeople?.(['Alice', 'Bob']);
      sessions[0]!.onTranscript({ speaker: 'room', startMs: 10, endMs: 20, text: '请查一下' });
      sessions[0]!.onDelegate('live-1', 20);
      await until(() => prompts.some(text => text.includes('请查一下')));
      const { id: meetingId, pendingRequests } = (await zoom.status('nora')).meeting!;
      const requestId = pendingRequests?.[0];
      assert.ok(meetingId && requestId);
      assert.ok(prompts.some(text => text.includes('You joined a Zoom meeting')));
      const request = prompts.find(text => text.includes('请查一下'));
      assert.ok(request);
      assert.ok(request.includes('anima meeting context --meeting ' + meetingId + ' --request ' + requestId + ' --kind result --stdin'));
      assert.ok(request.includes('480 characters and 500 GPT-Live tokens'));
      assert.ok(request.includes('"people":["Alice","Bob"]'));
      assert.deepEqual((await zoom.status('nora')).meeting?.people, ['Alice', 'Bob']);
      assert.ok(request.includes('anima meeting transcript --meeting ' + meetingId));
      assert.match(request, /even when nobody has a question/);
      assert.ok(request.includes('anima meeting context --meeting ' + meetingId + ' --request ' + requestId + ' --kind noted'));
      assert.match(request, /--kind progress .*automatic progress updates/);
      assert.match(request, /--kind cancel .*does not stop the underlying work/);
      assert.equal(zoom.transcript('nora', { meetingId }).segments[0]?.text, '请查一下');
      assert.equal(updates.length, 0);
      await zoom.context('nora', { meetingId, requestId, kind: 'progress', text: '我在查' });
      await zoom.context('nora', { meetingId, requestId, kind: 'result', text: '我查到了' });
      sessions[0]!.onTranscript({ speaker: 'room', startMs: 30, endMs: 40, text: '还有下一题' });
      sessions[0]!.onDelegate('live-2', 40);
      await until(() => prompts.some(text => text.includes('还有下一题')));
      assert.equal(updates.length, 2);
      release();
      await draining;
      await until(() => updates.length === 3);
      assert.deepEqual(updates.slice(0, 2), [['progress', '我在查', 'live-1'], ['result', '我查到了', 'live-1']]);
      assert.equal(updates[2]![2], 'live-2');
      assert.match(updates[2]![1], /ended this request without a result/);
      assert.equal(zoom.activity('nora')?.requests[1]?.state, 'unanswered');
      assert.equal(zoom.activity('nora')?.requests[1]?.reply, undefined);
      assert.doesNotMatch(updates[2]![1], /private|tool logs/);
      assert.deepEqual((await zoom.status('nora')).meeting?.pendingRequests, []);
      assert.equal((await queue.list()).length, 0);
    } finally {
      release();
      await draining;
      await worker.close();
    }
  }));

test('A discussion can end silently while a later request makes progress in the same session', t =>
  fixture(async ({ zoom, media, sessions, updates, control, calls }) => {
    await zoom.configure('nora', enabled);
    control.status = 'in_call_recording';
    await zoom.join('nora', link);
    const stream = media.published[0]!;
    await until(() => stream.canSend());
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    await stream.connect('offer');
    stream.onEvent('peer-ready');
    const live = sessions[0]!;
    const queue = new WakeQueueService('nora');
    const consults = async () => (await queue.list()).filter(item => item.kind === 'zoom_consult');
    live.onTranscript({ speaker: 'room', startMs: 0, endMs: 10, text: 'We might switch to a pilot.' });
    live.onDelegate('discussion', 10);
    await until(async () => (await consults()).length === 1);
    await activityServiceForAgent('nora').record({ type: 'tool.call.started', payload: { target: 'Read earlier notes' } });
    t.mock.timers.tick(30_000);
    await wait(60);
    assert.deepEqual(updates, [], 'no tool report or wait reminder for listening');

    live.onTranscript({ speaker: 'agent', startMs: 12, endMs: 17, text: 'That sounds familiar.' });
    live.onTranscript({ speaker: 'room', startMs: 20, endMs: 30, text: 'Can you check the dates?' });
    live.onDelegate('dates', 30);
    await until(async () => (await consults()).length === 2);
    const [discussion, dates] = await consults();
    assert.ok(discussion && dates);
    assert.deepEqual(dates.segments.map(turn => turn.text), ['That sounds familiar.', 'Can you check the dates?']);
    const meetingId = discussion.meeting.id;
    await zoom.context('nora', { meetingId, requestId: dates.requestId, kind: 'progress', text: 'Checking dates.' });
    t.mock.timers.tick(16_000);
    await until(() => updates.length === 2);
    assert.equal(updates[1]![2], 'dates', 'skip the older discussion when reporting progress');
    const noted = { meetingId, requestId: discussion.requestId, kind: 'noted' as const };
    await zoom.context('nora', noted);
    await assert.rejects(zoom.context('nora', noted), /no longer pending/);
    await queue.complete(discussion.id);
    await wait(60);
    assert.equal(updates.length, 2);
    assert.deepEqual(calls.chat, []);
    assert.deepEqual((await zoom.status('nora')).meeting?.pendingRequests, [dates.requestId]);
    await zoom.context('nora', { meetingId, requestId: dates.requestId, kind: 'result', text: 'Friday.' });
    await queue.complete(dates.id);
    await zoom.context('nora', { meetingId, kind: 'inform', text: 'We tried a pilot last summer.' });
    assert.deepEqual(updates.slice(2), [['result', 'Friday.', 'dates'], ['inform', 'We tried a pilot last summer.', undefined]]);
    await zoom.leave('nora', meetingId);
    const [saved] = await new MeetingStore('nora').list();
    assert.deepEqual(saved?.requests?.map(r => [r.state, r.reply]), [['result', undefined], ['result', 'Friday.']]);
    assert.equal(saved?.requests?.[0]?.repliedAt, undefined);
  }));

test('A lookup returns to the original delegation after the group moves on', () =>
  fixture(async ({ zoom, media, sessions, updates, control, calls }) => {
    await zoom.configure('nora', enabled);
    control.status = 'in_call_recording';
    await zoom.join('nora', link);
    const stream = media.published[0]!;
    await until(() => stream.canSend());
    await stream.connect('offer');
    stream.onEvent('peer-ready');
    const live = sessions[0]!;
    const queue = new WakeQueueService('nora');
    const consults = async () => (await queue.list()).filter(item => item.kind === 'zoom_consult');

    live.onTranscript({ speaker: 'room', startMs: 0, endMs: 10, text: 'Nora, can you check last month’s conversion rate?' });
    live.onDelegate('lookup', 10);
    await until(async () => (await consults()).length === 1);
    const [lookup] = await consults();
    assert.ok(lookup);
    assert.match(buildCodeAgentDeliveryPrompt(lookup), /follow through on the original request even if the conversation moves on/);
    const meetingId = lookup.meeting.id;
    await zoom.context('nora', { meetingId, requestId: lookup.requestId, kind: 'progress', text: 'Checking the report.' });

    live.onTranscript({ speaker: 'room', startMs: 20, endMs: 30, text: 'Lin, let’s schedule the design review for Wednesday.' });
    live.onDelegate('schedule', 30);
    await until(async () => (await consults()).length === 2);
    const discussion = (await consults()).find(item => item.id !== lookup.id);
    assert.ok(discussion);
    await zoom.context('nora', { meetingId, requestId: discussion.requestId, kind: 'noted' });
    await queue.complete(discussion.id);
    assert.deepEqual((await zoom.status('nora')).meeting?.pendingRequests, [lookup.requestId]);

    const result = { meetingId, requestId: lookup.requestId, kind: 'result' as const, text: 'Last month’s conversion rate was 5%.' };
    await zoom.context('nora', result);
    await queue.complete(lookup.id);
    await assert.rejects(zoom.context('nora', result), /no longer pending/);
    assert.deepEqual(updates, [['progress', 'Checking the report.', 'lookup'], ['result', result.text, 'lookup']]);
    assert.deepEqual(calls.chat, []);
    assert.deepEqual((await zoom.status('nora')).meeting?.pendingRequests, []);
    await zoom.leave('nora', meetingId);
  }));

test('The voice learns once that a settled question has no result, including failed turns', () =>
  fixture(async ({ zoom, media, sessions, updates, control }) => {
    await zoom.configure('nora', enabled);
    control.status = 'in_call_recording';
    await zoom.join('nora', link);
    const stream = media.published[0]!;
    await until(() => stream.canSend());
    await stream.connect('offer');
    const voice = sessions[0]!;
    const queue = new WakeQueueService('nora');
    for (const id of ['finished', 'failed', 'cancelled', 'retrying']) {
      voice.onTranscript({ speaker: 'room', startMs: 10, endMs: 20, text: 'private question' });
      voice.onDelegate(id);
    }
    const questions = async () => (await queue.list()).filter(item => item.kind === 'zoom_consult');
    await until(async () => (await questions()).length === 4);
    const [finished, failed, cancelled, retrying] = await questions();
    assert.ok(finished && failed && cancelled && retrying);
    const meetingId = finished.meeting.id;
    await zoom.context('nora', { meetingId, requestId: finished.requestId, kind: 'progress', text: 'Working' });
    await zoom.context('nora', { meetingId, requestId: cancelled.requestId, kind: 'cancel', text: 'Superseded' });
    await queue.requeue(retrying.id, { resumeReason: 'runtime_restart' });
    await queue.complete(cancelled.id);
    await queue.complete(finished.id);
    await until(() => updates.length === 3);
    await queue.fail(failed.id);
    await until(() => updates.length === 4);
    assert.deepEqual(updates.map(([kind, , id]) => [kind, id]), [
      ['progress', 'finished'], ['cancel', 'cancelled'], ['inform', 'finished'], ['inform', 'failed'],
    ]);
    for (const [, text] of updates.slice(2)) {
      assert.match(text, /ended this request without a result/);
      assert.doesNotMatch(text, /private question/);
    }
    assert.deepEqual((await zoom.status('nora')).meeting?.pendingRequests, [retrying.requestId]);
    await zoom.leave('nora', meetingId);
    assert.equal(updates.length, 4);
  }));

// The voice hands a private message over, or the agent gets it directly when the voice couldn't be told.
for (const handedOver of [true, false]) test(`The voice quietly learns the current step, but none while a private message ${handedOver ? 'it handed over' : 'it was not told about'} is being worked on`, () =>
  fixture(async ({ zoom, media, sessions, updates, control }) => {
    await zoom.configure('nora', enabled);
    control.status = 'in_call_recording';
    await zoom.join('nora', link);
    const stream = media.published[0]!;
    await until(() => stream.canSend());
    await stream.connect('offer');
    stream.onEvent('peer-ready');
    const step = (payload: Record<string, unknown>) => activityServiceForAgent('nora').record({ type: 'tool.call.started', payload });
    const queue = new WakeQueueService('nora');
    const find = async (kind: string) => (await queue.list()).find(item => item.kind === kind);
    const steps = () => updates.filter(([, text]) => text.includes('Right now'));

    await step({ target: 'Something from before the call' });
    control.failUpdate = !handedOver;
    stream.onChat!({ participantId: '41', name: 'Alex', text: 'Keep this private', to: 'only_bot' });
    if (handedOver) sessions[0]!.onDelegate('private');
    const kind = handedOver ? 'zoom_consult' : 'zoom_dm';
    await until(async () => Boolean(await find(kind)));
    const message = await find(kind);
    assert.ok(message?.kind === 'zoom_consult' || message?.kind === 'zoom_dm');
    control.failUpdate = false;

    sessions[0]!.onTranscript({ speaker: 'room', startMs: 10, endMs: 20, text: 'Did the build pass?' });
    sessions[0]!.onDelegate('build', 20);
    await until(() => Boolean(zoom.activity('nora')?.requests.length));
    const build = zoom.activity('nora')!;
    await zoom.context('nora', { meetingId: build.id, requestId: build.requests[0]!.id, kind: 'progress', text: 'Checking the build.' });
    await step({ target: 'Look into what Alex wrote' });
    await wait(60);
    assert.deepEqual(steps(), []);

    const replyId = message.kind === 'zoom_dm' ? message.requestId : message.segments[0]!.replyId!;
    await zoom.chat('nora', { kind: 'reply', requestId: replyId, text: 'Answered there.' });
    await step({ target: "Open Alex's contract" });
    await wait(60);
    assert.deepEqual(steps(), [], 'the turn with the private message goes on after the reply');
    await queue.complete(message.id);
    await wait(60);
    assert.deepEqual(steps(), [], 'the last step was still about the private message');

    await step({ target: 'Read the log of the failed test', command: 'cat build.log' });
    await step({ target: 'curl -H key', command: 'curl -H key' });
    await until(() => steps().length === 1);
    assert.deepEqual(steps(), [['inform', 'Still working on it, no result yet after 0 seconds. Right now: Read the log of the failed test', 'build']]);
    await step({ target: 'Run the test again' });
    await wait(60);
    assert.equal(steps().length, 1, 'not every step');
    assert.equal(zoom.activity('nora')?.requests[0]?.state, 'progress');
  }));

test('While people wait, the voice hears for how long and what the agent is still busy with', t =>
  fixture(async ({ zoom, media, sessions, updates, control }) => {
    await zoom.configure('nora', enabled);
    control.status = 'in_call_recording';
    await zoom.join('nora', link);
    const stream = media.published[0]!;
    await until(() => stream.canSend());
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    await stream.connect('offer');
    const record = (type: 'runtime.started' | 'tool.call.started', payload = {}) => activityServiceForAgent('nora').record({ type, payload });
    const told = async (seconds: number) => {
      const before = updates.length;
      t.mock.timers.tick(seconds * 1000);
      await wait(60);
      return updates.slice(before).map(([, text]) => text);
    };

    await record('tool.call.started', { target: 'Work from an earlier turn' });
    await record('runtime.started');
    await record('tool.call.started', { target: 'Check that the page scrolls' });
    t.mock.timers.tick(1);
    sessions[0]!.onTranscript({ speaker: 'room', startMs: 10, endMs: 20, text: 'Can you share the page?' });
    sessions[0]!.onDelegate('share', 20);
    await until(() => Boolean(zoom.activity('nora')?.requests.length));
    const share = zoom.activity('nora')!;
    const request = { meetingId: share.id, requestId: share.requests[0]!.id };
    await zoom.context('nora', { ...request, kind: 'progress', text: 'Getting the page ready.' });
    await assert.rejects(zoom.context('nora', { ...request, kind: 'noted' }), /Work is in progress/);
    assert.deepEqual(await told(10), []);
    sessions[0]!.onTranscript({ speaker: 'room', startMs: 8_000, endMs: 9_000, text: 'Does it take this long?' });
    sessions[0]!.onDelegate('long', 9_000);
    await until(() => zoom.activity('nora')?.requests.length === 2);
    const busy = (waited: number) => `Not started on this yet, ${waited} seconds so far: still busy with something from before. Right now: Check that the page scrolls`;
    assert.deepEqual(await told(5), [busy(15)], 'asking again does not start the clock again');
    assert.deepEqual(await told(15), [busy(30)], 'and again while nothing changes');

    await record('tool.call.started', { target: 'Share the page' });
    assert.deepEqual(await told(8), ['Still working on it, no result yet after 38 seconds. Right now: Share the page']);
    await record('runtime.started');
    assert.deepEqual(await told(15), ['Still working on it, no result yet after 53 seconds.'], 'a step from an earlier turn is over');
    assert.equal(updates.at(-1)?.[2], 'share');
  }));

test('The voice never hears "no result yet" once the result is on its way', () =>
  fixture(async ({ zoom, media, sessions, updates, control }) => {
    await zoom.configure('nora', enabled);
    control.status = 'in_call_recording';
    await zoom.join('nora', link);
    const stream = media.published[0]!;
    await until(() => stream.canSend());
    await stream.connect('offer');
    sessions[0]!.onTranscript({ speaker: 'room', startMs: 10, endMs: 20, text: 'Did the build pass?' });
    sessions[0]!.onDelegate('build', 20);
    const queue = new WakeQueueService('nora');
    const find = async () => (await queue.list()).find(item => item.kind === 'zoom_consult');
    await until(async () => Boolean(await find()));
    const { meeting, requestId } = (await find())!;
    await zoom.context('nora', { meetingId: meeting.id, requestId, kind: 'progress', text: 'Checking.' });
    let acknowledge!: () => void;
    control.acknowledged = new Promise(resolve => { acknowledge = resolve; });
    const result = zoom.context('nora', { meetingId: meeting.id, requestId, kind: 'result', text: 'It passed.' });
    await until(() => updates.length === 2);
    await assert.rejects(zoom.context('nora', { meetingId: meeting.id, requestId, kind: 'noted' }), /update is in progress/);
    await activityServiceForAgent('nora').record({ type: 'tool.call.started', payload: { target: 'Send the result' } });
    await wait(60);
    acknowledge();
    await result;
    await wait(60);
    assert.deepEqual(updates, [['progress', 'Checking.', 'build'], ['result', 'It passed.', 'build']]);
  }));

test('Words waiting in the inbox reach the agent with the end of the call, also when leaving takes two tries', t =>
  fixture(async ({ zoom, media, sessions, control }) => {
    await zoom.configure('nora', enabled);
    control.status = 'in_call_recording';
    await zoom.join('nora', link);
    const stream = media.published[0]!;
    await until(() => stream.canSend());
    await stream.connect('offer');
    stream.onEvent('peer-ready');
    const queue = new WakeQueueService('nora');
    sessions[0]!.onTranscript({ speaker: 'room', startMs: 0, endMs: 1, text: 'Did the build pass?' });
    sessions[0]!.onDelegate('build', 1);
    await until(async () => (await queue.list()).some(item => item.kind === 'zoom_consult'));
    control.failUpdate = true;
    stream.onChat!({ participantId: '41', name: 'Alex', text: 'Keep this private', to: 'only_bot' });
    await until(async () => (await queue.list()).some(item => item.kind === 'zoom_dm'));
    sessions[0]!.onTranscript({ speaker: 'agent', startMs: 90_000, endMs: 90_001, text: "I'll send it later." });

    const withdraw = t.mock.method(WakeQueueService.prototype, 'withdrawQueuedBatch', async () => { throw new Error('disk full'); });
    control.failLeave = true;
    await zoom.leave('nora');
    withdraw.mock.restore();
    control.failLeave = false;
    await zoom.leave('nora');
    const [ended, ...others] = await queue.list();
    assert.deepEqual(others, []);
    assert.ok(ended?.kind === 'meeting_ended');
    assert.deepEqual(ended.segments?.map(turn => [turn.text, turn.speakerName, turn.private]), [
      ['Did the build pass?', undefined, undefined], ['Keep this private', 'Alex', true], ["I'll send it later.", undefined, undefined],
    ]);
  }));

test('A meeting turn accepts chat follow-ups and survives leaving the call', () =>
  fixture(async ({ zoom, media, sessions, control }) => {
    await zoom.configure('nora', enabled);
    control.status = 'in_call_recording';
    await zoom.join('nora', link);
    const stream = media.published[0]!;
    await until(() => stream.canSend());
    await stream.connect('offer');
    const voice = sessions[0]!;
    voice.onTranscript({ speaker: 'room', startMs: 10, endMs: 30, text: 'x'.repeat(8000) });
    voice.onDelegate('asking');
    const queue = new WakeQueueService('nora');
    await until(async () => (await queue.list()).length === 2);
    const joined = (await queue.list()).find(item => item.kind === 'meeting_joined')!;
    assert.doesNotMatch(buildCodeAgentDeliveryPrompt(joined), /transcri|consent|recording notice/i);
    await queue.withdrawQueued(joined.id);
    const workerId = 'working';
    const active = await queue.takeNextRunnable({
      currentWorkerId: workerId, workerId, staleRunningMs: 60000, isWorkerAlive: () => true,
    });
    assert.ok(active?.kind === 'zoom_consult');
    assert.equal(active.segments[0]?.text.length, 8000);
    await queue.enqueue(makeSlackEvent({
      channelId: 'D-user', eventId: 'chat', teamId: 'T-demo', text: 'another task', ts: '1770000200.000001', userId: 'U1',
    }));
    const appended = await queue.takeFollowupBatch({ activeItemId: active.id, workerId, limit: 16 });
    assert.deepEqual(appended.map(item => item.id), ['chat']);
    await zoom.leave('nora', active.meeting.id);
    assert.equal((await queue.list()).find(item => item.id === active.id)?.handling.status, 'running');
    assert.ok((await queue.list()).some(item => item.kind === 'meeting_ended'));
  }));

test('Each request carries everything since the last one, and the end of the call the rest. Duplicates, stale replies and cross-agent access are rejected', () =>
  fixture(async ({ zoom, media, sessions, updates, control }) => {
    await zoom.configure('nora', enabled);
    control.status = 'in_call_recording';
    await zoom.join('nora', link);
    await until(() => media.published[0]!.canSend());
    await media.published[0]!.connect('offer');
    const session = sessions[0]!;
    const queue = new WakeQueueService('nora');
    const questions = async () => (await queue.list()).filter(event => event.kind === 'zoom_consult');
    session.onTranscript({ speaker: 'room', startMs: 0, endMs: 20, text: 'old information' });
    session.onTranscript({ speaker: 'room', startMs: 125000, endMs: 125100, text: 'new question' });
    session.onDelegate('first', 125100);
    session.onDelegate('first', 125100);
    session.onTranscript({ speaker: 'room', startMs: 130000, endMs: 130100, text: 'second question' });
    session.onDelegate('second', 130100);
    await until(async () => (await questions()).length === 2);
    const [one, two] = await questions();
    assert.ok(one && two);
    assert.deepEqual(one.segments.map(line => line.text), ['old information', 'new question']);
    assert.deepEqual(two.segments.map(line => line.text), ['second question']);
    const meetingId = one.meeting.id;
    assert.throws(() => zoom.transcript('ash', { meetingId }), /not active/);
    assert.equal(zoom.transcript('nora', { meetingId, lastMs: 60000 }).totalSegments, 2);
    assert.equal(zoom.transcript('nora', { meetingId, keywords: ['OLD'] }).segments[0]?.text, 'old information');
    assert.equal(zoom.transcript('nora', { meetingId, limit: 1 }).nextOffset, 1);
    const reply = { meetingId, requestId: two.requestId, kind: 'result' as const, text: 'second answer' };
    control.failUpdate = true;
    await assert.rejects(zoom.context('nora', reply), /unavailable/);
    control.failUpdate = false;
    await zoom.context('nora', reply);
    await assert.rejects(zoom.context('nora', reply), /no longer pending/);
    await zoom.context('nora', { meetingId, requestId: one.requestId, kind: 'cancel', text: 'obsolete' });
    assert.deepEqual((await zoom.status('nora')).meeting?.pendingRequests, []);
    assert.deepEqual(updates.map(([kind, , id]) => [kind, id]), [['result', 'second'], ['cancel', 'first']]);
    // The agent read the first request. The second was still queued when the call ended.
    await queue.complete(one.id);
    session.onTranscript({ speaker: 'agent', startMs: 131000, endMs: 131100, text: "I'll send it after the call" });
    await zoom.leave('nora', meetingId);
    const [ended, ...others] = await queue.list();
    assert.deepEqual(others, []);
    assert.ok(ended?.kind === 'meeting_ended');
    assert.deepEqual(ended.segments?.map(line => line.text), ['second question', "I'll send it after the call"]);
    assert.match(buildCodeAgentDeliveryPrompt(ended), /not seen these last turns yet.*\n.*I'll send it after the call/);
    await zoom.join('nora', link);
    await until(() => media.published[1]!.canSend());
    await media.published[1]!.connect('offer');
    await assert.rejects(zoom.context('nora', reply), /not active/);
    await assert.rejects(zoom.leave('nora', meetingId), /no longer active/);
    assert.throws(() => zoom.transcript('nora', { meetingId }), /not active/);
    assert.equal(updates.length, 2);
  }));

test('Live conversation and saved history show the same chronological room and agent turns', () =>
  fixture(async ({ zoom, media, sessions, control }) => {
    await zoom.configure('nora', enabled);
    control.status = 'in_call_recording';
    await zoom.join('nora', link);
    await until(() => media.published[0]!.canSend());
    await media.published[0]!.connect('offer');
    const voice = sessions[0]!;
    const id = (await zoom.status('nora')).meeting!.id!;
    voice.onTranscript({ speaker: 'room', startMs: 0, endMs: 10, text: 'first ' });
    voice.onTranscript({ speaker: 'room', startMs: 11, endMs: 20, text: 'question' });
    voice.onDelegate('first');
    voice.onTranscript({ speaker: 'agent', startMs: 21, endMs: 30, text: 'answer' });
    voice.onTranscript({ speaker: 'room', startMs: 31, endMs: 40, text: 'follow-up' });
    await until(() => zoom.activity('nora')?.requests.length === 1);
    const live = zoom.liveConversation('nora', id);
    assert.deepEqual(live?.segments, [
      { speaker: 'room', startMs: 0, endMs: 20, text: 'first question' },
      { speaker: 'agent', startMs: 21, endMs: 30, text: 'answer' },
      { speaker: 'room', startMs: 31, endMs: 40, text: 'follow-up' },
    ]);
    assert.equal(zoom.liveConversation('ash', id), null);
    assert.equal(zoom.liveConversation('nora', 'mtg_' + 'a'.repeat(32)), null);
    await zoom.leave('nora', id);
    assert.equal(zoom.liveConversation('nora', id), null);
    const history = await new MeetingHistory('nora').read(id);
    assert.equal(history?.meeting.transcript, 'saved');
    assert.deepEqual(history?.segments, live?.segments);
  }));

test('Zoom labels one-on-one speech without speaker events and keeps delayed group speech anonymous', () =>
  fixture(async ({ zoom, media, sessions, control, audiences }) => {
    await zoom.configure('nora', enabled);
    control.status = 'in_call_recording';
    await zoom.join('nora', link);
    const stream = media.published[0]!;
    stream.onAudience?.('one-on-one', { id: '1', name: 'Alice' });
    await until(() => stream.canSend());
    await stream.connect('offer');
    const id = (await zoom.status('nora')).meeting!.id!;
    const send = sessions[0]!.onTranscript;
    send({ speaker: 'room', startMs: 0, endMs: 10, text: 'hi' });
    send({ speaker: 'agent', startMs: 11, endMs: 20, text: 'hello' });
    stream.onAudience?.('team');
    send({ speaker: 'room', startMs: 21, endMs: 30, text: 'group' });
    stream.onAudience?.('one-on-one', { id: '2', name: 'Bob' });
    send({ speaker: 'room', startMs: 0, endMs: 5, text: 'delayed' });
    send({ speaker: 'room', speakerId: '1', speakerName: 'Alice', startMs: 40, endMs: 50, text: 'identified' });
    send({ speaker: 'room', startMs: 3000, endMs: 3100, text: 'solo' });
    stream.onAudience?.('one-on-one', { id: '2', name: 'Bob Lee' });
    send({ speaker: 'room', startMs: 3100, endMs: 3200, text: 'renamed' });
    assert.deepEqual(audiences, ['team', 'one-on-one']);
    const live = zoom.liveConversation('nora', id);
    assert.deepEqual(live?.segments.map(({ text, speakerId, speakerName }) => [text, speakerId, speakerName]), [
      ['hi', '1', 'Alice'], ['delayed', undefined, undefined], ['hello', undefined, undefined],
      ['group', undefined, undefined], ['identified', '1', 'Alice'], ['solo', '2', 'Bob'], ['renamed', '2', 'Bob Lee'],
    ]);
    await zoom.leave('nora', id);
    assert.deepEqual((await new MeetingHistory('nora').read(id))?.segments, live?.segments);
  }));

test('The full transcript stays searchable beyond the delegation time and size limits', () =>
  fixture(async ({ zoom, media, sessions, control }) => {
    await zoom.configure('nora', enabled);
    control.status = 'in_call_recording';
    await zoom.join('nora', link);
    await until(() => media.published[0]!.canSend());
    await media.published[0]!.connect('offer');
    const voice = sessions[0]!;
    const id = (await zoom.status('nora')).meeting!.id!;
    voice.onTranscript({ speaker: 'room', startMs: 0, endMs: 1, text: 'early' });
    voice.onTranscript({ speaker: 'room', startMs: 120_001, endMs: 120_002, text: 'current' });
    const long = 'x'.repeat(7_000);
    voice.onTranscript({ speaker: 'agent', startMs: 120_003, endMs: 120_004, text: long });
    assert.deepEqual(zoom.liveConversation('nora', id)?.segments.map(part => part.text), ['early', 'current', long]);
    assert.equal(zoom.transcript('nora', { meetingId: id, keywords: ['early'] }).totalSegments, 1);
    await zoom.leave('nora', id);
    assert.equal(zoom.liveConversation('nora', id), null);
    const history = new MeetingHistory('nora');
    assert.deepEqual((await history.read(id))?.segments.map(part => part.text), ['early', 'current', long]);
    assert.equal((await history.list({ keywords: ['early', 'current'], limit: 10 }))?.meetings[0]?.id, id);
  }));

test('Zoom public chat joins speech in order and only Live decides when to delegate', () =>
  fixture(async ({ zoom, media, sessions, updates, control, calls }) => {
    await zoom.configure('nora', enabled);
    control.status = 'in_call_recording';
    await zoom.join('nora', link);
    const stream = media.published[0]!;
    await until(() => stream.canSend());
    const post = (text: string) => stream.onChat!({ participantId: '23', name: 'Alice', text, to: 'everyone' });
    post('Hello');
    assert.equal(updates.length, 0, 'chat waits for the voice handshake');
    await stream.connect('offer');
    stream.onEvent('peer-ready');
    assert.match(updates[0]![1], /Hello/);
    const session = sessions[0]!;
    const queue = new WakeQueueService('nora');
    const questions = async () => (await queue.list()).filter(item => item.kind === 'zoom_consult');
    session.onTranscript({ speaker: 'room', speakerId: '23', speakerName: 'Alice', startMs: 40, endMs: 60, text: 'Check this PR' });
    const url = 'https://example.com/review/42?source=meeting&query=%23tag';
    post(url);
    post('Just the last commit');
    assert.equal(updates.length, 3);
    assert.ok(updates.every(([kind]) => kind === 'inform'));
    assert.ok(updates[1]![1].includes(url));
    assert.deepEqual(await questions(), []);
    session.onDelegate('review', 60);
    await until(async () => (await questions()).length === 1);
    const [request] = await questions();
    assert.ok(request);
    assert.deepEqual(request.segments.map(row => [row.medium, row.text]), [
      ['chat', 'Hello'], [undefined, 'Check this PR'], ['chat', url], ['chat', 'Just the last commit'],
    ]);
    assert.match(buildCodeAgentDeliveryPrompt(request), new RegExp('anima zoom chat reply ' + request.requestId));
    const command = { kind: 'reply' as const, text: 'Green https://example.com/results', requestId: request.requestId };
    await assert.rejects(zoom.chat('ash', command), /Join a Zoom meeting/);
    control.refused = true;
    await assert.rejects(zoom.chat('nora', command), /Could not confirm/);
    assert.equal(zoom.activity('nora')?.requests[0]?.state, 'pending');
    control.refused = false;
    await zoom.chat('nora', command);
    await assert.rejects(zoom.chat('nora', command), /no longer pending/);
    await assert.rejects(zoom.context('nora', { meetingId: request.meeting.id, requestId: request.requestId, kind: 'result', text: 'repeat' }), /no longer pending/);
    assert.deepEqual(calls.chat, [['bot-1', command.text, 'everyone']]);
    assert.equal(updates.at(-1)?.[2], 'review');
    assert.equal(updates.at(-1)?.[0], 'inform');
    assert.equal(zoom.activity('nora')?.requests[0]?.replyMedium, 'chat');
    await zoom.chat('nora', { kind: 'send', text: 'Another link' });
    const id = request.meeting.id;
    const transcript = zoom.liveConversation('nora', id)!;
    assert.deepEqual(transcript.segments.slice(-2).map(line => [line.speaker, line.medium, line.text]), [
      ['agent', 'chat', command.text], ['agent', 'chat', 'Another link'],
    ]);
    await zoom.leave('nora');
    const history = new MeetingHistory('nora');
    assert.deepEqual((await history.read(id))?.segments, transcript.segments);
    assert.equal((await history.list({ keywords: ['review/42'], limit: 1 }))?.meetings[0]?.match?.medium, 'chat');
    await assert.rejects(zoom.chat('nora', { kind: 'send', text: 'oops' }), /Join a Zoom meeting/);
  }));

test('Delegating twice without new words leaves the first request open without implying a task', t =>
  fixture(async ({ zoom, media, sessions, updates, control }) => {
    await zoom.configure('nora', enabled);
    control.status = 'in_call_recording';
    await zoom.join('nora', link);
    const stream = media.published[0]!;
    await until(() => stream.canSend());
    await stream.connect('offer');
    stream.onEvent('peer-ready');
    const voice = sessions[0]!;
    const queue = new WakeQueueService('nora');
    const questions = async () => (await queue.list()).filter(item => item.kind === 'zoom_consult');
    const type = (text: string) => stream.onChat!({ participantId: '1', to: 'everyone', text });
    const told = async (id: string) => {
      await until(() => updates.some(([kind, text, delegation]) => kind === 'inform' && delegation === id && !text.includes('chat')));
      return updates.filter(([, , delegation]) => delegation === id).at(-1)![1];
    };

    type('Did this build pass?');
    voice.onDelegate('build', 0);
    await until(async () => (await questions()).length === 1);
    voice.onDelegate('again', 0);
    assert.equal(await told('again'), 'Your backend already has those words. Nothing new has been said since.');
    const [request] = await questions();
    assert.deepEqual((await zoom.status('nora')).meeting?.pendingRequests, [request!.requestId], 'the first request goes on');

    await queue.complete(request!.id);
    assert.match(await told('build'), /ended this request without a result\. It can't take it again until/);
    voice.onDelegate('retry', 0);
    assert.equal(await told('retry'), "This request was not sent. Your backend can't take it again until someone says or types something new.");

    const enqueue = t.mock.method(WakeQueueService.prototype, 'enqueue', async () => { throw new Error('disk full'); });
    type('And the next one?');
    voice.onDelegate('lost', 0);
    assert.equal(await told('lost'), 'This request did not reach your backend.');
    enqueue.mock.restore();
    type('Try once more');
    voice.onDelegate('works', 0);
    await until(async () => (await questions()).length === 1);
    const [next] = await questions();
    assert.ok(next?.kind === 'zoom_consult');
    assert.deepEqual(next.segments.map(turn => turn.text), ['And the next one?', 'Try once more'], 'the lost words come along');
    await zoom.leave('nora');
  }));

for (const asked of ['spoken', 'typed'] as const) test(`A ${asked} request followed by a link reaches the agent whole, and the voice learns when it has no result`, () =>
  fixture(async ({ zoom, media, sessions, updates, control }) => {
    await zoom.configure('nora', enabled);
    control.status = 'in_call_recording';
    await zoom.join('nora', link);
    const stream = media.published[0]!;
    await until(() => stream.canSend());
    await stream.connect('offer');
    stream.onEvent('peer-ready');
    const type = (text: string) => stream.onChat!({ participantId: '1', to: 'everyone', text });
    if (asked === 'typed') type('Did this build pass?');
    else sessions[0]!.onTranscript({ speaker: 'room', startMs: 0, endMs: 0, text: 'Did this build pass?' });
    type('https://example.com/build/42');
    sessions[0]!.onDelegate('build', 0);
    const queue = new WakeQueueService('nora');
    const question = async () => (await queue.list()).find(item => item.kind === 'zoom_consult');
    await until(async () => Boolean(await question()));
    const request = (await question())!;
    assert.deepEqual(request.segments.map(line => line.text), ['Did this build pass?', 'https://example.com/build/42']);
    await queue.fail(request.id);
    await until(() => zoom.activity('nora')?.requests[0]?.state === 'unanswered');
    assert.deepEqual(updates.at(-1), ['inform', "Your backend ended this request without a result. It can't take it again until someone says or types something new.", 'build']);
    await zoom.leave('nora');
    const saved = await new MeetingHistory('nora').read(request.meeting.id);
    assert.equal(saved?.meeting.transcript, 'saved');
    assert.deepEqual(saved?.segments.map(line => line.text), ['Did this build pass?', 'https://example.com/build/42']);
  }));

test('The agent does not mistake its own chat for someone else, or someone with its name for itself', () =>
  fixture(async ({ zoom, media, updates, control }) => {
    await zoom.configure('nora', enabled);
    control.status = 'in_call_recording';
    await zoom.join('nora', link);
    const stream = media.published[0]!;
    await until(() => stream.canSend());
    await stream.connect('offer');
    stream.onEvent('peer-ready');
    const text = 'The build is green.\nhttps://example.com/build/42';
    await zoom.chat('nora', { kind: 'send', text });
    const returned = text.replace('\n', '\r');
    stream.onChat!({ participantId: '99', name: 'nora (AI)', to: 'everyone', text: returned });
    stream.onChat!({ participantId: '99', name: 'nora (AI)', to: 'only_bot', text: returned });
    assert.equal(updates.length, 1);
    stream.onChat!({ participantId: '1', name: 'Alice', to: 'everyone', text });
    stream.onChat!({ participantId: '2', name: 'nora (AI)', to: 'everyone', text: 'Which build?' });
    assert.equal(updates.length, 3);
    assert.ok(!updates.some(([kind]) => kind === 'quiet'), 'public chat is handed over as usual');
    const { id } = (await zoom.status('nora')).meeting!;
    assert.deepEqual(zoom.liveConversation('nora', id!)?.segments.map(line => [line.speaker, line.speakerName, line.text]), [
      ['agent', undefined, text], ['room', 'Alice', text], ['room', 'nora (AI)', 'Which build?'],
    ]);
    await zoom.leave('nora');
    assert.deepEqual((await new WakeQueueService('nora').list()).filter(item => item.kind === 'zoom_dm'), []);
  }));

test('A private Zoom message goes through the voice and is answered only by its live participant route', () =>
  fixture(async ({ zoom, media, sessions, control, calls, updates }) => {
    await zoom.configure('nora', enabled);
    control.status = 'in_call_recording';
    await zoom.join('nora', link);
    const stream = media.published[0]!;
    await until(() => stream.canSend());
    await stream.connect('offer');
    stream.onEvent('peer-ready');
    const voice = sessions[0]!;
    const dm = (id: string, text = 'Keep this private') => stream.onChat!({ participantId: id, name: 'Alex', text, to: 'only_bot' });
    const queue = new WakeQueueService('nora');
    const requests = async () => (await queue.list()).filter(item => item.kind === 'zoom_consult');

    // The voice hears of it and decides. Nothing reaches the agent before that.
    dm('41');
    await until(() => updates.length === 2);
    assert.deepEqual(updates[0], ['quiet', 'true'], 'the voice will not say aloud that it hands this over');
    assert.match(updates[1]![1], /private Zoom chat.*Keep this private/);
    await wait(20);
    assert.deepEqual(await queue.list().then(items => items.filter(item => item.kind !== 'meeting_joined')), []);
    voice.onDelegate('private', 0);
    await until(async () => (await requests()).length === 1);
    const first = (await requests())[0]!;
    const { replyId } = first.segments[0]!;
    assert.ok(replyId);
    const prompt = buildCodeAgentDeliveryPrompt(first);
    assert.match(prompt, /Keep this private/);
    assert.ok(prompt.includes(replyId));
    assert.ok(!prompt.includes('zoom chat reply ' + first.requestId), 'no public route is offered for it');
    assert.doesNotMatch(prompt, /work for the group/);
    const meetingId = first.meeting.id;

    control.refused = true;
    await assert.rejects(zoom.chat('nora', { kind: 'reply', requestId: replyId, text: 'private response' }), /Could not confirm/);
    control.refused = false;
    await zoom.chat('nora', { kind: 'reply', requestId: replyId, text: 'private response' });
    await assert.rejects(zoom.chat('nora', { kind: 'reply', requestId: replyId, text: 'again' }), /no longer pending/);
    await assert.rejects(zoom.context('nora', { kind: 'result', requestId: first.requestId, text: 'no', meetingId }), /no longer pending/);
    assert.deepEqual(calls.chat, [['bot-1', 'private response', '41']]);
    // The voice knows the answer too, on the request it made.
    assert.deepEqual([updates[2]![0], updates[2]![2]], ['inform', 'private']);
    assert.match(updates[2]![1], /You sent this in private Zoom chat.*private response/);

    // If the answer doesn't settle it, the voice hands it over again with nothing new said. It could still name it aloud.
    const quiet = () => updates.filter(([kind]) => kind === 'quiet').at(-1)![1];
    voice.onDelegate('unsettled', 0);
    await until(() => updates.length === 4);
    assert.deepEqual([updates[3]![0], updates[3]![2]], ['inform', 'unsettled']);
    // Or it waits for a pause, and hands over what the room said meanwhile.
    voice.onTranscript({ speaker: 'room', startMs: 2000, endMs: 2800, text: 'Next topic.' });
    voice.onDelegate('later', 3000);
    await until(async () => (await requests()).length === 2);
    assert.equal(quiet(), 'true');
    await zoom.context('nora', { kind: 'noted', requestId: (await requests())[1]!.requestId, meetingId });
    assert.equal(quiet(), 'false', 'the room has moved on');

    // Its own request ID stays private as well, and never falls back to everyone.
    dm('42');
    voice.onDelegate('gone', 0);
    await until(async () => (await requests()).length === 3);
    const second = (await requests())[2]!;
    stream.onParticipantLeave!('42');
    await assert.rejects(zoom.chat('nora', { kind: 'reply', requestId: second.requestId, text: 'secret' }), /no longer pending/);
    assert.equal(calls.chat.length, 1);
    await zoom.context('nora', { kind: 'cancel', requestId: second.requestId, text: 'They left.', meetingId });

    // Anything said to the room, before or after a private message, keeps its own answer.
    voice.onTranscript({ speaker: 'room', startMs: 5000, endMs: 5800, text: 'Did you see my message?' });
    dm('43');
    voice.onDelegate('spoken', 6000);
    await until(async () => (await requests()).length === 4);
    const third = (await requests())[3]!;
    const mixed = buildCodeAgentDeliveryPrompt(third);
    const later = third.segments.find(part => part.replyId)!.replyId!;
    assert.ok(mixed.includes(later) && mixed.includes('zoom chat reply ' + third.requestId));
    assert.match(mixed, /That does not finish this request/);
    await zoom.chat('nora', { kind: 'reply', requestId: later, text: 'Got it' });
    assert.deepEqual(calls.chat.at(-1), ['bot-1', 'Got it', '43']);
    await zoom.context('nora', { kind: 'result', requestId: third.requestId, text: 'Yes, I answered there.', meetingId });
    assert.equal(quiet(), 'true', 'the voice could still name the message');

    dm('45');
    voice.onDelegate('private-fyi', 6000);
    await until(async () => (await requests()).length === 5);
    const privateNote = (await requests())[4]!;
    const before = updates.length;
    await zoom.context('nora', { kind: 'noted', requestId: privateNote.requestId, meetingId });
    assert.equal(updates.length, before);
    assert.equal(quiet(), 'true');
    assert.equal(calls.chat.length, 2);
    assert.ok(!zoom.activity('nora')!.requests.some(request => request.id === privateNote.requestId));

    // The room's records and the dashboard show only what the room heard.
    const shown = JSON.stringify([zoom.activity('nora'), zoom.liveConversation('nora', meetingId)]);
    assert.match(shown, /Did you see my message/);
    assert.doesNotMatch(shown, /Keep this private|private response|Got it/);
    dm('44');
    const stale = later;
    await zoom.leave('nora');
    assert.doesNotMatch(JSON.stringify(await new MeetingHistory('nora').read(meetingId)), /Keep this private|private response|Got it/);
    await zoom.join('nora', link);
    const next = media.published[1]!;
    await until(() => next.canSend());
    await next.connect('offer');
    next.onEvent('peer-ready');
    await assert.rejects(zoom.chat('nora', { kind: 'reply', requestId: stale, text: 'late' }), /no longer pending/);
  }));

test('A private Zoom message the voice could not be told about goes straight to the agent', () =>
  fixture(async ({ zoom, media, control, calls }) => {
    await zoom.configure('nora', enabled);
    control.status = 'in_call_recording';
    await zoom.join('nora', link);
    const stream = media.published[0]!;
    await until(() => stream.canSend());
    await stream.connect('offer');
    stream.onEvent('peer-ready');
    control.failUpdate = true;
    stream.onChat!({ participantId: '41', name: 'Alex', text: 'Keep this private', to: 'only_bot' });
    const messages = async () => (await new WakeQueueService('nora').list()).filter(item => item.kind === 'zoom_dm');
    await until(async () => (await messages()).length === 1);
    const [message] = await messages();
    assert.match(buildCodeAgentDeliveryPrompt(message!), /Keep this private/);
    await zoom.chat('nora', { kind: 'reply', requestId: message!.requestId, text: 'private response' });
    assert.deepEqual(calls.chat, [['bot-1', 'private response', '41']]);
    await zoom.leave('nora');
  }));

test('An admitted meeting without speech reports an unavailable transcript', () =>
  fixture(async ({ zoom, media, sessions, control }) => {
    await zoom.configure('nora', enabled);
    control.status = 'in_call_recording';
    await zoom.join('nora', link);
    await until(() => media.published[0]!.canSend());
    await media.published[0]!.connect('offer');
    const voice = sessions[0]!;
    const id = (await zoom.status('nora')).meeting!.id!;
    voice.onTranscript({ speaker: 'room', startMs: 0, endMs: 10, text: '' });
    await zoom.leave('nora', id);
    const record = await new MeetingHistory('nora').read(id);
    assert.equal(record?.meeting.transcript, 'unavailable');
    assert.deepEqual(record?.segments, []);
  }));

test('Zoom activity retains short request details for answered and unanswered questions', () =>
  fixture(async ({ zoom, media, sessions, control }) => {
    await zoom.configure('nora', enabled);
    control.status = 'in_call_recording';
    await zoom.join('nora', link);
    await until(() => media.published[0]!.canSend());
    await media.published[0]!.connect('offer');
    const voice = sessions[0]!;
    voice.onTranscript({ speaker: 'room', speakerId: '1', speakerName: 'Alice', startMs: 0, endMs: 5, text: '早'.repeat(700) });
    voice.onTranscript({ speaker: 'agent', startMs: 6, endMs: 8, text: 'mine' });
    voice.onTranscript({ speaker: 'room', speakerId: '2', speakerName: 'Bob', startMs: 9, endMs: 10, text: '问'.repeat(600) });
    voice.onTranscript({ speaker: 'room', speakerId: '1', speakerName: 'Alice', startMs: 11, endMs: 12, text: ' 好 ' });
    voice.onDelegate('unfinished');
    await until(() => zoom.activity('nora')?.requests.length === 1);
    const current = zoom.activity('nora')!;
    assert.ok(current.voiceConnectedAt);
    assert.equal(current.requests[0]?.state, 'pending');
    assert.deepEqual(current.requests[0]?.heard?.map(({ speakerName, text }) => [speakerName, text.length]), [['Bob', 600], ['Alice', 1]],
      'whole turns from the end, with their names');
    const request = current.requests[0]!;
    await zoom.context('nora', { meetingId: current.id, requestId: request.id, kind: 'progress', text: 'checking' });
    assert.deepEqual(zoom.activity('nora')?.requests[0], { ...request, state: 'progress' });
    await zoom.leave('nora', current.id);
    const [unfinished] = await new MeetingStore('nora').list();
    assert.deepEqual(unfinished?.requests, [{ ...request, state: 'unanswered' }]);
    assert.ok(unfinished?.voiceConnectedAt);

    await zoom.join('nora', link);
    await until(() => media.published[1]!.canSend());
    await media.published[1]!.connect('offer');
    sessions[1]!.onTranscript({ speaker: 'room', startMs: 0, endMs: 10, text: '已保存的问题' });
    sessions[1]!.onDelegate('saved');
    await until(() => zoom.activity('nora')?.requests.length === 1);
    const savedActivity = zoom.activity('nora')!;
    const savedRequest = savedActivity.requests[0]!;
    await zoom.context('nora', { meetingId: savedActivity.id, requestId: savedRequest.id, kind: 'result', text: '已保存的回答' });
    const answered = zoom.activity('nora')!.requests[0]!;
    assert.deepEqual(answered, { ...savedRequest, state: 'result', reply: '已保存的回答', repliedAt: answered.repliedAt });
    assert.ok(answered.repliedAt! >= savedRequest.createdAt);
    await zoom.leave('nora', savedActivity.id);
    const [saved] = await new MeetingStore('nora').list();
    assert.deepEqual(saved?.requests, [answered]);
    const history = new MeetingHistory('nora');
    const first = (await history.list({ limit: 1 }))!.meetings[0]!;
    assert.equal(first.id, savedActivity.id);
    assert.ok(!('requests' in first));
    assert.ok(!('requests' in (await history.read(first.id))!.meeting));
  }));

test('The real agent CLI can join with a discovered link and observes dashboard changes through the same host', () =>
  fixture(async ({ zoom, home, calls, media, control, sessions, updates }) => {
    const { execFile } = await import('node:child_process');
    const { startZoomBridge } = await import('../zoom/bridge.js');
    const { isFirstClassAnimaCliCommand } = await import('../activities/format.js');
    const { activityServiceForAgent } = await import('../activities/activity.service.js');
    const stop = await startZoomBridge(zoom);
    const cli = (args: string[], stdin?: string) => new Promise<string>((resolve, reject) => {
      const child = execFile(process.execPath, ['dist/server/cli/anima.js', ...args[0] === 'meeting' ? args : ['zoom', ...args]], {
        // No agent-browser here: join would start a real browser, and one that an agent of this name may be using.
        env: { ...process.env, PATH: home, ANIMA_HOME: home, ANIMA_AGENT_ID: 'nora', ANIMA_INBOX_ITEM_ID: '' },
        timeout: 8000,
      }, (error, stdout, stderr) => error ? reject(new Error(stderr)) : resolve(stdout));
      child.stdin!.end(stdin);
    });
    try {
      assert.match(await cli(['status']), /disabled/);
      await zoom.configure('nora', enabled);
      const invite = { meetingUrl: link, title: '产品周会', context: '讨论 Zoom 的首版目标' };
      assert.doesNotMatch(await cli(['join', '--help']), /--save-transcript/);
      await assert.rejects(cli(['join', '--stdin'], JSON.stringify({ ...invite, saveTranscript: false })), /Expected meetingUrl and optional title and context/);
      assert.equal((await cli(['join', '--stdin'], JSON.stringify(invite))).trim(), 'Zoom is joining the meeting.');
      assert.match(await cli(['status']), /waiting_room/);
      await cli(['voice', 'set', 'meridian']);
      assert.equal((await zoom.status('nora')).voice, 'meridian');
      assert.ok(isFirstClassAnimaCliCommand('anima zoom voice set meridian'));
      await assert.rejects(cli(['join', link]), /Already in a Zoom meeting/);
      assert.equal(calls.joins, 1);
      control.status = 'in_call_recording';
      await until(() => media.published[0]!.canSend());
      await media.published[0]!.connect('offer');
      assert.equal(sessions[0]!.voice, 'bailin');
      assert.deepEqual(sessions[0]!.meeting, { title: invite.title, context: invite.context });
      assert.doesNotMatch(await readFile(join(home, 'zoom.json'), 'utf8'), /首版目标|pwd=|12345678901/);
      const id = (await zoom.status('nora')).meeting!.id!;
      sessions[0]!.onTranscript({ speaker: 'room', startMs: 20, endMs: 40, text: '首版目标' });
      sessions[0]!.onDelegate('live-1', 40);
      await until(async () => (await zoom.status('nora')).meeting?.pendingRequests?.length === 1);
      const request = (await zoom.status('nora')).meeting!.pendingRequests![0]!;
      assert.ok((await cli(['status'])).includes(request));
      assert.match(await cli(['meeting', 'transcript', '--meeting', id, '--last', '5m', '--limit', '1']), /首版目标/);
      assert.match(await cli(['meeting', 'search', '目标', '--live', '--meeting', id]), /首版目标/);
      await cli(['meeting', 'context', '--meeting', id, '--stdin'], '首版目标');
      const reply = ['meeting', 'context', '--meeting', id, '--request', request, '--stdin'];
      const answer = '产品周会'.repeat(120);
      await assert.rejects(cli(reply, answer + '。'), /481 characters.*480 characters and retry/);
      await cli(reply, answer);
      sessions[0]!.onTranscript({ speaker: 'room', startMs: 45, endMs: 50, text: '下周再讨论。' });
      sessions[0]!.onDelegate('live-2', 50);
      await until(async () => (await zoom.status('nora')).meeting?.pendingRequests?.length === 1);
      const discussionId = (await zoom.status('nora')).meeting!.pendingRequests![0]!;
      const note = ['meeting', 'context', '--meeting', id, '--kind', 'noted'];
      await assert.rejects(cli(note), /noted updates require --request/);
      const noted = [...note, '--request', discussionId];
      await assert.rejects(cli([...noted, 'oops']), /without text/);
      await assert.rejects(cli([...noted, '--stdin'], 'oops'), /without text/);
      assert.match(await cli(noted), /Nothing sent/);
      assert.deepEqual((await zoom.status('nora')).meeting?.pendingRequests, []);
      assert.deepEqual(updates, [['inform', '首版目标', undefined], ['result', answer, 'live-1']]);
      await cli(['leave', '--meeting', id]);
      assert.match(await cli(['status']), /no active meeting/);
      const [meeting] = await new MeetingStore('nora').list();
      assert.equal(meeting?.title, invite.title);
      assert.equal(meeting?.transcript, 'saved');
      assert.match(await cli(['meeting', 'search', '首版目标']), /首版目标/);
      assert.match(await cli(['meeting', 'read', id]), /首版目标/);
      assert.ok(isFirstClassAnimaCliCommand('anima zoom join ' + link));
      const rows = await activityServiceForAgent('nora').readAll();
      assert.ok(rows.some((row) => row.payload?.effect === 'zoom.join'));
      assert.ok(rows.some((row) => row.payload?.effect === 'zoom.voice.set'));
      assert.doesNotMatch(JSON.stringify(rows), /12345678901|private|首版目标|产品周会/);

      const context = 'Quick sound check. We ruled out video and still need to choose between a checklist and a guided chat. I lead with an example.';
      await cli(['join', '--stdin', '--context', context], link);
      const stream = media.published[1]!;
      await until(() => stream.canSend());
      await stream.connect('offer');
      assert.deepEqual(sessions[1]!.meeting, { context });
      assert.equal(sessions[1]!.voice, 'meridian');
      await zoom.leave('nora');
      await cli(['join', link]);
      assert.equal(calls.joins, 3);
      const next = media.published[2]!;
      await until(() => next.canSend());
      await next.connect('offer');
      assert.equal(sessions[2]!.meeting?.context, undefined);
    } finally {
      await stop();
    }
  }));

test('Only admitted calls create records and rejoining the same Zoom link saves a separate transcript', () =>
  fixture(async ({ zoom, media, sessions, control, home }) => {
    const queue = new WakeQueueService('nora');
    const history = new MeetingHistory('nora');
    await zoom.configure('nora', enabled);
    await zoom.join('nora', link, { title: 'Lobby' });
    await zoom.leave('nora');
    assert.deepEqual((await history.list({ limit: 10 }))?.meetings, []);
    assert.deepEqual(await queue.list(), []);

    control.status = 'in_call_recording';
    await zoom.join('nora', link, { title: '设计周会', context: 'brief only' });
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
    // Nobody asked during the call, so the notice has all of it. Never the notes, the link or words after the call.
    assert.deepEqual(notice.segments?.map(turn => turn.text), ['确认日期了吗？', '我查一下。']);
    assert.doesNotMatch(JSON.stringify(events), /late|brief only|private|12345678901/);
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
    sessions[1]!.onTranscript!({ speaker: 'room', startMs: 0, endMs: 30, text: '第二次入会' });
    control.status = 'done';
    await until(async () => !(await zoom.status('nora')).meeting);
    const page = (await history.list({ limit: 10 }))!;
    assert.equal(page.meetings.length, 2);
    const last = page.meetings[0]!;
    assert.notEqual(last.id, id);
    assert.equal(last.transcript, 'saved');
    assert.deepEqual((await history.read(last.id))!.segments.map(line => line.text), ['第二次入会']);
    assert.deepEqual((await history.read(id))!.segments, record?.segments);
    assert.equal((await queue.list()).length, 2);
    assert.deepEqual(await new WakeQueueService('ash').list(), []);
    assert.equal(await new MeetingHistory('ash').read(id), undefined);
  }));

test('Restart publishes only recovered speech as partial, with one notification if recovery repeats', () =>
  fixture(async ({ zoom, calls }) => {
    await zoom.configure('nora', enabled);
    const { start } = MeetingCapture.admitted('nora', 'Interrupted');
    const store = new MeetingStore('nora');
    const now = new Date().toISOString();
    await new WakeQueueService('nora').enqueue({
      id: 'zoom:orphan', kind: 'zoom_consult', meeting: start, requestId: 'req_' + 'a'.repeat(32),
      segments: [{ speaker: 'room', startMs: 0, endMs: 1, text: 'Did the build pass?' }], receivedAt: now,
      handling: { createdAt: now, updatedAt: now, status: 'queued' },
    });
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
    const notices = await new WakeQueueService('nora').list();
    assert.deepEqual(notices.map(item => item.kind === 'meeting_ended' && item.segments?.map(line => line.text)), [['Did the build pass?']]);
  }));

test('Only enabled agents get the Zoom guide, independent of the other transports', () => {
  for (const linear of [true, false]) {
    for (const slack of [true, false]) {
      for (const feishu of [true, false]) {
        const transports = { slack, feishu, linear };
        const render = (zoom?: boolean) => buildAnimaRuntimeProfile({
          displayName: 'Nora', referencePaths: { docsPath: '/opt/Anima Docs' },
          transports: zoom === undefined ? transports : { ...transports, zoom },
        });
        assert.equal(render(), render(false));
        assert.doesNotMatch(render(), /zoom|anima meeting|GPT-Live/i);
        const enabled = render(true);
        const zoomSection = enabled.split('### Zoom')[1]?.split('### ')[0];
        assert.ok(zoomSection);
        assert.match(zoomSection, /choose your voice/);
        assert.match(zoomSection, /write it a page on how things stand/);
        assert.match(zoomSection, /why you were invited and how your colleagues expect you to participate/);
        assert.ok(zoomSection.includes('`/opt/Anima Docs/agent/zoom.md`'));
        assert.doesNotMatch(zoomSection, /transcri|consent|recording notice|anima zoom |anima meeting |--context|--title|GPT-Live tokens/i);
        assert.equal(enabled.includes('### Linear'), linear);
      }
    }
  }
});

test('The Zoom prompt points to the bundled guide with a fallback for installations without local docs', async () => {
  const profile = { displayName: 'Nora', transports: { slack: false, feishu: false, zoom: true } };
  const local = buildAnimaRuntimeProfile(profile);
  const path = local.match(/`([^`]+\/agent\/zoom\.md)`/)?.[1];
  assert.ok(path);
  const guide = await readFile(path, 'utf8');
  assert.match(guide, /anima zoom join/);
  assert.match(guide, /anima zoom voice set/);
  assert.match(guide, /--context/);
  assert.match(guide, /a page on how things stand/);
  assert.match(guide, /anima history --channel/);
  assert.match(guide, /[Ee]veryone on the call can hear your voice/);
  assert.match(guide, /sound like yourself/);
  assert.doesNotMatch(guide, /--title|meetingUrl/);
  const fallback = buildAnimaRuntimeProfile({ ...profile, referencePaths: {} });
  assert.ok(fallback.includes('https://github.com/MeetQuinn/anima/blob/main/docs/agent/zoom.md'));
});

test('Zoom screen access is off until configured and presentation controls never switch meetings', (t) =>
  fixture(async ({ zoom, calls, control, media }) => {
    const app = buildWebApp(undefined, zoom);
    const shown = await fakeChrome(t);
    const page = { kind: 'browser', address: shown.address } as const;
    const ready = { kind: 'ready', address: shown.address } as const;
    const closed = () => shown.requests.filter(({ method }) => method === 'Browser.close').length;
    const share = async (tabs: number) => {
      const started = zoom.shareScreen('nora', page);
      await until(() => shown.watched().length === tabs);
      shown.draw('a', 'picture');
      return started;
    };
    try {
      const status = await zoom.configure('nora', enabled);
      assert.equal(status.receiveScreen, false);
      assert.equal(status.receiveCamera, false);
      assert.equal(status.localPresentation, 'off');
      await assert.rejects(zoom.shareScreen('nora', page), /Join a Zoom/);
      await assert.rejects(zoom.shareScreen('nora', ready), /has ended/);
      await zoom.join('nora', link);
      const stream = media.published[0]!;
      assert.equal(stream.receiveScreen, false);
      await assert.rejects(zoom.shareScreen('nora', page), /Join a Zoom/);
      control.status = 'in_call_recording';
      await until(() => stream.canSend());
      await stream.connect('offer');
      stream.onEvent('peer-ready');
      await assert.rejects(zoom.shareScreen('ash', page), /Join a Zoom/);
      await assert.rejects(zoom.shareScreen('nora', { kind: 'window', id: 4 }), /Present from this Mac/);
      const cancelled = assert.rejects(share(1), /cancelled/);
      await until(() => calls.presentations.length === 1);
      assert.deepEqual(calls.presentations, ['bot-1']);
      const current = (await zoom.status('nora')).meeting!;
      assert.doesNotMatch(JSON.stringify(current), /devtools|webhooks|bot-1/);
      assert.equal(current.presentation?.source, 'browser');
      const stop = '/api/agents/nora/zoom/meetings/' + current.id + '/stop-sharing';
      assert.equal((await app.inject({ method: 'POST', url: stop })).statusCode, 200);
      await cancelled;
      assert.deepEqual(calls.stops, ['bot-1']);
      assert.equal((await zoom.status('nora')).meeting?.state, 'speaking');
      assert.equal(stream.signal.aborted, false);
      assert.equal(calls.connects, 1);
      await zoom.leave('nora');
      await zoom.configure('nora', { ...enabled, receiveScreen: true, localPresentation: 'windows' });
      await zoom.configure('nora', { enabled: true, voice: 'tanyang' });
      assert.equal((await zoom.status('nora')).localPresentation, 'windows');
      await zoom.join('nora', link);
      const next = media.published[1]!;
      assert.equal(next.receiveScreen, true);
      assert.equal(next.receiveCamera, false);
      await until(() => next.canSend());
      await next.connect('offer');
      next.onEvent('peer-ready');
      const ended = assert.rejects(share(2), /cancelled/);
      await until(() => calls.presentations.length === 2);
      assert.equal((await app.inject({ method: 'POST', url: stop })).statusCode, 409);
      assert.deepEqual(calls.stops, ['bot-1']);
      await zoom.leave('nora');
      await ended;
      assert.equal(next.signal.aborted, true);
      await zoom.configure('nora', { ...enabled, receiveScreen: true, receiveCamera: true });
      assert.equal((await zoom.configure('nora', enabled)).receiveCamera, true);
      await zoom.join('nora', link);
      assert.equal(media.published[2]!.receiveCamera, true);
      assert.equal(closed(), 0, 'a browser that was only shared belongs to the agent');
      // Anima started this one for the call, while it was still waiting to be let in.
      await zoom.shareScreen('nora', ready);
      await zoom.leave('nora');
      await until(() => closed() === 1);
      assert.equal((await zoom.configure('nora', { ...enabled, receiveScreen: false })).receiveCamera, false);
      assert.equal((await zoom.configure('nora', { ...enabled, receiveScreen: true })).receiveCamera, false);
      await zoom.configure('nora', { ...enabled, enabled: false });
      const reset = await zoom.configure('nora', enabled);
      assert.equal(reset.receiveScreen, false);
      assert.equal(reset.receiveCamera, false);
      assert.equal(reset.localPresentation, 'off');
    } finally {
      await app.close();
    }
  }));
