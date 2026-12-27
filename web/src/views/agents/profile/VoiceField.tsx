import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Check, Play, Square } from 'lucide-react';
import { recommendedZoomVoices, zoomVoices } from '@shared/zoom-voices';
import type { ZoomVoice } from '@shared/zoom';
import { IconButton, Pressable } from '@/components/ui/button';
import { PopoverField } from '@/components/ui/popover';
import { cn } from '@/lib/utils';

type Voice = (typeof zoomVoices)[number];

/** One line in each voice, recorded beforehand: it plays at once and costs nothing. */
const clips = import.meta.glob<string>('@/assets/voices/*.mp3', { eager: true, query: '?url', import: 'default' });
const clipOf = (id: ZoomVoice) => clips[`/src/assets/voices/${id}.mp3`];

const recommended = recommendedZoomVoices.map((id) => zoomVoices.find((voice) => voice.id === id)!);
const others = zoomVoices.filter((voice) => !recommended.includes(voice));
const groups: { name: string; voices: readonly Voice[] }[] = [
  { name: 'Recommended', voices: recommended },
  ...[...new Set(others.map((voice) => voice.language))].map((name) => ({ name, voices: others.filter((voice) => voice.language === name) })),
];

function about(...facts: (string | undefined)[]) {
  const text = facts.filter(Boolean).join(', ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Plays one clip at a time. */
function useClip() {
  const [playing, setPlaying] = useState<ZoomVoice>();
  const player = useRef<HTMLAudioElement>(null);
  function stop() {
    player.current?.pause();
    player.current = null;
    setPlaying(undefined);
  }
  function toggle(id: ZoomVoice) {
    const again = playing === id;
    stop();
    if (again) return;
    const audio = new Audio(clipOf(id));
    const over = () => { if (player.current === audio) stop(); };
    audio.onended = audio.onerror = over;
    player.current = audio;
    setPlaying(id);
    void audio.play().catch(over);
  }
  useEffect(() => () => player.current?.pause(), []);
  return { playing, toggle, stop };
}

/** Chosen by ear: each line plays its voice, and pressing the name takes it. */
export function VoiceField({ id, voice, onVoice }: { id?: string; voice: ZoomVoice; onVoice: (voice: ZoomVoice) => void }) {
  const [open, setOpen] = useState(false);
  const { playing, toggle, stop } = useClip();
  const chosen = useRef<HTMLButtonElement>(null);
  const current = zoomVoices.find((candidate) => candidate.id === voice);

  function show(next: boolean) {
    if (!next) stop();
    setOpen(next);
  }
  /** Up and down go from line to line, on the same half of it. */
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const half = (event.target as HTMLElement).dataset.half;
    if (!half) return;
    event.preventDefault();
    const all = [...event.currentTarget.querySelectorAll<HTMLElement>(`[data-half="${half}"]`)];
    all[all.indexOf(event.target as HTMLElement) + (event.key === 'ArrowDown' ? 1 : -1)]?.focus();
  }

  return (
    <PopoverField
      id={id}
      label="Voices"
      open={open}
      onOpenChange={show}
      initialFocus={chosen}
      value={
        <>
          {current?.name ?? voice}
          {current && current.language !== 'General' && (
            <span className="ml-2 text-text-subtle">{about(current.region ?? current.language, current.presentation)}</span>
          )}
        </>
      }
    >
      <div onKeyDown={onKeyDown}>
        {groups.map(({ name, voices }) => (
          <section key={name} aria-label={name} className="pb-1.5 last:pb-0">
            <h3 className="px-2 pb-1 pt-2 type-meta text-text-subtle">{name}</h3>
            <ul>
              {voices.map((candidate) => {
                const isChosen = candidate.id === voice;
                const isPlaying = candidate.id === playing;
                return (
                  <li key={candidate.id} className="flex items-center rounded-md hover:bg-surface-hover">
                    <IconButton
                      data-half="play"
                      size="sm"
                      icon={isPlaying ? Square : Play}
                      label={`${isPlaying ? 'Stop' : 'Play'} ${candidate.name}`}
                      className={cn('[&_svg]:fill-current', isPlaying && 'text-accent not-disabled:hover:text-accent')}
                      onClick={() => toggle(candidate.id)}
                    />
                    <Pressable
                      ref={isChosen ? chosen : undefined}
                      data-half="name"
                      aria-pressed={isChosen}
                      className="flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md pl-1 pr-2.5 type-ui text-text focus-visible:bg-surface-hover focus-visible:outline-none md:min-h-8"
                      onClick={() => {
                        show(false);
                        if (!isChosen) onVoice(candidate.id);
                      }}
                    >
                      <span className={cn('flex-1 truncate', isChosen && 'font-medium text-accent')}>{candidate.name}</span>
                      <span className="shrink-0 text-text-subtle">{about(candidate.region, candidate.presentation)}</span>
                      <Check aria-hidden="true" className={cn('size-3.5 shrink-0 text-accent', !isChosen && 'invisible')} />
                    </Pressable>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>
    </PopoverField>
  );
}
