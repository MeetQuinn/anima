import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import test from 'node:test';

import { listFolder, recentDocuments, searchFolder } from '../kb/document-folder.js';
import { dateOf, titleIn, walkDocuments } from '../kb/documents.js';
import { searchText, snippetAt, textBlocks } from '../kb/text-search.js';
import { defaultAgentConfig, withTempAnimaHome, writeAgentConfigs } from './helpers/harness.js';

// A folder of files read as documents. The list is the folder as it is on disk;
// agents' own folders are known from the agents, never from what they are called.

async function withFolder(files: string[], body: (root: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'anima-documents-'));
  try {
    for (const path of files) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), `# ${path.replace(/^.*\//, '').replace(/\.md$/, '')}\n`);
    }
    await withTempAnimaHome(async (stateDir) => {
      const agent = defaultAgentConfig('kim');
      await writeAgentConfigs(stateDir, [{ ...agent, homePath: join(root, 'people/kim') }]);
      await body(root);
    });
  } finally {
    await rm(root, { force: true, recursive: true });
  }
}

const names = async (root: string, path: string) => (await listFolder(root, path, undefined)).entries.map((entry) => entry.name);

test('a name starts with a date only when that is one', () => {
  assert.equal(dateOf('2026-12-24-standup'), '2026-12-24');
  assert.equal(dateOf('20261224_export.md'), '2026-12-24');
  assert.equal(dateOf('2026-11.md'), '2026-11');
  assert.equal(dateOf('pump-views-2026-12-14.md'), undefined);
  assert.equal(dateOf('20264512.md'), undefined);
  assert.equal(dateOf('1794737091.md'), undefined);
  assert.equal(dateOf('2026-06-31.md'), undefined);
});

test('a title comes from the front matter or the first top heading outside code', () => {
  assert.equal(titleIn('---\ntitle: "Plan"\n---\n# Other'), 'Plan');
  assert.equal(titleIn('```\n# a comment\n```\n\n# The **real** [title](x.md)'), 'The real title');
  assert.equal(titleIn('no heading'), undefined);
});

test('a folder is listed as it is on disk: folders, then files, by name, and hidden ones last', async () => {
  await withFolder(
    ['b.md', 'A.pdf', 'README.md', 'c10.md', 'c9.md', '.env', '.git/config', 'zeta/data.json', 'rfcs/README.md', 'rfcs/only.md', 'one/plan.md'].map((path) => `kb/${path}`),
    async (parent) => {
      const root = join(parent, 'kb');
      const { entries, page } = await listFolder(root, '', undefined);
      assert.deepEqual(entries.map(({ name }) => name), ['one', 'rfcs', 'zeta', 'A.pdf', 'b.md', 'c9.md', 'c10.md', 'README.md', '.git', '.env']);
      assert.equal(page, 'README.md');
      // A folder opens its README, and no other document stands for it.
      assert.deepEqual(entries.slice(0, 2), [
        { name: 'one', path: 'one', type: 'dir' },
        { name: 'rfcs', path: 'rfcs', type: 'dir', page: 'rfcs/README.md' },
      ]);
      assert.deepEqual(await names(root, 'rfcs'), ['only.md', 'README.md']);
    },
  );
});

test('where most names start with a date the newest is first', async () => {
  await withFolder(
    [
      'log/about.md', 'log/2026-12-01.md', 'log/2026-12-03-review.md', 'log/2026-12-03-plan.md',
      'rfcs/README.md', 'rfcs/2026-11-13-first.md', 'rfcs/2026-11-18-second.md',
      'meetings/2026-12-02/a.md', 'meetings/2026-12-04/a.md', 'meetings/b.md', 'meetings/a.md',
      'plans/b-2026-12-02.md', 'plans/a-2026-12-01.md', 'plans/2026-12-03.md',
    ],
    async (root) => {
      assert.deepEqual(await names(root, 'log'), ['about.md', '2026-12-03-plan.md', '2026-12-03-review.md', '2026-12-01.md']);
      assert.deepEqual(await names(root, 'rfcs'), ['README.md', '2026-11-18-second.md', '2026-11-13-first.md']);
      assert.deepEqual(await names(root, 'meetings'), ['2026-12-04', '2026-12-02', 'a.md', 'b.md']);
      assert.deepEqual(await names(root, 'plans'), ['2026-12-03.md', 'a-2026-12-01.md', 'b-2026-12-02.md']);
    },
  );
});

test('what agents keep in their own folders is not in what changed, and comes last in a search', async () => {
  await withFolder(
    ['agents/roadmap.md', 'agents/team.md', 'people/kim/roadmap.md', 'people/kim/notes/x.md', 'roles/roadmap.md', 'roles/x.md'],
    async (root) => {
      assert.deepEqual(await names(root, ''), ['agents', 'people', 'roles']);
      assert.ok((await recentDocuments(root)).every((doc) => !doc.path.startsWith('people/')));
      const { matches } = await searchFolder(root, 'roadmap');
      assert.equal(matches.length, 3);
      assert.equal(matches.at(-1)?.path, 'people/kim/roadmap.md');
      // Opened as its own root, the agent's folder is like any other.
      assert.equal((await recentDocuments(join(root, 'people/kim'))).length, 2);
    },
  );
});

test('a document is found by its path, in any form one is passed on', async () => {
  await withFolder(
    ['work/reviews/README.md', 'work/reviews/range/README.md', 'work/reviews/range/fig/chart.png', 'work/reviews/range/more.md', 'other/range/README.md'],
    async (root) => {
      const found = async (query: string) => (await searchFolder(root, query)).matches.map(({ path }) => path);
      const range = 'work/reviews/range/README.md';
      for (const path of [range, `\`${range}\``, `./${range}`, `${range}:12`, `${range}#a-heading`, `${root}/${range}`, `~/somewhere/${range}`, `${range}.`, `(${range}),`]) {
        assert.deepEqual(await found(path), [range], path);
      }
      // A folder is its own page first, then what is in it.
      assert.deepEqual(await found('work/reviews/range/'), [range, 'work/reviews/range/more.md', 'work/reviews/range/fig/chart.png']);
      assert.deepEqual(await found('reviews/range/readme.md'), [range]);
      assert.deepEqual(await found('range/fig/chart.png'), ['work/reviews/range/fig/chart.png']);
      assert.equal((await found(`~/${basename(root)}/other`))[0], 'other/range/README.md');
      // One name is not enough to go by when the rest is not here.
      assert.deepEqual(await found('nowhere/README.md'), []);
      assert.deepEqual((await searchText(root, range)).matches, []);
    },
  );
});

test('the file whose whole path was typed comes before any that only ends like it', async () => {
  await withFolder(['b/_scratch/notes/plan.md', 'b/notes/index.md', 'a/notes/plan.md', 'a/notes/index.md'], async (root) => {
    const found = async (query: string) => (await searchFolder(root, query)).matches.map(({ path }) => path);
    assert.deepEqual(await found('b/_scratch/notes/plan.md'), ['b/_scratch/notes/plan.md']);
    assert.deepEqual(await found(`${root}/b/_scratch/notes/plan.md`), ['b/_scratch/notes/plan.md']);
    assert.deepEqual(await found('b/_scratch/notes/'), ['b/_scratch/notes/plan.md']);
    assert.deepEqual(await found('c/notes/plan.md'), ['a/notes/plan.md']);
    // Through a linked folder it is listed by the path it opens by; through one that leads out, not at all.
    await symlink(join(root, 'b/_scratch/notes'), join(root, 'b/linked'));
    await symlink(dirname(process.execPath), join(root, 'b/out'));
    assert.deepEqual(await found('b/linked/plan.md'), ['b/_scratch/notes/plan.md']);
    assert.deepEqual(await found(`b/out/${basename(process.execPath)}`), []);
    // One that ends like it and says it is still found in the text.
    await writeFile(join(root, 'a/notes/index.md'), '# Index\n\nSee b/notes/index.md\n');
    assert.deepEqual(await found('b/notes/index.md'), ['b/notes/index.md']);
    assert.deepEqual((await searchText(root, 'b/notes/index.md')).matches.map(({ path }) => path), ['a/notes/index.md']);
  });
});

test('a link is listed without reading what it leads to', async () => {
  await withFolder(['in/a.md', 'in/b.md', 'secret/README.md'], async (root) => {
    await symlink(join(root, 'secret/README.md'), join(root, 'in/README.md'));
    await symlink(join(root, 'secret'), join(root, 'in/folder'));
    const page = await listFolder(join(root, 'in'), '', undefined, { linkedFolders: true });
    assert.equal(page.page, undefined);
    assert.equal(page.entries.find((entry) => entry.name === 'README.md')?.title, undefined);
    assert.deepEqual(page.entries.find((entry) => entry.name === 'folder'), { name: 'folder', path: 'folder', type: 'dir' });
  });
});

test('a walk that is told to stop says that there may be more', async () => {
  await withFolder(['a.md', 'b/c.md'], async (root) => {
    assert.deepEqual((await walkDocuments(root)).documents.map((doc) => doc.path), ['a.md', 'b/c.md']);
    let asked = 0;
    const cut = await walkDocuments(root, { shouldStop: () => (asked += 1) > 2 });
    assert.deepEqual(cut.documents.map((doc) => doc.path), ['a.md']);
    assert.equal(cut.truncated, true);
    assert.equal((await searchFolder(root, 'c', {}, () => true)).truncated, true);
  });
});

test('a document is searched as its reader sees it', () => {
  const blocks = textBlocks(
    '---\nowner: kim\n---\n# The **plan**\n\nOne line\nand its [second](https://x.dev/hidden).\n<!-- hidden -->\n- [ ] a *task*\n\n| Who | What |\n|---|---|\n| Kim | `a_b` |\n\n```\n# code\n```\n中文一行\n接着写\n',
  );
  assert.deepEqual(blocks, [
    { text: 'The plan', heading: true },
    { text: 'One line and its second.', heading: false },
    { text: 'a task', heading: false },
    { text: 'Who · What', heading: false },
    { text: 'Kim · a_b', heading: false },
    { text: '# code', heading: false },
    { text: '中文一行接着写', heading: false },
  ]);
  assert.deepEqual(textBlocks('Fish &amp; chips[^1], `&amp;`\n\n[^1]: Said twice').map(({ text }) => text), ['Fish & chips, &amp;', 'Said twice']);
  const long = `${'Something else was said first. '.repeat(3)}The answer is here, ${'and more '.repeat(30)}`;
  assert.match(snippetAt(long, long.indexOf('answer')), /^The answer is here, .*…$/);
});

test('documents are found by what they say: together before apart, the team’s before an agent’s, and not by title again', async () => {
  await withFolder(['blue whale.md', 'people/kim/heading.md'], async (root) => {
    const write = (path: string, text: string) => writeFile(join(root, path), text);
    await write('line.md', 'A whale is not always blue.\n');
    await write('text.md', 'Then a blue\nwhale came.\n');
    await write('heading.md', '## The Blue Whale\n');
    await write('apart.md', 'Blue.\n\nWhale.\n');
    await write('link.md', '[This](https://x.dev/blue%20whale) <!-- a blue whale -->\n');
    await write('people/kim/heading.md', '## Blue whale\n');
    assert.deepEqual((await searchText(root, 'blue whale')).matches.map(({ path, snippet }) => [path, snippet]), [
      ['heading.md', 'The Blue Whale'],
      ['text.md', 'Then a blue whale came.'],
      ['line.md', 'A whale is not always blue.'],
      ['people/kim/heading.md', 'Blue whale'],
    ]);
    // Words on different lines are an answer only when no line has them all.
    assert.deepEqual((await searchText(root, 'came then')).matches.map(({ path }) => path), ['text.md']);
  });
});

test('no document can break a search: letters that grow in lower case, and a line of a megabyte', async () => {
  await withFolder([], async (root) => {
    await writeFile(join(root, 'team.md'), 'İnsan Kaynakları, İSG ve İdari İşler İletişim: Ali\n');
    assert.deepEqual((await searchText(root, 'ali')).matches.map(({ snippet }) => snippet), ['…İSG ve İdari İşler İletişim: Ali']);
    assert.deepEqual((await searchText(root, 'İdari')).matches.map(({ path }) => path), ['team.md']);
    assert.deepEqual((await searchText(root, 'ALI İnsan')).matches.map(({ path }) => path), ['team.md']);
    // Each of these took from seconds to minutes when every place was compared with every other.
    await writeFile(join(root, 'data.md'), '{"blue":1,"whale":2},'.repeat(45_000));
    await writeFile(join(root, 'marks.md'), `${'<!-- [a](<b '.repeat(80_000)} blue whale`);
    assert.deepEqual((await searchText(root, 'whale blue')).matches.map(({ path }) => path).sort(), ['data.md', 'marks.md']);
  });
});
