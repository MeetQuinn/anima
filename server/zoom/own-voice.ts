import { OwnVoice } from '../../shared/zoom.js';
import { ZoomError } from './invite.js';

/** Looks up a voice made in the key's OpenAI account. */
export async function fetchOwnVoice(apiKey: string, id: string, fetchImpl = fetch): Promise<OwnVoice> {
  const response = await fetchImpl(`https://api.openai.com/v1/audio/voices/${id}`, {
    headers: { Authorization: `Bearer ${apiKey}` }, redirect: 'error', signal: AbortSignal.timeout(8_000),
  }).catch(() => undefined);
  if (response?.status === 404) throw new ZoomError('This voice is not in the OpenAI account Anima uses for Zoom.');
  if (response?.status === 401 || response?.status === 403) throw new ZoomError('Anima’s OpenAI key may not read voices. Allow Voices (read) for it.');
  if (!response?.ok) throw new ZoomError('OpenAI could not look up this voice. Try again.', 502);
  return OwnVoice.parse(await response.json());
}
