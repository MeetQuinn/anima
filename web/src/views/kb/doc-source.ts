import type { AgentHomeFile, DocumentFolderPage, DocumentSearch, RecentDocuments } from '@shared/kb';
import {
  fetchAgentHomeDirectory,
  fetchAgentHomeFile,
  fetchAgentHomeRecent,
  searchAgentHome,
  searchAgentHomeText,
} from '@/api/agent-files';
import { fetchKbDirectory, fetchKbFile, fetchKbRecent, kbDownloadUrl, searchKb, searchKbText } from '@/api/kb';
import { queryKeys } from '@/lib/query-keys';
import { buildAgentFilePath, buildAgentFileRawPath, buildKbPath, buildKbRawPath } from '@/lib/url-state';

import type { FileLinks } from './FileViewer';

type Key = readonly unknown[];

/** Where a page of documents comes from: a Knowledge base, or an agent's home. */
export interface DocSource {
  /** Tells what is remembered for one apart from another. */
  id: string;
  folder(path: string, cursor: string | undefined, signal: AbortSignal): Promise<DocumentFolderPage>;
  file(path: string, signal: AbortSignal): Promise<AgentHomeFile>;
  recent(signal: AbortSignal): Promise<RecentDocuments>;
  /** By title and name. */
  search(query: string, signal: AbortSignal): Promise<DocumentSearch>;
  /** In what the documents say. */
  searchText(query: string, signal: AbortSignal): Promise<DocumentSearch>;
  keys: { folder(path: string): Key; file(path: string): Key; recent: Key; search(query: string): Key; searchText(query: string): Key };
  links: FileLinks;
  /** The page with no document open. */
  home: string;
  download(path: string): string | null;
}

export function kbSource(id: string): DocSource {
  return {
    id: `kb/${id}`,
    folder: (path, cursor, signal) => fetchKbDirectory(id, path, cursor, signal),
    file: (path, signal) => fetchKbFile(id, path, signal),
    recent: (signal) => fetchKbRecent(id, signal),
    search: (query, signal) => searchKb(id, query, signal),
    searchText: (query, signal) => searchKbText(id, query, signal),
    keys: {
      folder: (path) => queryKeys.kbDirectory(id, path),
      file: (path) => queryKeys.kbFile(id, path),
      recent: queryKeys.kbRecent(id),
      search: (query) => queryKeys.kbSearch(id, query),
      searchText: (query) => queryKeys.kbSearchText(id, query),
    },
    links: {
      rawPath: (path) => buildKbRawPath(id, path),
      browsePath: (path) => buildKbPath({ id, filePath: path }),
    },
    home: buildKbPath({ id, filePath: null }),
    download: (path) => kbDownloadUrl(id, path),
  };
}

export function agentHomeSource(agentId: string): DocSource {
  return {
    id: `agent/${agentId}`,
    folder: (path, cursor, signal) => fetchAgentHomeDirectory(agentId, path, cursor, signal),
    file: (path, signal) => fetchAgentHomeFile(agentId, path, signal),
    recent: (signal) => fetchAgentHomeRecent(agentId, signal),
    search: (query, signal) => searchAgentHome(agentId, query, signal),
    searchText: (query, signal) => searchAgentHomeText(agentId, query, signal),
    keys: {
      folder: (path) => queryKeys.agentHomeFiles(agentId, path),
      file: (path) => queryKeys.agentHomeFile(agentId, path),
      recent: queryKeys.agentHomeRecent(agentId),
      search: (query) => queryKeys.agentHomeSearch(agentId, query),
      searchText: (query) => queryKeys.agentHomeSearchText(agentId, query),
    },
    links: {
      rawPath: (path) => buildAgentFileRawPath(agentId, path),
      browsePath: (path) => buildAgentFilePath(agentId, path),
    },
    home: buildAgentFilePath(agentId, null),
    download: () => null,
  };
}
