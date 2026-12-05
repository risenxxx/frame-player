/**
 * THIRD-PARTY-NOTICES.md taken apart for the licenses dialog: what is shipped,
 * one entry each, with the license's text under it. Pure.
 *
 * Nothing of the file is lost by the taking apart: a component has its own
 * section's text, a crate or a package the texts of the licenses its row names,
 * and every chapter of the file is an entry too, whole.
 */

export interface Notice {
  /// Unique in the list: a crate may ship in two versions.
  id: string;
  name: string;
  /// The license as the file names it; empty for a chapter.
  license: string;
  version: string;
  kind: 'component' | 'package' | 'chapter';
  text: string;
}

interface Section {
  level: number;
  title: string;
  /// Everything up to the next heading of the same level or a higher one, its
  /// own heading left out.
  text: string;
}

/// Headings outside the fenced blocks: a license's text may start a line with `#`.
function sections(lines: readonly string[]): Section[] {
  const at: { line: number; level: number; title: string }[] = [];
  let fenced = false;
  lines.forEach((line, i) => {
    if (line.startsWith('```')) fenced = !fenced;
    const m = fenced ? null : /^(#{1,4}) (.+)$/.exec(line);
    if (m) at.push({ line: i, level: m[1].length, title: m[2].trim() });
  });
  return at.map((h, k) => {
    let end = lines.length;
    for (let n = k + 1; n < at.length; n++) {
      if (at[n].level <= h.level) {
        end = at[n].line;
        break;
      }
    }
    return { level: h.level, title: h.title, text: clean(lines.slice(h.line + 1, end)) };
  });
}

/// The fences and the rules between chapters are the file's, not the text's.
function clean(lines: readonly string[]): string {
  return lines
    .filter((l) => !l.startsWith('```') && l.trim() !== '---')
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/// The rows of a table of three columns: a component, a version or a license, and the rest.
function rows(text: string): string[][] {
  return text
    .split('\n')
    .filter((l) => l.startsWith('|') && !/^\|[-|\s]+\|$/.test(l))
    .map((l) => l.split('|').slice(1, -1).map((c) => c.trim()))
    .slice(1);
}

/// The chapters that are not entries of their own: a table of contents, and the
/// one whose parts are.
const TAKEN = new Set(['Contents', 'License texts']);

export function parseNotices(markdown: string): Notice[] {
  const lines = markdown.split(/\r?\n/);
  const all = sections(lines);
  const of = (title: string) => all.find((s) => s.level === 2 && s.title === title);
  const texts = new Map(all.filter((s) => s.level === 3).map((s) => [s.title, s.text]));
  const licenses = all.filter((s) => s.level === 4);
  const out: Notice[] = [];

  for (const [name, license] of rows(of('Native components')?.text ?? '')) {
    const bare = name.replace(/ \([^()]*\)$/, '');
    const text = texts.get(name) ?? texts.get(bare) ?? '';
    out.push({ id: `c:${name}`, name, license, version: '', kind: 'component', text });
  }
  for (const chapter of ['JavaScript packages', 'Rust crates']) {
    for (const [name, version, license] of rows(of(chapter)?.text ?? '')) {
      const ids = new Set(license.split(/[\s(),/]+/));
      const text = licenses
        .filter((l) => ids.has(l.title))
        .map((l) => `${l.title}\n\n${l.text}`)
        .join('\n\n');
      out.push({ id: `p:${name}@${version}`, name, license, version, kind: 'package', text });
    }
  }

  const first = all[0];
  const contents = lines.findIndex((l) => l === '## Contents');
  if (first && contents > 0) {
    out.push(chapter(first.title, clean(lines.slice(1, contents))));
  }
  for (const s of all) {
    if (s.level === 2 && !TAKEN.has(s.title)) out.push(chapter(s.title, s.text));
  }
  const rest = texts.get('Rust and JavaScript dependencies');
  if (rest) out.push(chapter('Rust and JavaScript dependencies', rest));
  return out;
}

function chapter(name: string, text: string): Notice {
  return { id: `t:${name}`, name, license: '', version: '', kind: 'chapter', text };
}

/// What the list shows: everything but the packages until something is typed,
/// since there are hundreds of those, and then what answers, the names that
/// begin with it first.
export function findNotices(all: readonly Notice[], query: string, limit: number): Notice[] {
  const q = query.trim().toLowerCase();
  if (!q) return all.filter((n) => n.kind !== 'package' || n.name === 'svelte' || n.name.startsWith('@'));
  const hits = all.filter((n) => n.name.toLowerCase().includes(q) || n.license.toLowerCase().includes(q));
  const rank = (n: Notice) => (n.name.toLowerCase().startsWith(q) ? 0 : n.name.toLowerCase().includes(q) ? 1 : 2);
  return hits
    .map((n, i) => ({ n, i }))
    .sort((a, b) => rank(a.n) - rank(b.n) || a.i - b.i)
    .slice(0, limit)
    .map((x) => x.n);
}
