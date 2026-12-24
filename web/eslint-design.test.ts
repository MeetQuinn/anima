import { describe, expect, it } from 'vitest';
// @ts-expect-error: a lint plugin in plain JavaScript.
import { outsideScale } from './eslint-design.js';

const found = (text: string) => (outsideScale(text) as { word: string }[]).map((entry) => entry.word);

describe('design/scale', () => {
  it('passes what the scale has', () => {
    expect(found('type-ui flex h-11 py-1.75 rounded-md md:hover:bg-surface-hover shadow-lift font-medium text-text-muted')).toEqual([]);
    expect(found('grid-cols-[1.5rem_minmax(0,1fr)] max-w-[80ch] w-[var(--kb-tree-width)]')).toEqual([]);
  });

  it('names each class outside it, through its variants', () => {
    expect(found('text-[13px] md:text-sm leading-6 !font-mono')).toEqual(['text-[13px]', 'md:text-sm', 'leading-6', '!font-mono']);
    expect(found('px-2 rounded rounded-[7px] shadow-lg h-[44px] -mt-[3px]')).toEqual(['rounded', 'rounded-[7px]', 'shadow-lg', 'h-[44px]', '-mt-[3px]']);
    expect(found('bg-[#fff] text-red-500 hover:bg-gray-100/50')).toEqual(['bg-[#fff]', 'text-red-500', 'hover:bg-gray-100/50']);
  });

  it('leaves sentences alone', () => {
    expect(found('The corners are rounded and the text is italic.')).toEqual([]);
  });
});
