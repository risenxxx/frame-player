/**
 * Where an announcement may send the viewer and fetch its media from.
 * Compiled in, never read from the feed — see shared/announce/README.md,
 * "Hosts". The Rust side keeps the media half too (`announce::media_allowed`),
 * since it is what actually fetches.
 */

/** Pages an `open` action or a Markdown link may open in the browser. */
const LINK_HOSTS = new Set(['frameplayer.app', 'www.frameplayer.app', 'github.com']);

/** The site's YouTube wrapper. Direct embeds from the app's own origin fail
 *  (WKWebView sends no Referer from `tauri://localhost`: YouTube's error 153),
 *  so the video plays inside a page served over https. */
export const EMBED_URL = 'https://frameplayer.app/embed';
export const EMBED_ORIGIN = 'https://frameplayer.app';

function parse(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

/** No userinfo and no port: neither has a reason to be in a link of ours. */
function plain(u: URL): boolean {
  return u.username === '' && u.password === '' && u.port === '';
}

export function linkAllowed(url: string): boolean {
  const u = parse(url);
  return !!u && u.protocol === 'https:' && plain(u) && LINK_HOSTS.has(u.hostname);
}

export function mediaAllowed(url: string, devOrigin: string | null = null): boolean {
  if (devOrigin && url.startsWith(`${devOrigin}/`)) return true;
  const u = parse(url);
  if (!u || u.protocol !== 'https:' || !plain(u)) return false;
  return u.hostname === 'frameplayer.app' || u.hostname.endsWith('.frameplayer.app');
}

/**
 * A media path from the feed as an absolute address on an allowed host, or
 * null. A relative path resolves against the feed's own address; nothing that
 * resolves elsewhere (`//other.host/…`, `javascript:`) survives the check.
 */
export function resolveMedia(src: string, base: string, devOrigin: string | null = null): string | null {
  let url: string;
  try {
    url = new URL(src, base).href;
  } catch {
    return null;
  }
  return mediaAllowed(url, devOrigin) ? url : null;
}

/** YouTube ids are eleven characters of base64url. */
export function youtubeId(id: unknown): string | null {
  return typeof id === 'string' && /^[A-Za-z0-9_-]{11}$/.test(id) ? id : null;
}
