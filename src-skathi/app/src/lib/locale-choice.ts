/**
 * The interface language as a choice: the three on offer, by their own names,
 * and picking one (the settings and onboarding).
 */
import { setMenuLocale } from '$host/system';

import { setLocale, type Locale } from './i18n.svelte';
import { IS_MAC } from './platform';
import { syncMenuChecks } from './window-prefs.svelte';

/// `lang` is what a reader of the page is told each name is written in.
export const LANGUAGES: readonly { id: Locale; lang: string; name: string }[] = [
  { id: 'ru', lang: 'ru', name: 'Русский' },
  { id: 'en', lang: 'en', name: 'English' },
  { id: 'zh', lang: 'zh-CN', name: '中文' },
];

/// The language also lives in the native macOS menu, which is built in Rust
/// and cannot reach the dictionary — push the choice over and let it rebuild.
export function chooseLocale(next: Locale) {
  setLocale(next);
  if (IS_MAC) {
    void setMenuLocale({ locale: next })
      .then(() => syncMenuChecks())
      .catch(() => {});
  }
}
