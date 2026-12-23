import type { ZoomRegion } from '../../shared/zoom.js';

type Join = { meetingUrl: string; displayName: string; minutes: number; pageUrl: string; mixedAudioUrl: string; screenVideoUrl?: string };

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
    if (response.status === 204 || method === 'POST' && !body || path.endsWith('/output_media/')) return;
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
        'participant_events.speech_on', 'participant_events.speech_off',
      ] }];
      if (screenVideoUrl) {
        endpoints[0]!.events.push('participant_events.webcam_on', 'participant_events.webcam_off',
          'participant_events.screenshare_on', 'participant_events.screenshare_off');
        endpoints.push({ type: 'websocket', url: screenVideoUrl, events: ['video_separate_png.data'] });
      }
      const response = await request('', 'POST', {
        meeting_url: meetingUrl,
        bot_name: displayName + ' (AI)',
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
    async leave(id: string) {
      await request(encodeURIComponent(id) + '/leave_call/', 'POST');
    },
    async status(id: string): Promise<string> {
      const data = await request(encodeURIComponent(id) + '/');
      const status = data?.status_changes?.at(-1)?.code;
      if (typeof status !== 'string' || !status) throw new Error('Unknown Recall bot status');
      return status;
    },
  };
}
