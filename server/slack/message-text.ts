import { attachmentsHaveSlackMessagePreviews } from './message-previews.js';

export interface SlackMessageTextInput {
  attachments?: unknown;
  blocks?: unknown;
  text?: string;
}

// A message forwarded without a comment has no text of its own: Slack sends the
// forwarded message as an attachment and leaves `text` empty. Ingestion treats a
// message with no text and no file as empty, so without a stand-in body the forward
// is dropped before its preview is ever read.
export const SLACK_FORWARDED_MESSAGE_TEXT = '[forwarded message]';

// Slack's top-level text is an accessibility/notification fallback. For rich
// messages it can be shorter than the body Slack renders from blocks, so
// preserve every renderable block and degrade unsupported nodes locally.
// Alert tools and other apps put some or all of a message in cards (legacy
// attachments), which Slack shows below that body.
export function slackVisibleMessageText(input: SlackMessageTextInput): string | undefined {
  const body = slackMessageTextFromBlocks(input.blocks) ?? input.text;
  const cards = renderCards(input.attachments);
  // `text` may already be this function's result, or repeat the card.
  if (!cards || body?.includes(cards)) return body;
  return body?.trim() ? `${body}\n\n${cards}` : cards;
}

/** The visible text without the cards. Slack previews the links in this part only. */
export function slackTextWithoutCards(input: SlackMessageTextInput): string | undefined {
  const cards = renderCards(input.attachments);
  const text = slackVisibleMessageText(input);
  return cards ? text?.replace(cards, () => '') : text;
}

// Slack also attaches its own previews of links and shared messages. They carry
// the address they came from; a card an app wrote does not.
function slackCards(attachments: unknown): Record<string, unknown>[] {
  if (!Array.isArray(attachments)) return [];
  return attachments.map(record).filter((attachment) => attachment !== undefined).filter((attachment) =>
    !['from_url', 'original_url', 'app_unfurl_url'].some((key) => stringField(attachment, key))
    && attachment['is_msg_unfurl'] !== true
    && attachment['type'] !== 'message_mention');
}

function renderCards(attachments: unknown): string {
  return slackCards(attachments).map(renderCard).filter(Boolean).join('\n\n');
}

function renderCard(card: Record<string, unknown>): string {
  const blocks = slackMessageTextFromBlocks(card['blocks']);
  if (blocks) return blocks;
  const title = stringField(card, 'title');
  const titleLink = stringField(card, 'title_link');
  const fields = Array.isArray(card['fields']) ? card['fields'].map(record) : [];
  const parts = [
    stringField(card, 'pretext'),
    stringField(card, 'author_name'),
    title && titleLink ? `<${titleLink}|${title}>` : title,
    stringField(card, 'text'),
    ...fields.map((field) => field && [stringField(field, 'title'), stringField(field, 'value')].filter(Boolean).join(': ')),
    stringField(card, 'footer'),
  ].filter((part) => part?.trim());
  return parts.length > 0 ? parts.join('\n') : stringField(card, 'fallback') ?? '';
}

/**
 * Apply blocks/cards→visible text before routing/decide so mention detection and
 * the final inbox item share one canonical representation. A message whose only
 * content is a forwarded Slack message gets SLACK_FORWARDED_MESSAGE_TEXT as its
 * body; the forwarded content itself stays in the attachment and reaches the
 * agent as a message preview. No Slack API fetch.
 */
export function withCanonicalSlackVisibleText<T extends SlackMessageTextInput>(input: T): T {
  const rendered = slackVisibleMessageText(input);
  const visible = !rendered?.trim() && attachmentsHaveSlackMessagePreviews(input.attachments)
    ? SLACK_FORWARDED_MESSAGE_TEXT
    : rendered;
  if (visible === undefined || visible === input.text) return input;
  return { ...input, text: visible };
}

/**
 * True when the event **addresses** `userId` as a Slack mention entity.
 *
 * 1. Scan blocks per protocol: `rich_text` → `user` entities; mrkdwn sources →
 *    `<@U…>` tokens outside code (`markdown` blocks + nested `{ type: "mrkdwn" }`).
 * 2. If blocks produced any visible structured text and no structured mention was
 *    found, return false — never regex the canonical rendering (covers plain_text
 *    section/header, rich_text literals, image alt, future structured types).
 * 3. Scan top-level fallback only when blocks supplied no renderable body
 *    (e.g. actions/controls-only).
 * 4. An app's card counts too, by the same rules: alert tools put the mention there.
 */
export function slackEventMentionsUserId(
  input: SlackMessageTextInput,
  userId: string | undefined,
): boolean {
  if (!userId) return false;
  const inCard = slackCards(input.attachments)
    .some((card) => slackEventMentionsUserId({ blocks: card['blocks'], text: renderCard(card) }, userId));
  if (inCard) return true;
  if (Array.isArray(input.blocks) && input.blocks.length > 0) {
    if (blocksContainUserEntity(input.blocks, userId)) return true;
    if (mrkdwnProtocolMentionsUserOutsideCode(input.blocks, userId)) return true;
    // Visible structured body is authoritative for address; do not re-regex it.
    if (slackMessageTextFromBlocks(input.blocks) !== undefined) return false;
  }
  return slackMrkdwnMentionsUserIdOutsideCode(input.text, userId);
}

function slackMrkdwnMentionsUserIdOutsideCode(
  text: string | undefined,
  userId: string,
): boolean {
  if (!text) return false;
  return mentionTokenPattern(userId).test(stripSlackCodeRegions(text));
}

/**
 * Scan textual mrkdwn sources only: `markdown` blocks and nested `{ type: "mrkdwn" }`
 * objects. Never treat rich_text text nodes as mrkdwn.
 */
function mrkdwnProtocolMentionsUserOutsideCode(blocks: unknown[], userId: string): boolean {
  const walk = (value: unknown, insideRichText: boolean): boolean => {
    if (Array.isArray(value)) {
      return value.some((item) => walk(item, insideRichText));
    }
    const node = record(value);
    if (!node) return false;
    if (node['type'] === 'rich_text') {
      return walk(node['elements'], true);
    }
    if (!insideRichText) {
      if (node['type'] === 'markdown') {
        if (slackMrkdwnMentionsUserIdOutsideCode(stringField(node, 'text'), userId)) return true;
      }
      if (node['type'] === 'mrkdwn') {
        if (slackMrkdwnMentionsUserIdOutsideCode(stringField(node, 'text'), userId)) return true;
      }
    }
    // Nested containers (section.text, context.elements, fields, accessory…).
    if (walk(node['text'], insideRichText)) return true;
    if (walk(node['elements'], insideRichText)) return true;
    if (walk(node['fields'], insideRichText)) return true;
    if (walk(node['accessory'], insideRichText)) return true;
    if (walk(node['rows'], insideRichText)) return true;
    return false;
  };
  return walk(blocks, false);
}

/** Structured rich_text `user` elements only — never text/code content. */
function blocksContainUserEntity(blocks: unknown[], userId: string): boolean {
  const wanted = userId.toUpperCase();
  const walk = (value: unknown): boolean => {
    if (Array.isArray(value)) return value.some(walk);
    const node = record(value);
    if (!node) return false;
    if (node['type'] === 'user') {
      const id = stringField(node, 'user_id');
      return Boolean(id && id.toUpperCase() === wanted);
    }
    // Containers only — do not treat `text` fields as mention entities.
    if (walk(node['elements'])) return true;
    if (walk(node['rows'])) return true;
    if (walk(node['fields'])) return true;
    if (walk(node['accessory'])) return true;
    return false;
  };
  return walk(blocks);
}

/** Remove fenced and inline code so literal `<@U…>` inside code cannot false-wake. */
function stripSlackCodeRegions(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`]*`/g, ' ');
}

function mentionTokenPattern(userId: string): RegExp {
  const escaped = userId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`<@${escaped}(?:\\|[^>]*)?>`, 'i');
}

export function slackMessageTextFromBlocks(blocks: unknown): string | undefined {
  if (!Array.isArray(blocks) || blocks.length === 0) return undefined;
  const rendered: string[] = [];
  for (const block of blocks) {
    const text = renderBlock(block);
    if (text.length > 0) rendered.push(text);
  }
  return rendered.length > 0 ? rendered.join('\n\n') : undefined;
}

function renderBlock(value: unknown): string {
  const block = record(value);
  if (!block) return unsupported('block', value);
  switch (block['type']) {
    case 'actions':
      return '';
    case 'divider':
      return '---';
    case 'header':
      return readableNodeText(block) ?? unsupported('block', block);
    case 'markdown':
      return stringField(block, 'text') ?? unsupported('block', block);
    case 'rich_text':
      return renderRichTextElements(block['elements']);
    case 'table':
      return renderTable(block['rows']);
    default:
      return readableNodeText(block) ?? unsupported('block', block);
  }
}

function renderRichTextElements(value: unknown): string {
  if (!Array.isArray(value)) return unsupported('rich text element', value);
  let output = '';
  let previousWasBlock = false;
  for (const element of value) {
    const text = renderRichTextElement(element);
    const currentWasBlock = record(element)?.['type'] !== 'rich_text_section';
    if (
      output.length > 0
      && !output.endsWith('\n')
      && !text.startsWith('\n')
      && (previousWasBlock || currentWasBlock)
    ) {
      output += '\n';
    }
    output += text;
    previousWasBlock = currentWasBlock;
  }
  return output;
}

function renderRichTextElement(value: unknown): string {
  const element = record(value);
  if (!element) return unsupported('rich text element', value);
  switch (element['type']) {
    case 'rich_text_section':
      return renderInlineElements(element['elements']);
    case 'rich_text_list':
      return renderList(element);
    case 'rich_text_preformatted': {
      const text = renderInlineElements(element['elements']);
      return `\`\`\`\n${text}\n\`\`\``;
    }
    case 'rich_text_quote': {
      const text = renderInlineElements(element['elements']);
      return text.split('\n').map((line) => `> ${line}`).join('\n');
    }
    default:
      return readableNodeText(element) ?? unsupported('rich text element', element);
  }
}

function renderInlineElements(value: unknown): string {
  if (!Array.isArray(value)) return unsupported('inline element', value);
  const parts: string[] = [];
  for (const element of value) {
    parts.push(renderInlineElement(element));
  }
  return parts.join('');
}

function renderInlineElement(value: unknown): string {
  const element = record(value);
  if (!element) return unsupported('inline element', value);
  const type = element['type'];
  let text: string | undefined;
  switch (type) {
    case 'text':
      text = stringField(element, 'text');
      break;
    case 'user': {
      const userId = stringField(element, 'user_id');
      text = userId ? `<@${userId}>` : undefined;
      break;
    }
    case 'channel': {
      const channelId = stringField(element, 'channel_id');
      text = channelId ? `<#${channelId}>` : undefined;
      break;
    }
    case 'link': {
      const url = stringField(element, 'url');
      const label = stringField(element, 'text');
      if (url) text = label && label !== url ? `<${url}|${label}>` : `<${url}>`;
      break;
    }
    case 'emoji': {
      const name = stringField(element, 'name');
      text = name ? `:${name}:` : undefined;
      break;
    }
    case 'broadcast': {
      const range = stringField(element, 'range');
      text = range ? `<!${range}>` : undefined;
      break;
    }
    case 'usergroup': {
      const usergroupId = stringField(element, 'usergroup_id');
      text = usergroupId ? `<!subteam^${usergroupId}>` : undefined;
      break;
    }
    case 'date':
      text = stringField(element, 'fallback');
      break;
    case 'color':
      text = stringField(element, 'value');
      break;
    default:
      text = readableNodeText(element);
      break;
  }
  const rendered = text ?? readableNodeText(element) ?? unsupported('inline element', element);
  return applyStyle(rendered, element['style']);
}

function renderList(element: Record<string, unknown>): string {
  const entries = element['elements'];
  if (!Array.isArray(entries)) return unsupported('rich text element', element);
  const ordered = element['style'] === 'ordered';
  const indent = typeof element['indent'] === 'number' && Number.isFinite(element['indent'])
    ? Math.max(0, Math.floor(element['indent']))
    : 0;
  // Slack splits one numbered list around nested points and paragraphs; `offset`
  // is how many numbers came before this part, or the typed start minus one.
  const offset = typeof element['offset'] === 'number' && Number.isInteger(element['offset'])
    ? element['offset']
    : 0;
  const prefixIndent = '  '.repeat(indent);
  const lines: string[] = [];
  for (let index = 0; index < entries.length; index += 1) {
    const entry = renderRichTextElement(entries[index]);
    const marker = ordered ? `${offset + index + 1}. ` : '- ';
    const continuationIndent = `${prefixIndent}${' '.repeat(marker.length)}`;
    const [first = '', ...rest] = entry.split('\n');
    lines.push(`${prefixIndent}${marker}${first}`);
    lines.push(...rest.map((line) => `${continuationIndent}${line}`));
  }
  return lines.join('\n');
}

function renderTable(value: unknown): string {
  if (!Array.isArray(value) || value.length === 0) return unsupported('block', { type: 'table' });
  const rows: string[][] = [];
  for (const rawRow of value) {
    if (!Array.isArray(rawRow) || rawRow.length === 0) {
      rows.push([unsupported('table row', rawRow)]);
      continue;
    }
    const row: string[] = [];
    for (const cell of rawRow) {
      const rendered = renderBlock(cell);
      row.push(rendered.replace(/\|/g, '\\|').replace(/\n/g, '<br>'));
    }
    rows.push(row);
  }
  const width = Math.max(...rows.map((row) => row.length));
  const normalized = rows.map((row) => [...row, ...Array<string>(width - row.length).fill('')]);
  const lines = normalized.map((row) => `| ${row.join(' | ')} |`);
  lines.splice(1, 0, `| ${Array<string>(width).fill('---').join(' | ')} |`);
  return lines.join('\n');
}

function readableNodeText(value: Record<string, unknown>): string | undefined {
  const directText = stringField(value, 'text');
  if (directText) return directText;
  const nestedText = record(value['text']);
  const nestedTextValue = nestedText && stringField(nestedText, 'text');
  if (nestedTextValue) return nestedTextValue;
  const altText = stringField(value, 'alt_text');
  if (altText) return altText;
  const url = stringField(value, 'url') ?? stringField(value, 'image_url');
  return url || undefined;
}

function unsupported(scope: string, value: unknown): string {
  const type = record(value)?.['type'];
  return `[unsupported ${scope}: ${typeof type === 'string' && type.length > 0 ? type : 'unknown'}]`;
}

function applyStyle(text: string, value: unknown): string {
  const style = record(value);
  if (!style) return text;
  let rendered = text;
  if (style['code'] === true) rendered = `\`${rendered}\``;
  if (style['bold'] === true) rendered = `**${rendered}**`;
  if (style['italic'] === true) rendered = `*${rendered}*`;
  if (style['strike'] === true) rendered = `~~${rendered}~~`;
  return rendered;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function stringField(value: Record<string, unknown>, key: string): string | undefined {
  return typeof value[key] === 'string' ? value[key] : undefined;
}
