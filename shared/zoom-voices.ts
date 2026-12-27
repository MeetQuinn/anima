// IDs from https://developers.openai.com/api/reference/resources/live/methods/create/
// Language and presentation, where listed, from https://developers.openai.com/api/docs/guides/live-conversations#voice-options
function voice<Id extends string, Language extends string>(
  id: Id, name: string, language: Language, presentation?: 'feminine' | 'masculine', region?: string,
) {
  return { id, name, language, presentation, region };
}

/** In the order people choose from: any language, English, then the rest by name. */
export const zoomVoices = [
  voice('marin', 'Marin', 'General'),
  voice('cedar', 'Cedar', 'General'),
  voice('alloy', 'Alloy', 'General'),
  voice('ash', 'Ash', 'General'),
  voice('ballad', 'Ballad', 'General'),
  voice('coral', 'Coral', 'General'),
  voice('echo', 'Echo', 'General'),
  voice('sage', 'Sage', 'General'),
  voice('shimmer', 'Shimmer', 'General'),
  voice('verse', 'Verse', 'General'),
  voice('pearl', 'Pearl', 'English', 'feminine', 'Australian'),
  voice('quartz', 'Quartz', 'English', 'feminine', 'Australian'),
  voice('ripple', 'Ripple', 'English', 'masculine', 'Australian'),
  voice('halo', 'Halo', 'English', 'feminine', 'British'),
  voice('vesper', 'Vesper', 'English', 'masculine', 'British'),
  voice('beacon', 'Beacon', 'English', 'masculine', 'Filipino'),
  voice('aabha', 'Aabha', 'English', 'feminine', 'Indian'),
  voice('willow', 'Willow', 'English', 'feminine', 'Irish'),
  voice('stone', 'Stone', 'English', 'masculine', 'Irish'),
  voice('gleam', 'Gleam', 'English', 'feminine', 'North American'),
  voice('meridian', 'Meridian', 'English', 'masculine', 'North American'),
  voice('delta', 'Delta', 'English', 'feminine', 'Southern U.S.'),
  voice('cinder', 'Cinder', 'English', 'masculine', 'Southern U.S.'),
  voice('yomna', 'Yomna', 'Arabic', 'feminine', 'Egyptian'),
  voice('nader', 'Nader', 'Arabic', 'masculine', 'Egyptian'),
  voice('brise', 'Brise', 'French', 'feminine'),
  voice('sillage', 'Sillage', 'French', 'masculine'),
  voice('nuri', 'Nuri', 'German', 'feminine'),
  voice('juni', 'Juni', 'German', 'feminine'),
  voice('flitz', 'Flitz', 'German', 'masculine'),
  voice('nira', 'Nira', 'Hindi', 'feminine'),
  voice('harema', 'Harema', 'Japanese', 'feminine'),
  voice('shida', 'Shida', 'Japanese', 'masculine'),
  voice('noeul', 'Noeul', 'Korean', 'feminine'),
  voice('sandeul', 'Sandeul', 'Korean', 'masculine'),
  voice('bailin', 'Bailin', 'Mandarin Chinese', 'feminine'),
  voice('tanyang', 'Tanyang', 'Mandarin Chinese', 'masculine'),
  voice('bossa', 'Bossa', 'Portuguese', 'feminine', 'Brazilian'),
  voice('tempo', 'Tempo', 'Portuguese', 'masculine', 'Brazilian'),
  voice('calandria', 'Calandria', 'Spanish', 'feminine', 'Argentine'),
  voice('compas', 'Compás', 'Spanish', 'masculine', 'Argentine'),
  voice('hornero', 'Hornero', 'Spanish', 'masculine', 'Argentine'),
  voice('luciernaga', 'Luciérnaga', 'Spanish', 'feminine', 'Mexican'),
  voice('destello', 'Destello', 'Spanish', 'masculine', 'Mexican'),
  voice('senda', 'Senda', 'Spanish', 'feminine', 'Spain'),
  voice('lino', 'Lino', 'Spanish', 'masculine', 'Spain'),
  voice('yaz', 'Yaz', 'Turkish', 'feminine'),
  voice('orkun', 'Orkun', 'Turkish', 'masculine'),
] as const;

// OpenAI recommends these two for best quality in
// https://developers.openai.com/api/docs/guides/realtime-conversations#voice-options; its GPT-Live guide ranks none.
export const recommendedZoomVoices = ['marin', 'cedar'] as const satisfies readonly (typeof zoomVoices)[number]['id'][];

/** What an agent speaks with until someone chooses. It is GPT-Live's own default too. */
export const defaultZoomVoice = recommendedZoomVoices[0];
