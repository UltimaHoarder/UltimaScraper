import { useI18n } from '../../../i18n/i18n';
import { useWebUIPreferences } from '../hooks/useWebUIPreferences';

export function DeveloperSettingsSection() {
  const { preferences, updatePreferences } = useWebUIPreferences();
  const { t } = useI18n();

  return (
    <div className="settings-section" data-testid="developer-settings-section">
      <h2>{t('settings.developer.title')}</h2>
      <p className="section-description">
        {t('settings.developer.description')}
      </p>

      <div className="setting-item checkbox">
        <label>
          <input
            type="checkbox"
            checked={preferences.devMode}
            onChange={(event) => updatePreferences({ devMode: event.target.checked })}
          />
          {t('settings.developer.toggle')}
        </label>
        <span className="setting-description">
          {t('settings.developer.toggleDescription')}
        </span>
      </div>
    </div>
  );
}
