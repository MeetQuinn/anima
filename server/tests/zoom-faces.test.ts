import assert from 'node:assert/strict';
import test from 'node:test';

import { zoomFaces } from '../zoom/faces.js';

const person = (realName: string, more = {}) => ({ id: realName, syncedAt: '', realName, avatarUrl: `https://slack.test/${realName}`, ...more });
const people = [
  person('Ada Byron'), person('李本'), person('Ben'), person('Sam Lee'), person('Sam Lee'),
  person('Gone Person', { deleted: true }), person('Other Company', { isStranger: true }), person('Some App', { isBot: true }),
];
const agents = [{ name: 'Milo (AI)', avatarUrl: 'https://anima.test/milo' }, { name: 'Iris (AI)' }];

test('A Zoom name borrows a picture only from the one whole name it matches', async () => {
  const names = ['ada  BYRON', '李本', 'Milo (AI)', 'Milo', 'Iris (AI)', 'Ben', 'Sam Lee', 'Gone Person', 'Other Company', 'Some App', 'constructor'];
  assert.deepEqual(await zoomFaces('nora', names, { agents: async () => agents, people: async () => people }), [
    ['ada  BYRON', 'https://slack.test/Ada Byron'], ['李本', 'https://slack.test/李本'], ['Milo (AI)', 'https://anima.test/milo'],
  ]);
});

test('Without Slack, the agents of this server still have their pictures', async () => {
  assert.deepEqual(await zoomFaces('nora', ['Ada Byron', 'Milo (AI)'], {
    agents: async () => agents, people: async () => { throw new Error('No Slack token'); },
  }), [['Milo (AI)', 'https://anima.test/milo']]);
});
