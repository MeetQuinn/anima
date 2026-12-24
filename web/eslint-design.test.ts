import { Linter } from 'eslint';
import { describe, expect, it } from 'vitest';
// @ts-expect-error: a lint plugin in plain JavaScript.
import design, { outsideScale } from './eslint-design.js';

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

describe('design/parts', () => {
  const reported = (code: string) =>
    new Linter()
      .verify(code, {
        plugins: { design },
        rules: { 'design/parts': 'error' },
        languageOptions: { parserOptions: { ecmaFeatures: { jsx: true } } },
      })
      .map((message) => message.message);

  it('names the part to use for a control written by hand', () => {
    expect(reported('const a = <button type="button">Save</button>;')).toEqual([expect.stringContaining('`Button`')]);
    expect(reported('import { Menu } from "@base-ui/react/menu";')).toEqual([expect.stringContaining('src/components/ui')]);
  });

  it('passes the parts, and links', () => {
    expect(reported('const a = <><Button>Save</Button><Menu.Item /><a href="/kb">Notes</a></>;')).toEqual([]);
  });
});
