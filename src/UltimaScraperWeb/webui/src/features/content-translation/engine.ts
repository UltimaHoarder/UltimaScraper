/**
 * Detects and translates scraped text (bios, captions, chat messages) in the
 * reader's browser. Nothing is stored: translations live in memory for this
 * page only, so the database keeps the original text alone.
 *
 * Chrome's built-in Translator and LanguageDetector run first where they
 * exist. Other browsers run Bergamot, Firefox's offline engine, in a worker,
 * with models mirrored by the WebUI server, and CLD2 for detection.
 */

import { getTranslationRegistry, translationFileUrl, type TranslationRegistry } from '../../api/webui';

// ---- Chrome's built-in AI APIs (desktop Chrome 138+) --------------------

type Availability = 'unavailable' | 'downloadable' | 'downloading' | 'available';

interface ChromeTranslator {
  translate(text: string): Promise<string>;
}

interface ChromeTranslatorFactory {
  availability(options: { sourceLanguage: string; targetLanguage: string }): Promise<Availability>;
  create(options: { sourceLanguage: string; targetLanguage: string }): Promise<ChromeTranslator>;
}

interface ChromeLanguageDetector {
  detect(text: string): Promise<{ detectedLanguage: string; confidence: number }[]>;
}

interface ChromeLanguageDetectorFactory {
  availability(): Promise<Availability>;
  create(): Promise<ChromeLanguageDetector>;
}

const chromeTranslator = (globalThis as { Translator?: ChromeTranslatorFactory }).Translator;
const chromeDetector = (globalThis as { LanguageDetector?: ChromeLanguageDetectorFactory }).LanguageDetector;

/** Some Chromium builds expose the APIs but never answer; treat that as absent. */
const CHROME_ANSWER_MS = 3000;

function withinTime<T>(promise: Promise<T>, fallback: T): Promise<T> {
  return Promise.race([promise, new Promise<T>((resolve) => setTimeout(() => resolve(fallback), CHROME_ANSWER_MS))]);
}

/** Remembers a Chrome availability that timed out, so later calls skip straight on. */
let chromeTranslatorSilent = false;

// ---- Language tags ----------------------------------------------------------

/** Firefox's models name Chinese by script; everything else by its base tag. */
export function modelLanguage(tag: string): string {
  const lower = tag.toLowerCase();
  if (lower === 'zh-hant' || lower === 'zh-tw' || lower === 'zh-hk' || lower === 'zh-mo') return 'zh-Hant';
  if (lower.startsWith('zh')) return 'zh-Hans';
  const base = lower.split('-')[0];
  // CLD2 still reports a few retired or macro-language codes.
  return { iw: 'he', in: 'id', no: 'nb', fil: 'tl' }[base] ?? base;
}

export function sameLanguage(a: string, b: string): boolean {
  return modelLanguage(a) === modelLanguage(b);
}

// ---- Detection -------------------------------------------------------------

export interface Detection {
  language: string;
  confident: boolean;
}

/** Below this many letters a guess is mostly noise (emoji, names, "lol"). */
export const MIN_LETTERS = 12;

export function letterCount(text: string): number {
  return (text.match(/\p{L}/gu) ?? []).length;
}

let chromeDetectorPromise: Promise<ChromeLanguageDetector | null> | null = null;

function chromeDetectorInstance(): Promise<ChromeLanguageDetector | null> {
  if (!chromeDetector) return Promise.resolve(null);
  chromeDetectorPromise ??= withinTime(chromeDetector.availability(), 'unavailable' as Availability)
    // A detector that still has to download needs a click; CLD2 needs none.
    .then((availability) => (availability === 'available' ? withinTime(chromeDetector.create(), null) : null))
    .catch(() => null);
  return chromeDetectorPromise;
}

let cldWorker: Worker | null = null;
let cldReady: Promise<Worker> | null = null;
let cldQueue: Promise<unknown> = Promise.resolve();

function cld(): Promise<Worker> {
  cldReady ??= new Promise<Worker>((resolve, reject) => {
    const worker = new Worker(`${import.meta.env.BASE_URL}translations/cld-worker.js`);
    worker.onmessage = (event) => {
      if (event.data === 'ready') resolve(worker);
    };
    worker.onerror = () => reject(new Error('The language detector failed to start.'));
    cldWorker = worker;
  }).catch((error: unknown) => {
    cldReady = null;
    cldWorker?.terminate();
    throw error;
  });
  return cldReady;
}

function detectWithCld(text: string): Promise<Detection | null> {
  // The CLD2 worker answers in order and carries no request id.
  const run = cldQueue.then(async () => {
    const worker = await cld();
    return new Promise<Detection | null>((resolve) => {
      worker.onmessage = (event: MessageEvent<{ language: string; confident: boolean }>) => {
        const { language, confident } = event.data;
        resolve(language && language !== 'un' ? { language, confident } : null);
      };
      worker.postMessage({ text, isHTML: false });
    });
  });
  cldQueue = run.catch(() => undefined);
  return run;
}

const detections = new Map<string, Promise<Detection | null>>();

export function detectLanguage(text: string): Promise<Detection | null> {
  const cached = detections.get(text);
  if (cached) return cached;
  const result = (async (): Promise<Detection | null> => {
    const chrome = await chromeDetectorInstance();
    const results = chrome ? await withinTime(chrome.detect(text).catch(() => null), null) : null;
    if (results) {
      const [best] = results;
      if (!best || best.detectedLanguage === 'und') return null;
      return { language: best.detectedLanguage, confident: best.confidence >= 0.6 };
    }
    if (typeof Worker === 'undefined') return null;
    return detectWithCld(text);
  })().catch(() => null);
  remember(detections, text, result);
  return result;
}

// ---- Translation -------------------------------------------------------------

/**
 * `ready`: translating needs nothing from the reader.
 * `needs-gesture`: Chrome must download a model, which it only does after a click.
 * `unsupported`: no engine has this pair.
 */
export type Readiness = 'ready' | 'needs-gesture' | 'unsupported';

let registryPromise: Promise<TranslationRegistry | null> | null = null;

function registry(): Promise<TranslationRegistry | null> {
  registryPromise ??= getTranslationRegistry().catch(() => {
    // Let a later call retry, e.g. once the server can reach Mozilla.
    setTimeout(() => {
      registryPromise = null;
    }, 60_000);
    return null;
  });
  return registryPromise;
}

interface BergamotStep {
  key: string;
  source: string;
  target: string;
  files: Record<string, { url: string; name: string; alignment: number }>;
}

async function bergamotPlan(source: string, target: string): Promise<{ engineUrl: string; steps: BergamotStep[] } | null> {
  if (typeof Worker === 'undefined') return null;
  const reg = await registry();
  if (!reg?.engine) return null;
  const from = modelLanguage(source);
  const to = modelLanguage(target);
  const find = (s: string, t: string): BergamotStep | null => {
    const entry = reg.models.find((m) => m.source === s && m.target === t);
    if (!entry) return null;
    const files = Object.fromEntries(
      Object.entries(entry.files).map(([type, file]) => [
        type,
        { url: translationFileUrl(file.id), name: file.name, alignment: file.alignment },
      ]),
    );
    return { key: `${s}>${t}@${entry.version}`, source: s, target: t, files };
  };
  const direct = find(from, to);
  const steps = direct
    ? [direct]
    : from !== 'en' && to !== 'en'
      ? [find(from, 'en'), find('en', to)]
      : [null];
  if (steps.some((step) => step === null)) return null;
  return { engineUrl: translationFileUrl(reg.engine.id), steps: steps as BergamotStep[] };
}

/** Chrome names Simplified Chinese plainly and Traditional by script. */
function chromeLanguage(tag: string): string {
  const language = modelLanguage(tag);
  return language === 'zh-Hans' ? 'zh' : language;
}

async function chromeAvailability(source: string, target: string): Promise<Availability> {
  if (!chromeTranslator || chromeTranslatorSilent) return 'unavailable';
  try {
    const answer = await withinTime<Availability | null>(
      chromeTranslator.availability({
        sourceLanguage: chromeLanguage(source),
        targetLanguage: chromeLanguage(target),
      }),
      null,
    );
    if (answer === null) chromeTranslatorSilent = true;
    return answer ?? 'unavailable';
  } catch {
    return 'unavailable';
  }
}

export async function readiness(source: string, target: string): Promise<Readiness> {
  const chrome = await chromeAvailability(source, target);
  if (chrome === 'available') return 'ready';
  if (await bergamotPlan(source, target)) return 'ready';
  if (chrome === 'downloadable' || chrome === 'downloading') return 'needs-gesture';
  return 'unsupported';
}

const chromeTranslators = new Map<string, Promise<ChromeTranslator>>();

function chromeInstance(source: string, target: string): Promise<ChromeTranslator> {
  const key = `${source}>${target}`;
  let instance = chromeTranslators.get(key);
  if (!instance) {
    instance = chromeTranslator!.create({ sourceLanguage: chromeLanguage(source), targetLanguage: chromeLanguage(target) });
    chromeTranslators.set(key, instance);
    instance.catch(() => chromeTranslators.delete(key));
  }
  return instance;
}

let bergamotWorker: Worker | null = null;
let nextRequest = 0;
const pending = new Map<number, { resolve: (text: string) => void; reject: (error: Error) => void }>();

function bergamot(): Worker {
  if (!bergamotWorker) {
    bergamotWorker = new Worker(`${import.meta.env.BASE_URL}translations/bergamot.worker.js`);
    bergamotWorker.onmessage = (event: MessageEvent<{ id: number; text?: string; error?: string }>) => {
      const request = pending.get(event.data.id);
      if (!request) return;
      pending.delete(event.data.id);
      if (event.data.error !== undefined) request.reject(new Error(event.data.error));
      else request.resolve(event.data.text ?? '');
    };
    bergamotWorker.onerror = () => {
      pending.forEach((request) => request.reject(new Error('The translation engine stopped.')));
      pending.clear();
      bergamotWorker?.terminate();
      bergamotWorker = null;
    };
  }
  return bergamotWorker;
}

/** Long posts are cut here; the reader can still open the original. */
export const MAX_TRANSLATED_CHARACTERS = 5000;

const translations = new Map<string, Promise<string>>();

export function translate(text: string, source: string, target: string): Promise<string> {
  const input = text.slice(0, MAX_TRANSLATED_CHARACTERS);
  const key = `${source}\u0000${target}\u0000${input}`;
  const cached = translations.get(key);
  if (cached) return cached;
  const result = (async () => {
    const chrome = await chromeAvailability(source, target);
    const plan = chrome === 'available' ? null : await bergamotPlan(source, target);
    if (!plan) {
      // Chrome downloads a missing model here; readiness() only lets that
      // happen after the reader clicks.
      if (chrome === 'unavailable') throw new Error(`No translation model for ${source} → ${target}.`);
      const instance = await chromeInstance(source, target);
      return instance.translate(input);
    }
    const id = ++nextRequest;
    return new Promise<string>((resolve, reject) => {
      pending.set(id, { resolve, reject });
      bergamot().postMessage({ id, text: input, ...plan });
    });
  })();
  remember(translations, key, result);
  // A failure may be passing (a model still downloading); let a retry run.
  result.catch(() => translations.delete(key));
  return result;
}

const CACHE_LIMIT = 500;

function remember<V>(cache: Map<string, V>, key: string, value: V) {
  cache.set(key, value);
  if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value as string);
}
