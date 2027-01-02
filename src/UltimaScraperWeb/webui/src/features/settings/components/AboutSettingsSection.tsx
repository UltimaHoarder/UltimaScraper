import { useState } from 'react';
import { useAppBootstrap } from '../../../app/bootstrap/AppBootstrapProvider';
import { useI18n } from '../../../i18n/i18n';
import { useWebUIPreferences } from '../hooks/useWebUIPreferences';

export function AboutSettingsSection() {
  const { bootstrap, statusText } = useAppBootstrap();
  const { resetPreferences } = useWebUIPreferences();
  const { t } = useI18n();
  const [resetMessage, setResetMessage] = useState<string | null>(null);

  const handleResetPreferences = () => {
    if (!window.confirm(t('settings.about.resetConfirm'))) {
      return;
    }
    resetPreferences();
    setResetMessage(t('settings.about.resetDone'));
    setTimeout(() => setResetMessage(null), 3000);
  };

  const handleClearCache = () => {
    if (!window.confirm(t('settings.about.clearConfirm'))) {
      return;
    }
    try {
      const keysToKeep = new Set(['usr_webui_session', 'usr_webui_preferences', 'usr_locale']);
      const allKeys = Object.keys(localStorage);
      for (const key of allKeys) {
        if (!keysToKeep.has(key)) {
          localStorage.removeItem(key);
        }
      }
      setResetMessage(t('settings.about.clearDone'));
      setTimeout(() => window.location.reload(), 1000);
    } catch {
      setResetMessage(t('settings.about.clearFailed'));
    }
  };

  return (
    <div className="settings-section" data-testid="about-settings-section">
      <h2>{t('settings.about.title')}</h2>
      <p className="section-description">
        {t('settings.about.description')}
      </p>

      {resetMessage && (
        <div className="test-result success" role="status">
          ✓ {resetMessage}
        </div>
      )}

      {/* System Telemetry & Identifiers */}
      <div className="setting-item" style={{ gap: '0.85rem' }}>
        <h3 style={{ margin: 0 }}>{t('settings.about.identityTitle')}</h3>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '0.75rem' }}>
          <div style={{ padding: '0.75rem', background: 'rgba(255,255,255,0.02)', border: '1px solid var(--ultimur-panel-border)' }}>
            <div style={{ fontSize: '0.65rem', textTransform: 'uppercase', color: 'var(--color-text-tertiary)', letterSpacing: '0.05em' }}>
              {t('settings.about.webuiClient')}
            </div>
            <div style={{ fontSize: '0.88rem', fontWeight: 700, color: 'var(--color-text-primary)', marginTop: '0.25rem' }}>
              Ultima Atlas UI
            </div>
            <div style={{ fontSize: '0.72rem', color: 'var(--color-text-secondary)', marginTop: '0.2rem' }}>
              React 19 · Vite SPA
            </div>
          </div>

          <div style={{ padding: '0.75rem', background: 'rgba(255,255,255,0.02)', border: '1px solid var(--ultimur-panel-border)' }}>
            <div style={{ fontSize: '0.65rem', textTransform: 'uppercase', color: 'var(--color-text-tertiary)', letterSpacing: '0.05em' }}>
              {t('settings.about.backendNode')}
            </div>
            <div style={{ fontSize: '0.88rem', fontWeight: 700, color: 'var(--color-success)', marginTop: '0.25rem' }}>
              {bootstrap?.backend_id ?? t('settings.about.unknownNode')}
            </div>
            <div style={{ fontSize: '0.72rem', color: 'var(--color-text-secondary)', marginTop: '0.2rem' }}>
              {t('settings.about.versionAndHost', {
                version: bootstrap?.version ?? t('settings.about.notAvailable'),
                host: bootstrap?.hostname ?? t('settings.about.localHost'),
              })}
            </div>
          </div>

          <div style={{ padding: '0.75rem', background: 'rgba(255,255,255,0.02)', border: '1px solid var(--ultimur-panel-border)' }}>
            <div style={{ fontSize: '0.65rem', textTransform: 'uppercase', color: 'var(--color-text-tertiary)', letterSpacing: '0.05em' }}>
              {t('settings.about.runtimeStatus')}
            </div>
            <div style={{ fontSize: '0.88rem', fontWeight: 700, color: 'var(--color-text-primary)', marginTop: '0.25rem' }}>
              {statusText}
            </div>
            <div style={{ fontSize: '0.72rem', color: 'var(--color-text-secondary)', marginTop: '0.2rem' }}>
              {t('settings.about.deploymentHealth')}
            </div>
          </div>
        </div>
      </div>

      {/* Local Storage & Browser Diagnostics */}
      <div className="setting-item" style={{ gap: '0.85rem' }}>
        <h3 style={{ margin: 0 }}>{t('settings.about.storageTitle')}</h3>
        <span className="setting-description">
          {t('settings.about.storageDescription')}
        </span>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem', marginTop: '0.25rem' }}>
          <button
            type="button"
            className="btn-reset"
            onClick={handleResetPreferences}
          >
            {t('settings.about.resetButton')}
          </button>
          <button
            type="button"
            className="btn-reset"
            onClick={handleClearCache}
          >
            {t('settings.about.clearButton')}
          </button>
        </div>
      </div>
    </div>
  );
}
