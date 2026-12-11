/**
 * An announcement entry as the player draws it, read out of the verified feed.
 *
 * The Rust side has already checked the signature and decided the entry is for
 * this player (`announce.rs`); this is the shape of what it carries. Reading is
 * lenient where the contract says to be — an unknown block or field is
 * skipped, a block whose media is off the allow-list is skipped — and strict
 * where a surface would otherwise be drawn half: no label, no short line, no
 * surface at all means no entry.
 *
 * `scripts/announce/check.ts` runs the same reader with a `problems` list and
 * refuses a draft that produced any, so what a player tolerates is never what
 * a publish was allowed to contain. See shared/announce/README.md.
 */
import LIMITS from '../../../../../shared/announce/limits.json';
import { linkAllowed, resolveMedia, youtubeId } from './hosts';
import { plainText } from './md';

export const LANGS = ['en', 'ru', 'zh'] as const;
export type Lang = (typeof LANGS)[number];
export type Localised<T = string> = { en: T } & Partial<Record<Lang, T>>;
export type Emphasis = 'accent' | 'quiet';

export interface Auto {
  as: 'notification' | 'post';
  when: 'launch' | 'after-update' | 'start-screen';
  /** Seconds after the moment `when` names. */
  delay: number;
  /** Seconds; 0 = never. */
  autoClose: number;
  times: number;
}

export type Source =
  | { type: 'youtube'; id: string }
  | { type: 'file'; src: string; subtitles: Partial<Record<Lang, string>> };

export type Block =
  | { type: 'text'; md: Localised }
  | { type: 'list'; items: Localised<string[]> }
  | { type: 'image'; src: string; sha256: string; alt: Localised; width?: number; height?: number }
  | { type: 'video'; poster: string; posterSha256: string; sources: Source[] };

export type Action =
  | { kind: 'open'; label: Localised; url: Localised }
  | { kind: 'dismiss'; label?: Localised };

export interface Entry {
  id: string;
  priority: number;
  show: { titlebar?: { emphasis: Emphasis }; start?: { emphasis: Emphasis }; auto?: Auto };
  label: Localised;
  tag?: Localised;
  short: Localised;
  post: { layout: 'media-top'; title: Localised; blocks: Block[]; actions: Action[] };
}

export interface Problem {
  path: string;
  message: string;
}

export interface ReadContext {
  /** The feed's own address: relative media resolve against it. */
  base: string;
  devOrigin?: string | null;
  problems?: Problem[];
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The string for a language, falling back to English. */
export function localise<T>(value: Localised<T>, lang: Lang): T {
  return value[lang] ?? value.en;
}

/**
 * Display width in units: a Han character or full-width form counts 2, so
 * one limit holds for all three languages.
 */
export function units(s: string): number {
  let n = 0;
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    const wide =
      (c >= 0x1100 && c <= 0x115f) ||
      (c >= 0x2e80 && c <= 0xa4cf) ||
      (c >= 0xac00 && c <= 0xd7a3) ||
      (c >= 0xf900 && c <= 0xfaff) ||
      (c >= 0xfe30 && c <= 0xfe4f) ||
      (c >= 0xff00 && c <= 0xff60) ||
      (c >= 0xffe0 && c <= 0xffe6) ||
      (c >= 0x20000 && c <= 0x3fffd);
    n += wide ? 2 : 1;
  }
  return n;
}

export const LIMIT = LIMITS as Omit<typeof LIMITS, '$comment'>;

class Reader {
  constructor(private ctx: ReadContext) {}

  problem(path: string, message: string) {
    this.ctx.problems?.push({ path, message });
  }

  text(v: unknown, path: string, max: number | null, measure: (s: string) => string = (s) => s): Localised | null {
    if (!isObj(v) || typeof v.en !== 'string' || !v.en.trim()) {
      this.problem(path, 'needs an "en" text');
      return null;
    }
    const out: Localised = { en: v.en };
    for (const lang of LANGS) {
      const s = v[lang];
      if (s === undefined) {
        if (lang !== 'en') this.problem(`${path}.${lang}`, 'missing (English will be shown)');
        continue;
      }
      if (typeof s !== 'string' || !s.trim()) {
        this.problem(`${path}.${lang}`, 'must be a non-empty string');
        continue;
      }
      if (max !== null && units(measure(s)) > max) this.problem(`${path}.${lang}`, `longer than ${max} units (${units(measure(s))})`);
      out[lang] = s;
    }
    return out;
  }

  url(v: unknown, path: string): Localised | null {
    const raw: unknown = typeof v === 'string' ? { en: v } : v;
    if (!isObj(raw) || typeof raw.en !== 'string') {
      this.problem(path, 'needs a URL');
      return null;
    }
    const out: Localised = { en: '' };
    for (const lang of LANGS) {
      const u = raw[lang];
      if (u === undefined) continue;
      if (typeof u !== 'string' || !linkAllowed(u)) {
        this.problem(`${path}.${lang}`, 'not an https address on an allowed host');
        if (lang === 'en') return null;
        continue;
      }
      out[lang] = u;
    }
    return out;
  }

  media(v: unknown, path: string): string | null {
    if (typeof v !== 'string') {
      this.problem(path, 'needs a media path');
      return null;
    }
    const url = resolveMedia(v, this.ctx.base, this.ctx.devOrigin ?? null);
    if (!url) this.problem(path, 'not on an allowed media host');
    return url;
  }

  sha(v: unknown, path: string): string | null {
    if (typeof v === 'string' && /^[0-9a-f]{64}$/.test(v)) return v;
    this.problem(path, 'needs a sha256 in lowercase hex');
    return null;
  }

  emphasis(v: unknown, path: string): { emphasis: Emphasis } | undefined {
    if (v === undefined) return undefined;
    const e = isObj(v) ? v.emphasis : undefined;
    if (e === 'accent' || e === 'quiet') return { emphasis: e };
    this.problem(path, 'emphasis is "accent" or "quiet"');
    return { emphasis: 'quiet' };
  }

  auto(v: unknown, path: string): Auto | undefined {
    if (v === undefined) return undefined;
    if (!isObj(v)) {
      this.problem(path, 'must be an object');
      return undefined;
    }
    const as = v.as === 'notification' || v.as === 'post' ? v.as : null;
    const when = v.when === 'launch' || v.when === 'after-update' || v.when === 'start-screen' ? v.when : null;
    if (!as) this.problem(`${path}.as`, '"notification" or "post"');
    if (!when) this.problem(`${path}.when`, '"launch", "after-update" or "start-screen"');
    if (!as || !when) return undefined;
    const num = (key: string, dflt: number, max: number) => {
      const n = v[key];
      if (n === undefined) return dflt;
      if (typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > max) {
        this.problem(`${path}.${key}`, `a number from 0 to ${max}`);
        return dflt;
      }
      return n;
    };
    return {
      as,
      when,
      delay: num('delay', 0, 600),
      autoClose: num('autoClose', 0, 600),
      times: Math.max(1, Math.round(num('times', 1, 10))),
    };
  }

  block(v: unknown, path: string): Block | null {
    if (!isObj(v) || typeof v.type !== 'string') {
      this.problem(path, 'a block needs a type');
      return null;
    }
    switch (v.type) {
      case 'text': {
        const md = this.text(v.md, `${path}.md`, LIMIT.text, plainText);
        return md ? { type: 'text', md } : null;
      }
      case 'list': {
        const items = v.items;
        if (!isObj(items) || !Array.isArray(items.en) || items.en.length === 0) {
          this.problem(`${path}.items`, 'needs an "en" list');
          return null;
        }
        const out: Localised<string[]> = { en: [] };
        for (const lang of LANGS) {
          const list = items[lang];
          if (list === undefined) {
            this.problem(`${path}.items.${lang}`, 'missing (English will be shown)');
            continue;
          }
          if (!Array.isArray(list) || !list.every((s) => typeof s === 'string' && s.trim())) {
            this.problem(`${path}.items.${lang}`, 'must be a list of non-empty strings');
            continue;
          }
          if (list.length > LIMIT.listItems) this.problem(`${path}.items.${lang}`, `more than ${LIMIT.listItems} items`);
          list.forEach((s, i) => {
            if (units(s) > LIMIT.listItem) this.problem(`${path}.items.${lang}[${i}]`, `longer than ${LIMIT.listItem} units`);
          });
          out[lang] = list.slice(0, LIMIT.listItems);
        }
        if (items.en.length !== (items.ru as unknown[] | undefined)?.length || items.en.length !== (items.zh as unknown[] | undefined)?.length)
          this.problem(`${path}.items`, 'the languages have different numbers of items');
        return out.en.length ? { type: 'list', items: out } : null;
      }
      case 'image': {
        const src = this.media(v.src, `${path}.src`);
        const sha256 = this.sha(v.sha256, `${path}.sha256`);
        const alt = this.text(v.alt, `${path}.alt`, LIMIT.alt);
        if (!src || !sha256 || !alt) return null;
        const dim = (n: unknown) => (typeof n === 'number' && n > 0 ? Math.round(n) : undefined);
        return { type: 'image', src, sha256, alt, width: dim(v.width), height: dim(v.height) };
      }
      case 'video': {
        const poster = this.media(v.poster, `${path}.poster`);
        const posterSha256 = this.sha(v.posterSha256, `${path}.posterSha256`);
        const sources: Source[] = [];
        if (!Array.isArray(v.sources)) this.problem(`${path}.sources`, 'needs a list');
        else
          v.sources.forEach((s, i) => {
            const p = `${path}.sources[${i}]`;
            if (!isObj(s)) return this.problem(p, 'must be an object');
            if (s.type === 'youtube') {
              const id = youtubeId(s.id);
              if (id) sources.push({ type: 'youtube', id });
              else this.problem(`${p}.id`, 'an eleven-character YouTube id');
            } else if (s.type === 'file') {
              const src = this.media(s.src, `${p}.src`);
              if (!src) return;
              const subtitles: Partial<Record<Lang, string>> = {};
              if (isObj(s.subtitles))
                for (const lang of LANGS) {
                  if (s.subtitles[lang] === undefined) continue;
                  const u = this.media(s.subtitles[lang], `${p}.subtitles.${lang}`);
                  if (u) subtitles[lang] = u;
                }
              sources.push({ type: 'file', src, subtitles });
            } else this.problem(`${p}.type`, 'unknown source type (skipped)');
          });
        if (!poster || !posterSha256 || sources.length === 0) {
          if (sources.length === 0) this.problem(`${path}.sources`, 'no playable source');
          return null;
        }
        return { type: 'video', poster, posterSha256, sources };
      }
      default:
        this.problem(`${path}.type`, `unknown block "${v.type}" (skipped)`);
        return null;
    }
  }

  action(v: unknown, path: string): Action | null {
    if (!isObj(v)) {
      this.problem(path, 'must be an object');
      return null;
    }
    if (v.kind === 'dismiss') {
      const label = v.label === undefined ? undefined : this.text(v.label, `${path}.label`, LIMIT.actionLabel) ?? undefined;
      return { kind: 'dismiss', label };
    }
    if (v.kind === 'open') {
      const label = this.text(v.label, `${path}.label`, LIMIT.actionLabel);
      const url = this.url(v.url, `${path}.url`);
      return label && url ? { kind: 'open', label, url } : null;
    }
    this.problem(`${path}.kind`, 'unknown action (skipped)');
    return null;
  }

  entry(v: unknown, path: string): Entry | null {
    if (!isObj(v)) {
      this.problem(path, 'must be an object');
      return null;
    }
    const id = typeof v.id === 'string' && /^[a-z0-9-]{1,64}$/.test(v.id) ? v.id : null;
    if (!id) {
      this.problem(`${path}.id`, '[a-z0-9-]{1,64}');
      return null;
    }
    const p = `entry "${id}"`;
    const show = isObj(v.show) ? v.show : {};
    const titlebar = this.emphasis(show.titlebar, `${p}.show.titlebar`);
    const start = this.emphasis(show.start, `${p}.show.start`);
    const auto = this.auto(show.auto, `${p}.show.auto`);
    if (!titlebar && !start && !auto) {
      this.problem(`${p}.show`, 'names no surface');
      return null;
    }
    const label = this.text(v.label, `${p}.label`, LIMIT.label);
    const tag = v.tag === undefined ? undefined : this.text(v.tag, `${p}.tag`, LIMIT.tag) ?? undefined;
    const short = this.text(v.short, `${p}.short`, LIMIT.short);
    const post = isObj(v.post) ? v.post : null;
    if (!post) this.problem(`${p}.post`, 'missing');
    const title = post ? this.text(post.title, `${p}.post.title`, LIMIT.title) : null;
    if (!label || !short || !post || !title) return null;
    const rawBlocks = Array.isArray(post.blocks) ? post.blocks : [];
    if (rawBlocks.length > LIMIT.blocks) this.problem(`${p}.post.blocks`, `more than ${LIMIT.blocks} blocks`);
    const blocks = rawBlocks
      .slice(0, LIMIT.blocks)
      .map((b, i) => this.block(b, `${p}.post.blocks[${i}]`))
      .filter((b): b is Block => b !== null);
    const rawActions = Array.isArray(post.actions) ? post.actions : [];
    if (rawActions.length > LIMIT.actions) this.problem(`${p}.post.actions`, `more than ${LIMIT.actions} actions`);
    const actions = rawActions
      .slice(0, LIMIT.actions)
      .map((a, i) => this.action(a, `${p}.post.actions[${i}]`))
      .filter((a): a is Action => a !== null);
    if (post.layout !== undefined && post.layout !== 'media-top') this.problem(`${p}.post.layout`, 'unknown layout (media-top is drawn)');
    const priority = typeof v.priority === 'number' && Number.isInteger(v.priority) ? v.priority : 0;
    return {
      id,
      priority,
      show: { titlebar, start, auto },
      label,
      tag,
      short,
      post: { layout: 'media-top', title, blocks, actions },
    };
  }
}

/** One entry, or null when it cannot be drawn. */
export function readEntry(raw: unknown, ctx: ReadContext): Entry | null {
  return new Reader(ctx).entry(raw, 'entry');
}

/** Every entry that can be drawn, in the order given. */
export function readEntries(raws: unknown[], ctx: ReadContext): Entry[] {
  const r = new Reader(ctx);
  return raws.map((e, i) => r.entry(e, `entries[${i}]`)).filter((e): e is Entry => e !== null);
}

/** The image a small surface shows for an entry: the post's first picture. */
export function thumbnail(entry: Entry): { src: string; sha256: string } | null {
  for (const b of entry.post.blocks) {
    if (b.type === 'image') return { src: b.src, sha256: b.sha256 };
    if (b.type === 'video') return { src: b.poster, sha256: b.posterSha256 };
  }
  return null;
}
