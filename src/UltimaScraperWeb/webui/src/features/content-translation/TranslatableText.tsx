import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useI18n } from '../../i18n/i18n';
import { useTranslateContent } from '../settings/hooks/useWebUIPreferences';
import { detectLanguage, letterCount, MIN_LETTERS, readiness, sameLanguage, translate } from './engine';
import './TranslatableText.css';

type Phase =
  | { kind: 'none' }
  | { kind: 'offer'; source: string }
  | { kind: 'translating'; source: string }
  | { kind: 'done'; source: string; text: string }
  | { kind: 'failed'; source: string };

interface Props {
  /** The text as plain text, for detection and translation. */
  text: string;
  /** Renders the original when given null, else the translation. */
  children: (translated: string | null) => ReactNode;
  className?: string;
}

function languageName(code: string, locale: string): string {
  try {
    return new Intl.DisplayNames([locale], { type: 'language' }).of(code) ?? code;
  } catch {
    return code;
  }
}

/**
 * Scraped text (a bio, caption or chat message) that is shown in the reader's
 * language when it is written in another one. Translation happens in this
 * browser once the text scrolls into view, and is never saved.
 */
export function TranslatableText({ text, children, className }: Props) {
  const enabled = useTranslateContent();
  const { t, locale } = useI18n();
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  // Keyed by what it was worked out for, so a new text or language starts over.
  const [state, setState] = useState<{ key: string; phase: Phase }>({ key: '', phase: { kind: 'none' } });
  const [showOriginal, setShowOriginal] = useState(false);
  const key = `${locale}\u0000${text}`;
  const phase: Phase = state.key === key ? state.phase : { kind: 'none' };

  useEffect(() => {
    const element = ref.current;
    if (!enabled || visible || !element) return;
    if (typeof IntersectionObserver === 'undefined') {
      queueMicrotask(() => setVisible(true));
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: '200px' },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [enabled, visible]);

  useEffect(() => {
    if (!enabled || !visible || letterCount(text) < MIN_LETTERS) return;
    let cancelled = false;
    const set = (next: Phase) => {
      if (!cancelled) setState({ key, phase: next });
    };
    void (async () => {
      const detection = await detectLanguage(text);
      if (!detection?.confident || sameLanguage(detection.language, locale)) return;
      const source = detection.language;
      const ready = await readiness(source, locale);
      if (ready === 'unsupported') return;
      if (ready === 'needs-gesture') {
        set({ kind: 'offer', source });
        return;
      }
      set({ kind: 'translating', source });
      try {
        set({ kind: 'done', source, text: await translate(text, source, locale) });
      } catch {
        set({ kind: 'failed', source });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [enabled, visible, text, locale, key]);

  const translateNow = (source: string) => {
    setState({ key, phase: { kind: 'translating', source } });
    translate(text, source, locale).then(
      (translated) => setState({ key, phase: { kind: 'done', source, text: translated } }),
      () => setState({ key, phase: { kind: 'failed', source } }),
    );
  };

  const translated = enabled && phase.kind === 'done' && !showOriginal ? phase.text : null;
  const language = phase.kind === 'none' ? '' : languageName(phase.source, locale);

  return (
    <div ref={ref} className={className ? `translatable ${className}` : 'translatable'}>
      <div lang={translated ? locale : phase.kind === 'none' ? undefined : phase.source} dir="auto">
        {children(translated)}
      </div>
      {!enabled || phase.kind === 'none' ? null : (
        <div className="translatable-note">
          {phase.kind === 'offer' && (
            <button type="button" onClick={() => translateNow(phase.source)}>
              {t('contentTranslation.translate', { language })}
            </button>
          )}
          {phase.kind === 'translating' && <span>{t('contentTranslation.translating', { language })}</span>}
          {phase.kind === 'failed' && <span>{t('contentTranslation.failed')}</span>}
          {phase.kind === 'done' && (
            <>
              <span>
                {showOriginal
                  ? t('contentTranslation.original', { language })
                  : t('contentTranslation.translatedFrom', { language })}
              </span>
              <span aria-hidden="true">·</span>
              <button type="button" onClick={() => setShowOriginal((value) => !value)}>
                {showOriginal ? t('contentTranslation.showTranslation') : t('contentTranslation.showOriginal')}
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
