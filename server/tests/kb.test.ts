import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';

import { createWebServer } from '../web/app.js';
import { defaultKbRegistryService } from '../kb/kb.service.js';
import { withAnimaHome } from './anima-home.js';

interface KbFixture {
  homeDir: string;
  repoDir: string;
}

// Builds a temp ANIMA_HOME with a single kb root. The KB is a plain file
// browser: `.gitignore` is content, not a filter, so gitignored files are as
// visible as any other. Only `.git/` metadata is skipped. We add ordinary
// files, gitignored files, a `.git/` metadata directory, and symlinks —
// covering every boundary branch.
async function setupKb(prefix: string): Promise<KbFixture> {
  const homeDir = await mkdtemp(join(tmpdir(), `${prefix}-home-`));
  const repoDir = await mkdtemp(join(tmpdir(), `${prefix}-repo-`));

  await mkdir(join(repoDir, 'docs'), { recursive: true });
  await writeFile(join(repoDir, 'README.md'), '# Title\n\nSome **markdown** body.\n', 'utf8');
  await writeFile(join(repoDir, 'docs', 'data.json'), '{"key":"value","n":1}\n', 'utf8');
  await writeFile(
    join(repoDir, 'docs', 'report.html'),
    '<!doctype html><html><body><h1>Report</h1><script>console.log("interactive")</script></body></html>\n',
    'utf8',
  );
  await writeFile(join(repoDir, 'docs', 'app.ts'), 'export const answer = 42;\n', 'utf8');
  await writeFile(join(repoDir, '.gitignore'), 'secret.txt\nignored/\n*.env\n!keep.env\n', 'utf8');
  // Gitignored paths — visible like everything else (totoday 2026-08-29).
  await writeFile(join(repoDir, 'secret.txt'), 'TOPSECRET-TOKEN\n', 'utf8');
  await mkdir(join(repoDir, 'ignored'), { recursive: true });
  await writeFile(join(repoDir, 'ignored', 'hidden.txt'), 'hidden\n', 'utf8');
  await writeFile(join(repoDir, 'fake.env'), 'FAKE_ENV_SECRET\n', 'utf8');
  await writeFile(join(repoDir, 'keep.env'), 'allowed by negation\n', 'utf8');
  // Untracked/uncommitted by git terms: present on disk and therefore visible.
  await writeFile(join(repoDir, 'untracked.txt'), 'not added to git\n', 'utf8');
  await writeFile(join(repoDir, 'docs', 'untracked-target.md'), 'untracked target\n', 'utf8');
  await mkdir(join(repoDir, '.git'), { recursive: true });
  await writeFile(join(repoDir, '.git', 'config'), '[core]\n', 'utf8');
  await mkdir(join(repoDir, 'docs', '.git'), { recursive: true });
  await writeFile(join(repoDir, 'docs', '.git', 'nested-marker'), 'nested metadata\n', 'utf8');
  // Symlink pointing at a visible file; allowed only because the resolved target
  // remains under the root and is itself visible.
  await symlink('README.md', join(repoDir, 'link.md'));
  await symlink('docs/untracked-target.md', join(repoDir, 'untracked-link.md'));
  await symlink('/etc/passwd', join(repoDir, 'escape-link.md'));

  await writeFile(
    join(homeDir, 'config.json'),
    `${JSON.stringify({}, null, 2)}\n`,
    'utf8',
  );
  await writeTestKbConfig(homeDir, { id: 'test', label: 'Test', path: repoDir });

  return { homeDir, repoDir };
}

async function writeTestKbConfig(
  homeDir: string,
  kb: { id: string; label: string; path: string },
): Promise<void> {
  const dir = join(homeDir, 'kbs', kb.id);
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, 'config.json'),
    `${JSON.stringify({ label: kb.label, path: kb.path }, null, 2)}\n`,
    'utf8',
  );
}

async function withServer(
  homeDir: string,
  body: (base: string) => Promise<void>,
): Promise<void> {
  await withAnimaHome(homeDir, async () => {
    defaultKbRegistryService.clearCaches();
    const server = await createWebServer();
    try {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Expected TCP address');
      await body(`http://127.0.0.1:${address.port}`);
    } finally {
      server.close();
      defaultKbRegistryService.clearCaches();
    }
  });
}

// Issue #535: point the directory-browse root at a temp dir so browse/mkdir
// tests never touch the operator's real home. kb.service.ts reads the env var
// at call time, so per-test scoping with restore-on-failure is safe.
async function withBrowseRoot<T>(root: string, body: () => Promise<T>): Promise<T> {
  const previous = process.env.ANIMA_KB_BROWSE_ROOT;
  process.env.ANIMA_KB_BROWSE_ROOT = root;
  try {
    return await body();
  } finally {
    if (previous === undefined) delete process.env.ANIMA_KB_BROWSE_ROOT;
    else process.env.ANIMA_KB_BROWSE_ROOT = previous;
  }
}

test('kb roots endpoint lists configured roots without paths', async () => {
  const { homeDir, repoDir } = await setupKb('anima-kb-roots');
  try {
    await withServer(homeDir, async (base) => {
      const res = await fetch(`${base}/api/kbs`);
      assert.equal(res.status, 200);
      const body = (await res.json()) as {
        kbs: Array<{ id: string; label: string; teamId: string; path?: string }>;
      };
      // Legacy config on disk has no teamId, so it reads back as the default team.
      assert.deepEqual(body.kbs, [{ id: 'test', label: 'Test', teamId: 'default' }]);
      assert.equal(body.kbs[0] && 'path' in body.kbs[0], false, 'absolute path must not leak');
    });
  } finally {
    await rm(homeDir, { force: true, recursive: true });
    await rm(repoDir, { force: true, recursive: true });
  }
});

test('kb roots can be added and removed without restarting the web app', async () => {
  const { homeDir, repoDir } = await setupKb('anima-kb-mutate');
  const secondRepo = await mkdtemp(join(tmpdir(), 'anima-kb-mutate-second-'));
  try {
    await writeFile(join(secondRepo, 'SECOND.md'), '# Second\n', 'utf8');
    await mkdir(join(secondRepo, '.git'), { recursive: true });
    await writeFile(join(secondRepo, '.git', 'config'), '[core]\n', 'utf8');

    await withServer(homeDir, async (base) => {
      const add = await fetch(`${base}/api/kbs`, {
        body: JSON.stringify({ id: 'second', label: 'Second', path: secondRepo, teamId: 'content' }),
        headers: { 'content-type': 'application/json' },
        method: 'POST',
      });
      assert.equal(add.status, 200);
      // The new KB round-trips its assigned team; the legacy one degrades to default.
      assert.deepEqual(await add.json(), {
        kbs: [
          { id: 'second', label: 'Second', teamId: 'content' },
          { id: 'test', label: 'Test', teamId: 'default' },
        ],
      });

      // The mutation clears the 5 s root cache, so the new root is browsable
      // immediately without a serve bounce.
      const entries = await fetch(`${base}/api/kbs/second/entries`);
      assert.equal(entries.status, 200);
      const entriesBody = (await entries.json()) as { page?: string; entries: Array<{ name: string }> };
      assert.deepEqual(entriesBody.entries.map((entry) => entry.name), ['SECOND.md']);
      assert.equal(entriesBody.page, undefined, 'only a README is what a folder opens');

      const duplicate = await fetch(`${base}/api/kbs`, {
        body: JSON.stringify({ id: 'second', label: 'Duplicate', path: secondRepo, teamId: 'content' }),
        headers: { 'content-type': 'application/json' },
        method: 'POST',
      });
      assert.equal(duplicate.status, 409);

      const rename = await fetch(`${base}/api/kbs/second/rename`, {
        body: JSON.stringify({ label: 'Second Renamed' }),
        headers: { 'content-type': 'application/json' },
        method: 'POST',
      });
      assert.equal(rename.status, 200);
      // Rename preserves the KB's team.
      assert.deepEqual(await rename.json(), {
        kbs: [
          { id: 'second', label: 'Second Renamed', teamId: 'content' },
          { id: 'test', label: 'Test', teamId: 'default' },
        ],
      });

      const badRename = await fetch(`${base}/api/kbs/second/rename`, {
        body: JSON.stringify({ label: ' ' }),
        headers: { 'content-type': 'application/json' },
        method: 'POST',
      });
      assert.equal(badRename.status, 400);

      const missing = await fetch(`${base}/api/kbs`, {
        body: JSON.stringify({ id: 'missing', label: 'Missing', path: join(secondRepo, 'missing'), teamId: 'content' }),
        headers: { 'content-type': 'application/json' },
        method: 'POST',
      });
      assert.equal(missing.status, 400);

      const remove = await fetch(`${base}/api/kbs/second`, { method: 'DELETE' });
      assert.equal(remove.status, 200);
      assert.deepEqual(await remove.json(), { kbs: [{ id: 'test', label: 'Test', teamId: 'default' }] });

      const removedEntries = await fetch(`${base}/api/kbs/second/entries`);
      assert.equal(removedEntries.status, 404);

      const config = JSON.parse(await readFile(join(homeDir, 'kbs', 'test', 'config.json'), 'utf8')) as unknown;
      assert.deepEqual(config, { label: 'Test', path: repoDir });
    });
  } finally {
    await rm(homeDir, { force: true, recursive: true });
    await rm(repoDir, { force: true, recursive: true });
    await rm(secondRepo, { force: true, recursive: true });
  }
});

test('kb directory browser is root-bound and returns directories only', async () => {
  const { homeDir, repoDir } = await setupKb('anima-kb-browse');
  // realpath: the service canonicalizes paths, and tmpdir() is a symlink on
  // macOS, so assertions must compare against the resolved root.
  const browseRoot = await realpath(await mkdtemp(join(tmpdir(), 'anima-kb-browse-')));
  // Outside-root dir reached through an in-root symlink (root/escape -> here):
  // the lexical request path looks in-root, the canonical one is not.
  const outsideDir = await realpath(await mkdtemp(join(tmpdir(), 'anima-kb-browse-outside-')));
  try {
    await mkdir(join(browseRoot, 'visible-dir'));
    await mkdir(join(browseRoot, '.hidden-dir'));
    await writeFile(join(browseRoot, 'file.txt'), 'not a dir\n', 'utf8');
    await mkdir(join(outsideDir, 'existing'));
    await symlink(outsideDir, join(browseRoot, 'escape'));

    await withBrowseRoot(browseRoot, () =>
      withServer(homeDir, async (base) => {
        const rootRes = await fetch(`${base}/api/filesystem/browse?path=${encodeURIComponent(browseRoot)}`);
        assert.equal(rootRes.status, 200);
        const body = (await rootRes.json()) as { path: string; entries: Array<{ name: string; path: string }> };
        assert.equal(body.path, browseRoot);
        assert.deepEqual(body.entries, [{ name: 'visible-dir', path: join(browseRoot, 'visible-dir') }]);

        const defaulted = await fetch(`${base}/api/filesystem/browse`);
        assert.equal(defaulted.status, 200, 'omitted path defaults to the browse root');
        const defaultedBody = (await defaulted.json()) as { path: string };
        assert.equal(defaultedBody.path, browseRoot, 'omitted path resolves to the configured root');

        // Regression guard: the operator's real home is OUTSIDE the test root.
        // Goes red (200) if the route ever regresses to a hard-coded homedir().
        // GET only — this probe cannot write.
        const outsideHome = await fetch(`${base}/api/filesystem/browse?path=${encodeURIComponent(homedir())}`);
        assert.equal(outsideHome.status, 400, 'directory browser cannot escape the browse root');

        const outsideParent = await fetch(`${base}/api/filesystem/browse?path=${encodeURIComponent(tmpdir())}`);
        assert.equal(outsideParent.status, 400, 'parent of the root is still outside the root');

        // Symlinked-ancestor probe: root/escape -> outside dir. Both the
        // existing and the MISSING target must answer 400 — a 404 on the
        // missing one would let 400-vs-404 reveal whether outside-root
        // paths exist (classification must follow the canonical ancestor,
        // not the lexical in-root shape).
        const viaEscapeExisting = await fetch(
          `${base}/api/filesystem/browse?path=${encodeURIComponent(join(browseRoot, 'escape', 'existing'))}`,
        );
        assert.equal(viaEscapeExisting.status, 400, 'existing target behind escape symlink is outside');
        const viaEscapeMissing = await fetch(
          `${base}/api/filesystem/browse?path=${encodeURIComponent(join(browseRoot, 'escape', 'missing'))}`,
        );
        assert.equal(viaEscapeMissing.status, 400, 'missing target behind escape symlink must match the existing one');

        // Control: a genuinely in-root miss still answers 404.
        const inRootMissing = await fetch(
          `${base}/api/filesystem/browse?path=${encodeURIComponent(join(browseRoot, 'visible-dir', 'missing'))}`,
        );
        assert.equal(inRootMissing.status, 404, 'in-root missing path stays a plain 404');
      }),
    );
  } finally {
    await rm(homeDir, { force: true, recursive: true });
    await rm(repoDir, { force: true, recursive: true });
    await rm(browseRoot, { force: true, recursive: true });
    await rm(outsideDir, { force: true, recursive: true });
  }
});

test('kb directory mkdir creates a subfolder and enforces the root boundary', async () => {
  const { homeDir, repoDir } = await setupKb('anima-kb-mkdir');
  // Issue #535: mkdir is exercised against a tmpdir root; this file creates
  // zero paths under the operator's real home.
  const browseRoot = await realpath(await mkdtemp(join(tmpdir(), 'anima-kb-mkdir-')));
  // Same escape-symlink shape as the browse test: root/escape -> outside dir.
  const outsideDir = await realpath(await mkdtemp(join(tmpdir(), 'anima-kb-mkdir-outside-')));
  try {
    await mkdir(join(outsideDir, 'existing'));
    await symlink(outsideDir, join(browseRoot, 'escape'));
    await withBrowseRoot(browseRoot, () =>
      withServer(homeDir, async (base) => {
        const mk = (payload: unknown) =>
          fetch(`${base}/api/filesystem/mkdir`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(payload),
          });

        // Happy path: creates the folder and returns the refreshed parent browse.
        const ok = await mk({ parent: browseRoot, name: 'new-folder' });
        assert.equal(ok.status, 200);
        const body = (await ok.json()) as {
          path: string;
          entries: Array<{ name: string; path: string }>;
        };
        assert.equal(body.path, browseRoot);
        assert.ok(
          body.entries.some(
            (e) => e.name === 'new-folder' && e.path === join(browseRoot, 'new-folder'),
          ),
          'new folder appears in the returned parent listing',
        );
        assert.ok((await stat(join(browseRoot, 'new-folder'))).isDirectory());

        // Duplicate name -> 409, no clobber.
        assert.equal((await mk({ parent: browseRoot, name: 'new-folder' })).status, 409);

        // Traversal / separators / dotfiles in the name -> 400, nothing created.
        assert.equal((await mk({ parent: browseRoot, name: '../escape' })).status, 400);
        assert.equal((await mk({ parent: browseRoot, name: 'a/b' })).status, 400);
        assert.equal((await mk({ parent: browseRoot, name: '..' })).status, 400);
        assert.equal((await mk({ parent: browseRoot, name: '.hidden' })).status, 400);

        // Parent outside the browse root -> 400. The probe parent is a
        // NONEXISTENT path under the real home: with the tmpdir root it is
        // rejected as outside (400); if the route ever regressed to a
        // homedir() root it would answer 404 (missing path) — red either
        // way the seam breaks, and the probe itself can never write.
        const guardParent = join(homedir(), 'anima-kb-535-guard-does-not-exist');
        assert.equal((await mk({ parent: guardParent, name: 'nope' })).status, 400);

        // Parent directory of the root (an existing dir) is also outside.
        assert.equal((await mk({ parent: tmpdir(), name: 'nope' })).status, 400);

        // Symlinked-ancestor probe (mirrors the browse pins): parents behind
        // root/escape -> outside must answer 400 whether the target exists
        // or not — a 404 on the missing one would leak outside existence,
        // and neither request may create anything outside the root.
        assert.equal(
          (await mk({ parent: join(browseRoot, 'escape', 'existing'), name: 'nope' })).status,
          400,
        );
        assert.equal(
          (await mk({ parent: join(browseRoot, 'escape', 'missing'), name: 'nope' })).status,
          400,
        );
        assert.equal(
          (await stat(join(outsideDir, 'existing', 'nope')).catch(() => undefined)),
          undefined,
          'nothing was created behind the escape symlink',
        );

        // Control: a genuinely in-root missing parent stays a plain 404.
        assert.equal(
          (await mk({ parent: join(browseRoot, 'new-folder', 'missing'), name: 'nope' })).status,
          404,
        );

        // Missing name -> 400 (schema rejects).
        assert.equal((await mk({ parent: browseRoot })).status, 400);
      }),
    );
  } finally {
    await rm(homeDir, { force: true, recursive: true });
    await rm(repoDir, { force: true, recursive: true });
    await rm(browseRoot, { force: true, recursive: true });
    await rm(outsideDir, { force: true, recursive: true });
  }
});

for (const operation of ['browse', 'mkdir'] as const) {
  test(`kb directory ${operation} does not disclose dangling symlink targets`, async () => {
    const { homeDir, repoDir } = await setupKb('anima-kb-link-boundary');
    const fixture = await realpath(await mkdtemp(join(tmpdir(), 'anima-kb-links-')));
    const root = join(fixture, 'root');
    const outside = join(fixture, 'outside');
    try {
      await mkdir(root); await mkdir(outside); await mkdir(join(root, 'inside'));
      const target = join(outside, 'target');
      await symlink(target, join(root, 'absolute'));
      await symlink(relative(root, target), join(root, 'relative'));
      await symlink('relative', join(root, 'chain'));
      await symlink('missing', join(root, 'inside-missing'));
      await symlink('cycle', join(root, 'cycle'));
      await symlink('inside', join(root, 'inside-link'));
      await withBrowseRoot(root, () => withServer(homeDir, async (base) => {
        const request = (path: string) => operation === 'browse'
          ? fetch(`${base}/api/filesystem/browse?path=${encodeURIComponent(path)}`)
          : fetch(`${base}/api/filesystem/mkdir`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ parent: path, name: 'new-child' }) });
        for (const exists of [false, true, false]) {
          if (exists) await mkdir(target);
          else await rm(target, { recursive: true, force: true });
          for (const name of ['absolute', 'relative', 'chain']) {
            for (const path of [join(root, name), join(root, name, 'missing-child')]) {
              const response = await request(path);
              assert.equal(response.status, 400, `${name}: outside target exists=${exists}`);
              assert.deepEqual(await response.json(), { error: 'path outside browse root' });
            }
          }
          if (exists) assert.deepEqual(await readdir(target), [], 'rejected mkdir must not write outside');
        }
        for (const name of ['inside-missing', 'cycle']) {
          assert.equal((await request(join(root, name))).status, 400, 'unresolvable links use the same boundary response');
        }
        assert.equal((await request(join(root, 'missing'))).status, 404, 'ordinary in-root misses stay 404');
        assert.equal((await request(join(root, 'inside-link', 'missing'))).status, 404, 'resolved in-root symlink ancestors keep ordinary misses');
        assert.equal((await request(join(root, 'inside-link'))).status, 200, 'resolvable in-root links still work');
        assert.deepEqual(await readdir(outside), [], 'outside tree stays unchanged');
      }));
    } finally {
      await rm(homeDir, { force: true, recursive: true });
      await rm(repoDir, { force: true, recursive: true });
      await rm(fixture, { force: true, recursive: true });
    }
  });
}

test('kb directory entries expose every file, gitignored or not', async () => {
  const { homeDir, repoDir } = await setupKb('anima-kb-entries');
  try {
    await withServer(homeDir, async (base) => {
      const res = await fetch(`${base}/api/kbs/test/entries`);
      assert.equal(res.status, 200);
      const body = (await res.json()) as {
        kb: { id: string; label: string };
        page?: string;
        entries: Array<{ name: string; path: string; type: string }>;
      };
      assert.equal(body.kb.id, 'test');
      const topNames = body.entries.map((n) => n.name);
      assert.ok(topNames.includes('docs'), 'docs dir present');
      assert.equal(body.page, 'README.md', 'the README is what the folder opens');
      assert.ok(topNames.includes('README.md'), 'and one of its entries');
      assert.ok(topNames.includes('.gitignore'), '.gitignore is itself content');
      assert.ok(topNames.includes('untracked.txt'), 'untracked/uncommitted file present');
      assert.ok(topNames.includes('keep.env'));
      assert.ok(topNames.includes('secret.txt'), 'gitignored file is still content');
      assert.ok(topNames.includes('ignored'), 'gitignored directory is still content');
      assert.ok(topNames.includes('fake.env'), 'glob-gitignored env file is still content');
      assert.ok(!topNames.includes('.git'), '.git metadata absent');

      assert.equal(body.entries.find((n) => n.name === 'docs')?.type, 'dir');
      const docs = await fetch(`${base}/api/kbs/test/entries?path=docs`);
      assert.equal(docs.status, 200);
      const docsBody = (await docs.json()) as { entries: Array<{ name: string }> };
      assert.deepEqual(docsBody.entries.map((entry) => entry.name), ['app.ts', 'data.json', 'report.html', 'untracked-target.md']);
    });
  } finally {
    await rm(homeDir, { force: true, recursive: true });
    await rm(repoDir, { force: true, recursive: true });
  }
});

test('kb directory pages and file reads stay bounded when an unrelated subtree is huge', async () => {
  const { homeDir, repoDir } = await setupKb('anima-kb-paged');
  const hugeDir = join(repoDir, 'huge-unignored');
  try {
    await mkdir(hugeDir);
    for (let start = 0; start < 5_100; start += 200) {
      await Promise.all(
        Array.from({ length: Math.min(200, 5_100 - start) }, (_, index) =>
          writeFile(join(hugeDir, `entry-${String(start + index).padStart(5, '0')}.txt`), 'x', 'utf8'),
        ),
      );
    }
    const lateDirectories = Array.from(
      { length: 12 },
      (_, index) => `dir-${String(index).padStart(3, '0')}`,
    );
    await Promise.all(lateDirectories.map((name) => mkdir(join(hugeDir, name))));

    await withServer(homeDir, async (base) => {
      const file = await fetch(`${base}/api/kbs/test/file?path=README.md`);
      assert.equal(file.status, 200, 'one file does not require an all-KB visibility scan');

      const root = await fetch(`${base}/api/kbs/test/entries`);
      assert.equal(root.status, 200);
      const rootBody = (await root.json()) as {
        path: string;
        entries: Array<{ name: string; path: string; type: string; children?: unknown }>;
      };
      assert.equal(rootBody.path, '');
      assert.ok(rootBody.entries.some((entry) => entry.name === 'huge-unignored' && entry.type === 'dir'));
      assert.ok(rootBody.entries.every((entry) => entry.children === undefined), 'directory response is one level');

      const firstPage = await fetch(`${base}/api/kbs/test/entries?path=huge-unignored`);
      assert.equal(firstPage.status, 200);
      const firstBody = (await firstPage.json()) as {
        entries: Array<{ name: string }>;
        nextCursor?: string;
      };
      assert.equal(firstBody.entries.length, 250);
      assert.ok(firstBody.nextCursor, 'large directories are paged');
      assert.deepEqual(
        firstBody.entries.map((entry) => entry.name),
        firstBody.entries.map((entry) => entry.name).sort(),
        'each bounded page is sorted for stable presentation',
      );

      const secondPage = await fetch(
        `${base}/api/kbs/test/entries?path=huge-unignored&cursor=${encodeURIComponent(firstBody.nextCursor!)}`,
      );
      assert.equal(secondPage.status, 200);
      const secondBody = (await secondPage.json()) as { entries: Array<{ name: string }> };
      assert.equal(secondBody.entries.length, 250);
      const expectedNames = [
        ...lateDirectories,
        ...Array.from({ length: 5_100 }, (_, index) => `entry-${String(index).padStart(5, '0')}.txt`),
      ];
      assert.deepEqual(
        [...firstBody.entries, ...secondBody.entries].map((entry) => entry.name),
        expectedNames.slice(0, 500),
        'pages concatenate into one globally sorted directory listing',
      );

      const search = await fetch(`${base}/api/kbs/test/search?q=entry`);
      assert.equal(search.status, 200);
      const searchBody = (await search.json()) as { matches: unknown[]; truncated: boolean };
      assert.equal(searchBody.matches.length, 60, 'search returns a bounded result set');
      assert.equal(searchBody.truncated, true, 'search reports that more matches exist');

    });
  } finally {
    await rm(homeDir, { force: true, recursive: true });
    await rm(repoDir, { force: true, recursive: true });
  }
});

test('kb search is bounded, includes gitignored files, and excludes git metadata', async () => {
  const { homeDir, repoDir } = await setupKb('anima-kb-search');
  try {
    await withServer(homeDir, async (base) => {
      const match = await fetch(`${base}/api/kbs/test/search?q=untracked`);
      assert.equal(match.status, 200);
      const body = (await match.json()) as {
        matches: Array<{ path: string }>;
        scanned: number;
        truncated: boolean;
      };
      assert.deepEqual(body.matches.map((entry) => entry.path), [
        'docs/untracked-target.md',
        'untracked-link.md',
        'untracked.txt',
      ]);
      assert.ok(body.scanned > 0);
      assert.equal(body.truncated, false);

      const gitignored = await fetch(`${base}/api/kbs/test/search?q=secret`);
      assert.equal(gitignored.status, 200);
      assert.deepEqual(
        ((await gitignored.json()) as { matches: Array<{ path: string }> }).matches.map((entry) => entry.path),
        ['secret.txt'],
        'gitignored files are searchable content',
      );

      const metadata = await fetch(`${base}/api/kbs/test/entries?path=.git`);
      assert.equal(metadata.status, 404);
      const nestedMetadata = await fetch(`${base}/api/kbs/test/file?path=docs/.git/nested-marker`);
      assert.equal(nestedMetadata.status, 404, 'git metadata is excluded at every depth');
      const badCursor = await fetch(`${base}/api/kbs/test/entries?cursor=not-a-cursor`);
      assert.equal(badCursor.status, 400);
    });
  } finally {
    await rm(homeDir, { force: true, recursive: true });
    await rm(repoDir, { force: true, recursive: true });
  }
});

test('kb paged browser accepts a configured root symlink without traversing nested directory symlinks', async () => {
  const { homeDir, repoDir } = await setupKb('anima-kb-root-link');
  const linkParent = await mkdtemp(join(tmpdir(), 'anima-kb-root-link-parent-'));
  const rootLink = join(linkParent, 'linked-root');
  try {
    await symlink(repoDir, rootLink);
    await writeTestKbConfig(homeDir, { id: 'test', label: 'Test', path: rootLink });

    await withServer(homeDir, async (base) => {
      const root = await fetch(`${base}/api/kbs/test/entries`);
      assert.equal(root.status, 200);
      assert.equal(((await root.json()) as { page?: string }).page, 'README.md');

      const file = await fetch(`${base}/api/kbs/test/file?path=README.md`);
      assert.equal(file.status, 200);

      await symlink(join(repoDir, 'docs'), join(repoDir, 'docs-link'));
      const nestedLink = await fetch(`${base}/api/kbs/test/entries?path=docs-link`);
      assert.equal(nestedLink.status, 404);
    });
  } finally {
    await rm(homeDir, { force: true, recursive: true });
    await rm(repoDir, { force: true, recursive: true });
    await rm(linkParent, { force: true, recursive: true });
  }
});

test('kb directory entries stamp file mtimes', async () => {
  const { homeDir, repoDir } = await setupKb('anima-kb-mtime');
  try {
    const newest = new Date('2026-01-02T03:04:05.000Z');
    const older = new Date('2025-05-05T05:05:05.000Z');
    await utimes(join(repoDir, 'docs', 'data.json'), newest, newest);
    for (const rel of ['docs/app.ts', 'docs/report.html', 'docs/untracked-target.md']) {
      await utimes(join(repoDir, rel), older, older);
    }

    await withServer(homeDir, async (base) => {
      const docs = await fetch(`${base}/api/kbs/test/entries?path=docs`);
      assert.equal(docs.status, 200);
      const docsBody = (await docs.json()) as { entries: Array<{ name: string; mtime?: string }> };
      assert.equal(docsBody.entries.find((c) => c.name === 'data.json')?.mtime, newest.toISOString());
      assert.equal(docsBody.entries.find((c) => c.name === 'app.ts')?.mtime, older.toISOString());

      const res = await fetch(`${base}/api/kbs/test/entries`);
      assert.equal(res.status, 200);
      const body = (await res.json()) as { entries: Array<{ name: string; type: string; mtime?: string }> };
      assert.equal(body.entries.find((n) => n.name === 'docs')?.mtime, undefined, 'directory entries carry no mtime');
      const secret = body.entries.find((n) => n.name === 'secret.txt');
      assert.ok(secret?.mtime, 'file node carries an mtime');
      assert.ok(!Number.isNaN(Date.parse(secret!.mtime!)), 'mtime is parseable ISO 8601');
    });
  } finally {
    await rm(homeDir, { force: true, recursive: true });
    await rm(repoDir, { force: true, recursive: true });
  }
});

test('kb without root gitignore exposes all files except git metadata (unchanged)', async () => {
  const homeDir = await mkdtemp(join(tmpdir(), 'anima-kb-nogitignore-home-'));
  const rootDir = await mkdtemp(join(tmpdir(), 'anima-kb-nogitignore-root-'));
  try {
    await writeFile(join(rootDir, 'notes.md'), '# Notes\n', 'utf8');
    await writeFile(join(rootDir, '.env'), 'VISIBLE_WITHOUT_GITIGNORE=1\n', 'utf8');
    await mkdir(join(rootDir, 'nested'), { recursive: true });
    await writeFile(join(rootDir, 'nested', 'data.txt'), 'nested\n', 'utf8');
    await mkdir(join(rootDir, '.git'), { recursive: true });
    await writeFile(join(rootDir, '.git', 'config'), '[core]\n', 'utf8');
    await writeFile(
      join(homeDir, 'config.json'),
      `${JSON.stringify({}, null, 2)}\n`,
      'utf8',
    );
    await writeTestKbConfig(homeDir, { id: 'plain', label: 'Plain', path: rootDir });

    await withServer(homeDir, async (base) => {
      const res = await fetch(`${base}/api/kbs/plain/entries`);
      assert.equal(res.status, 200);
      const body = (await res.json()) as { entries: Array<{ name: string }> };
      const topNames = body.entries.map((entry) => entry.name);
      assert.ok(topNames.includes('notes.md'));
      assert.ok(topNames.includes('.env'), 'without .gitignore, dot/env files are content');
      assert.ok(topNames.includes('nested'));
      assert.ok(!topNames.includes('.git'), '.git metadata is never content');

      const envRes = await fetch(`${base}/api/kbs/plain/file?path=.env`);
      assert.equal(envRes.status, 200);
      assert.match(await envRes.text(), /VISIBLE_WITHOUT_GITIGNORE/);
    });
  } finally {
    await rm(homeDir, { force: true, recursive: true });
    await rm(rootDir, { force: true, recursive: true });
  }
});

test('kb file endpoint classifies and inlines tracked text', async () => {
  const { homeDir, repoDir } = await setupKb('anima-kb-file');
  try {
    await withServer(homeDir, async (base) => {
      const md = await fetch(`${base}/api/kbs/test/file?path=README.md`);
      assert.equal(md.status, 200);
      const mdBody = (await md.json()) as { kind: string; content?: string; name: string };
      assert.equal(mdBody.kind, 'markdown');
      assert.equal(mdBody.name, 'README.md');
      assert.match(mdBody.content ?? '', /Some \*\*markdown\*\*/);

      const jsonRes = await fetch(`${base}/api/kbs/test/file?path=docs/data.json`);
      const jsonBody = (await jsonRes.json()) as { kind: string; content?: string };
      assert.equal(jsonBody.kind, 'json');
      assert.match(jsonBody.content ?? '', /"key":"value"/);

      const codeRes = await fetch(`${base}/api/kbs/test/file?path=docs/app.ts`);
      const codeBody = (await codeRes.json()) as { kind: string; language?: string };
      assert.equal(codeBody.kind, 'code');
      assert.equal(codeBody.language, 'typescript');

      // HTML is served via the raw route, so the file API does not inline bytes.
      const htmlRes = await fetch(`${base}/api/kbs/test/file?path=docs/report.html`);
      const htmlBody = (await htmlRes.json()) as { kind: string; content?: string };
      assert.equal(htmlBody.kind, 'html');
      assert.equal(htmlBody.content, undefined);

      await writeFile(join(repoDir, 'docs', 'guide.pdf'), Buffer.from('%PDF-1.4 minimal'), 'utf8');
      const pdfRes = await fetch(`${base}/api/kbs/test/file?path=docs/guide.pdf`);
      const pdfBody = (await pdfRes.json()) as { kind: string; content?: string };
      assert.equal(pdfRes.status, 200);
      assert.equal(pdfBody.kind, 'pdf');
      assert.equal(pdfBody.content, undefined);
    });
  } finally {
    await rm(homeDir, { force: true, recursive: true });
    await rm(repoDir, { force: true, recursive: true });
  }
});

test('kb file endpoint reads an unrecognised extension as text only when its bytes are text', async () => {
  const { homeDir, repoDir } = await setupKb('anima-kb-sniff');
  try {
    await mkdir(join(repoDir, 'surge'), { recursive: true });
    const conf = '[General]\nloglevel = notify\n';
    await writeFile(join(repoDir, 'surge', 'default.conf'), conf, 'utf8');
    const rules = 'DOMAIN-SUFFIX,example.com,DIRECT\n';
    await writeFile(join(repoDir, 'surge', 'proxy.rules'), rules, 'utf8');
    await writeFile(join(repoDir, 'surge', 'blob.dat'), Buffer.from([0x52, 0x49, 0x46, 0x46, 0x00, 0x01]));
    await withServer(homeDir, async (base) => {
      const read = async (path: string) => {
        const res = await fetch(`${base}/api/kbs/test/file?path=${encodeURIComponent(path)}`);
        assert.equal(res.status, 200);
        return (await res.json()) as { kind: string; content?: string };
      };
      const listed = await read('surge/default.conf');
      assert.equal(listed.kind, 'text');
      assert.equal(listed.content, conf);
      const sniffed = await read('surge/proxy.rules');
      assert.equal(sniffed.kind, 'text');
      assert.equal(sniffed.content, rules);
      const blob = await read('surge/blob.dat');
      assert.equal(blob.kind, 'binary');
      assert.equal(blob.content, undefined);
    });
  } finally {
    await rm(homeDir, { force: true, recursive: true });
    await rm(repoDir, { force: true, recursive: true });
  }
});

test('kb download endpoint serves file with attachment headers', async () => {
  const { homeDir, repoDir } = await setupKb('anima-kb-discoverability');
  try {
    await withServer(homeDir, async (base) => {
      const download = await fetch(`${base}/api/kbs/test/download?path=${encodeURIComponent('README.md')}`);
      assert.equal(download.status, 200);
      assert.match(download.headers.get('content-disposition') ?? '', /attachment/);
      assert.match(download.headers.get('content-disposition') ?? '', /README\.md/);
      assert.match(await download.text(), /Some \*\*markdown\*\* body/);
    });
  } finally {
    await rm(homeDir, { force: true, recursive: true });
    await rm(repoDir, { force: true, recursive: true });
  }
});


test('kb boundary serves gitignored files but refuses traversal and unsafe symlink paths', async () => {
  const { homeDir, repoDir } = await setupKb('anima-kb-boundary');
  try {
    await withServer(homeDir, async (base) => {
      const untracked = await fetch(`${base}/api/kbs/test/file?path=untracked.txt`);
      assert.equal(untracked.status, 200, 'untracked/uncommitted file is visible');

      const gitignored = await fetch(`${base}/api/kbs/test/file?path=secret.txt`);
      assert.equal(gitignored.status, 200, 'gitignored file serves like any other');

      const gitignoredGlob = await fetch(`${base}/api/kbs/test/file?path=fake.env`);
      assert.equal(gitignoredGlob.status, 200, 'glob-gitignored env file serves like any other');

      const gitignoredNested = await fetch(`${base}/api/kbs/test/file?path=ignored/hidden.txt`);
      assert.equal(gitignoredNested.status, 200, 'file inside a gitignored directory serves');

      const traversal = await fetch(
        `${base}/api/kbs/test/file?path=${encodeURIComponent('../../etc/passwd')}`,
      );
      assert.equal(traversal.status, 400, 'path traversal rejected pre-allowlist');

      const symlinkRes = await fetch(`${base}/api/kbs/test/file?path=link.md`);
      assert.equal(symlinkRes.status, 200, 'tracked same-root symlink to tracked target is allowed');
      const symlinkBody = await symlinkRes.json() as { content?: string };
      assert.match(symlinkBody.content ?? '', /Some \*\*markdown\*\* body/);

      const untrackedSymlink = await fetch(`${base}/api/kbs/test/file?path=untracked-link.md`);
      assert.equal(untrackedSymlink.status, 200, 'symlink target may be untracked when it is visible');

      const escapeSymlink = await fetch(`${base}/api/kbs/test/file?path=escape-link.md`);
      assert.equal(escapeSymlink.status, 404, 'symlink target must stay under the same root');

      const unknownRoot = await fetch(`${base}/api/kbs/nope/entries`);
      assert.equal(unknownRoot.status, 404, 'unknown kb root');
    });
  } finally {
    await rm(homeDir, { force: true, recursive: true });
    await rm(repoDir, { force: true, recursive: true });
  }
});

test('kb raw route serves tracked bytes with hardened headers', async () => {
  const { homeDir, repoDir } = await setupKb('anima-kb-raw');
  try {
    await withServer(homeDir, async (base) => {
      const res = await fetch(`${base}/kb/raw/test/docs/report.html`);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('content-type'), 'text/html; charset=utf-8');
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(res.headers.get('cache-control'), 'no-store');
      const csp = res.headers.get('content-security-policy') ?? '';
      assert.match(csp, /script-src/, 'CSP present');
      assert.doesNotMatch(csp, /script-src 'none'/, 'report scripts must run (sandboxed)');
      assert.match(csp, /object-src 'none'/);
      assert.match(csp, /; sandbox allow-scripts /, 'opened in its own tab, the report gets an opaque origin');
      assert.doesNotMatch(csp, /allow-same-origin/);
      const html = await res.text();
      assert.match(html, /<script>console\.log/);

      const pdfBytes = Buffer.from('%PDF-1.4 minimal');
      await writeFile(join(repoDir, 'docs', 'guide.pdf'), pdfBytes);
      const pdf = await fetch(`${base}/kb/raw/test/docs/guide.pdf`);
      assert.equal(pdf.status, 200);
      assert.equal(pdf.headers.get('content-type'), 'application/pdf');
      assert.equal(pdf.headers.get('x-content-type-options'), 'nosniff');
      assert.doesNotMatch(pdf.headers.get('content-security-policy') ?? '', /sandbox/, 'PDFs keep the built-in viewer as it was');
      assert.deepEqual(Buffer.from(await pdf.arrayBuffer()), pdfBytes);
    });
  } finally {
    await rm(homeDir, { force: true, recursive: true });
    await rm(repoDir, { force: true, recursive: true });
  }
});

test('malformed kbs config surfaces a visible error, not an empty surface', async () => {
  // milo review: a config validation failure must not silently degrade to
  // `200 {kbs:[]}` — that would hide the exact config boundary we want loud.
  const homeDir = await mkdtemp(join(tmpdir(), 'anima-kb-badconfig-home-'));
  try {
    await writeFile(
      join(homeDir, 'config.json'),
      `${JSON.stringify({}, null, 2)}\n`,
      'utf8',
    );
    await mkdir(join(homeDir, 'kbs', 'bad'), { recursive: true });
    await writeFile(
      join(homeDir, 'kbs', 'bad', 'config.json'),
      `${JSON.stringify({ label: '', path: '' }, null, 2)}\n`,
      'utf8',
    );
    await withServer(homeDir, async (base) => {
      const res = await fetch(`${base}/api/kbs`);
      assert.equal(res.status, 500, 'malformed config must surface, not empty out');
      const body = (await res.json()) as { error?: string };
      assert.match(body.error ?? '', /label|path/);
    });
  } finally {
    await rm(homeDir, { force: true, recursive: true });
  }
});

test('kb raw route 404s on a miss instead of falling through to the SPA', async () => {
  const { homeDir, repoDir } = await setupKb('anima-kb-raw-miss');
  try {
    await withServer(homeDir, async (base) => {
      const miss = await fetch(`${base}/kb/raw/test/missing.txt`);
      assert.equal(miss.status, 404);
      assert.doesNotMatch(miss.headers.get('content-type') ?? '', /text\/html/);

      // Malformed (no <id>/<path> separator) is a bad request.
      const malformed = await fetch(`${base}/kb/raw/test`);
      assert.equal(malformed.status, 400);
    });
  } finally {
    await rm(homeDir, { force: true, recursive: true });
    await rm(repoDir, { force: true, recursive: true });
  }
});
