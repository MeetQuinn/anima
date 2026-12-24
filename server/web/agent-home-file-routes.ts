import { lstat, readFile, realpath, stat } from 'node:fs/promises';
import { basename, posix, resolve, sep } from 'node:path';

import type { FastifyInstance } from 'fastify';

import { defaultAgentRegistryService } from '../agents/agent.service.js';
import {
  contentTypeFor,
  expandHome,
  INLINE_TEXT_CAP,
  sniffUnknownText,
} from '../kb/kb.helper.js';
import { aboutFile, listFolder, recentDocuments, searchFolder } from '../kb/document-folder.js';
import { searchText } from '../kb/text-search.js';
import { kbCodeLanguage, kbFileKind } from '../../shared/kb-file-types.js';
import type { AgentHomeFile, DocumentFolderPage, DocumentSearch, RecentDocuments } from '../../shared/kb.js';
import { HttpError, routePath, sendJsonRaw, untrustedFileHeaders } from './http.js';
import { serveRawFile } from './raw-file.js';
import { errorMessage } from '../ids.js';

export function registerAgentHomeFileRoutes(fastify: FastifyInstance): void {
  fastify.get<{
    Params: { agentId: string };
    Querystring: { dir?: string; cursor?: string };
  }>('/api/agents/:agentId/home/files', async (request, reply): Promise<DocumentFolderPage> => {
    const root = await agentHomeRoot(request.params.agentId).catch(
      () => undefined,
    );
    if (!root) return reply.status(404).send({ error: 'Agent not found' });
    const dir = normalizeDirQuery(request.query.dir);
    if (dir === undefined)
      return reply.status(400).send({ error: 'invalid_dir' });
    const absPath = dir ? (await resolveHomeFile(root, dir))?.absPath : root;
    if (!absPath || !(await isDirectory(absPath))) return { path: dir, entries: [] };
    return listFolder(root, dir, request.query.cursor, { home: 'MEMORY.md', linkedFolders: true });
  });

  fastify.get<{ Params: { agentId: string } }>(
    '/api/agents/:agentId/home/recent',
    async (request, reply): Promise<RecentDocuments> => {
      const root = await agentHomeRoot(request.params.agentId).catch(
        () => undefined,
      );
      if (!root) return reply.status(404).send({ error: 'Agent not found' });
      return { documents: await recentDocuments(root) };
    },
  );

  for (const [path, search] of [
    ['/api/agents/:agentId/home/search', (root, query, stop) => searchFolder(root, query, {}, stop)],
    ['/api/agents/:agentId/home/search/text', searchText],
  ] satisfies Array<[string, (root: string, query: string, stop: () => boolean) => Promise<DocumentSearch>]>) {
    fastify.get<{ Params: { agentId: string }; Querystring: { q?: string } }>(
      path,
      async (request, reply): Promise<DocumentSearch> => {
        const root = await agentHomeRoot(request.params.agentId).catch(
          () => undefined,
        );
        if (!root) return reply.status(404).send({ error: 'Agent not found' });
        const query = request.query.q ?? '';
        if (!(await isDirectory(root))) return { query, matches: [], scanned: 0, truncated: false };
        return search(root, query, () => request.raw.aborted || request.raw.destroyed);
      },
    );
  }

  fastify.get<{ Params: { agentId: string } }>(
    '/api/agents/:agentId/home/files/*',
    async (request, reply) => {
      const root = await agentHomeRoot(request.params.agentId).catch(
        () => undefined,
      );
      if (!root) return reply.status(404).send({ error: 'Agent not found' });
      const rawPath = routeWildcard(
        request.url,
        `/api/agents/${request.params.agentId}/home/files/`,
      );
      const resolved =
        rawPath === undefined
          ? undefined
          : await resolveHomeFile(root, rawPath);
      if (!resolved) return reply.status(404).send({ error: 'file_not_found' });
      const fileStat = await lstat(resolved.absPath);
      if (!fileStat.isFile())
        return reply.status(400).send({ error: 'not_a_file' });
      return readHomeFile(root, resolved.relPath, resolved.absPath, fileStat.size);
    },
  );

  fastify.get<{ Params: { agentId: string } }>(
    '/api/agents/:agentId/home/raw/*',
    async (request, reply) => {
      const root = await agentHomeRoot(request.params.agentId).catch(
        () => undefined,
      );
      if (!root) return reply.status(404).send({ error: 'Agent not found' });
      const rawPath = routeWildcard(
        request.url,
        `/api/agents/${request.params.agentId}/home/raw/`,
      );
      const resolved =
        rawPath === undefined
          ? undefined
          : await resolveHomeFile(root, rawPath);
      if (!resolved) return reply.status(404).send({ error: 'file_not_found' });
      const fileStat = await lstat(resolved.absPath);
      if (!fileStat.isFile())
        return reply.status(400).send({ error: 'not_a_file' });

      const contentType = contentTypeFor(resolved.relPath);
      reply.hijack();
      try {
        await serveRawFile(request.raw, reply.raw, resolved.absPath, {
          'cache-control': 'private, max-age=60',
          'content-disposition': `inline; filename="${encodeURIComponent(posix.basename(resolved.relPath))}"`,
          'content-type': contentType,
          ...untrustedFileHeaders(contentType),
        });
      } catch (error) {
        if (!reply.raw.headersSent) {
          sendJsonRaw(reply.raw, error instanceof HttpError ? error.statusCode : 500, { error: errorMessage(error) });
        }
      }
    },
  );
}

async function agentHomeRoot(agentId: string): Promise<string> {
  const agent = await defaultAgentRegistryService
    .serviceFor(agentId)
    .getConfig();
  return resolve(expandHome(agent.homePath));
}

/** Empty string = home root. Rejects absolute, traversal, and empty segments. */
export function normalizeDirQuery(raw: string | undefined): string | undefined {
  if (raw === undefined || raw === '') return '';
  if (raw.includes('\0')) return undefined;
  const normalized = raw
    .replaceAll('\\', '/')
    .replace(/^\/+/, '')
    .replace(/\/+$/, '');
  if (!normalized) return '';
  const parts = normalized.split('/');
  if (parts.some((part) => part === '' || part === '.' || part === '..'))
    return undefined;
  return parts.join('/');
}

async function isDirectory(absPath: string): Promise<boolean> {
  return (await stat(absPath).catch(() => undefined))?.isDirectory() === true;
}

async function resolveHomeFile(
  root: string,
  rawPath: string,
): Promise<{ relPath: string; absPath: string } | undefined> {
  if (rawPath.includes('\0')) return undefined;
  const absPath = resolve(root, rawPath);
  if (absPath !== root && !absPath.startsWith(root + sep)) return undefined;

  let realRoot: string;
  let realTarget: string;
  try {
    realRoot = await realpath(root);
    realTarget = await realpath(absPath);
  } catch {
    return undefined;
  }
  if (realTarget !== realRoot && !realTarget.startsWith(realRoot + sep))
    return undefined;

  return {
    relPath: absPath
      .slice(root.length + 1)
      .split(sep)
      .join(posix.sep),
    absPath: realTarget,
  };
}

async function readHomeFile(
  root: string,
  relPath: string,
  absPath: string,
  size: number,
): Promise<AgentHomeFile> {
  const kind = kbFileKind(relPath);
  const meta: AgentHomeFile = {
    path: relPath,
    name: basename(relPath),
    kind,
    size,
    ...(await aboutFile(root, relPath, absPath)),
  };
  if (kind === 'code') {
    const language = kbCodeLanguage(relPath);
    if (language) meta.language = language;
  }
  if (
    kind === 'markdown' ||
    kind === 'json' ||
    kind === 'code' ||
    kind === 'text'
  ) {
    if (size > INLINE_TEXT_CAP) {
      meta.truncated = true;
    } else {
      meta.content = await readFile(absPath, 'utf8');
    }
  } else if (kind === 'binary') {
    // Same unknown-extension sniff as the KB reader (see sniffUnknownText).
    const text = await sniffUnknownText(absPath, size);
    if (text) Object.assign(meta, { kind: 'text' }, text);
  }
  return meta;
}

function routeWildcard(
  rawUrl: string | undefined,
  prefix: string,
): string | undefined {
  const pathname = routePath(rawUrl);
  if (!pathname.startsWith(prefix)) return undefined;
  try {
    return decodeURIComponent(pathname.slice(prefix.length));
  } catch {
    return undefined;
  }
}
