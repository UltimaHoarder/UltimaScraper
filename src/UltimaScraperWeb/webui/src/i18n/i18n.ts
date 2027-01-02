import { useSyncExternalStore } from 'react';

import { readStorage, writeStorage } from '../shared/lib/browserStorage';
import { en } from './catalogs/en';
import { isLocaleCode, matchLocale, SOURCE_LOCALE, type LocaleCode } from './locales';

/** Plural forms of one message; Intl.PluralRules picks the form for a count. */
export type PluralMessage = Partial<Record<Intl.LDMLPluralRule, string>> & { other: string };

type CatalogShape<T> = {
  [K in keyof T]: T[K] extends string ? string : T[K] extends { other: string } ? PluralMessage : CatalogShape<T[K]>;
};

/** What every language provides: the English catalogue's keys, any wording. */
export type Catalog = CatalogShape<typeof en>;

type MessagePaths<T, Prefix extends string = ''> = {
  [K in keyof T & string]: T[K] extends string | { other: string }
    ? `${Prefix}${K}`
    : MessagePaths<T[K], `${Prefix}${K}.`>;
}[keyof T & string];

export type MessageKey = MessagePaths<typeof en>;
export type MessageParams = Record<string, string | number>;

const STORAGE_KEY = 'usr_locale';

const loaders: Record<Exclude<LocaleCode, 'en'>, () => Promise<{ default: Catalog }>> = {
  'zh-CN': () => import('./catalogs/zh-CN'),
  ja: () => import('./catalogs/ja'),
  hi: () => import('./catalogs/hi'),
  es: () => import('./catalogs/es'),
  de: () => import('./catalogs/de'),
  fr: () => import('./catalogs/fr'),
};

const loaded = new Map<LocaleCode, Catalog>([['en', en]]);

interface I18nState {
  locale: LocaleCode;
  catalog: Catalog;
}

let state: I18nState = { locale: SOURCE_LOCALE, catalog: en };
let latestRequest = 0;
const listeners = new Set<() => void>();

function apply(locale: LocaleCode, catalog: Catalog) {
  state = { locale, catalog };
  if (typeof document !== 'undefined') document.documentElement.lang = locale;
  listeners.forEach((listener) => listener());
}

/**
 * Switches the UI language. A catalogue that has loaded before applies at
 * once; others load first, and only the latest request applies.
 */
export async function setLocale(locale: LocaleCode, { persist = true } = {}): Promise<void> {
  const request = ++latestRequest;
  if (persist) writeStorage(STORAGE_KEY, locale);
  let catalog = loaded.get(locale);
  if (!catalog) {
    try {
      catalog = (await loaders[locale as Exclude<LocaleCode, 'en'>]()).default;
      loaded.set(locale, catalog);
    } catch {
      // A chunk that fails to load leaves the current language in place.
      return;
    }
  }
  if (request === latestRequest) apply(locale, catalog);
}

/** The stored choice, else the browser's preferred languages. */
export function initialLocale(): LocaleCode {
  const stored = readStorage(STORAGE_KEY);
  if (isLocaleCode(stored)) return stored;
  if (typeof navigator === 'undefined') return SOURCE_LOCALE;
  return matchLocale(navigator.languages?.length ? navigator.languages : [navigator.language]);
}

/** Loads the starting language before the first render, so it never flashes English. */
export function initI18n(): Promise<void> {
  return setLocale(initialLocale(), { persist: false });
}

export function getLocale(): LocaleCode {
  return state.locale;
}

/**
 * The locale for dates and times: the reader's own regional format (en-GB's
 * 24-hour clock, say) when it is in the interface language, else the
 * interface language itself.
 */
export function getFormatLocale(): string {
  const browser = new Intl.DateTimeFormat().resolvedOptions().locale;
  return browser.split('-')[0] === state.locale.split('-')[0] ? browser : state.locale;
}

function lookup(catalog: Catalog, key: string): string | PluralMessage | undefined {
  let node: unknown = catalog;
  for (const part of key.split('.')) {
    if (!node || typeof node !== 'object') return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  if (typeof node === 'string') return node;
  if (node && typeof node === 'object' && typeof (node as PluralMessage).other === 'string') {
    return node as PluralMessage;
  }
  return undefined;
}

const pluralRules = new Map<LocaleCode, Intl.PluralRules>();
const numberFormats = new Map<LocaleCode, Intl.NumberFormat>();

function pluralRule(locale: LocaleCode) {
  let rule = pluralRules.get(locale);
  if (!rule) pluralRules.set(locale, (rule = new Intl.PluralRules(locale)));
  return rule;
}

function numberFormat(locale: LocaleCode) {
  let format = numberFormats.get(locale);
  if (!format) numberFormats.set(locale, (format = new Intl.NumberFormat(locale)));
  return format;
}

/**
 * Translates a key into the current language, falling back to English. Each
 * `{name}` takes params.name; numbers are grouped for the language.
 */
export function t(key: MessageKey, params?: MessageParams): string {
  const { locale, catalog } = state;
  const message = lookup(catalog, key) ?? lookup(en, key) ?? key;
  const count = params?.count;
  const text =
    typeof message === 'string'
      ? message
      : (typeof count === 'number' ? message[pluralRule(locale).select(count)] : undefined) ?? message.other;
  if (!params) return text;
  return text.replace(/\{(\w+)\}/g, (placeholder, name: string) => {
    const value = params[name];
    if (value === undefined) return placeholder;
    return typeof value === 'number' ? numberFormat(locale).format(value) : value;
  });
}

export function formatNumber(value: number, options?: Intl.NumberFormatOptions): string {
  return options ? new Intl.NumberFormat(state.locale, options).format(value) : numberFormat(state.locale).format(value);
}

export function formatDateTime(value: Date | number | string, options?: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat(state.locale, options).format(value instanceof Date ? value : new Date(value));
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getState() {
  return state;
}

const translators = new Map<LocaleCode, typeof t>();

/** One translator per language, so memoised values that use it recompute on a switch. */
function translatorFor(locale: LocaleCode): typeof t {
  let translator = translators.get(locale);
  if (!translator) translators.set(locale, (translator = (key, params) => t(key, params)));
  return translator;
}

/**
 * Re-renders the caller when the language changes. The returned `t` changes
 * identity with the language, so list it in hook dependencies. Code outside
 * React (document titles, helpers) imports `t` and the formatters directly.
 */
export function useI18n() {
  const { locale } = useSyncExternalStore(subscribe, getState, getState);
  return { locale, t: translatorFor(locale), setLocale, formatNumber, formatDateTime };
}
