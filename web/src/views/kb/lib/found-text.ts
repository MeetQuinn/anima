/** What a search found in a document: the words typed, and the passage the result showed. */
export interface FoundText {
  query: string;
  snippet: string;
}

const NAME = 'found';
const MANY = 500;
// Enough letters to tell one passage from another.
const PIECE = 16;

const letters = (text: string) => text.toLowerCase().replace(/[\s·…|]/g, '');

const escaped = (text: string) => text.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');

/** Cuts a text at what was searched for: every second piece is a match. Words that are not together are matched one by one. */
export function splitAtQuery(text: string, query: string): string[] {
  const parts = query.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return [text];
  const together = parts.map(escaped).join('\\s+');
  const apart = parts.map((part) => (/^[a-z0-9]/i.test(part) ? `(?<![a-z0-9])${escaped(part)}` : escaped(part))).join('|');
  const pieces = text.split(new RegExp(`(${together})`, 'gi'));
  return pieces.length > 1 ? pieces : text.split(new RegExp(`(${apart})`, 'gi'));
}

/** Where the passage starts among the page's letters. A footnote number or an entity reads differently there, so then it is where a piece of it is. */
function passageIn(text: string, passage: string): { start: number; end: number } {
  const whole = text.indexOf(passage);
  if (whole >= 0) return { start: whole, end: whole + passage.length };
  const around = (start: number) => ({ start: Math.max(0, start), end: start + passage.length + PIECE });
  let repeated: number | undefined;
  for (let from = 0; from + PIECE <= passage.length; from += PIECE / 2) {
    const piece = passage.slice(from, from + PIECE);
    const at = text.indexOf(piece);
    if (at < 0) continue;
    if (text.indexOf(piece, at + 1) < 0) return around(at - from);
    repeated ??= at - from;
  }
  return around(repeated ?? 0);
}

/** The words as they stand on the page. The passage says which of them the result was about; its spacing and marks are not the page's. */
export function rangesOf(root: Node, { query, snippet }: FoundText): { all: Range[]; first: Range | undefined } {
  const nodes: Text[] = [];
  const nodeAt: number[] = [];
  const offsetAt: number[] = [];
  let text = '';
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    nodes.push(node);
    for (let offset = 0; offset < node.data.length; offset += 1) {
      const letter = letters(node.data[offset]!);
      text += letter;
      for (let i = 0; i < letter.length; i += 1) {
        nodeAt.push(nodes.length - 1);
        offsetAt.push(offset);
      }
    }
  }
  const rangeOf = (from: number, length: number) => {
    const range = document.createRange();
    range.setStart(nodes[nodeAt[from]!]!, offsetAt[from]!);
    range.setEnd(nodes[nodeAt[from + length - 1]!]!, offsetAt[from + length - 1]! + 1);
    return range;
  };
  const placesOf = (word: string, from = 0, to = text.length) => {
    const places: Array<{ at: number; length: number }> = [];
    if (!word) return places;
    for (let at = text.indexOf(word, from); at >= 0 && at < to && places.length < MANY; at = text.indexOf(word, at + word.length)) {
      places.push({ at, length: word.length });
    }
    return places;
  };

  const passage = letters(snippet);
  const { start, end } = passageIn(text, passage);
  const whole = letters(query);
  // From the passage on first: there can be more of them than are marked.
  let places = [...placesOf(whole, start), ...placesOf(whole, 0, start)];
  if (places.length === 0) {
    places = query.split(/\s+/).flatMap((word) => placesOf(letters(word), start, end)).sort((a, b) => a.at - b.at);
  }
  const all = places.map(({ at, length }) => rangeOf(at, length));
  return { all, first: all[0] };
}

/** Colours text without touching the page React drew. A browser that cannot leaves it plain. */
export function markRanges(ranges: Range[]): () => void {
  if (typeof Highlight === 'undefined' || !CSS.highlights) return () => undefined;
  CSS.highlights.set(NAME, new Highlight(...ranges));
  return () => void CSS.highlights.delete(NAME);
}
