/**
 * The issue report's text, from parts already gathered — pure, so what may
 * appear in it can be tested without a player. Gathering is
 * `report.svelte.ts`'s; taking things *out* of the finished text is
 * `redact.ts`'s, and it runs over everything this produces.
 *
 * English on purpose, like the cast device check: it is read by whoever fixes
 * the bug, and an issue is searched in one language.
 */

export interface ReportParts {
  generatedAt: Date;
  summary: Array<[string, string]>;
  playback: Array<[string, string]>;
  casting: Array<[string, string]> | null;
  /// Watching together, while in a room or trying to get back to one.
  room?: Array<[string, string]> | null;
  settings: string[];
  frontend: { lines: string[]; dropped: number };
  /// Null where the host collects none.
  native: { lines: string[]; dropped: number; capture: string } | null;
  mpv: { source: string; tail: string; total: number; shown: number } | null;
  mpvNote: string | null;
  /// Skathi's `[skathi compat]` warnings, out of the interface log (`splitCompat`).
  compat: CompatLine[];
}

export interface CompatLine {
  text: string;
  count: number;
}

/// `HH:MM:SS.mmm [level] [skathi compat] …`, as `console-log.ts` records a line: only the prefix is
/// matched, so a line that merely quotes the words stays in the log.
const COMPAT = /^\S+ (\[[a-z]+\] \[skathi compat\].*)$/s;

/**
 * Skathi's compatibility warnings (a CSS property or an API it does not have) say the same thing
 * every time the page does the same thing, and would bury the lines around them. They leave the
 * interface log and are listed once each, in the order first seen, with how often.
 */
export function splitCompat(lines: string[]): { lines: string[]; compat: CompatLine[] } {
  const rest: string[] = [];
  const seen = new Map<string, CompatLine>();
  for (const line of lines) {
    const m = COMPAT.exec(line);
    if (!m) {
      rest.push(line);
      continue;
    }
    const known = seen.get(m[1]);
    if (known) known.count++;
    else seen.set(m[1], { text: m[1], count: 1 });
  }
  return { lines: rest, compat: [...seen.values()] };
}

/**
 * Settings, with only the values that cannot identify anyone.
 *
 * A setting is printed when its value is a flag, a number or a short word —
 * `encryption=prefer`, `fitToVideo=true` — and as `set`/`empty` otherwise, or
 * when its key says it is an address, a path, a credential or a name. That is
 * the shape of a choice rather than of a person: a proxy URL, a torrent
 * folder, a relay address and an indexer key all fail it twice over.
 */
const SENSITIVE_KEY = /key|token|secret|pass|proxy|url|dir|path|root|host|name|relay|indexer|tmdb|cdn|addr|device|offset/i;
const PLAIN_WORD = /^[\w.+-]{1,24}$/;

export function describeValue(key: string, value: unknown, depth = 0): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'boolean' || typeof value === 'number') {
    return SENSITIVE_KEY.test(key) && typeof value !== 'boolean' ? 'set' : String(value);
  }
  if (typeof value === 'string') {
    if (value === '') return 'empty';
    return !SENSITIVE_KEY.test(key) && PLAIN_WORD.test(value) ? value : 'set';
  }
  if (Array.isArray(value)) return `[${value.length}]`;
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>);
    if (depth > 0 || SENSITIVE_KEY.test(key)) return `{${entries.length}}`;
    return `{${entries.map(([k, v]) => `${k}=${describeValue(k, v, depth + 1)}`).join(' ')}}`;
  }
  return 'set';
}

/// One line per store: `name: field=value field=value`. A store that is not
/// JSON is one value under its own name.
export function settingsLines(stores: Array<[string, string | null]>): string[] {
  const out: string[] = [];
  for (const [name, raw] of stores) {
    if (raw === null) continue;
    let parsed: unknown = raw;
    try {
      parsed = JSON.parse(raw);
    } catch {
      // A bare string — `frameplayer.locale` is one.
    }
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const entries = Object.entries(parsed as Record<string, unknown>);
      out.push(`${name}: ${entries.map(([k, v]) => `${k}=${describeValue(k, v)}`).join(' ') || '(empty)'}`);
    } else {
      out.push(`${name}: ${describeValue(name, parsed)}`);
    }
  }
  return out;
}

function table(rows: Array<[string, string]>): string[] {
  const width = Math.max(0, ...rows.map(([k]) => k.length));
  return rows.map(([k, v]) => `${`${k}:`.padEnd(width + 2)}${v}`);
}

export function kib(bytes: number): string {
  return bytes >= 1 << 20 ? `${(bytes / (1 << 20)).toFixed(1)} MiB` : `${Math.round(bytes / 1024)} KiB`;
}

export function utc(date: Date): string {
  return `${date.toISOString().slice(0, 19).replace('T', ' ')} UTC`;
}

export function assemble(p: ReportParts): string {
  const out: string[] = [
    'Frame Player issue report',
    `Generated ${utc(p.generatedAt)}. Paths, file names, links, addresses, device names and identifiers are replaced`,
    '(<path>.mkv, lan-1, uuid-1, <device>, …) before this text is shown; it is shared only as shown.',
    '',
    '## Summary',
    ...table(p.summary),
    '',
    '## Playback',
    ...table(p.playback),
  ];
  if (p.casting) out.push('', '## Casting', ...table(p.casting));
  if (p.room) out.push('', '## Watching together', ...table(p.room));
  out.push('', '## Settings', ...(p.settings.length ? p.settings : ['(defaults)']));

  const dropped = (n: number) => (n ? `, ${n} older dropped` : '');
  out.push(
    '',
    `## Interface log (${p.frontend.lines.length} lines${dropped(p.frontend.dropped)})`,
    ...p.frontend.lines,
  );
  if (p.native) {
    out.push(
      '',
      `## Native log (${p.native.lines.length} lines${dropped(p.native.dropped)}; ${p.native.capture})`,
      ...p.native.lines,
    );
  } else {
    out.push('', '## Native log', '(this version does not collect it)');
  }
  if (p.mpv) {
    const part = p.mpv.shown < p.mpv.total ? `last ${kib(p.mpv.shown)} of ${kib(p.mpv.total)}` : kib(p.mpv.total);
    out.push('', `## mpv log (${part}, ${p.mpv.source})`, p.mpv.tail.trimEnd());
  } else {
    out.push('', '## mpv log', p.mpvNote ?? '(none)');
  }
  if (p.compat.length) {
    out.push(
      '',
      `## Skathi compatibility warnings (${p.compat.length} distinct)`,
      ...p.compat.map((c) => (c.count > 1 ? `${c.text} (×${c.count})` : c.text)),
    );
  }
  return out.join('\n');
}

/// What was taken out, in one line at the very end — appended after the
/// redaction, which it describes.
export function redactedLine(counts: Record<string, number>): string {
  const parts = Object.entries(counts)
    .sort((a, b) => b[1] - a[1])
    .map(([kind, n]) => `${kind} ×${n}`);
  return `\n## Replaced\n${parts.length ? parts.join(', ') : 'nothing'}\n`;
}

export type FeedbackKind = 'problem' | 'request';

/**
 * What "Send" posts to the intake (`feedback.rs` packs it, `site/feedback/`
 * checks it): the viewer's words, the email if they gave one, and for a
 * problem the report exactly as the dialog shows it. A request carries no
 * report — it is about the player, not about this machine. The version and
 * the system go in the shapes the intake accepts, so a build named oddly is
 * not refused for its name.
 */
export function feedbackBody(p: {
  kind: FeedbackKind;
  message: string;
  email: string;
  report: string | null;
  version: string;
  os: string;
}): string {
  const plain = (s: string, allowed: RegExp, max: number) => {
    const v = s.replace(allowed, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
    return v || 'unknown';
  };
  const email = p.email.trim();
  return JSON.stringify({
    kind: p.kind,
    message: p.message.trim(),
    email: email || null,
    report: p.kind === 'problem' ? p.report : null,
    version: plain(p.version, /[^0-9A-Za-z.+-]/g, 64).replace(/ /g, '-'),
    os: plain(p.os, /[^0-9A-Za-z .,()_+-]/g, 120),
  });
}

/// Lines per element of the report's box. Skathi drew the box's text as one run on every frame of
/// a scroll of the dialog: with a quarter of a megabyte in it, frames went from 8 to 21 ms (p50),
/// 42 at p95 (beta.85, measured with `ylog`). In blocks, a block outside the box is not drawn.
export const REPORT_BLOCK_LINES = 40;

/// The report's text as blocks of whole lines, joined again by a line break between each two:
/// `blocks.join('\n') === text`, so what is shown is still exactly what is sent.
export function textBlocks(text: string, lines = REPORT_BLOCK_LINES): string[] {
  const all = text.split('\n');
  const out: string[] = [];
  for (let i = 0; i < all.length; i += lines) out.push(all.slice(i, i + lines).join('\n'));
  return out;
}
