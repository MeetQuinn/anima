import { apiRequest, jsonInit } from './client';
import type { ZoomSettingsRequest, ZoomStatus, ZoomVoice } from '@shared/zoom';
import type { LiveTranscript, MeetingActivitySummary, MeetingSummary, TranscriptFragment, ZoomActivity, ZoomConversation } from '@shared/meeting';

const path = (agentId: string) => `/api/agents/${encodeURIComponent(agentId)}/zoom`;

export const zoomStatusKey = (agentId: string) => ['agent', agentId, 'zoom'] as const;

export function fetchZoomStatus(agentId: string): Promise<ZoomStatus> {
  return apiRequest(path(agentId));
}

export interface ZoomActivityFeed {
  active: ZoomActivity | null;
  meetings: MeetingActivitySummary[];
}

export function fetchZoomActivity(agentId: string, since?: string): Promise<ZoomActivityFeed> {
  const query = since ? '?' + new URLSearchParams({ since }) : '';
  return apiRequest(path(agentId) + '/activity' + query);
}

export function fetchZoomConversations(agentId: string): Promise<ZoomConversation[]> {
  return apiRequest(path(agentId) + '/conversations');
}

export function fetchLiveZoomConversation(agentId: string, meetingId: string): Promise<LiveTranscript | null> {
  return apiRequest(`${path(agentId)}/meetings/${encodeURIComponent(meetingId)}/live`);
}

export function fetchZoomTranscript(agentId: string, meetingId: string, offset: number) {
  return apiRequest<{
    meeting: MeetingSummary;
    segments: TranscriptFragment[];
    totalSegments: number;
    nextOffset?: number;
  }>(`${path(agentId)}/meetings/${encodeURIComponent(meetingId)}/transcript?offset=${offset}`);
}

export function saveZoomSettings(agentId: string, input: ZoomSettingsRequest): Promise<ZoomStatus> {
  return apiRequest(path(agentId), jsonInit('PUT', input));
}

export function stopZoomSharing(agentId: string, meetingId: string): Promise<void> {
  return apiRequest(`${path(agentId)}/meetings/${encodeURIComponent(meetingId)}/stop-sharing`, jsonInit('POST'));
}

export function leaveZoomMeeting(agentId: string): Promise<ZoomStatus> {
  return apiRequest(`${path(agentId)}/leave`, jsonInit('POST'));
}

export async function previewZoomVoice(agentId: string, voice: ZoomVoice, openAIKey?: string): Promise<Blob> {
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
