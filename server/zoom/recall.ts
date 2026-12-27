import type { ZoomRegion } from '../../shared/zoom.js';

type Join = { meetingUrl: string; displayName: string; minutes: number; pageUrl: string; mixedAudioUrl: string; screenVideoUrl?: string };
export type RecallStatus = { code: string; subCode?: string };

// The name people in the call see.
export function zoomName(displayName: string) {
  return displayName + ' (AI)';
}

// A call_ended event describes the bot leaving. Only some reasons mean the
// meeting itself ended. Never relay arbitrary provider text to the agent.
export function joinFailureReason({ code, subCode }: RecallStatus): string {
  switch (subCode) {
    case 'timeout_exceeded_waiting_room':
    case 'call_ended_by_platform_waiting_room_timeout':
      return 'You timed out in the Zoom waiting room before being admitted.';
    case 'bot_kicked_from_waiting_room':
      return 'The host removed you from the Zoom waiting room.';
    case 'bot_kicked_from_call':
      return 'The host removed you from the Zoom meeting.';
    case 'meeting_not_started':
      return 'The Zoom meeting had not started yet when you tried to join.';
    case 'call_ended_by_host':
      return 'The host ended the Zoom meeting before you could join.';
    case 'call_ended_by_platform_idle':
    case 'call_ended_by_platform_max_length':
      return 'Zoom ended the meeting before you could join.';
    case 'timeout_exceeded_in_call_not_recording':
    case 'timeout_exceeded_recording_permission_denied':
      return 'Live audio permission was not granted in time.';
    default:
      return code === 'fatal' ? 'Recall could not join this Zoom meeting.' : 'The Zoom connection closed before you could join.';
  }
}

// Who or what ended the agent's visit to a call, other than Anima itself. A new or
// unknown reason stays unsaid rather than guessed.
export function leaveReason({ subCode }: RecallStatus): string | undefined {
  switch (subCode) {
    case 'call_ended_by_host':
      return 'The host ended the meeting.';
    case 'timeout_exceeded_everyone_left':
      return 'Everyone else had left.';
    case 'bot_kicked_from_call':
      return 'The host removed you from the meeting.';
    case 'call_ended_by_platform_max_length':
      return 'Zoom ended the meeting at its time limit.';
    case 'call_ended_by_platform_idle':
      return 'Zoom ended the meeting because it was idle.';
    default:
      return undefined;
  }
}

export function createRecall({ apiKey, region, fetchImpl = fetch }: {
  apiKey: string; region: ZoomRegion; fetchImpl?: typeof fetch;
}) {
  const base = 'https://' + region + '.recall.ai/api/v1/bot/';
  async function request(path: string, method = 'GET', body?: object) {
    const response = await fetchImpl(base + path, {
      method, redirect: 'error', signal: AbortSignal.timeout(10_000),
      headers: { Authorization: apiKey, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!response.ok) throw new Error('Recall request failed (' + response.status + ')');
    if (response.status === 204 || method === 'POST' && !body || path.endsWith('/output_media/') || path.endsWith('/send_chat_message/')) return;
    return response.json();
  }
  return {
    async check() {
      const data = await request('?limit=1');
      if (!Array.isArray(data?.results)) throw new Error('Unexpected Recall response');
      return true;
    },
    async join({ meetingUrl, displayName, pageUrl, mixedAudioUrl, screenVideoUrl, minutes }: Join): Promise<string> {
      const endpoints = [{ type: 'websocket', url: mixedAudioUrl, events: [
        'audio_mixed_raw.data', 'participant_events.join', 'participant_events.update', 'participant_events.leave',
        'participant_events.speech_on', 'participant_events.speech_off', 'participant_events.chat_message',
      ] }];
      if (screenVideoUrl) {
        endpoints[0]!.events.push('participant_events.webcam_on', 'participant_events.webcam_off',
          'participant_events.screenshare_on', 'participant_events.screenshare_off');
        endpoints.push({ type: 'websocket', url: screenVideoUrl, events: ['video_separate_png.data'] });
      }
      const response = await request('', 'POST', {
        meeting_url: meetingUrl,
        bot_name: zoomName(displayName),
        variant: { zoom: 'web_4_core' },
        recording_config: {
          retention: null, audio_mixed_raw: {}, audio_mixed_mp3: null, video_mixed_mp4: null,
          meeting_metadata: null, participant_events: {}, transcript: null,
          realtime_endpoints: endpoints,
          video_mixed_layout: screenVideoUrl ? 'gallery_view_v2' : undefined,
          video_separate_png: screenVideoUrl ? {} : undefined,
          start_recording_on: 'call_join',
        },
        output_media: { camera: { kind: 'webpage', config: { url: pageUrl } } },
        automatic_leave: {
          waiting_room_timeout: Math.min(300, minutes * 60),
          in_call_not_recording_timeout: 100,
          in_call_recording_timeout: minutes * 60,
        },
      });
      if (typeof response?.id !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(response.id)) throw new Error('Missing Recall bot id');
      return response.id;
    },
    async present(id: string, url: string) {
      await request(encodeURIComponent(id) + '/output_media/', 'POST', {
        screenshare: { kind: 'webpage', config: { url } },
      });
    },
    async stopPresenting(id: string) {
      // The camera runs the agent's voice page. Never stop it with a blanket DELETE.
      await request(encodeURIComponent(id) + '/output_media/', 'DELETE', { screenshare: true });
    },
    async sendChat(id: string, text: string, to: string) {
      if (to !== 'everyone' && !/^[1-9]\d*$/.test(to)) throw new Error('Zoom chat recipient must be everyone or a participant ID.');
      await request(encodeURIComponent(id) + '/send_chat_message/', 'POST', { to, message: text });
    },
    async leave(id: string) {
      await request(encodeURIComponent(id) + '/leave_call/', 'POST');
    },
    async status(id: string): Promise<RecallStatus> {
      const data = await request(encodeURIComponent(id) + '/');
      const changes = data?.status_changes;
      const latest = Array.isArray(changes) && changes.at(-1);
      if (typeof latest?.code !== 'string' || !latest.code) throw new Error('Unknown Recall bot status');
      // Polling can miss the exit event and see only subsequent cleanup.
      const status = latest.code === 'done' || latest.code === 'media_expired'
        ? changes.findLast((event: { code?: string }) => event?.code === 'call_ended' || event?.code === 'fatal') ?? latest
        : latest;
      return { code: status.code, subCode: typeof status.sub_code === 'string' ? status.sub_code : undefined };
    },
  };
}
