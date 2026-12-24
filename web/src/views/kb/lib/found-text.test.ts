import { describe, expect, it } from 'vitest';

import { rangesOf, splitAtQuery } from './found-text';

const page = (html: string) => {
  const root = document.createElement('div');
  root.innerHTML = html;
  return root;
};

describe('what a search found', () => {
  it('is marked where the words are together, or else one by one from the start of a word', () => {
    expect(splitAtQuery('A Roleplay score is a score', 'roleplay score')).toEqual(['A ', 'Roleplay score', ' is a score']);
    expect(splitAtQuery('One per phone', 'phone one')).toEqual(['', 'One', ' per ', 'phone', '']);
  });

  it('is found on the page across its marks, at the passage the result showed', () => {
    const root = page('<p>blue whale</p><table><tr><td>Kim</td><td>a <b>blue</b>\nwhale came</td></tr></table>');
    const { all, first } = rangesOf(root, { query: 'Blue whale', snippet: '…Kim · a blue whale' });
    expect(all).toHaveLength(2);
    expect(first?.startContainer.parentElement?.tagName).toBe('B');
    expect(first?.toString()).toBe('blue\nwhale');
  });

  it('is only marked in that passage when the words are apart', () => {
    const root = page('<p>score</p><p>the score of a roleplay</p><p>roleplay</p>');
    const { all, first } = rangesOf(root, { query: 'roleplay score', snippet: 'the score of a roleplay' });
    expect(all.map(String)).toEqual(['score', 'roleplay']);
    expect(first).toBe(all[0]);
  });

  it('is found from the passage on, however many come before it', () => {
    const root = page(`<p>${'whale '.repeat(600)}</p><p>the last whale</p>`);
    expect(rangesOf(root, { query: 'whale', snippet: 'the last whale' }).first?.startContainer.textContent).toBe('the last whale');
  });

  it('is found where the page has a footnote number the passage has not', () => {
    const root = page('<p>score</p><p>roleplay</p><p>Everyone asked about it<sup>1</sup>, and the score of a roleplay came first</p>');
    const { all } = rangesOf(root, { query: 'roleplay score', snippet: 'Everyone asked about it, and the score of a roleplay came first' });
    expect(all.map(String)).toEqual(['score', 'roleplay']);
    expect(all[0]?.startContainer.textContent).toContain('and the score');
  });
});
