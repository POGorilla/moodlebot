import { marked, type Token, type Tokens } from 'marked';
import { BOT_PREFIX } from './commands.ts';
import { escapeHtml } from './text.ts';

/** Moodle compares PHP's strlen() with 4096, so the limit is in UTF-8 bytes. */
export const MOODLE_MESSAGE_BYTES = 4096;
const LABEL_BYTES = 64;

const encoder = new TextEncoder();
export const byteLength = (text: string) => encoder.encode(text).length;

function safeLink(href: string): string | null {
  if (!URL.canParse(href)) return null;
  return ['http:', 'https:', 'mailto:'].includes(new URL(href).protocol) ? href : null;
}

function renderInline(tokens: Token[]): string {
  return tokens
    .map((token) => {
      switch (token.type) {
        case 'strong':
          return `<strong>${renderInline(token.tokens ?? [])}</strong>`;
        case 'em':
          return `<em>${renderInline(token.tokens ?? [])}</em>`;
        case 'del':
          return `<del>${renderInline(token.tokens ?? [])}</del>`;
        case 'codespan':
          return `<code>${escapeHtml(token.text)}</code>`;
        case 'br':
          return '<br>';
        case 'link': {
          const href = safeLink(token.href);
          const label = renderInline(token.tokens ?? []);
          return href ? `<a href="${escapeHtml(href)}">${label}</a>` : label;
        }
        case 'image': {
          const href = safeLink(token.href);
          return href ? `<a href="${escapeHtml(href)}">${escapeHtml(token.text || href)}</a>` : escapeHtml(token.text);
        }
        case 'escape':
          return escapeHtml(token.text);
        case 'text':
          return token.tokens ? renderInline(token.tokens) : escapeHtml(token.text).replaceAll('\n', '<br>');
        default:
          return escapeHtml(token.raw);
      }
    })
    .join('');
}

const renderCode = (code: string) => `<pre><code>${escapeHtml(code)}</code></pre>`;

/** The chat column is too narrow for HTML tables, so columns are aligned with spaces instead. */
function renderTable(table: Tokens.Table): string {
  const rows = [table.header, ...table.rows].map((row) => row.map((cell) => cell.text));
  const widths = table.header.map((_, column) => Math.max(...rows.map((row) => (row[column] ?? '').length)));
  const lines = rows.map((row) => row.map((cell, column) => cell.padEnd(widths[column] ?? 0)).join('  ').trimEnd());
  lines.splice(1, 0, widths.map((width) => '-'.repeat(width)).join('  '));
  return lines.join('\n');
}

function renderListItem(item: Tokens.ListItem): string {
  const content = item.tokens
    .map((token) => (token.type === 'text' || token.type === 'paragraph' ? renderInline(token.tokens ?? [token]) : renderBlocks([token], Infinity).join('')))
    .join('');
  const box = item.task ? (item.checked ? '[x] ' : '[ ] ') : '';
  return `<li>${box}${content}</li>`;
}

function packLines(lines: string[], wrap: (chunk: string) => string, maxBytes: number): string[] {
  const chunks: string[] = [];
  let current: string | null = null;
  for (const line of lines.flatMap((entry) => cutLongText(entry, maxBytes, wrap))) {
    const extended: string = current === null ? line : `${current}\n${line}`;
    if (current !== null && byteLength(wrap(extended)) > maxBytes) {
      chunks.push(wrap(current));
      current = line;
    } else {
      current = extended;
    }
  }
  if (current !== null) chunks.push(wrap(current));
  return chunks;
}

/** Cuts at the last space that fits, or between characters when there is none. */
function cutLongText(text: string, maxBytes: number, wrap: (chunk: string) => string): string[] {
  const pieces: string[] = [];
  let rest = text;
  while (byteLength(wrap(rest)) > maxBytes) {
    let low = 1;
    let high = rest.length;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (byteLength(wrap(rest.slice(0, middle))) <= maxBytes) low = middle;
      else high = middle - 1;
    }
    const space = rest.lastIndexOf(' ', low);
    let cut = space > low / 2 ? space + 1 : low;
    const splitsSurrogatePair = /[\ud800-\udbff]/.test(rest[cut - 1] ?? '');
    if (splitsSurrogatePair && cut > 1) cut -= 1;
    pieces.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  pieces.push(rest);
  return pieces;
}

function renderBlocks(tokens: Token[], maxBytes: number): string[] {
  return tokens.flatMap((token): string[] => {
    switch (token.type) {
      case 'space':
      case 'def':
        return [];
      case 'code':
        return packLines(token.text.split('\n'), renderCode, maxBytes);
      case 'table':
        return packLines(renderTable(token as Tokens.Table).split('\n'), renderCode, maxBytes);
      case 'heading':
        return fitText(`<p><strong>${renderInline(token.tokens ?? [])}</strong></p>`, token.raw, maxBytes);
      case 'hr':
        return ['<hr>'];
      case 'blockquote':
        return renderBlocks(token.tokens ?? [], maxBytes - 32).map((block) => `<blockquote>${block}</blockquote>`);
      case 'list': {
        const list = token as Tokens.List;
        const first = Number(list.start) || 1;
        const items = list.items.map((item) => renderListItem(item));
        const wrapFrom = (start: number, content: string) =>
          list.ordered ? `<ol start="${start}">${content}</ol>` : `<ul>${content}</ul>`;
        const chunks: string[] = [];
        let content = '';
        let start = first;
        for (const [index, item] of items.entries()) {
          if (byteLength(wrapFrom(start, item)) > maxBytes) {
            if (content) chunks.push(wrapFrom(start, content));
            chunks.push(...fitText(wrapFrom(start, item), list.items[index]!.raw, maxBytes));
            content = '';
            start = first + index + 1;
          } else if (byteLength(wrapFrom(start, content + item)) > maxBytes) {
            chunks.push(wrapFrom(start, content));
            content = item;
            start = first + index;
          } else {
            content += item;
          }
        }
        if (content) chunks.push(wrapFrom(start, content));
        return chunks;
      }
      case 'paragraph':
        return fitText(`<p>${renderInline(token.tokens ?? [])}</p>`, token.raw, maxBytes);
      case 'text':
        return fitText(`<p>${renderInline([token])}</p>`, token.raw, maxBytes);
      default:
        return fitText(`<p>${escapeHtml(token.raw)}</p>`, token.raw, maxBytes);
    }
  });
}

/** A single block over the limit loses its inline formatting, since cutting through tags would break it. */
function fitText(html: string, source: string, maxBytes: number): string[] {
  if (byteLength(html) <= maxBytes) return [html];
  return packLines(source.trim().split('\n'), (chunk) => `<p>${escapeHtml(chunk).replaceAll('\n', '<br>')}</p>`, maxBytes);
}

function addPrefix(html: string, label: string): string {
  const prefix = label ? `${BOT_PREFIX} (${label})` : BOT_PREFIX;
  return html.startsWith('<p>') ? `<p>${prefix} ${html.slice('<p>'.length)}` : `<p>${prefix}</p>${html}`;
}

/** Safe to insert into a page: every piece of text is escaped and only web and mail links remain. */
export const renderForScreen = (markdown: string) => renderBlocks(marked.lexer(markdown), Infinity).join('');

export function renderReply(markdown: string, maxBytes = MOODLE_MESSAGE_BYTES): string[] {
  const room = maxBytes - LABEL_BYTES;
  const messages: string[] = [];
  for (const block of renderBlocks(marked.lexer(markdown), room)) {
    const last = messages.at(-1);
    if (last !== undefined && byteLength(last + block) <= room) messages[messages.length - 1] = last + block;
    else messages.push(block);
  }
  if (messages.length === 0) messages.push('<p>(empty answer)</p>');
  return messages.map((html, index) => addPrefix(html, messages.length > 1 ? `${index + 1}/${messages.length}` : ''));
}
