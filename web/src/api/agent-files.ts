import { apiRequest } from './client';
import type { AgentHomeFile, DocumentFolderPage, DocumentSearch, RecentDocuments } from '@shared/kb';

const home = (agentId: string) => `/api/agents/${encodeURIComponent(agentId)}/home`;

export async function fetchAgentHomeDirectory(
  agentId: string,
  dir = '',
  cursor?: string,
  signal?: AbortSignal,
): Promise<DocumentFolderPage> {
  const params = new URLSearchParams();
  if (dir) params.set('dir', dir);
  if (cursor) params.set('cursor', cursor);
  const suffix = params.size ? `?${params.toString()}` : '';
  return apiRequest(`${home(agentId)}/files${suffix}`, { signal });
}

export async function fetchAgentHomeFile(
  agentId: string,
  filePath: string,
  signal?: AbortSignal,
): Promise<AgentHomeFile> {
  const encoded = filePath.split('/').map(encodeURIComponent).join('/');
  return apiRequest(`${home(agentId)}/files/${encoded}`, { signal });
}

export async function fetchAgentHomeRecent(agentId: string, signal?: AbortSignal): Promise<RecentDocuments> {
  return apiRequest(`${home(agentId)}/recent`, { signal });
}

export async function searchAgentHome(
  agentId: string,
  query: string,
  signal?: AbortSignal,
): Promise<DocumentSearch> {
  const params = new URLSearchParams({ q: query });
  return apiRequest(`${home(agentId)}/search?${params.toString()}`, { signal });
}

export async function searchAgentHomeText(
  agentId: string,
  query: string,
  signal?: AbortSignal,
): Promise<DocumentSearch> {
  const params = new URLSearchParams({ q: query });
  return apiRequest(`${home(agentId)}/search/text?${params.toString()}`, { signal });
}
