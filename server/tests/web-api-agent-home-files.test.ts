import { once } from 'node:events';
import assert from 'node:assert/strict';
import { connect } from 'node:net';
import {
  mkdir,
  mkdtemp,
  rm,
  symlink,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';

import { INLINE_TEXT_CAP } from '../kb/kb.helper.js';
import { cachedSlackFilePath } from '../slack/slack-file.service.js';
import { getSlackFileCacheMetaStore, slackFileCacheDir } from '../storage/schema/cache.js';
import { AGENT_HOME_MANIFEST_ENTRY_CAP } from '../web/agent-home-file-routes.js';
import { createWebServer } from '../web/app.js';
import { withAnimaHome } from './anima-home.js';
import { defaultAgentConfig, writeAgentConfigs } from './helpers/harness.js';

type ManifestEntry = {
  path: string;
  name: string;
  kind: 'file' | 'dir';
  ext?: string;
  size?: number;
  mtime?: string;
};

type ManifestBody = {
  root: string;
  dir: string;
  entries: ManifestEntry[];
  truncated: boolean;
};

async function withHomeServer<T>(
  homeDir: string,
  body: (base: string, stateDir: string) => Promise<T>,
  options: { slackTeamId?: string } = {},
): Promise<T> {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-home-files-state-'));
  const agent = defaultAgentConfig('anima');
  await writeAgentConfigs(stateDir, [
    {
      ...agent,
      homePath: homeDir,
      ...(options.slackTeamId ? { slack: { ...agent.slack, teamId: options.slackTeamId } } : {}),
    },
  ]);
  try {
    return await withAnimaHome(stateDir, async () => {
      const server = await createWebServer();
      try {
        server.listen(0, '127.0.0.1');
        await once(server, 'listening');
        const address = server.address();
        if (!address || typeof address === 'string')
          throw new Error('Expected TCP address');
        return await body(`http://127.0.0.1:${address.port}`, stateDir);
      } finally {
        server.close();
      }
    });
  } finally {
    await rm(stateDir, { force: true, recursive: true });
  }
}

async function getJson<T>(
  url: string,
): Promise<{ status: number; body: T; text: string }> {
  const response = await fetch(url);
  const text = await response.text();
  return { status: response.status, body: JSON.parse(text) as T, text };
}

async function writeHomeFile(
  homeDir: string,
  relPath: string,
  content: string | Buffer,
): Promise<void> {
  const absPath = join(homeDir, relPath);
  await mkdir(dirname(absPath), { recursive: true });
  await writeFile(absPath, content);
}

test('agent home files listing is shallow: root and ?dir= children only', async () => {
  const homeDir = await mkdtemp(join(tmpdir(), 'anima-home-files-home-'));
  try {
    await writeHomeFile(homeDir, 'MEMORY.md', '# Memory\n');
    await writeHomeFile(homeDir, 'notes/topic.md', 'topic\n');
    await writeHomeFile(homeDir, '.hidden', 'secret\n');
    await writeHomeFile(homeDir, 'scratch/tmp.txt', 'tmp\n');
    await mkdir(join(homeDir, 'empty'), { recursive: true });
    const pinnedMtime = new Date('2026-01-02T03:04:05.000Z');
    await utimes(join(homeDir, 'notes/topic.md'), pinnedMtime, pinnedMtime);

    await withHomeServer(homeDir, async (base) => {
      const root = await getJson<ManifestBody>(
        `${base}/api/agents/anima/home/files`,
      );
      assert.equal(root.status, 200);
      assert.equal(root.body.root, resolve(homeDir));
      assert.equal(root.body.dir, '');
      assert.equal(root.body.truncated, false);
      // Shallow: nested files are NOT included until their parent is listed.
      assert.deepEqual(
        root.body.entries.map((entry) => entry.path),
        ['.hidden', 'MEMORY.md', 'empty', 'notes', 'scratch'],
      );
      assert.deepEqual(
        root.body.entries.find((entry) => entry.path === 'empty'),
        {
          path: 'empty',
          name: 'empty',
          kind: 'dir',
        },
      );

      const notes = await getJson<ManifestBody>(
        `${base}/api/agents/anima/home/files?dir=notes`,
      );
      assert.equal(notes.status, 200);
      assert.equal(notes.body.dir, 'notes');
      assert.deepEqual(
        notes.body.entries.map((entry) => entry.path),
        ['notes/topic.md'],
      );
      assert.equal(notes.body.entries[0]?.ext, 'md');
      assert.equal(notes.body.entries[0]?.size, 6);
      assert.equal(notes.body.entries[0]?.mtime, pinnedMtime.toISOString());

      const scratch = await getJson<ManifestBody>(
        `${base}/api/agents/anima/home/files?dir=scratch`,
      );
      assert.equal(scratch.status, 200);
      assert.equal(scratch.body.entries[0]?.path, 'scratch/tmp.txt');
      assert.equal(scratch.body.entries[0]?.size, 4);
    });
  } finally {
    await rm(homeDir, { force: true, recursive: true });
  }
});

test('agent home search finds files by name in every folder except installed packages', async () => {
  const homeDir = await mkdtemp(join(tmpdir(), 'anima-home-files-home-'));
  try {
    await writeHomeFile(homeDir, 'notes/2026/Topic-plan.md', 'plan\n');
    await writeHomeFile(homeDir, 'topic.txt', 'topic\n');
    await writeHomeFile(homeDir, 'notes/other.md', 'topic\n');
    await writeHomeFile(homeDir, 'tools/node_modules/pkg/topic.js', 'topic\n');

    await withHomeServer(homeDir, async (base) => {
      const found = await getJson<{ matches: { path: string }[]; truncated: boolean }>(
        `${base}/api/agents/anima/home/search?q=topic`,
      );
      assert.equal(found.status, 200);
      assert.equal(found.body.truncated, false);
      assert.deepEqual(
        found.body.matches.map((match) => match.path),
        ['notes/2026/Topic-plan.md', 'topic.txt'],
      );
    });
  } finally {
    await rm(homeDir, { force: true, recursive: true });
  }
});

test('agent home files ?dir= rejects traversal', async () => {
  const homeDir = await mkdtemp(join(tmpdir(), 'anima-home-files-home-'));
  try {
    await withHomeServer(homeDir, async (base) => {
      const response = await getJson<{ error: string }>(
        `${base}/api/agents/anima/home/files?dir=${encodeURIComponent('../outside')}`,
      );
      assert.equal(response.status, 400);
      assert.deepEqual(response.body, { error: 'invalid_dir' });
    });
  } finally {
    await rm(homeDir, { force: true, recursive: true });
  }
});

test('agent home file read returns markdown content and metadata', async () => {
  const homeDir = await mkdtemp(join(tmpdir(), 'anima-home-files-home-'));
  try {
    const content = '# Memory\n';
    await writeHomeFile(homeDir, 'MEMORY.md', content);
    await withHomeServer(homeDir, async (base) => {
      const response = await getJson<Record<string, unknown>>(
        `${base}/api/agents/anima/home/files/MEMORY.md`,
      );
      assert.equal(response.status, 200);
      assert.deepEqual(response.body, {
        path: 'MEMORY.md',
        name: 'MEMORY.md',
        kind: 'markdown',
        size: Buffer.byteLength(content),
        content,
      });
    });
  } finally {
    await rm(homeDir, { force: true, recursive: true });
  }
});

test('agent home file read classifies code files with language', async () => {
  const homeDir = await mkdtemp(join(tmpdir(), 'anima-home-files-home-'));
  try {
    await writeHomeFile(
      homeDir,
      'notes/tool.ts',
      'export const tool = true;\n',
    );
    await withHomeServer(homeDir, async (base) => {
      const response = await getJson<Record<string, unknown>>(
        `${base}/api/agents/anima/home/files/notes/tool.ts`,
      );
      assert.equal(response.status, 200);
      assert.equal(response.body.kind, 'code');
      assert.equal(response.body.language, 'typescript');
    });
  } finally {
    await rm(homeDir, { force: true, recursive: true });
  }
});

test('agent home file read marks oversized text truncated without content', async () => {
  const homeDir = await mkdtemp(join(tmpdir(), 'anima-home-files-home-'));
  try {
    await writeHomeFile(
      homeDir,
      'large.txt',
      Buffer.alloc(INLINE_TEXT_CAP + 1, 'a'),
    );
    await withHomeServer(homeDir, async (base) => {
      const response = await getJson<Record<string, unknown>>(
        `${base}/api/agents/anima/home/files/large.txt`,
      );
      assert.equal(response.status, 200);
      assert.equal(response.body.kind, 'text');
      assert.equal(response.body.truncated, true);
      assert.equal('content' in response.body, false);
    });
  } finally {
    await rm(homeDir, { force: true, recursive: true });
  }
});

test('agent home file with an unrecognised extension inlines as text when its bytes are text', async () => {
  const homeDir = await mkdtemp(join(tmpdir(), 'anima-home-files-sniff-'));
  try {
    const rules = 'DOMAIN-SUFFIX,example.com,DIRECT\n# 规则\n';
    await writeHomeFile(homeDir, 'surge/proxy.rules', rules);
    await writeHomeFile(homeDir, 'surge/large.rules', Buffer.alloc(INLINE_TEXT_CAP + 1, 'a'));
    await writeHomeFile(homeDir, 'surge/blob.dat', Buffer.from([0x52, 0x49, 0x46, 0x46, 0x00, 0x01]));
    await withHomeServer(homeDir, async (base) => {
      const text = await getJson<Record<string, unknown>>(
        `${base}/api/agents/anima/home/files/surge/proxy.rules`,
      );
      assert.equal(text.status, 200);
      assert.equal(text.body.kind, 'text');
      assert.equal(text.body.content, rules);

      const large = await getJson<Record<string, unknown>>(
        `${base}/api/agents/anima/home/files/surge/large.rules`,
      );
      assert.equal(large.body.kind, 'text');
      assert.equal(large.body.truncated, true);
      assert.equal('content' in large.body, false);

      const blob = await getJson<Record<string, unknown>>(
        `${base}/api/agents/anima/home/files/surge/blob.dat`,
      );
      assert.equal(blob.body.kind, 'binary');
      assert.equal('content' in blob.body, false);
    });
  } finally {
    await rm(homeDir, { force: true, recursive: true });
  }
});

test('agent home binary file is metadata-only and raw route returns exact bytes', async () => {
  const homeDir = await mkdtemp(join(tmpdir(), 'anima-home-files-home-'));
  try {
    const bytes = Buffer.from([0, 1, 2, 255]);
    await writeHomeFile(homeDir, 'data.bin', bytes);
    await withHomeServer(homeDir, async (base) => {
      const file = await getJson<Record<string, unknown>>(
        `${base}/api/agents/anima/home/files/data.bin`,
      );
      assert.equal(file.status, 200);
      assert.equal(file.body.kind, 'binary');
      assert.equal('content' in file.body, false);

      const raw = await fetch(`${base}/api/agents/anima/home/raw/data.bin`);
      assert.equal(raw.status, 200);
      assert.equal(raw.headers.get('content-type'), 'application/octet-stream');
      assert.deepEqual(Buffer.from(await raw.arrayBuffer()), bytes);
    });
  } finally {
    await rm(homeDir, { force: true, recursive: true });
  }
});

test('agent home pdf is metadata-only and raw route serves application/pdf', async () => {
  const homeDir = await mkdtemp(join(tmpdir(), 'anima-home-files-pdf-'));
  try {
    const bytes = Buffer.from('%PDF-1.4 minimal');
    await writeHomeFile(homeDir, 'notes/guide.pdf', bytes);
    await withHomeServer(homeDir, async (base) => {
      const file = await getJson<Record<string, unknown>>(
        `${base}/api/agents/anima/home/files/notes/guide.pdf`,
      );
      assert.equal(file.status, 200);
      assert.equal(file.body.kind, 'pdf');
      assert.equal('content' in file.body, false);

      const raw = await fetch(`${base}/api/agents/anima/home/raw/notes/guide.pdf`);
      assert.equal(raw.status, 200);
      assert.equal(raw.headers.get('content-type'), 'application/pdf');
      assert.deepEqual(Buffer.from(await raw.arrayBuffer()), bytes);
    });
  } finally {
    await rm(homeDir, { force: true, recursive: true });
  }
});

test('agent home video is metadata-only and raw route serves byte ranges as video/mp4', async () => {
  const homeDir = await mkdtemp(join(tmpdir(), 'anima-home-files-video-'));
  try {
    const bytes = Buffer.from('\x00\x00\x00\x18ftypmp42 not a real movie', 'latin1');
    await writeHomeFile(homeDir, 'demo/clip.mp4', bytes);
    await withHomeServer(homeDir, async (base) => {
      const file = await getJson<Record<string, unknown>>(
        `${base}/api/agents/anima/home/files/demo/clip.mp4`,
      );
      assert.equal(file.status, 200);
      assert.equal(file.body.kind, 'video');
      assert.equal('content' in file.body, false);

      // A <video> element asks for ranges; seeking needs a 206 with the slice.
      const raw = await fetch(`${base}/api/agents/anima/home/raw/demo/clip.mp4`, { headers: { range: 'bytes=4-11' } });
      assert.equal(raw.status, 206);
      assert.equal(raw.headers.get('content-type'), 'video/mp4');
      assert.equal(raw.headers.get('content-range'), `bytes 4-11/${bytes.length}`);
      assert.deepEqual(Buffer.from(await raw.arrayBuffer()), bytes.subarray(4, 12));
    });
  } finally {
    await rm(homeDir, { force: true, recursive: true });
  }
});

test('served files open in a sandbox with an opaque origin, except PDFs and video', async () => {
  const homeDir = await mkdtemp(join(tmpdir(), 'anima-home-files-sandbox-'));
  try {
    await writeHomeFile(homeDir, 'notes/report.html', '<script>fetch("/api/agents")</script>');
    await writeHomeFile(homeDir, 'notes/chart.svg', '<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>');
    await writeHomeFile(homeDir, 'notes/guide.pdf', '%PDF-1.4 minimal');
    await writeHomeFile(homeDir, 'notes/demo.mp4', '<script>fetch("/api/agents")</script>');
    await withHomeServer(
      homeDir,
      async (base) => {
        const html = '<script>fetch("/api/agents")</script>';
        await mkdir(slackFileCacheDir('T-demo', 'F-upload'), { recursive: true });
        await writeFile(cachedSlackFilePath({ teamId: 'T-demo', fileId: 'F-upload', name: 'page.html' }), html);
        await getSlackFileCacheMetaStore('T-demo', 'F-upload').write({
          id: 'F-upload',
          mimetype: 'text/html',
          name: 'page.html',
          sizeBytes: Buffer.byteLength(html),
          teamId: 'T-demo',
        });

        for (const path of [
          '/api/agents/anima/home/raw/notes/report.html',
          '/api/agents/anima/home/raw/notes/chart.svg',
          '/api/agents/anima/files/F-upload',
        ]) {
          const res = await fetch(`${base}${path}`);
          assert.equal(res.status, 200, path);
          assert.equal(res.headers.get('x-content-type-options'), 'nosniff', path);
          const csp = res.headers.get('content-security-policy') ?? '';
          assert.match(csp, /(^|; )sandbox allow-scripts /, path);
          assert.doesNotMatch(csp, /allow-same-origin/, path);
        }

        const pdf = await fetch(`${base}/api/agents/anima/home/raw/notes/guide.pdf`);
        assert.equal(pdf.status, 200);
        assert.equal(pdf.headers.get('x-content-type-options'), 'nosniff');
        assert.equal(pdf.headers.get('content-security-policy'), null, 'PDFs keep the built-in viewer as it was');

        // Chrome's player page loads nothing under a sandbox. nosniff keeps even
        // HTML bytes in a .mp4 on the video type, so they never run as a page.
        const video = await fetch(`${base}/api/agents/anima/home/raw/notes/demo.mp4`);
        assert.equal(video.status, 200);
        assert.equal(video.headers.get('content-type'), 'video/mp4');
        assert.equal(video.headers.get('x-content-type-options'), 'nosniff');
        assert.equal(video.headers.get('content-security-policy'), null, 'video plays in the browser player page');
      },
      { slackTeamId: 'T-demo' },
    );
  } finally {
    await rm(homeDir, { force: true, recursive: true });
  }
});

// fetch() cannot exercise the server-side traversal guard: the WHATWG URL parser
// normalizes dot segments (including the %2e-encoded forms) client-side, so the
// request never reaches the route. A real attacker sends the raw request line
// (curl --path-as-is, netcat), which find-my-way matches literally — so that is
// what this helper does.
async function rawGet(
  base: string,
  rawPath: string,
): Promise<{ status: number; body: string }> {
  const { hostname, port } = new URL(base);
  return new Promise((resolvePromise, rejectPromise) => {
    const socket = connect(Number(port), hostname, () => {
      socket.write(
        `GET ${rawPath} HTTP/1.1\r\nHost: ${hostname}:${port}\r\nConnection: close\r\n\r\n`,
      );
    });
    const chunks: Buffer[] = [];
    socket.on('data', (chunk) => chunks.push(chunk));
    socket.on('error', rejectPromise);
    socket.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      const status = Number(raw.split(' ')[1] ?? '0');
      const body = raw.slice(raw.indexOf('\r\n\r\n') + 4);
      resolvePromise({ status, body });
    });
  });
}

test('agent home file routes reject traversal and absolute path escapes without leaking content', async () => {
  const parentDir = await mkdtemp(join(tmpdir(), 'anima-home-files-parent-'));
  const homeDir = join(parentDir, 'home');
  const outsidePath = join(parentDir, 'outside.txt');
  try {
    await mkdir(homeDir);
    await writeFile(outsidePath, 'outside-canary');
    await withHomeServer(homeDir, async (base) => {
      // Raw request lines reach the wildcard route unnormalized; the lexical
      // guard must reject them itself.
      const rawTargets = [
        '/api/agents/anima/home/files/../outside.txt',
        '/api/agents/anima/home/files/%2e%2e/outside.txt',
        '/api/agents/anima/home/files/%2e%2e%2foutside.txt',
        `/api/agents/anima/home/raw/../outside.txt`,
      ];
      for (const target of rawTargets) {
        const response = await rawGet(base, target);
        assert.equal(response.status, 404, `expected 404 for ${target}`);
        assert.ok(
          response.body.includes('file_not_found'),
          `expected guard rejection for ${target}, got: ${response.body}`,
        );
        assert.equal(response.body.includes('outside-canary'), false);
      }

      // An encoded absolute path survives fetch's normalization (single
      // segment), so it exercises the guard through the normal client too.
      const absolute = await getJson<{ error: string }>(
        `${base}/api/agents/anima/home/files/${encodeURIComponent(outsidePath)}`,
      );
      assert.equal(absolute.status, 404);
      assert.deepEqual(absolute.body, { error: 'file_not_found' });
      assert.equal(absolute.text.includes('outside-canary'), false);
    });
  } finally {
    await rm(parentDir, { force: true, recursive: true });
  }
});

test('agent home file routes reject symlink escapes and manifest does not traverse directory symlinks', async () => {
  const parentDir = await mkdtemp(join(tmpdir(), 'anima-home-files-parent-'));
  const homeDir = join(parentDir, 'home');
  const outsideDir = join(parentDir, 'outside-dir');
  try {
    await mkdir(homeDir);
    await mkdir(outsideDir);
    await writeFile(join(parentDir, 'outside.txt'), 'outside-canary');
    await writeFile(join(outsideDir, 'canary.txt'), 'dir-canary');
    await symlink(
      join(parentDir, 'outside.txt'),
      join(homeDir, 'outside-link.txt'),
    );
    await symlink(outsideDir, join(homeDir, 'outside-dir-link'));

    await withHomeServer(homeDir, async (base) => {
      const file = await getJson<{ error: string }>(
        `${base}/api/agents/anima/home/files/outside-link.txt`,
      );
      assert.equal(file.status, 404);
      assert.deepEqual(file.body, { error: 'file_not_found' });

      const raw = await getJson<{ error: string }>(
        `${base}/api/agents/anima/home/raw/outside-link.txt`,
      );
      assert.equal(raw.status, 404);
      assert.deepEqual(raw.body, { error: 'file_not_found' });

      const manifest = await getJson<ManifestBody>(
        `${base}/api/agents/anima/home/files`,
      );
      assert.equal(manifest.status, 200);
      assert.ok(
        manifest.body.entries.some(
          (entry) => entry.path === 'outside-dir-link' && entry.kind === 'dir',
        ),
      );
      // Expanding a symlink dir that points outside home yields no children.
      const linked = await getJson<ManifestBody>(
        `${base}/api/agents/anima/home/files?dir=outside-dir-link`,
      );
      assert.equal(linked.status, 200);
      assert.deepEqual(linked.body.entries, []);
    });
  } finally {
    await rm(parentDir, { force: true, recursive: true });
  }
});

test('agent home file route returns not_a_file for directories', async () => {
  const homeDir = await mkdtemp(join(tmpdir(), 'anima-home-files-home-'));
  try {
    await mkdir(join(homeDir, 'notes'));
    await withHomeServer(homeDir, async (base) => {
      const response = await getJson<{ error: string }>(
        `${base}/api/agents/anima/home/files/notes`,
      );
      assert.equal(response.status, 400);
      assert.deepEqual(response.body, { error: 'not_a_file' });
    });
  } finally {
    await rm(homeDir, { force: true, recursive: true });
  }
});

test('agent home files routes return not found for unknown agents', async () => {
  const homeDir = await mkdtemp(join(tmpdir(), 'anima-home-files-home-'));
  try {
    await withHomeServer(homeDir, async (base) => {
      const response = await getJson<{ error: string }>(
        `${base}/api/agents/missing/home/files`,
      );
      assert.equal(response.status, 404);
      assert.deepEqual(response.body, { error: 'Agent not found' });
    });
  } finally {
    await rm(homeDir, { force: true, recursive: true });
  }
});

test('agent home files listing is empty when configured home directory is missing', async () => {
  const parentDir = await mkdtemp(join(tmpdir(), 'anima-home-files-parent-'));
  const homeDir = join(parentDir, 'missing-home');
  try {
    await withHomeServer(homeDir, async (base) => {
      await rm(homeDir, { force: true, recursive: true });
      const response = await getJson<ManifestBody>(
        `${base}/api/agents/anima/home/files`,
      );
      assert.equal(response.status, 200);
      assert.deepEqual(response.body, {
        root: resolve(homeDir),
        dir: '',
        entries: [],
        truncated: false,
      });
    });
  } finally {
    await rm(parentDir, { force: true, recursive: true });
  }
});

test('agent home files caps entries per directory and reports truncation', async () => {
  const homeDir = await mkdtemp(join(tmpdir(), 'anima-home-files-home-'));
  try {
    await mkdir(join(homeDir, 'many'));
    await Promise.all(
      Array.from(
        { length: AGENT_HOME_MANIFEST_ENTRY_CAP + 1 },
        (_value, index) =>
          writeFile(
            join(homeDir, 'many', `file-${String(index).padStart(4, '0')}.txt`),
            'x',
          ),
      ),
    );
    await withHomeServer(homeDir, async (base) => {
      // Root stays small — the huge folder is only one entry.
      const root = await getJson<ManifestBody>(
        `${base}/api/agents/anima/home/files`,
      );
      assert.equal(root.status, 200);
      assert.equal(root.body.truncated, false);
      assert.deepEqual(
        root.body.entries.map((e) => e.path),
        ['many'],
      );

      const many = await getJson<ManifestBody>(
        `${base}/api/agents/anima/home/files?dir=many`,
      );
      assert.equal(many.status, 200);
      assert.equal(many.body.entries.length, AGENT_HOME_MANIFEST_ENTRY_CAP);
      assert.equal(many.body.truncated, true);
    });
  } finally {
    await rm(homeDir, { force: true, recursive: true });
  }
});
