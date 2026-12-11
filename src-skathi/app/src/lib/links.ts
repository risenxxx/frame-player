/**
 * Where the project lives. The About section of the settings and the update
 * fallback point here; the macOS About panel carries its own copy in
 * `macos_menu.rs`, which cannot import this.
 */
export const SITE_URL = 'https://frameplayer.app';
export const REPO_URL = 'https://github.com/frameplayer/frame-player';

/// The site's page with every way to support the project, in the interface's
/// language: English lives at the root, the others under their own prefix.
export function supportUrl(lang: 'ru' | 'en' | 'zh'): string {
  return lang === 'en' ? `${SITE_URL}/support` : `${SITE_URL}/${lang}/support`;
}
