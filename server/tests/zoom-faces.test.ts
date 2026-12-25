import assert from 'node:assert/strict';
import test from 'node:test';

import { zoomFaces } from '../zoom/faces.js';

const person = (realName: string, more = {}) => ({ id: realName, teamId: 'T1', syncedAt: '', realName, avatarUrl: `https://slack.test/${realName}`, ...more });
const people = [
  person('Ada Byron'), person('李本'), person('김민준', { teamId: undefined }), person('Ben'), person('Иван'), person('Sam Lee'), person('Sam Lee'),
  person('Gone Person', { deleted: true }), person('Other Company', { teamId: 'T2' }), person('Kim Fox'), person('Kim Fox', { teamId: 'T2' }), person('Some App', { isBot: true }),
];
const agents = [{ name: 'Milo (AI)', avatarUrl: 'https://anima.test/milo' }, { name: 'Iris (AI)' }];

test('A Zoom name borrows a picture only from the one whole name it matches', async () => {
  const names = ['ada  BYRON', '李本', '김민준', 'Milo (AI)', 'Milo', 'Iris (AI)', 'Ben', 'Иван', 'Sam Lee', 'Gone Person', 'Other Company', 'Kim Fox', 'Some App', 'constructor'];
  assert.deepEqual(await zoomFaces('nora', names, { agents: async () => agents, workspace: async () => ({ teamId: 'T1', users: people }) }), [
    ['ada  BYRON', 'https://slack.test/Ada Byron'], ['李本', 'https://slack.test/李本'],
    ['김민준', 'https://slack.test/김민준'], ['Milo (AI)', 'https://anima.test/milo'],
  ]);
});

test('Without Slack, the agents of this server still have their pictures', async () => {
  assert.deepEqual(await zoomFaces('nora', ['Ada Byron', 'Milo (AI)'], {
    agents: async () => agents, workspace: async () => { throw new Error('No Slack token'); },
  }), [['Milo (AI)', 'https://anima.test/milo']]);
});
