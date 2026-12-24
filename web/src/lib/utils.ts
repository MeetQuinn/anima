import { clsx, type ClassValue } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

const twMerge = extendTailwindMerge<'type-role'>({
  extend: {
    classGroups: {
      // The text roles of `index.css`: the last one wins, like any other class.
      'type-role': [
        {
          type: ['figure', 'page', 'title', 'name', 'body', 'ui', 'meta', 'label', 'section', 'code', 'code-inline', 'field', 'field-code'],
        },
      ],
      shadow: [{ shadow: ['lift', 'deep', 'dialog'] }],
    },
  },
});

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
