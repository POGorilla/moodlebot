import { decodeHTML } from 'entities';

const LINE_BREAKING_TAG = /<\/?(?:p|div|br|li|ul|ol|pre|blockquote|h[1-6]|table|tr|hr)\b[^>]*>/gi;

export function htmlToText(html: string): string {
  const withoutTags = html
    .replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(LINE_BREAKING_TAG, '\n')
    .replace(/<\/?[a-z][^>]*>/gi, '');
  return decodeHTML(withoutTags)
    .replace(/[\u200b\ufeff]/g, '')
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function escapeHtml(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

export function findLinks(html: string): string[] {
  const fromAnchors = [...html.matchAll(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)].map((match) =>
    decodeHTML(match[1] ?? match[2] ?? ''),
  );
  const fromText = htmlToText(html).match(/https?:\/\/[^\s<>"']+/g) ?? [];
  const cleaned = [...fromAnchors, ...fromText].map((link) => link.replace(/[.,;!?)\]]+$/, ''));
  return [...new Set(cleaned)].filter((link) => URL.canParse(link));
}
