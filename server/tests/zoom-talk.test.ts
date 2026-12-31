import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';

import { MeetingUpdateText, type TalkResult } from '../../shared/meeting.js';
import { MeetingSession } from '../zoom/meeting-session.js';
import { PART_INTRO } from '../zoom/talk-part.js';
import { withAnimaHome } from './anima-home.js';

const first = '你看，整个页面变深了。你说一句话，它把做好的东西拿回来。';
const second = '不同的人、不同的地方，同一个大脑。在 Slack 里说过的事，会上它还记得。';

const state = (outcome?: TalkResult | Error) => outcome && 'state' in outcome ? outcome.state : outcome;

// A call without Zoom or a voice. Time only moves with `pass`.
async function talk(t: TestContext, body: (call: Awaited<ReturnType<typeof open>>) => Promise<void>) {
  const home = await mkdtemp(join(tmpdir(), 'anima-talk-'));
  try {
    await withAnimaHome(home, async () => {
      const call = await open(t);
      try { await body(call); } finally { await call.session.close(); }
    });
  }
  finally { await rm(home, { force: true, recursive: true }); }
}
async function open(t: TestContext) {
  const session = new MeetingSession('nora', 'Nora (AI)', {
    start: { id: 'mtg_' + 'a'.repeat(32), title: 'Weekly', startedAt: new Date().toISOString() }, receive() {},
  });
  const given: string[] = [];
  session.attach({ update: async (_kind: string, text: string) => { given.push(text); } } as unknown as Parameters<MeetingSession['attach']>[0]);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const at = { startMs: 0, endMs: 0 };
  const settle = () => new Promise<void>(resolve => setImmediate(resolve));
  return {
    session, given,
    begin: async (text: string) => {
      let outcome: TalkResult | Error | undefined;
      session.say(text).then(result => { outcome = result; }, (error: Error) => { outcome = error; });
      await settle();
      return () => outcome;
    },
    /** The voice goes on without a pause, or after a silence of `afterMs`. */
    voice: async (text: string, afterMs = 0) => {
      at.startMs = at.endMs + afterMs;
      at.endMs = at.startMs + 200;
      session.hear({ speaker: 'agent', text, ...at });
      await settle();
    },
    room: async (text: string, more = {}) => { session.hear({ speaker: 'room', text, ...at, ...more }); await settle(); },
    pass: async (ms: number) => { t.mock.timers.tick(ms); await settle(); },
  };
}

test('A part ends shortly before its last words, and the next one counts them too', t => talk(t, async ({ given, begin, voice, pass }) => {
  let part = await begin(first);
  assert.deepEqual(given, [PART_INTRO + first]);
  await voice('你看，整个页面变深了。你说一句话，');
  await pass(1_000);
  assert.equal(part(), undefined);
  await voice('它把');
  assert.equal(state(part()), 'said');

  part = await begin(second);
  await voice('做好的东西拿回来。不同的人、不同的地方，同一个大脑。在 Slack 里');
  assert.equal(part(), undefined, 'the rest of the first part is not the second');
  await voice('说过的事，会上');
  assert.equal(state(part()), 'said');
}));

test('After a silence nothing is left of the last part, whether the next one came before or after it', t => talk(t, async ({ begin, voice }) => {
  const long = 'The export bug is fixed. It goes out with the release on Thursday, and Sam checks the old files after that, by hand.';
  const short = 'And this is the start page. Ana wrote it.';
  for (const silentMs of [6_000, 1_500]) {
    let part = await begin(long);
    await voice('The export bug is fixed. It goes out with the release on Thursday, and Sam checks the old files');
    assert.equal(state(part()), 'said');
    part = await begin(short);
    await voice(short, silentMs);
    assert.equal(state(part()), 'said');
  }

  // Without a silence, the voice may still be on the last part.
  let part = await begin(long);
  await voice('The export bug is fixed. It goes out with the release on Thursday, and Sam checks the old files');
  part = await begin(short);
  await voice('after that, by hand. And this is');
  assert.equal(part(), undefined);
  await voice(' the start page.');
  assert.equal(state(part()), 'said');

  // The voice says something else before the next part.
  part = await begin(long);
  await voice('The export bug is fixed. It goes out with the release on Thursday, and Sam checks the old files');
  await voice('So,', 2_000);
  part = await begin(short);
  await voice(short);
  assert.equal(state(part()), 'said');
}));

test('A shorter version of a part counts as said once the voice reaches its last words or falls silent', t => talk(t, async ({ begin, voice, pass }) => {
  const shorter = '页面变深了。你说一句，它把做好的东西拿回来。不同的地方，同一个大脑。说过的事，';
  let part = await begin(first + second);
  await voice(shorter);
  assert.equal(part(), undefined);
  await voice('会上它还记得。');
  assert.equal(state(part()), 'said');

  part = await begin(first + second);
  await voice(shorter);
  await pass(1_100);
  assert.equal(part(), undefined);
  await pass(100);
  assert.equal(state(part()), 'said');
}));

test('A voice that breaks off or never starts ends the talk', t => talk(t, async ({ session, begin, voice, pass }) => {
  let part = await begin(first);
  await voice('你看，');
  await pass(2_000);
  assert.equal(part(), undefined);
  await pass(1_000);
  assert.deepEqual(part(), { state: 'stopped', said: '你看，', heard: '' });

  part = await begin(first);
  await pass(7_000);
  assert.deepEqual(part(), { state: 'stopped', said: '', heard: '' });

  part = await begin(first);
  await session.close();
  await pass(0);
  assert.match(String(part()), /call has ended/);
}));

test('Someone who speaks up ends the talk when their sentence is over, and a nod does not', t => talk(t, async ({ given, begin, voice, room, pass }) => {
  let part = await begin(first);
  await voice('你看，');
  await room('嗯，');
  await voice('整个页面变深了。');
  await room('好的。');
  await pass(1_000);
  assert.equal(part(), undefined);
  await room('等一下，');
  await voice('你说一句话，它把做好的');
  await pass(900);
  await room('这个要装什么吗？');
  await pass(900);
  assert.equal(part(), undefined);
  await pass(100);
  assert.deepEqual(part(), { state: 'interrupted', said: '你看，整个页面变深了。你说一句话，它把做好的', heard: '嗯，好的。等一下，这个要装什么吗？' });

  // Their words were told once. The talk can go on, until someone speaks while the screen changes.
  part = await begin(first);
  await voice(first);
  assert.equal(state(part()), 'said');
  await room('停一下');
  given.length = 0;
  part = await begin(second);
  await pass(1_000);
  assert.deepEqual(part(), { state: 'interrupted', said: '', heard: '停一下' });
  assert.deepEqual(given, []);
}));

test('A nod comes in many forms, and one with a question behind it is not a nod', t => talk(t, async ({ begin, voice, room, pass }) => {
  for (const nod of ['Mm-hmm.', 'Mhmm', 'Hmm.', 'mm-hm', 'Uh-huh', 'Yup, got it.', 'Alright, thanks!', 'Thank you.', '没问题，谢谢。']) {
    const part = await begin(first);
    await room(nod);
    await pass(1_000);
    await voice(first);
    assert.equal(state(part()), 'said', nod);
  }
  for (const words of ['Hmm, no.', 'Okay, wait.', '好像不对。']) {
    const part = await begin(first);
    await room(words);
    await pass(1_000);
    assert.equal(state(part()), 'interrupted', words);
  }
}));

test('A chat message waits for the end of the part, and a private one stays out of it', t => talk(t, async ({ given, begin, voice, room, pass }) => {
  let part = await begin(first);
  await room('Which team?', { medium: 'chat' });
  await pass(2_000);
  assert.equal(part(), undefined);
  await voice(first);
  assert.deepEqual(part(), { state: 'interrupted', said: first, heard: 'Which team?' });

  part = await begin(second);
  await room('Is Tom leaving?', { medium: 'chat', private: true });
  await voice(second);
  assert.deepEqual(part(), { state: 'said', said: second, heard: '' });

  // Between two parts, the next one isn't said at all.
  given.length = 0;
  await room('Wait, which team?', { medium: 'chat' });
  part = await begin(first);
  assert.deepEqual(part(), { state: 'interrupted', said: '', heard: 'Wait, which team?' });
  assert.deepEqual(given, []);
}));

test('The longest part still fits into one update for the voice', () => {
  assert.ok(MeetingUpdateText.safeParse(PART_INTRO + 'a'.repeat(300)).success);
});
