import { useI18n } from '../../../i18n/i18n';
import type { SettingsTab, WebUISettingsTab } from '../lib/settingsUtils';

interface SettingsTabsProps {
  activeTab: SettingsTab;
  onTabChange: (tab: SettingsTab) => void;
  tabs?: SettingsTab[];
}

const DEFAULT_WEBUI_TABS: WebUISettingsTab[] = ['security', 'connections', 'drm', 'appearance', 'developer', 'about'];

export function SettingsTabs({ activeTab, onTabChange, tabs = DEFAULT_WEBUI_TABS }: SettingsTabsProps) {
  const { t } = useI18n();
  return (
    <nav className="settings-tabs" aria-label={t('settings.tabsLabel')}>
      {tabs.map((tabKey) => {
        return (
          <button
            key={tabKey}
            className={`tab ${activeTab === tabKey ? 'active' : ''}`}
            onClick={() => onTabChange(tabKey)}
            type="button"
          >
            <span className="tab-title">{t(`settings.tabs.${tabKey}.label`)}</span>
            <span className="tab-description">{t(`settings.tabs.${tabKey}.description`)}</span>
          </button>
        );
      })}
    </nav>
  );
}
