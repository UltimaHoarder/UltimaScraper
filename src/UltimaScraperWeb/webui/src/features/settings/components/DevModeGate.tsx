import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useI18n } from '../../../i18n/i18n';
import { useDevMode } from '../hooks/useWebUIPreferences';
import './DevModeGate.css';

/** Shows its page only while Developer mode is on. */
export function DevModeGate({ children }: { children: ReactNode }) {
  const devMode = useDevMode();
  const { t } = useI18n();
  if (devMode) return <>{children}</>;
  return (
    <section className="dev-mode-gate" aria-label={t('settings.devModeGate.title')}>
      <h1>{t('settings.devModeGate.title')}</h1>
      <p>{t('settings.devModeGate.description')}</p>
      <Link to="/settings?tab=developer">{t('settings.devModeGate.link')}</Link>
    </section>
  );
}
