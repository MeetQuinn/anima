import type { Paragraph, PhrasingContent, Root, RootContent } from 'mdast';

// People and agents end a line for two reasons. Most of the time the text was
// wrapped at a column, and the end of the line means nothing. Sometimes the
// line was meant to end there ("Owner: …" over "Status: …"). Markdown drops
// both; this keeps the second kind as a real line break and lets the first
// kind flow with the page.
//
// A line was meant to end when the next one starts something new and there was
// clearly room for its first word, or when the next one opens with a bold label.
const NARROW = 60;
const ROOM = 0.85;

// What Markdown counts as a line end: a bare `\r` (pasted terminal output) is one too.
const LINE_END = /\r\n|\r|\n/;
const WIDE = /[\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uff60]/;

function widthOf(text: string): number {
  let width = 0;
  for (const char of text) width += WIDE.test(char) ? 2 : 1;
  return width;
}

function wasMeant(lines: string[], index: number): boolean {
  const current = lines[index];
  const next = lines[index + 1]?.replace(/^[\s>]+/, '');
  if (current === undefined || next === undefined) return false;
  if (/^\*\*[^*]+([:：]\*\*|\*\*[:：])/.test(next)) return true;
  if (/^[\p{Ll}\p{P}\p{S}]/u.test(next) && !/^[`*_[(“"「『]/.test(next)) return false;
  // Chinese and Japanese break between any two characters, not between words.
  const word = WIDE.test(next.charAt(0)) ? next.charAt(0) : (next.split(/\s/, 1)[0] ?? '');
  const column = Math.max(...lines.map(widthOf));
  return widthOf(current) + 1 + widthOf(word) <= Math.max(NARROW, column * ROOM);
}

function markWrittenLines(nodes: PhrasingContent[], lines: string[], firstLine: number): PhrasingContent[] {
  return nodes.flatMap((node): PhrasingContent[] => {
    if (node.type === 'text' && node.position) {
      const { start, end } = node.position;
      const parts = node.value.split(LINE_END);
      // `&#10;` is a line end in the text but not in the file: leave such text alone.
      if (parts.length - 1 !== end.line - start.line) return [node];
      let line = start.line - firstLine;
      const out: PhrasingContent[] = [];
      let text = '';
      for (const [i, part] of parts.entries()) {
        if (i > 0) {
          if (wasMeant(lines, line)) {
            if (text) out.push({ type: 'text', value: text });
            out.push({ type: 'break' });
            text = '';
          } else if (!(WIDE.test(text.slice(-1)) && WIDE.test(part.charAt(0)))) {
            text += '\n';
          }
          line += 1;
        }
        text += part;
      }
      if (text) out.push({ type: 'text', value: text });
      return out;
    }
    if ('children' in node) node.children = markWrittenLines(node.children, lines, firstLine) as never;
    return [node];
  });
}

export function remarkWrittenLines() {
  return (tree: Root, file: { toString(): string }): void => {
    const source = String(file).split(LINE_END).map((line) => line.trimEnd());
    const visit = (node: Root | RootContent): void => {
      if (node.type === 'paragraph' && node.position) {
        const { start, end } = (node as Paragraph).position!;
        node.children = markWrittenLines(node.children, source.slice(start.line - 1, end.line), start.line);
      } else if ('children' in node) {
        for (const child of node.children) visit(child as RootContent);
      }
    };
    visit(tree);
  };
}
