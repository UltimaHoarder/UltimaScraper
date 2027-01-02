/**
 * Languages the WebUI ships. English is the source every other catalogue is
 * translated from; `reviewed: false` marks a machine-drafted catalogue that a
 * fluent speaker has not checked yet, and Settings says so to its readers.
 */
export const LOCALES = [
  { code: 'en', name: 'English', englishName: 'English', reviewed: true },
  { code: 'zh-CN', name: '简体中文', englishName: 'Chinese (Simplified)', reviewed: false },
  { code: 'ja', name: '日本語', englishName: 'Japanese', reviewed: false },
  { code: 'hi', name: 'हिन्दी', englishName: 'Hindi', reviewed: false },
  { code: 'es', name: 'Español', englishName: 'Spanish', reviewed: false },
  { code: 'de', name: 'Deutsch', englishName: 'German', reviewed: false },
  { code: 'fr', name: 'Français', englishName: 'French', reviewed: false },
] as const;

export type LocaleCode = (typeof LOCALES)[number]['code'];
export type LocaleInfo = (typeof LOCALES)[number];

export const SOURCE_LOCALE: LocaleCode = 'en';

export function isLocaleCode(value: unknown): value is LocaleCode {
  return LOCALES.some((locale) => locale.code === value);
}

export function getLocaleInfo(code: LocaleCode): LocaleInfo {
  return LOCALES.find((locale) => locale.code === code) ?? LOCALES[0];
}

/**
 * Picks the first supported language from the browser's preference list.
 * A tag matches exactly, or by its language alone ("de-AT" → "de"); every
 * Chinese tag gets Simplified Chinese, the only Chinese catalogue.
 */
export function matchLocale(preferred: readonly string[]): LocaleCode {
  for (const tag of preferred) {
    const lower = tag.toLowerCase();
    const exact = LOCALES.find((locale) => locale.code.toLowerCase() === lower);
    if (exact) return exact.code;
    const language = lower.split('-')[0];
    const byLanguage = LOCALES.find((locale) => locale.code.toLowerCase().split('-')[0] === language);
    if (byLanguage) return byLanguage.code;
  }
  return SOURCE_LOCALE;
}
