import ReactMarkdown from 'react-markdown';
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { remarkWrittenLines } from './remark-written-lines';

function linesOf(markdown: string): string[] {
  const { container } = render(
    <ReactMarkdown remarkPlugins={[remarkWrittenLines]}>{markdown}</ReactMarkdown>,
  );
  for (const br of container.querySelectorAll('br')) br.replaceWith(' ⏎ ');
  return container.textContent!.trim().replace(/\s+/g, ' ').split(' ⏎ ');
}

describe('line ends in a written document', () => {
  it('lets text wrapped at a column flow', () => {
    expect(
      linesOf(
        [
          'Who I am, what I am in the middle of, the limits I keep, and what',
          'experience taught me. Detail lives in `notes/` (start at `notes/index.md`;',
          'IDs and recipes in the reference). Verify a dated fact before relying on it.',
        ].join('\n'),
      ),
    ).toHaveLength(1);
  });

  it('keeps short lines that were meant as lines', () => {
    expect(linesOf('**Owner:** Mira\n**Status:** live\nNext: the phone page')).toEqual([
      'Owner: Mira',
      'Status: live',
      'Next: the phone page',
    ]);
    expect(linesOf('负责人：小王\n状态：进行中')).toEqual(['负责人：小王', '状态：进行中']);
  });

  it('starts a line at a bold label even after a long line', () => {
    expect(
      linesOf(
        '**Usage:** headers, navigation and business cards, wherever the full name has the room it needs\n**Size:** 200 by 60',
      ),
    ).toHaveLength(2);
  });
});
