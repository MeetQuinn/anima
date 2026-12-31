import type { TalkResult, TranscriptFragment } from '../../shared/meeting.js';

// The voice sees the screen. If the words don't match it yet, or announce a change, it waits for that change.
export const PART_INTRO = 'You are giving a short talk, and the screen already shows this part. Say it now in your own flow, then stop. No question, nothing about the screen. The next part follows at once:\n';

// The voice takes about two seconds to begin.
const START_MS = 7_000;
// The next part has to arrive while the voice still talks, or the room hears a gap.
const NEARLY_SAID_MS = 1_500;
// The voice uses its own words, often fewer. In the middle of a part it pauses for less than this.
export const PAUSE_MS = 1_200;
const STOPPED_MS = 3_000;
const MOST = 0.6;
// Someone who speaks up gets to finish the sentence.
const SENTENCE_END_MS = 1_000;

const NOD = /^(嗯|哦|噢|喔|啊|好|好的|对|对的|是|是的|行|可以|可以的|明白|懂了|没问题|谢谢|ok|okay|yeah|yes|yep|yup|right|alright|sure|gotit|isee|nice|great|cool|thanks|thankyou|uhhuh|m|hm|はい|うん|ええ|네|응|sí|si|vale|oui|ja|genau)*$/;
const letters = (text: string) => text.replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();

/** About how long the voice takes to say this. A Chinese character is a syllable, a letter is not. */
export function speechMs(text: string) {
  const all = Array.from(letters(text));
  const syllables = all.filter(char => /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(char)).length;
  return syllables * 180 + (all.length - syllables) * 70;
}

/** Follows the voice through one part of a talk and tells when the next one can begin. */
export class TalkPart {
  readonly done: Promise<TalkResult>;
  /** What the voice still has to say of this part when the next one begins. */
  left = 0;
  private resolve!: (result: TalkResult) => void;
  private timer?: ReturnType<typeof setTimeout>;
  private said = '';
  private heard = '';
  private typed = '';

  /** `before` is what the voice may still say of the last part, and `voiceEndMs` when it last spoke. */
  constructor(private readonly text: string, private before = 0, private voiceEndMs = 0) {
    this.done = new Promise(resolve => { this.resolve = resolve; });
    this.finishAfter(START_MS, 'stopped');
  }

  /** Someone said more than "yes" or "okay". */
  get interrupted() {
    return !NOD.test(letters(this.heard));
  }

  /** The same in the chat. */
  get asked() {
    return !NOD.test(letters(this.typed));
  }

  hear({ speaker, medium, text, startMs, endMs, private: isPrivate }: TranscriptFragment) {
    if (isPrivate) return;
    if (speaker === 'room') {
      // The voice doesn't stop for a chat message, so let it finish the part.
      if (medium === 'chat') this.typed += text;
      else this.heard += text;
      if (this.interrupted) this.finishAfter(SENTENCE_END_MS, 'interrupted');
      return;
    }
    if (medium === 'chat') return;
    const wanted = speechMs(this.text);
    // After a silence nothing is left of the last part, even if it came out shorter.
    if (speechMs(this.said) <= this.before && startMs - this.voiceEndMs > PAUSE_MS) this.before = speechMs(this.said);
    this.voiceEndMs = endMs;
    this.said += text;
    if (this.interrupted) return;
    const spoken = speechMs(this.said) - this.before;
    const most = spoken >= wanted * MOST;
    const ended = most && letters(this.said).endsWith(letters(this.text).slice(-6));
    if (ended || (most && spoken >= wanted - NEARLY_SAID_MS)) {
      this.left = ended ? 0 : Math.max(0, wanted - spoken);
      this.finish('said');
    } else if (spoken <= 0) this.finishAfter(START_MS, 'stopped');
    else this.finishAfter(most ? PAUSE_MS : STOPPED_MS, most ? 'said' : 'stopped');
  }

  finish(state: TalkResult['state']) {
    clearTimeout(this.timer);
    this.resolve({ state: state === 'said' && this.asked ? 'interrupted' : state, said: this.said.trim(), heard: (this.heard + (this.asked ? ' ' + this.typed : '')).trim() });
  }

  private finishAfter(ms: number, state: TalkResult['state']) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.finish(state), ms);
  }
}
