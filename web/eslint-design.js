// Keeps the web app on the scale of `src/index.css` (see DESIGN.md). A class outside it
// builds, but Tailwind's defaults are cleared, so it does nothing or is one more size.

const ROLES = 'type-page, type-title, type-name, type-body, type-ui, type-meta, type-label, type-section, type-code';

/** What a class may not be, and what to write in its place. */
const OUTSIDE = [
  [/^text-(xs|sm|base|lg|\dxl|xl)$|^text-\[(length:)?[\d.]|^leading-/, `a text role: ${ROLES}`],
  [/^tracking-|^font-(sans|serif|mono|\[)|^(uppercase|italic)$/, `a text role: ${ROLES}`],
  [/^font-(thin|extralight|light|bold|extrabold|black)$/, 'font-medium or font-semibold'],
  [/^rounded(-[trblse]{1,2})?(-\[|-(xs|xl|\dxl)$|$)/, 'rounded-sm (tag, code), rounded-md (control), rounded-lg (dialog, menu, picture) or rounded-full'],
  [/^(inset-)?shadow-(\[|(2?xs|sm|md|lg|xl|2xl)$)/, 'shadow-lift (selected), shadow-deep (menu) or the dialog part'],
  [/^[a-z-]+-\[-?[\d.]+px\]$/, "Tailwind's spacing: one step is 4px, and quarter steps work (h-11 is 44px, py-1.75 is 7px)"],
  [
    /^[a-z-]+-(\[(#|rgb|hsl|oklch)|(slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d+)/,
    'a colour of `src/index.css`, by what it is for: text-text-muted, bg-surface-raised, border-border-soft',
  ],
];

/** `md:hover:!h-11` is about `h-11`; a colon inside brackets belongs to the bracket. */
function bare(word) {
  let depth = 0;
  let start = 0;
  for (let i = 0; i < word.length; i += 1) {
    if (word[i] === '[' || word[i] === '(') depth += 1;
    else if (word[i] === ']' || word[i] === ')') depth -= 1;
    else if (word[i] === ':' && depth === 0) start = i + 1;
  }
  return word.slice(start).replace(/^[!-]+|!$/g, '');
}

/** A sentence can say "rounded"; a class list has classes beside it. */
const looksLikeClasses = (text) => /(^|\s)[a-z@[*!-][\w@[\]:!-]*-[\w[(]/.test(text);

export function outsideScale(text) {
  if (!looksLikeClasses(text)) return [];
  return text
    .split(/\s+/)
    .filter(Boolean)
    .flatMap((word) => {
      if (word.startsWith('first-letter:')) return [];
      const found = OUTSIDE.find(([pattern]) => pattern.test(bare(word)));
      return found ? [{ word, use: found[1] }] : [];
    });
}

const scale = {
  meta: {
    type: 'problem',
    docs: { description: 'Classes come from the scale in DESIGN.md.' },
    messages: { outside: '`{{word}}` is outside the scale. Use {{use}}. See web/DESIGN.md.' },
    schema: [],
  },
  create(context) {
    const check = (node, text) => {
      for (const { word, use } of outsideScale(text)) context.report({ node, messageId: 'outside', data: { word, use } });
    };
    return {
      Literal: (node) => typeof node.value === 'string' && check(node, node.value),
      TemplateElement: (node) => check(node, node.value.raw),
    };
  },
};

export default { rules: { scale } };
