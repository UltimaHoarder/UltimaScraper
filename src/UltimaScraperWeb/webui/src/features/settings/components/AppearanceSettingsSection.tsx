import { useTheme } from '../../../app/theme/useTheme';
import { useI18n } from '../../../i18n/i18n';
import { getLocaleInfo, isLocaleCode, LOCALES } from '../../../i18n/locales';
import { useWebUIPreferences } from '../hooks/useWebUIPreferences';

export function AppearanceSettingsSection() {
  const { theme, themes, setTheme } = useTheme();
  const { preferences, updatePreferences } = useWebUIPreferences();
  const canSwitchThemes = themes.length > 1;
  const { t, locale, setLocale } = useI18n();
  const localeInfo = getLocaleInfo(locale);

  return (
    <div className="settings-section" data-testid="appearance-settings-section">
      <h2>{t('settings.appearance.title')}</h2>
      <p className="section-description">
        {t('settings.appearance.description')}
      </p>

      <div className="setting-item">
        <label htmlFor="language-select">{t('settings.appearance.language.label')}</label>
        <select
          id="language-select"
          value={locale}
          onChange={(event) => {
            if (isLocaleCode(event.target.value)) void setLocale(event.target.value);
          }}
        >
          {LOCALES.map((option) => (
            <option key={option.code} value={option.code} lang={option.code}>
              {option.code === 'en' ? option.name : `${option.name} · ${option.englishName}`}
            </option>
          ))}
        </select>
        <span className="setting-description">{t('settings.appearance.language.description')}</span>
        {localeInfo.reviewed ? null : (
          <span className="setting-description" role="note">{t('settings.appearance.language.draftNotice')}</span>
        )}
      </div>
      {/* Scraped-text translation */}
      <div className="setting-item" style={{ gap: '0.75rem' }}>
        <h3 style={{ margin: 0 }}>{t('settings.appearance.contentTranslation.title')}</h3>
        <span className="setting-description">
          {t('settings.appearance.contentTranslation.description')}
        </span>
        <label style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', cursor: 'pointer', marginTop: '0.25rem' }}>
          <input
            type="checkbox"
            checked={preferences.translateContent}
            onChange={(e) => updatePreferences({ translateContent: e.target.checked })}
          />
          <div>
            <div style={{ fontSize: '0.82rem', fontWeight: 700 }}>{t('settings.appearance.contentTranslation.toggle')}</div>
            <div style={{ fontSize: '0.72rem', color: 'var(--color-text-tertiary)' }}>
              {t('settings.appearance.contentTranslation.toggleDescription')}
            </div>
          </div>
        </label>
      </div>

      {/* Theme Selection */}
      <div className="setting-item">
        <label htmlFor="theme-select">{t('settings.appearance.theme.label')}</label>
        {canSwitchThemes ? (
          <select
            id="theme-select"
            value={theme.id}
            onChange={(event) => setTheme(event.target.value as typeof theme.id)}
          >
            {themes.map((availableTheme) => (
              <option key={availableTheme.id} value={availableTheme.id}>
                {availableTheme.label}
              </option>
            ))}
          </select>
        ) : (
          <div className="theme-static-value" style={{ fontFamily: 'var(--font-mono)', fontWeight: 700, color: 'var(--color-success)' }}>
            {theme.label}
          </div>
        )}
        <span className="setting-description">
          {canSwitchThemes
            ? t('settings.appearance.theme.switchDescription')
            : t('settings.appearance.theme.staticDescription')}
        </span>
        {theme.description ? (
          <span className="setting-description" style={{ fontStyle: 'italic', marginTop: '0.2rem' }}>
            {theme.description}
          </span>
        ) : null}
      </div>

      {/* Interface Density */}
      <div className="setting-item" style={{ gap: '0.75rem' }}>
        <h3 style={{ margin: 0 }}>{t('settings.appearance.density.title')}</h3>
        <span className="setting-description">
          {t('settings.appearance.density.description')}
        </span>

        <label style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', cursor: 'pointer', marginTop: '0.25rem' }}>
          <input
            type="checkbox"
            checked={preferences.compactMode}
            onChange={(e) => updatePreferences({ compactMode: e.target.checked })}
          />
          <div>
            <div style={{ fontSize: '0.82rem', fontWeight: 700 }}>{t('settings.appearance.density.toggle')}</div>
            <div style={{ fontSize: '0.72rem', color: 'var(--color-text-tertiary)' }}>
              {t('settings.appearance.density.toggleDescription')}
            </div>
          </div>
        </label>
      </div>

      {/* Telemetry Polling Frequency */}
      <div className="setting-item" style={{ gap: '0.75rem' }}>
        <h3 style={{ margin: 0 }}>{t('settings.appearance.polling.title')}</h3>
        <span className="setting-description">
          {t('settings.appearance.polling.description')}
        </span>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '0.65rem', marginTop: '0.25rem' }}>
          {([
            { rate: 1000, option: 'realtime' },
            { rate: 3000, option: 'balanced' },
            { rate: 10000, option: 'relaxed' },
          ] as const).map(({ rate, option }) => {
            const label = t(`settings.appearance.polling.${option}.label`);
            const desc = t(`settings.appearance.polling.${option}.description`);
            const isSelected = preferences.telemetryPollRate === rate;
            return (
              <button
                key={rate}
                type="button"
                onClick={() => updatePreferences({ telemetryPollRate: rate })}
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'flex-start',
                  padding: '0.75rem',
                  border: `1px solid ${isSelected ? 'rgb(var(--color-success-rgb) / 0.4)' : 'var(--ultimur-panel-border)'}`,
                  background: isSelected ? 'rgb(var(--color-success-rgb) / 0.08)' : 'rgba(255,255,255,0.02)',
                  color: isSelected ? 'var(--color-success)' : 'var(--color-text-primary)',
                  textAlign: 'left',
                  cursor: 'pointer',
                  borderRadius: 0,
                  transition: 'var(--transition-fast)',
                }}
              >
                <div style={{ fontSize: '0.82rem', fontWeight: 700, fontFamily: 'var(--font-mono)' }}>
                  {label}
                </div>
                <div style={{ fontSize: '0.7rem', color: 'var(--color-text-tertiary)', marginTop: '0.25rem' }}>
                  {desc}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Toast Notification Preferences */}
      <div className="setting-item" style={{ gap: '0.75rem' }}>
        <h3 style={{ margin: 0 }}>{t('settings.appearance.notifications.title')}</h3>
        <span className="setting-description">
          {t('settings.appearance.notifications.description')}
        </span>

        <div>
          <label htmlFor="toast-duration-select" style={{ display: 'block', marginBottom: '0.25rem' }}>
            {t('settings.appearance.notifications.durationLabel')}
          </label>
          <select
            id="toast-duration-select"
            value={preferences.toastDuration}
            onChange={(e) => updatePreferences({ toastDuration: Number(e.target.value) })}
          >
            <option value={2000}>{t('settings.appearance.notifications.brief')}</option>
            <option value={4000}>{t('settings.appearance.notifications.standard')}</option>
            <option value={8000}>{t('settings.appearance.notifications.extended')}</option>
            <option value={15000}>{t('settings.appearance.notifications.persistent')}</option>
          </select>
        </div>

        <label style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', cursor: 'pointer', marginTop: '0.25rem' }}>
          <input
            type="checkbox"
            checked={preferences.enableSoundCues}
            onChange={(e) => updatePreferences({ enableSoundCues: e.target.checked })}
          />
          <div>
            <div style={{ fontSize: '0.82rem', fontWeight: 700 }}>{t('settings.appearance.notifications.soundToggle')}</div>
            <div style={{ fontSize: '0.72rem', color: 'var(--color-text-tertiary)' }}>
              {t('settings.appearance.notifications.soundDescription')}
            </div>
          </div>
        </label>
      </div>
    </div>
  );
}
