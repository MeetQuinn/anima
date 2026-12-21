import { apiRequest, jsonInit } from './client';
import type { MeetingOptions, ZoomSettingsRequest, ZoomStatus } from '@shared/zoom';

const path = (agentId: string) => `/api/agents/${encodeURIComponent(agentId)}/zoom`;

export const zoomStatusKey = (agentId: string) => ['agent', agentId, 'zoom'] as const;

export function fetchZoomStatus(agentId: string): Promise<ZoomStatus> {
  return apiRequest(path(agentId));
}

export function saveZoomSettings(agentId: string, input: ZoomSettingsRequest): Promise<ZoomStatus> {
  return apiRequest(path(agentId), jsonInit('PUT', input));
}

export function leaveZoomMeeting(agentId: string): Promise<ZoomStatus> {
  return apiRequest(`${path(agentId)}/leave`, jsonInit('POST'));
}

export function joinZoomMeeting(agentId: string, meetingUrl: string, options?: MeetingOptions): Promise<ZoomStatus> {
  const body: { meetingUrl: string; consent: true } & MeetingOptions = { meetingUrl, consent: true };
  if (options?.title) body.title = options.title;
  if (options?.context) body.context = options.context;
  if (options?.saveTranscript) body.saveTranscript = true;
  return apiRequest(`${path(agentId)}/join`, jsonInit('POST', body));
}

export async function previewZoomVoice(agentId: string, voice: 'bailin' | 'tanyang', openAIKey?: string): Promise<Blob> {
  const response = await fetch(`${path(agentId)}/preview`, {
    cache: 'no-store',
    ...jsonInit('POST', { voice, ...(openAIKey ? { openAIKey } : {}) }),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(typeof body?.error === 'string' ? body.error : 'Voice preview could not be created.');
  }
  return response.blob();
}
