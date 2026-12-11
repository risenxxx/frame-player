/**
 * The feed's limited Markdown: `**bold**`, `*italic*`, `[text](https://…)` and
 * paragraphs separated by a blank line. Nothing else is markup, and HTML is
 * text — the result is a tree of spans the component draws with ordinary
 * text nodes, never `{@html}`.
 *
 * A link to a host off the allow-list keeps its text and loses its address.
 */
import { linkAllowed } from './hosts';

export interface Span {
  text: string;
  bold?: boolean;
  italic?: boolean;
  href?: string;
}

export type Paragraph = Span[];

/** A single newline inside a paragraph is a space, as in Markdown. */
export function parseMd(src: string): Paragraph[] {
  return src
    .replace(/\r\n?/g, '\n')
    .split(/\n\s*\n/)
    .map((p) => p.replace(/\s*\n\s*/g, ' ').trim())
    .filter(Boolean)
    .map((p) => merge(inline(p, false, false)));
}

function inline(s: string, bold: boolean, italic: boolean): Span[] {
  const out: Span[] = [];
  let i = 0;
  let plain = '';
  const flush = () => {
    if (plain) out.push(mark({ text: plain }, bold, italic));
    plain = '';
  };
  while (i < s.length) {
    const c = s[i];
    if (c === '\\' && i + 1 < s.length && '*[]()\\'.includes(s[i + 1])) {
      plain += s[i + 1];
      i += 2;
      continue;
    }
    if (s.startsWith('**', i)) {
      const end = s.indexOf('**', i + 2);
      if (end > i + 2) {
        flush();
        out.push(...inline(s.slice(i + 2, end), true, italic));
        i = end + 2;
        continue;
      }
    }
    if (c === '*' && s[i + 1] !== '*') {
      const end = findSingleStar(s, i + 1);
      if (end > i + 1) {
        flush();
        out.push(...inline(s.slice(i + 1, end), bold, true));
        i = end + 1;
        continue;
      }
    }
    if (c === '[') {
      const close = s.indexOf(']', i + 1);
      if (close > i + 1 && s[close + 1] === '(') {
        const end = s.indexOf(')', close + 2);
        if (end > close + 2) {
          flush();
          const href = s.slice(close + 2, end).trim();
          const text = inline(s.slice(i + 1, close), bold, italic);
          const ok = linkAllowed(href);
          for (const span of text) out.push(ok ? { ...span, href } : span);
          i = end + 1;
          continue;
        }
      }
    }
    plain += c;
    i++;
  }
  flush();
  return out;
}

function findSingleStar(s: string, from: number): number {
  for (let j = from; j < s.length; j++) {
    if (s[j] === '\\') {
      j++;
      continue;
    }
    if (s[j] === '*' && s[j + 1] !== '*' && s[j - 1] !== '*') return j;
  }
  return -1;
}

function mark(span: Span, bold: boolean, italic: boolean): Span {
  if (bold) span.bold = true;
  if (italic) span.italic = true;
  return span;
}

/** Adjacent spans that look the same become one — fewer nodes, same text. */
function merge(spans: Span[]): Span[] {
  const out: Span[] = [];
  for (const s of spans) {
    const last = out[out.length - 1];
    if (last && !!last.bold === !!s.bold && !!last.italic === !!s.italic && last.href === s.href) last.text += s.text;
    else out.push({ ...s });
  }
  return out;
}

/** The text a reader sees, for length limits. */
export function plainText(src: string): string {
  return parseMd(src)
    .map((p) => p.map((s) => s.text).join(''))
    .join('\n\n');
}
